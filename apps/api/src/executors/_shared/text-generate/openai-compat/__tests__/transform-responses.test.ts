// Purpose: Shared OpenAI-compatible text adapter and transformations.
// Why: Consolidates OpenAI-style quirks across many providers.
// How: Maps IR to OpenAI formats and normalizes streaming events.

// Unit tests for Responses API transformations
import { describe, expect, it } from "vitest";
import { capabilitySupportsReasoning, irToOpenAIResponses, openAIResponsesToIR } from "../transform";
import { applyJsonSchemaFallback } from "../quirks/structured";
import { openReasoningState, sealEffortRecord } from "@core/reasoning-state";
import { hasUsableIRChatResponse } from "@pipeline/surfaces/empty-response";
import { encodeOpenAIResponsesResponse } from "@protocols/openai-responses/encode";
import { decodeOpenAIResponsesRequest } from "@protocols/openai-responses/decode";

it("preserves OpenAI Responses media references when sending to OpenAI", () => {
	const block = { type: "input_audio", file_id: "file-123", prompt_cache_breakpoint: { mode: "explicit" } };
	const request = irToOpenAIResponses({ model: "openai/gpt-6.3-astra", stream: false, messages: [{ role: "user", content: [{ type: "responses_media", modality: "audio", block }] }] }, "gpt-6.3-astra", "openai");
	expect(request.input[0].content).toEqual([block]);
});

it("sends the persistent reasoning deadline without inventing an effort", () => {
	const request = irToOpenAIResponses({ model: "openai/gpt-6.3-astra", stream: false, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], reasoning: { persistentDeadline: "24h" }, tools: [{ name: "clock", type: "clock", parameters: {}, raw: { type: "clock" } }] }, "gpt-6.3-astra", "openai");
	expect(request.reasoning).toEqual({ experimental: { persistent: { deadline: "24h" } } });
	expect(request.tools).toEqual([{ type: "clock" }]);
});

it("keeps ordinary user content around a verbatim Responses item", () => {
	const item = { type: "configuration_update", reasoning: { experimental: { persistent: { deadline: "24h" } } } };
	const request = irToOpenAIResponses({ model: "openai/gpt-6.3-astra", stream: false, messages: [{
		role: "user", content: [{ type: "text", text: "before" }, { type: "responses_item", item }, { type: "text", text: "after" }],
	}] }, "gpt-6.3-astra", "openai");
	expect(request.input).toEqual([
		{ type: "message", role: "user", content: [{ type: "input_text", text: "before" }] },
		item,
		{ type: "message", role: "user", content: [{ type: "input_text", text: "after" }] },
	]);
});

describe("openAIResponsesToIR", () => {
	it("seals reasoning provenance while preserving native output order", () => {
		const output = [{ type: "reasoning", id: "rs_1", summary: [], encrypted_content: "provider-secret-state" }, { type: "clock_call", id: "clock_1", call_id: "call_1" }];
		const ir = openAIResponsesToIR({ id: "resp_1", status: "completed", output }, "req_1", "openai/gpt-6.3-astra", "openai");
		const encoded = encodeOpenAIResponsesResponse(ir).output;
		const reasoning = encoded[0] as Record<string, any>;
		expect(reasoning.encrypted_content).not.toBe("provider-secret-state");
		expect(openReasoningState(reasoning.encrypted_content)).toMatchObject({ value: "provider-secret-state", model: "openai/gpt-6.3-astra", provider: "openai" });
		expect(encoded[1]).toEqual(output[1]);
		const same = irToOpenAIResponses({ model: ir.model, stream: false, messages: [ir.choices[0].message] }, "gpt-6.3-astra", "openai");
		const other = irToOpenAIResponses({ model: "openai/gpt-6.2-astra", stream: false, messages: [ir.choices[0].message] }, "gpt-6.2-astra", "openai");
		expect(same.input[0]).toMatchObject({ type: "reasoning", encrypted_content: "provider-secret-state" });
		expect(other.input.some((item: any) => item.type === "reasoning")).toBe(false);
		const decoded = decodeOpenAIResponsesRequest({ model: "openai/gpt-6.2-astra", input: encoded } as any);
		const otherFromClient = irToOpenAIResponses(decoded, "gpt-6.2-astra", "openai");
		expect(otherFromClient.input.some((item: any) => item.type === "reasoning")).toBe(false);
		const sameFromClient = irToOpenAIResponses(decoded, "gpt-6.3-astra", "openai");
		expect(sameFromClient.input.some((item: any) => item.type === "reasoning" && item.encrypted_content === "provider-secret-state")).toBe(true);
	});
	it("preserves native items after a function call in encoded output and replay", () => {
		const output = [
			{ type: "function_call", call_id: "call_1", name: "lookup", arguments: "{}" },
			{ type: "clock_call", id: "clock_1", call_id: "clock_call_1" },
		];
		const ir = openAIResponsesToIR({ id: "resp_order", status: "completed", output }, "req-order", "gpt-6.3-astra", "openai");
		expect(encodeOpenAIResponsesResponse(ir).output).toEqual(output);
		expect(irToOpenAIResponses({ model: ir.model, stream: false, messages: [ir.choices[0].message] }, "gpt-6.3-astra", "openai").input).toEqual(output);
	});
	it("retains a client video call in a buffered response", () => {
		const item = { type: "video_read_call", id: "vrc_1", call_id: "call_1", execution: "client", video_id: "clip" };
		const ir = openAIResponsesToIR({ id: "resp_video", status: "completed", output: [item] }, "req-video", "gpt-6.3-astra", "openai");
		expect(hasUsableIRChatResponse(ir)).toBe(true);
		expect(encodeOpenAIResponsesResponse(ir).output).toEqual([item]);
	});
	it.each([[], [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Partial" }] }]])("preserves an expired deadline, including for empty output", (output) => {
		const ir = openAIResponsesToIR({ id: "resp_deadline", status: "incomplete", incomplete_details: { reason: "reasoning_deadline_exceeded" }, output }, "req-deadline", "gpt-6.3-astra", "openai");
		expect(ir.choices[0]).toMatchObject({ finishReason: "length", finishDetail: "reasoning_deadline_exceeded" });
	});
	it("keeps the gateway's Claude effort record on the message, not as reasoning", () => {
		// Buffered Claude replies (Vertex non-streaming) go through this converter.
		const ir = openAIResponsesToIR({
			id: "resp_effort",
			status: "completed",
			output: [
				{ type: "reasoning", id: "rs_effort", summary: [], encrypted_content: sealEffortRecord({ effort: "low", base: "high" }) },
				{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done" }] },
			],
		}, "req-effort", "claude-sonnet-5-5", "google-vertex");

		const message = ir.choices[0].message;
		expect(message.effortRecord).toEqual({ effort: "low", base: "high" });
		expect(message.content).toEqual([{ type: "text", text: "Done" }]);
	});

	it("maps official incomplete status, refusal, annotations, and current usage details", () => {
		const ir = openAIResponsesToIR({
			id: "resp_incomplete",
			status: "incomplete",
			incomplete_details: { reason: "content_filter" },
			output: [{
				type: "message",
				role: "assistant",
				content: [
					{
						type: "output_text",
						text: "Partial",
						annotations: [{ type: "url_citation", url: "https://example.com" }],
					},
					{ type: "refusal", refusal: "Cannot continue." },
				],
			}],
			usage: {
				input_tokens: 10,
				output_tokens: 4,
				total_tokens: 14,
				input_tokens_details: { cached_tokens: 6, cache_write_tokens: 2, audio_tokens: 3 },
				output_tokens_details: { reasoning_tokens: 1, audio_tokens: 2 },
			},
		}, "req-1", "gpt-5.6-sol", "openai");

		expect(ir.choices[0].finishReason).toBe("content_filter");
		expect(ir.choices[0].message.refusal).toBe("Cannot continue.");
		expect(ir.choices[0].message.content[0]).toMatchObject({
			type: "text",
			annotations: [{ type: "url_citation", url: "https://example.com" }],
		});
		expect(ir.usage).toMatchObject({
			cachedInputTokens: 6,
			reasoningTokens: 1,
			_ext: { cachedWriteTokens: 2, inputAudioTokens: 3, outputAudioTokens: 2 },
		});
	});
	describe("Z.AI Reasoning Format", () => {
		it("should convert Z.AI multi-message response to reasoning + message", () => {
			// Simulate Z.AI's response format: two message items instead of reasoning + message
			const zaiResponse = {
				id: "resp_123",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [
							{
								type: "output_text",
								text: "Let me think through this step by step...",
							},
						],
					},
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [
							{
								type: "output_text",
								text: "The answer is 8.",
							},
						],
					},
				],
				usage: {
					input_tokens: 10,
					output_tokens: 20,
					total_tokens: 30,
				},
			};

			const ir = openAIResponsesToIR(zaiResponse, "req_123", "glm-4-7-flash", "z-ai");

			// Should have 1 choice with both reasoning_text and text content parts
			expect(ir.choices.length).toBe(1);

			const choice = ir.choices[0];
			expect(choice.message.content.length).toBe(2);

			// First part should be reasoning_text
			const reasoningPart = choice.message.content.find((p) => p.type === "reasoning_text");
			expect(reasoningPart).toBeDefined();
			expect(reasoningPart?.text).toBe("Let me think through this step by step...");

			// Second part should be text
			const textPart = choice.message.content.find((p) => p.type === "text");
			expect(textPart).toBeDefined();
			expect(textPart?.text).toBe("The answer is 8.");

			// Usage should be extracted
			expect(ir.usage).toBeDefined();
			expect(ir.usage?.inputTokens).toBe(10);
			expect(ir.usage?.outputTokens).toBe(20);
			expect(ir.usage?.totalTokens).toBe(30);
		});

		it("should handle Z.AI response with output_items field", () => {
			const zaiResponse = {
				id: "resp_456",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output_items: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [{ type: "output_text", text: "Reasoning content" }],
					},
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [{ type: "output_text", text: "Final answer" }],
					},
				],
				usage: {
					input_tokens: 5,
					output_tokens: 10,
					total_tokens: 15,
				},
			};

			const ir = openAIResponsesToIR(zaiResponse, "req_456", "glm-4-7-flash", "zai");

			expect(ir.choices.length).toBe(1);
			expect(ir.choices[0].message.content.some((p) => p.type === "reasoning_text")).toBe(true);
		});

		it("should not modify single message responses", () => {
			const singleMessageResponse = {
				id: "resp_789",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [{ type: "output_text", text: "Just one message" }],
					},
				],
				usage: {
					input_tokens: 5,
					output_tokens: 5,
					total_tokens: 10,
				},
			};

			const ir = openAIResponsesToIR(singleMessageResponse, "req_789", "glm-4-7-flash", "z-ai");

			// Should have 1 choice with only text content
			expect(ir.choices.length).toBe(1);
			expect(ir.choices[0].message.content.length).toBe(1);
			expect(ir.choices[0].message.content[0].type).toBe("text");
			expect(ir.choices[0].message.content[0].text).toBe("Just one message");
		});

		it("should handle properly formatted reasoning responses", () => {
			const properResponse = {
				id: "resp_abc",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "reasoning",
						output_index: 0,
						content: [{ type: "output_text", text: "Reasoning..." }],
					},
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [{ type: "output_text", text: "Answer" }],
					},
				],
				usage: {
					input_tokens: 5,
					output_tokens: 5,
					total_tokens: 10,
				},
			};

			const ir = openAIResponsesToIR(properResponse, "req_abc", "glm-4-7-flash", "z-ai");

			// Should have 1 choice with both reasoning_text and text parts
			expect(ir.choices.length).toBe(1);
			expect(ir.choices[0].message.content.some((p) => p.type === "reasoning_text")).toBe(true);
			expect(ir.choices[0].message.content.some((p) => p.type === "text")).toBe(true);
		});
	});

	describe("Non-Z.AI Providers", () => {
		it("should handle OpenAI Responses API format normally", () => {
			const openaiResponse = {
				id: "resp_openai",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [{ type: "output_text", text: "Hello from OpenAI" }],
					},
				],
				usage: {
					input_tokens: 3,
					output_tokens: 5,
					total_tokens: 8,
				},
			};

			const ir = openAIResponsesToIR(openaiResponse, "req_openai", "gpt-4", "openai");

			expect(ir.choices.length).toBe(1);
			expect(ir.choices[0].message.content.length).toBe(1);
			expect(ir.choices[0].message.content[0].type).toBe("text");
			expect(ir.choices[0].message.content[0].text).toBe("Hello from OpenAI");
			expect(ir.provider).toBe("openai");
		});

		it("does not map generic Responses tool_call items into executable function calls", () => {
			const openaiResponse = {
				id: "resp_tool_call_marker",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "function_call",
						id: "fc_datetime",
						call_id: "call_datetime",
						name: "gateway_datetime",
						arguments: "{\"timezones\":[\"UTC\"]}",
					},
					{
						type: "tool_call",
						id: "tc_unknown",
						status: "completed",
					},
				],
			};

			const ir = openAIResponsesToIR(openaiResponse, "req_openai", "gpt-5.4-nano", "openai");

			expect(ir.choices[0]?.message.toolCalls).toEqual([
				{
					id: "call_datetime",
					name: "gateway_datetime",
					arguments: "{\"timezones\":[\"UTC\"]}",
				},
			]);
		});

		it("maps named provider Responses tool_call items into executable function calls", () => {
			const openaiResponse = {
				id: "resp_provider_tool_call",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "tool_call",
						id: "tc_datetime",
						call_id: "call_datetime",
						function: {
							name: "gateway_datetime",
							arguments: "{\"timezones\":[\"UTC\"]}",
						},
					},
				],
			};

			const ir = openAIResponsesToIR(openaiResponse, "req_poolside", "laguna-xs-2.1", "poolside");

			expect(ir.choices[0]?.finishReason).toBe("tool_calls");
			expect(ir.choices[0]?.message.toolCalls).toEqual([
				{
					id: "call_datetime",
					name: "gateway_datetime",
					arguments: "{\"timezones\":[\"UTC\"]}",
				},
			]);
		});

		it("keeps Responses output items on one IR choice even when output_index differs", () => {
			const openaiResponse = {
				id: "resp_laguna_tool",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "reasoning",
						output_index: 0,
						content: [{ type: "output_text", text: "Need the current time." }],
					},
					{
						type: "function_call",
						output_index: 1,
						id: "fc_datetime",
						call_id: "call_datetime",
						name: "gateway_datetime",
						arguments: "{}",
					},
				],
			};

			const ir = openAIResponsesToIR(openaiResponse, "req_laguna", "laguna-xs-2.1", "poolside");

			expect(ir.choices).toHaveLength(1);
			expect(ir.choices[0]?.finishReason).toBe("tool_calls");
			expect(ir.choices[0]?.message.content).toEqual([
				{ type: "reasoning_text", text: "Need the current time." },
			]);
			expect(ir.choices[0]?.message.toolCalls).toEqual([
				{
					id: "call_datetime",
					name: "gateway_datetime",
					arguments: "{}",
				},
			]);
		});

		it("maps cached and multimodal usage details into IR usage", () => {
			const openaiResponse = {
				id: "resp_usage",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [{ type: "output_text", text: "ok" }],
					},
				],
				usage: {
					input_tokens: 90,
					output_tokens: 30,
					total_tokens: 120,
					input_tokens_details: {
						cached_tokens: 40,
						cache_creation_input_tokens: 9,
						input_images: 3,
					},
					output_tokens_details: {
						reasoning_tokens: 8,
						output_images: 2,
					},
				},
			};

			const ir = openAIResponsesToIR(openaiResponse, "req_usage", "gpt-4.1-mini", "openai");
			expect(ir.usage?.cachedInputTokens).toBe(40);
			expect(ir.usage?.cachedReadTokensAreSubsetOfInput).toBe(true);
			expect(ir.usage?.reasoningTokens).toBe(8);
			expect(ir.usage?._ext?.inputImageTokens).toBe(3);
			expect(ir.usage?._ext?.outputImageTokens).toBe(2);
			expect(ir.usage?._ext?.cachedWriteTokens).toBe(9);
		});

		it("maps server-side web search usage into IR usage", () => {
			const openaiResponse = {
				id: "resp_search_usage",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [{ type: "output_text", text: "ok" }],
					},
				],
				usage: {
					input_tokens: 90,
					output_tokens: 30,
					total_tokens: 120,
					server_tool_use: {
						datetime_requests: 1,
						web_search_requests: 2,
						web_fetch_requests: 3,
						advisor_requests: 1,
						image_generation_requests: 1,
						apply_patch_requests: 1,
					},
				},
			};

			const ir = openAIResponsesToIR(openaiResponse, "req_search_usage", "gpt-4.1-mini", "openai");
			expect(ir.usage?._ext?.serverToolUse).toEqual({
				datetime_requests: 1,
				web_search_requests: 2,
				web_fetch_requests: 3,
				advisor_requests: 1,
				image_generation_requests: 1,
				apply_patch_requests: 1,
			});
		});

		it("preserves assistant message phase from responses output", () => {
			const openaiResponse = {
				id: "resp_openai",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						phase: "final_answer",
						content: [{ type: "output_text", text: "Hello from OpenAI" }],
					},
				],
			};

			const ir = openAIResponsesToIR(openaiResponse, "req_openai", "gpt-5.3-codex", "openai");

			expect(ir.choices[0].message.phase).toBe("final_answer");
		});

		it("parses output_image and output_audio blocks from responses message content", () => {
			const response = {
				id: "resp_media",
				object: "response",
				status: "completed",
				created_at: 1234567890,
				output: [
					{
						type: "message",
						output_index: 0,
						role: "assistant",
						content: [
							{
								type: "output_image",
								b64_json: "aW1hZ2UtYnl0ZXM=",
								mime_type: "image/png",
							},
							{
								type: "output_audio",
								b64_json: "YXVkaW8tYnl0ZXM=",
								mime_type: "audio/wav",
							},
						],
					},
				],
			};

			const ir = openAIResponsesToIR(response, "req_media", "gemini-2.5-flash-image", "google-ai-studio");
			expect(ir.choices).toHaveLength(1);
			expect(ir.choices[0]?.message.content).toEqual([
				{
					type: "image",
					source: "data",
					data: "aW1hZ2UtYnl0ZXM=",
					mimeType: "image/png",
				},
				{
					type: "audio",
					source: "data",
					data: "YXVkaW8tYnl0ZXM=",
					format: "wav",
				},
			]);
		});
	});
});

describe("irToOpenAIResponses", () => {
	it("uses Xiaomi's native Responses API input shape", () => {
		const request = irToOpenAIResponses({
			model: "xiaomi/mimo-v2.6-pro",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hello" }],
			}],
			stream: true,
		} as any, "mimo-v2.6-pro-ultraspeed", "xiaomi");

		expect(request.model).toBe("mimo-v2.6-pro-ultraspeed");
		expect(request.input).toEqual([{
			type: "message",
			role: "user",
			content: [{ type: "input_text", text: "hello" }],
		}]);
		expect(request).not.toHaveProperty("messages");
		expect(request).not.toHaveProperty("input_items");
	});

	it("preserves cache_control markers for explicit cache providers", () => {
		const request = irToOpenAIResponses({
			model: "qwen/qwen3.7-max",
			messages: [{
				role: "user",
				content: [{
					type: "text",
					text: "stable context",
					cacheControl: { type: "ephemeral" },
				}],
			}],
			stream: false,
		} as any, "qwen3.7-max", "alibaba-cloud");

		expect(request.input_items).toBeUndefined();
		expect(request.input[0].content).toEqual([
			{
				type: "input_text",
				text: "stable context",
				cache_control: { type: "ephemeral" },
			},
		]);
	});

	it("preserves native web search tools and tool choice", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-4.1",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Find the latest news." }],
			}],
			stream: false,
			tools: [{
				name: "web_search_preview",
				type: "web_search_preview",
				parameters: {},
				raw: {
					type: "web_search_preview",
					search_context_size: "medium",
				},
			}],
			toolChoice: { name: "web_search_preview" },
		} as any, "gpt-4.1", "openai");

		expect(request.tools).toEqual([{
			type: "web_search_preview",
			search_context_size: "medium",
		}]);
		expect(request.tool_choice).toBe("web_search_preview");
	});

	it("passes web_search_options through to upstream responses requests", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-4.1",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Find the latest news." }],
			}],
			stream: false,
			webSearchOptions: {
				search_context_size: "high",
			},
		} as any, "gpt-4.1", "openai");

		expect(request.web_search_options).toEqual({
			search_context_size: "high",
		});
	});

	it("enables Meta native web search from web_search_options on responses requests", () => {
		const request = irToOpenAIResponses({
			model: "meta/muse-spark-1.1",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Find the latest news." }],
			}],
			stream: false,
			webSearchOptions: {
				search_context_size: "high",
			},
		} as any, "muse-spark-1.1", "meta");

		expect(request.input).toBeDefined();
		expect(request.input_items).toBeUndefined();
		expect(request.web_search_options).toEqual({
			search_context_size: "high",
		});
		expect(request.tools).toEqual([{
			type: "web_search_preview",
			search_context_size: "high",
		}]);
	});

	it("does not allow Meta web_search_options to inject an arbitrary tool", () => {
		const request = irToOpenAIResponses({
			model: "meta/muse-spark-1.1",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Find the latest news." }],
			}],
			stream: false,
			webSearchOptions: {
				type: "function",
				name: "attacker_tool",
				parameters: { type: "object" },
				search_context_size: "high",
				user_location: {
					type: "approximate",
					country: "GB",
					secret: "must-not-pass-through",
				},
			},
		} as any, "muse-spark-1.1", "meta");

		expect(request.tools).toEqual([{
			type: "web_search_preview",
			search_context_size: "high",
			user_location: {
				type: "approximate",
				country: "GB",
			},
		}]);
	});

	it("maps Meta reasoning effort and stateful responses fields", () => {
		const request = irToOpenAIResponses({
			model: "meta/muse-spark-1.1",
			messages: [
				{
					role: "developer",
					content: [{ type: "text", text: "Use terse bullet points." }],
				},
				{
					role: "user",
					content: [{ type: "text", text: "Plan the migration." }],
				},
			],
			stream: false,
			previousResponseId: "resp_prev_meta",
			reasoning: {
				effort: "xhigh",
			},
		} as any, "muse-spark-1.1", "meta");

		expect(request.input).toEqual([
			{
				type: "message",
				role: "developer",
				content: [{ type: "input_text", text: "Use terse bullet points." }],
			},
			{
				type: "message",
				role: "user",
				content: [{ type: "input_text", text: "Plan the migration." }],
			},
		]);
		expect(request.input_items).toBeUndefined();
		expect(request.previous_response_id).toBe("resp_prev_meta");
		expect(request.reasoning_effort).toBe("xhigh");
		expect(request.reasoning).toBeUndefined();
	});

	it("preserves Meta multimodal and file inputs in Responses format", () => {
		const request = irToOpenAIResponses({
			model: "meta/muse-spark-1.2",
			messages: [{
				role: "user",
				content: [
					{ type: "text", text: "Compare these inputs." },
					{ type: "image", source: "url", data: "https://example.com/chart.png" },
					{ type: "video", source: "url", url: "https://example.com/demo.mp4" },
					{ type: "audio", source: "url", data: "https://example.com/note.mp3", format: "mp3" },
					{ type: "provider_block", block: { type: "input_file", file_url: "https://example.com/report.pdf" } },
				],
			}],
			stream: false,
		} as any, "muse-spark-1.2", "meta");

		expect(request.input[0].content).toEqual([
			{ type: "input_text", text: "Compare these inputs." },
			{ type: "input_image", image_url: "https://example.com/chart.png" },
			{ type: "input_video", video_url: "https://example.com/demo.mp4" },
			{ type: "input_audio", input_audio: { url: "https://example.com/note.mp3", format: "mp3" } },
			{ type: "input_file", file_url: "https://example.com/report.pdf" },
		]);
	});

	it("maps DeepSeek Vision image inputs to the documented Responses shape", () => {
		const request = irToOpenAIResponses({
			model: "deepseek/deepseek-v4-flash-vision-exp",
			messages: [{
				role: "user",
				content: [
					{ type: "text", text: "Read this chart." },
					{ type: "image", source: "url", data: "https://example.com/chart.png", detail: "low" },
				],
			}],
			stream: false,
		} as any, "deepseek-v4-flash-vision-exp", "deepseek");

		expect(request.input).toEqual([{
			type: "message",
			role: "user",
			content: [
				{ type: "input_text", text: "Read this chart." },
				{ type: "input_image", image_url: "https://example.com/chart.png", detail: "low" },
			],
		}]);
	});

	it("maps Meta disabled reasoning to minimal effort", () => {
		const request = irToOpenAIResponses({
			model: "meta/muse-spark-1.1",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Answer directly." }],
			}],
			stream: false,
			reasoning: {
				enabled: false,
			},
		} as any, "muse-spark-1.1", "meta");

		expect(request.reasoning_effort).toBe("minimal");
		expect(request.reasoning).toBeUndefined();
	});

	it("clamps Meta reasoning effort aliases to the supported range", () => {
		const minRequest = irToOpenAIResponses({
			model: "meta/muse-spark-1.1",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Answer directly." }],
			}],
			stream: false,
			reasoning: {
				effort: "none",
			},
		} as any, "muse-spark-1.1", "meta");
		const maxRequest = irToOpenAIResponses({
			model: "meta/muse-spark-1.1",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Think deeply." }],
			}],
			stream: false,
			reasoning: {
				effort: "max",
			},
		} as any, "muse-spark-1.1", "meta");

		expect(minRequest.reasoning_effort).toBe("minimal");
		expect(maxRequest.reasoning_effort).toBe("xhigh");
	});

	it("passes image generation raw request options through to upstream responses requests", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-image-2",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "make an image" }],
			}],
			stream: false,
			modalities: ["text", "image"],
			imageConfig: {
				aspectRatio: "16:9",
				imageSize: "1024x1024",
			},
			rawRequest: {
				quality: "high",
				background: "transparent",
				output_format: "png",
				output_compression: 80,
				moderation: "auto",
			},
		} as any, "gpt-image-2", "openai");

		expect(request.image_config).toEqual({
			aspect_ratio: "16:9",
			image_size: "1024x1024",
		});
		expect(request.quality).toBe("high");
		expect(request.background).toBe("transparent");
		expect(request.output_format).toBe("png");
		expect(request.output_compression).toBe(80);
		expect(request.moderation).toBe("auto");
	});

	it("preserves caller-provided OpenAI reasoning.summary", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5-nano",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hi" }],
			}],
			stream: false,
			reasoning: {
				effort: "low",
				summary: "detailed",
			},
		} as any, "gpt-5-nano", "openai");

		expect(request.reasoning).toBeDefined();
		expect(request.reasoning.effort).toBe("low");
		expect(request.reasoning.summary).toBe("detailed");
	});

	it("defaults OpenAI reasoning.summary to auto when omitted", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5-nano",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hi" }],
			}],
			stream: false,
			reasoning: {
				effort: "low",
			},
		} as any, "gpt-5-nano", "openai");

		expect(request.reasoning).toBeDefined();
		expect(request.reasoning.effort).toBe("low");
		expect(request.reasoning.summary).toBe("auto");
	});

	it("maps OpenAI service_tier=standard to default", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5-nano",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hi" }],
			}],
			stream: false,
			serviceTier: "standard",
		} as any, "gpt-5-nano", "openai");

		expect(request.service_tier).toBe("default");
	});

	it("normalizes Fireworks responses payload shape", () => {
		const request = irToOpenAIResponses({
			model: "fireworks/llama",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hello" }],
			}],
			stream: false,
			tools: [{
				name: "lookup",
				description: "Lookup records",
				parameters: { type: "object", properties: {} },
			}],
			toolChoice: { name: "lookup" },
			responseFormat: {
				type: "json_object",
			},
		} as any, "accounts/fireworks/models/llama-v3p3-70b-instruct", "fireworks");

		expect(request.input).toBeDefined();
		expect(request.input_items).toBeUndefined();
		expect(request.tools).toEqual([{
			type: "function",
			name: "lookup",
			description: "Lookup records",
			parameters: { type: "object", properties: {} },
		}]);
		expect(request.tool_choice).toEqual({
			type: "function",
			name: "lookup",
		});
		expect(request.response_format).toBeUndefined();
		expect(request.text).toEqual({
			format: { type: "json_object" },
		});
	});

	it("preserves function-tool strictness for OpenAI Responses", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5.4-nano",
			messages: [{ role: "user", content: [{ type: "text", text: "weather" }] }],
			stream: false,
			tools: [{ name: "lookup_weather", parameters: { type: "object" }, strict: true }],
		} as any, "gpt-5.4-nano", "openai");

		expect(request.tools).toEqual([{
			type: "function",
			name: "lookup_weather",
			description: undefined,
			parameters: { type: "object" },
			strict: true,
		}]);
	});

	it("normalizes Groq responses payload shape", () => {
		const request = irToOpenAIResponses({
			model: "groq/llama",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hello" }],
			}],
			stream: false,
			tools: [{
				name: "lookup",
				description: "Lookup records",
				parameters: { type: "object", properties: {} },
			}],
			toolChoice: { name: "lookup" },
			responseFormat: {
				type: "json_schema",
				name: "result",
				schema: {
					type: "object",
					properties: { answer: { type: "string" } },
					required: ["answer"],
				},
			},
			store: true,
			previousResponseId: "resp_prev_1",
			truncation: "auto",
			include: ["usage"],
			prompt: "reuse me",
			promptCacheKey: "cache_1",
			safetyIdentifier: "safety_1",
		} as any, "llama-3.3-70b-versatile", "groq");

		expect(request.input).toBeDefined();
		expect(request.input_items).toBeUndefined();
		expect(request.tools).toEqual([{
			type: "function",
			name: "lookup",
			description: "Lookup records",
			parameters: { type: "object", properties: {} },
		}]);
		expect(request.tool_choice).toEqual({
			type: "function",
			name: "lookup",
		});
		expect(request.response_format).toBeUndefined();
		expect(request.text).toEqual({
			format: {
				type: "json_schema",
				name: "result",
				schema: {
					type: "object",
					properties: { answer: { type: "string" } },
					required: ["answer"],
					additionalProperties: false,
				},
				strict: true,
			},
		});
		expect(request.store).toBeUndefined();
		expect(request.previous_response_id).toBeUndefined();
		expect(request.truncation).toBeUndefined();
		expect(request.include).toBeUndefined();
		expect(request.prompt).toBeUndefined();
		expect(request.prompt_cache_key).toBeUndefined();
		expect(request.safety_identifier).toBeUndefined();
	});

	it("preserves assistant phase when mapping IR messages to responses input", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5.3-codex",
			messages: [{
				role: "assistant",
				phase: "commentary",
				content: [{ type: "text", text: "intermediate step" }],
			}, {
				role: "user",
				content: [{ type: "text", text: "continue" }],
			}],
			stream: false,
		} as any, "gpt-5.3-codex", "openai");

		expect(Array.isArray(request.input)).toBe(true);
		expect(request.input[0]).toMatchObject({
			type: "message",
			role: "assistant",
			phase: "commentary",
		});
	});

	it("omits empty assistant wrapper messages for tool-only follow-up turns", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5.4-nano",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "Use the weather tool and then summarise weather in one concise sentence." }],
			}, {
				role: "assistant",
				content: [{ type: "text", text: "" }],
				toolCalls: [{
					id: "call_weather",
					name: "get_weather",
					arguments: "{\"city\":\"London\"}",
				}],
			}, {
				role: "tool",
				toolResults: [{
					toolCallId: "call_weather",
					content: "{\"city\":\"London\",\"temperature_c\":14,\"condition\":\"Cloudy\"}",
				}],
			}],
			stream: false,
			tools: [{
				name: "get_weather",
				description: "Get weather for a city.",
				parameters: {
					type: "object",
					properties: {
						city: { type: "string" },
					},
					required: ["city"],
				},
			}],
		} as any, "gpt-5.4-nano", "openai");

		expect(request.input).toEqual([
			{
				type: "message",
				role: "user",
				content: [{ type: "input_text", text: "Use the weather tool and then summarise weather in one concise sentence." }],
			},
			{
				type: "function_call",
				call_id: "call_weather",
				name: "get_weather",
				arguments: "{\"city\":\"London\"}",
			},
			{
				type: "function_call_output",
				call_id: "call_weather",
				output: "{\"city\":\"London\",\"temperature_c\":14,\"condition\":\"Cloudy\"}",
			},
		]);
	});

	it("passes OpenAI context_management from provider_options to upstream OpenAI request", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5-nano",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hello" }],
			}],
			stream: false,
			vendor: {
				openai: {
					context_management: {
						type: "compaction",
						compact_threshold: 0.65,
					},
				},
			},
		} as any, "gpt-5-nano", "openai");

		expect(request.context_management).toEqual([{
			type: "compaction",
			compact_threshold: 0.65,
		}]);
	});

	it("passes current OpenAI Responses cache, reasoning context, verbosity, and allowed-tools fields", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5.6-sol",
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			stream: false,
			reasoning: { effort: "high", context: "all_turns" },
			promptCacheOptions: { mode: "explicit", ttl: "30m" },
			textVerbosity: "low",
			toolChoice: { name: "allowed_tools" },
			vendor: {
				openai: {
					tool_choice: {
						type: "allowed_tools",
						mode: "required",
						tools: [{ type: "function", name: "lookup" }],
					},
				},
			},
		} as any, "gpt-5.6-sol", "openai-eu");

		expect(request.reasoning).toMatchObject({ effort: "high", context: "all_turns" });
		expect(request.prompt_cache_options).toEqual({ mode: "explicit", ttl: "30m" });
		expect(request.text).toMatchObject({ verbosity: "low" });
		expect(request.tool_choice).toEqual({
			type: "allowed_tools",
			mode: "required",
			tools: [{ type: "function", name: "lookup" }],
		});
	});

	it("re-emits native Responses tools without converting them to functions", () => {
		const tools = [
			{ name: "file_search", type: "file_search", parameters: {}, raw: { type: "file_search", vector_store_ids: ["vs_123"] } },
			{ name: "grammar", type: "custom", parameters: {}, raw: { type: "custom", name: "grammar", format: { type: "text" } } },
		];
		const request = irToOpenAIResponses({
			model: "openai/gpt-5.6-sol",
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			stream: false,
			tools,
		} as any, "gpt-5.6-sol", "openai");

		expect(request.tools).toEqual([
			{ type: "file_search", vector_store_ids: ["vs_123"] },
			{ type: "custom", name: "grammar", format: { type: "text" } },
		]);
	});

	it("passes async tools only to first-party OpenAI Responses providers", () => {
		const ir = {
			model: "openai/gpt-6-astra",
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			stream: false,
			tools: [
				{ name: "lookup", parameters: { type: "object" }, async: true },
				{ name: "wait", type: "custom", parameters: {}, async: true, raw: { type: "custom", name: "wait", format: { type: "text" }, async: true } },
				{ name: "shell", type: "custom", parameters: {}, async: true, raw: { type: "custom", async: true, custom: { name: "shell", description: "Run a command", format: { type: "text" } } } },
			],
		} as any;

		const openAIRequest = irToOpenAIResponses(ir, "gpt-6-astra", "openai");
		const compatibleRequest = irToOpenAIResponses(ir, "gpt-6-astra", "deepseek");
		const azureRequest = irToOpenAIResponses(ir, "gpt-6-astra", "openai", null, "azure");
		const xAIRequest = irToOpenAIResponses(ir, "gpt-6-astra", "openai", null, "x-ai");

		expect(openAIRequest.tools).toEqual([
			expect.objectContaining({ type: "function", name: "lookup", async: true }),
			expect.objectContaining({ type: "custom", name: "wait", async: true }),
			expect.objectContaining({ type: "custom", name: "shell", description: "Run a command", format: { type: "text" }, async: true }),
		]);
		expect(openAIRequest.tools[2].custom).toBeUndefined();
		expect(compatibleRequest.tools.every((tool: any) => tool.async === undefined)).toBe(true);
		expect(azureRequest.tools.every((tool: any) => tool.async === undefined)).toBe(true);
		expect(xAIRequest.tools.every((tool: any) => tool.async === undefined)).toBe(true);
	});

	it("round-trips Responses custom tool calls and outputs", () => {
		const decoded = openAIResponsesToIR({
			id: "resp_custom",
			status: "completed",
			output: [{
				type: "custom_tool_call",
				call_id: "call_custom",
				name: "grammar",
				input: "raw input",
			}],
		}, "req-custom", "gpt-5.6-sol", "openai");

		expect(decoded.choices[0].message.toolCalls).toEqual([{
			id: "call_custom",
			name: "grammar",
			arguments: "raw input",
			type: "custom",
		}]);

		const request = irToOpenAIResponses({
			model: "openai/gpt-5.6-sol",
			stream: false,
			messages: [
				{
					role: "assistant",
					content: [],
					toolCalls: decoded.choices[0].message.toolCalls,
				},
				{
					role: "tool",
					toolResults: [{
						toolCallId: "call_custom",
						content: "tool output",
						type: "custom",
					}],
				},
			],
		} as any, "gpt-5.6-sol", "openai");

		expect(request.input).toEqual([
			{ type: "custom_tool_call", call_id: "call_custom", name: "grammar", input: "raw input" },
			{ type: "custom_tool_call_output", call_id: "call_custom", output: "tool output" },
		]);
	});

	it("does not pass OpenAI context_management to non-OpenAI providers", () => {
		const request = irToOpenAIResponses({
			model: "groq/llama",
			messages: [{
				role: "user",
				content: [{ type: "text", text: "hello" }],
			}],
			stream: false,
			vendor: {
				openai: {
					context_management: {
						type: "compaction",
						compact_threshold: 0.65,
					},
				},
			},
		} as any, "llama-3.3-70b-versatile", "groq");

		expect(request.context_management).toBeUndefined();
	});

	it("treats assistant phase as optional when mapping IR messages to responses input", () => {
		const request = irToOpenAIResponses({
			model: "openai/gpt-5-nano",
			messages: [{
				role: "assistant",
				content: [{ type: "text", text: "final text without phase" }],
			}],
			stream: false,
		} as any, "gpt-5-nano", "openai");

		expect(Array.isArray(request.input)).toBe(true);
		expect(request.input[0]).toMatchObject({
			type: "message",
			role: "assistant",
		});
		expect("phase" in request.input[0]).toBe(false);
	});
});

describe("Alibaba Cloud Responses reasoning request contract", () => {
	it("maps reasoning effort to the OpenAI-compatible reasoning object", () => {
		const request = irToOpenAIResponses({
			model: "qwen3.8-max-0902",
			messages: [{ role: "user", content: [{ type: "text", text: "Plan the migration." }] }],
			stream: false,
			reasoning: { effort: "high" },
		} as any, "qwen3.8-max-0902", "alibaba-cloud");

		expect(request.reasoning).toEqual({ effort: "xhigh" });
	});
});

describe("capabilitySupportsReasoning", () => {
	it("reads the catalogue's top-level keys as well as nested allowlists", () => {
		expect(capabilitySupportsReasoning({ reasoning: true, tools: true })).toBe(true);
		expect(capabilitySupportsReasoning({ "reasoning.effort": { enum: ["low", "high"] } })).toBe(true);
		expect(capabilitySupportsReasoning({ params: ["reasoning", "tools"] })).toBe(true);
		expect(capabilitySupportsReasoning({ request: { params: { reasoning_effort: {} } } })).toBe(true);
		expect(capabilitySupportsReasoning({ reasoning: false, tools: true })).toBe(false);
		expect(capabilitySupportsReasoning({ tools: true, max_output_tokens: {} })).toBe(false);
		expect(capabilitySupportsReasoning(null)).toBe(false);
	});
});

describe("provider Responses quirks", () => {
	it("counts Meta web_search_call items as billable search queries", () => {
		// Meta reports searches only as web_search_call output items (https://dev.meta.ai/docs/search-grounding).
		const ir = openAIResponsesToIR({
			id: "resp_meta",
			status: "completed",
			output: [
				{ id: "ws_1", type: "web_search_call", status: "completed" },
				{ id: "ws_2", type: "web_search_call", status: "completed" },
				{ id: "ws_3", type: "web_search_call", status: "failed" },
				{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
			],
			usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
		}, "req_meta", "muse-spark-1.3", "meta");
		expect(ir.usage?._ext?.serverToolUse?.web_search_requests).toBe(2);
	});

	it("adds the schema instruction to a Responses system item as input_text", () => {
		const request: any = {
			input: [{ type: "message", role: "system", content: [{ type: "input_text", text: "Be terse." }] }],
			text: { format: { type: "json_schema", name: "a", schema: { type: "object" } } },
		};
		applyJsonSchemaFallback(request);
		expect(request.input[0].content).toHaveLength(1);
		expect(request.input[0].content[0].type).toBe("input_text");
		expect(request.input[0].content[0].text).toContain("The JSON must match this schema");

		const withoutText: any = {
			input: [{ type: "message", role: "system", content: [{ type: "input_image", image_url: "https://example.com/a.png" }] }],
			text: { format: { type: "json_schema", name: "a", schema: { type: "object" } } },
		};
		applyJsonSchemaFallback(withoutText);
		expect(withoutText.input[0].content[0].type).toBe("input_text");
	});
});

it.each([["cat ", 4], ["\u{1F408} ", 3], ["", 0]] as const)("rebases citations after %j and empty parts", (prefix, offset) => {
	const citation = { type: "url_citation", url: "https://example.org", start_index: 0, end_index: 3 };
	const file = { type: "file_citation", file_id: "file_1", filename: "dog.pdf", index: 0 };
	const content = [prefix, "", "dog"].map((text) => ({
		type: "output_text", text, annotations: text === "dog" ? [citation, file] : text ? [citation] : [],
	}));
	const ir = openAIResponsesToIR({ id: "resp_test", output: [{ type: "message", role: "assistant", content }] }, "req", "model", "openai");
	expect(ir.choices[0].message.content[0]).toMatchObject({
		text: prefix + "dog",
		annotations: [...(prefix ? [citation] : []), { ...citation, start_index: offset, end_index: offset + 3 }, { ...file, index: 0 }],
	});
	expect(citation.start_index).toBe(0);
});
