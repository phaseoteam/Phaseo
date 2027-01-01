// Purpose: Protocol adapter for client-facing payloads.
// Why: Keeps protocol encoding/decoding separate from provider logic.
// How: Maps between protocol payloads and IR structures.

// OpenAI Responses API - Encoder Tests
import { describe, it, expect } from "vitest";
import { encodeOpenAIResponsesResponse } from "../encode";
import type { IRChatResponse } from "@core/ir";

describe("encodeOpenAIResponsesResponse finish status", () => {
	it("preserves an expired persistent reasoning deadline", () => {
		const response = encodeOpenAIResponsesResponse({
			id: "req-1", model: "m", choices: [{ index: 0, message: { role: "assistant", content: [] }, finishReason: "length", finishDetail: "reasoning_deadline_exceeded" }],
		} as IRChatResponse);
		expect(response.status).toBe("incomplete");
		expect(response.incomplete_details).toEqual({ reason: "reasoning_deadline_exceeded" });
	});
	it.each([
		["length", "incomplete", { reason: "max_output_tokens" }],
		["content_filter", "incomplete", { reason: "content_filter" }],
		["stop", "completed", undefined],
		["tool_calls", "completed", undefined],
		["error", "failed", undefined],
	] as const)("encodes %s as %s with its incomplete reason", (finishReason, status, details) => {
		const response = encodeOpenAIResponsesResponse({
			id: "req-1",
			model: "m",
			choices: [{ index: 0, message: { role: "assistant", content: [{ type: "text", text: "x" }] }, finishReason }],
		} as IRChatResponse, "req-1");
		expect(response.status).toBe(status);
		expect(response.incomplete_details).toEqual(details);
	});
});

describe("encodeOpenAIResponsesResponse", () => {
	it("emits media before a following native item", () => {
		const item = { type: "video_read_call", call_id: "call_1" };
		const ir: IRChatResponse = { id: "req_media", model: "m", choices: [{ index: 0, message: { role: "assistant", content: [{ type: "image", source: "data", data: "AQ==", mimeType: "image/png" }, { type: "responses_item", item }] }, finishReason: "stop" }] };
		const output = encodeOpenAIResponsesResponse(ir).output;
		expect(output[0]).toMatchObject({ type: "message", content: [{ type: "output_image", b64_json: "AQ==" }] });
		expect(output[1]).toEqual(item);
	});

	it("keeps preceding media and tool calls around a native item", () => {
		const item = { type: "clock_call", call_id: "clock_1" };
		const ir: IRChatResponse = { id: "req_media", model: "m", choices: [{ index: 0, message: { role: "assistant", content: [{ type: "audio", source: "data", data: "AQ==", format: "wav" }, { type: "responses_item", item }], toolCalls: [{ id: "call_1", name: "lookup", arguments: "{}" }] }, finishReason: "tool_calls" }] };
		const output = encodeOpenAIResponsesResponse(ir).output;
		expect(output[0]).toMatchObject({ type: "message", content: [{ type: "output_audio", b64_json: "AQ==" }] });
		expect(output[1]).toEqual(item);
		expect(output[2]).toMatchObject({ type: "function_call", call_id: "call_1" });
	});
	it("should encode simple text response", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [{ type: "text", text: "Hello! How can I help?" }],
					},
					finishReason: "stop",
				},
			],
			usage: {
				promptTokens: 10,
				completionTokens: 7,
				totalTokens: 17,
			},
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.id).toBe("req-123");
		expect(response.nativeResponseId).toBe("resp-abc123");
		expect(response.model).toBe("gpt-4");
		expect(response.object).toBe("response");
		expect(response.output).toHaveLength(1);
		expect(response.output[0]).toEqual({
			type: "message",
			role: "assistant",
			content: [{ type: "output_text", text: "Hello! How can I help?", annotations: [] }],
		});
		expect(response.usage).toEqual({
			input_tokens: 10,
			output_tokens: 7,
			total_tokens: 17,
		});
	});

	it("should encode tool calls as function_call items", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [],
						toolCalls: [
							{
								id: "call_abc123",
								name: "get_weather",
								arguments: '{"location": "Paris"}',
							},
						],
					},
					finishReason: "tool_calls",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(1);
		expect(response.output[0]).toEqual({
			type: "function_call",
			call_id: "call_abc123",
			name: "get_weather",
			arguments: '{"location": "Paris"}',
		});
	});

	it("should encode assistant phase on message output items", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-5.3-codex",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						phase: "final_answer",
						content: [{ type: "text", text: "Done." }],
					},
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(1);
		expect(response.output[0].type).toBe("message");
		if (response.output[0].type === "message") {
			expect(response.output[0].phase).toBe("final_answer");
		}
	});

	it("should encode multiple tool calls", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [],
						toolCalls: [
							{
								id: "call_1",
								name: "get_weather",
								arguments: '{"location": "Paris"}',
							},
							{
								id: "call_2",
								name: "get_weather",
								arguments: '{"location": "London"}',
							},
						],
					},
					finishReason: "tool_calls",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(2);
		expect(response.output[0].type).toBe("function_call");
		expect(response.output[1].type).toBe("function_call");
		if (
			response.output[0].type === "function_call" &&
			response.output[1].type === "function_call"
		) {
			expect(response.output[0].call_id).toBe("call_1");
			expect(response.output[1].call_id).toBe("call_2");
		}
	});

	it("should handle response with both text and tool calls", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [{ type: "text", text: "Let me check that for you." }],
						toolCalls: [
							{
								id: "call_1",
								name: "search",
								arguments: "{}",
							},
						],
					},
					finishReason: "tool_calls",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(2);
		expect(response.output[0].type).toBe("message");
		expect(response.output[1].type).toBe("function_call");
	});

	it("should encode reasoning and main content as separate outputs", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [
							{ type: "reasoning_text", text: "Let me think about this..." },
							{ type: "text", text: "The answer is 42." },
						],
					},
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(2);

		// First output should be reasoning
		expect(response.output[0].type).toBe("reasoning");
		if (response.output[0].type === "reasoning") {
			expect(response.output[0].content).toHaveLength(1);
			// Reasoning text is a reasoning_text part, not output_text.
			expect(response.output[0].content[0]).toEqual({
				type: "reasoning_text",
				text: "Let me think about this...",
			});
		}

		// Second output should be the main message
		expect(response.output[1].type).toBe("message");
		if (response.output[1].type === "message") {
			expect(response.output[1].content).toEqual([
				{ type: "output_text", text: "The answer is 42.", annotations: [] },
			]);
		}
	});

	it("should handle multiple reasoning blocks", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [
							{ type: "reasoning_text", text: "Step 1..." },
							{ type: "reasoning_text", text: "Step 2..." },
							{ type: "text", text: "Final answer" },
						],
					},
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(3);
		expect(response.output[0].type).toBe("reasoning");
		expect(response.output[1].type).toBe("reasoning");
		expect(response.output[2].type).toBe("message");
	});

	it("should handle missing usage", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: [{ type: "text", text: "Test" }] },
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.usage).toBeUndefined();
	});

	it("should use fallback ID when nativeId is missing", () => {
		const ir: IRChatResponse = {
			id: "req-456",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: [{ type: "text", text: "Test" }] },
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-456");

		expect(response.id).toBe("req-456");
	});

	it("should handle empty content", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: [{ type: "text", text: "" }] },
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(1);
		expect(response.output[0].type).toBe("message");
		if (response.output[0].type === "message") {
			expect(response.output[0].content).toEqual([{ type: "output_text", text: "", annotations: [] }]);
		}
	});

	it("should handle null content when there are tool calls", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [],
						toolCalls: [
							{
								id: "call_1",
								name: "test",
								arguments: "{}",
							},
						],
					},
					finishReason: "tool_calls",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		// Should only have function_call, no message
		expect(response.output).toHaveLength(1);
		expect(response.output[0].type).toBe("function_call");
	});

	it("should encode refusal if present", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [],
						refusal: "I cannot help with that.",
					},
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(1);
		if (response.output[0].type === "message") {
			expect(response.output[0].content).toContainEqual({
				type: "refusal",
				refusal: "I cannot help with that.",
			});
		}
	});

	it("should include created timestamp", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: [{ type: "text", text: "Test" }] },
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.created_at).toBeGreaterThan(0);
		expect(typeof response.created_at).toBe("number");
	});

	it("should handle only reasoning without main content", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: [{ type: "reasoning_text", text: "Thinking..." }] },
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(1);
		expect(response.output[0].type).toBe("reasoning");
	});

	it("should handle content with no reasoning flag (defaults to main content)", () => {
		const ir: IRChatResponse = {
			id: "req-123",
			nativeId: "resp-abc123",
			model: "gpt-4",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: [{ type: "text", text: "Regular response" }] },
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-123");

		expect(response.output).toHaveLength(1);
		expect(response.output[0].type).toBe("message");
	});

	it("should encode audio parts as output_audio content blocks", () => {
		const ir: IRChatResponse = {
			id: "req-audio-123",
			nativeId: "resp-audio-123",
			model: "google/lyria-3-pro",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [
							{ type: "text", text: "Hook ready" },
							{
								type: "audio",
								source: "data",
								data: "UklGRlIAAABXQVZFZm10",
								format: "wav",
							},
						],
					},
					finishReason: "stop",
				},
			],
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-audio-123");
		expect(response.output).toHaveLength(1);
		expect(response.output[0].type).toBe("message");
		if (response.output[0].type === "message") {
			const audioPart = response.output[0].content.find((item: any) => item.type === "output_audio");
			expect(audioPart).toEqual({
				type: "output_audio",
				b64_json: "UklGRlIAAABXQVZFZm10",
				mime_type: "audio/wav",
				format: "wav",
			});
		}
	});

	it("should include server tool usage in responses usage when present", () => {
		const ir: IRChatResponse = {
			id: "req-server-tools",
			nativeId: "resp-server-tools",
			model: "openai/gpt-4.1",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: [{ type: "text", text: "Current time is 12:00." }],
					},
					finishReason: "stop",
				},
			],
			usage: {
				inputTokens: 21,
				outputTokens: 7,
				totalTokens: 28,
				_ext: {
					serverToolUse: {
						datetime_requests: 1,
						web_search_requests: 2,
						web_search_results: 14,
						web_search_extra_results: 4,
						web_fetch_requests: 1,
						advisor_requests: 1,
						image_generation_requests: 1,
						apply_patch_requests: 1,
					},
				},
			},
		};

		const response = encodeOpenAIResponsesResponse(ir, "req-server-tools");
		expect(response.usage?.server_tool_use).toEqual({
			datetime_requests: 1,
			web_search_requests: 2,
			web_search_results: 14,
			web_search_extra_results: 4,
			web_fetch_requests: 1,
			advisor_requests: 1,
			image_generation_requests: 1,
			apply_patch_requests: 1,
		});
	});
});
