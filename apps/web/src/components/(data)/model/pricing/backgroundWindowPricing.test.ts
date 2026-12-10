import { describe, expect, it } from "vitest";
import type { PricingRule, ProviderModel, ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import {
	getBackgroundWindowDiscountPercent,
	getProviderAvailablePlans,
	getProviderModelScopeForPlan,
	getProviderPricingRulesForPlan,
} from "@/components/(data)/model/pricing/providerPlanRouting";
import { derivePlanMultiplier } from "@/components/(data)/model/pricing/providerPricingMultipliers";
import { getServiceTierBadgeText } from "@/components/(data)/model/pricing/ServiceTierBadge";
import { isSelectableServiceTier } from "@/components/(data)/model/pricing/providerRoutePresentation";
import {
	backgroundWindowLabel,
	getServiceTierVisualPlan,
	isAsynchronousServiceTier,
	parseBackgroundCompletionWindows,
} from "@/lib/models/backgroundWindows";
import { getTierFilterMeta } from "@/lib/models/tierFilterStyles";
import enCatalogue from "../../../../../messages/en-GB/catalogue.json";

const WINDOWS = {
	status: "official" as const,
	source_url: "https://developers.openai.com/api/docs/pricing",
	checked_at: "2026-12-10",
	windows: [
		{ window: "2h", standard_multiplier: 0.7 },
		{ window: "8h", standard_multiplier: 0.6 },
	],
};
const SHORT = [{ path: "input_tokens", op: "lte", value: 272000 }];
const LONG = [{ path: "input_tokens", op: "gt", value: 272000 }];
const MODEL_KEY = "openai:openai/gpt-6.2-sol:text.generate";

function rule(id: string, plan: string, meter: string, price: number, match: unknown[] = SHORT, modelKey = MODEL_KEY): PricingRule {
	return {
		id,
		model_key: modelKey,
		pricing_plan: plan,
		meter,
		unit: "token",
		unit_size: 1_000_000,
		price_per_unit: price,
		currency: "USD",
		note: null,
		match,
		priority: 100,
		effective_from: "2026-11-17T00:00:00Z",
		effective_to: null,
	};
}

function model(overrides: Partial<ProviderModel> = {}): ProviderModel {
	return {
		id: "openai:openai/gpt-6.2-sol",
		api_provider_id: "openai",
		model_id: "openai/gpt-6.2-sol",
		endpoint: "text.generate",
		is_active_gateway: true,
		input_modalities: "text,image",
		output_modalities: "text",
		...overrides,
	};
}

function provider(
	windows: unknown = WINDOWS,
	rules: PricingRule[] = [
		rule("std-short", "standard", "input_text_tokens", 2),
		rule("std-short", "standard", "output_text_tokens", 10),
		rule("std-short", "standard", "cached_read_text_tokens", 0.1),
		rule("std-long", "standard", "input_text_tokens", 4, LONG),
		rule("std-long", "standard", "output_text_tokens", 15, LONG),
		rule("batch-short", "batch", "input_text_tokens", 1),
		rule("prio-short", "priority", "input_text_tokens", 4),
	],
): ProviderPricing {
	return {
		provider: { api_provider_id: "openai", api_provider_name: "OpenAI" },
		provider_models: [
			model({ service_tier: "standard", background_completion_windows: windows as never }),
			model({ service_tier: "batch", background_completion_windows: windows as never }),
			model({ service_tier: "priority", background_completion_windows: windows as never }),
		],
		pricing_rules: rules,
	};
}

describe("background window prices", () => {
	it("lists each window as its own plan after Batch, shortest first", () => {
		expect(getProviderAvailablePlans(provider())).toEqual([
			"standard",
			"priority",
			"batch",
			"background_2h",
			"background_8h",
		]);
	});

	it("prices every Standard meter at the window's multiplier", () => {
		const prices = (plan: string) => getProviderPricingRulesForPlan(provider(), plan)
			.map((entry) => [entry.meter, entry.match, entry.price_per_unit]);
		expect(prices("background_2h")).toEqual([
			["input_text_tokens", SHORT, 1.4],
			["output_text_tokens", SHORT, 7],
			["cached_read_text_tokens", SHORT, 0.07],
			["input_text_tokens", LONG, 2.8],
			["output_text_tokens", LONG, 10.5],
		]);
		expect(prices("background_8h")).toEqual([
			["input_text_tokens", SHORT, 1.2],
			["output_text_tokens", SHORT, 6],
			["cached_read_text_tokens", SHORT, 0.06],
			["input_text_tokens", LONG, 2.4],
			["output_text_tokens", LONG, 9],
		]);
	});

	it("gives derived rules their own ids and plan, and leaves Standard untouched", () => {
		const pricing = provider();
		const derived = getProviderPricingRulesForPlan(pricing, "background_2h");
		expect(derived.every((entry) => entry.pricing_plan === "background_2h")).toBe(true);
		expect(new Set(derived.map((entry) => entry.id))).toEqual(new Set(["std-short:background_2h", "std-long:background_2h"]));
		expect(getProviderPricingRulesForPlan(pricing, "standard").map((entry) => entry.price_per_unit)).toEqual([2, 10, 0.1, 4, 15]);
		expect(pricing.pricing_rules.some((entry) => entry.pricing_plan.startsWith("background_"))).toBe(false);
	});

	it("scales time-window prices too", () => {
		const timed = {
			...rule("std", "standard", "input_text_tokens", 2, []),
			time_windows: [{ label: "Off-peak", timezone: "UTC" as const, start_time: "00:00", end_time: "06:00", price_per_unit: 1 }],
		};
		expect(getProviderPricingRulesForPlan(provider(WINDOWS, [timed]), "background_8h")[0]?.time_windows?.[0]?.price_per_unit).toBe(0.6);
	});

	it("shows nothing for a route without windows", () => {
		const pricing = provider(null);
		expect(getProviderAvailablePlans(pricing)).toEqual(["standard", "priority", "batch"]);
		expect(getProviderPricingRulesForPlan(pricing, "background_2h")).toEqual([]);
		expect(getBackgroundWindowDiscountPercent(pricing, "background_2h")).toBeNull();
	});

	it("ignores malformed window metadata", () => {
		for (const windows of [
			{ status: "official", windows: [{ window: "2h", standard_multiplier: "0.7" }] },
			{ status: "official", windows: [{ window: "2h", standard_multiplier: 1.3 }] },
			{ status: "official", windows: [{ window: "two hours", standard_multiplier: 0.7 }] },
			{ status: "guess", windows: WINDOWS.windows },
			{ status: "official", windows: "2h" },
			"2h",
		]) {
			expect(parseBackgroundCompletionWindows(windows)).toBeNull();
			expect(getProviderAvailablePlans(provider(windows))).toEqual(["standard", "priority", "batch"]);
		}
	});

	it("shows nothing when the route has no Standard prices", () => {
		const pricing = provider(WINDOWS, [rule("batch", "batch", "input_text_tokens", 1)]);
		expect(getProviderAvailablePlans(pricing)).toEqual(["batch"]);
		expect(getProviderPricingRulesForPlan(pricing, "background_2h")).toEqual([]);
	});

	it("only scales the routes that offer the window", () => {
		const pricing: ProviderPricing = {
			...provider(),
			provider_models: [
				model({ background_completion_windows: WINDOWS }),
				model({ id: "openai:openai/gpt-6.2-pro", model_id: "openai/gpt-6.2-pro" }),
			],
			pricing_rules: [
				rule("sol", "standard", "input_text_tokens", 2, []),
				rule("pro", "standard", "input_text_tokens", 30, [], "openai:openai/gpt-6.2-pro:text.generate"),
			],
		};
		expect(getProviderPricingRulesForPlan(pricing, "background_2h").map((entry) => entry.price_per_unit)).toEqual([1.4]);
	});

	it("reports the discount against Standard", () => {
		const pricing = provider();
		expect(getBackgroundWindowDiscountPercent(pricing, "background_2h")).toBe(30);
		expect(getBackgroundWindowDiscountPercent(pricing, "background_8h")).toBe(40);
		expect(derivePlanMultiplier({ provider: pricing, basePlan: "standard", targetPlan: "background_2h", nowMs: Date.parse("2026-12-10T00:00:00Z") }))
			.toMatchObject({ multiplier: 0.7 });
	});

	it("describes the Standard route, which background requests run on", () => {
		expect(getProviderModelScopeForPlan(provider(), "background_2h").map((entry) => entry.service_tier)).toEqual(["standard"]);
	});
});

describe("background window presentation", () => {
	it("reuses the Flex tier styles and treats windows as asynchronous", () => {
		expect(getServiceTierVisualPlan("background_8h")).toBe("flex");
		expect(getTierFilterMeta("background_2h")).toBe(getTierFilterMeta("flex"));
		expect(isAsynchronousServiceTier("background_2h")).toBe(true);
		expect(isAsynchronousServiceTier("batch")).toBe(true);
		expect(isAsynchronousServiceTier("standard")).toBe(false);
		expect(isSelectableServiceTier("background_2h")).toBe(true);
		expect(backgroundWindowLabel("background_8h")).toBe("8h");
		expect(backgroundWindowLabel("batch")).toBeNull();
	});

	it("explains how to request the window in the tier tooltip", () => {
		const hoverCards = (enCatalogue as unknown as { hoverCards: Record<string, string> }).hoverCards;
		const copy = (key: string, values: Record<string, string> = {}) =>
			hoverCards[key].replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? `{${name}}`);
		const { label, tooltip } = getServiceTierBadgeText("background_2h", null, copy, {
			label: "Flex 2h",
			description: "Flex pricing for background requests on the Responses API that may take up to 2 hours; 30% below Standard.",
		});
		expect(label).toBe("Flex 2h");
		expect(tooltip).toBe(
			"Flex pricing for background requests on the Responses API that may take up to 2 hours; 30% below Standard. " +
			"Request it by setting background to true and background_options.completion_window to 2h. " +
			"Setting service_tier to flex doesn't select it, and it is not selected automatically.",
		);
	});

	it("labels the windows as Flex in English", () => {
		const quickstart = (enCatalogue as unknown as {
			models: { detail: { quickstart: Record<string, string> } };
		}).models.detail.quickstart;
		expect(quickstart.tierBackgroundWindow.replace("{window}", "8h")).toBe("Flex 8h");
	});
});
