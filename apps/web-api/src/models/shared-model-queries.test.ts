import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
import { sharedModelPricingRows, sharedProviderAttemptHealthRows, sharedStealthProviderIds } from "@/models/shared-model-queries";

const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };
afterEach(() => vi.unstubAllGlobals());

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
			expect(String(input)).toContain("/rpc/get_v2_model_pricing");
			bodies.push(String(init?.body ?? ""));
			return Response.json([{ provider: { api_provider_id: "acme" }, pricing_rules: [] }]);
		}));

		// /pricing and /pricing?shape=source ask for the same rows; gateway metadata asks for the standard tier.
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
		const fetchMock = vi.fn(async () => Response.json([]));
		vi.stubGlobal("fetch", fetchMock);
		expect((await app.request("https://phaseo.app/api/_web/models/lab%2Fmodel/pricing", {}, env)).status).toBe(200);
		expect((await app.request("https://phaseo.app/api/_web/models/lab%2Fmodel/pricing?shape=source", {}, env)).status).toBe(200);
		expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/rpc/get_v2_model_pricing"))).toHaveLength(1);
	});
});
