// Approvals for MCP tools the gateway runs: require_approval on a phaseo:mcp
// server, the turn handed back with the call, and the next request's
// mcp_approval_response running (or declining) it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IRChatResponse } from "@core/ir";
import {
	clearApprovedMcpResults,
	extractGatewayMcpServers,
	resolveGatewayMcpToolset,
	runApprovedGatewayMcpCalls,
	type GatewayMcpDeps,
	type McpServerSpec,
} from "./mcp-gateway-tools";
import { attachGatewayMcpTools, buildServerToolContinuation, prepareServerToolsForTextRequest } from "./server-tools";
import { prepareTextServerTools } from "./prepare-server-tools";

const SERVER = "https://mcp.example.test/mcp";
const OWNER = { workspaceId: "ws-1", userId: "user-a" };

const TOOLS = [
	{ name: "list_issues", description: "List issues", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
	{ name: "create_issue", description: "Create an issue", inputSchema: { type: "object" }, annotations: { readOnlyHint: false, destructiveHint: false } },
	{ name: "delete_issue", description: "Delete an issue", inputSchema: { type: "object" }, annotations: { destructiveHint: true } },
	{ name: "mystery", description: "No hints", inputSchema: { type: "object" } },
];

/** A Streamable HTTP MCP server answering from memory. */
function fakeMcpServer() {
	const calls: Array<{ name: string; arguments: unknown }> = [];
	const fetch = vi.fn(async (_input: string, init?: RequestInit) => {
		if (init?.method === "DELETE") return new Response(null, { status: 204 });
		const body = JSON.parse(String(init?.body));
		const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result }, { headers: { "mcp-session-id": "s1" } });
		if (body.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
		if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
		if (body.method === "tools/list") return reply({ tools: TOOLS });
		if (body.method === "tools/call") {
			calls.push({ name: body.params.name, arguments: body.params.arguments });
			return reply({ content: [{ type: "text", text: `ran ${body.params.name}` }] });
		}
		return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "nope" } });
	});
	return { fetch, calls };
}

function deps(fetch: GatewayMcpDeps["fetch"]): GatewayMcpDeps {
	return { owner: OWNER, connectionsAllowed: true, connectionsEnabled: true, urlServersEnabled: true, hub: null, fetch };
}

async function toolsetWith(approval: McpServerSpec["approval"]) {
	const upstream = fakeMcpServer();
	const resolved = await resolveGatewayMcpToolset([{ kind: "url", url: SERVER, name: "tracker", ...(approval ? { approval } : {}) }], deps(upstream.fetch));
	if (!resolved.ok) throw new Error("resolve failed");
	return { toolset: resolved.toolset, upstream };
}

function modelResponse(toolCalls: Array<{ id: string; name: string; arguments: string }>): IRChatResponse {
	return {
		id: "r1",
		model: "m",
		provider: "p",
		created: 0,
		choices: [{ index: 0, finishReason: "tool_calls", message: { role: "assistant", content: [], toolCalls } }],
	} as unknown as IRChatResponse;
}

beforeEach(() => clearApprovedMcpResults());

describe("require_approval", () => {
	it.each([
		["always", { mode: "always", never: [], always: [] }],
		["unless_read_only", { mode: "unless_read_only", never: [], always: [] }],
		[{ never: { tool_names: ["list_issues"] } }, { mode: "always", never: ["list_issues"], always: [] }],
		[{ mode: "unless_read_only", never: { tool_names: ["create_issue"] }, always: { tool_names: ["x"] } }, { mode: "unless_read_only", never: ["create_issue"], always: ["x"] }],
	])("reads %j on Responses", (requireApproval, approval) => {
		const extracted = extractGatewayMcpServers({ tools: [{ type: "phaseo:mcp", server: "linear", require_approval: requireApproval }] }, "openai.responses");
		expect(extracted).toMatchObject({ ok: true, servers: [{ kind: "connection", ref: "linear", approval }] });
	});

	it("treats never as no approval", () => {
		const extracted = extractGatewayMcpServers({ tools: [{ type: "phaseo:mcp", server: "linear", require_approval: "never" }] }, "openai.responses");
		expect(extracted.ok && extracted.servers[0]).not.toHaveProperty("approval");
	});

	it.each(["openai.chat.completions", "anthropic.messages"] as const)("is refused on %s, which has no approval item", (protocol) => {
		const extracted = extractGatewayMcpServers({ tools: [{ type: "phaseo:mcp", server: "linear", require_approval: "always" }] }, protocol);
		expect(extracted).toMatchObject({ ok: false, message: expect.stringContaining("/v1/responses only") });
	});

	it.each([
		[{ mode: "sometimes" }, "require_approval.mode"],
		[{ never: ["list_issues"] }, "tool_names"],
		[42, "require_approval must be"],
	])("rejects %j", (requireApproval, message) => {
		const extracted = extractGatewayMcpServers({ tools: [{ type: "phaseo:mcp", server: "linear", require_approval: requireApproval }] }, "openai.responses");
		expect(extracted).toMatchObject({ ok: false, message: expect.stringContaining(message) });
	});

	it("marks only tools the server calls read-only as safe under unless_read_only", async () => {
		const { toolset } = await toolsetWith({ mode: "unless_read_only", never: [], always: [] });
		const needs = Object.fromEntries([...toolset.tools.values()].map((tool) => [tool.upstreamName, tool.requiresApproval === true]));
		// A non-destructive write (create_issue) still writes, so it waits too.
		expect(needs).toEqual({ list_issues: false, create_issue: true, delete_issue: true, mystery: true });
	});

	it("lets the never list skip approval, by the server's name or the model's", async () => {
		const { toolset } = await toolsetWith({ mode: "always", never: ["create_issue", "tracker__delete_issue"], always: [] });
		const needs = Object.fromEntries([...toolset.tools.values()].map((tool) => [tool.upstreamName, tool.requiresApproval === true]));
		expect(needs).toEqual({ list_issues: true, create_issue: false, delete_issue: false, mystery: true });
	});
});

describe("the loop with a call needing approval", () => {
	it("hands the turn back without running anything, even the read-only call beside it", async () => {
		const { toolset, upstream } = await toolsetWith({ mode: "unless_read_only", never: [], always: [] });
		const base = prepareServerToolsForTextRequest({ model: "m" }, "openai.responses");
		if (!base.ok) throw new Error("prepare failed");
		const attached = attachGatewayMcpTools(base, toolset, "openai.responses");
		if (!attached.ok) throw new Error(attached.message);

		const handedBack = await buildServerToolContinuation(modelResponse([
			{ id: "a", name: "tracker__list_issues", arguments: "{}" },
			{ id: "b", name: "tracker__create_issue", arguments: '{"title":"Bug"}' },
		]), attached.config);
		expect(handedBack).toBeNull();
		expect(upstream.calls).toEqual([]);

		const ran = await buildServerToolContinuation(modelResponse([{ id: "c", name: "tracker__list_issues", arguments: "{}" }]), attached.config);
		expect(ran?.usage.mcpToolCalls).toBe(1);
		expect(upstream.calls.map((call) => call.name)).toEqual(["list_issues"]);
	});
});

describe("runApprovedGatewayMcpCalls", () => {
	const turn = (calls: Array<[string, string, string]>) => calls.map(([callId, name, args]) => ({ type: "function_call", call_id: callId, name, arguments: args }));

	it("runs an approved call once, answers it after the turn's calls and drops the approval", async () => {
		const { toolset, upstream } = await toolsetWith({ mode: "unless_read_only", never: [], always: [] });
		const input = [
			{ role: "user", content: "file a bug" },
			...turn([["a", "tracker__list_issues", "{}"], ["b", "tracker__create_issue", '{"title":"Bug"}']]),
			{ type: "mcp_approval_response", approval_request_id: "b", approve: true },
		];
		const resolved = await runApprovedGatewayMcpCalls({ model: "m", input }, toolset);
		expect(resolved.ok).toBe(true);
		if (!resolved.ok) return;
		expect(upstream.calls.map((call) => call.name)).toEqual(["list_issues", "create_issue"]);
		expect(upstream.calls[1]!.arguments).toEqual({ title: "Bug" });
		expect(resolved.body.input.map((item: any) => item.type ?? item.role)).toEqual(["user", "function_call", "function_call", "function_call_output", "function_call_output"]);
		expect(resolved.body.input.at(-1)).toMatchObject({ call_id: "b", output: expect.stringContaining("ran create_issue") });
		expect(resolved.calls.map((entry) => [entry.call.id, entry.counted])).toEqual([["a", true], ["b", true]]);
	});

	it("declines a denied call and one with no answer, without running them", async () => {
		const { toolset, upstream } = await toolsetWith({ mode: "always", never: [], always: [] });
		const input = [
			...turn([["a", "tracker__delete_issue", "{}"], ["b", "tracker__create_issue", "{}"]]),
			{ type: "mcp_approval_response", approval_request_id: "a", approve: false, reason: "wrong issue" },
		];
		const resolved = await runApprovedGatewayMcpCalls({ input }, toolset);
		if (!resolved.ok) throw new Error(resolved.message);
		expect(upstream.calls).toEqual([]);
		const [denied, missing] = resolved.body.input.filter((item: any) => item.type === "function_call_output").map((item: any) => JSON.parse(item.output));
		expect(denied).toMatchObject({ status: "error", error: "mcp_approval_denied", message: expect.stringContaining("wrong issue") });
		expect(missing).toMatchObject({ status: "error", error: "mcp_approval_missing" });
	});

	it("runs an approved write once when the same input comes back (a model fallback, a resent approval)", async () => {
		const { toolset, upstream } = await toolsetWith({ mode: "always", never: [], always: [] });
		const body = { input: [...turn([["b", "tracker__create_issue", '{"title":"Bug"}']]), { type: "mcp_approval_response", approval_request_id: "b", approve: true }] };
		const first = await runApprovedGatewayMcpCalls(body, toolset);
		const second = await runApprovedGatewayMcpCalls(body, toolset);
		expect(upstream.calls).toHaveLength(1);
		if (!first.ok || !second.ok) throw new Error("resolve failed");
		expect(second.body.input).toEqual(first.body.input);
		expect(second.calls[0]!.counted).toBe(false);
	});

	it("leaves answered calls, other tools' calls and other approvals alone", async () => {
		const { toolset, upstream } = await toolsetWith({ mode: "always", never: [], always: [] });
		const input = [
			...turn([["a", "tracker__create_issue", "{}"], ["c", "my_tool", "{}"]]),
			{ type: "function_call_output", call_id: "a", output: "done" },
			{ type: "function_call_output", call_id: "c", output: "mine" },
			{ type: "mcp_approval_response", approval_request_id: "mcpr_provider", approve: true },
		];
		const resolved = await runApprovedGatewayMcpCalls({ input }, toolset);
		expect(resolved).toEqual({ ok: true, body: { input }, calls: [] });
		expect(upstream.calls).toEqual([]);
	});

	it("never runs an unanswered call from an earlier turn", async () => {
		const { toolset, upstream } = await toolsetWith({ mode: "unless_read_only", never: [], always: [] });
		const input = [
			...turn([["old", "tracker__list_issues", "{}"]]),
			{ role: "user", content: "and now?" },
		];
		const resolved = await runApprovedGatewayMcpCalls({ input }, toolset);
		expect(resolved).toEqual({ ok: true, body: { input }, calls: [] });
		expect(upstream.calls).toEqual([]);
	});

	it("rejects an approval without a boolean", async () => {
		const { toolset } = await toolsetWith({ mode: "always", never: [], always: [] });
		const resolved = await runApprovedGatewayMcpCalls({ input: [...turn([["b", "tracker__create_issue", "{}"]]), { type: "mcp_approval_response", approval_request_id: "b", approve: "yes" }] }, toolset);
		expect(resolved).toMatchObject({ ok: false, message: expect.stringContaining("approve must be true or false") });
	});
});

describe("prepareTextServerTools on Responses", () => {
	it("runs the approved call while preparing and keeps it for the response's trace", async () => {
		const upstream = fakeMcpServer();
		const prepared = await prepareTextServerTools({
			model: "m",
			tools: [{ type: "phaseo:mcp", url: SERVER, name: "tracker", require_approval: "always" }],
			input: [
				{ role: "user", content: "file a bug" },
				{ type: "function_call", call_id: "b", name: "tracker__create_issue", arguments: "{}" },
				{ type: "mcp_approval_response", approval_request_id: "b", approve: true },
			],
		}, "openai.responses", () => deps(upstream.fetch));
		if (!prepared.ok) throw new Error(prepared.message);
		expect(prepared.config.mcp?.approvedCalls?.map((entry) => entry.call.id)).toEqual(["b"]);
		expect(prepared.body.input.at(-1)).toMatchObject({ type: "function_call_output", call_id: "b" });
		expect(upstream.calls.map((call) => call.name)).toEqual(["create_issue"]);
	});
});
