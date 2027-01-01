import { describe, expect, it } from "vitest";
import { computeBillSummary } from "./engine";
import type { PriceCard } from "./types";

const card: PriceCard = {
	provider: "anthropic",
	model: "anthropic/claude-sonnet-4.6",
	endpoint: "text.generate",
	effective_from: null,
	effective_to: null,
	currency: "USD",
	version: null,
	rules: [
		{
			pricing_plan: "standard",
			meter: "input_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.000001",
			currency: "USD",
			match: [],
			priority: 100,
		},
		{
			pricing_plan: "standard",
			meter: "input_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.000002",
			currency: "USD",
			match: [{ path: "long_context_input_tokens", op: "gt", value: 200000, or_group: 1 }],
			priority: 100,
		},
		{
			pricing_plan: "standard",
			meter: "output_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.000003",
			currency: "USD",
			match: [],
			priority: 100,
		},
		{
			pricing_plan: "standard",
			meter: "output_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.000004",
			currency: "USD",
			match: [{ path: "long_context_input_tokens", op: "gt", value: 200000, or_group: 1 }],
			priority: 100,
		},
		{
			pricing_plan: "standard",
			meter: "cached_read_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.0000001",
			currency: "USD",
			match: [],
			priority: 100,
		},
		{
			pricing_plan: "standard",
			meter: "cached_read_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.0000002",
			currency: "USD",
			match: [{ path: "long_context_input_tokens", op: "gt", value: 200000, or_group: 1 }],
			priority: 100,
		},
		{
			pricing_plan: "standard",
			meter: "cached_write_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.00000125",
			currency: "USD",
			match: [{ path: "cache_ttl", op: "eq", value: "5m", or_group: 1 }],
			priority: 100,
		},
		{
			pricing_plan: "standard",
			meter: "cached_write_text_tokens",
			unit: "token",
			unit_size: 1,
			price_per_unit: "0.0000025",
			currency: "USD",
			match: [
				{ path: "cache_ttl", op: "eq", value: "5m", or_group: 1, and_index: 1 },
				{ path: "long_context_input_tokens", op: "gt", value: 200000, or_group: 1, and_index: 2 },
			],
			priority: 100,
		},
	],
};

describe("computeBillSummary long context thresholds", () => {
	it.each([
		[180_000, "0.000001000"],
		[200_000, "0.000001000"],
		[200_001, "0.000002000"],
	] as const)("counts cache writes once at a prompt length of %i", (length, rate) => {
		const aggregate = { cache_creation_input_tokens: 30_000 };
		const split = {
			cache_creation: { ephemeral_5m_input_tokens: 30_000 },
		};
		const bill = (writes: typeof aggregate | typeof split) => computeBillSummary(
			{ input_text_tokens: length - 30_000, ...writes },
			card,
			{ cache_ttl: "5m" },
			"standard",
		);
		const expected = bill(aggregate);
		expect(expected.lines.find(line => line.dimension === "input_text_tokens")?.unit_price_usd).toBe(rate);
		expect(expected.lines.find(line => line.dimension === "cached_write_text_tokens")?.quantity).toBe(30_000);
		expect(bill(split)).toEqual(expected);
		expect(bill({ ...aggregate, ...split })).toEqual(expected);
	});

	it("prefers a matching conditional rate when imported data omits its priority", () => {
		const missingPriorityCard: PriceCard = {
			...card,
			rules: [
				{
					pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000,
					price_per_unit: "5", currency: "USD", match: [], priority: 200,
				},
				{
					pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000,
					price_per_unit: "10", currency: "USD",
					match: [{ path: "input_tokens", op: "gte", value: 272_000, or_group: 1 }],
				} as any,
			],
		};

		const result = computeBillSummary(
			{ input_text_tokens: 300_000 },
			missingPriorityCard,
			{ input_tokens: 300_000 },
			"standard",
		);

		expect(result.lines[0]?.unit_price_usd).toBe("10.000000000");
		expect(result.lines[0]?.rule_priority).toBe(300);
	});

	it("uses cache-aware threshold to select long-context rates", () => {
		const result = computeBillSummary(
			{
				input_text_tokens: 150000,
				cached_read_text_tokens: 30000,
				cached_write_text_tokens: 30000,
				output_text_tokens: 10,
				cache_ttl: "5m",
			},
			card,
			{ cache_ttl: "5m" },
			"standard"
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		expect(byDim.get("input_text_tokens")?.unit_price_usd).toBe("0.000002000");
		expect(byDim.get("output_text_tokens")?.unit_price_usd).toBe("0.000004000");
		expect(byDim.get("cached_read_text_tokens")?.unit_price_usd).toBe("0.000000200");
		expect(byDim.get("cached_write_text_tokens")?.unit_price_usd).toBe("0.000002500");
	});

	it("prices Anthropic split cache write TTL meters separately", () => {
		const splitCard: PriceCard = {
			...card,
			rules: [
				...card.rules.filter((rule) => rule.meter !== "cached_write_text_tokens"),
				{
					pricing_plan: "standard",
					meter: "cached_write_text_tokens_5m",
					unit: "token",
					unit_size: 1,
					price_per_unit: "0.00000375",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "cached_write_text_tokens_1h",
					unit: "token",
					unit_size: 1,
					price_per_unit: "0.000006",
					currency: "USD",
					match: [],
					priority: 100,
				},
			],
		};

		const result = computeBillSummary(
			{
				input_text_tokens: 10,
				output_text_tokens: 5,
				cache_creation_input_tokens: 248,
				cache_creation: {
					ephemeral_5m_input_tokens: 148,
					ephemeral_1h_input_tokens: 100,
				},
			},
			splitCard,
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		expect(byDim.get("cached_write_text_tokens")).toBeUndefined();
		expect(byDim.get("cached_write_text_tokens_5m")?.quantity).toBe(148);
		expect(byDim.get("cached_write_text_tokens_5m")?.unit_price_usd).toBe("0.000003750");
		expect(byDim.get("cached_write_text_tokens_1h")?.quantity).toBe(100);
		expect(byDim.get("cached_write_text_tokens_1h")?.unit_price_usd).toBe("0.000006000");
	});

	it("falls back aggregate Anthropic cache writes to the default 5 minute TTL split meter", () => {
		const splitCard: PriceCard = {
			...card,
			rules: [
				{
					pricing_plan: "standard",
					meter: "cached_write_text_tokens_5m",
					unit: "token",
					unit_size: 1,
					price_per_unit: "0.00000375",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "cached_write_text_tokens_1h",
					unit: "token",
					unit_size: 1,
					price_per_unit: "0.000006",
					currency: "USD",
					match: [],
					priority: 100,
				},
			],
		};

		const result = computeBillSummary(
			{
				cache_creation_input_tokens: 248,
			},
			splitCard,
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		expect(byDim.get("cached_write_text_tokens_5m")?.quantity).toBe(248);
		expect(byDim.get("cached_write_text_tokens_1h")).toBeUndefined();
	});

	it("de-duplicates cached-read tokens when input_text_tokens mirrors canonical input", () => {
		const xaiCard: PriceCard = {
			provider: "x-ai",
			model: "x-ai/grok-4",
			endpoint: "responses",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{
					pricing_plan: "standard",
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "0.2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "output_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					match: [],
					priority: 100,
				},
			],
		};

		const result = computeBillSummary(
			{
				input_tokens: 123,
				input_text_tokens: 123,
				cached_read_text_tokens: 64,
				cached_read_tokens_are_subset_of_input: true,
				output_text_tokens: 9,
			},
			xaiCard,
			{},
			"standard"
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		expect(byDim.get("input_text_tokens")?.quantity).toBe(59);
		expect(byDim.get("cached_read_text_tokens")?.quantity).toBe(64);
		expect(result.cost_usd_str).toBe("0.000184800");
	});

	it("derives cache-aware pricing from canonical usage details without legacy aliases", () => {
		const xaiCard: PriceCard = {
			provider: "x-ai",
			model: "x-ai/grok-4",
			endpoint: "responses",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{
					pricing_plan: "standard",
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "0.2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "output_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					match: [],
					priority: 100,
				},
			],
		};

		const result = computeBillSummary(
			{
				input_tokens: 123,
				output_tokens: 9,
				total_tokens: 132,
				input_tokens_details: {
					cached_tokens: 64,
				},
			},
			xaiCard,
			{},
			"standard"
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		expect(byDim.get("input_text_tokens")?.quantity).toBe(59);
		expect(byDim.get("cached_read_text_tokens")?.quantity).toBe(64);
		expect(byDim.get("output_text_tokens")?.quantity).toBe(9);
		expect(result.cost_usd_str).toBe("0.000184800");
	});

	it("prices China-lab prompt cache hit aliases as cached reads", () => {
		const compatibleCard: PriceCard = {
			provider: "deepseek",
			model: "deepseek-chat",
			endpoint: "chat.completions",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{
					pricing_plan: "standard",
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "1",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "0.1",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "output_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "2",
					currency: "USD",
					match: [],
					priority: 100,
				},
			],
		};

		const result = computeBillSummary(
			{
				prompt_tokens: 100,
				completion_tokens: 5,
				total_tokens: 105,
				prompt_cache_hit_tokens: 42,
			},
			compatibleCard,
			{},
			"standard",
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		// DeepSeek: prompt_tokens = prompt_cache_hit_tokens + prompt_cache_miss_tokens.
		expect(byDim.get("input_text_tokens")?.quantity).toBe(58);
		expect(byDim.get("cached_read_text_tokens")?.quantity).toBe(42);
		expect(byDim.get("output_text_tokens")?.quantity).toBe(5);
	});

	it("does not subtract cached reads again when input_text_tokens is already uncached", () => {
		const xaiCard: PriceCard = {
			provider: "x-ai",
			model: "x-ai/grok-4",
			endpoint: "responses",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{
					pricing_plan: "standard",
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "0.2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "output_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					match: [],
					priority: 100,
				},
			],
		};

		const result = computeBillSummary(
			{
				input_tokens: 123,
				input_text_tokens: 59,
				cached_read_text_tokens: 64,
				cached_read_tokens_are_subset_of_input: true,
				output_text_tokens: 9,
			},
			xaiCard,
			{},
			"standard"
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		expect(byDim.get("input_text_tokens")?.quantity).toBe(59);
		expect(byDim.get("cached_read_text_tokens")?.quantity).toBe(64);
		expect(result.cost_usd_str).toBe("0.000184800");
	});

	it("does not subtract cached reads without explicit subset hint", () => {
		const xaiCard: PriceCard = {
			provider: "x-ai",
			model: "x-ai/grok-4",
			endpoint: "responses",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{
					pricing_plan: "standard",
					meter: "input_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "cached_read_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "0.2",
					currency: "USD",
					match: [],
					priority: 100,
				},
				{
					pricing_plan: "standard",
					meter: "output_text_tokens",
					unit: "token",
					unit_size: 1_000_000,
					price_per_unit: "6",
					currency: "USD",
					match: [],
					priority: 100,
				},
			],
		};

		const result = computeBillSummary(
			{
				input_tokens: 123,
				input_text_tokens: 123,
				cached_read_text_tokens: 64,
				output_text_tokens: 9,
			},
			xaiCard,
			{},
			"standard"
		);

		const byDim = new Map(result.lines.map((line) => [line.dimension, line]));
		expect(byDim.get("input_text_tokens")?.quantity).toBe(123);
		expect(byDim.get("cached_read_text_tokens")?.quantity).toBe(64);
		expect(result.cost_usd_str).toBe("0.000312800");
	});
});
