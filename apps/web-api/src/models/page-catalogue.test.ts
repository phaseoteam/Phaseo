import { afterEach, describe, expect, it, vi } from "vitest";
import {
	attachModelsPageVariants,
	fetchModelsPageCatalogue,
	fetchPublicModelWeeklyMetrics,
	buildModelsPageFacets,
	mergeModelWeeklyMetrics,
	normalizeModelsPagePricing,
} from "@/models/page-catalogue";

const env = {
	ENV: "development" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

afterEach(() => vi.unstubAllGlobals());

describe("fetchModelsPageCatalogue", () => {
	it("counts a text-and-Decisions model in both filters while preserving its output modalities", () => {
		const luna = { gateway_output_modalities: ["text"], gateway_endpoints: ["text.generate", "decisions.make"] };
		expect(buildModelsPageFacets([luna]).outputModalityOptions).toEqual([{ value: "text", count: 1 }, { value: "decisions", count: 1 }]);
		expect(luna.gateway_output_modalities).toEqual(["text"]);
		expect(buildModelsPageFacets([luna, { gateway_output_modalities: [" Decisions ", "decisions"], gateway_endpoints: ["decisions.make"] }]).outputModalityOptions)
			.toEqual([{ value: "text", count: 1 }, { value: "decisions", count: 2 }]);
	});
	it("rejects failed standalone metrics instead of caching an empty success", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
			code: "57014", message: "statement timeout",
		}), { status: 500, headers: { "Content-Type": "application/json" } })));
		await expect(fetchPublicModelWeeklyMetrics(env)).rejects.toMatchObject({ code: "57014" });
	});
	it("returns the catalogue without querying deferred weekly metrics", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("get_v2_public_model_weekly_metrics")) throw new Error("slow metrics must not be requested");
			if (!String(input).includes("get_public_models_page_payload")) return Response.json([]);
			return new Response(JSON.stringify([{ model_id: "test/model", name: "Model" }]));
		});
		vi.stubGlobal("fetch", fetchMock);
		const result = await fetchModelsPageCatalogue(env, { includeMetrics: false });
		expect(result.models.map((row) => row.model_id)).toEqual(["test/model"]);
		expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("get_public_models_page_payload"))).toHaveLength(1);
	});

	it("flags models whose every live route needs the customer's own key", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/get_public_models_page_payload")) return Response.json([
				{ model_id: "anthropic/claude-mythos-5.2", name: "Claude Mythos 5.2" },
				{ model_id: "anthropic/claude-fable-5.2", name: "Claude Fable 5.2" },
			]);
			if (url.pathname.endsWith("/v2_model_provider_routes")) {
				return Response.json(url.searchParams.get("select") === "model_slug"
					? [{ model_slug: "anthropic/claude-mythos-5.2" }]
					: [{ model_slug: "anthropic/claude-mythos-5.2", provider_slug: "anthropic", credential_mode: "byok_only", status: "active", access_scope: "public" }]);
			}
			return Response.json([]);
		}));
		const result = await fetchModelsPageCatalogue(env, { includeMetrics: false });
		expect(result.models.find((row) => row.model_id === "anthropic/claude-mythos-5.2")?.gateway_byok_only).toBe(true);
		expect(result.models.find((row) => row.model_id === "anthropic/claude-fable-5.2")?.gateway_byok_only).toBeUndefined();
	});

	it("still returns the catalogue when the BYOK-only lookup fails", async () => {
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/get_public_models_page_payload")) return Response.json([{ model_id: "test/model", name: "Model" }]);
			if (url.pathname.endsWith("/v2_providers")) return Response.json({ message: "boom" }, { status: 500 });
			return Response.json([]);
		}));
		try {
			const result = await fetchModelsPageCatalogue(env, { includeMetrics: false });
			expect(result.models.map((row) => row.model_id)).toEqual(["test/model"]);
			expect(result.models[0].gateway_byok_only).toBeUndefined();
		} finally { errorLog.mockRestore(); }
	});

	it("excludes hidden model identities from the standalone metrics response", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("get_v2_public_model_weekly_metrics")) return new Response(JSON.stringify([
				{ model_slug: "public/model", weekly_usage_quantity: 10 },
				{ model_slug: "hidden/model", weekly_usage_quantity: 99 },
			]));
			const url = new URL(String(input));
			expect(url.searchParams.get("hidden")).toBe("eq.false");
			expect(url.searchParams.get("status")).toBe("neq.disabled");
			return new Response(JSON.stringify([{ model_slug: "public/model" }]));
		}));
		expect(await fetchPublicModelWeeklyMetrics(env)).toEqual([{ model_slug: "public/model", weekly_usage_quantity: 10 }]);
	});
	it("keeps dual-capability models visible with unknown prices if pricing enrichment fails", async () => {
		const row = { model_id: "openai/gpt-6-luna", name: "GPT-6 Luna",
			gateway_endpoints: ["text.generate", "decisions.make"], lowest_input_price: 0.1, lowest_output_price: 0 };
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) return Response.json([row]);
			if (url.includes("get_v2_public_model_weekly_metrics")) return Response.json([]);
			return Response.json({ message: "Pricing unavailable" }, { status: 400 });
		}));
		try {
			const result = await fetchModelsPageCatalogue(env);
			expect(result.models).toHaveLength(1);
			expect(result.models[0].gateway_endpoints).toEqual(row.gateway_endpoints);
			expect(result.models[0].lowest_input_price).toBeNull();
			expect(result.models[0].operation_pricing).toEqual([]);
		} finally { errorLog.mockRestore(); }
	});
	it("loads more than 1,000 models with one catalogue RPC", async () => {
		const rows = Array.from({ length: 2001 }, (_, index) => ({
			model_id: `test/model-${index}`, name: `Model ${index}`,
		}));
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(
			JSON.stringify(String(input).includes("get_public_models_page_payload") ? rows : []),
		));
		vi.stubGlobal("fetch", fetchMock);
		const result = await fetchModelsPageCatalogue(env);
		expect(result.models).toHaveLength(2001);
		const calls = fetchMock.mock.calls.filter(([input]) => String(input).includes("get_public_models_page_payload"));
		expect(calls).toHaveLength(1);
		expect(String(calls[0][0])).not.toContain("offset=");
	});

	it("rejects malformed catalogue payloads rather than caching an empty success", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(
			String(input).includes("get_public_models_page_payload") ? "null" : "[]",
		)));
		await expect(fetchModelsPageCatalogue(env)).rejects.toThrow("Invalid models catalogue payload");
	});

	it("starts weekly metrics before the unfiltered catalogue finishes", async () => {
		let releaseRows!: () => void;
		const rowsReady = new Promise<void>((resolve) => { releaseRows = resolve; });
		let metricsStarted!: () => void;
		const metricsReady = new Promise<void>((resolve) => { metricsStarted = resolve; });
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("get_public_models_page_payload")) await rowsReady;
			if (String(input).includes("get_v2_public_model_weekly_metrics")) metricsStarted();
			return new Response("[]", { status: 200 });
		}));
		const catalogue = fetchModelsPageCatalogue(env);
		try {
			await metricsReady;
		} finally {
			releaseRows();
		}
		await expect(catalogue).resolves.toMatchObject({ models: [], pricingComplete: true });
	});

	it("filters organisation rows after the JSON catalogue RPC returns", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) {
				return new Response(JSON.stringify([
					{ model_id: "adept/fuyu-8b", organisation_id: "adept", name: "Fuyu 8b" },
					{ model_id: "openai/gpt-test", organisation_id: "openai", name: "GPT Test" },
				]), { status: 200 });
			}
			if (url.includes("get_v2_public_model_weekly_metrics")) {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
	});
		vi.stubGlobal("fetch", fetchMock);

		const result = await fetchModelsPageCatalogue(env, { organisationId: "adept" }, "v2");

		expect(result.models.map((model) => model.model_id)).toEqual(["adept/fuyu-8b"]);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("organisation_id=eq"))).toBe(false);
	});

	it("keeps a standalone free model as its own family", () => {
		const rows = attachModelsPageVariants([{
			model_id: "mistral/leanstral-1.5:free",
			name: "Leanstral 1.5 (Free)",
			variant_kind: "free",
			base_model_id: null,
			gateway_provider_details: [],
		}]);

		expect(rows).toEqual([
			expect.objectContaining({
				model_id: "mistral/leanstral-1.5:free",
				base_model_id: "mistral/leanstral-1.5:free",
				variant_kind: "free",
				variants: {
					free: {
						model_id: "mistral/leanstral-1.5:free",
						name: "Leanstral 1.5 (Free)",
					},
				},
			}),
		]);
	});
});

describe("shared models page rows", () => {
	function stubCatalogue(revision: () => Response) {
		const store = new Map<string, string>();
		vi.stubGlobal("caches", { default: {
			match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
			put: async (key: string, response: Response) => { store.set(key, await response.text()); },
		} });
		const payloadCalls: URL[] = [];
		const payloadBodies: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/gateway_catalogue_revision")) return revision();
			if (!url.pathname.endsWith("/get_public_models_page_payload")) return Response.json([]);
			payloadCalls.push(url);
			payloadBodies.push(String(init?.body ?? ""));
			return new Response(JSON.stringify([
				{ model_id: "lab-a/model", name: "A", organisation_id: "lab-a", pricing_detail_rows: [
					{ meter_key: "input_text_tokens", price: 2, unit: "token", unit_quantity: 1000000 },
					{ meter_key: "output_text_tokens", price: 5, unit: "token", unit_quantity: 1000000 },
				] },
				{ model_id: "lab-b/model", name: "B", organisation_id: "lab-b" },
			]));
		}));
		return { store, payloadCalls, payloadBodies };
	}

	it("builds the payload once per catalogue revision for every page and organisation", async () => {
		const { store, payloadCalls } = stubCatalogue(() => new Response("42"));
		const all = await fetchModelsPageCatalogue(env, { includeMetrics: false });
		const lab = await fetchModelsPageCatalogue(env, { organisationId: "lab-b", includeMetrics: false });
		expect(all.models.map((row) => row.model_id)).toEqual(["lab-a/model", "lab-b/model"]);
		expect(lab.models.map((row) => row.model_id)).toEqual(["lab-b/model"]);
		expect(payloadCalls).toHaveLength(1);
		const [card] = JSON.parse([...store.values()][0]);
		expect(card.pricing_summary).toMatchObject({ kind: "tokens", input: 2, output: 5 });
		expect(JSON.stringify(card.pricing_detail_rows)).not.toContain("meter_key");
		const warm = await fetchModelsPageCatalogue(env, { organisationId: "lab-a", includeMetrics: false });
		expect(warm.models[0]).toEqual(all.models[0]);
		expect([...store.keys()]).toEqual(["https://web-api.internal/models-page-rows/v5/42/"]);
	});

	it("coalesces cold organisation reads without populating the full catalogue", async () => {
		const { payloadBodies } = stubCatalogue(() => Response.json("42"));
		const lab = () => fetchModelsPageCatalogue(env, { organisationId: "lab-a", includeMetrics: false });
		await Promise.all([lab(), lab()]);
		await lab();
		await fetchModelsPageCatalogue(env, { organisationId: "lab-b", includeMetrics: false });
		await fetchModelsPageCatalogue(env, { includeMetrics: false });
		expect(payloadBodies.map(body => JSON.parse(body).p_organisation_id)).toEqual(["lab-a", "lab-b", null]);
	});

	it("rebuilds when the catalogue revision changes", async () => {
		let revision = "42";
		const { payloadCalls } = stubCatalogue(() => new Response(revision));
		await fetchModelsPageCatalogue(env, { includeMetrics: false });
		revision = "43";
		await fetchModelsPageCatalogue(env, { includeMetrics: false });
		expect(payloadCalls).toHaveLength(2);
	});

	it("loads only the organisation without caching when the revision is unavailable", async () => {
		const { store, payloadCalls, payloadBodies } = stubCatalogue(() => Response.json({ message: "permission denied" }, { status: 403 }));
		await fetchModelsPageCatalogue(env, { organisationId: "lab-a", includeMetrics: false });
		expect(store.size).toBe(0);
		expect(payloadCalls[0].pathname).toMatch(/get_public_models_page_payload$/);
		expect(JSON.parse(payloadBodies[0])).toMatchObject({ p_organisation_id: "lab-a" });
	});
});

describe("buildModelsPageFacets", () => {
	it("keeps deprecated and retired models out of the not-active bucket", () => {
		const rows = attachModelsPageVariants([
			{
				model_id: "example/unsupported",
				status: "active",
				gateway_provider_details: [],
			},
			{
				model_id: "example/deprecated",
				status: "deprecated",
				deprecation_date: "2026-09-01T00:00:00Z",
				gateway_provider_details: [],
			},
			{
				model_id: "example/retired",
				status: "retired",
				retirement_date: "2026-09-01T00:00:00Z",
				gateway_provider_details: [],
			},
		]);

		expect(rows.map((row) => row.gateway_status)).toEqual([
			"not_active",
			"deprecated",
			"retired",
		]);
		expect(buildModelsPageFacets(rows).statusCounts).toEqual({
			active: 0,
			coming_soon: 0,
			not_active: 1,
			deprecated: 1,
			retired: 1,
		});
	});

	it("groups transcription aliases under the canonical audio_stt modality", () => {
		const facets = buildModelsPageFacets([
			{
				gateway_status: "active",
				gateway_input_modalities: ["audio"],
				gateway_output_modalities: ["transcription"],
			},
		]);

		expect(facets.outputModalityOptions).toEqual([
			{ value: "audio_stt", count: 1 },
		]);
	});

	it("counts licences under one label per licence and skips unknown ones", () => {
		const facets = buildModelsPageFacets([
			{ license: "Apache 2.0" },
			{ license: "Apache-2.0" },
			{ license: "Apache License 2.0" },
			{ license: "proprietary" },
			{ license: "MIT" },
			{ license: "Unknown" },
			{ license: null },
			{},
		]);

		expect(facets.licenseOptions).toEqual([
			{ value: "Apache 2.0", count: 3 },
			{ value: "MIT", count: 1 },
			{ value: "Proprietary", count: 1 },
		]);
	});
});

describe("attachModelsPageVariants", () => {
	it("uses a title-cased display label without changing the stealth provider ID", () => {
		const [model] = attachModelsPageVariants([{
			model_id: "stealth/test-model",
			name: "Test Model",
			gateway_provider_details: [{ id: "stealth", name: "stealth", is_active: true }],
		}]);

		expect(model).toMatchObject({
			gateway_provider_details: [{ id: "stealth", name: "Stealth", is_active: true }],
			gateway_provider_names: ["Stealth"],
			gateway_active_provider_names: ["Stealth"],
		});
	});

	it("keeps callable variants separate and links them to one model family", () => {
		const rows = attachModelsPageVariants([
			{
				model_id: "poolside/laguna-s-2.1",
				name: "Laguna S 2.1",
				gateway_provider_details: [],
			},
			{
				model_id: "poolside/laguna-s-2.1:free",
				name: "Laguna S 2.1 (Free)",
				variant_kind: "free",
				base_model_id: "poolside/laguna-s-2.1",
				gateway_provider_details: [],
			},
		]);

		expect(rows).toHaveLength(2);
		expect(rows).toEqual([
			expect.objectContaining({
				model_id: "poolside/laguna-s-2.1",
				base_model_id: "poolside/laguna-s-2.1",
				variant_kind: "standard",
				variants: {
					standard: { model_id: "poolside/laguna-s-2.1", name: "Laguna S 2.1" },
					free: { model_id: "poolside/laguna-s-2.1:free", name: "Laguna S 2.1 (Free)" },
				},
			}),
			expect.objectContaining({
				model_id: "poolside/laguna-s-2.1:free",
				base_model_id: "poolside/laguna-s-2.1",
				variant_kind: "free",
				variants: {
					standard: { model_id: "poolside/laguna-s-2.1", name: "Laguna S 2.1" },
					free: { model_id: "poolside/laguna-s-2.1:free", name: "Laguna S 2.1 (Free)" },
				},
			}),
		]);
	});

	it("normalises licences and gives variants without one the base model's licence", () => {
		const rows = attachModelsPageVariants([
			{ model_id: "poolside/laguna-s-2.1", name: "Laguna S 2.1", license: " Apache-2.0 " },
			{
				model_id: "poolside/laguna-s-2.1:free",
				name: "Laguna S 2.1 (Free)",
				variant_kind: "free",
				base_model_id: "poolside/laguna-s-2.1",
				license: null,
			},
			{ model_id: "catalogue/unlicensed", name: "Unlicensed", license: "" },
		]);

		expect(rows.map((row) => row.license)).toEqual(["Apache 2.0", "Apache 2.0", undefined]);
		expect(JSON.parse(JSON.stringify(rows[2]))).not.toHaveProperty("license");
	});
});

describe("mergeModelWeeklyMetrics", () => {
	it("replaces catalogue placeholders with v2 rollup metrics", () => {
		const rows = mergeModelWeeklyMetrics([
			{
				model_id: "poolside/laguna-s-2.1",
				popularity_tokens_week: null,
				throughput_week: null,
				latency_week: null,
			},
			{ model_id: "catalogue/only", popularity_tokens_week: null },
		], [
			{
				model_slug: "poolside/laguna-s-2.1",
				popularity_tokens_week: 12_345,
				weekly_usage_metric: "tokens",
				weekly_usage_quantity: 12_345,
				weekly_usage_unit: "tokens",
				throughput_week: 8.75,
				latency_week: 245.5,
			},
		]);

		expect(rows[0]).toMatchObject({
			model_id: "poolside/laguna-s-2.1",
			popularity_tokens_week: 12_345,
			weekly_usage_metric: "tokens",
			weekly_usage_quantity: 12_345,
			weekly_usage_unit: "tokens",
			throughput_week: 8.75,
			latency_week: 245.5,
		});
		expect(rows[1]).toEqual({
			model_id: "catalogue/only",
			popularity_tokens_week: null,
		});
	});
});

describe("normalizeModelsPagePricing", () => {
	it("converts V2 meter rows into the existing model-card pricing contract", () => {
		const row = normalizeModelsPagePricing({
			lowest_input_price: 0.3,
			lowest_output_price: 1.5,
			lowest_standard_input_price: 0.3,
			lowest_standard_output_price: 1.5,
			lowest_standard_input_price_label: "Input",
			lowest_standard_input_price_unit: "billing unit",
			lowest_standard_output_price_label: "Output",
			lowest_standard_output_price_unit: "billing unit",
			lowest_from_price: 0.3,
			lowest_from_price_unit: "billing unit",
			pricing_detail_rows: [
				{ label: "input_text_tokens", meter_key: "input_text_tokens", price: 0.3, unit: "token", unit_quantity: 1_000_000, display_unit: "1000000 token", service_tier: "standard" },
				{ label: "output_text_tokens", meter_key: "output_text_tokens", price: 1.5, unit: "token", unit_quantity: 1_000_000, display_unit: "1M tokens", service_tier: "standard" },
				{ label: "input_text_tokens", meter_key: "input_text_tokens", price: 0.3, unit: "token", unit_quantity: 1_000_000, display_unit: "1000000 token", service_tier: "standard" },
			],
		});

		expect(row).toMatchObject({
			lowest_standard_input_price_label: "Input",
			lowest_standard_input_price_unit: "1M tokens",
			lowest_standard_output_price_label: "Output",
			lowest_standard_output_price_unit: "1M tokens",
			lowest_from_price_unit: "1M tokens",
			pricing_summary: { kind: "tokens", from: false, input: 0.3, output: 1.5, unit: "1M tokens" },
			pricing_detail_rows: [
				{ label: "Input Text Tokens", value: "$0.30 / 1M tokens" },
				{ label: "Output Text Tokens", value: "$1.50 / 1M tokens" },
			],
		});
	});
});
