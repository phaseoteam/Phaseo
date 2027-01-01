import { test, expect } from "vitest";
import type { ModelOverviewPage } from "@/lib/fetchers/models/getModel";
import type { PricingRule, ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import { buildModelOgPromotion, buildModelOgStats, promotionDetailLines } from "@/lib/fetchers/frontend/getOgPayload";

function makeRule(
	providerId: string,
	overrides: Partial<PricingRule> = {},
): PricingRule {
	return {
		id: `${providerId}-${overrides.meter ?? "input"}-${overrides.priority ?? 100}`,
		model_key: `${providerId}:example/model:text.generate`,
		pricing_plan: "standard",
		meter: "input_text_tokens",
		unit: "token",
		unit_size: 1_000_000,
		price_per_unit: 1,
		currency: "USD",
		note: null,
		match: [],
		priority: 100,
		effective_from: "2020-01-01T00:00:00Z",
		effective_to: null,
		...overrides,
	};
}

function makeProvider(providerId: string, pricing_rules: PricingRule[]): ProviderPricing {
	return {
		provider: {
			api_provider_id: providerId,
			api_provider_name: providerId,
		},
		provider_models: [],
		pricing_rules,
	};
}

const model = {
	model_details: [{ detail_name: "input_context_length", detail_value: 128_000 }],
	release_date: null,
	announcement_date: null,
} as ModelOverviewPage;

test("uses the lowest current Standard list price and ignores Flex", () => {
	const stats = buildModelOgStats(model, [
		makeProvider("openai", [
			makeRule("openai", { price_per_unit: 0.3 }),
			makeRule("openai", {
				meter: "output_text_tokens",
				price_per_unit: 1.2,
			}),
			makeRule("openai", { pricing_plan: "flex", price_per_unit: 0.2, note: "Flex costs 50% of Standard" }),
			makeRule("openai", {
				pricing_plan: "flex",
				meter: "output_text_tokens",
				price_per_unit: 0.8,
			}),
		]),
	]);

	expect(stats).toEqual(expect.arrayContaining([
		{ label: "CONTEXT", value: "128K", helper: "tokens" },
		{ label: "INPUT", value: "$0.30", helper: "per 1M tokens" },
		{ label: "OUTPUT", value: "$1.20", helper: "per 1M tokens" },
	]));
});

test("uses the discounted price while preserving the Standard list price", () => {
	const stats = buildModelOgStats(model, [
		makeProvider("promo-provider", [
			makeRule("promo-provider", { price_per_unit: 1 }),
			makeRule("promo-provider", {
				price_per_unit: 0.5,
				priority: 200,
				note: "Limited-time 50% discount",
			}),
		]),
		makeProvider("other-provider", [
			makeRule("other-provider", { price_per_unit: 1.25 }),
		]),
	]);

	expect(stats).toEqual(expect.arrayContaining([
		{
			label: "INPUT",
			value: "$0.50",
			originalValue: "$1",
			helper: "per 1M tokens",
			promotion: "50% off",
		},
	]));
});

test("uses the highest-priority active promotion before comparing prices", () => {
	const stats = buildModelOgStats(model, [
		makeProvider("promo-provider", [
			makeRule("promo-provider", { price_per_unit: 1 }),
			makeRule("promo-provider", {
				price_per_unit: 0.5,
				priority: 200,
				note: "Limited-time 50% discount",
				effective_from: "2026-02-01T00:00:00Z",
			}),
			makeRule("promo-provider", {
				price_per_unit: 0.75,
				priority: 300,
				note: "Limited-time 25% discount",
				effective_from: "2026-03-01T00:00:00Z",
			}),
		]),
	]);

	expect(stats).toEqual(expect.arrayContaining([
		{
			label: "INPUT",
			value: "$0.75",
			originalValue: "$1",
			helper: "per 1M tokens",
			promotion: "25% off",
		},
	]));
});

test("only uses primary token meters and derives the baseline priority", () => {
	const stats = buildModelOgStats(model, [
		makeProvider("priority-provider", [
			makeRule("priority-provider", { price_per_unit: 1, priority: 90 }),
			makeRule("priority-provider", {
				price_per_unit: 0.5,
				priority: 100,
				note: "Limited-time 50% discount",
			}),
			makeRule("priority-provider", {
				meter: "implicit_cached_input_text_tokens",
				price_per_unit: 0.01,
				priority: 90,
			}),
		]),
	]);

	expect(stats).toEqual(expect.arrayContaining([
		{
			label: "INPUT",
			value: "$0.50",
			originalValue: "$1",
			helper: "per 1M tokens",
			promotion: "50% off",
		},
	]));
});

test("treats a price limited to one app as a promotion of the list price and headlines it", () => {
	const clientMatch = [{ path: "client_id", op: "eq", value: "claude-code" }] as unknown as PricingRule["match"];
	const pricing = [
		makeProvider("anthropic", [
			makeRule("anthropic", { price_per_unit: 8 }),
			makeRule("anthropic", { meter: "output_text_tokens", price_per_unit: 40 }),
			makeRule("anthropic", {
				price_per_unit: 6,
				priority: 200,
				match: clientMatch,
				effective_to: "2099-11-11T23:59:00Z",
			}),
			makeRule("anthropic", {
				meter: "output_text_tokens",
				price_per_unit: 30,
				priority: 200,
				match: clientMatch,
				effective_to: "2099-11-11T23:59:00Z",
			}),
		]),
	];

	expect(buildModelOgStats(model, pricing)).toEqual(expect.arrayContaining([
		{ label: "INPUT", value: "$6", originalValue: "$8", helper: "per 1M tokens in Claude Code", promotion: "25% off" },
		{ label: "OUTPUT", value: "$30", originalValue: "$40", helper: "per 1M tokens in Claude Code", promotion: "25% off" },
	]));
	const promotion = buildModelOgPromotion(pricing);
	expect(promotion).toEqual({ label: "25% off", endsAt: "2099-11-11T23:59:00Z", audience: "Claude Code" });
	expect(promotionDetailLines(promotion!)).toEqual(["In Claude Code", "Ends Nov 11, 23:59 UTC"]);
});

test("finds a promotion when another provider shares the same list price", () => {
	const pricing = [
		makeProvider("bedrock", [
			makeRule("bedrock", { price_per_unit: 8 }),
			makeRule("bedrock", { meter: "output_text_tokens", price_per_unit: 40 }),
		]),
		makeProvider("anthropic", [
			makeRule("anthropic", { price_per_unit: 8 }),
			makeRule("anthropic", { meter: "output_text_tokens", price_per_unit: 40 }),
			makeRule("anthropic", { price_per_unit: 7.2, priority: 200, note: "10% off", effective_to: "2099-11-12T00:00:00Z" }),
			makeRule("anthropic", {
				meter: "output_text_tokens",
				price_per_unit: 36,
				priority: 200,
				note: "10% off",
				effective_to: "2099-11-12T00:00:00Z",
			}),
		]),
		makeProvider("vertex", [
			makeRule("vertex", { price_per_unit: 8 }),
			makeRule("vertex", { meter: "output_text_tokens", price_per_unit: 40 }),
		]),
	];

	expect(buildModelOgStats(model, pricing)).toEqual(expect.arrayContaining([
		{ label: "INPUT", value: "$7.20", originalValue: "$8", helper: "per 1M tokens", promotion: "10% off" },
		{ label: "OUTPUT", value: "$36", originalValue: "$40", helper: "per 1M tokens", promotion: "10% off" },
	]));
	expect(buildModelOgPromotion(pricing)).toEqual({ label: "10% off", endsAt: "2099-11-12T00:00:00Z" });
});

test("has no headline promotion when no promotional price is current", () => {
	expect(buildModelOgPromotion([
		makeProvider("anthropic", [
			makeRule("anthropic", { price_per_unit: 8 }),
			makeRule("anthropic", { price_per_unit: 6, priority: 200, effective_to: "2020-06-01T00:00:00Z" }),
		]),
	])).toBeNull();
});


test("labels an announcement date separately from a release date", () => {
	const announced = { ...model, release_date: null, announcement_date: "2026-12-31" };
	expect(buildModelOgStats(announced, [])).toContainEqual({ label: "ANNOUNCED", value: "Dec 31, 2026" });
	expect(buildModelOgStats(announced, []).some(stat => stat.label === "RELEASED")).toBe(false);
	expect(buildModelOgStats({ ...announced, release_date: "2027-01-05" }, [])).toContainEqual({ label: "RELEASED", value: "Jan 5, 2027" });
});
