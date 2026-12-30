import { cacheMetrics } from "@/cache/metrics";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
import { sharedCatalogueRevision, sharedModelPricingRows, sharedProviderAttemptHealthRows, sharedStealthProviderIds } from "@/models/shared-model-queries";

// The model sections here are for a public model; models.visibility.test.ts covers the guard.
vi.mock("@/models/public-visibility", () => ({
	FREE_ROUTER_MODEL_ID: "phaseo/free",
	resolvePublicModelId: async (_env: unknown, modelId: string) => modelId,
}));

const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };
afterEach(() => vi.unstubAllGlobals());

const DIGEST_A = "a".repeat(32);
const DIGEST_B = "b".repeat(32);

function fakeColoCache() {
	const store = new Map<string, string>();
	vi.stubGlobal("caches", { default: {
		match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
		put: async (key: string, response: Response) => { store.set(key, await response.text()); },
	} });
	return store;
}

describe("shared model page queries", () => {
	it("reads each model's pricing once per region and tier across sections", async () => {
		fakeColoCache();
		const bodies: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes("/rpc/get_public_read_revision")) return Response.json(DIGEST_A);
			expect(String(input)).toContain("/rpc/get_v2_model_pricing");
			bodies.push(String(init?.body ?? ""));
			return Response.json([{ provider: { api_provider_id: "acme" }, pricing_rules: [] }]);
		}));

		// /pricing and /pricing?shape=source ask for the same rows; explicit tier filters still have their own keys.
		await sharedModelPricingRows(env, "lab/model", null, null);
		await sharedModelPricingRows(env, "lab/model", null, null);
		await sharedModelPricingRows(env, "lab/model", null, "standard");
		await sharedModelPricingRows(env, "lab/model", null, "standard");
		await sharedModelPricingRows(env, "lab/other", null, null);

		expect(bodies).toHaveLength(3);
		expect(bodies.map((body) => JSON.parse(body))).toEqual([
			{ p_model_slug: "lab/model", p_region: null, p_service_tier: null },
			{ p_model_slug: "lab/model", p_region: null, p_service_tier: "standard" },
			{ p_model_slug: "lab/other", p_region: null, p_service_tier: null },
		]);
	});

	it("shares stealth providers and attempt health, and never caches a failure", async () => {
		fakeColoCache();
		let attemptHealthCalls = 0;
		let stealthCalls = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/gateway_catalogue_revision")) return Response.json("7");
			if (url.includes("/v2_model_provider_routes")) {
				stealthCalls += 1;
				return Response.json([{ provider_slug: "hidden" }, { provider_slug: "hidden" }]);
			}
			attemptHealthCalls += 1;
			return attemptHealthCalls === 1
				? Response.json({ message: "temporarily unavailable" }, { status: 500 })
				: Response.json([{ provider_id: "acme" }]);
		}));

		expect([...await sharedStealthProviderIds(env, "lab/model")]).toEqual(["hidden"]);
		expect([...await sharedStealthProviderIds(env, "lab/model")]).toEqual(["hidden"]);
		expect(stealthCalls).toBe(1);

		await expect(sharedProviderAttemptHealthRows(env, "lab/model", 3)).rejects.toMatchObject({ message: "temporarily unavailable" });
		await expect(sharedProviderAttemptHealthRows(env, "lab/model", 3)).resolves.toEqual([{ provider_id: "acme" }]);
		await expect(sharedProviderAttemptHealthRows(env, "lab/model", 3)).resolves.toEqual([{ provider_id: "acme" }]);
		expect(attemptHealthCalls).toBe(2);
	});

	it("serves the pricing section and its source shape from one pricing read", async () => {
		fakeColoCache();
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).includes("/rpc/get_public_read_revision")
			? Response.json(DIGEST_A)
			: Response.json([]));
		vi.stubGlobal("fetch", fetchMock);
		expect((await app.request("https://phaseo.app/api/_web/models/lab%2Fmodel/pricing", {}, env)).status).toBe(200);
		expect((await app.request("https://phaseo.app/api/_web/models/lab%2Fmodel/pricing?shape=source", {}, env)).status).toBe(200);
		expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/rpc/get_v2_model_pricing"))).toHaveLength(1);
	});
	it("keeps a pricing read until its content digest changes", async () => {
		const store = fakeColoCache();
		let digest = DIGEST_A;
		let pricingReads = 0;
		const digestBodies: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes("/rpc/get_public_read_revision")) {
				digestBodies.push(String(init?.body ?? ""));
				return Response.json(digest);
			}
			pricingReads += 1;
			return Response.json([{ provider: { api_provider_id: "acme" }, pricing_rules: [], read: pricingReads }]);
		}));

		expect(await sharedModelPricingRows(env, "lab/model", null, null)).toEqual([expect.objectContaining({ read: 1 })]);
		expect(await sharedModelPricingRows(env, "lab/model", null, null)).toEqual([expect.objectContaining({ read: 1 })]);
		expect(pricingReads).toBe(1);
		expect(JSON.parse(digestBodies[0])).toEqual({
			p_kind: "pricing", p_model_slug: "lab/model",
		});
		expect([...store.keys()].some((key) => key.includes(`/digest-payload/v3/model_pricing/`) && JSON.parse(store.get(key)!).revision === DIGEST_A)).toBe(true);

		// The digest is reused for a minute; once it expires, a changed digest reads fresh rows.
		digest = DIGEST_B;
		for (const key of [...store.keys()].filter((key) => key.includes("/payload-digest/v3/"))) store.delete(key);
		expect(await sharedModelPricingRows(env, "lab/model", null, null)).toEqual([expect.objectContaining({ read: 2 })]);
		expect(pricingReads).toBe(2);
	});

	it("counts cold reads, hits and changed revisions separately per model", async () => {
		const store = fakeColoCache();
		const counters = {};
		let first = DIGEST_A;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			if (String(input).includes("get_public_read_revision")) {
				return Response.json(body.p_model_slug === "lab/a" ? first : DIGEST_A);
			}
			return Response.json([]);
		}));
		await cacheMetrics.run(counters, async () => {
			for (const slug of ["lab/a", "lab/b"]) await sharedModelPricingRows(env, slug, null, null);
			first = DIGEST_B;
			for (const key of store.keys()) if (key.includes("/payload-digest/")) store.delete(key);
			for (const slug of ["lab/a", "lab/b"]) await sharedModelPricingRows(env, slug, null, null);
		});
		expect(counters).toEqual({ cache_miss: 3, cache_hit: 1, cache_invalidated: 1 });
	});

	it("serves but does not store a payload whose digest moved during the download", async () => {
		const store = fakeColoCache();
		let digestReads = 0;
		let pricingReads = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("/rpc/get_public_read_revision")) {
				digestReads += 1;
				return Response.json(digestReads === 1 ? DIGEST_A : DIGEST_B);
			}
			pricingReads += 1;
			return Response.json([{ read: pricingReads }]);
		}));

		expect(await sharedModelPricingRows(env, "lab/model", null, null)).toEqual([{ read: 1 }]);
		expect([...store.keys()].some((key) => key.includes("/digest-payload/"))).toBe(false);
	});

	it("shares pricing for a minute when the digest cannot be read", async () => {
		const store = fakeColoCache();
		let pricingReads = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("/rpc/get_public_read_revision")) return Response.json({ message: "down" }, { status: 500 });
			pricingReads += 1;
			return Response.json([]);
		}));

		await sharedModelPricingRows(env, "lab/model", null, null);
		await sharedModelPricingRows(env, "lab/model", null, null);
		expect(pricingReads).toBe(1);
		expect([...store.keys()].some((key) => key.includes("/digest-fallback/v1/model_pricing/"))).toBe(true);
		expect([...store.keys()].some((key) => key.includes("/digest-payload/"))).toBe(false);
	});

	it("keeps stealth routes until the catalogue revision moves", async () => {
		const store = fakeColoCache();
		let revision = "7";
		let routeReads = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("/rpc/gateway_catalogue_revision")) return Response.json(revision);
			routeReads += 1;
			return Response.json([{ provider_slug: "hidden" }]);
		}));

		await sharedStealthProviderIds(env, "lab/model");
		await sharedStealthProviderIds(env, "lab/model");
		expect(routeReads).toBe(1);
		expect([...store.keys()].some((key) => key.includes("/model-query/v2/7/stealth-providers/"))).toBe(true);

		revision = "8";
		store.delete("https://web-api.internal/shared-payload/catalogue-revision/v1");
		await sharedStealthProviderIds(env, "lab/model");
		expect(routeReads).toBe(2);
		expect(await sharedCatalogueRevision(env)).toBe("8");
	});
});
