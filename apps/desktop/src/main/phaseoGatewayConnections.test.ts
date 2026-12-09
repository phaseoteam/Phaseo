import { describe, expect, it, vi } from "vitest";
import type { AgentModelRequest } from "@phaseo/agent-sdk";
import type { AgentActivity, ApprovalDecision } from "../shared/workspace";
import { generateWithConnections, readResponsesStream, responsesInput, type ConnectionsTurn } from "./phaseoGatewayConnections";

const sse = (...events: unknown[]) => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
const linear = { id: "c1", handle: "linear", display_name: "Linear", server_url: "https://mcp.linear.app/mcp", status: "active" as const };
const createIssue = { type: "function_call", id: "fc_1", call_id: "call_1", name: "linear__create_issue", arguments: "{\"title\":\"Bug\"}", status: "completed" };
const envelope = JSON.stringify({ status: "ok", server: "linear", tool: "create_issue", content: JSON.stringify({ identifier: "PHA-812", title: "Bug" }) });
const handedBack = () => sse(
	{ type: "response.output_text.delta", delta: "Filing it." },
	{ type: "response.output_item.done", output_index: 1, item: createIssue },
	{ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 4 }, output: [] } },
);
const finished = () => sse(
	{ type: "response.output_item.done", output_index: 0, item: { ...createIssue, output: envelope } },
	{ type: "response.output_text.delta", delta: "Done: PHA-812." },
	{ type: "response.completed", response: { usage: { input_tokens: 20, output_tokens: 6 } } },
);
const request: AgentModelRequest = { agentId: "phaseo-desktop", instructions: "Help.", messages: [{ role: "user", content: "File a bug" }], tools: [{ id: "ask_user", description: "Ask the person", parameters: { type: "object" } }], context: undefined };

function setup(decision: ApprovalDecision, responses: Response[], settings: ConnectionsTurn["settings"] = { handles: ["linear"] }) {
	const fetcher = vi.fn(async () => responses.shift()!);
	const activities: AgentActivity[] = [], saved: unknown[] = [], text: string[] = [];
	const onApproval = vi.fn(async () => decision);
	const run = () => generateWithConnections({
		request, url: "https://api.example/v1/responses", headers: { Authorization: "Bearer owned" }, body: { model: "owned/model", prompt_cache_key: "phaseo-desktop:chat" },
		fetcher: fetcher as unknown as typeof fetch, signal: new AbortController().signal, onText: delta => text.push(delta), httpError: async response => new Error(`HTTP ${response.status}`),
		turn: { handles: ["linear"], connections: [linear], settings, saveSettings: next => saved.push(next), onApproval, onActivity: activity => activities.push(activity) },
	});
	const bodies = () => fetcher.mock.calls.map(call => JSON.parse(String((call as unknown as [string, RequestInit])[1].body)));
	return { run, fetcher, bodies, activities, saved, text, onApproval };
}

describe("Phaseo Chat with connections", () => {
	it("sends the chat's connections as phaseo:mcp tools on the Responses API, beside its own tools", async () => {
		const { run, bodies } = setup("accept", [sse({ type: "response.output_text.delta", delta: "Hi" }, { type: "response.completed", response: {} })], { handles: ["linear"], alwaysAllow: { linear: ["list_issues"] } });
		expect((await run()).message).toEqual({ role: "assistant", content: "Hi" });
		const [body] = bodies();
		expect(body).toMatchObject({ model: "owned/model", stream: true, instructions: "Help.", input: [{ role: "user", content: "File a bug" }], prompt_cache_key: "phaseo-desktop:chat" });
		expect(body.tools).toEqual([
			{ type: "function", name: "ask_user", description: "Ask the person", parameters: { type: "object" } },
			{ type: "phaseo:mcp", server: "linear", require_approval: { mode: "unless_read_only", never: { tool_names: ["list_issues"] } } },
		]);
	});

	it("asks before a handed-back call, then sends the approval and streams the rest into the same answer", async () => {
		const { run, bodies, activities, text, onApproval } = setup("accept", [handedBack(), finished()]);
		const response = await run();
		expect(onApproval).toHaveBeenCalledWith("Run Create issue in Linear?", expect.stringContaining("\"title\": \"Bug\""), { always: "Always allow this tool in this chat" }, { ask: true });
		expect(response.message).toEqual({ role: "assistant", content: "Filing it.\n\nDone: PHA-812." });
		expect(text.join("")).toBe("Filing it.\n\nDone: PHA-812.");
		expect(response.usage).toMatchObject({ input_tokens: 30, output_tokens: 10 });
		const continuation = bodies()[1];
		expect(continuation.input).toEqual([
			{ role: "user", content: "File a bug" },
			{ role: "assistant", content: "Filing it." },
			{ type: "function_call", call_id: "call_1", name: "linear__create_issue", arguments: "{\"title\":\"Bug\"}" },
			{ type: "mcp_approval_response", approval_request_id: "call_1", approve: true },
		]);
		// The row: waiting, running, then the result's identifier.
		expect(activities.map(activity => [activity.title, activity.status, activity.text.split("\n")[0]])).toEqual([
			["Linear: Create issue", "running", "Waiting for approval"],
			["Linear: Create issue", "running", "Running"],
			["Linear: Create issue", "completed", "PHA-812"],
		]);
		expect(activities.at(-1)).toMatchObject({ id: "call_1", serviceUrl: "https://mcp.linear.app/mcp" });
		expect(activities.at(-1)?.text).toContain("Result\n{\n  \"identifier\": \"PHA-812\"");
	});

	it("sends a denial, and keeps nothing", async () => {
		const denied = sse({ type: "response.output_item.done", output_index: 0, item: { ...createIssue, output: JSON.stringify({ status: "error", error: "mcp_approval_denied" }) } }, { type: "response.output_text.delta", delta: "Okay, I won't." }, { type: "response.completed", response: {} });
		const { run, bodies, activities, saved } = setup("decline", [handedBack(), denied]);
		expect((await run()).message.content).toBe("Filing it.\n\nOkay, I won't.");
		expect(bodies()[1].input.at(-1)).toEqual({ type: "mcp_approval_response", approval_request_id: "call_1", approve: false });
		expect(activities.at(-1)?.text.split("\n")[0]).toBe("Denied");
		expect(saved).toEqual([]);
	});

	it("keeps \"Always allow\" with the chat and sends it from the next request on", async () => {
		const { run, bodies, saved } = setup("always", [handedBack(), finished()]);
		await run();
		expect(saved).toEqual([{ handles: ["linear"], alwaysAllow: { linear: ["create_issue"] } }]);
		expect(bodies()[1].tools.at(-1)).toEqual({ type: "phaseo:mcp", server: "linear", require_approval: { mode: "unless_read_only", never: { tool_names: ["create_issue"] } } });
	});

	it("shows calls the gateway ran without asking, and hands the loop only its own tools", async () => {
		const ran = sse(
			{ type: "response.output_item.done", output_index: 0, item: { ...createIssue, name: "linear__list_issues", output: envelope } },
			{ type: "response.output_item.done", output_index: 1, item: { type: "function_call", call_id: "ask_1", name: "ask_user", arguments: "{\"question\":\"Which team?\"}" } },
			{ type: "response.completed", response: {} },
		);
		const { run, onApproval, activities } = setup("accept", [ran]);
		const response = await run();
		expect(onApproval).not.toHaveBeenCalled();
		expect(response.message.toolCalls).toEqual([{ id: "ask_1", name: "ask_user", input: { question: "Which team?" } }]);
		expect(activities).toEqual([expect.objectContaining({ title: "Linear: List issues", status: "completed" })]);
	});

	it("doesn't ask about a handed-back call in a turn that also calls the loop's own tools", async () => {
		const mixed = sse(
			{ type: "response.output_item.done", output_index: 0, item: createIssue },
			{ type: "response.output_item.done", output_index: 1, item: { type: "function_call", call_id: "ask_1", name: "ask_user", arguments: "{}" } },
			{ type: "response.completed", response: {} },
		);
		const { run, onApproval, activities, fetcher } = setup("accept", [mixed]);
		expect((await run()).message.toolCalls).toHaveLength(1);
		expect(onApproval).not.toHaveBeenCalled(); expect(fetcher).toHaveBeenCalledTimes(1);
		expect(activities.at(-1)?.text.split("\n")[0]).toBe("Not run");
	});

	it("turns the loop's history into Responses input", () => {
		expect(responsesInput([
			{ role: "system", content: "Rules" },
			{ role: "user", content: [{ type: "text", text: "Look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] },
			{ role: "assistant", content: "", toolCalls: [{ id: "q1", name: "ask_user", input: { question: "Which?" } }] },
			{ role: "tool", toolCallId: "q1", name: "ask_user", content: "This one" },
		])).toEqual([
			{ role: "system", content: "Rules" },
			{ role: "user", content: [{ type: "input_text", text: "Look" }, { type: "input_image", image_url: "data:image/png;base64,AA" }] },
			{ type: "function_call", call_id: "q1", name: "ask_user", arguments: "{\"question\":\"Which?\"}" },
			{ type: "function_call_output", call_id: "q1", output: "This one" },
		]);
	});

	it("reports a stream that fails or stops early", async () => {
		await expect(readResponsesStream(sse({ type: "response.failed", response: { error: { message: "Upstream failed" } } }), () => {})).rejects.toThrow("Upstream failed");
		await expect(readResponsesStream(sse({ type: "response.output_text.delta", delta: "Hal" }), () => {})).rejects.toThrow("ended before it finished");
		await expect(readResponsesStream(sse({ type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } }), () => {})).rejects.toThrow("output limit");
	});
});
