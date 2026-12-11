import { afterEach, describe, expect, it, vi } from "vitest";
import { composeModelPricing, fetchModelPricingSources, publicPricingRouteIdentity, serviceTierLabels, sharedModelPricingSources } from "@/models/pricing";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("publicPricingRouteIdentity", () => {
	it("leaves ordinary provider routes unchanged", () => {
		const route = { provider_slug: "openai", provider_model_slug: "gpt-test", model_slug: "openai/gpt-test", is_stealth: false };
		expect(publicPricingRouteIdentity(route)).toBe(route);
	});

	it("exposes exactly stealth and the public model slug for stealth routes", () => {
		expect(publicPricingRouteIdentity({
			provider_slug: "private-provider",
			provider_model_slug: "secret-upstream-model",
			model_slug: "stealth/preview",
			is_stealth: true,
		})).toMatchObject({
			provider_slug: "stealth",
			provider_model_slug: "stealth/preview",
		});
	});

	it("removes real provider and upstream model identities from fetched pricing sources", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_model_provider_routes")) {
				return new Response(JSON.stringify([{
					provider_model_id: "stealth:preview",
					provider_slug: "private-provider",
					model_slug: "stealth/preview",
					provider_model_slug: "secret-upstream-model",
					is_stealth: true,
					status: "active",
					routing_enabled: true,
					access_scope: "public",
				}]));
			}
			if (url.includes("v2_providers")) {
				return new Response(JSON.stringify([{
					provider_slug: "stealth",
					name: "Stealth",
					status: "active",
					routing_enabled: true,
				}]));
			}
			if (url.includes("v2_pricing_skus")) {
				return new Response(JSON.stringify([{
					sku_id: "sku-stealth",
					provider_model_id: "stealth:preview",
					service_tier_slug: "standard",
					operation: "text.generate",
					status: "active",
					currency: "USD",
					metadata: { match: [{ path: "request.quality", op: "eq", value: "premium" }] },
				}]));
			}
			if (url.includes("v2_pricing_sku_meters")) {
				return new Response(JSON.stringify([{
					sku_meter_id: "meter-stealth",
					sku_id: "sku-stealth",
					meter_key: "input_text_tokens",
					modality: "text",
					direction: "input",
					unit: "token",
					unit_quantity: 1_000_000,
					price_nanos: 1_000_000_000,
					display_label: "Prompt tokens",
					display_unit: "1M tokens",
					meter_order: 1,
				}]));
			}
			if (url.includes("v2_effective_route_capabilities")) {
				return new Response(JSON.stringify([{
					provider_model_id: "stealth:preview",
					capability_id: "text.generate",
					params: {},
					effective_from: "2026-01-01T00:00:00Z",
					effective_to: "2026-12-01T00:00:00Z",
					status: "active",
				}]));
			}
			return new Response(JSON.stringify([]));
		});
		vi.stubGlobal("fetch", fetchMock);

		const result = await fetchModelPricingSources({
			ENV: "development",
			SUPABASE_URL: "https://example.supabase.co",
			SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
		}, ["stealth/preview"]);

		expect(result.providerRows[0]).toMatchObject({
			provider_id: "stealth",
			provider_model_slug: "stealth/preview",
			data_api_provider_model_capabilities: [{
				capability_id: "text.generate",
				effective_from: "2026-01-01T00:00:00Z",
				effective_to: "2026-12-01T00:00:00Z",
			}],
			data_api_providers: {
				api_provider_name: "Stealth",
				provider_family_id: "stealth",
			},
		});
		expect(result.pricingRows[0]).toMatchObject({
			model_key: "stealth:stealth/preview:text.generate",
			modality: "text",
			direction: "input",
			display_label: "Prompt tokens",
			display_unit: "1M tokens",
			match: [{ path: "request.quality", op: "eq", value: "premium" }],
		});
		const serialized = JSON.stringify(result);
		expect(serialized).not.toContain("private-provider");
		expect(serialized).not.toContain("secret-upstream-model");
	});
});

describe("composeModelPricing", () => {
	it("carries capability and service-tier policy metadata into composed pricing", () => {
		const capabilityPolicy = {
			zeroDataRetention: true,
			tier: "private",
			confidence: "confirmed",
			zdrEligibility: "eligible",
			retentionMode: "transient",
			retentionDays: 0,
		};
		const serviceTierPolicy = {
			tier: "logs",
			confidence: "confirmed",
			zdrEligibility: "ineligible",
			retentionMode: "until_deleted",
			retentionDays: null,
		};

		const providers = composeModelPricing([
			{
				provider_api_model_id: "pm-policy",
				provider_id: "mistral",
				api_model_id: "mistral/mistral-small-4",
				provider_model_slug: "mistral-small-4",
				is_active_gateway: true,
				data_api_provider_model_capabilities: [{
					capability_id: "text.generate",
					status: "active",
					data_policy: capabilityPolicy,
				}],
				data_api_providers: {
					api_provider_name: "Mistral",
					service_tier_data_policies: { batch: serviceTierPolicy },
				},
			},
		], []);

		expect(providers[0]?.provider.service_tier_data_policies).toEqual({
			batch: serviceTierPolicy,
		});
		expect(providers[0]?.provider_models[0]?.data_policy).toEqual(capabilityPolicy);
	});

	it("passes background windows through for routes with Standard prices only", () => {
		const windows = {
			status: "official",
			source_url: "https://developers.openai.com/api/docs/pricing",
			checked_at: "2026-12-10",
			windows: [{ window: "2h", standard_multiplier: 0.7 }, { window: "8h", standard_multiplier: 0.6 }],
		};
		const route = (modelId: string) => ({
			provider_api_model_id: `openai:${modelId}`,
			provider_id: "openai",
			api_model_id: modelId,
			is_active_gateway: true,
			background_completion_windows: windows,
			data_api_provider_model_capabilities: [{ capability_id: "text.generate", status: "active" }],
			data_api_providers: { api_provider_name: "OpenAI" },
		});
		const providers = composeModelPricing([route("openai/gpt-6.2-sol"), route("openai/gpt-6.2-sol-batch-only")], [
			{ rule_id: "std", model_key: "openai:openai/gpt-6.2-sol:text.generate", pricing_plan: "standard", meter: "input_text_tokens", unit_size: 1_000_000, price_per_unit: 2 },
			{ rule_id: "batch", model_key: "openai:openai/gpt-6.2-sol-batch-only:text.generate", pricing_plan: "batch", meter: "input_text_tokens", unit_size: 1_000_000, price_per_unit: 1 },
		]);

		const models = providers[0]?.provider_models as Array<Record<string, unknown>>;
		expect(models[0]?.background_completion_windows).toEqual(windows);
		expect(models[1]).not.toHaveProperty("background_completion_windows");
		// The windows never become pricing rules of their own.
		expect(providers[0]?.pricing_rules.map((rule) => rule.pricing_plan)).toEqual(["standard", "batch"]);
	});

	it("reads background windows from route metadata, never for stealth routes", async () => {
		const windows = { status: "official", windows: [{ window: "2h", standard_multiplier: 0.7 }] };
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("v2_model_provider_routes")
			? Response.json([
				{ provider_model_id: "openai:openai/gpt-6.2-sol", provider_slug: "openai", model_slug: "openai/gpt-6.2-sol", status: "active", routing_enabled: true, access_scope: "public", metadata: { background_completion_windows: windows } },
				{ provider_model_id: "stealth:x", provider_slug: "openai", model_slug: "openai/gpt-6.2-sol", is_stealth: true, status: "active", routing_enabled: true, access_scope: "public", metadata: { background_completion_windows: windows } },
				{ provider_model_id: "openai:bad", provider_slug: "openai", model_slug: "openai/gpt-6.2-sol", status: "active", routing_enabled: true, access_scope: "public", metadata: { background_completion_windows: { status: "official", windows: [{ window: "2h", standard_multiplier: "cheap" }] } } },
			])
			: Response.json([])));

		const result = await fetchModelPricingSources({
			ENV: "development",
			SUPABASE_URL: "https://example.supabase.co",
			SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
		}, ["openai/gpt-6.2-sol"]);

		expect(result.providerRows.map((row) => row.background_completion_windows)).toEqual([
			{ status: "official", source_url: null, checked_at: null, windows: [{ window: "2h", standard_multiplier: 0.7 }] },
			null,
			null,
		]);
	});

	it("groups provider models and attaches active or upcoming normalized rules", () => {
		const providers = composeModelPricing([
			{
				provider_api_model_id: "pm-1",
				provider_id: "provider-a",
				api_model_id: "openai/gpt-test:free",
				provider_model_slug: "gpt-test",
				is_active_gateway: true,
				provider_availability_status: "available",
				phaseo_status: "enabled",
				access_scope: "public",
				input_modalities: ["text"],
				output_modalities: ["text"],
				data_api_provider_model_capabilities: [{ capability_id: "text.generate", status: "active", max_input_tokens: 128000 }],
				data_api_providers: { api_provider_name: "Provider A", country_code: "US" },
			},
		], [
			{ rule_id: "rule-1", model_key: "provider-a:openai/gpt-test:free:text.generate", pricing_plan: "standard", meter: "input_text_tokens", modality: "text", direction: "input", display_label: "Prompt tokens", display_unit: "1M tokens", unit: "token", unit_size: 1000000, price_per_unit: 0, currency: "USD", priority: 100, effective_from: "2026-01-01T00:00:00Z", effective_to: null, note: "Free tier", match: [] },
			{ rule_id: "expired", model_key: "provider-a:openai/gpt-test:free:text.generate", pricing_plan: "standard", meter: "output_text_tokens", unit: "token", unit_size: 1000000, price_per_unit: 1, effective_to: "2020-01-01T00:00:00Z" },
		]);

		expect(providers).toHaveLength(1);
		expect(providers[0]?.provider).toMatchObject({ api_provider_id: "provider-a", api_provider_name: "Provider A" });
		expect(providers[0]?.provider_models).toMatchObject([{
			endpoint: "text.generate",
			context_length: null,
			max_input_tokens: 128000,
			provider_availability_status: "available",
			phaseo_status: "enabled",
			access_scope: "public",
		}]);
		expect(providers[0]?.pricing_rules).toMatchObject([{ id: "rule-1", pricing_plan: "free", price_per_unit: 0, modality: "text", direction: "input", display_label: "Prompt tokens", display_unit: "1M tokens" }]);
	});

describe("serviceTierLabels", () => {
	it("keeps non-empty string labels with normalised tier keys", () => {
		expect(serviceTierLabels({ Priority: " Highspeed ", flex: "", batch: 3, ultrafast: "Ultrafast" })).toEqual({ priority: "Highspeed", ultrafast: "Ultrafast" });
		expect(serviceTierLabels(null)).toBeNull();
		expect(serviceTierLabels(["Highspeed"])).toBeNull();
		expect(serviceTierLabels({ flex: " " })).toBeNull();
	});
});
});

describe("sharedModelPricingSources", () => {
	const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };

	it("keeps every SKU in the shared copy and drops expired prices on each read", async () => {
		const store = new Map<string, string>();
		vi.stubGlobal("caches", { default: {
			match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
			put: async (key: string, response: Response) => { store.set(key, await response.text()); },
		} });
		const reads: string[] = [];
		const digestArgs: unknown[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/rpc/get_public_payload_digest")) {
				digestArgs.push(JSON.parse(String(init?.body ?? "{}")));
				return Response.json("c".repeat(32));
			}
			reads.push(url);
			if (url.includes("v2_model_provider_routes")) return Response.json([{ provider_model_id: "acme:lab/model", provider_slug: "acme", model_slug: "lab/model", access_scope: "public", status: "active" }]);
			if (url.includes("v2_pricing_skus")) {
				expect(url).not.toContain("effective_from=lte");
				return Response.json([
					{ sku_id: "current", provider_model_id: "acme:lab/model", status: "active", operation: "text.generate", effective_to: null },
					{ sku_id: "ending", provider_model_id: "acme:lab/model", status: "active", operation: "text.generate", effective_to: "2026-12-10T00:00:00Z" },
				]);
			}
			if (url.includes("v2_pricing_sku_meters")) return Response.json([
				{ sku_meter_id: "m-current", sku_id: "current", meter_key: "input_text_tokens", price_nanos: 1, unit_quantity: 1 },
				{ sku_meter_id: "m-ending", sku_id: "ending", meter_key: "input_text_tokens", price_nanos: 2, unit_quantity: 1 },
			]);
			return Response.json([]);
		}));

		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
		expect((await sharedModelPricingSources(env, ["lab/model"])).pricingRows.map((row) => row.rule_id)).toEqual(["m-current", "m-ending"]);
		const readsAfterFirst = reads.length;

		// Same digest after the window closed: no new download, and the expired price is gone.
		vi.setSystemTime(new Date("2026-12-10T00:00:01Z"));
		expect((await sharedModelPricingSources(env, ["lab/model"])).pricingRows.map((row) => row.rule_id)).toEqual(["m-current"]);
		expect((await sharedModelPricingSources(env, ["lab/model"], false, true)).pricingRows.map((row) => row.rule_id)).toEqual(["m-current", "m-ending"]);
		expect(reads.length).toBe(readsAfterFirst);
		expect(digestArgs[0]).toEqual({
			p_kind: "model_pricing_sources",
			p_args: { model_slugs: ["lab/model", "lab/model-fast", "lab/model-flex"], include_internal: false },
		});
	});
});

describe("fetchModelPricingSources pagination", () => {
	const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };

	it("reads SKUs and meters past PostgREST's 1,000-row cap", async () => {
		const skus = Array.from({ length: 1_005 }, (_, index) => ({ sku_id: `sku-${String(index).padStart(4, "0")}`, provider_model_id: "acme:lab/model", status: "active", operation: "text.generate" }));
		const meterRequests: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			const range = new Headers(init?.headers).get("range") ?? "";
			const [from, to] = (range.match(/^(\d+)-(\d+)$/)?.slice(1).map(Number) ?? [Number(url.searchParams.get("offset") ?? 0), Number(url.searchParams.get("offset") ?? 0) + Number(url.searchParams.get("limit") ?? 1e9) - 1]);
			if (url.pathname.endsWith("v2_model_provider_routes")) return Response.json([{ provider_model_id: "acme:lab/model", provider_slug: "acme", model_slug: "lab/model", access_scope: "public" }]);
			if (url.pathname.endsWith("v2_pricing_skus")) return Response.json(skus.slice(from, to + 1));
			if (url.pathname.endsWith("v2_pricing_sku_meters")) {
				meterRequests.push(url.search);
				const ids = (url.searchParams.get("sku_id") ?? "").replace(/^in\.\(|\)$/g, "").split(",");
				return Response.json(ids.map((skuId) => ({ sku_meter_id: `m-${skuId}`, sku_id: skuId, meter_key: "input_text_tokens", price_nanos: 1, unit_quantity: 1 })).slice(from, to + 1));
			}
			return Response.json([]);
		}));

		const { pricingRows } = await fetchModelPricingSources(env, ["lab/model"], false, true);
		expect(pricingRows).toHaveLength(1_005);
		expect(meterRequests.length).toBe(6);
	});
});
