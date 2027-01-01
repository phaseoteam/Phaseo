import { resolvePublicModelId } from "@/models/public-visibility";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
import { MODEL_NOT_FOUND_EDGE_TTL_SECONDS } from "@/routes/public/models";

const env = {
	ENV: "development" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

type ModelRow = { model_slug: string; hidden: boolean; status: string };
type AliasRow = { alias_slug: string; model_slug: string; enabled: boolean };

const MODELS: ModelRow[] = [
	{ model_slug: "google/gemini-nano-banana-3", hidden: true, status: "active" },
	{ model_slug: "anthropic/claude-opus-5.6", hidden: true, status: "draft" },
	{ model_slug: "acme/disabled-model", hidden: false, status: "disabled" },
	{ model_slug: "acme/public-model", hidden: false, status: "active" },
];

const ALIASES: AliasRow[] = [
	{ alias_slug: "google/nano-banana-3", model_slug: "google/gemini-nano-banana-3", enabled: true },
	{ alias_slug: "acme/public-latest", model_slug: "acme/public-model", enabled: true },
	{ alias_slug: "acme/old-alias", model_slug: "acme/public-model", enabled: false },
];

const PRICING_ROWS = [
	{ provider: { api_provider_id: "acme-cloud", status: "active" }, provider_models: [{ is_active_gateway: true }], pricing_rules: [{ id: "acme-input" }] },
];

function eqParam(url: URL, name: string): string | null {
	const value = url.searchParams.get(name);
	return value?.startsWith("eq.") ? value.slice(3) : null;
}

/** A PostgREST stand-in: the visibility tables answer from the fixtures, every data source returns rows. */
function fakeDatabase() {
	return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const path = url.pathname;
		if (path.endsWith("/rpc/resolve_visible_model")) {
			const { p_slug } = JSON.parse(String(init?.body));
			const id = ALIASES.find(a => a.enabled && a.alias_slug === p_slug)?.model_slug ?? p_slug;
			return Response.json(MODELS.find(m => m.model_slug === id && !m.hidden && m.status !== "disabled")?.model_slug ?? null);
		}
		if (path.endsWith("/v2_model_aliases") && url.searchParams.has("alias_slug")) {
			const slug = eqParam(url, "alias_slug");
			const enabled = eqParam(url, "enabled");
			return Response.json(ALIASES.filter((row) => row.alias_slug === slug && (enabled == null || String(row.enabled) === enabled)).map(({ model_slug }) => ({ model_slug })));
		}
		if (path.endsWith("/v2_models") && url.searchParams.has("model_slug")) {
			const slug = eqParam(url, "model_slug");
			return Response.json(MODELS.filter((row) => row.model_slug === slug));
		}
		if (path.endsWith("/rpc/get_v2_model_pricing")) return Response.json(PRICING_ROWS);
		return Response.json([]);
	});
}

function dataRequests(fetchMock: ReturnType<typeof fakeDatabase>) {
	return fetchMock.mock.calls
		.map(([input]) => new URL(String(input)))
		.filter((url) => !(url.pathname.endsWith("/rpc/resolve_visible_model") || url.pathname.endsWith("/v2_model_aliases") || (url.pathname.endsWith("/v2_models") && url.searchParams.get("select") === "model_slug,hidden,status")))
		.map((url) => url.pathname);
}

it("shares only overlapping visibility reads and observes a subsequent withdrawal", async () => {
	const fetchMock = vi.fn().mockResolvedValueOnce(Response.json("acme/model")).mockResolvedValueOnce(Response.json(null));
	vi.stubGlobal("fetch", fetchMock);
	const read = () => resolvePublicModelId(env, "Acme/Model");
	expect(await Promise.all([read(), read()])).toEqual(["acme/model", "acme/model"]);
	expect(await read()).toBeNull();
	expect(fetchMock).toHaveBeenCalledTimes(2);
	vi.unstubAllGlobals();
});

const SECTIONS = [
	"pricing",
	"pricing?shape=source",
	"pricing?include_external=true",
	"pricing-history",
	"effective-pricing-daily",
	"usage-daily",
	"performance",
	"performance/colos",
	"provider-health?provider_ids=acme-cloud",
	"realtime",
	"token-trajectory",
	"availability",
	"benchmarks",
	"benchmark-profile",
	"timeline",
	"subscription-plans",
	"gateway-metadata",
	"gateway-metadata-source",
	"apps",
];

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("public model sections hide unlaunched models", () => {
	it.each(SECTIONS)("returns a briefly cached 404 for a hidden model: %s", async (section) => {
		const fetchMock = fakeDatabase();
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request(`https://phaseo.app/api/_web/models/google%2Fgemini-nano-banana-3/${section}`, {}, env);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "model_not_found" });
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(`public, max-age=${MODEL_NOT_FOUND_EDGE_TTL_SECONDS}`);
		expect(response.headers.get("cache-control")).toBe("public, max-age=0");
		expect(response.headers.get("cache-tag")).toContain("web-api-models");
		expect(response.headers.get("cache-tag")).toContain("web-api-model-google2Fgemini-nano-banana-3");
		// Nothing about the model is read once it is known to be hidden.
		expect(dataRequests(fetchMock)).toEqual([]);
	});

	it.each([
		["a hidden draft model", "anthropic%2Fclaude-opus-5.6"],
		["a disabled model", "acme%2Fdisabled-model"],
		["an alias to a hidden model", "google%2Fnano-banana-3"],
		["a disabled alias", "acme%2Fold-alias"],
		["an unknown model", "acme%2Fnot-a-model"],
	])("returns 404 on pricing for %s", async (_label, modelId) => {
		const fetchMock = fakeDatabase();
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request(`https://phaseo.app/api/_web/models/${modelId}/pricing`, {}, env);
		expect(response.status).toBe(404);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/rpc/get_v2_model_pricing"))).toBe(false);
	});

	it("returns 404 on provider routing health for a hidden model", async () => {
		vi.stubGlobal("fetch", fakeDatabase());
		const response = await app.request("https://phaseo.app/api/_web/models/provider-routing-health?provider_ids=acme-cloud&model_id=google%2Fgemini-nano-banana-3", {}, env);
		expect(response.status).toBe(404);
	});

	it.each([
		["a visible model", "acme%2Fpublic-model"],
		["an enabled alias to a visible model", "acme%2Fpublic-latest"],
	])("serves pricing unchanged for %s", async (_label, modelId) => {
		vi.stubGlobal("fetch", fakeDatabase());
		const response = await app.request(`https://phaseo.app/api/_web/models/${modelId}/pricing`, {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-tag")).toContain("web-api-model-pricing");
		expect(await response.json()).toEqual({ modelId: decodeURIComponent(modelId), providers: PRICING_ROWS });
	});

	it.each(SECTIONS)("does not 404 a visible model: %s", async (section) => {
		vi.stubGlobal("fetch", fakeDatabase());
		const response = await app.request(`https://phaseo.app/api/_web/models/acme%2Fpublic-model/${section}`, {}, env);
		expect(response.status).not.toBe(404);
	});

	it("keeps the free router public without a visibility lookup", async () => {
		const fetchMock = fakeDatabase();
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("https://phaseo.app/api/_web/models/phaseo%2Ffree/pricing", {}, env);
		expect(response.status).toBe(200);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/v2_models?"))).toBe(false);
	});

	it("leaves hidden models' prices out of the catalogue pricing rules", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/v2_pricing_skus")) return Response.json([
				{ sku_id: "public-sku", provider_model_id: "pm-public", service_tier_slug: "standard", effective_from: null, effective_to: null, description: null },
				{ sku_id: "hidden-sku", provider_model_id: "pm-hidden", service_tier_slug: "standard", effective_from: null, effective_to: null, description: null },
			]);
			if (url.pathname.endsWith("/v2_pricing_sku_meters")) return Response.json([
				{ sku_id: "public-sku", meter_key: "input_text_tokens", unit: "token", unit_quantity: 1_000_000, price_nanos: 1_000_000_000 },
				{ sku_id: "hidden-sku", meter_key: "input_text_tokens", unit: "token", unit_quantity: 1_000_000, price_nanos: 2_000_000_000 },
			]);
			if (url.pathname.endsWith("/v2_model_provider_routes")) return Response.json([
				{ provider_model_id: "pm-public", provider_slug: "acme-cloud", model_slug: "acme/public-model", provider_model_slug: "public", is_stealth: false },
				{ provider_model_id: "pm-hidden", provider_slug: "google", model_slug: "google/gemini-nano-banana-3", provider_model_slug: "nb3", is_stealth: false },
			]);
			if (url.pathname.endsWith("/v2_models")) {
				expect(url.searchParams.get("or")).toBe("(hidden.eq.true,status.eq.disabled)");
				return Response.json(MODELS.filter((row) => row.hidden || row.status === "disabled").map(({ model_slug }) => ({ model_slug })));
			}
			return Response.json([]);
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/catalog-pricing-rules", {}, env);
		expect(response.status).toBe(200);
		const { rules } = await response.json() as { rules: Array<{ model_key: string }> };
		expect(rules.map((rule) => rule.model_key)).toEqual(["acme-cloud:acme/public-model"]);
	});
});
