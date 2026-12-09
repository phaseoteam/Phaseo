import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };
afterEach(() => vi.unstubAllGlobals());

describe("public gateway catalogue", () => {
	it.each([[false, false], [true, false], [false, true], [true, true]])("prefers canonical Luna unless it starts in the future (future=%s, modern IDs=%s)", async (future, modern) => {
		const alias = modern ? "openai:openai/gpt-6-luna:chat-latest" : "openai:openai/chat-latest";
		const canonical = modern ? "openai:openai/gpt-6-luna:gpt-6-luna" : "openai:openai/gpt-6-luna";
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_model_provider_routes")) return Response.json([alias, canonical].map(id => ({
				provider_api_model_id: id, provider_id: "openai", api_model_id: "openai/gpt-6-luna", model_id: "openai/gpt-6-luna",
				provider_model_slug: id === canonical ? "gpt-6-luna" : "chat-latest",
				is_active_gateway: true, effective_from: id === canonical && future ? "2099-01-01T00:00:00Z" : null,
			})));
			if (url.includes("v2_route_capabilities")) return Response.json([
				{ provider_api_model_id: alias, capability_id: "text.generate", status: "active" },
				{ provider_api_model_id: canonical, capability_id: "text.generate", status: "active" },
				{ provider_api_model_id: canonical, capability_id: "decisions.make", status: "active", params: { input: true } },
			]);
			if (url.includes("v2_pricing_skus")) return Response.json([alias, canonical].map(id => ({
				sku_id: id, provider_model_id: id, operation: "text.generate", service_tier_slug: "standard", status: "active",
			})));
			if (url.includes("v2_pricing_sku_meters")) return Response.json([alias, canonical].map(id => ({
				sku_id: id, meter_key: "input_text_tokens", unit_quantity: 1_000_000, price_nanos: id === canonical ? 100_000_000 : 5_000_000_000,
			})));
			if (url.includes("v2_providers")) return Response.json([{ api_provider_id: "openai", api_provider_name: "OpenAI" }]);
			if (url.includes("v2_labs")) return Response.json([{ lab_slug: "openai", name: "OpenAI" }]);
			return Response.json([{ model_id: "openai/gpt-6-luna", name: "GPT-6 Luna", status: "active", organisation_id: "openai" }]);
		}));
		const response = await app.request("https://phaseo.app/api/_web/gateway/models?available_only=true", {}, env);
		expect(response.status).toBe(200);
		const { models } = await response.json() as { models: Array<Record<string, unknown>> };
		expect(models).toHaveLength(1);
		expect(models[0]).toMatchObject({ modelId: "openai/gpt-6-luna", inputPricePerMillion: future ? 5 : 0.1,
			capabilities: future ? ["text.generate"] : ["text.generate", "decisions.make"],
		});
		if (!future) expect(models[0].capabilityParamsById).toMatchObject({ "decisions.make": { input: true } });
	});
	it("composes available provider models and capabilities", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => { const url = String(input);
			if (url.includes("v2_route_capabilities")) return new Response(JSON.stringify([
				{ provider_api_model_id: "pm-1", capability_id: "responses", params: { response_format: true }, status: "active" },
				{ provider_api_model_id: "pm-1", capability_id: "text.rerank", params: { top_n: true }, status: "active" },
			]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_api_model_id: "pm-1", provider_id: "openai", api_model_id: "gpt-test", model_id: "openai/gpt-test", is_active_gateway: true, input_modalities: ["text", "image"], output_modalities: ["text"] }]), { status: 200 });
			if (url.includes("v2_pricing_skus")) return new Response(JSON.stringify([
				{ sku_id: "sku-1", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "standard", status: "active" },
				{ sku_id: "sku-flex", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "flex", status: "active" },
				{ sku_id: "sku-fast", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "priority", status: "active" },
				{ sku_id: "sku-fast-long", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "priority", status: "active" },
				{ sku_id: "sku-batch", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "batch", status: "active" },
				{ sku_id: "sku-draft", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "ultrafast", status: "draft" },
				{ sku_id: "sku-disabled", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "ultrafast", status: "disabled" },
				{ sku_id: "sku-future", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "ultrafast", status: "active", effective_from: "2099-01-01T00:00:00Z" },
				{ sku_id: "sku-expired", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "ultrafast", status: "active", effective_to: "2020-01-01T00:00:00Z" },
				{ sku_id: "sku-audio", provider_model_id: "pm-1", operation: "audio.speech", service_tier_slug: "ultrafast", status: "active" },
			]), { status: 200 });
			if (url.includes("v2_pricing_sku_meters")) return new Response(JSON.stringify([
				{ sku_id: "sku-1", meter_key: "input_text_tokens", unit_quantity: 1_000_000, price_nanos: 2_000_000_000 },
				{ sku_id: "sku-1", meter_key: "output_text_tokens", unit_quantity: 1_000_000, price_nanos: 8_000_000_000 },
				{ sku_id: "sku-flex", meter_key: "input_text_tokens", unit_quantity: 1_000_000, price_nanos: 1_000_000_000 },
			]), { status: 200 });
			if (url.includes("v2_providers")) return new Response(JSON.stringify([{ api_provider_id: "openai", api_provider_name: "OpenAI", service_tier_labels: { priority: "Highspeed", flex: "" } }]), { status: 200 });
			if (url.includes("v2_labs")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI" }]), { status: 200 });
			return new Response(JSON.stringify([{ model_id: "openai/gpt-test", name: "GPT Test", status: "Available", organisation_id: "openai" }]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/gateway/models", {}, env);
		expect(response.status).toBe(200);
		const catalogue = await response.clone().json() as { models: Array<{ serviceTiers: string[]; serviceTierLabels: Record<string, string> | null }> };
		expect(catalogue.models[0].serviceTiers).toEqual(["flex", "priority", "standard"]);
		expect(catalogue.models[0].serviceTierLabels).toEqual({ priority: "Highspeed" });
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=300");
		expect(response.headers.get("cache-control")).toBe("public, max-age=0");
		expect(response.headers.get("cache-tag")).toBe("web-api-models,web-api-gateway-models");
		await expect(response.json()).resolves.toMatchObject({ models: [{ modelId: "gpt-test", internalModelId: "openai/gpt-test", providerId: "openai", capabilities: ["responses", "rerank"], capabilityParamsById: { responses: { response_format: true }, rerank: { top_n: true } }, inputModalities: ["text", "image"], outputModalities: ["text"], organisationId: "openai", organisationName: "OpenAI", inputPricePerMillion: 2, outputPricePerMillion: 8, isAvailable: true }] });
	});

	it("preserves available_only filtering", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_route_capabilities")) return new Response(JSON.stringify([{ provider_api_model_id: "pm-1", capability_id: "responses", status: "active" }]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_api_model_id: "pm-1", provider_id: "openai", api_model_id: "gpt-test", model_id: "openai/gpt-test", is_active_gateway: true, effective_to: "2020-01-01T00:00:00Z" }]), { status: 200 });
			if (url.includes("v2_providers")) return new Response(JSON.stringify([{ api_provider_id: "openai", api_provider_name: "OpenAI" }]), { status: 200 });
			if (url.includes("v2_labs")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI" }]), { status: 200 });
			return new Response(JSON.stringify([{ model_id: "openai/gpt-test", name: "GPT Test", status: "Available", organisation_id: "openai" }]), { status: 200 });
		}));

		const [availableOnly, allModels] = await Promise.all([
			app.request("https://phaseo.app/api/_web/gateway/models?available_only=true", {}, env),
			app.request("https://phaseo.app/api/_web/gateway/models?available_only=false", {}, env),
		]);

		expect(availableOnly.status).toBe(200);
		await expect(availableOnly.json()).resolves.toEqual({ models: [] });
		expect(allModels.status).toBe(200);
		await expect(allModels.json()).resolves.toMatchObject({ models: [{ modelId: "gpt-test", isAvailable: false }] });
	});

	it("returns only the requested models when ids are given", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_route_capabilities")) return new Response(JSON.stringify([
				{ provider_api_model_id: "pm-1", capability_id: "responses", status: "active" },
				{ provider_api_model_id: "pm-2", capability_id: "responses", status: "active" },
			]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([
				{ provider_api_model_id: "pm-1", provider_id: "openai", api_model_id: "gpt-test", model_id: "openai/gpt-test", is_active_gateway: true },
				{ provider_api_model_id: "pm-2", provider_id: "openai", api_model_id: "gpt-other", model_id: "openai/gpt-other", is_active_gateway: true },
			]), { status: 200 });
			if (url.includes("v2_providers")) return new Response(JSON.stringify([{ api_provider_id: "openai", api_provider_name: "OpenAI" }]), { status: 200 });
			if (url.includes("v2_labs")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI" }]), { status: 200 });
			return new Response(JSON.stringify([
				{ model_id: "openai/gpt-test", name: "GPT Test", status: "Available", organisation_id: "openai" },
				{ model_id: "openai/gpt-other", name: "GPT Other", status: "Available", organisation_id: "openai" },
			]), { status: 200 });
		}));
		const modelIds = async (query: string) => {
			const response = await app.request(`https://phaseo.app/api/_web/gateway/models${query}`, {}, env);
			expect(response.status).toBe(200);
			return ((await response.json()) as { models: Array<{ modelId: string }> }).models.map((model) => model.modelId);
		};

		expect(await modelIds("?available_only=true")).toEqual(["gpt-other", "gpt-test"]);
		expect(await modelIds("?available_only=true&ids=gpt-other,missing")).toEqual(["gpt-other"]);
		expect(await modelIds("?ids=")).toEqual([]);
	});

	it("keeps deprecated models discoverable until their retirement date", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => { const url = String(input);
			if (url.includes("v2_route_capabilities")) return new Response(JSON.stringify([{ provider_api_model_id: "pm-1", capability_id: "responses", status: "active" }]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_api_model_id: "pm-1", provider_id: "openai", api_model_id: "gpt-test", model_id: "openai/gpt-test", is_active_gateway: true }]), { status: 200 });
			if (url.includes("v2_providers")) return new Response(JSON.stringify([{ api_provider_id: "openai", api_provider_name: "OpenAI" }]), { status: 200 });
			if (url.includes("v2_labs")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI" }]), { status: 200 });
			return new Response(JSON.stringify([{ model_id: "openai/gpt-test", name: "GPT Test", status: "Deprecated", organisation_id: "openai", retirement_date: "2099-01-01T00:00:00Z" }]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/gateway/models", {}, env);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ models: [{ modelId: "gpt-test", modelStatus: "Deprecated", isAvailable: true }] });
	});

	it("reads priced tiers beyond Supabase's first SKU page", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("v2_model_provider_routes")) return Response.json([
				{ provider_api_model_id: "pm-1", provider_id: "openai", api_model_id: "gpt-test", is_active_gateway: true },
			]);
			if (url.pathname.endsWith("v2_route_capabilities")) return Response.json([
				{ provider_api_model_id: "pm-1", capability_id: "text.generate", params: [], status: "active" },
			]);
			if (url.pathname.endsWith("v2_pricing_skus")) {
				expect(url.searchParams.get("status")).toBe("eq.active");
				const rows = url.searchParams.get("offset") === "0"
					? Array.from({ length: 1000 }, (_, index) => ({ sku_id: `sku-${index}`, provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "standard", status: "active" }))
					: [{ sku_id: "sku-ultrafast", provider_model_id: "pm-1", operation: "text.generate", service_tier_slug: "ultrafast", status: "active" }];
				return Response.json(rows);
			}
			return Response.json([]);
		});
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("https://phaseo.app/api/_web/gateway/models", {}, env);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ models: [{ serviceTiers: ["standard", "ultrafast"] }] });
		expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/v2_pricing_skus?"))).toHaveLength(2);
	});

	it("preserves available_only filtering", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_route_capabilities")) return new Response(JSON.stringify([{ provider_api_model_id: "pm-1", capability_id: "responses", status: "active" }]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_api_model_id: "pm-1", provider_id: "openai", api_model_id: "gpt-test", model_id: "openai/gpt-test", is_active_gateway: true, effective_to: "2020-01-01T00:00:00Z" }]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_id: "openai/gpt-test", name: "GPT Test", status: "Active", organisation_id: "openai", hidden: false }]), { status: 200 });
			if (url.includes("v2_providers")) return new Response(JSON.stringify([{ api_provider_id: "openai", api_provider_name: "OpenAI" }]), { status: 200 });
			if (url.includes("v2_labs")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI" }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const available = await app.request("https://phaseo.app/api/_web/gateway/models?available_only=true", {}, env);
		const all = await app.request("https://phaseo.app/api/_web/gateway/models?available_only=false", {}, env);
		expect(available.status).toBe(200);
		expect(all.status).toBe(200);
		await expect(available.json()).resolves.toEqual({ models: [] });
		await expect(all.json()).resolves.toMatchObject({ models: [{ modelId: "gpt-test", isAvailable: false }] });
	});

	it("chunks model metadata lookups to keep Supabase URLs bounded", async () => {
		const providerModels = Array.from({ length: 201 }, (_, index) => ({
			provider_api_model_id: `pm-${index}`,
			provider_id: "openai",
			api_model_id: `gpt-test-${index}`,
			model_id: `openai/gpt-test-${index}`,
			is_active_gateway: true,
		}));
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_route_capabilities")) {
				return new Response(JSON.stringify(providerModels.map((row) => ({
					provider_api_model_id: row.provider_api_model_id,
					capability_id: "responses",
					status: "active",
				}))), { status: 200 });
			}
			if (url.includes("v2_model_provider_routes")) {
				return new Response(JSON.stringify(providerModels), { status: 200 });
			}
			if (url.includes("v2_providers")) {
				return new Response(JSON.stringify([{ api_provider_id: "openai", api_provider_name: "OpenAI" }]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request("https://phaseo.app/api/_web/gateway/models", {}, env);
		expect(response.status).toBe(200);
		const modelRequests = fetchMock.mock.calls.filter(([input]) => String(input).includes("/v2_models?"));
		expect(modelRequests).toHaveLength(2);
	});

	it("builds the gateway model list once per catalogue revision for every ids filter", async () => {
		const store = new Map<string, string>();
		vi.stubGlobal("caches", { default: {
			match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
			put: async (key: string, response: Response) => { store.set(key, await response.text()); },
		} });
		let revision = "7";
		let routeReads = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/gateway_catalogue_revision")) return Response.json(revision);
			if (url.includes("v2_model_provider_routes")) {
				routeReads += 1;
				return Response.json(["a", "b"].map((name) => ({ provider_api_model_id: `pm-${name}`, provider_id: "acme", api_model_id: `lab/${name}`, model_id: `lab/${name}`, is_active_gateway: true })));
			}
			if (url.includes("v2_route_capabilities")) return Response.json(["a", "b"].map((name) => ({ provider_api_model_id: `pm-${name}`, capability_id: "text.generate", status: "active" })));
			if (url.includes("v2_providers")) return Response.json([{ api_provider_id: "acme", api_provider_name: "Acme" }]);
			if (url.includes("v2_labs")) return Response.json([{ lab_slug: "lab", name: "Lab" }]);
			if (url.includes("v2_models")) return Response.json(["a", "b"].map((name) => ({ model_id: `lab/${name}`, name, status: "active", organisation_id: "lab" })));
			return Response.json([]);
		}));
		const ids = async (query: string) => {
			const response = await app.request(`https://phaseo.app/api/_web/gateway/models?${query}`, {}, env);
			expect(response.status).toBe(200);
			return ((await response.json()) as { models: Array<{ modelId: string }> }).models.map((model) => model.modelId);
		};

		expect(await ids("ids=lab/a")).toEqual(["lab/a"]);
		expect(await ids("ids=lab/b")).toEqual(["lab/b"]);
		expect(await ids("ids=lab/a,lab/b")).toEqual(["lab/a", "lab/b"]);
		expect(routeReads).toBe(1);

		revision = "8";
		store.delete("https://web-api.internal/shared-payload/catalogue-revision/v1");
		expect(await ids("ids=lab/a")).toEqual(["lab/a"]);
		expect(routeReads).toBe(2);
	});

	it("reads lab names live, since lab edits do not move the catalogue revision", async () => {
		const store = new Map<string, string>();
		vi.stubGlobal("caches", { default: {
			match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
			put: async (key: string, response: Response) => { store.set(key, await response.text()); },
		} });
		let labName = "Lab";
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/gateway_catalogue_revision")) return Response.json("7");
			if (url.includes("v2_model_provider_routes")) return Response.json([{ provider_api_model_id: "pm-a", provider_id: "acme", api_model_id: "lab/a", model_id: "lab/a", is_active_gateway: true }]);
			if (url.includes("v2_route_capabilities")) return Response.json([{ provider_api_model_id: "pm-a", capability_id: "text.generate", status: "active" }]);
			if (url.includes("v2_labs")) return Response.json([{ lab_slug: "lab", name: labName }]);
			if (url.includes("v2_models")) return Response.json([{ model_id: "lab/a", name: "A", status: "active", organisation_id: "lab" }]);
			return Response.json([]);
		}));
		const organisation = async () => ((await (await app.request("https://phaseo.app/api/_web/gateway/models", {}, env)).json()) as { models: Array<{ organisationName: string }> }).models[0].organisationName;

		expect(await organisation()).toBe("Lab");
		labName = "Lab Renamed";
		expect(await organisation()).toBe("Lab Renamed");
	});
});
