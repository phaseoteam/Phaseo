import { describe, expect, it, beforeEach, vi } from "vitest";
import type { PriceCard, PriceRule } from "../pricing";
import { calculatePricing, loadProviderPricing } from "./pricing";
import { shapeUsageForClient } from "../usage";
import { deepSeekV4ProCard } from "./__fixtures__/deepseek-v4-pro-card";

const loadPriceCardMock = vi.hoisted(() => vi.fn());

it("does not require a price card for authorized internal testing", async () => {
    loadPriceCardMock.mockClear();
    expect(await loadProviderPricing({ testingMode: true } as PipelineContextForTest,
        { provider: "test", apiModelId: "test/internal" } as Parameters<typeof loadProviderPricing>[1])).toBeNull();
    expect(loadPriceCardMock).not.toHaveBeenCalled();
});

type PipelineContextForTest = Parameters<typeof loadProviderPricing>[0];

it("loads the exact internal route with admin scope and enables wallet billing", async () => {
    loadPriceCardMock.mockClear();
    const card = { currency: "USD", rules: [{ meter: "input_text_tokens" }] };
    loadPriceCardMock.mockResolvedValue(card);
    const ctx = { testingMode: true, billableInternalTesting: true, pricingInternalOnly: true, pricing: {}, meta: {}, model: "test/internal", capability: "text.generate" } as unknown as PipelineContextForTest;
    expect(await loadProviderPricing(ctx, { provider: "test", apiModelId: "test/internal", providerModelSlug: "preview", pricingKey: "route" } as Parameters<typeof loadProviderPricing>[1])).toBe(card);
    expect(loadPriceCardMock).toHaveBeenCalledWith("test", "test/internal", "text.generate", "preview", true);
    expect(ctx.internalPricingAvailable).toBe(true);
});

it.each([false, true])("uses public pricing after an admin dynamic route replacement (expired card: %s)", async (expired) => {
    loadPriceCardMock.mockClear();
    const card = { currency: "USD", rules: [{ meter: "input_text_tokens" }] };
    loadPriceCardMock.mockResolvedValue(card);
    const ctx = {
        testingMode: true, billableInternalTesting: true, pricingInternalOnly: false,
        pricing: expired ? { route: { ...card, effective_to: "2026-01-01T00:00:00Z" } } : {},
        meta: { upstreamStartMs: Date.parse("2026-10-09T00:00:00Z") },
        model: "test/public", capability: "text.generate",
    } as unknown as PipelineContextForTest;
    expect(await loadProviderPricing(ctx, { provider: "test", apiModelId: "test/public", providerModelSlug: "public", pricingKey: "route" } as Parameters<typeof loadProviderPricing>[1])).toBe(card);
    expect(loadPriceCardMock).toHaveBeenCalledWith("test", "test/public", "text.generate", "public", false);
    expect(ctx.internalPricingAvailable).toBe(true);
});

it.each([false, true])("resolves pricing for billable admin internal requests when available (%s)", async (priced) => {
    loadPriceCardMock.mockResolvedValue(null);
    const card = { currency: "USD", rules: [{ meter: "input_text_tokens" }] };
    const ctx = { testingMode: true, billableInternalTesting: true, pricing: priced ? { route: card } : {}, meta: {}, model: "test/internal", capability: "text.generate" } as unknown as PipelineContextForTest;
    const result = await loadProviderPricing(ctx, { provider: "test", apiModelId: "test/internal", pricingKey: "route" } as Parameters<typeof loadProviderPricing>[1]);
    expect(result).toEqual(priced ? card : null);
    expect(ctx.internalPricingAvailable).toBe(priced);
});

type CatalogCardFixture = {
	api_provider_id: string;
	api_model_id: string;
	capability_id: string;
	effective_from?: string | null;
	effective_to?: string | null;
	rules: ReadonlyArray<Record<string, unknown>>;
};

vi.mock("../pricing", async () => {
	const actual = await vi.importActual<typeof import("../pricing")>("../pricing");
	return {
		...actual,
		loadPriceCard: (...args: Parameters<typeof actual.loadPriceCard>) =>
			loadPriceCardMock(...args),
	};
});

const IMAGE_CARD: PriceCard = {
	provider: "openai",
	model: "openai/gpt-image-1-mini",
	endpoint: "images.generations",
	effective_from: null,
	effective_to: null,
	currency: "USD",
	version: null,
	rules: [
		{
			meter: "output_image",
			unit: "image",
			unit_size: 1,
			price_per_unit: "0.036",
			currency: "USD",
			pricing_plan: "standard",
			note: null,
			match: [
				{ path: "image_params.quality", op: "eq", value: "high", or_group: 1, and_index: 1 },
				{ path: "image_params.resolution", op: "eq", value: "1024x1024", or_group: 1, and_index: 2 },
			],
			priority: 100,
		},
	],
};

const TTS_CARD: PriceCard = {
	provider: "openai",
	model: "openai/gpt-4o-mini-tts",
	endpoint: "audio.speech",
	effective_from: null,
	effective_to: null,
	currency: "USD",
	version: null,
	rules: [
		{
			meter: "input_text_tokens",
			unit: "token",
			unit_size: 1_000_000,
			price_per_unit: "0.6",
			currency: "USD",
			pricing_plan: "standard",
			note: null,
			match: [],
			priority: 100,
		},
		{
			meter: "output_audio_tokens",
			unit: "token",
			unit_size: 1_000_000,
			price_per_unit: "12",
			currency: "USD",
			pricing_plan: "standard",
			note: null,
			match: [],
			priority: 100,
		},
	],
};

function loadActiveCatalogPriceCard(raw: CatalogCardFixture, nowIso = "2026-07-01T00:00:00.000Z"): PriceCard {
	const nowMs = Date.parse(nowIso);
	const rules = raw.rules
		.filter((rule: Record<string, unknown>) => {
			const effectiveFrom = typeof rule.effective_from === "string" ? rule.effective_from : null;
			const effectiveTo = typeof rule.effective_to === "string" ? rule.effective_to : null;
			return (!effectiveFrom || Date.parse(effectiveFrom) <= nowMs)
				&& (!effectiveTo || Date.parse(effectiveTo) > nowMs);
		})
		.map((rule: Record<string, unknown>): PriceRule => ({
			id: `${String(raw.api_provider_id)}:${String(raw.api_model_id)}:${String(rule.pricing_plan)}:${String(rule.meter)}`,
			pricing_plan: String(rule.pricing_plan),
			meter: rule.meter as PriceRule["meter"],
			unit: String(rule.unit),
			unit_size: Number(rule.unit_size),
			price_per_unit: String(rule.price_per_unit),
			currency: String(rule.currency),
			match: Array.isArray(rule.match) ? rule.match as PriceRule["match"] : [],
			priority: Number(rule.priority ?? 0),
			billing_timestamp_basis: rule.billing_timestamp_basis as PriceRule["billing_timestamp_basis"],
			time_windows: Array.isArray(rule.time_windows)
				? rule.time_windows as PriceRule["time_windows"]
				: undefined,
		}));

	return {
		provider: String(raw.api_provider_id),
		model: String(raw.api_model_id),
		endpoint: String(raw.capability_id),
		effective_from: raw.effective_from ?? null,
		effective_to: raw.effective_to ?? null,
		currency: "USD",
		version: null,
		rules,
	};
}

function activateDeepSeekV4ProPeakWindows(card: PriceCard): PriceCard {
	const peakPricesByMeter: Record<string, string> = {
		input_text_tokens: "0.87",
		cached_read_text_tokens: "0.00725",
		output_text_tokens: "1.74",
	};

	return {
		...card,
		rules: card.rules.map((rule) => ({
			...rule,
			billing_timestamp_basis: "provider_accept",
			time_windows: [
				{
					label: "peak",
					timezone: "UTC",
					start_time: "01:00",
					end_time: "04:00",
					price_per_unit: peakPricesByMeter[rule.meter],
				},
				{
					label: "peak",
					timezone: "UTC",
					start_time: "06:00",
					end_time: "10:00",
					price_per_unit: peakPricesByMeter[rule.meter],
				},
			],
		})),
	};
}

describe("after/pricing calculatePricing", () => {
	it("settles a transcription with keywords at the catalogue's keyterm rate", () => {
		const rule = { meter: "input_audio_seconds", unit: "second", unit_size: 3600, currency: "USD", pricing_plan: "standard", note: null, priority: 100 };
		const card = {
			...TTS_CARD,
			provider: "elevenlabs",
			model: "eleven-labs/scribe-v3",
			endpoint: "audio.transcription",
			rules: [
				{ ...rule, price_per_unit: "0.2", match: [] },
				{ ...rule, price_per_unit: "0.25", match: [{ op: "eq", path: "keyterms", value: true }] },
			],
		} as PriceCard;
		const usage = { requests: 1, input_audio_seconds: 3600 };
		expect(calculatePricing(usage, card, { model: "eleven-labs/scribe-v3" }).totalNanos).toBe(200_000_000);
		expect(calculatePricing(usage, card, { model: "eleven-labs/scribe-v3", keywords: [] }).totalNanos).toBe(200_000_000);
		expect(calculatePricing(usage, card, { model: "eleven-labs/scribe-v3", keywords: ["Phaseo"] }).totalNanos).toBe(250_000_000);
	});

	it("fails closed when paid usage produces no pricing line", () => {
		expect(() => calculatePricing(
			{ input_tokens: 11, output_tokens: 7, total_tokens: 18 },
			TTS_CARD,
			{},
		)).toThrow("pricing_usage_unmatched");
	});

	it("fails closed when paid speech output has no usage metadata", () => {
		expect(() => calculatePricing({}, TTS_CARD, {})).toThrow(
			"pricing_usage_unmatched:output_audio_tokens",
		);
	});

	it("bills cached speech input at the input rate when the card has no cache rule", () => {
		const result = calculatePricing(
			{
				input_tokens: 11,
				input_text_tokens: 8,
				cached_read_text_tokens: 3,
				cached_read_tokens_are_subset_of_input: true,
				input_tokens_details: { cached_tokens: 3 },
				output_tokens: 7,
				output_audio_tokens: 7,
			},
			TTS_CARD,
			{},
		);

		expect(result.totalNanos).toBe(90_600);
		expect(result.pricedUsage.input_text_tokens).toBe(8);
		expect(result.pricedUsage.cached_read_text_tokens).toBe(3);
	});

	it("ignores speech meters that belong only to an inactive pricing plan", () => {
		const card: PriceCard = {
			...TTS_CARD,
			rules: [
				TTS_CARD.rules[0],
				{ ...TTS_CARD.rules[1], pricing_plan: "batch" },
			],
		};

		const result = calculatePricing({ input_text_tokens: 1_000 }, card, {});
		expect(result.totalNanos).toBe(600_000);
	});

    it.each([
        [{}, { service_tier: "priority" }],
        [{ service_tier: "default" }, { service_tier: "fast" }],
        [{ serviceTier: "standard" }, { serviceTier: "priority" }],
    ])("bills an explicitly requested dedicated priority route with usage %j", (observed, body) => {
        const card: PriceCard = { ...TTS_CARD, provider: "fireworks", model: "z-ai/glm-5.3",
            rules: [{ ...TTS_CARD.rules[0], pricing_plan: "priority", price_per_unit: "2" }] };
        const result = calculatePricing({ input_text_tokens: 1_000_000, ...observed }, card, body);
        expect(result.totalNanos).toBe(2_000_000_000);
    });

    it("bills an Ultrafast-only card at the Ultrafast rate", () => {
        const card: PriceCard = {
            ...TTS_CARD,
            rules: [{ ...TTS_CARD.rules[0], pricing_plan: "ultrafast", price_per_unit: "20" }],
        };
        const result = calculatePricing(
            { input_text_tokens: 1_000_000 },
            card,
            { service_tier: "ultrafast" },
        );
        expect(result.totalNanos).toBe(20_000_000_000);
    });

    it("bills a fast request at the fast price on a card that names the plan fast", () => {
        // The request-context RPC returns the stored service tier slug, so Venice and Fireworks
        // fast SKUs arrive as pricing_plan "fast".
        const card: PriceCard = {
            ...TTS_CARD,
            provider: "venice",
            model: "anthropic/claude-opus-5",
            endpoint: "text.generate",
            rules: [
                { ...TTS_CARD.rules[0], meter: "input_text_tokens", pricing_plan: "standard", price_per_unit: "6" },
                { ...TTS_CARD.rules[0], meter: "input_text_tokens", pricing_plan: "fast", price_per_unit: "12" },
            ],
        };
        expect(calculatePricing({ input_text_tokens: 1_000_000 }, card, { service_tier: "fast" }).totalNanos).toBe(12_000_000_000);
        expect(calculatePricing({ input_text_tokens: 1_000_000 }, card, { service_tier: "priority" }).totalNanos).toBe(12_000_000_000);
        expect(calculatePricing({ input_text_tokens: 1_000_000 }, card, {}).totalNanos).toBe(6_000_000_000);
    });

    it("bills a card whose only plan is a provider label", () => {
        const card: PriceCard = { ...TTS_CARD, rules: [{ ...TTS_CARD.rules[0], pricing_plan: "default", price_per_unit: "0.01" }] };
        expect(calculatePricing({ input_text_tokens: 1_000_000 }, card, {}).totalNanos).toBe(10_000_000);
    });

    it("rejects default billing against a priority-only card", () => {
        const card: PriceCard = { ...TTS_CARD, rules: [{ ...TTS_CARD.rules[0], pricing_plan: "priority" }] };
        expect(() => calculatePricing({ input_text_tokens: 1_000 }, card, {})).toThrow("pricing_plan_missing:standard");
    });

	beforeEach(() => {
		loadPriceCardMock.mockReset();
	});

	it("passes image request options through to rule matching", () => {
		const result = calculatePricing(
			{ output_image: 1 },
			IMAGE_CARD,
			{ size: "1024x1024", quality: "high" },
		);

		expect(result.totalNanos).toBe(36_000_000);
		expect(result.totalCents).toBe(3);
		expect(result.pricedUsage?.pricing?.lines?.[0]?.dimension).toBe("output_image");
	});

	it("bills the meter's base rate, not $0, when request options match none of its rules", () => {
		const result = calculatePricing(
			{ output_image: 1 },
			IMAGE_CARD,
			{ size: "1536x1024", quality: "high" },
		);

		// Before: $0 and no pricing line. The provider had charged for the image.
		expect(result.totalNanos).toBe(36_000_000);
		expect(result.pricedUsage?.pricing?.lines?.[0]).toMatchObject({ dimension: "output_image", pricing_fallback: "base_rate" });
		expect(result.pricedUsage?.pricing?.base_rate_fallback).toEqual([{ meter: "output_image", quantity: 1, rule_id: null }]);
	});

	describe("promotional price limited to one calling app", () => {
		const rule = (price: string, priority: number, match: PriceRule["match"] = []): PriceRule => ({
			meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: price, currency: "USD",
			pricing_plan: "standard", note: null, match, priority,
		});
		const card: PriceCard = {
			provider: "anthropic", model: "anthropic/example", endpoint: "text.generate",
			effective_from: null, effective_to: null, currency: "USD", version: null,
			rules: [
				rule("8", 100),
				rule("6", 200, [{ path: "client_id", op: "eq", value: "claude-code" } as PriceRule["match"][number]]),
			],
		};
		const meta = (clientId: string | null) => ({
			startedAtMs: Date.parse("2026-11-09T12:00:00Z"),
			clientSource: clientId ? { id: clientId, name: clientId, kind: "coding_agent", version: null, detection: "user_agent" } : null,
		}) as unknown as Parameters<typeof calculatePricing>[4];

		it("bills the promotional rate to the matching app", () => {
			const result = calculatePricing({ input_text_tokens: 1_000_000 }, card, {}, null, meta("claude-code"));
			expect(result.totalNanos).toBe(6_000_000_000);
		});

		it("bills the list rate to every other app and to requests with no detected app", () => {
			expect(calculatePricing({ input_text_tokens: 1_000_000 }, card, {}, null, meta("codex")).totalNanos).toBe(8_000_000_000);
			expect(calculatePricing({ input_text_tokens: 1_000_000 }, card, {}, null, meta(null)).totalNanos).toBe(8_000_000_000);
		});

		it("ignores a client_id sent in the request body", () => {
			const result = calculatePricing({ input_text_tokens: 1_000_000 }, card, { client_id: "claude-code" }, null, meta(null));
			expect(result.totalNanos).toBe(8_000_000_000);
		});
	});

	describe("Gemini 3 Pro Image (AI Studio) chat output", () => {
		// Production rows: input unconditional; output_image_tokens only where
		// image_params.resolution is 1K or 2K ($120 per 1M tokens, the rate Google charges at every size).
		const tokenRule = (meter: string, price: string, match: PriceRule["match"] = []): PriceRule => ({
			meter, unit: "token", unit_size: 1_000_000, price_per_unit: price, currency: "USD",
			pricing_plan: "standard", note: null, match, priority: 100,
		});
		const card: PriceCard = {
			provider: "google-ai-studio", model: "google/gemini-3-pro-image", endpoint: "text.generate",
			effective_from: null, effective_to: null, currency: "USD", version: null,
			rules: [
				tokenRule("input_text_tokens", "2"),
				tokenRule("output_text_tokens", "12"),
				tokenRule("output_image_tokens", "120", [
					{ path: "image_params.resolution", op: "in", value: ["1K", "2K"], or_group: 1, and_index: 1 },
				]),
			],
		};
		const usage = { input_text_tokens: 100, output_text_tokens: 50, output_image_tokens: 1120 };
		const body = (imageConfig?: Record<string, unknown>) => ({
			model: "google/gemini-3-pro-image",
			messages: [{ role: "user", content: "a cat" }],
			...(imageConfig ? { image_config: imageConfig } : {}),
		});

		it.each([
			["no image_config (Google's 1K default)", undefined, 135_200_000],
			["image_config.image_size 2K", { image_size: "2K" }, 135_200_000],
		])("prices %s at the 1K/2K rate", (_label, imageConfig, expectedNanos) => {
			// Before: pricing_rule_missing:output_image_tokens, a 500 after Google had charged.
			const result = calculatePricing(usage, card, body(imageConfig));
			expect(result.totalNanos).toBe(expectedNanos);
			expect(result.pricedUsage.pricing.lines.find((line: any) => line.dimension === "output_image_tokens")).not.toHaveProperty("pricing_fallback");
		});

		it("prices a 4K image (2000 tokens) at the base rate instead of failing", () => {
			const result = calculatePricing({ ...usage, output_image_tokens: 2000 }, card, body({ image_size: "4K" }));
			// 100 × $2/M + 50 × $12/M + 2000 × $120/M = $0.2408
			expect(result.totalNanos).toBe(240_800_000);
			expect(result.pricedUsage.pricing.lines.find((line: any) => line.dimension === "output_image_tokens"))
				.toMatchObject({ pricing_fallback: "base_rate" });
		});
	});

	it.each([
		["venice", 0.01, 0.02, 0.03],
		["alibaba-cloud", 0.008, 0.012, 0.024],
	] as const)("bills Qwen Image 3.5 references once and selects the %s output tier", (provider, input, low, high) => {
		const model = "qwen/qwen-image-3.5";
		const rule = (meter: "input_image" | "output_image", resolution: string, price: number): PriceRule => ({
			meter, unit: "image", unit_size: 1, price_per_unit: String(price), currency: "USD",
			pricing_plan: "standard", note: null, priority: 100,
			match: [{ path: "image_params.resolution", op: "eq", value: resolution, or_group: 1, and_index: 1 }],
		});
		const card: PriceCard = {
			provider, model, endpoint: "image.edit", effective_from: null, effective_to: null, currency: "USD", version: null,
			rules: [rule("input_image", "1k", input), rule("output_image", "1k", low),
				rule("input_image", "2k", input), rule("output_image", "2k", high)],
		};
		const usage = { input_image: 3, output_image: 1, requests: 1 };
		expect(calculatePricing(usage, card, { model }).totalNanos).toBe(Math.round((3 * input + low) * 1e9));
		expect(calculatePricing(usage, card, { model, size: "2048x2048" }).totalNanos).toBe(Math.round((3 * input + high) * 1e9));
	});

	describe("xAI Grok Imagine Image generation", () => {
		const imageRule = (resolution: string): PriceRule => ({
			meter: "output_image", unit: "image", unit_size: 1, price_per_unit: "0.02", currency: "USD",
			pricing_plan: "standard", note: null, priority: 100,
			match: [{ path: "image_params.resolution", op: "eq", value: resolution, or_group: 1, and_index: 1 }],
		});
		// Production: the v1 generate SKU has only the 1k row.
		const card: PriceCard = {
			provider: "spacex-ai", model: "x-ai/grok-imagine-image", endpoint: "image.generate",
			effective_from: null, effective_to: null, currency: "USD", version: null,
			rules: [imageRule("1k")],
		};

		it.each([
			["no resolution (xAI's 1k default)", {}],
			["resolution 1k", { resolution: "1k" }],
			["resolution 2k (no 2k row: base rate)", { resolution: "2k" }],
		])("bills one image at $0.02 with %s", (_label, extra) => {
			// Before: $0 without resolution and for 2k.
			const result = calculatePricing({ output_image: 1, requests: 1 }, card, { model: "x-ai/grok-imagine-image", prompt: "a cat", ...extra });
			expect(result.totalNanos).toBe(20_000_000);
		});
	});

	it("uses the free pricing plan for model ids with a :free suffix", () => {
		const card: PriceCard = {
			provider: "poolside",
			model: "poolside/laguna-s-2.1:free",
			endpoint: "responses",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "0",
					currency: "USD",
					pricing_plan: "free",
					match: [],
					priority: 100,
				},
			],
		};

		const result = calculatePricing(
			{ cached_read_text_tokens: 32 },
			card,
			{ model: "poolside/laguna-s-2.1:free" },
		);

		expect(result.totalNanos).toBe(0);
		expect(result.pricedUsage?.pricing?.lines?.[0]?.dimension).toBe("cached_read_text_tokens");
	});

	it("preserves an observed standard service tier on a :free model id", () => {
		const card: PriceCard = {
			provider: "poolside",
			model: "poolside/laguna-s-2.1:free",
			endpoint: "responses",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "0",
					currency: "USD",
					pricing_plan: "free",
					match: [],
					priority: 100,
				},
				{
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "1",
					currency: "USD",
					pricing_plan: "standard",
					match: [],
					priority: 90,
				},
			],
		};

		const result = calculatePricing(
			{ cached_read_text_tokens: 32, service_tier: "standard" },
			card,
			{ model: "poolside/laguna-s-2.1:free" },
		);

		expect(result.totalNanos).toBe(32_000);
		expect(result.pricedUsage?.pricing?.lines?.[0]?.unit_price_usd).toBe("1.000000000");
	});

	it("falls back to a matching standard rule when the requested plan conditions do not match", () => {
		const card: PriceCard = {
			...TTS_CARD,
			endpoint: "text.generate",
			rules: [
				...TTS_CARD.rules,
				{
					...TTS_CARD.rules[0],
					pricing_plan: "priority",
					price_per_unit: "2",
					match: [{ path: "service_tier", op: "eq", value: "unreachable" }],
				},
			],
		};

		const result = calculatePricing(
			{ input_text_tokens: 1_000 },
			card,
			{ service_tier: "priority" },
		);

		expect(result.totalNanos).toBe(2_000_000);
		expect(result.pricedUsage?.pricing?.lines?.[0]?.rule_id).toBeUndefined();
		expect(result.pricedUsage?.pricing?.lines?.[0]?.unit_price_usd).toBe("2.000000000");
	});

	it("infers image pricing qualifiers from output tokens when the request used auto defaults", () => {
		const result = calculatePricing(
			{
				output_image: 1,
				output_tokens: 4160,
			},
			IMAGE_CARD,
			{ size: "auto", quality: "auto" },
		);

		expect(result.totalNanos).toBe(36_000_000);
		expect(result.totalCents).toBe(3);
		expect(result.pricedUsage?.pricing?.lines?.[0]?.dimension).toBe("output_image");
	});

	it("prices raw audio token meters even when client shaping moves them into details", () => {
		const rawUsage = {
			input_text_tokens: 10,
			output_audio_tokens: 71,
			inputTokens: 10,
			outputTokens: 71,
			totalTokens: 81,
			output_audio_seconds: 3.552,
		};
		const mergedUsage = {
			...rawUsage,
			...shapeUsageForClient(rawUsage, { endpoint: "audio.speech", body: {} }),
		};

		const result = calculatePricing(
			mergedUsage,
			TTS_CARD,
			{},
		);

		expect(result.totalNanos).toBe(858_000);
		expect(result.pricedUsage?.pricing?.lines?.map((line: any) => line.dimension)).toEqual([
			"input_text_tokens",
			"output_audio_tokens",
		]);
	});

	it("uses upstream start time for provider-accept pricing windows", () => {
		const upstreamWindowCard: PriceCard = {
			...TTS_CARD,
			provider: "deepseek",
			model: "deepseek/deepseek-v4-pro",
			endpoint: "text.generate",
			rules: [
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "1",
					currency: "USD",
					pricing_plan: "standard",
					note: null,
					match: [],
					priority: 100,
					billing_timestamp_basis: "provider_accept",
					time_windows: [
						{
							label: "upstream-peak",
							timezone: "UTC",
							start_time: "06:00",
							end_time: "10:00",
							price_per_unit: "3",
						},
					],
				},
			],
		};

		const result = calculatePricing(
			{ input_text_tokens: 1_000_000 },
			upstreamWindowCard,
			{},
			null,
			{
				startedAtMs: Date.parse("2026-07-20T05:30:00Z"),
				upstreamStartMs: Date.parse("2026-07-20T06:30:00Z"),
				completedAtMs: Date.parse("2026-07-20T11:30:00Z"),
			} as any,
		);

		expect(result.totalNanos).toBe(3_000_000_000);
		expect(result.totalCents).toBe(300);
		expect(result.pricedUsage?.pricing?.lines?.[0]).toMatchObject({
			unit_price_usd: "3.000000000",
			billing_timestamp_basis: "provider_accept",
			billing_timestamp_basis_configured: "provider_accept",
			billing_timestamp_ms: Date.parse("2026-07-20T06:30:00Z"),
			billing_timestamp_iso: "2026-07-20T06:30:00.000Z",
			pricing_time_window: {
				label: "upstream-peak",
				timezone: "UTC",
				start_time: "06:00",
				end_time: "10:00",
			},
		});
	});

	it("applies DeepSeek V4 Pro peak pricing from gateway upstream-start metadata", () => {
		const card = activateDeepSeekV4ProPeakWindows(
			loadActiveCatalogPriceCard(deepSeekV4ProCard),
		);

		const result = calculatePricing(
			{
				input_text_tokens: 1_000_000,
				cached_read_text_tokens: 1_000_000,
				output_text_tokens: 1_000_000,
			},
			card,
			{},
			null,
			{
				startedAtMs: Date.parse("2026-07-20T05:30:00Z"),
				upstreamStartMs: Date.parse("2026-07-20T06:30:00Z"),
				completedAtMs: Date.parse("2026-07-20T11:30:00Z"),
			} as any,
		);

		expect(result.totalNanos).toBe(2_617_250_000);
		expect(result.totalCents).toBe(261);
		expect(result.pricedUsage?.pricing?.total_usd_str).toBe("2.61725");
		expect(result.pricedUsage?.pricing?.lines).toEqual([
			expect.objectContaining({
				dimension: "input_text_tokens",
				unit_price_usd: "0.870000000",
				billing_timestamp_basis: "provider_accept",
				pricing_time_window: {
					label: "peak",
					timezone: "UTC",
					start_time: "06:00",
					end_time: "10:00",
				},
			}),
			expect.objectContaining({
				dimension: "cached_read_text_tokens",
				unit_price_usd: "0.007250000",
				billing_timestamp_basis: "provider_accept",
				pricing_time_window: {
					label: "peak",
					timezone: "UTC",
					start_time: "06:00",
					end_time: "10:00",
				},
			}),
			expect.objectContaining({
				dimension: "output_text_tokens",
				unit_price_usd: "1.740000000",
				billing_timestamp_basis: "provider_accept",
				pricing_time_window: {
					label: "peak",
					timezone: "UTC",
					start_time: "06:00",
					end_time: "10:00",
				},
			}),
		]);
	});

	it("uses the request service tier for pricing when usage does not echo it", () => {
		const priorityCard: PriceCard = {
			...TTS_CARD,
			provider: "venice",
			model: "anthropic/claude-opus-5",
			endpoint: "text.generate",
			rules: [
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					pricing_plan: "standard",
					note: null,
					match: [],
					priority: 100,
				},
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "12",
					currency: "USD",
					pricing_plan: "priority",
					note: null,
					match: [],
					priority: 100,
				},
			],
		};

		const result = calculatePricing(
			{ input_text_tokens: 1_000_000 },
			priorityCard,
			{ service_tier: "priority" },
		);

		expect(result.totalNanos).toBe(12_000_000_000);
	});

	it("uses standard pricing for explicit standard service tier", () => {
		const priorityCard: PriceCard = {
			...TTS_CARD,
			provider: "venice",
			model: "anthropic/claude-opus-5",
			endpoint: "text.generate",
			rules: [
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					pricing_plan: "standard",
					note: null,
					match: [],
					priority: 100,
				},
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "12",
					currency: "USD",
					pricing_plan: "priority",
					note: null,
					match: [],
					priority: 100,
				},
			],
		};

		const result = calculatePricing(
			{ input_text_tokens: 1_000_000, service_tier: "standard" },
			priorityCard,
			{ service_tier: "standard" },
		);

		expect(result.totalNanos).toBe(6_000_000_000);
		expect(result.pricedUsage?.pricing?.lines?.[0]?.unit_price_usd).toBe("6.000000000");
	});

	it("prefers a non-standard usage service tier over a conflicting standard request tier", () => {
		const priorityCard: PriceCard = {
			...TTS_CARD,
			provider: "venice",
			model: "anthropic/claude-opus-5",
			endpoint: "text.generate",
			rules: [
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					pricing_plan: "standard",
					note: null,
					match: [],
					priority: 100,
				},
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "12",
					currency: "USD",
					pricing_plan: "priority",
					note: null,
					match: [],
					priority: 100,
				},
			],
		};

		const result = calculatePricing(
			{ input_text_tokens: 1_000_000, service_tier: "priority" },
			priorityCard,
			{ service_tier: "standard" },
		);

		expect(result.totalNanos).toBe(12_000_000_000);
	});

	it("prefers an observed default service tier over a conflicting priority request tier", () => {
		const priorityCard: PriceCard = {
			...TTS_CARD,
			provider: "venice",
			model: "anthropic/claude-opus-5",
			endpoint: "text.generate",
			rules: [
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					pricing_plan: "standard",
					note: null,
					match: [],
					priority: 100,
				},
				{
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "12",
					currency: "USD",
					pricing_plan: "priority",
					note: null,
					match: [],
					priority: 100,
				},
			],
		};

		const result = calculatePricing(
			{ input_text_tokens: 1_000_000, service_tier: "default" },
			priorityCard,
			{ service_tier: "priority" },
		);

		expect(result.totalNanos).toBe(6_000_000_000);
		expect(result.pricedUsage?.pricing?.lines?.[0]?.unit_price_usd).toBe("6.000000000");
	});

	it("prefers the remapped provider-model pricing card when present in context", async () => {
		const ctx = {
			model: "anthropic/claude-opus-5",
			capability: "text.generate",
			pricing: {
				"venice:anthropic/claude-opus-5-fast": {
					...TTS_CARD,
					provider: "venice",
					model: "anthropic/claude-opus-5-fast",
				},
			},
		} as any;

		const card = await loadProviderPricing(ctx, {
			provider: "venice",
			apiModelId: "anthropic/claude-opus-5-fast",
			pricingKey: "venice:anthropic/claude-opus-5-fast",
			generationTimeMs: 0,
			kind: "completed",
			bill: { usage: {} } as any,
			upstream: new Response(null, { status: 200 }),
		});

		expect(card?.model).toBe("anthropic/claude-opus-5-fast");
		expect(loadPriceCardMock).not.toHaveBeenCalled();
	});

	it("falls back to loading the remapped api model pricing when context pricing is missing", async () => {
		loadPriceCardMock.mockResolvedValue({
			...TTS_CARD,
			provider: "venice",
			model: "anthropic/claude-opus-5-fast",
		});

		const card = await loadProviderPricing(
			{
				model: "anthropic/claude-opus-5",
				capability: "text.generate",
				pricing: {},
			} as any,
			{
				provider: "venice",
				apiModelId: "anthropic/claude-opus-5-fast",
				generationTimeMs: 0,
				kind: "completed",
				bill: { usage: {} } as any,
				upstream: new Response(null, { status: 200 }),
			},
		);

		expect(loadPriceCardMock).toHaveBeenCalledWith(
			"venice",
			"anthropic/claude-opus-5-fast",
			"text.generate",
			undefined,
			false,
		);
		expect(card?.model).toBe("anthropic/claude-opus-5-fast");
	});

	it("loads remapped api model pricing before provider-level base pricing fallback", async () => {
		loadPriceCardMock.mockResolvedValue({
			...TTS_CARD,
			provider: "venice",
			model: "anthropic/claude-opus-5-fast",
		});

		const card = await loadProviderPricing(
			{
				model: "anthropic/claude-opus-5",
				capability: "text.generate",
				pricing: {
					venice: {
						...TTS_CARD,
						provider: "venice",
						model: "anthropic/claude-opus-5",
					},
				},
			} as any,
			{
				provider: "venice",
				apiModelId: "anthropic/claude-opus-5-fast",
				pricingKey: "venice:anthropic/claude-opus-5-fast",
				generationTimeMs: 0,
				kind: "completed",
				bill: { usage: {} } as any,
				upstream: new Response(null, { status: 200 }),
			},
		);

		expect(loadPriceCardMock).toHaveBeenCalledWith(
			"venice",
			"anthropic/claude-opus-5-fast",
			"text.generate",
			undefined,
			false,
		);
		expect(card?.model).toBe("anthropic/claude-opus-5-fast");
	});

	it("fails closed when an executed provider-model route has no exact pricing card", async () => {
		loadPriceCardMock.mockResolvedValue(null);

		await expect(loadProviderPricing(
			{
				model: "minimax/speech-2.8",
				capability: "audio.speech",
				pricing: {},
			} as any,
			{
				provider: "minimax",
				apiModelId: "minimax/speech-2.8-hd",
				generationTimeMs: 0,
				kind: "completed",
				bill: { usage: {} } as any,
				upstream: new Response(null, { status: 200 }),
			},
		)).rejects.toThrow("pricing_card_missing_for_executed_route");
	});

	it("reloads pricing when provider acceptance crosses the cached card boundary", async () => {
		const oldCard = {
			...TTS_CARD,
			provider: "deepseek",
			model: "deepseek/deepseek-v4-pro-0813",
			effective_to: "2026-08-16T16:00:00Z",
		};
		const newCard = {
			...oldCard,
			effective_from: "2026-08-16T16:00:00Z",
			effective_to: null,
		};
		loadPriceCardMock.mockResolvedValue(newCard);

		const card = await loadProviderPricing(
			{
				model: "deepseek/deepseek-v4-pro-0813",
				capability: "text.generate",
				pricing: { "deepseek:deepseek/deepseek-v4-pro-0813": oldCard },
				meta: { upstreamStartMs: Date.parse("2026-08-16T16:00:00.001Z") },
			} as any,
			{
				provider: "deepseek",
				apiModelId: "deepseek/deepseek-v4-pro-0813",
				pricingKey: "deepseek:deepseek/deepseek-v4-pro-0813",
				generationTimeMs: 0,
				kind: "completed",
				bill: { usage: {} } as any,
				upstream: new Response(null, { status: 200 }),
			},
		);

		expect(loadPriceCardMock).toHaveBeenCalledWith(
			"deepseek",
			"deepseek/deepseek-v4-pro-0813",
			"text.generate",
			undefined,
			false,
		);
		expect(card).toBe(newCard);
	});

	it("fails closed when an expired executed-route card cannot be refreshed", async () => {
		const oldCard = {
			...TTS_CARD,
			provider: "deepseek",
			model: "deepseek/deepseek-v4-pro-0813",
			effective_to: "2026-08-16T16:00:00Z",
		};
		loadPriceCardMock.mockResolvedValue(null);

		await expect(loadProviderPricing(
			{
				model: "deepseek/deepseek-v4-pro-0813",
				capability: "text.generate",
				pricing: { "deepseek:deepseek/deepseek-v4-pro-0813": oldCard },
				meta: { upstreamStartMs: Date.parse("2026-08-16T16:00:00.001Z") },
			} as any,
			{
				provider: "deepseek",
				apiModelId: "deepseek/deepseek-v4-pro-0813",
				pricingKey: "deepseek:deepseek/deepseek-v4-pro-0813",
				generationTimeMs: 0,
				kind: "completed",
				bill: { usage: {} } as any,
				upstream: new Response(null, { status: 200 }),
			},
		)).rejects.toThrow("pricing_card_missing_for_executed_route");
	});
});
