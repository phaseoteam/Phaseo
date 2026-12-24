import { enrichSuccessPayload } from "@pipeline/after/payload";
import { ANTHROPIC_REASONING_FORMAT, canReplayReasoning } from "@core/reasoning-state";
import { normalizeClaudeSchema } from "../schemaPolicy";
import { AnthropicMessagesSchema } from "@core/schemas";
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
	it.each(["fast", "priority"] as const)("limits %s to global Vertex Opus", serviceTier => {
		for (const provider of ["google-vertex", "google-vertex-eu", "anthropic", "anthropic-aws", "amazon-bedrock"]) {
			const issues = claudeRequestIssues({ ...request, serviceTier }, model, provider);
			expect(issues.some(issue => issue.field === "service_tier")).toBe(family !== "opus" || provider !== "google-vertex");
		}
	});

	it("keeps the task countdown separate from reasoning and structured output controls", () => {
		const task_budget = { type: "tokens" as const, total: 20000, remaining: 0 };
		const block_binding = { prefix_mismatch_behavior: "error" as const };
		const raw = { model, max_tokens: 512, messages: [{ role: "user" as const, content: "Hi" }],
			thinking: { type: "adaptive" as const, block_binding },
			output_config: { effort: "high" as const, task_budget, format: { type: "json_schema" as const, schema } } };
		expect(AnthropicMessagesSchema.safeParse(raw).success).toBe(true);
		expect(AnthropicMessagesSchema.safeParse({ ...raw, thinking: { type: "disabled", block_binding } }).success).toBe(false);
		const ir = decodeAnthropicMessagesRequest(raw);
		expect(irToAnthropicMessages(ir, 512, upstream)).toMatchObject({
			thinking: { type: "adaptive", block_binding },
			output_config: { effort: "high", task_budget, format: { type: "json_schema" } },
		});
		expect(claudeRequestIssues(ir, model, "amazon-bedrock").map(issue => issue.field)).toContain("output_config");
		expect(claudeRequestIssues(ir, model, "google-vertex")).toEqual([]);
		expect(AnthropicMessagesSchema.safeParse({ ...raw, output_config: { task_budget: { ...task_budget, total: 19999 } } }).success).toBe(false);
		expect(AnthropicMessagesSchema.safeParse({ ...raw, thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "ignore" } } }).success).toBe(false);
	});

	it("rejects provider-managed fallbacks instead of silently dropping them", () => {
		const result = AnthropicMessagesSchema.safeParse({
			model, max_tokens: 128, messages: [{ role: "user", content: "Hello" }], fallbacks: [{ model: upstream }],
		});
		expect(result.error?.issues.map(issue => issue.path)).toContainEqual(["fallbacks"]);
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
	it.each(["model_context_window_exceeded", "max_tokens"])("preserves %s when buffering Messages", async stop_reason => {
		const events = [
			{ type: "message_start", message: { id: "m", content: [] } },
			{ type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 7 } },
			{ type: "message_stop" },
		];
		const response = new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""));
		const { message } = await bufferAnthropicStreamToMessage(response, Date.now(), true);
		const ir = anthropicMessagesToIR(message, "r", model, "anthropic", request);
		expect(encodeAnthropicMessagesResponse(ir).stop_reason).toBe(stop_reason);
		expect(encodeOpenAIChatResponse(ir).choices[0].finish_reason).toBe("length");
		expect(encodeOpenAIResponsesResponse(ir)).toMatchObject({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
		expect(mapAnthropicStopReason(stop_reason)).toBe("length");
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
	it("preserves image inputs and the provider token count", () => {
		const image = { type: "image" as const, source: { type: "url" as const, url: "https://example.com/screen.png" } };
		const ir = decodeAnthropicMessagesRequest({ model, max_tokens: 512, messages: [{ role: "user", content: [image] }] });
		expect(irToAnthropicMessages(ir, 512, upstream).messages[0].content[0]).toMatchObject(image);
		const response = anthropicMessagesToIR({ id: "img", content: [{ type: "text", text: "[2450,1000]" }],
			stop_reason: "end_turn", usage: { input_tokens: 4784, output_tokens: 8 } }, "r", model, "anthropic", ir);
		expect(response.usage?.inputTokens).toBe(4784);
		expect(response.choices[0].message.content[0]).toMatchObject({ text: "[2450,1000]" });
	});
	it("does not replay signed 5.6 thinking across models or providers", () => {
		const origin = { format: ANTHROPIC_REASONING_FORMAT, provider: "anthropic", model };
		expect(canReplayReasoning(origin, { model: upstream, providerId: "anthropic" })).toBe(true);
		expect(canReplayReasoning(origin, { model: upstream, providerId: "google-vertex" })).toBe(false);
		expect(canReplayReasoning(origin, { model: upstream.replace("-6", "-5"), providerId: "anthropic" })).toBe(false);
	});
	it("removes vendor annotations only at schema positions", () => {
		expect(normalizeClaudeSchema({ "x-note": "skip", properties: { "x-data": { type: "string", "x-note": "skip" } } }))
			.toEqual({ properties: { "x-data": { type: "string" } } });
	});
	it("keeps inline tool edits in order and requests streaming titles", () => {
		const edits = [
			{ type: "tool_removal", tool: { type: "tool_reference", name: "old" } },
			{ type: "tool_addition", tool: { type: "tool_definition", definition: { name: "new", input_schema: { type: "object" } } } },
		];
		const raw = { model, max_tokens: 1024, stream: true, thinking: { type: "adaptive", display: "titles" },
			messages: [{ role: "user", content: "Hi" }, { role: "system", content: edits }] };
		const parsed = AnthropicMessagesSchema.parse(raw);
		const ir = decodeAnthropicMessagesRequest(parsed as any);
		const body = irToAnthropicMessages(ir, 1024, upstream, { providerId: "anthropic" });
		expect(body.messages[1]).toMatchObject({ role: "system", content: edits });
		expect(body.thinking.display).toBe("titles");
		expect(claudeRequestIssues(ir, model, "google-vertex").map(i => i.field)).toEqual(["messages"]);
		expect(AnthropicMessagesSchema.safeParse({ ...raw, stream: false }).success).toBe(false);
	});
	it("preserves refusal categories in buffered Messages", async () => {
		const stop_details = { type: "refusal", category: "general_harms" };
		const input_transformations = [{ type: "thinking_dropped", path: "messages.1.content.0", reason: "prefix_binding_mismatch" }];
		const events = [{ type: "message_start", message: { id: "m", input_transformations } },
			{ type: "message_delta", delta: { stop_reason: "refusal", stop_details } }, { type: "message_stop" }];
		const { message } = await bufferAnthropicStreamToMessage(new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("")), Date.now(), true);
		const ir = anthropicMessagesToIR(message, "r", model, "anthropic", request);
		expect(encodeAnthropicMessagesResponse(ir)).toMatchObject({ stop_reason: "refusal", stop_details, input_transformations });
	});
	it("keeps MCP toolset names and routes servers only to Anthropic", () => {
		const server = { type: "url" as const, name: "demo", url: "https://example.com/mcp", authorization_token: "test-only" };
		const tool = { type: "mcp_toolset", mcp_server_name: server.name, tools: [{ name: "lookup", input_schema: { type: "object" } }] };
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
