import { describe, expect, it } from "vitest";
import {
	MAX_CHAT_CONNECTIONS,
	allowToolAlways,
	applyAlwaysAllow,
	buildMcpConnectionTools,
	buildMcpContinuationInput,
	describeMcpToolCall,
	humanizeToolName,
	mcpResultHeadline,
	parseMcpToolName,
	pendingMcpApprovals,
	replaceMcpTools,
	toggleChatConnection,
	usableHandles,
	type ChatConnection,
	type McpApprovalDecision,
} from "./mcpConnections";

const connections: ChatConnection[] = [
	{ id: "c1", handle: "linear", display_name: "Linear", server_url: "https://mcp.linear.app/mcp", status: "active" },
	{ id: "c2", handle: "notion", display_name: "Notion", server_url: "https://mcp.notion.com/mcp", status: "needs_reauth" },
	{ id: "c3", handle: "sentry", display_name: "Sentry", server_url: "https://mcp.sentry.dev/mcp", status: "active" },
];

describe("the conversation's connections", () => {
	it("saves ticks per conversation and keeps only usable handles for requests", () => {
		let settings = toggleChatConnection(undefined, "linear", true);
		settings = toggleChatConnection(settings, "notion", true);
		settings = toggleChatConnection(settings, "gone", true);
		expect(settings).toEqual({ handles: ["linear", "notion", "gone"] });
		// Notion needs signing in again and "gone" was disconnected: neither is sent.
		expect(usableHandles(settings, connections)).toEqual(["linear"]);
		expect(usableHandles(undefined, connections)).toEqual([]);
	});

	it("drops a tool's always-allow when its connection is unticked", () => {
		const settings = allowToolAlways({ handles: ["linear", "sentry"] }, "linear", "create_issue");
		expect(settings.alwaysAllow).toEqual({ linear: ["create_issue"] });
		expect(toggleChatConnection(settings, "linear", false)).toEqual({ handles: ["sentry"] });
	});

	it("caps a chat at the gateway's server limit", () => {
		let settings = undefined as ReturnType<typeof toggleChatConnection> | undefined;
		for (let index = 0; index < MAX_CHAT_CONNECTIONS + 2; index += 1) settings = toggleChatConnection(settings, `s${index}`, true);
		expect(settings!.handles).toHaveLength(MAX_CHAT_CONNECTIONS);
	});
});

describe("the request body", () => {
	it("sends one phaseo:mcp tool per handle, asking before tools that may write", () => {
		const tools = buildMcpConnectionTools(["linear", "sentry"], { handles: ["linear", "sentry"], alwaysAllow: { linear: ["create_issue"] } });
		expect(tools).toEqual([
			{ type: "phaseo:mcp", server: "linear", require_approval: { mode: "unless_read_only", never: { tool_names: ["create_issue"] } } },
			{ type: "phaseo:mcp", server: "sentry", require_approval: { mode: "unless_read_only" } },
		]);
	});

	it("never sends something that isn't a handle", () => {
		expect(buildMcpConnectionTools(["Linear", "https://x.test", "ok-1"], undefined).map((tool) => tool.server)).toEqual(["ok-1"]);
	});

	it("swaps the MCP tools and keeps the others", () => {
		const next = replaceMcpTools([{ type: "phaseo:web_search" }, { type: "phaseo:mcp", server: "old" }], [{ type: "phaseo:mcp", server: "linear" }]);
		expect(next).toEqual([{ type: "phaseo:web_search" }, { type: "phaseo:mcp", server: "linear" }]);
	});
});

describe("approvals", () => {
	const create = { id: "call_b", name: "linear__create_issue", inputText: '{"title":"Bug"}', status: "completed" };
	const list = { id: "call_a", name: "linear__list_issues", inputText: "{}", status: "completed", output: '{"status":"ok","server":"linear","tool":"list_issues","content":"[]"}' };

	it("finds the connection's calls the gateway handed back unrun", () => {
		const calls = [list, create, { id: "x", name: "gateway:web_search", status: "completed" }, { id: "y", name: "linear__get", status: "running" }];
		expect(pendingMcpApprovals(calls, ["linear"]).map((call) => call.id)).toEqual(["call_b"]);
		expect(pendingMcpApprovals(calls, [])).toEqual([]);
		expect(parseMcpToolName("linear__create_issue", ["linear"])).toEqual({ handle: "linear", tool: "create_issue" });
		expect(parseMcpToolName("linear-2__create_issue", ["linear"])).toBeNull();
	});

	it("answers with mcp_approval_response and sends results back instead of running calls again", () => {
		const decisions = new Map<string, McpApprovalDecision>([["call_b", { callId: "call_b", approve: true }]]);
		const input = [{ role: "user", content: "file a bug" }];
		const first = buildMcpContinuationInput(input, [{ text: "Checking.", callIds: ["call_a", "call_b"] }], new Map([[list.id, list], [create.id, create]]), decisions);
		expect(first).toEqual([
			{ role: "user", content: "file a bug" },
			{ role: "assistant", content: "Checking." },
			{ type: "function_call", call_id: "call_a", name: "linear__list_issues", arguments: "{}" },
			{ type: "function_call", call_id: "call_b", name: "linear__create_issue", arguments: '{"title":"Bug"}' },
			{ type: "function_call_output", call_id: "call_a", output: list.output },
			{ type: "mcp_approval_response", approval_request_id: "call_b", approve: true },
		]);

		// The next reply carried call_b's result; a later answer sends it as an output.
		const ran = { ...create, output: '{"status":"ok","content":"{\\"identifier\\":\\"PHA-812\\"}"}' };
		const second = buildMcpContinuationInput(input, [{ text: "Checking.", callIds: ["call_a", "call_b"] }, { text: "", callIds: [] }], new Map([[list.id, list], [ran.id, ran]]), decisions);
		expect(second).toContainEqual({ type: "function_call_output", call_id: "call_b", output: ran.output });
		expect(second.some((item) => (item as { type?: string }).type === "mcp_approval_response")).toBe(false);
	});

	it("turns 'always allow' into the chat's never list", () => {
		const decisions: McpApprovalDecision[] = [{ callId: "call_b", approve: true, always: true }];
		expect(applyAlwaysAllow({ handles: ["linear"] }, [create], decisions, ["linear"])).toEqual({ handles: ["linear"], alwaysAllow: { linear: ["create_issue"] } });
		const settings = { handles: ["linear"] };
		expect(applyAlwaysAllow(settings, [create], [{ callId: "call_b", approve: false, always: true }], ["linear"])).toBe(settings);
	});
});

describe("tool rows", () => {
	it("labels a call with the service and the tool, with a detail from the result", () => {
		const row = describeMcpToolCall({ id: "1", name: "linear__create_issue", status: "completed", output: '{"status":"ok","server":"linear","tool":"create_issue","content":"{\\"identifier\\":\\"PHA-812\\",\\"title\\":\\"Bug\\"}"}' }, connections);
		expect(row).toMatchObject({ serviceName: "Linear", toolLabel: "Create issue", headline: "PHA-812", state: "completed", result: { identifier: "PHA-812", title: "Bug" } });
	});

	it("reports waiting, denied, not run and failed calls", () => {
		const base = { id: "1", name: "linear__delete_issue", status: "completed" };
		expect(describeMcpToolCall(base, connections, { waiting: true })?.state).toBe("waiting");
		expect(describeMcpToolCall(base, connections)?.state).toBe("not_run");
		expect(describeMcpToolCall({ ...base, output: '{"status":"error","error":"mcp_approval_denied"}' }, connections)?.state).toBe("declined");
		expect(describeMcpToolCall({ ...base, output: '{"status":"error","error":"mcp_tool_error"}' }, connections)?.state).toBe("failed");
		expect(describeMcpToolCall({ ...base, status: "running" }, connections)?.state).toBe("running");
	});

	it("still reads a renamed connection's old calls from the result, and leaves other tools alone", () => {
		const old = describeMcpToolCall({ id: "1", name: "work__search", status: "completed", output: '{"status":"ok","server":"work","tool":"search","content":"found 3"}' }, connections);
		expect(old).toMatchObject({ handle: "work", serviceName: "work", headline: "found 3" });
		expect(describeMcpToolCall({ id: "2", name: "gateway:web_search", status: "completed" }, connections)).toBeNull();
	});

	it("humanizes tool names and keeps long results out of the row", () => {
		expect(humanizeToolName("createIssue")).toBe("Create issue");
		expect(humanizeToolName("list_open-issues")).toBe("List open issues");
		expect(mcpResultHeadline(JSON.stringify({ status: "ok", content: "x".repeat(200) }))).toBeNull();
	});
});
