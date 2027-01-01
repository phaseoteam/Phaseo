import { describe, expect, it } from "vitest";
import {
	deriveDiscountedWindowPriceCard,
	filterBackgroundWindowCandidates,
	normalizeFlexWindowRequest,
	readBackgroundOptions,
	routeSupportsDiscountedWindow,
	scalePrice,
	validateBackgroundOptions,
} from "./background-windows";
import { ResponsesSchema } from "./schemas";
import type { PriceCard } from "@pipeline/pricing/types";

describe("readBackgroundOptions", () => {
	it("reads the window and continuation ID", () => {
		expect(readBackgroundOptions({ background_options: { completion_window: "8h", continuation_id: " run-1 " } }))
			.toEqual({ completionWindow: "8h", continuationId: "run-1" });
	});
	it("is undefined without background_options", () => {
		expect(readBackgroundOptions({ background: true })).toBeUndefined();
		expect(readBackgroundOptions({ background_options: {} })).toBeUndefined();
	});
});

describe("validateBackgroundOptions (matches OpenAI's 400s probed 2026-11-19)", () => {
	const base = { background: true, background_options: { completion_window: "2h" } };
	it("accepts a background request on the standard tier", () => {
		expect(validateBackgroundOptions(base)).toEqual([]);
		expect(validateBackgroundOptions({ ...base, service_tier: "default" })).toEqual([]);
		expect(validateBackgroundOptions({ ...base, service_tier: "auto" })).toEqual([]);
	});
	it("accepts flex and a missing background, which normalizeFlexWindowRequest translates", () => {
		expect(validateBackgroundOptions({ ...base, service_tier: "flex" })).toEqual([]);
		expect(validateBackgroundOptions({ background_options: { completion_window: "8h" } })).toEqual([]);
	});
	it("rejects background: false, streaming and other tiers", () => {
		expect(validateBackgroundOptions({ ...base, background: false })[0]?.message).toBe("A completion window runs in the background. Remove background: false.");
		expect(validateBackgroundOptions({ ...base, stream: true })[0]?.path).toEqual(["stream"]);
		expect(validateBackgroundOptions({ ...base, service_tier: "priority" })[0]).toEqual({
			path: ["service_tier"],
			message: "A completion window runs on Flex pricing. Set service_tier to \"flex\" or leave it unset.",
		});
	});
	it("does not constrain soonest", () => {
		expect(validateBackgroundOptions({ stream: true, background_options: { completion_window: "soonest" } })).toEqual([]);
	});
});

describe("normalizeFlexWindowRequest", () => {
	const window = { model: "openai/gpt-6.2-sol", input: "hi", background_options: { completion_window: "2h" } };
	it("turns flex plus a window into Standard and implies background", () => {
		expect(normalizeFlexWindowRequest("responses", { ...window, service_tier: "flex" }))
			.toEqual({ ...window, service_tier: "default", background: true });
		expect(normalizeFlexWindowRequest("responses", { ...window, service_tier: " Flex ", background: true }))
			.toEqual({ ...window, service_tier: "default", background: true });
	});
	it("implies background for any window and keeps other tiers for validation", () => {
		expect(normalizeFlexWindowRequest("responses", window)).toEqual({ ...window, background: true });
		expect(normalizeFlexWindowRequest("responses", { ...window, service_tier: "priority", background: false }))
			.toEqual({ ...window, service_tier: "priority", background: false });
	});
	it("leaves flex alone without a discounted window, and other endpoints alone", () => {
		const flex = { model: "openai/gpt-6.1-terra", input: "hi", service_tier: "flex" };
		expect(normalizeFlexWindowRequest("responses", flex)).toBe(flex);
		const soonest = { ...flex, background: true, background_options: { completion_window: "soonest" } };
		expect(normalizeFlexWindowRequest("responses", soonest)).toBe(soonest);
		const chat = { ...window, service_tier: "flex" };
		expect(normalizeFlexWindowRequest("chat.completions", chat)).toBe(chat);
	});
});

describe("ResponsesSchema background_options", () => {
	const body = { model: "openai/gpt-6.2-sol", input: "hi", background: true };
	it("accepts the documented windows", () => {
		for (const completion_window of ["soonest", "2h", "8h"]) {
			expect(ResponsesSchema.safeParse({ ...body, background_options: { completion_window } }).success).toBe(true);
		}
	});
	it("rejects other windows, unknown keys and rule violations", () => {
		expect(ResponsesSchema.safeParse({ ...body, background_options: { completion_window: "4h" } }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...body, background_options: { completion_window: "2h", priority: 1 } }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...body, stream: true, background_options: { completion_window: "2h" } }).success).toBe(false);
		expect(ResponsesSchema.safeParse({ ...body, background: false, background_options: { completion_window: "8h" } }).success).toBe(false);
	});
});

describe("ResponsesSchema webhook", () => {
	const body = { model: "openai/gpt-6.2-sol", input: "hi", background: true };
	const issues = (value: Record<string, unknown>) => {
		const parsed = ResponsesSchema.safeParse(value);
		return parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
	};

	it("accepts an endpoint webhook on a background request and parses it like video", () => {
		const parsed = ResponsesSchema.safeParse({ ...body, webhook: { endpoint_id: "we_1", events: ["response.completed", "response.canceled"] } });
		expect(parsed.success).toBe(true);
		expect((parsed as { data: Record<string, unknown> }).data.webhook).toEqual({
			endpointId: "we_1",
			secret: null,
			events: ["response.completed", "response.cancelled"],
		});
		const withoutEvents = ResponsesSchema.safeParse({ ...body, webhook: { endpoint_id: "we_1" } });
		expect((withoutEvents as { data: Record<string, unknown> }).data.webhook).toEqual({ endpointId: "we_1", secret: null, events: [] });
	});

	it("requires background: true and no streaming", () => {
		const { background: _background, ...foreground } = body;
		expect(issues({ ...foreground, webhook: { endpoint_id: "we_1" } })).toEqual(["webhook: webhook requires background to be true."]);
		expect(issues({ ...body, background: false, webhook: { endpoint_id: "we_1" } })).toEqual(["webhook: webhook requires background to be true."]);
		expect(issues({ ...body, stream: true, webhook: { endpoint_id: "we_1" } })).toEqual(["webhook: webhook requires stream to be false."]);
	});

	it("rejects unknown keys, a URL instead of an endpoint and unsupported events", () => {
		expect(issues({ ...body, webhook: { endpoint_id: "we_1", secret: "whsec" } }).length).toBeGreaterThan(0);
		expect(issues({ ...body, webhook: { url: "https://example.com/hook" } }).length).toBeGreaterThan(0);
		expect(issues({ ...body, webhook: { endpoint_id: "" } }).length).toBeGreaterThan(0);
		expect(issues({ ...body, webhook: { endpoint_id: "we_1", events: ["response.progress"] } }).length).toBeGreaterThan(0);
		expect(issues({ ...body, webhook: { endpoint_id: "we_1", events: ["video.completed"] } }).length).toBeGreaterThan(0);
	});
});

describe("routing", () => {
	it("serves discounted windows only on OpenAI for the beta models", () => {
		expect(routeSupportsDiscountedWindow("openai", "gpt-6.2-sol")).toBe(true);
		expect(routeSupportsDiscountedWindow("openai", "openai/gpt-6-luna")).toBe(true);
		expect(routeSupportsDiscountedWindow("openai", "gpt-6.3-astra")).toBe(true);
		expect(routeSupportsDiscountedWindow("openai", "openai/gpt-6.3-sol")).toBe(true);
		expect(routeSupportsDiscountedWindow("openai", "gpt-6.3-sol-pro")).toBe(false);
		expect(routeSupportsDiscountedWindow("openai", "gpt-6.1-sol")).toBe(false);
		expect(routeSupportsDiscountedWindow("openai", "gpt-6.2-sol-pro")).toBe(false);
		expect(routeSupportsDiscountedWindow("azure", "gpt-6.2-sol")).toBe(false);
		expect(routeSupportsDiscountedWindow("openai-eu", "gpt-6.2-sol")).toBe(false);
	});
	it("drops routes that cannot run the window and keeps all routes otherwise", () => {
		const providers = [
			{ providerId: "openai", apiModelId: "gpt-6.2-astra" },
			{ providerId: "azure", apiModelId: "gpt-6.2-astra" },
		];
		expect(filterBackgroundWindowCandidates({ background_options: { completion_window: "8h" } }, providers))
			.toEqual({ providers: [providers[0]], droppedProviderIds: ["azure"], window: "8h" });
		expect(filterBackgroundWindowCandidates({ background_options: { completion_window: "soonest" } }, providers).droppedProviderIds)
			.toEqual(["azure"]);
		expect(filterBackgroundWindowCandidates({ background: true }, providers))
			.toEqual({ providers, droppedProviderIds: [] });
	});
});

describe("pricing", () => {
	it("scales decimal price strings exactly", () => {
		expect(scalePrice("0.000008", 7)).toBe("0.0000056");
		expect(scalePrice("0.00004", 6)).toBe("0.000024");
		expect(scalePrice("0.0000001", 7)).toBe("0.00000007");
		expect(scalePrice("2", 6)).toBe("1.2");
		expect(scalePrice("10", 7)).toBe("7");
		expect(scalePrice("0", 7)).toBe("0");
	});
	it("derives the window card from standard rules only", () => {
		const card = {
			provider: "openai",
			model: "gpt-6.2-astra",
			endpoint: "responses",
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: null,
			rules: [
				{ id: "a", pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1, price_per_unit: "0.000008", currency: "USD", match: [], priority: 0, note: null, tiering_mode: null },
				{ id: "b", pricing_plan: "standard", meter: "output_text_tokens", unit: "token", unit_size: 1, price_per_unit: "0.00004", currency: "USD", match: [], priority: 0, note: null, tiering_mode: null },
				{ id: "c", pricing_plan: "priority", meter: "input_text_tokens", unit: "token", unit_size: 1, price_per_unit: "0.000016", currency: "USD", match: [], priority: 0, note: null, tiering_mode: null },
			],
		} as unknown as PriceCard;
		const derived = deriveDiscountedWindowPriceCard(card, "8h");
		expect(derived?.rules.map((rule) => [rule.pricing_plan, rule.meter, rule.price_per_unit])).toEqual([
			["background_8h", "input_text_tokens", "0.0000048"],
			["background_8h", "output_text_tokens", "0.000024"],
		]);
		expect(deriveDiscountedWindowPriceCard({ ...card, rules: [card.rules[2]!] } as PriceCard, "2h")).toBeNull();
	});
});
