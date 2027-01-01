import { describe, expect, it } from "vitest";
import { countRequestMediaInputs, keepStreamServerToolMeters, mergeBillAndPayloadUsage, shapeUsageForClient, stripUsagePricing } from "./usage";
import { normalizeAnthropicUsage } from "./after/payload";

describe("request media counting", () => {
	const chatBody = {
		messages: [
			{ role: "user", content: "plain" },
			{ role: "user", content: [{ type: "image_url" }, { type: "input_audio" }, { type: "input_video" }, { type: "image_url" }, null] },
		],
	};
	const responsesBody = {
		input: [
			{ type: "message", content: [{ type: "input_image" }, { type: "input_audio" }] },
			{ type: "input_image" },
			{ content: [{ type: "input_video" }] },
		],
	};

	it("counts each media occurrence once across mixed request items", () => {
		expect(countRequestMediaInputs("chat.completions", chatBody)).toEqual({ images: 2, audio: 1, video: 1 });
		expect(countRequestMediaInputs("responses", responsesBody)).toEqual({ images: 2, audio: 1, video: 1 });
		expect(countRequestMediaInputs("messages", chatBody)).toBeNull();
	});

	const content = [{ type: "input_image" }, { type: "input_audio" }, { type: "input_video" }];
	it.each([
		{ input: [{ type: "message", role: "user", content }] },
		{ input: [{ role: "user", content }] },
		{ input_items: [{ type: "message", role: "user", content }] },
		{ input: content },
	])("reports the same media usage for equivalent Responses inputs %#", (body) => {
		const usage = shapeUsageForClient({ input_tokens: 10 }, { endpoint: "responses", body });
		expect(usage.input_tokens_details).toMatchObject({ input_images: 1, input_audio: 1, input_videos: 1 });
	});

	it("shapes identically with precomputed counts and never re-walks the body", () => {
		for (const [endpoint, body] of [["chat.completions", chatBody], ["responses", responsesBody]] as const) {
			const usage = { input_tokens: 4, output_tokens: 2, input_audio_count: 7 };
			const expected = shapeUsageForClient(usage, { endpoint, body });
			const mediaCounts = countRequestMediaInputs(endpoint, body);
			const untouchable = new Proxy({}, { get: () => { throw new Error("body walked"); } });
			expect(shapeUsageForClient(usage, { endpoint, body: untouchable, mediaCounts })).toEqual(expected);
			expect(expected.input_tokens_details).toMatchObject({ input_audio: 7 });
		}
	});
});

describe("shapeUsageForClient", () => {
	it("preserves native Decisions cache and reasoning details", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 20, output_tokens: 3, total_tokens: 23,
			input_tokens_details: { cached_tokens: 4, cache_write_tokens: 6 },
			output_tokens_details: { reasoning_tokens: 2 },
		}, { endpoint: "decisions", body: { questions: [] } });
		expect(shaped.input_tokens_details).toMatchObject({ cached_tokens: 4, cache_write_tokens: 6 });
		expect(shaped.output_tokens_details.reasoning_tokens).toBe(2);
	});
	it("reads reasoning from Chat completion_tokens_details (OpenRouter and other Chat upstreams)", () => {
		const shaped = shapeUsageForClient({
			prompt_tokens: 100, completion_tokens: 50, total_tokens: 150,
			completion_tokens_details: { reasoning_tokens: 11 },
		}, { endpoint: "chat.completions" });
		expect(shaped.output_tokens_details).toEqual({ reasoning_tokens: 11 });
	});
	it("preserves the input-image billing meter", () => {
		const shaped = shapeUsageForClient({ input_image: 2, requests: 1 });
		expect(shaped.input_image).toBe(2);
	});
	it("preserves multimodal token details and exposes top-level token meters", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 66,
			output_tokens: 1536,
			total_tokens: 2027,
			input_tokens_details: {
				input_images: 12,
			},
			output_tokens_details: {
				reasoning_tokens: 425,
				output_images: 1120,
			},
		});

		expect(shaped.input_tokens_details.input_images).toBe(12);
		expect(shaped.output_tokens_details.reasoning_tokens).toBe(425);
		expect(shaped.output_tokens_details.output_images).toBe(1120);
		expect(shaped.input_image_tokens).toBeUndefined();
		expect(shaped.output_image_tokens).toBeUndefined();
	});

	it("falls back to count-based image details when token details are unavailable", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 10,
			output_tokens: 20,
			total_tokens: 30,
			input_image_count: 2,
			output_image_count: 1,
		});

		expect(shaped.input_tokens_details.input_images).toBe(2);
		expect(shaped.output_tokens_details.output_images).toBe(1);
		expect(shaped.input_image_tokens).toBeUndefined();
		expect(shaped.output_image_tokens).toBeUndefined();
	});

	it("derives canonical token split when only total_tokens is provided", () => {
		const shaped = shapeUsageForClient({
			total_tokens: 12,
		});

		expect(shaped.input_tokens).toBe(12);
		expect(shaped.output_tokens).toBe(0);
		expect(shaped.total_tokens).toBe(12);
		expect(shaped.input_text_tokens).toBeUndefined();
		expect(shaped.output_text_tokens).toBeUndefined();
		expect(shaped.requests).toBe(1);
	});

	it("preserves explicit request meter when provider reports one", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 2,
			output_tokens: 3,
			total_tokens: 5,
			request_count: 7,
		});

		expect(shaped.requests).toBe(7);
	});

	it("normalizes common provider token aliases", () => {
		const shaped = shapeUsageForClient({
			promptTokens: 11,
			completion_token_count: 5,
			totalTokenCount: 16,
		});

		expect(shaped.input_tokens).toBe(11);
		expect(shaped.output_tokens).toBe(5);
		expect(shaped.total_tokens).toBe(16);
	});

	it("preserves non-token workload meters for downstream usage columns", () => {
		const shaped = shapeUsageForClient({
			total_tokens: 12,
			input_characters: 44,
			output_characters: 20,
			image_megapixels: 2.5,
			input_audio_seconds: 3.25,
			output_audio_seconds: 4.5,
			video_pixels: 921_600,
			output_video_seconds: 6.75,
			input_pages: 2,
			document_bytes: 1024,
		});

		expect(shaped.input_characters).toBe(44);
		expect(shaped.output_characters).toBe(20);
		expect(shaped.image_megapixels).toBe(2.5);
		expect(shaped.input_audio_seconds).toBe(3.25);
		expect(shaped.output_audio_seconds).toBe(4.5);
		expect(shaped.video_pixels).toBe(921_600);
		expect(shaped.output_video_seconds).toBe(6.75);
		expect(shaped.input_pages).toBe(2);
		expect(shaped.document_bytes).toBe(1024);
	});

	it("defaults text endpoints to one request when usage has no token meters", () => {
		const shaped = shapeUsageForClient(
			{},
			{ endpoint: "responses", body: {} },
		);

		expect(shaped.requests).toBe(1);
		expect(shaped.total_tokens).toBe(0);
	});

	it("maps Anthropic cache usage fields to OpenAI-style client usage", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 100,
			output_tokens: 20,
			total_tokens: 120,
			cache_read_input_tokens: 45,
			cache_creation_input_tokens: 12,
			cache_creation: {
				ephemeral_5m_input_tokens: 8,
				ephemeral_1h_input_tokens: 4,
			},
		});

		expect(shaped.cached_read_text_tokens).toBeUndefined();
		expect(shaped.cached_write_text_tokens).toBe(12);
		expect(shaped.cached_write_text_tokens_5m).toBe(8);
		expect(shaped.cached_write_text_tokens_1h).toBe(4);
		expect(shaped.input_text_tokens).toBeUndefined();
		// Anthropic reports reads and writes on top of input_tokens; OpenAI counts them inside.
		expect(shaped.input_tokens).toBe(157);
		expect(shaped.total_tokens).toBe(177);
		expect(shaped.input_tokens_details.cached_tokens).toBe(45);
		expect(shaped.input_tokens_details.cache_write_tokens).toBe(12);
		expect(shaped.output_tokens_details).toBeUndefined();
	});

	it("maps China-lab cache hit aliases to client cached-token details", () => {
		const shaped = shapeUsageForClient({
			prompt_tokens: 100,
			completion_tokens: 5,
			total_tokens: 105,
			prompt_cache_hit_tokens: 42,
		});

		expect(shaped.input_tokens).toBe(100);
		expect(shaped.output_tokens).toBe(5);
		expect(shaped.input_tokens_details.cached_tokens).toBe(42);
	});

	it("maps OpenAI-compatible explicit cache creation aliases to input cache-write details", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 100,
			output_tokens: 5,
			total_tokens: 105,
			input_tokens_details: {
				cache_creation_input_tokens: 31,
			},
		});

		expect(shaped.input_tokens).toBe(100);
		expect(shaped.input_tokens_details.cache_write_tokens).toBe(31);
		expect(shaped.output_tokens_details).toBeUndefined();
	});

	it("keeps canonical token totals without exposing legacy uncached-input aliases", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 123,
			output_tokens: 9,
			total_tokens: 132,
			input_text_tokens: 123,
			input_tokens_details: {
				cached_tokens: 64,
			},
		});

		expect(shaped.input_tokens).toBe(123);
		expect(shaped.input_tokens_details.cached_tokens).toBe(64);
	});

	it("does not expose internal cached-read subset hints by default", () => {
		const shaped = shapeUsageForClient({
			_provider_id: "x-ai",
			input_tokens: 123,
			output_tokens: 9,
			total_tokens: 132,
			input_text_tokens: 123,
			input_tokens_details: {
				cached_tokens: 64,
			},
		});

		expect(shaped.input_tokens).toBe(123);
		expect(shaped.input_tokens_details.cached_tokens).toBe(64);
		expect((shaped as any).cached_read_tokens_are_subset_of_input).toBeUndefined();
	});

	it("can include internal cached-read subset hints when requested", () => {
		const shaped = shapeUsageForClient({
			_provider_id: "google-ai-studio",
			input_tokens: 200,
			output_tokens: 10,
			total_tokens: 210,
			cached_read_text_tokens: 150,
		}, { includeInternalHints: true });

		expect(shaped.input_tokens).toBe(200);
		expect(shaped.input_tokens_details.cached_tokens).toBe(150);
		expect((shaped as any).cached_read_tokens_are_subset_of_input).toBe(true);
	});

	it("does not include internal hints when providers opt out of cached-read subtraction", () => {
		const shaped = shapeUsageForClient({
			input_tokens: 123,
			output_tokens: 9,
			total_tokens: 132,
			input_text_tokens: 123,
			cached_read_text_tokens: 64,
			cached_read_tokens_are_subset_of_input: false,
		});

		// Reads reported on top of input are folded into the OpenAI-style total.
		expect(shaped.input_tokens).toBe(187);
		expect(shaped.total_tokens).toBe(196);
		expect(shaped.input_tokens_details.cached_tokens).toBe(64);
		expect((shaped as any).cached_read_tokens_are_subset_of_input).toBeUndefined();
	});
});

describe("stripUsagePricing", () => {
	it("removes pricing fields and keeps usage meters", () => {
		const stripped = stripUsagePricing({
			input_tokens: 120,
			output_tokens: 20,
			total_tokens: 140,
			requests: 1,
			pricing: { total_nanos: 1234 },
			pricing_breakdown: { total_nanos: 5678 },
			cost_usd: 0.0001,
			cost_usd_str: "0.0001",
			cost_cents: 1,
			currency: "USD",
		});

		expect(stripped.input_tokens).toBe(120);
		expect(stripped.output_tokens).toBe(20);
		expect(stripped.total_tokens).toBe(140);
		expect(stripped.requests).toBe(1);
		expect(stripped.pricing).toBeUndefined();
		expect(stripped.pricing_breakdown).toBeUndefined();
		expect(stripped.cost_usd).toBeUndefined();
		expect(stripped.cost_usd_str).toBeUndefined();
		expect(stripped.cost_cents).toBeUndefined();
		expect(stripped.currency).toBeUndefined();
	});
});

describe("mergeBillAndPayloadUsage", () => {
	// Executor bill in OpenAI terms (input includes the cache), as normalizeTextUsageForPricing writes it.
	const openAIBill = {
		input_tokens: 103_011,
		input_text_tokens: 80_000,
		output_tokens: 850,
		cached_read_text_tokens: 20_011,
		cached_write_text_tokens: 3_000,
		cached_read_tokens_are_subset_of_input: true,
		cached_write_tokens_are_subset_of_input: true,
		requests: 1,
	};
	// The same response on /v1/messages: Anthropic terms, input without the cache.
	const messagesPayload = {
		input_tokens: 80_000,
		output_tokens: 850,
		cache_read_input_tokens: 20_011,
		cache_creation_input_tokens: 3_000,
		cache_creation: null,
		server_tool_use: null,
		service_tier: null,
	};

	it("takes the cache hints from the payload that supplied input_tokens", () => {
		const merged = mergeBillAndPayloadUsage(openAIBill, messagesPayload);
		expect(merged).toMatchObject({
			input_tokens: 80_000,
			requests: 1,
			cached_read_tokens_are_subset_of_input: false,
			cached_write_tokens_are_subset_of_input: false,
		});
		const shaped = shapeUsageForClient(merged, { endpoint: "messages", includeInternalHints: true });
		// Reads and writes are taken out of input once: 80,000 uncached + 20,011 + 3,000.
		expect(shaped.input_tokens).toBe(103_011);
		expect(shaped.input_tokens_details).toMatchObject({ cached_tokens: 20_011, cache_write_tokens: 3_000 });
	});

	it("keeps OpenAI-style hints when the payload is OpenAI-shaped", () => {
		const chatPayload = { input_tokens: 103_011, output_tokens: 850, input_tokens_details: { cached_tokens: 20_011, cache_write_tokens: 3_000 } };
		const merged = mergeBillAndPayloadUsage(openAIBill, chatPayload);
		expect(merged.cached_read_tokens_are_subset_of_input).toBe(true);
		expect(merged.cached_write_tokens_are_subset_of_input).toBe(true);
		expect(shapeUsageForClient(merged, { endpoint: "responses" }).input_tokens).toBe(103_011);
	});

	it("leaves the bill's hints alone when the payload has no cache counts or no input", () => {
		expect(mergeBillAndPayloadUsage(openAIBill, { input_tokens: 103_011, output_tokens: 850 }).cached_read_tokens_are_subset_of_input).toBe(true);
		expect(mergeBillAndPayloadUsage(openAIBill, { requests: 2 })).toEqual({ ...openAIBill, requests: 2 });
		// prompt_tokens only counts when the bill has no input_tokens of its own.
		expect(mergeBillAndPayloadUsage(openAIBill, { prompt_tokens: 80_000, cache_read_input_tokens: 20_011 }).cached_read_tokens_are_subset_of_input).toBe(true);
	});

	it("does not keep the bill's cache-inclusive total next to the payload's input", () => {
		const billWithTotal = { ...openAIBill, total_tokens: 103_861 };
		const merged = mergeBillAndPayloadUsage(billWithTotal, messagesPayload);
		expect(merged.total_tokens).toBeUndefined();
		const shaped = shapeUsageForClient(merged, { endpoint: "messages", includeInternalHints: true });
		// 103,011 input (80,000 + 20,011 + 3,000) + 850 output, counted once.
		expect(shaped.total_tokens).toBe(103_861);
		// A payload with its own total keeps it.
		expect(mergeBillAndPayloadUsage(billWithTotal, { ...messagesPayload, total_tokens: 80_850 }).total_tokens).toBe(80_850);
	});

	it("handles a missing side", () => {
		expect(mergeBillAndPayloadUsage(null, messagesPayload)).toEqual(messagesPayload);
		expect(mergeBillAndPayloadUsage(openAIBill, undefined)).toEqual(openAIBill);
		expect(mergeBillAndPayloadUsage("x", 3)).toEqual({});
	});
});

describe("normalizeAnthropicUsage subset hints", () => {
	it("drops OpenAI-style subset hints once input no longer contains the cache", () => {
		const usage = normalizeAnthropicUsage({
			input_tokens: 100_003,
			output_tokens: 850,
			input_tokens_details: { cached_tokens: 20_011 },
			cached_read_tokens_are_subset_of_input: true,
			cached_write_tokens_are_subset_of_input: true,
		});
		expect(usage).toMatchObject({ input_tokens: 79_992, cache_read_input_tokens: 20_011 });
		expect(usage).not.toHaveProperty("cached_read_tokens_are_subset_of_input");
		expect(usage).not.toHaveProperty("cached_write_tokens_are_subset_of_input");
		expect(shapeUsageForClient(usage, { endpoint: "messages" }).input_tokens).toBe(100_003);
	});
});

describe("keepStreamServerToolMeters", () => {
	const billUsage = { input_tokens: 10, native_web_search_requests: 3, server_tool_use: { web_search_requests: 3 } };
	const payloadUsage = { input_tokens: 10, server_tool_use: { web_search_requests: 0 } };

	it("keeps the stream's server-tool counters over the payload's copy", () => {
		const merged = keepStreamServerToolMeters(mergeBillAndPayloadUsage(billUsage, payloadUsage), billUsage, true);
		expect(merged.server_tool_use).toEqual({ web_search_requests: 3 });
		expect(merged.native_web_search_requests).toBe(3);
	});

	it("leaves the merge alone when the executor's usage is not authoritative", () => {
		const merged = keepStreamServerToolMeters(mergeBillAndPayloadUsage(billUsage, payloadUsage), billUsage, false);
		expect(merged.server_tool_use).toEqual({ web_search_requests: 0 });
	});
});
