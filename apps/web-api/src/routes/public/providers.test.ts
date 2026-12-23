import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
import sampleCatalog from "@/routes/account/fixtures/provider-catalog-v1.json";

const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" };

afterEach(() => vi.unstubAllGlobals());

describe("public provider routes", () => {
	it("bounds long filters and reads later route and meter pages", async () => {
		const rows = Array.from({ length: 1001 }, (_, n) => ({
			provider_model_id: "large:lab/model-" + n + "-regional-variant",
			model_slug: "lab/model-" + n, status: "active", routing_enabled: false,
			provider_availability_status: "available", phaseo_status: "planned", access_scope: "public",
		}));
		const last = rows[1000];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			expect(url.href.length).toBeLessThan(7000);
			const from = Number(url.searchParams.get("offset"));
			const limit = Number(url.searchParams.get("limit"));
			if (url.pathname.endsWith("v2_model_provider_routes")) return Response.json(rows.slice(from, from + limit));
			if (url.pathname.endsWith("v2_models")) {
				const filter = url.searchParams.get("model_slug") ?? "";
				return Response.json(filter.slice(4, -1).split(",").map(model_slug => ({ model_slug, name: model_slug })));
			}
			if (url.pathname.endsWith("v2_pricing_skus") && url.searchParams.get("provider_model_id")?.includes(last.provider_model_id)) {
				return Response.json([{ sku_id: "last", provider_model_id: last.provider_model_id, status: "active" }]);
			}
			if (url.pathname.endsWith("v2_pricing_sku_meters")) return Response.json(from === 0
				? Array.from({ length: 500 }, () => ({ sku_id: "last", meter_key: "input_text_tokens", unit: "token", unit_quantity: 1000000, price_nanos: 200000000 }))
				: [{ sku_id: "last", meter_key: "output_text_tokens", unit: "token", unit_quantity: 1000000, price_nanos: 700000000 }]);
			return Response.json([]);
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers/large/models", {}, env);
		expect(response.status).toBe(200);
		const { models } = await response.json() as { models: { model_id: string }[] };
		expect(models).toHaveLength(rows.length);
		expect(models.find(row => row.model_id === last.model_slug)).toMatchObject({
			availability_status: "coming_soon", output_price_per_1m_usd: 0.7,
		});
	});

	it("shows a published feed model with its parameters and prices, while omitting a hidden model", async () => {
		const [published, hidden] = sampleCatalog.data;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("v2_model_provider_routes")) return Response.json([
				{ provider_model_id: "sample:atlas-1", provider_model_slug: published.provider_model_slug, model_slug: published.id, status: "active", routing_enabled: true, provider_availability_status: "available", phaseo_status: "enabled", access_scope: "public", input_modalities: published.input_modalities, output_modalities: published.output_modalities, created_at: "2026-01-01T00:00:00Z" },
				{ provider_model_id: "sample:atlas-2", provider_model_slug: hidden.provider_model_slug, model_slug: hidden.id, status: "active", routing_enabled: true, provider_availability_status: "available", phaseo_status: "enabled", access_scope: "public", created_at: "2026-01-01T00:00:00Z" },
			]);
			if (url.includes("v2_route_capabilities")) return Response.json([{ provider_model_id: "sample:atlas-1", capability_id: "text.generate", params: { temperature: true, max_output_tokens: true }, status: "active" }]);
			if (url.includes("v2_models")) return Response.json([{ model_slug: published.id, name: published.name, hidden: false, released_at: "2026-01-01T00:00:00Z" }]);
			if (url.includes("v2_pricing_sku_meters")) return Response.json(published.pricing.map((price) => ({ sku_id: "sku-1", meter_key: price.meter_key, unit: price.unit, unit_quantity: price.unit_quantity, price_nanos: price.price_nanos, meter_order: 1 })));
			if (url.includes("v2_pricing_skus")) return Response.json([{ sku_id: "sku-1", provider_model_id: "sample:atlas-1", service_tier_slug: "standard", status: "active", effective_from: "2026-01-01T00:00:00Z", effective_to: null }]);
			return Response.json([]);
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers/sample/models", {}, env);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ models: [{
			model_id: published.id,
			provider_model_slug: published.provider_model_slug,
			endpoints: ["text.generate"],
			supported_params: ["temperature", "max_output_tokens"],
			input_price_per_1m_usd: 0.25,
			output_price_per_1m_usd: 0.75,
		}] });
	});
	it("returns the enriched provider index with stable caching", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("get_public_provider_index")) return new Response(JSON.stringify([{
				provider_slug: "openai", provider_name: "OpenAI", colour: "#000", country_code: "US", subdivision_code: "US-CA",
				provider_family_id: "openai", offer_label: null, offer_scope: "global", is_gateway_provider: true, provider_status: "active", byok_available: true, default_execution_regions: ["US", "EU"], default_data_regions: ["US", "EU"],
				prompt_training_policy: "no_train", data_policy_tier: "private", zero_data_retention: "default", data_retention_days: 0,
				privacy_policy_url: "https://openai.com/policies/privacy-policy/", terms_of_service_url: "https://openai.com/policies/services-agreement/",
				total_model_ids: ["openai/gpt-test:free"], active_model_ids: ["openai/gpt-test:free"], free_model_ids: ["openai/gpt-test:free"],
				requests_24h: 10, tokens_24h: 100, tokens_30d: 100, last_updated_at: "2026-01-01T00:00:00Z",
				text_input_model_ids: ["openai/gpt-test:free"], text_output_model_ids: ["openai/gpt-test:free"],
				image_input_model_ids: ["openai/gpt-test:free"], image_output_model_ids: [],
				video_input_model_ids: [], video_output_model_ids: [], audio_input_model_ids: [], audio_output_model_ids: [],
				moderation_input_model_ids: [], moderation_output_model_ids: [], embedding_input_model_ids: [], embedding_output_model_ids: [],
			}, {
				provider_slug: "crofai", provider_name: "CrofAI", colour: "#7C3AED", country_code: "US", subdivision_code: null,
				provider_family_id: null, offer_label: null, offer_scope: "global", is_gateway_provider: false, provider_status: "disabled", byok_available: false,
				default_execution_regions: [], default_data_regions: [], prompt_training_policy: null, data_policy_tier: null, zero_data_retention: false, data_retention_days: null,
				privacy_policy_url: null, terms_of_service_url: null, total_model_ids: [], active_model_ids: [], free_model_ids: [], requests_24h: 0, tokens_24h: 0, tokens_30d: 0, last_updated_at: "2026-09-14T00:00:00Z",
				text_input_model_ids: [], text_output_model_ids: [], image_input_model_ids: [], image_output_model_ids: [], video_input_model_ids: [], video_output_model_ids: [], audio_input_model_ids: [], audio_output_model_ids: [], moderation_input_model_ids: [], moderation_output_model_ids: [], embedding_input_model_ids: [], embedding_output_model_ids: [],
			}]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		await expect(response.json()).resolves.toMatchObject({ providers: [{ api_provider_id: "openai", api_provider_name: "OpenAI", provider_status: "active", byok_available: true, country_code: "US", subdivision_code: "US-CA", default_execution_regions: ["US", "EU"], default_data_regions: ["US", "EU"], prompt_training_policy: "no_train", zero_data_retention: true, data_retention_days: 0, privacy_policy_url: "https://openai.com/policies/privacy-policy/", terms_of_service_url: "https://openai.com/policies/services-agreement/", total_models: 1, active_models: 1, free_models: 1, total_daily_tokens: 100, total_monthly_tokens: 100, modality_support: { text: { input: 1, output: 1 }, image: { input: 1, output: 0 } } }] });
	});

	it("only publishes explicitly listed, non-routable planned profiles", async () => {
		const centers = { countries: ["US"], source: "https://example.org/regions", scope: "Hosted inference", evidence: "provider" as const, checked_at: new Date().toISOString().slice(0, 10) };
		const evidence = { summary: false, verification: "third_party", scope: "Partner credentials",
			source: "https://example.org/partner", checked_at: centers.checked_at, retention: "zero" };
		const row = { centers, privacy_evidence: [evidence, { ...evidence, summary: true }], data_retention_days: 0, prompt_training_policy: "no_train", zero_data_retention: true, website_url: "https://example.org", docs_url: "javascript:alert(1)", provider_slug: "planned", name: "Planned", listing: true, status: "not_ready", routing_enabled: false, routable: false };
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			return Response.json(url.includes("v2_providers") ? [row, { ...row, listing: false },
				{ ...row, status: "external" }, { ...row, routable: true }, { ...row, routing_enabled: true }] : []);
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers", {}, env);
		expect(await response.json()).toMatchObject({ providers: [{ api_provider_id: "planned", privacy_evidence: [evidence], reported_datacenters: centers, default_execution_regions: [], default_data_regions: [], links: { website: "https://example.org/", documentation: null }, is_gateway_provider: false,
			active_models: 0, data_retention_days: 0, prompt_training_policy: "no_train", zero_data_retention: true, modality_support: { video: { output: 0 } } }] });
	});

	it("loads the provider index through the coverage RPC and a narrow profile projection", async () => {
		const requestedUrls: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			requestedUrls.push(url);
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request("https://phaseo.app/api/_web/api-providers", {}, env);
		expect(response.status).toBe(200);
		const profileUrl = requestedUrls.find(url => url.includes("v2_providers"));
		expect(new URL(profileUrl!).searchParams.get("select")?.split(",")).not.toContain("metadata");
		expect(requestedUrls.filter((url) => url.includes("get_public_provider_index"))).toHaveLength(1);
		expect(requestedUrls.some((url) => url.includes("v2_model_provider_routes") || url.includes("v2_models"))).toBe(false);
	});

	it("keeps a stealth-only provider addressable without exposing its routes or telemetry", async () => {
		const requestedUrls: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			requestedUrls.push(url);
			if (url.includes("v2_providers")) {
				return new Response(JSON.stringify({ provider_slug: "secret-provider" }), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const [models, topModels, updates] = await Promise.all([
			app.request("https://phaseo.app/api/_web/api-providers/secret-provider/models", {}, env),
			app.request("https://phaseo.app/api/_web/api-providers/secret-provider/top-models", {}, env),
			app.request("https://phaseo.app/api/_web/api-providers/secret-provider/updates", {}, env),
		]);

		expect(models.status).toBe(200);
		await expect(models.json()).resolves.toEqual({ models: [] });
		expect(topModels.status).toBe(200);
		await expect(topModels.json()).resolves.toEqual({ models: [] });
		expect(updates.status).toBe(200);
		await expect(updates.json()).resolves.toEqual({ newModels: [], recentModels: [], recentTokens: 0 });
		expect(requestedUrls.some((url) => url.includes("get_top_models_stats_tokens"))).toBe(false);
		expect(requestedUrls.some((url) => url.includes("get_provider_token_usage"))).toBe(false);
	});

	it("keeps known providers without model routes addressable with empty resources", async () => {
		const requestedUrls: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			requestedUrls.push(url);
			if (url.includes("v2_providers")) {
				return new Response(JSON.stringify({ provider_slug: "featherless" }), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const [models, metrics] = await Promise.all([
			app.request("https://phaseo.app/api/_web/api-providers/featherless/models", {}, env),
			app.request("https://phaseo.app/api/_web/api-providers/featherless/metrics?hours=24", {}, env),
		]);

		expect(models.status).toBe(200);
		await expect(models.json()).resolves.toEqual({ models: [] });
		expect(metrics.status).toBe(200);
		await expect(metrics.json()).resolves.toMatchObject({
			summary: { requests24h: 0, successful24h: 0 },
			timeseries: { latency: [], throughput: [] },
		});
		expect(requestedUrls.some((url) => url.includes("v2_providers"))).toBe(true);
	});

	it("keeps legitimate inactive providers addressable", async () => {
		const requestedUrls: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			requestedUrls.push(url);
			if (url.includes("v2_model_provider_routes")) {
				return new Response(JSON.stringify([{ provider_model_id: "pm-inactive" }]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/api-providers/inactive-provider/top-models",
			{},
			env,
		);

		expect(response.status).toBe(200);
		const visibilityUrl = requestedUrls.find((url) => url.includes("v2_model_provider_routes"));
		expect(visibilityUrl).toContain("is_stealth=eq.false");
		expect(visibilityUrl).not.toContain("routing_enabled");
		expect(visibilityUrl).not.toContain("status=in.");
	});

	it("returns parity-shaped top model and app telemetry with the short edge policy", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_model_id: "pm-openai" }]), { status: 200 });
			if (url.includes("get_top_models_stats_tokens")) return new Response(JSON.stringify([{ model_id: "openai/gpt-test", model_name: "GPT Test", request_count: "4", total_tokens: "120", median_latency_ms: "12.6", median_throughput: "3.456" }]), { status: 200 });
			if (url.includes("get_top_apps_stats")) return new Response(JSON.stringify([{ app_id: "app-1", title: "Example", url: "https://example.com", total_tokens: "99" }, { app_id: "app-private", title: "Private", url: "https://private.example", total_tokens: "500" }, { app_id: "unknown", title: "Unknown", total_tokens: 1000 }]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", hidden: false }]), { status: 200 });
			if (url.includes("api_apps")) return new Response(JSON.stringify([{ id: "app-1", image_url: "https://example.com/app.png" }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const [models, apps] = await Promise.all([
			app.request("https://phaseo.app/api/_web/api-providers/openai/top-models?count=6", {}, env),
			app.request("https://phaseo.app/api/_web/api-providers/openai/top-apps?period=week&count=20", {}, env),
		]);
		for (const response of [models, apps]) {
			expect(response.status).toBe(200);
			expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
			expect(response.headers.get("cache-tag")).toContain("web-api-provider-openai");
		}
		await expect(models.json()).resolves.toEqual({ models: [{ model_id: "openai/gpt-test", model_name: "GPT Test", request_count: 4, total_tokens: 120, median_latency_ms: 13, median_throughput: 3.46 }] });
		await expect(apps.json()).resolves.toEqual({ apps: [{ app_id: "app-1", title: "Example", url: "https://example.com", image_url: "https://example.com/app.png", total_tokens: 99 }] });
	});

	it("returns provider updates with lifecycle ordering and an hourly cache", async () => {
		const release = new Date().toISOString();
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("get_provider_token_usage")) return new Response(JSON.stringify([{ total_tokens: "500" }]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", provider_model_slug: "gpt-test", provider_model_id: "pm-1", created_at: release, routing_enabled: true, status: "active" }]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai", released_at: release, announced_at: null, lab: { lab_slug: "openai", name: "OpenAI" } }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers/openai/updates", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		await expect(response.json()).resolves.toMatchObject({ recentTokens: 500, recentModels: [{ model_id: "openai/gpt-test", data_models: { name: "GPT Test" } }], newModels: [{ api_model_id: "gpt-test" }] });
	});

	it("aggregates provider rollups into the existing metrics payload", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_model_id: "pm-openai" }]), { status: 200 });
			if (url.includes("v2_web_public_usage_hourly")) return new Response(JSON.stringify([{
				bucket_15m: new Date().toISOString(), canonical_model_id: "openai/gpt-test", requests: 10, success_requests: 9,
				total_tokens: 100, latency_sum_ms: 500, latency_samples: 10, throughput_sum: 200, throughput_samples: 10,
			}]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", name: "GPT Test" }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers/openai/metrics?hours=24", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		await expect(response.json()).resolves.toMatchObject({
			summary: { uptimePct: 90, avgLatencyMs: 50, avgThroughput: 20, requests24h: 10, successful24h: 9 },
			timeseries: { latency: expect.any(Array), throughput: expect.any(Array) },
			dailyModelLeaderboards: expect.any(Object),
		});
	});

	it("returns dense model and app token series for every requested day", async () => {
		const bucket = new Date().toISOString();
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_model_id: "pm-openai" }]), { status: 200 });
			if (url.includes("get_top_models_stats_tokens")) return new Response(JSON.stringify([{ model_id: "openai/gpt-test" }]), { status: 200 });
			if (url.includes("get_top_apps_stats")) return new Response(JSON.stringify([{ app_id: "app-1", title: "Example", url: "https://example.com" }]), { status: 200 });
			if (url.includes("v2_web_public_usage_hourly") && url.includes("canonical_model_id")) return new Response(JSON.stringify([{ bucket_15m: bucket, canonical_model_id: "openai/gpt-test", total_tokens: 20 }]), { status: 200 });
			if (url.includes("v2_web_public_usage_hourly")) return new Response(JSON.stringify([{ bucket_15m: bucket, app_id: "app-1", total_tokens: 15 }]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", name: "GPT Test" }]), { status: 200 });
			if (url.includes("api_apps")) return new Response(JSON.stringify([{ id: "app-1", title: "Example", url: "https://example.com", image_url: "https://example.com/app.png" }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const [modelResponse, appResponse] = await Promise.all([
			app.request("https://phaseo.app/api/_web/api-providers/openai/model-token-timeseries?days=2&topModels=8", {}, env),
			app.request("https://phaseo.app/api/_web/api-providers/openai/app-token-timeseries?days=2&topApps=20", {}, env),
		]);
		for (const response of [modelResponse, appResponse]) {
			expect(response.status).toBe(200);
			expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		}
		const modelPayload = await modelResponse.json() as { models: unknown[]; points: unknown[] };
		const appPayload = await appResponse.json() as { apps: unknown[]; points: unknown[] };
		expect(modelPayload.models).toEqual([{ modelId: "openai/gpt-test", modelName: "GPT Test", totalTokens: 20 }]);
		expect(modelPayload.points).toContainEqual(expect.objectContaining({ modelId: "openai/gpt-test", tokens: 20 }));
		expect(appPayload.apps).toEqual([{ appId: "app-1", title: "Example", url: "https://example.com", imageUrl: "https://example.com/app.png", totalTokens: 15 }]);
		expect(appPayload.points).toContainEqual(expect.objectContaining({ appId: "app-1", tokens: 15 }));
	});

	it("returns the provider model list with merged capabilities and current pricing", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_model_id: "pm-1", provider_slug: "openai", provider_model_slug: "gpt-test", model_slug: "openai/gpt-test", routing_enabled: true, status: "active", access_scope: "public", input_modalities: ["text"], output_modalities: ["text"], created_at: "2026-07-01T00:00:00Z" }]), { status: 200 });
			if (url.includes("v2_route_capabilities")) return new Response(JSON.stringify([{ provider_model_id: "pm-1", capability_id: "chat/completions", params: { temperature: true }, status: "active" }]), { status: 200 });
			if (url.includes("v2_pricing_skus")) return new Response(JSON.stringify([{ sku_id: "sku-1", provider_model_id: "pm-1", service_tier_slug: "standard", status: "active", effective_from: "2026-01-01T00:00:00Z", effective_to: null }]), { status: 200 });
			if (url.includes("v2_pricing_sku_meters")) return new Response(JSON.stringify([
				{ sku_id: "sku-1", meter_key: "input_text_tokens", unit: "token", unit_quantity: 1000000, price_nanos: 2000000000, meter_order: 0 },
				{ sku_id: "sku-1", meter_key: "output_text_tokens", unit: "token", unit_quantity: 1000000, price_nanos: 6000000000, meter_order: 1 },
			]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", name: "GPT Test", released_at: "2026-06-01", announced_at: null, hidden: false }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers/openai/models", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		const payload = await response.json() as { models: Array<Record<string, unknown>> };
		expect(payload.models).toHaveLength(1);
		expect(payload.models[0]).toMatchObject({ model_id: "openai/gpt-test", api_model_id: "gpt-test", model_name: "GPT Test", endpoints: ["chat/completions"], supported_params: ["temperature"], input_price_per_1m_usd: 2, output_price_per_1m_usd: 6 });
		expect(payload.models[0]?.pricing_meters).toEqual(expect.arrayContaining([expect.objectContaining({ meter: "input_text_tokens", price_per_1m_usd: 2 })]));
	});

	it("lists available catalogue models as inactive without exposing internal, blocked or retired routes", async () => {
		const rows = [
			{ provider_model_id: "fastino:public", model_slug: "fastino/public", access_scope: "public", phaseo_status: "unsupported", status: "active" },
			{ provider_model_id: "fastino:public-alt", model_slug: "fastino/public", access_scope: "public", phaseo_status: "unsupported", status: "active" },
			{ provider_model_id: "fastino:internal", model_slug: "fastino/internal", access_scope: "internal", phaseo_status: "unsupported", status: "active" },
			{ provider_model_id: "fastino:blocked", model_slug: "fastino/blocked", access_scope: "public", phaseo_status: "blocked", status: "active" },
			{ provider_model_id: "fastino:retired", model_slug: "fastino/retired", access_scope: "public", phaseo_status: "unsupported", status: "retired" },
		].map((row) => ({ ...row, provider_model_slug: row.model_slug, routing_enabled: false, provider_availability_status: "available", created_at: "2026-10-18T00:00:00Z" }));
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("v2_model_provider_routes")) return Response.json(rows);
			if (url.includes("v2_models")) return Response.json(rows.map((row) => ({ model_slug: row.model_slug, name: row.model_slug, hidden: false })));
			if (url.includes("v2_pricing_skus")) return Response.json([{ sku_id: "sku", provider_model_id: "fastino:public", status: "active", service_tier_slug: "standard", effective_from: "2026-01-01T00:00:00Z" }]);
			if (url.includes("v2_pricing_sku_meters")) return Response.json([{ sku_id: "sku", meter_key: "input_text_tokens", unit: "token", unit_quantity: 1000000, price_nanos: 80000000 }]);
			return Response.json([]);
		}));
		const response = await app.request("https://phaseo.app/api/_web/api-providers/fastino/models", {}, env);
		expect(response.status).toBe(200);
		const payload = await response.json() as { models: Array<Record<string, unknown>> };
		expect(payload.models).toHaveLength(1);
		expect(payload.models[0]).toMatchObject({ model_id: "fastino/public", availability_status: "not_active", is_active_gateway: false, input_price_per_1m_usd: 0.08 });
	});

	it("lists public coming-soon mappings while withholding internal routes", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([
				{ provider_model_id: "pm-catalog", provider_slug: "openai", provider_model_slug: "gpt-preview-catalog", model_slug: "openai/gpt-preview", routing_enabled: false, status: "active", provider_availability_status: "available", phaseo_status: "unsupported", access_scope: "public", created_at: "2026-06-01T00:00:00Z" },
				{ provider_model_id: "pm-preview", provider_slug: "openai", provider_model_slug: "gpt-preview", model_slug: "openai/gpt-preview", routing_enabled: false, status: "active", provider_availability_status: "coming_soon", phaseo_status: "planned", access_scope: "public", input_modalities: ["text"], output_modalities: ["text"], created_at: "2026-07-01T00:00:00Z" },
				{ provider_model_id: "pm-internal", provider_slug: "openai", provider_model_slug: "gpt-internal", model_slug: "openai/gpt-internal", routing_enabled: false, status: "active", provider_availability_status: "coming_soon", phaseo_status: "testing", access_scope: "internal", input_modalities: ["text"], output_modalities: ["text"], created_at: "2026-07-02T00:00:00Z" },
			]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([
				{ model_slug: "openai/gpt-preview", name: "GPT Preview", released_at: null, announced_at: "2026-07-01", hidden: false, status: "active" },
				{ model_slug: "openai/gpt-internal", name: "GPT Internal", released_at: null, announced_at: "2026-07-02", hidden: false, status: "active" },
			]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request("https://phaseo.app/api/_web/api-providers/openai/models", {}, env);
		expect(response.status).toBe(200);
		const payload = await response.json() as { models: Array<Record<string, unknown>> };
		expect(payload.models).toHaveLength(1);
		expect(payload.models[0]).toMatchObject({
			model_id: "openai/gpt-preview",
			availability_status: "coming_soon",
			availability_reason: "provider_coming_soon",
			is_active_gateway: false,
		});
	});
});
