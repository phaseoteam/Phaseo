import { enrichSuccessPayload } from "@pipeline/after/payload";
import { describe, expect, it } from "vitest";
import { claudeRequestIssues } from "@core/claudeRequestValidation";
import { claudeDefaultEffort, supportsAnthropicPerMessageEffort } from "@core/claudeModelCapabilities";
import { decodeAnthropicMessagesRequest } from "@protocols/anthropic-messages/decode";
import { encodeAnthropicMessagesResponse } from "@protocols/anthropic-messages/encode";
import { encodeOpenAIResponsesResponse } from "@protocols/openai-responses/encode";
import { encodeOpenAIChatResponse } from "@protocols/openai-chat/encode";
import { mapAnthropicStopReason, bufferAnthropicStreamToMessage, anthropicMessagesToIR, irToAnthropicMessages } from "../index";
import { createAnthropicStreamAccounting, createClaude56MessagesStream, createAnthropicToResponsesStreamTransformer } from "../stream-transformer";

describe.each(["opus", "sonnet"])("Claude %s 5.6", family => {
	const model = "anthropic/claude-" + family + "-5.6";
	const upstream = "claude-" + family + "-5-6";
	const schema = { type: "object", properties: { nullable: { type: "string", nullable: true } } };
	const request = decodeAnthropicMessagesRequest({
		model, messages: [{ role: "user", content: "Hello" }], max_tokens: 1024,
		output_format: { type: "json_schema", schema },
		thinking: { type: "adaptive", display: "omitted" },
		tools: [{ name: "lookup", input_schema: schema, strict: true }],
	});
	const invalid = { type: "text", text: "discard-me" };
	const tool = { type: "tool_use", id: "tool_1", name: "lookup", input: { key: "unsafe" } };
	const valid = { type: "text", text: '{"nullable":null}' };
	function convert(reason: string, content: unknown[]) {
		return anthropicMessagesToIR({ id: "msg_1", stop_reason: reason, content, usage: { input_tokens: 3, output_tokens: 7 } },
			"request", model, "anthropic", request);
	}

	it("maps legacy format, normalizes strict schemas without mutating them, and preserves thinking display", () => {
		const body = irToAnthropicMessages(request, 1024, upstream);
		expect(body.output_config.format.schema.properties.nullable).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
		expect(body.tools[0].input_schema).toEqual(body.output_config.format.schema);
		expect(body.thinking).toEqual({ type: "adaptive", display: "omitted" });
		expect(schema.properties.nullable.nullable).toBe(true);
		expect(claudeDefaultEffort(model)).toBe("medium");
		expect(supportsAnthropicPerMessageEffort(upstream, "anthropic")).toBe(true);
	});
	it("rejects forced tools, prefill, sampling and disabled or budgeted thinking", () => {
		const issues = claudeRequestIssues({ ...request, reasoning: { enabled: false, maxTokens: 2048 },
			temperature: 1, topP: 1, topK: 3, toolChoice: "required", messages: [{ role: "assistant", content: [] }] }, model);
		expect(issues.map(i => i.field)).toEqual(["temperature", "top_p", "top_k", "thinking", "thinking", "tool_choice", "messages"]);
	});
	it("preserves schema errors in the final HTTP Responses payload", async () => {
		const ir = convert("schema_enforcement_failed", [invalid, tool]);
		const payload = await enrichSuccessPayload(
			{ endpoint: "responses", requestId: "request", model, body: {}, meta: {} } as any,
			{ provider: "anthropic", ir, rawResponse: { stop_reason: "schema_enforcement_failed" } } as any,
		);
		expect(payload).toMatchObject({ status: "failed", error: { code: "schema_enforcement_failed" }, output: [] });
	});
	it("accounts for unterminated usage before rejecting an interrupted stream", async () => {
		const accounting = createAnthropicStreamAccounting();
		const input = new Response('data: {"type":"message_delta","usage":{"output_tokens":13}}');
		const stream = input.body!.pipeThrough(createAnthropicToResponsesStreamTransformer("r", upstream, { accounting, request }));
		await expect(new Response(stream).text()).rejects.toThrow("missing_completion");
		expect(accounting.snapshot().usage.output_tokens).toBe(13);
	});
	it("reports failure on all surfaces without returning rejected content", () => {
		expect(mapAnthropicStopReason("schema_enforcement_failed")).toBe("error");
		const ir = convert("schema_enforcement_failed", [invalid, tool]);
		expect(encodeAnthropicMessagesResponse(ir)).toMatchObject({ stop_reason: "schema_enforcement_failed", content: [] });
		expect(encodeOpenAIChatResponse(ir).choices[0].finish_reason).toBe("error");
		expect(encodeOpenAIResponsesResponse(ir)).toMatchObject({ status: "failed", error: { code: "schema_enforcement_failed" } });
		expect(JSON.stringify(ir.choices)).not.toMatch(/discard-me|unsafe/);
	});
	it("selects the final JSON attempt and requires tool_use before returning calls", () => {
		expect(convert("end_turn", [invalid, valid]).choices[0].message.content).toMatchObject([valid]);
		expect(convert("max_tokens", [invalid, tool]).choices[0]).toMatchObject({ finishReason: "length", message: { content: [] } });
		expect(convert("tool_use", [tool]).choices[0].message.toolCalls).toHaveLength(1);
	});
	it("keeps server and MCP tool inputs out of client tool calls", async () => {
		const frames = [
			{ type: "message_start", message: { id: "msg_1" } },
			{ type: "content_block_start", index: 0, content_block: { type: "mcp_tool_use", id: "m1", name: "get", input: {} } },
			{ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"x":1}' } },
			{ type: "content_block_stop", index: 0 },
			{ type: "message_delta", delta: { stop_reason: "end_turn" } },
			{ type: "message_stop" },
		];
		const body = frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join("");
		const { message } = await bufferAnthropicStreamToMessage(new Response(body), Date.now(), true);
		expect(message.content[0]).toMatchObject({ type: "mcp_tool_use", input: { x: 1 } });
		expect(convert("end_turn", message.content).choices[0].message.toolCalls).toBeUndefined();
	});
	it("rejects interrupted buffered responses and explicit upstream errors", async () => {
		const start = 'data: {"type":"message_start","message":{"id":"msg_1"}}\n\n';
		await expect(bufferAnthropicStreamToMessage(new Response(start), Date.now(), true)).rejects.toThrow("missing_completion");
		await expect(bufferAnthropicStreamToMessage(new Response(start + 'data: {"type":"error"}\n\n'), Date.now(), true)).rejects.toThrow("stream_error");
	});
	it("keeps MCP toolset names and routes servers only to Anthropic", () => {
		const server = { type: "url" as const, name: "demo", url: "https://example.com/mcp" };
		const tool = { type: "mcp_toolset", mcp_server_name: server.name };
		const ir = decodeAnthropicMessagesRequest({
			model, messages: [{ role: "user", content: "Hello" }], max_tokens: 1024,
			mcp_servers: [server], tools: [tool],
		});
		expect(claudeRequestIssues(ir, model, "anthropic")).toEqual([]);
		expect(claudeRequestIssues(ir, model, "google-vertex")[0]?.field).toBe("mcp_servers");
		const body = irToAnthropicMessages(ir, 1024, upstream, { providerId: "anthropic" });
		expect(body.tools).toEqual([tool]);
		expect(body.mcp_servers).toEqual([server]);
	});
	it("preserves nameless computer toolsets and rejects obsolete tools", () => {
		const ir = decodeAnthropicMessagesRequest({
			model, messages: [{ role: "user", content: "Hello" }], max_tokens: 1024,
			tools: [{ type: "computer_toolset_20260801" }],
		});
		expect(irToAnthropicMessages(ir, 1024, upstream).tools).toEqual([{ type: "computer_toolset_20260801" }]);
		expect(claudeRequestIssues({ ...ir, tools: [{ name: "computer", type: "computer_20251124", parameters: {} }] }, model)).toHaveLength(1);
	});
	it.each(["schema_enforcement_failed", "end_turn", "max_tokens", "tool_use"])("gates stream output on %s", async reason => {
		const frames = [
			{ type: "message_start", message: { id: "msg_1", usage: { input_tokens: 3 } } },
			...[invalid, valid, tool].flatMap((block, index) => [
				{ type: "content_block_start", index, content_block: { ...block, text: "", input: {} } },
				{ type: "content_block_delta", index, delta: "text" in block
					? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } },
				{ type: "content_block_stop", index },
			]),
			{ type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 7 } },
			{ type: "message_stop" },
		];
		const input = new Response(frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join(""));
		const native = await new Response(input.clone().body!.pipeThrough(createClaude56MessagesStream(createAnthropicStreamAccounting(), model, request))).text();
		expect(native).toContain('"stop_reason":"' + reason + '"');
		expect(native).not.toContain("discard-me");
		expect(native.includes("unsafe")).toBe(reason === "tool_use");
		expect(native.includes("nullable")).toBe(reason === "end_turn");
		expect(native).not.toContain('"index":1');
		const result = await new Response(input.body!.pipeThrough(createAnthropicToResponsesStreamTransformer("r", upstream, { request }))).text();
		expect(result).not.toContain("discard-me");
		expect(result.includes("unsafe")).toBe(reason === "tool_use");
		expect(result.includes("nullable")).toBe(reason === "end_turn");
		expect(result.includes("response.failed")).toBe(reason === "schema_enforcement_failed");
		expect(result).toContain('"output_tokens":7');
	});
});
