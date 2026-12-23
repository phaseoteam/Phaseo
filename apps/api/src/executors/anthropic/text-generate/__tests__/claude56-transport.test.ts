import { afterEach, describe, expect, it, vi } from "vitest";
import { executeAnthropic } from "../index";
import { decodeAnthropicMessagesRequest } from "@protocols/anthropic-messages/decode";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../../tests/helpers/runtime";

vi.mock("@core/anthropic-user-profiles", () => ({
	anthropicUserProfileHeaders: async () => ({}),
	anthropicUserProfileApplies: () => false,
}));
afterEach(() => {
	vi.unstubAllGlobals();
	teardownTestRuntime();
});

describe.each(["opus", "sonnet"])("Claude %s 5.6 Messages transport", family => {
	it("forwards titles, inline tools, signed history and MCP pins without echoing credentials", async () => {
		setupRuntimeFromEnv({ ANTHROPIC_API_KEY: "test-key" } as any);
		const model = "anthropic/claude-" + family + "-5.6";
		const title = { type: "thinking", thinking: "", signature: "" };
		const events = [
			{ type: "message_start", message: { id: "msg_1", content: [] } },
			{ type: "content_block_start", index: 0, content_block: title },
			{ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Checking\n" } },
			{ type: "content_block_stop", index: 0 },
			{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
			{ type: "message_stop" },
		];
		const mock = vi.fn().mockResolvedValue(new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join(""), {
			headers: { "Content-Type": "text/event-stream" },
		}));
		vi.stubGlobal("fetch", mock);
		const pin = { name: "lookup", input_schema: { type: "object" } };
		const listing = { type: "mcp_tool_listing", mcp_server_name: "demo", tools: [pin] };
		const signed = { type: "thinking", thinking: "", signature: "test-signature" };
		const ir = decodeAnthropicMessagesRequest({
			model, stream: true, max_tokens: 512, thinking: { type: "adaptive", display: "titles", block_binding: { prefix_mismatch_behavior: "drop_block" } },
			output_config: { task_budget: { type: "tokens", total: 64000, remaining: 18000 } },
			tools: [{ type: "mcp_toolset", mcp_server_name: "demo", tools: [pin] }],
			mcp_servers: [{ name: "demo", type: "url", url: "https://example.com/mcp", authorization_token: "test-credential" }],
			messages: [
				{ role: "user", content: "First" },
				{ role: "assistant", content: [listing, signed, { type: "text", text: "Done" }] },
				{ role: "user", content: "Next" },
				{ role: "system", content: [{ type: "tool_removal", tool: { type: "tool_reference", name: "lookup" } }] },
			],
		} as any);
		const result = await executeAnthropic({
			ir, providerId: "anthropic", providerModelSlug: "claude-" + family + "-5-6",
			protocol: "anthropic.messages", endpoint: "messages", requestId: "req_test", workspaceId: "test",
			capability: "text.generate", byokMeta: [], pricingCard: null, meta: { echoUpstreamRequest: true },
		} as any);
		const init = mock.mock.calls[0][1];
		expect(init.headers["anthropic-beta"].split(",")).toEqual(expect.arrayContaining([
			"task-budgets-2026-03-13", "thinking-binding-controls-2026-08-01",
			"inline-tools-2026-09-15", "thinking-display-titles-2026-12-01", "mcp-client-2026-11-21",
		]));
		const body = JSON.parse(init.body);
		expect(body.output_config.task_budget).toEqual({ type: "tokens", total: 64000, remaining: 18000 });
		expect(body.thinking.block_binding).toEqual({ prefix_mismatch_behavior: "drop_block" });
		expect(body.messages[1].content.slice(0, 2)).toEqual([listing, signed]);
		expect(body.tools[0].tools).toEqual([pin]);
		expect(body.mcp_servers[0].authorization_token).toBe("test-credential");
		expect(result.mappedRequest).not.toContain("test-credential");
		if (result.kind !== "stream") throw new Error("expected stream");
		expect(await new Response(result.stream).text()).toContain("Checking");
	});
});
