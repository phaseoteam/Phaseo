import { describe, expect, it } from "vitest";
import { enrichSuccessPayload, extractFinishReason, formatClientPayload } from "./payload";
import { openAIResponsesToIR } from "@executors/_shared/text-generate/openai-compat/transform";
import { openReasoningState } from "@core/reasoning-state";

describe("enrichSuccessPayload model selection", () => {
	it("returns sealed reasoning in a buffered response with native items", async () => {
		const output = [{ type: "reasoning", id: "rs_1", summary: [], encrypted_content: "provider-state" }, { type: "clock_call", id: "clock_1", call_id: "call_1" }];
		const rawResponse = { id: "resp_1", status: "completed", output };
		const ir = openAIResponsesToIR(rawResponse, "req_1", "openai/gpt-6.3-astra", "openai");
		const payload = await enrichSuccessPayload({ endpoint: "responses", requestId: "req_1", model: "openai/gpt-6.3-astra", body: {}, meta: {} } as any, { provider: "openai", ir, rawResponse } as any);
		expect(openReasoningState(payload.output[0].encrypted_content)).toMatchObject({ value: "provider-state", model: "openai/gpt-6.3-astra" });
		expect(payload.output[1]).toEqual(output[1]);
	});
	it("keeps native Decisions answer arrays and usage details in the final payload", () => {
		const answers = [{ type: "predicate", name: null, probability: 0.8 }];
		const payload = formatClientPayload({
			ctx: { endpoint: "decisions", body: { questions: [] }, requestId: "req_native", meta: {} } as any,
			result: { provider: "openai" } as any,
			includeMeta: false,
			payload: {
			model: "openai/gpt-6-luna", answers,
			usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12,
				input_tokens_details: { cached_tokens: 3, cache_write_tokens: 4 },
				output_tokens_details: { reasoning_tokens: 1 } },
			},
		});
		expect(payload.answers).toEqual(answers);
		expect(payload.usage.input_tokens_details).toMatchObject({ cached_tokens: 3, cache_write_tokens: 4 });
		expect(payload.usage.output_tokens_details.reasoning_tokens).toBe(1);
	});
	it("backfills assistant phase from IR when raw output message omits it", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_phase_backfill",
			model: "openai/gpt-5",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "openai",
			ir: {
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						phase: "final_answer",
						content: [{ type: "text", text: "done" }],
					},
					finishReason: "stop",
				}],
				usage: {
					inputTokens: 1,
					outputTokens: 1,
					totalTokens: 2,
				},
			},
			rawResponse: {
				id: "resp_phase_backfill",
				model: "gpt-5",
				output: [{
					type: "message",
					id: "msg_1",
					status: "completed",
					role: "assistant",
					content: [{ type: "output_text", text: "done", annotations: [] }],
				}],
				usage: {
					input_tokens: 1,
					output_tokens: 1,
					total_tokens: 2,
				},
			},
		};

		const payload = await enrichSuccessPayload(ctx, result);
		expect(payload.output[0].phase).toBe("final_answer");
	});

	it("uses IR usage mapping when raw usage aliases conflict", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_usage_conflict",
			model: "google/gemma-3-27b:free",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "google-ai-studio",
			ir: {
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						content: [{ type: "text", text: "hello" }],
					},
					finishReason: "stop",
				}],
				usage: {
					inputTokens: 552,
					outputTokens: 2150,
					totalTokens: 2702,
				},
			},
			rawResponse: {
				id: "resp_native_usage_conflict",
				model: "gemma-3-27b-it",
				output: [],
				usage: {
					prompt_tokens: 552,
					completion_tokens: 2150,
					total_tokens: 2702,
					input_tokens: 552,
					output_tokens: 0,
				},
			},
		};

		const payload = await enrichSuccessPayload(ctx, result);
		expect(payload.usage.input_tokens).toBe(552);
		expect(payload.usage.output_tokens).toBe(2150);
		expect(payload.usage.total_tokens).toBe(2702);
	});

	it("returns canonical usage meters and nested cache details", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_cached_subset",
			model: "x-ai/grok-4",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "x-ai",
			ir: {
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						content: [{ type: "text", text: "ok" }],
					},
					finishReason: "stop",
				}],
				usage: {
					inputTokens: 123,
					outputTokens: 9,
					totalTokens: 132,
					cachedInputTokens: 64,
				},
			},
			rawResponse: {
				id: "resp_cached_subset",
				model: "grok-4",
				output: [],
				usage: {
					input_tokens: 123,
					output_tokens: 9,
					total_tokens: 132,
					input_tokens_details: { cached_tokens: 64 },
				},
			},
		};

		const payload = await enrichSuccessPayload(ctx, result);
		expect(payload.usage.input_tokens).toBe(123);
		expect(payload.usage.output_tokens).toBe(9);
		expect(payload.usage.input_tokens_details).toEqual({ cached_tokens: 64 });
		expect(payload.usage.input_text_tokens).toBeUndefined();
		expect(payload.usage.cached_read_text_tokens).toBeUndefined();
	});

	it("returns canonical API model id for responses payloads", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_model",
			model: "openai/gpt-5-nano",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "openai",
			rawResponse: {
				id: "resp_native_1",
				model: "gpt-5-nano-2025-08-07",
				output: [],
				usage: {
					input_tokens: 1,
					output_tokens: 1,
					total_tokens: 2,
				},
			},
		};

		const payload = await enrichSuccessPayload(ctx, result);

		expect(payload.model).toBe("openai/gpt-5-nano");
		expect(payload.provider).toBe("openai");
		expect(payload.provider_id).toBe("openai");
	});

	it("preserves server tool usage meters on responses payload usage", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_server_tool_usage",
			model: "openai/gpt-4.1",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "openai",
			ir: {
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						content: [{ type: "text", text: "current time" }],
					},
					finishReason: "stop",
				}],
				usage: {
					inputTokens: 12,
					outputTokens: 4,
					totalTokens: 16,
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
			},
			rawResponse: null,
		};

		const payload = await enrichSuccessPayload(ctx, result);
		expect(payload.usage.server_tool_use).toEqual({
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

	it("includes assistant phase in fallback responses output", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_phase",
			model: "openai/gpt-5.3-codex",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "openai",
			ir: {
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						phase: "final_answer",
						content: [{ type: "text", text: "done" }],
					},
					finishReason: "stop",
				}],
				usage: {
					inputTokens: 1,
					outputTokens: 1,
					totalTokens: 2,
				},
			},
			rawResponse: null,
		};

		const payload = await enrichSuccessPayload(ctx, result);
		expect(payload.output[0]).toMatchObject({
			type: "message",
			role: "assistant",
			phase: "final_answer",
		});
	});

	it("emits output_audio in fallback responses output when IR contains audio parts", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_audio",
			model: "google/lyria-3-pro-preview",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "google-ai-studio",
			ir: {
				choices: [{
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
				}],
				usage: {
					inputTokens: 5,
					outputTokens: 7,
					totalTokens: 12,
				},
			},
			rawResponse: null,
		};

		const payload = await enrichSuccessPayload(ctx, result);
		const message = payload.output[0];
		expect(message.type).toBe("message");
		expect(message.role).toBe("assistant");
		expect(Array.isArray(message.content)).toBe(true);
		expect(message.content.some((item: any) => item.type === "output_audio")).toBe(true);
		expect(message.content).toContainEqual({
			type: "output_audio",
			b64_json: "UklGRlIAAABXQVZFZm10",
			mime_type: "audio/wav",
			format: "wav",
		});
	});

	it("falls back to IR output when raw responses output is present but empty", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_test_image_fallback",
			model: "google/gemini-2.5-flash-image",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "google-ai-studio",
			ir: {
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						content: [
							{ type: "text", text: "tiny blue square" },
							{
								type: "image",
								source: "data",
								data: "aW1hZ2UtYnl0ZXM=",
								mimeType: "image/png",
							},
						],
					},
					finishReason: "stop",
				}],
				usage: {
					inputTokens: 5,
					outputTokens: 7,
					totalTokens: 12,
				},
			},
			rawResponse: {
				id: "resp_empty_output",
				model: "gemini-2.5-flash-image",
				output: [],
				usage: {
					input_tokens: 5,
					output_tokens: 7,
					total_tokens: 12,
				},
			},
		};

		const payload = await enrichSuccessPayload(ctx, result);
		expect(payload.output).toHaveLength(1);
		expect(payload.output[0]?.content).toContainEqual({
			type: "output_image",
			b64_json: "aW1hZ2UtYnl0ZXM=",
			mime_type: "image/png",
		});
	});

	it("surfaces pricing metadata at the top level for non-chat payloads", () => {
		const body = formatClientPayload({
			ctx: {
				endpoint: "embeddings",
				protocol: "openai.compat",
				requestId: "req_pricing_top_level",
			} as any,
			result: {
				provider: "google-ai-studio",
			} as any,
			payload: {
				object: "list",
				data: [],
				usage: {
					input_tokens: 12,
					total_tokens: 12,
					pricing_breakdown: {
						total_nanos: 123_000,
						total_cents: 0,
						currency: "USD",
						lines: [{ dimension: "input_text_tokens" }],
					},
				},
			},
			includeMeta: false,
		});

		expect(body.cost_nanos).toBe(123_000);
		expect(body.currency).toBe("USD");
		expect(body.pricing_lines).toEqual([{ dimension: "input_text_tokens" }]);
		expect(body.usage?.pricing_breakdown?.total_nanos).toBe(123_000);
	});

	it("serializes timing metadata on moderation responses when requested", () => {
		const body = formatClientPayload({
			ctx: {
				endpoint: "moderations",
				protocol: "openai.moderations",
				requestId: "req_moderation_timing",
			} as any,
			result: { provider: "openai" } as any,
			payload: {
				id: "req_moderation_timing",
				model: "omni-moderation-latest",
				results: [],
				meta: {
					latency_ms: 41,
					generation_ms: 17,
				},
			},
			includeMeta: true,
		});

		expect(body).toMatchObject({
			object: "moderation",
			id: "req_moderation_timing",
			meta: { latency_ms: 41, generation_ms: 17 },
		});
	});

	it("includes the selected provider on chat completions payloads", () => {
		const body = formatClientPayload({
			ctx: {
				endpoint: "chat.completions",
				protocol: "openai.chat.completions",
				requestId: "req_provider_chat",
				model: "minimax/minimax-m3",
				body: {},
				meta: {},
			} as any,
			result: {
				provider: "minimax",
				ir: {
					choices: [{
						index: 0,
						message: {
							role: "assistant",
							content: [{ type: "text", text: "OK" }],
						},
						finishReason: "stop",
					}],
					usage: {
						inputTokens: 1,
						outputTokens: 1,
						totalTokens: 2,
					},
				},
			} as any,
			payload: {
				id: "req_provider_chat",
				model: "minimax/minimax-m3",
				choices: [{
					index: 0,
					message: { role: "assistant", content: "OK" },
					finish_reason: "stop",
				}],
				usage: {
					input_tokens: 1,
					output_tokens: 1,
					total_tokens: 2,
				},
			},
			includeMeta: false,
		});

		expect(body.provider).toBe("minimax");
		expect(body.provider_id).toBe("minimax");
	});

	it("keeps the message refusal and annotations on chat completions payloads", () => {
		const annotations = [{ type: "url_citation", url_citation: { url: "https://example.com/a", title: "A", start_index: 0, end_index: 2 } }];
		const body = formatClientPayload({
			ctx: { endpoint: "chat.completions", protocol: "openai.chat.completions", requestId: "req_chat_refusal", model: "openai/gpt-5", body: {}, meta: {} } as any,
			result: { provider: "openai", ir: { choices: [] } } as any,
			payload: {
				id: "req_chat_refusal",
				model: "openai/gpt-5",
				choices: [
					{ index: 0, message: { role: "assistant", content: "OK", annotations }, finish_reason: "stop" },
					{ index: 1, message: { role: "assistant", content: "", refusal: "I can't help with that." }, finish_reason: "stop" },
				],
			},
			includeMeta: false,
		});

		expect(body.choices[0].message).toMatchObject({ annotations, refusal: null });
		expect(body.choices[1].message).toMatchObject({ annotations: [], refusal: "I can't help with that." });
	});

	it("returns the observed Standard tier after a Priority fallback", () => {
		const body = formatClientPayload({
			ctx: {
				endpoint: "chat.completions",
				protocol: "openai.chat.completions",
				requestId: "req_mistral_fallback",
				model: "z-ai/glm-5.2",
				body: { service_tier: "priority" },
				meta: {},
			} as any,
			result: {
				provider: "mistral",
				ir: {
					serviceTier: "standard",
					choices: [],
					usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, serviceTier: "standard" },
				},
			} as any,
			payload: { service_tier: "priority", choices: [] },
			includeMeta: false,
		});

		expect(body.service_tier).toBe("standard");
		expect(body.usage?.service_tier).toBe("standard");
	});

	it("removes generic raw Responses tool_call items from client payloads", async () => {
		const ctx: any = {
			endpoint: "responses",
			protocol: "openai.responses",
			requestId: "req_datetime",
			model: "openai/gpt-5.4-nano",
			body: {},
			meta: {},
		};
		const result: any = {
			provider: "openai",
			ir: {
				choices: [{
					index: 0,
					message: {
						role: "assistant",
						content: [],
						toolCalls: [{
							id: "call_datetime",
							name: "gateway_datetime",
							arguments: "{\"timezones\":[\"UTC\"]}",
						}],
					},
					finishReason: "tool_calls",
				}],
				usage: {
					inputTokens: 5,
					outputTokens: 7,
					totalTokens: 12,
				},
			},
			rawResponse: {
				id: "resp_datetime",
				model: "gpt-5.4-nano",
				status: "completed",
				output: [
					{
						type: "function_call",
						call_id: "call_datetime",
						name: "gateway_datetime",
						arguments: "{\"timezones\":[\"UTC\"]}",
					},
					{
						type: "tool_call",
						id: "fc_shadow",
						name: "tool_call",
						arguments: "{\"timezones\":[\"UTC\"]}",
					},
				],
			},
		};

		const payload = await enrichSuccessPayload(ctx, result);
		expect(payload.finish_reason).toBe("tool_calls");
		expect(payload.output).toEqual([
			{
				type: "function_call",
				call_id: "call_datetime",
				name: "gateway_datetime",
				arguments: "{\"timezones\":[\"UTC\"]}",
			},
		]);
	});

	it("treats named Responses tool_call output as tool-call completion", () => {
		expect(extractFinishReason({
			status: "completed",
			output: [{
				type: "tool_call",
				id: "call_datetime",
				name: "gateway_datetime",
				arguments: "{\"timezones\":[\"UTC\"]}",
			}],
		})).toBe("tool_calls");

		expect(extractFinishReason({
			status: "completed",
			output: [{
				type: "tool_call",
				id: "placeholder",
				name: "tool_call",
			}],
		})).toBe("stop");
	});
});
