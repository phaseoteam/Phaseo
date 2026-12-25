import { describe, test, expect } from "vitest";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import {
	buildProviderSections,
	formatRequestMeterUnit,
	buildProviderTablePriceColumns,
	buildProviderTablePriceSummary,
	buildProviderTablePriceSummaryForColumn,
	formatPricingHistoryUnitLabel,
	normalizePricingHistoryPrice,
	calculateDailyAveragePricingMeterPrice,
	getAvailableProviderTablePriceDirections,
	getUtcPricingScheduleTimes,
	withoutRegionSurchargeRules,
} from "./pricingHelpers";

test("localizes 3D billing units and keeps custom labels", () => {
	const render = (label: string) => formatRequestMeterUnit(label, key => key, "de-DE");
	expect(render("Per view")).toBe("/ unitsSingular.view");
	expect(render("Per generation")).toBe("/ unitsSingular.generation");
	expect(render("Per 2 views")).toBe("/ 2 units.view");
	expect(render("Per 2 requests")).toBe("/ 2 units.request");
	expect(render("Per camera angle")).toBe("/ camera angle");
});

function makeProviderPricing(): ProviderPricing {
	return {
		provider: {
			api_provider_id: "openai",
			api_provider_name: "OpenAI",
			provider_family_id: "openai",
			offer_label: null,
			offer_scope: "global",
			colour: null,
			link: null,
			country_code: null,
			residency_mode: "unknown",
			default_execution_regions: null,
			default_data_regions: null,
			zero_data_retention: false,
			residency_source_url: null,
			residency_notes: null,
			regional_pricing_mode: "unknown",
			regional_pricing_uplift_percent: null,
			pricing_source_url: null,
			regional_pricing_notes: null,
			prompt_training_policy: null,
			prompt_training_notes: null,
			prompt_training_source_url: null,
			user_identifier_policy: null,
			user_identifier_notes: null,
			privacy_policy_url: null,
			terms_of_service_url: null,
		},
		provider_models: [
			{
				id: "openai:gpt-5.5:responses",
				api_provider_id: "openai",
				model_id: "openai/gpt-5.5",
				endpoint: "responses",
				capability_status: "active",
				is_active_gateway: true,
				input_modalities: "text",
				output_modalities: "text",
				context_length: 400000,
				max_input_tokens: 400000,
				max_output_tokens: 128000,
			},
			{
				id: "openai:gpt-5.5:batch",
				api_provider_id: "openai",
				model_id: "openai/gpt-5.5",
				endpoint: "batch",
				capability_status: "active",
				is_active_gateway: true,
				input_modalities: "text",
				output_modalities: "text",
				context_length: 400000,
				max_input_tokens: 400000,
				max_output_tokens: 128000,
			},
		],
		pricing_rules: [
			{
				id: "std-input-short",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 5,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [{ path: "usage.input_tokens", op: "lte", value: 272000 }],
			},
			{
				id: "std-input-long",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 10,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [{ path: "usage.input_tokens", op: "gt", value: 272000 }],
			},
			{
				id: "prio-input-short",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "priority",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 12.5,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [{ path: "usage.input_tokens", op: "lt", value: 272001 }],
			},
			{
				id: "prio-input-long",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "priority",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 25,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [{ path: "usage.input_tokens", op: "gte", value: 272001 }],
			},
		],
	};
}

describe("buildProviderSections", () => {
	test("classifies decisions endpoint token pricing as input and output", () => {
		const provider = makeProviderPricing();
		provider.provider.api_provider_id = "typesafe";
		provider.provider.api_provider_name = "TypeSafe";
		provider.provider.provider_family_id = "typesafe";
		provider.provider_models = [
			{
				...provider.provider_models[0],
				id: "typesafe:typesafe/jev-1.13.0:decisions.make",
				api_provider_id: "typesafe",
				model_id: "typesafe/jev-1.13.0",
				endpoint: "decisions.make",
				input_modalities: "text",
				output_modalities: "decisions",
			},
		];
		provider.pricing_rules = [
			{
				...provider.pricing_rules[0],
				id: "typesafe-input",
				model_key: "typesafe:typesafe/jev-1.13.0:decisions.make",
				meter: "input_tokens",
				price_per_unit: 0.042,
				match: [],
			},
			{
				...provider.pricing_rules[0],
				id: "typesafe-output",
				model_key: "typesafe:typesafe/jev-1.13.0:decisions.make",
				meter: "output_tokens",
				price_per_unit: 0,
				match: [],
			},
		];

		const sections = buildProviderSections(
			provider,
			"standard",
			new Date("2026-09-20T12:00:00.000Z"),
		);

		expect(sections.decisionTokens?.in).toEqual([
			expect.objectContaining({ per1M: 0.042 }),
		]);
		expect(sections.decisionTokens?.out).toEqual([
			expect.objectContaining({ per1M: 0 }),
		]);
		expect(sections.otherRules).toHaveLength(0);
		expect(buildProviderTablePriceSummary(sections, "input").primary).toMatchObject({
			label: "decisions",
			price: 0.042,
			unitLabel: "Per 1M tokens",
			unitShortLabel: "/M",
		});
		expect(buildProviderTablePriceSummary(sections, "output").primary).toMatchObject({
			label: "decisions",
			price: 0,
			formattedPrice: "Free",
		});
	});

	test("keeps a model's Decisions prices out of its text prices", () => {
		// GPT-6 Luna on OpenAI: text at $0.10 / $0.50, Decisions at $0.10 / $0 with
		// token meters the API declares as text. The table showed output as "Free".
		const provider = makeProviderPricing();
		provider.provider_models = [
			{
				...provider.provider_models[0],
				id: "openai:openai/gpt-6-luna:text.generate",
				model_id: "openai/gpt-6-luna",
				endpoint: "text.generate",
			},
		];
		const rule = (id: string, meter: string, price: number, capability: string) => ({
			...provider.pricing_rules[0],
			id,
			model_key: `openai:openai/gpt-6-luna:${capability}`,
			capability_id: capability,
			modality: "text",
			meter,
			price_per_unit: price,
			match: [],
		});
		provider.pricing_rules = [
			rule("text-input", "input_text_tokens", 0.1, "text.generate"),
			rule("text-output", "output_text_tokens", 0.5, "text.generate"),
			// No provider_models entry for decisions.make: the rule's capability must still win.
			rule("decisions-input", "input_tokens", 0.1, "decisions.make"),
			rule("decisions-output", "output_tokens", 0, "decisions.make"),
		] as any;

		const sections = buildProviderSections(provider, "standard", new Date("2026-11-04T12:00:00.000Z"));

		expect(sections.textTokens?.out).toEqual([expect.objectContaining({ per1M: 0.5 })]);
		expect(sections.decisionTokens?.out).toEqual([expect.objectContaining({ per1M: 0 })]);
		expect(buildProviderTablePriceSummary(sections, "output").primary).toMatchObject({ label: "text", price: 0.5 });
	});

	test("normalizes duration summaries to a per-minute rate", () => {
		const provider = makeProviderPricing();
		provider.provider_models = [{
			...provider.provider_models[0],
			id: "openai:openai/video-example:video.generate",
			model_id: "openai/video-example",
			endpoint: "video.generate",
			input_modalities: "video",
			output_modalities: "video",
		}];
		provider.pricing_rules = [
			{
				...provider.pricing_rules[0],
				id: "video-input-minute",
				model_key: "openai:openai/video-example:video.generate",
				meter: "input_video_minutes",
				unit: "minute",
				unit_size: 1,
				price_per_unit: 0.6,
				match: [],
			},
			{
				...provider.pricing_rules[0],
				id: "video-input-second",
				model_key: "openai:openai/video-example:video.generate",
				meter: "input_video_seconds",
				unit: "second",
				unit_size: 1,
				price_per_unit: 0.02,
				match: [],
			},
		];

		const sections = buildProviderSections(provider, "standard");

		expect(buildProviderTablePriceSummary(sections, "input").primary).toMatchObject({
			label: "video",
			price: 0.6,
			formattedPrice: "$0.60",
			unitLabel: "Per minute",
			unitShortLabel: "/min",
		});
	});

	test("lists GPT Live's active and standby session rates per minute", () => {
		const provider = makeProviderPricing();
		provider.provider_models = [{
			...provider.provider_models[0],
			id: "openai:openai/gpt-live-1:audio.realtime",
			model_id: "openai/gpt-live-1",
			endpoint: "audio.realtime",
			input_modalities: "text,audio",
			output_modalities: "text,audio",
		}];
		const rule = { ...provider.pricing_rules[0], model_key: "openai:openai/gpt-live-1:audio.realtime", unit: "minute", unit_size: 1, match: [] };
		provider.pricing_rules = [
			{ ...rule, id: "live-active", meter: "audio_minutes", price_per_unit: 0.05 },
			{ ...rule, id: "live-standby", meter: "standby_audio_minutes", price_per_unit: 0.02 },
		];

		const sections = buildProviderSections(provider, "standard");

		expect(sections.otherRules.map(({ meter, price, unitLabel }) => ({ meter, price, unitLabel }))).toEqual([
			{ meter: "audio_minutes", price: 0.05, unitLabel: "Per minute" },
			{ meter: "standby_audio_minutes", price: 0.02, unitLabel: "Per minute" },
		]);
		// The cheaper standby rate never stands in as the model's headline price.
		expect(buildProviderTablePriceSummary(sections, "input")).toMatchObject({ primary: { price: 0.05, unitLabel: "Per minute" }, secondary: null });
	});

	test("shows a per-minute session price with no input/output split as a Usage column", () => {
		const provider = makeProviderPricing();
		provider.provider_models = [{
			...provider.provider_models[0],
			id: "openai:openai/gpt-live-1.1:audio.realtime",
			model_id: "openai/gpt-live-1.1",
			endpoint: "audio.realtime",
			input_modalities: "text,audio",
			output_modalities: "text,audio",
		}];
		// Matches the live payload: modality audio, no direction.
		const rule = { ...provider.pricing_rules[0], model_key: "openai:openai/gpt-live-1.1:audio.realtime", unit: "minute", unit_size: 1, match: [], modality: "audio", direction: null };
		provider.pricing_rules = [
			{ ...rule, id: "live-active", meter: "audio_minutes", price_per_unit: 0.05 },
			{ ...rule, id: "live-standby", meter: "standby_audio_minutes", price_per_unit: 0.02 },
		];

		const sections = buildProviderSections(provider, "standard");
		const columns = buildProviderTablePriceColumns([sections]);

		expect(columns).toEqual([
			expect.objectContaining({ direction: "input", modality: "audio", label: "Usage", unitLabel: "Per minute", headerUnitLabel: "$/min" }),
		]);
		expect(buildProviderTablePriceSummaryForColumn(sections, columns[0]!)).toMatchObject({
			primary: { price: 0.05, unitLabel: "Per minute" },
			secondary: null,
		});
	});

	test("shows a per-request price as a Usage column when the route has no other price", () => {
		const provider = makeProviderPricing();
		provider.provider_models = [{
			...provider.provider_models[0],
			id: "cohere:cohere/rerank-v3.5:text.rerank",
			model_id: "cohere/rerank-v3.5",
			endpoint: "text.rerank",
		}];
		provider.pricing_rules = [{
			...provider.pricing_rules[0],
			id: "rerank-request",
			model_key: "cohere:cohere/rerank-v3.5:text.rerank",
			meter: "requests",
			unit: "request",
			unit_size: 1,
			price_per_unit: 0.002,
			match: [],
		}];

		const sections = buildProviderSections(provider, "standard");
		const columns = buildProviderTablePriceColumns([sections]);

		expect(columns).toEqual([
			expect.objectContaining({ direction: "input", label: "Usage", headerUnitLabel: "$/request" }),
		]);
		expect(buildProviderTablePriceSummaryForColumn(sections, columns[0]!)).toMatchObject({
			primary: { price: 0.002 },
		});
	});

	test("labels a request meter with its display unit when it counts something else", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0],
			id: "rerank-search-unit",
			meter: "requests",
			unit: "request",
			unit_size: 1,
			price_per_unit: 0.002,
			display_unit: "1 search unit",
			match: [],
		}];

		const sections = buildProviderSections(provider, "standard");
		const columns = buildProviderTablePriceColumns([sections]);

		expect(columns).toEqual([
			expect.objectContaining({ usage: true, unitLabel: "Per search unit", headerUnitLabel: "$/search unit" }),
		]);
	});

	test("keeps the billing quantity for a bulk-priced named request unit", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0],
			id: "rerank-bulk",
			meter: "requests",
			unit: "request",
			unit_size: 1000,
			price_per_unit: 2,
			display_unit: "search units",
			match: [],
		}];

		const columns = buildProviderTablePriceColumns([buildProviderSections(provider, "standard")]);

		expect(columns).toEqual([
			expect.objectContaining({ usage: true, unitLabel: "Per 1,000 search units" }),
		]);
	});

	test("keeps a per-request fee out of the columns when the route also has token prices", () => {
		const provider = makeProviderPricing();
		const base = provider.pricing_rules[0]!;
		provider.pricing_rules = [
			{ ...base, id: "tokens-in", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 1, match: [] },
			{ ...base, id: "fee", meter: "requests", unit: "request", unit_size: 1, price_per_unit: 0.01, match: [] },
		];

		const columns = buildProviderTablePriceColumns([buildProviderSections(provider, "standard")]);

		expect(columns.map((column) => column.label)).toEqual(["Input"]);
	});

	test("uses duration pricing as the base summary for audio models", () => {
		const provider = makeProviderPricing();
		provider.provider_models = [{
			...provider.provider_models[0],
			id: "openai:openai/audio-example:audio.transcribe",
			model_id: "openai/audio-example",
			endpoint: "audio.transcribe",
			input_modalities: "audio",
			output_modalities: "text",
		}];
		provider.pricing_rules = [{
			...provider.pricing_rules[0],
			id: "audio-input-minute",
			model_key: "openai:openai/audio-example:audio.transcribe",
			meter: "input_audio_minutes",
			unit: "minute",
			unit_size: 1,
			price_per_unit: 0.6,
			match: [],
		}];

		const sections = buildProviderSections(provider, "standard");

		expect(sections.otherRules).toHaveLength(0);
		expect(sections.mediaInputs).toEqual([
			expect.objectContaining({ mod: "audio", unitLabel: "Per minute" }),
		]);
		expect(buildProviderTablePriceSummary(sections, "input").primary).toMatchObject({
			label: "audio",
			price: 0.6,
			unitLabel: "Per minute",
			unitShortLabel: "/min",
		});
	});

	test.each([
		{
			name: "bytes",
			meter: "input_text_bytes",
			unit: "byte",
			unitSize: 1_000,
			price: 0.015,
			direction: "input" as const,
			expectedPrice: 15,
			expectedUnit: "Per 1M bytes",
			expectedShortUnit: "/M bytes",
		},
		{
			name: "characters",
			meter: "input_characters",
			unit: "character",
			unitSize: 1_000,
			price: 0.1,
			direction: "input" as const,
			expectedPrice: 0.1,
			expectedUnit: "Per 1K characters",
			expectedShortUnit: "/1K Chars",
		},
		{
			name: "pixels",
			meter: "image_pixels",
			unit: "pixel",
			unitSize: 1_000,
			price: 0.002,
			direction: "output" as const,
			expectedPrice: 2,
			expectedUnit: "Per 1M pixels",
			expectedShortUnit: "/MP",
		},
		{
			name: "pages",
			meter: "input_pages",
			unit: "page",
			unitSize: 100,
			price: 1,
			direction: "input" as const,
			expectedPrice: 0.01,
			expectedUnit: "Per page",
			expectedShortUnit: "/page",
		},
		{
			name: "frames",
			meter: "output_video_frames",
			unit: "frame",
			unitSize: 100,
			price: 0.7,
			direction: "output" as const,
			expectedPrice: 0.007,
			expectedUnit: "Per frame",
			expectedShortUnit: "/frame",
		},
		{
			name: "messages",
			meter: "input_text_messages",
			unit: "message",
			unitSize: 100,
			price: 0.4,
			direction: "input" as const,
			expectedPrice: 0.004,
			expectedUnit: "Per message",
			expectedShortUnit: "/message",
		},
		{
			name: "credits",
			meter: "bfl_credits",
			unit: "credit",
			unitSize: 100,
			price: 1,
			direction: "output" as const,
			expectedPrice: 0.01,
			expectedUnit: "Per credit",
			expectedShortUnit: "/credit",
		},
		{
			name: "images",
			meter: "output_image",
			unit: "image",
			unitSize: 1,
			price: 0.04,
			direction: "output" as const,
			expectedPrice: 0.04,
			expectedUnit: "Per image",
			expectedShortUnit: "/image",
		},
		{
			name: "videos",
			meter: "output_video",
			unit: "video",
			unitSize: 1,
			price: 0.4,
			direction: "output" as const,
			expectedPrice: 0.4,
			expectedUnit: "Per video",
			expectedShortUnit: "/video",
		},
		{
			name: "requests",
			meter: "requests",
			unit: "request",
			unitSize: 1_000,
			price: 10,
			direction: "input" as const,
			expectedPrice: 0.01,
			expectedUnit: "Per request",
			expectedShortUnit: "/request",
		},
	])(
		"normalizes $name pricing for provider table summaries",
		({ meter, unit, unitSize, price, direction, expectedPrice, expectedUnit, expectedShortUnit }) => {
			const provider = makeProviderPricing();
			provider.pricing_rules = [{
				...provider.pricing_rules[0]!,
				id: `normalized-${unit}`,
				meter,
				unit,
				unit_size: unitSize,
				price_per_unit: price,
				match: [],
			}];

			const summary = buildProviderTablePriceSummary(
				buildProviderSections(provider, "standard"),
				direction,
			);

			expect(summary.primary).toMatchObject({
				unitLabel: expectedUnit,
				unitShortLabel: expectedShortUnit,
			});
			expect(summary.primary?.price).toBeCloseTo(expectedPrice);
		},
	);

	test("labels provider-reported USD pricing as pass-through", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0]!,
			id: "native-provider-cost",
			meter: "deepinfra_cost_usd",
			unit: "USD",
			unit_size: 1,
			price_per_unit: 1,
			match: [],
		}];

		const summary = buildProviderTablePriceSummary(
			buildProviderSections(provider, "standard"),
			"output",
		);

		expect(summary.primary).toMatchObject({
			formattedPrice: "Pass-through",
			unitLabel: "Provider-reported cost",
			unitShortLabel: "",
			sortValue: null,
		});
		expect(summary.sortValue).toBeNull();
	});

	test("groups mixed pricing units into separate metric columns", () => {
		const provider = makeProviderPricing();
		const baseRule = provider.pricing_rules[0]!;
		provider.pricing_rules = [
			{ ...baseRule, id: "input-token", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 5, match: [] },
			{ ...baseRule, id: "input-image", meter: "input_image", unit: "image", unit_size: 1, price_per_unit: 0.01, match: [] },
			{ ...baseRule, id: "output-token", meter: "output_image_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 32, match: [] },
			{ ...baseRule, id: "output-pixels", meter: "image_pixels", unit: "pixel", unit_size: 1_000_000, price_per_unit: 0.053, match: [] },
		];

		const columns = buildProviderTablePriceColumns([
			buildProviderSections(provider, "standard"),
		]);

		expect(columns.map(({ label, headerUnitLabel }) => `${label} ${headerUnitLabel}`)).toEqual([
			"Text Input $/1M",
			"Image Input $/image",
			"Image Output $/1M",
			"Image Output $/MP",
		]);
	});

	test("uses SKU meter metadata for an unfamiliar meter key", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0]!,
			id: "custom-image-page",
			meter: "custom_widget_rate",
			modality: "image",
			direction: "output",
			display_label: "Rendered widget",
			display_unit: "100 widgets",
			unit: "widget",
			unit_size: 100,
			price_per_unit: 0.02,
			match: [],
		}];
		const sections = buildProviderSections(provider, "standard");
		const [column] = buildProviderTablePriceColumns([sections]);
		expect(sections.otherRules).toEqual([expect.objectContaining({
			meter: "custom_widget_rate",
			displayLabel: "Rendered widget",
			modality: "image",
			direction: "output",
		})]);
		expect(column).toMatchObject({ label: "Output", headerUnitLabel: "$/100 widgets" });
		expect(buildProviderTablePriceSummaryForColumn(sections, column!)).toMatchObject({
			primary: { price: 0.02 },
		});
		provider.pricing_rules[0]!.display_unit = "widgets";
		expect(buildProviderSections(provider, "standard").otherRules[0]?.unitLabel).toBe("Per 100 widgets");
	});

	test("shows speech character pricing per 1K characters in the provider table", () => {
		const provider = makeProviderPricing();
		const baseRule = provider.pricing_rules[0]!;
		provider.pricing_rules = [{
			...baseRule,
			id: "eleven-v4-characters",
			model_key: "openai:openai/gpt-5.5:audio.speech",
			meter: "input_characters",
			unit: "character",
			unit_size: 1_000,
			price_per_unit: 0.022,
			match: [],
		}];
		provider.provider_models[0] = {
			...provider.provider_models[0]!,
			endpoint: "audio.speech",
		};
		const sections = buildProviderSections(provider, "standard");
		const [column] = buildProviderTablePriceColumns([sections]);

		expect(sections.otherRules).toHaveLength(0);
		expect(sections.mediaInputs).toEqual([
			expect.objectContaining({ mod: "text", price: 0.022, unit: "character", unitQuantity: 1_000 }),
		]);
		expect(column).toMatchObject({ label: "Input", headerUnitLabel: "$/1K Chars" });
		expect(buildProviderTablePriceSummaryForColumn(sections, column!)).toMatchObject({
			primary: { price: 0.022, formattedPrice: "$0.022" },
		});
	});

	test("compares an introductory character price with its scheduled regular price", () => {
		const provider = makeProviderPricing();
		const baseRule = provider.pricing_rules[0]!;
		const intro = {
			...baseRule,
			id: "eleven-v4-intro",
			model_key: "openai:openai/gpt-5.5:audio.speech",
			meter: "input_characters",
			unit: "character",
			unit_size: 1_000,
			price_per_unit: 0.022,
			effective_from: "2026-09-28T00:00:00.000Z",
			effective_to: "2026-10-12T00:00:00.000Z",
			match: [],
		};
		provider.provider_models[0] = { ...provider.provider_models[0]!, endpoint: "audio.speech" };
		provider.pricing_rules = [intro, {
			...intro,
			id: "eleven-v4-regular",
			price_per_unit: 0.08,
			effective_from: "2026-10-12T00:00:00.000Z",
			effective_to: null,
		}];

		const sections = buildProviderSections(provider, "standard", new Date("2026-09-28T12:00:00.000Z"));
		expect(sections.otherRules).toHaveLength(0);
		expect(sections.mediaInputs).toEqual([
			expect.objectContaining({ mod: "text", price: 0.022, basePrice: 0.08, comparisonKind: "discount" }),
		]);
		expect(sections.upcomingChanges).toEqual([
			expect.objectContaining({ sectionKey: "textInputs", title: "Text Input", price: 0.08 }),
		]);
	});

	test("skips scheduled prices that repeat the current price", () => {
		const provider = makeProviderPricing();
		const search = {
			...provider.pricing_rules[0]!,
			id: "web-search-free-window",
			meter: "native_web_search_requests",
			unit: "request",
			unit_size: 1_000,
			price_per_unit: 2.5,
			effective_from: "2026-12-08T00:00:00.000Z",
			effective_to: "2026-12-16T08:00:00.000Z",
			match: [],
		};
		provider.pricing_rules = [search, {
			...search,
			id: "web-search-v2",
			effective_from: "2026-12-16T08:00:00.000Z",
			effective_to: "2027-01-01T00:00:00.000Z",
		}, {
			...search,
			id: "web-search-v3",
			price_per_unit: 3,
			effective_from: "2027-01-01T00:00:00.000Z",
			effective_to: null,
		}];

		const sections = buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z"));
		expect(sections.upcomingChanges).toEqual([
			expect.objectContaining({
				price: 3,
				currentPrice: 2.5,
				effectiveFrom: "2027-01-01T00:00:00.000Z",
				trend: "up",
			}),
		]);

		provider.pricing_rules = [search, {
			...search,
			id: "web-search-v2-priority",
			priority: 200,
			effective_from: "2026-12-16T08:00:00.000Z",
			effective_to: null,
		}, {
			...search,
			id: "web-search-v2-fallback",
			priority: 100,
			price_per_unit: 4,
			effective_from: "2026-12-16T08:00:00.000Z",
			effective_to: null,
		}];
		expect(
			buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z")).upcomingChanges,
		).toBeUndefined();

		const peak = (price: number) => [{ timezone: "UTC", start_time: "12:00", end_time: "16:00", price_per_unit: price }];
		provider.pricing_rules = [
			{ ...search, time_windows: peak(3) },
			{ ...search, id: "web-search-v2", effective_from: "2026-12-16T08:00:00.000Z", effective_to: null, time_windows: peak(4) },
		];
		expect(
			buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z")).upcomingChanges,
		).toEqual([expect.objectContaining({ price: 2.5, currentPrice: 2.5, trend: "flat" })]);

		// An app-only promotion at the new price does not hide a general change.
		provider.pricing_rules = [
			{ ...search, price_per_unit: 5 },
			{ ...search, id: "web-search-app-promo", priority: 200, match: [{ op: "eq", path: "client_id", value: "claude-code" }] },
			{ ...search, id: "web-search-v2", effective_from: "2026-12-16T08:00:00.000Z", effective_to: null },
		];
		expect(
			buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z")).upcomingChanges,
		).toEqual([expect.objectContaining({ price: 2.5, effectiveFrom: "2026-12-16T08:00:00.000Z" })]);

		// Window prices stored as strings still match.
		provider.pricing_rules = [
			{ ...search, time_windows: peak(3) },
			{ ...search, id: "web-search-v2", effective_from: "2026-12-16T08:00:00.000Z", effective_to: null, time_windows: [{ ...peak(3)[0]!, price_per_unit: "3" }] },
		];
		expect(
			buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z")).upcomingChanges,
		).toBeUndefined();

		// A window that becomes free is a change from a window with no price.
		provider.pricing_rules = [
			{ ...search, time_windows: [{ ...peak(3)[0]!, price_per_unit: null }] },
			{ ...search, id: "web-search-v2", effective_from: "2026-12-16T08:00:00.000Z", effective_to: null, time_windows: peak(0) },
		];
		expect(
			buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z")).upcomingChanges,
		).toEqual([expect.objectContaining({ effectiveFrom: "2026-12-16T08:00:00.000Z" })]);

		// A still-active higher-priority rule outranks a later lower-priority one.
		provider.pricing_rules = [search, {
			...search,
			id: "web-search-v2-priority",
			priority: 200,
			effective_from: "2026-12-16T08:00:00.000Z",
			effective_to: null,
		}, {
			...search,
			id: "web-search-v3-fallback",
			priority: 100,
			price_per_unit: 3,
			effective_from: "2027-01-01T00:00:00.000Z",
			effective_to: null,
		}];
		expect(
			buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z")).upcomingChanges,
		).toBeUndefined();

		provider.pricing_rules = [search, { ...search, id: "web-search-v2", effective_from: "2026-12-16T08:00:00.000Z", effective_to: null }];
		expect(
			buildProviderSections(provider, "standard", new Date("2026-12-08T17:00:00.000Z")).upcomingChanges,
		).toBeUndefined();
	});

	test("keeps conditional character prices in the detailed rules", () => {
		const provider = makeProviderPricing();
		provider.provider_models[0] = { ...provider.provider_models[0]!, endpoint: "audio.speech" };
		provider.pricing_rules = [{
			...provider.pricing_rules[0]!,
			model_key: "openai:openai/gpt-5.5:audio.speech",
			meter: "input_characters",
			unit: "character",
			unit_size: 1_000,
			price_per_unit: 0.03,
			match: [{ path: "request.voice", op: "eq", value: "premium" }],
		}];

		const sections = buildProviderSections(provider, "standard");
		expect(sections.mediaInputs).toBeUndefined();
		expect(sections.otherRules).toEqual([
			expect.objectContaining({ meter: "input_characters", price: 0.03 }),
		]);
	});

	function matchingInputProvider(price = 1.5): ProviderPricing {
		const provider = makeProviderPricing();
		const base = provider.pricing_rules[0]!;
		provider.pricing_rules = [
			...["text", "image", "video"].map((modality) => ({
				...base, id: `input-${modality}`, meter: `input_${modality}_tokens`,
				unit: "token", unit_size: 1_000_000, price_per_unit: price, match: [],
			})),
			{ ...base, id: "output-text", meter: "output_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 7.5, match: [] },
			{ ...base, id: "output-image", meter: "output_image_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 30, match: [] },
		];
		return provider;
	}

	test("combines equal token inputs and preserves unique output columns and sorting", () => {
		const sections = buildProviderSections(matchingInputProvider(), "standard");
		const columns = buildProviderTablePriceColumns([sections]);
		expect(columns.map((column) => column.label)).toEqual(["Input", "Text Output", "Image Output"]);
		expect(buildProviderTablePriceSummaryForColumn(sections, columns[0]!)).toMatchObject({
			primary: { formattedPrice: "$1.50", modality: "multimodal", label: "Text, Image, Video" },
			secondary: null, extraCount: 0, sortValue: 1.5,
		});
	});

	test("compares inputs within each provider rather than across provider prices", () => {
		const sections = [1.5, 0.75].map((price) => buildProviderSections(matchingInputProvider(price), "standard"));
		const columns = buildProviderTablePriceColumns(sections);
		expect(columns[0]!.label).toBe("Input");
		expect(buildProviderTablePriceSummaryForColumn(sections[1]!, columns[0]!).sortValue).toBe(0.75);
	});

	test("keeps one Input column across standard and expanded tiers with partial modality coverage", () => {
		const standard = buildProviderSections(matchingInputProvider(2), "standard");
		const flex = buildProviderSections(matchingInputProvider(1), "standard");
		const batch = buildProviderSections(matchingInputProvider(1), "standard");
		flex.imageTokens = undefined;
		batch.videoTokens = undefined;
		const columns = buildProviderTablePriceColumns([standard, flex, batch]);
		expect(columns.map((column) => column.label)).toEqual(["Input", "Text Output", "Image Output"]);
		const input = columns[0]!;
		expect(buildProviderTablePriceSummaryForColumn(standard, input).primary).toMatchObject({
			formattedPrice: "$2", label: "Text, Image, Video",
		});
		expect(buildProviderTablePriceSummaryForColumn(flex, input).primary).toMatchObject({
			formattedPrice: "$1", label: "Text, Video",
		});
		expect(buildProviderTablePriceSummaryForColumn(batch, input).primary).toMatchObject({
			formattedPrice: "$1", label: "Text, Image",
		});
	});

	test("groups identical prices selected from different duplicate endpoint sources", () => {
		const sections = buildProviderSections(matchingInputProvider(), "standard");
		sections.textTokens!.in[0]!.endpoint = "image.generate";
		sections.imageTokens!.in[0]!.endpoint = "text.generate";
		sections.videoTokens!.in[0]!.endpoint = "image.generate";
		expect(buildProviderTablePriceColumns([sections])[0]!.label).toBe("Input");
	});

	test.each([Infinity, -Infinity, NaN])("does not group invalid input prices: %s", (price) => {
		const sections = buildProviderSections(matchingInputProvider(), "standard");
		sections.imageTokens!.in[0]!.per1M = price;
		expect(buildProviderTablePriceColumns([sections]).some((column) => column.groupedModalities)).toBe(false);
	});

	test.each(["identical", "different windows", "different base rates"])("compares complete recurring schedules: %s", (schedule) => {
		const provider = matchingInputProvider();
		for (const rule of provider.pricing_rules.filter((rule) => rule.meter.startsWith("input_"))) {
			rule.time_windows = [{ label: "Peak", timezone: "UTC", start_time: "01:00", end_time: schedule === "different windows" && rule.meter === "input_image_tokens" ? "04:00" : "03:00", price_per_unit: 2 }];
			if (schedule === "different base rates" && rule.meter === "input_image_tokens") rule.price_per_unit = 1;
		}
		const sections = buildProviderSections(provider, "standard", new Date("2026-10-06T02:00:00Z"));
		expect(sections.textTokens!.in[0]!.per1M).toBe(2);
		expect(sections.imageTokens!.in[0]!.per1M).toBe(2);
		expect(buildProviderTablePriceColumns([sections]).some((column) => column.groupedModalities)).toBe(schedule === "identical");
	});

	test.each([true, false])("compares every context band, not only the cheapest rate (matching: %s)", (matching) => {
		const provider = matchingInputProvider();
		for (const modality of ["text", "image", "video"]) {
			const base = provider.pricing_rules.find((rule) => rule.meter === `input_${modality}_tokens`)!;
			base.match = [{ path: "request.input_tokens", op: "lte", value: 200000 }];
			provider.pricing_rules.push({ ...base, id: `large-${modality}`, price_per_unit: !matching && modality === "image" ? 4 : 3, match: [{ path: "request.input_tokens", op: "gt", value: 200000 }] });
		}
		const columns = buildProviderTablePriceColumns([buildProviderSections(provider, "standard")]);
		expect(columns.some((column) => column.groupedModalities)).toBe(matching);
	});

	test.each(["different rate", "missing modality", "different condition", "different discount", "mixed unit"])(
		"retains separate inputs when a provider has %s", (difference) => {
			const provider = matchingInputProvider();
			const image = provider.pricing_rules[1]!;
			if (difference === "different rate") image.price_per_unit = 1.50001;
			if (difference === "missing modality") provider.pricing_rules.splice(1, 1);
			if (difference === "different condition") image.match = [{ path: "request.input_tokens", op: "lte", value: 200000 }];
			if (difference === "different discount") image.effective_to = "2099-01-01T00:00:00Z";
			if (difference === "mixed unit") { image.unit = "image"; image.unit_size = 1; }
			const columns = buildProviderTablePriceColumns([
				buildProviderSections(matchingInputProvider(), "standard"),
				buildProviderSections(provider, "standard"),
			]);
			expect(columns.some((column) => column.groupedModalities)).toBe(difference === "missing modality");
		},
	);

	test("separates text and audio token pricing into modality columns", () => {
		const provider = makeProviderPricing();
		const baseRule = provider.pricing_rules[0]!;
		provider.pricing_rules = [
			{ ...baseRule, id: "input-text", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 3, match: [] },
			{ ...baseRule, id: "input-audio", meter: "input_audio_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 20, match: [] },
			{ ...baseRule, id: "output-text", meter: "output_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 12, match: [] },
			{ ...baseRule, id: "output-audio", meter: "output_audio_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 40, match: [] },
		];

		const columns = buildProviderTablePriceColumns([
			buildProviderSections(provider, "standard"),
		]);

		expect(columns.map(({ label, headerUnitLabel }) => `${label} ${headerUnitLabel}`)).toEqual([
			"Text Input $/1M",
			"Text Output $/1M",
			"Audio Input $/1M",
			"Audio Output $/1M",
		]);
	});

	test("keeps media cache meters out of the primary provider table", () => {
		const provider = makeProviderPricing();
		const baseRule = provider.pricing_rules[0]!;
		provider.pricing_rules = [
			{ ...baseRule, id: "input-text", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 5, match: [] },
			{ ...baseRule, id: "output-image", meter: "output_image_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 30, match: [] },
			{ ...baseRule, id: "cached-text", meter: "cached_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 1.25, match: [] },
			{ ...baseRule, id: "cached-image", meter: "cached_image_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: 2, match: [] },
		];

		const columns = buildProviderTablePriceColumns([
			buildProviderSections(provider, "standard"),
		]);

		expect(columns.map(({ label }) => label)).toEqual([
			"Text Input",
			"Text Cache Read",
			"Image Output",
		]);
	});

	test("collapses resolution-dependent video prices into a column range", () => {
		const provider = makeProviderPricing();
		const baseRule = provider.pricing_rules[0]!;
		provider.pricing_rules = [
			{ ...baseRule, id: "video-720", meter: "output_video_seconds", unit: "second", unit_size: 10, price_per_unit: 0.6, match: [{ path: "request.resolution", op: "eq", value: "720p" }] },
			{ ...baseRule, id: "video-1080", meter: "output_video_seconds", unit: "second", unit_size: 10, price_per_unit: 1.2, match: [{ path: "request.resolution", op: "eq", value: "1080p" }] },
		];
		const sections = buildProviderSections(provider, "standard");
		const [column] = buildProviderTablePriceColumns([sections]);

		expect(column).toMatchObject({ label: "Output", headerUnitLabel: "$/min" });
		const summary = buildProviderTablePriceSummaryForColumn(sections, column!);
		expect(summary).toMatchObject({
			primary: { formattedPrice: "$3.60" },
			secondary: { formattedPrice: "$7.20" },
		});
		expect(summary.sortValue).toBeCloseTo(3.6);
	});

	test.each([
		["token", 5, 5, "USD per 1M tokens"],
		["character", 12, 12, "USD per 1M characters"],
		["pixel", 0.053, 0.053, "USD per 1M pixels"],
		["second", 1_000, 0.06, "USD per minute"],
		["minute", 60_000, 0.06, "USD per minute"],
		["request", 2_000, 0.002, "USD per request"],
		["page", 2_000, 0.002, "USD per page"],
		["image", 40_000, 0.04, "USD per image"],
		["frame", 7_000, 0.007, "USD per frame"],
		["credit", 10_000, 0.01, "USD per credit"],
	])(
		"normalizes %s pricing history to its canonical display unit",
		(unit, pricePer1MUnits, expectedPrice, expectedLabel) => {
			expect(normalizePricingHistoryPrice(pricePer1MUnits as number, unit as string))
				.toBeCloseTo(expectedPrice as number);
			expect(formatPricingHistoryUnitLabel(unit as string, 1))
				.toBe(expectedLabel);
		},
	);

	test("surfaces per-request web search pricing in provider sheet sections", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules.push({
			id: "std-web-search",
			model_key: "openai:openai/gpt-5.5:responses",
			pricing_plan: "standard",
			meter: "native_web_search_requests",
			unit: "request",
			unit_size: 1,
			price_per_unit: 0.01,
			currency: "USD",
			note: "Web search content tokens are billed at the model's input-token rate.",
			priority: 100,
			effective_from: "2026-08-20T00:00:00.000Z",
			effective_to: null,
			match: [],
		});

		const sections = buildProviderSections(
			provider,
			"standard",
			new Date("2026-08-20T12:00:00.000Z"),
		);

		expect(sections.requests).toEqual([
			expect.objectContaining({
				meter: "native_web_search_requests",
				price: 0.01,
				unitLabel: "Per request",
			}),
		]);
		expect(
			buildProviderTablePriceColumns([sections])
				.map(({ headerUnitLabel }) => headerUnitLabel),
		).not.toContain("$/request");
	});

	test("shows only the base conditional context price in the provider table summary", () => {
		const sections = buildProviderSections(makeProviderPricing(), "standard", new Date("2026-02-01T00:00:00.000Z"));
		const summary = buildProviderTablePriceSummary(sections, "input");

		expect(summary.primary).toMatchObject({
			label: "text",
			price: 5,
		});
		expect(summary.secondary).toBeNull();
		expect(summary.extraCount).toBe(0);
	});

	test("does not compare marked-up priority pricing with standard", () => {
		const sections = buildProviderSections(makeProviderPricing(), "priority");
		const inputTiers = sections.textTokens?.in ?? [];

		expect(inputTiers).toHaveLength(2);
		expect(inputTiers[0]).toMatchObject({
			per1M: 12.5,
			basePer1M: null,
			comparisonKind: null,
			comparisonDirection: null,
			label: "< 272k",
		});
		expect(inputTiers[1]).toMatchObject({
			per1M: 25,
			basePer1M: null,
			comparisonKind: null,
			comparisonDirection: null,
			label: "≥ 272k",
		});
	});

	test("does not compare Batch pricing with Standard", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [
			{
				id: "std-input-default",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1_000_000,
				price_per_unit: 5,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
			{
				id: "std-input-long",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1_000_000,
				price_per_unit: 10,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [{ path: "input_tokens", op: "gt", value: 272000 }],
			},
			{
				id: "batch-input-short",
				model_key: "openai:openai/gpt-5.5:batch",
				pricing_plan: "batch",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1_000_000,
				price_per_unit: 2.5,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [
					{
						path: "input_tokens",
						op: "lt",
						value: 272000,
						or_group: 1,
						and_index: 1,
					},
				],
			},
			{
				id: "batch-input-long",
				model_key: "openai:openai/gpt-5.5:batch",
				pricing_plan: "batch",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1_000_000,
				price_per_unit: 5,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [
					{
						path: "input_tokens",
						op: "gte",
						value: 272000,
						or_group: 1,
						and_index: 1,
					},
				],
			},
		];

		const inputTiers = buildProviderSections(provider, "batch").textTokens?.in ?? [];

		expect(inputTiers).toHaveLength(2);
		expect(inputTiers[0]).toMatchObject({
			per1M: 2.5,
			basePer1M: null,
			comparisonKind: null,
		});
		expect(inputTiers[1]).toMatchObject({
			per1M: 5,
			basePer1M: null,
			comparisonKind: null,
		});
	});

	test("keeps hidden fast sibling standard pricing out of the standard view", () => {
		const provider = makeProviderPricing();
		provider.provider.api_provider_id = "venice";
		provider.provider.api_provider_name = "Venice";
		provider.provider.provider_family_id = "venice";
		provider.provider_models = [
			{
				id: "venice:anthropic/claude-opus-5:text.generate",
				api_provider_id: "venice",
				model_id: "anthropic/claude-opus-5",
				provider_model_slug: "claude-opus-5",
				endpoint: "text.generate",
				capability_status: "active",
				is_active_gateway: true,
				input_modalities: "text,image",
				output_modalities: "text",
				context_length: 1_000_000,
				max_input_tokens: 1_000_000,
				max_output_tokens: 128_000,
			},
			{
				id: "venice:anthropic/claude-opus-5-fast:text.generate",
				api_provider_id: "venice",
				model_id: "anthropic/claude-opus-5-fast",
				provider_model_slug: "claude-opus-5-fast",
				endpoint: "text.generate",
				capability_status: "degraded",
				is_active_gateway: false,
				input_modalities: "text,image",
				output_modalities: "text",
				context_length: 1_000_000,
				max_input_tokens: 1_000_000,
				max_output_tokens: 128_000,
			},
		];
		provider.pricing_rules = [
			{
				id: "venice-std-input",
				model_key: "venice:anthropic/claude-opus-5:text.generate",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 6,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-05-29T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
			{
				id: "venice-priority-input",
				model_key: "venice:anthropic/claude-opus-5:text.generate",
				pricing_plan: "priority",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 12,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-05-29T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
			{
				id: "venice-hidden-fast-std-input",
				model_key: "venice:anthropic/claude-opus-5-fast:text.generate",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 12,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-05-29T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
		];

		const standardSections = buildProviderSections(provider, "standard");
		const prioritySections = buildProviderSections(provider, "priority");

		expect(standardSections.textTokens?.in?.[0]).toMatchObject({
			per1M: 6,
		});
		expect(prioritySections.textTokens?.in?.[0]).toMatchObject({
			per1M: 12,
			basePer1M: null,
			comparisonKind: null,
		});
	});

	test("presents a higher-priority promotional rate as a discount without an end date", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [
			{
				id: "inkling-input-list",
				model_key: "thinking-machines:thinking-machines/inkling-64k:text.generate",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1_000_000,
				price_per_unit: 3.74,
				currency: "USD",
				note: "Undiscounted list price",
				priority: 100,
				effective_from: "2026-07-15T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
			{
				id: "inkling-input-promotion",
				model_key: "thinking-machines:thinking-machines/inkling-64k:text.generate",
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1_000_000,
				price_per_unit: 1.87,
				currency: "USD",
				note: "Limited-time 50% promotion",
				priority: 200,
				effective_from: "2026-07-15T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
		];

		const sections = buildProviderSections(provider, "standard");

		expect(sections.textTokens?.in).toEqual([
			expect.objectContaining({
				per1M: 1.87,
				basePer1M: 3.74,
				comparisonKind: "discount",
				comparisonDirection: "cheaper",
				discountEndsAt: null,
			}),
		]);
	});

	test("labels split Anthropic cache write TTL pricing clearly", () => {
		const provider = makeProviderPricing();
		provider.provider.api_provider_id = "anthropic";
		provider.provider.api_provider_name = "Anthropic";
		provider.pricing_rules = [
			{
				id: "anthropic-cache-write-5m",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "standard",
				meter: "cached_write_text_tokens_5m",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 3.75,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
			{
				id: "anthropic-cache-write-1h",
				model_key: "openai:openai/gpt-5.5:responses",
				pricing_plan: "standard",
				meter: "cached_write_text_tokens_1h",
				unit: "token",
				unit_size: 1000000,
				price_per_unit: 6,
				currency: "USD",
				note: null,
				priority: 100,
				effective_from: "2026-01-01T00:00:00.000Z",
				effective_to: null,
				match: [],
			},
		];

		const sections = buildProviderSections(provider, "standard");

		expect(sections.textTokens?.write).toEqual([
			expect.objectContaining({ per1M: 3.75, label: "5 min TTL" }),
			expect.objectContaining({ per1M: 6, label: "1 hour TTL" }),
		]);
		expect(buildProviderTablePriceSummary(sections, "cachewrite")).toMatchObject({
			primary: expect.objectContaining({
				price: 3.75,
				unitLabel: "Per 1M tokens",
				unitShortLabel: "/M",
			}),
		});
		expect(getAvailableProviderTablePriceDirections([sections])).toEqual([
			"cachewrite",
		]);
	});

	test("retains prompt-length tiers alongside cache write TTLs", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [
			["lte", "5m", 0.125], ["lte", "1h", 0.2],
			["gt", "5m", 0.625], ["gt", "1h", 1],
		].map(([op, ttl, price], index) => ({
			...provider.pricing_rules[0]!,
			id: `haiku-cache-${index}`,
			meter: `cached_write_text_tokens_${ttl}`,
			price_per_unit: Number(price),
			unit: "token",
			unit_size: 1_000_000,
			match: [{ path: "long_context_input_tokens", op: String(op), value: 100_000 }],
		}));

		const sections = buildProviderSections(provider, "standard");
		expect(sections.textTokens?.write).toHaveLength(4);
		expect(sections.textTokens?.write).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ per1M: 0.125, label: "5 min TTL · ≤ 100k input tokens" }),
				expect.objectContaining({ per1M: 0.2, label: "1 hour TTL · ≤ 100k input tokens" }),
				expect.objectContaining({ per1M: 0.625, label: "5 min TTL · > 100k input tokens" }),
				expect.objectContaining({ per1M: 1, label: "1 hour TTL · > 100k input tokens" }),
			]),
		);
		provider.pricing_rules = provider.pricing_rules.map((rule) => ({
			...rule, effective_from: "2030-01-01T00:00:00.000Z",
		}));
		expect(buildProviderSections(provider, "standard").upcomingChanges).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ subtitle: "5 min TTL · ≤ 100k input tokens" }),
				expect.objectContaining({ subtitle: "1 hour TTL · > 100k input tokens" }),
			]),
		);
	});

	test.each([
		["standard", 1],
		["batch", 0.5],
		["flex", 0.5],
		["priority", 2],
		["ultrafast", 6],
	] as const)("keeps OpenAI cache lifetimes and context ranges distinct for %s", (plan, multiplier) => {
		const provider = makeProviderPricing();
		provider.pricing_rules = ["30m", "12h"].flatMap((ttl) =>
			[false, true].map((long) => ({
				...provider.pricing_rules[0]!,
				id: `${plan}-${ttl}-${long ? "long" : "short"}`,
				pricing_plan: plan,
				meter: `cached_write_text_tokens_${ttl}`,
				price_per_unit: 2 * (long ? 2 : 1) * (ttl === "12h" ? 2.5 : 1.25) * multiplier,
				match: [{ path: "input_tokens", op: long ? "gt" : "lte", value: 272000 }],
			})),
		);

		const sections = buildProviderSections(provider, plan);

		expect(sections.textTokens?.write).toHaveLength(4);
		expect(sections.textTokens?.write).toEqual(expect.arrayContaining([
			expect.objectContaining({ label: "30 min TTL · ≤ 272k input tokens", per1M: 2.5 * multiplier }),
			expect.objectContaining({ label: "30 min TTL · > 272k input tokens", per1M: 5 * multiplier }),
			expect.objectContaining({ label: "12 hour TTL · ≤ 272k input tokens", per1M: 5 * multiplier }),
			expect.objectContaining({ label: "12 hour TTL · > 272k input tokens", per1M: 10 * multiplier }),
		]));
		expect(sections.otherRules).toEqual([]);
	});

	test("compares OpenAI cache promotions within the same lifetime and context range", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = ["30m", "12h"].flatMap((ttl) =>
			[100, 200].map((priority) => ({
				...provider.pricing_rules[0]!,
				id: `${ttl}-${priority}`,
				meter: `cached_write_text_tokens_${ttl}`,
				price_per_unit: (ttl === "12h" ? 12.5 : 6.25) * (priority === 200 ? 0.8 : 1),
				priority,
				match: [{ path: "input_tokens", op: "lte", value: 272000 }],
			})),
		);

		const sections = buildProviderSections(provider, "standard");

		expect(sections.textTokens?.write).toEqual([
			expect.objectContaining({ label: "30 min TTL · ≤ 272k input tokens", per1M: 5, basePer1M: 6.25, comparisonKind: "discount" }),
			expect.objectContaining({ label: "12 hour TTL · ≤ 272k input tokens", per1M: 10, basePer1M: 12.5, comparisonKind: "discount" }),
		]);
	});

	test("orders cache writes by context then lifetime even when prices disagree", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [
			["gt", "12h", 1], ["lte", "12h", 20],
			["gt", "30m", 0.5], ["lte", "30m", 10],
		].map(([op, ttl, price], index) => ({
			...provider.pricing_rules[0]!,
			id: `cache-order-${index}`,
			meter: `cached_write_text_tokens_${ttl}`,
			price_per_unit: Number(price),
			match: [{ path: "input_tokens", op: String(op), value: 272000 }],
		}));

		expect(buildProviderSections(provider, "standard").textTokens?.write.map((tier) => tier.ruleId)).toEqual([
			"cache-order-3", "cache-order-1", "cache-order-2", "cache-order-0",
		]);
	});

	test("labels upcoming OpenAI cache prices with both lifetime and context", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0]!,
			meter: "cached_write_text_tokens_12h",
			price_per_unit: 10,
			effective_from: "2026-11-01T00:00:00.000Z",
			match: [{ path: "input_tokens", op: "gt", value: 272000 }],
		}];

		const sections = buildProviderSections(provider, "standard", new Date("2026-10-21T00:00:00.000Z"));

		expect(sections.upcomingChanges).toEqual([
			expect.objectContaining({ title: "Text Tokens · Cache Writes", subtitle: "12 hour TTL · > 272k input tokens", price: 10 }),
		]);
	});

	test("shows off-peak pricing first outside configured UTC windows", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0]!,
			id: "deepseek-input",
			price_per_unit: 0.28,
			billing_timestamp_basis: "provider_accept",
			match: [],
			time_windows: [
				{
					label: "Peak",
					timezone: "UTC",
					start_time: "01:00",
					end_time: "04:00",
					price_per_unit: 0.87,
				},
				{
					label: "Peak",
					timezone: "UTC",
					start_time: "06:00",
					end_time: "10:00",
					price_per_unit: 0.87,
				},
			],
		}];

		const sections = buildProviderSections(
			provider,
			"standard",
			new Date("2026-07-17T05:30:00.000Z"),
		);
		const tier = sections.textTokens?.in[0];

		expect(tier).toMatchObject({
			per1M: 0.28,
		});
		expect(buildProviderTablePriceSummary(sections, "input").primary).toMatchObject({
			price: 0.28,
		});
	});

	test("shows peak pricing first from the inclusive start to exclusive end", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0]!,
			id: "deepseek-input",
			price_per_unit: 0.28,
			billing_timestamp_basis: "provider_accept",
			match: [],
			time_windows: [{
				label: "Peak",
				timezone: "UTC",
				start_time: "01:00",
				end_time: "04:00",
				price_per_unit: 0.87,
			}],
		}];

		const atStart = buildProviderSections(
			provider,
			"standard",
			new Date("2026-07-17T01:00:00.000Z"),
		);
		const atEnd = buildProviderSections(
			provider,
			"standard",
			new Date("2026-07-17T04:00:00.000Z"),
		);

		expect(atStart.textTokens?.in[0]).toMatchObject({
			per1M: 0.87,
		});
		expect(buildProviderTablePriceSummary(atStart, "input")).toMatchObject({
			sortValue: 0.87,
		});
		expect(buildProviderTablePriceSummary(atEnd, "input").sortValue).toBe(0.28);
	});

	test("keeps weekday-constrained peak windows off-peak on weekends", () => {
		const provider = makeProviderPricing();
		provider.pricing_rules = [{
			...provider.pricing_rules[0]!,
			id: "deepseek-weekday-input",
			price_per_unit: 0.22,
			match: [],
			time_windows: [{
				label: "Peak",
				timezone: "UTC",
				days_of_week: ["mon", "tue", "wed", "thu", "fri"],
				start_time: "06:00",
				end_time: "10:00",
				price_per_unit: 0.44,
			}],
		}];

		const sunday = buildProviderSections(provider, "standard", new Date("2026-08-23T06:30:00Z"));
		const monday = buildProviderSections(provider, "standard", new Date("2026-08-24T06:30:00Z"));

		expect(buildProviderTablePriceSummary(sunday, "input").sortValue).toBe(0.22);
		expect(buildProviderTablePriceSummary(monday, "input").sortValue).toBe(0.44);
	});

	test("averages recurring UTC pricing windows into one daily chart rate", () => {
		expect(calculateDailyAveragePricingMeterPrice({
			price_per_unit: "0.22",
			time_windows: [
				{ label: "Peak", timezone: "UTC", start_time: "01:00", end_time: "04:00", price_per_unit: 0.44 },
				{ label: "Peak", timezone: "UTC", start_time: "06:00", end_time: "10:00", price_per_unit: 0.44 },
			],
		})).toBeCloseTo((0.22 * 17 + 0.44 * 7) / 24, 12);
	});

	test("includes all-day weekend off-peak rates in the recurring average", () => {
		expect(calculateDailyAveragePricingMeterPrice({
			price_per_unit: "0.22",
			time_windows: [
				{ label: "Peak", timezone: "UTC", days_of_week: ["mon", "tue", "wed", "thu", "fri"], start_time: "01:00", end_time: "04:00", price_per_unit: 0.44 },
				{ label: "Peak", timezone: "UTC", days_of_week: ["mon", "tue", "wed", "thu", "fri"], start_time: "06:00", end_time: "10:00", price_per_unit: 0.44 },
			],
		})).toBeCloseTo((0.22 * (7 * 24 - 5 * 7) + 0.44 * 5 * 7) / (7 * 24), 12);
	});

	test("returns distinct UTC boundaries for a recurring pricing chart", () => {
		expect(getUtcPricingScheduleTimes([
			{ label: "Peak", timezone: "UTC", start_time: "01:00", end_time: "04:00", price_per_unit: 0.44 },
			{ label: "Peak", timezone: "UTC", start_time: "06:00", end_time: "10:00", price_per_unit: 0.44 },
		])).toEqual(["00:00", "01:00", "04:00", "06:00", "10:00"]);
	});
});

describe("app-limited promotional prices", () => {
	test("shows the promotion as a discount on the list price and keeps the app in a ranged label", () => {
		const provider = makeProviderPricing();
		provider.provider_models = [{
			...provider.provider_models[0],
			id: "anthropic:anthropic/example:text.generate",
			model_id: "anthropic/example",
			endpoint: "text.generate",
		}];
		const longContext = { op: "gt", path: "input_tokens", value: 200000 };
		const claudeCode = { op: "eq", path: "client_id", value: "claude-code" };
		const rule = (id: string, price: number, priority: number, match: unknown[], effectiveTo: string | null = null) => ({
			...provider.pricing_rules[0],
			id,
			model_key: "anthropic:anthropic/example:text.generate",
			capability_id: "text.generate",
			modality: "text",
			meter: "input_text_tokens",
			price_per_unit: price,
			priority,
			match,
			effective_from: "2026-01-01T00:00:00.000Z",
			effective_to: effectiveTo,
		});
		provider.pricing_rules = [
			rule("list-long", 0.000008, 100, [longContext]),
			rule("promo-long", 0.000006, 200, [longContext, claudeCode], "2026-11-12T00:00:00.000Z"),
		] as any;

		const sections = buildProviderSections(provider, "standard", new Date("2026-11-10T12:00:00.000Z"));

		expect(sections.textTokens?.in).toEqual([
			expect.objectContaining({
				ruleId: "promo-long",
				price: 0.000006,
				basePrice: 0.000008,
				comparisonKind: "discount",
				discountEndsAt: "2026-11-12T00:00:00.000Z",
				label: expect.stringContaining("In Claude Code"),
			}),
		]);
	});
});

describe("withoutRegionSurchargeRules", () => {
	const us = [{ path: "inference_geo", op: "eq", value: "us" }];
	test("hides region-only prices when the meter has a global price", () => {
		const rules = [
			{ id: "input", meter: "input_text_tokens", match: [] },
			{ id: "input-us", meter: "input_text_tokens", match: us },
			{ id: "output", meter: "output_text_tokens", match: [] },
			{ id: "output-us", meter: "output_text_tokens", match: us },
		];
		expect(withoutRegionSurchargeRules(rules).map((rule) => rule.id)).toEqual(["input", "output"]);
	});

	test("keeps region-only prices when they are the only price for the meter", () => {
		const rules = [
			{ id: "input-us", meter: "input_text_tokens", match: us },
			{ id: "output", meter: "output_text_tokens", match: [] },
		];
		expect(withoutRegionSurchargeRules(rules).map((rule) => rule.id)).toEqual(["input-us", "output"]);
	});

	test("keeps region-only prices when the global price is not in effect", () => {
		const now = Date.parse("2026-11-10T12:00:00Z");
		const rules = [
			{ id: "input-old", meter: "input_text_tokens", match: [], effective_to: "2026-11-01T00:00:00Z" },
			{ id: "input-next", meter: "input_text_tokens", match: [], effective_from: "2026-12-01T00:00:00Z" },
			{ id: "input-us", meter: "input_text_tokens", match: us },
		];
		expect(withoutRegionSurchargeRules(rules, now).map((rule) => rule.id)).toEqual(["input-old", "input-next", "input-us"]);
	});
});

test("3D columns show generation prices and exclude optional fees from the headline", () => {
	const provider = makeProviderPricing();
	provider.pricing_rules = [
		["text_to_3d", 1.4], ["image_to_3d", 1.3], ["additional_views", 0.4],
		["custom_face_count", 0.7], ["pbr_materials", 0.7],
	].map(([meter, price]) => ({
		...provider.pricing_rules[0], id: String(meter), model_key: "fal:tencent/hy-3d-3.6:3d.generate",
		meter: String(meter), unit: "generation", display_unit: "1 generation", unit_size: 1,
		price_per_unit: Number(price), match: [], modality: "3d", direction: "output" as const,
	}));
	const sections = buildProviderSections(provider, "standard");
	expect(sections.requests?.map(tier => tier.price)).toEqual([1.3, 1.4, 0.4, 0.7, 0.7]);
	const columns = buildProviderTablePriceColumns([sections]);
	expect(columns).toEqual([expect.objectContaining({ usage: true, headerUnitLabel: "$/generation" })]);
	expect(buildProviderTablePriceSummaryForColumn(sections, columns[0]!).primary?.price).toBe(1.3);
});

test.each([
	["view", null, "Per view"],
	["generation", null, "Per generation"],
	["view", "1 camera angle", "Per camera angle"],
	["generation", "1 request", "Per request"],
] as const)("labels 3D %s rates with display unit %s", (unit, display_unit, unitLabel) => {
	const provider = makeProviderPricing();
	provider.pricing_rules = [{
		...provider.pricing_rules[0], model_key: "fal:tencent/hy-3d-3.6:3d.generate",
		meter: "additional_views", unit, display_unit, unit_size: 1,
		price_per_unit: 0.4, match: [], modality: "3d", direction: "output",
	}];
	expect(buildProviderSections(provider, "standard").requests?.[0]).toMatchObject({ price: 0.4, unitLabel });
});
