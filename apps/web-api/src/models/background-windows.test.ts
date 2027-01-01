import { describe, expect, it } from "vitest";
import {
	attachBackgroundCompletionWindows,
	parseBackgroundCompletionWindows,
	routeBackgroundCompletionWindows,
} from "@/models/background-windows";

const WINDOWS = {
	status: "official",
	source_url: "https://developers.openai.com/api/docs/pricing",
	checked_at: "2026-12-10",
	windows: [
		{ window: "8h", standard_multiplier: 0.6 },
		{ window: "2h", standard_multiplier: 0.7 },
	],
};

const PARSED = {
	status: "official",
	source_url: "https://developers.openai.com/api/docs/pricing",
	checked_at: "2026-12-10",
	windows: [
		{ window: "2h", standard_multiplier: 0.7 },
		{ window: "8h", standard_multiplier: 0.6 },
	],
};

describe("parseBackgroundCompletionWindows", () => {
	it("keeps valid windows, shortest first", () => {
		expect(parseBackgroundCompletionWindows(WINDOWS)).toEqual(PARSED);
		expect(routeBackgroundCompletionWindows({ background_completion_windows: WINDOWS })).toEqual(PARSED);
	});

	it("drops malformed windows and ignores metadata with none left", () => {
		expect(parseBackgroundCompletionWindows({
			...WINDOWS,
			windows: [
				{ window: "2h", standard_multiplier: 0.7 },
				{ window: "2h", standard_multiplier: 0.5 },
				{ window: "soonest", standard_multiplier: 0.9 },
				{ window: "8h", standard_multiplier: 1.2 },
				{ window: "4h", standard_multiplier: "0.5" },
				{ window: "6h", standard_multiplier: 0 },
				null,
			],
		})?.windows).toEqual([{ window: "2h", standard_multiplier: 0.7 }]);
		expect(parseBackgroundCompletionWindows({ ...WINDOWS, status: "rumoured" })).toBeNull();
		expect(parseBackgroundCompletionWindows({ ...WINDOWS, windows: "2h" })).toBeNull();
		expect(parseBackgroundCompletionWindows({ ...WINDOWS, windows: [{ window: "2h", standard_multiplier: 2 }] })).toBeNull();
		expect(parseBackgroundCompletionWindows([WINDOWS])).toBeNull();
		expect(routeBackgroundCompletionWindows(null)).toBeNull();
		expect(routeBackgroundCompletionWindows({})).toBeNull();
	});

	it("drops a source URL that is not https", () => {
		expect(parseBackgroundCompletionWindows({ ...WINDOWS, source_url: "javascript:alert(1)" })?.source_url).toBeNull();
	});
});

describe("attachBackgroundCompletionWindows", () => {
	const now = Date.parse("2026-12-10T12:00:00Z");
	const provider = (rules: Array<Record<string, unknown>>) => ({
		provider: { api_provider_id: "openai" },
		provider_models: [
			{ id: "openai:openai/gpt-6.2-sol", api_provider_id: "openai", model_id: "openai/gpt-6.2-sol", service_tier: "standard" },
			{ id: "openai:openai/gpt-6.2-sol", api_provider_id: "openai", model_id: "openai/gpt-6.2-sol", service_tier: "batch" },
		],
		pricing_rules: rules,
	});
	const windows = new Map([["openai:openai/gpt-6.2-sol", parseBackgroundCompletionWindows(WINDOWS)!]]);

	it("attaches windows to routes with an active Standard price", () => {
		const [result] = attachBackgroundCompletionWindows([provider([
			{ model_key: "openai:openai/gpt-6.2-sol:text.generate", pricing_plan: "standard", effective_to: null },
		])], windows, now);
		expect(result.provider_models).toEqual([
			expect.objectContaining({ service_tier: "standard", background_completion_windows: PARSED }),
			expect.objectContaining({ service_tier: "batch", background_completion_windows: PARSED }),
		]);
	});

	it("leaves windows off routes without an active Standard price", () => {
		const [batchOnly] = attachBackgroundCompletionWindows([provider([
			{ model_key: "openai:openai/gpt-6.2-sol:text.generate", pricing_plan: "batch", effective_to: null },
		])], windows, now);
		const [expired] = attachBackgroundCompletionWindows([provider([
			{ model_key: "openai:openai/gpt-6.2-sol:text.generate", pricing_plan: "standard", effective_to: "2026-12-01T00:00:00Z" },
		])], windows, now);
		for (const result of [batchOnly, expired]) {
			for (const model of result.provider_models as Array<Record<string, unknown>>) {
				expect(model).not.toHaveProperty("background_completion_windows");
			}
		}
	});

	it("leaves routes without windows unchanged", () => {
		const [result] = attachBackgroundCompletionWindows([provider([
			{ model_key: "openai:openai/gpt-6.2-sol:text.generate", pricing_plan: "standard", effective_to: null },
		])], new Map(), now);
		for (const model of result.provider_models as Array<Record<string, unknown>>) {
			expect(model).not.toHaveProperty("background_completion_windows");
		}
	});

	it("revalidates windows already on the model when no map is given", () => {
		const [result] = attachBackgroundCompletionWindows([{
			provider_models: [
				{ id: "a", api_provider_id: "openai", model_id: "openai/a", background_completion_windows: WINDOWS },
				{ id: "b", api_provider_id: "openai", model_id: "openai/b", background_completion_windows: { status: "official", windows: [] } },
			],
			pricing_rules: [
				{ model_key: "openai:openai/a:text.generate", pricing_plan: "standard" },
				{ model_key: "openai:openai/b:text.generate", pricing_plan: "standard" },
			],
		}], undefined, now);
		const [a, b] = result.provider_models as Array<Record<string, unknown>>;
		expect(a.background_completion_windows).toEqual(PARSED);
		expect(b).not.toHaveProperty("background_completion_windows");
	});
});
