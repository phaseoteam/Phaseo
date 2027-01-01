import { afterEach, describe, expect, it, vi } from "vitest";
import { publicRankingsRouter } from "./rankings";

const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };
afterEach(() => vi.unstubAllGlobals());

describe("ranking model metadata", () => {
	it("reuses a visible model for a provider ID even when a catalogue alias also matches", async () => {
		const fetchMock = vi.fn(async (input: string | URL | Request) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/v2_models")) return Response.json([{ model_slug: "direct", name: "Visible" }]);
			if (url.searchParams.has("provider_model_id")) return Response.json([{ provider_model_id: "alias", model_slug: "direct" }]);
			if (url.pathname.endsWith("/v2_model_aliases")) return Response.json([{ alias_slug: "alias", model_slug: "other" }]);
			return Response.json([]);
		});
		vi.stubGlobal("fetch", fetchMock);
		const response = await publicRankingsRouter.request("/rankings/model-meta?ids=direct,alias", {}, env);
		expect(response.status).toBe(200);
		const expected = { model_id: "direct", name: "Visible" };
		await expect(response.json()).resolves.toMatchObject({ models: { direct: expected, alias: expected } });
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	it("fetches only missing canonical models and never follows an alias to expose hidden metadata", async () => {
		const reads: URL[] = [];
		vi.stubGlobal("fetch", async (input: string | URL | Request) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/v2_models")) {
				reads.push(url);
				return Response.json(reads.length === 1
					? [{ model_slug: "direct", name: "Visible" }]
					: [{ model_slug: "other", name: "Other" }]);
			}
			if (url.pathname.endsWith("/v2_model_aliases")) return Response.json([
				{ alias_slug: "alias", model_slug: "direct" },
				{ alias_slug: "second", model_slug: "other" },
				{ alias_slug: "chain", model_slug: "alias" },
			]);
			return Response.json([]);
		});
		const response = await publicRankingsRouter.request("/rankings/model-meta?ids=direct,alias,second,chain", {}, env);
		expect(response.status).toBe(200);
		expect(reads).toHaveLength(2);
		expect(reads[1].searchParams.get("model_slug")).toBe("in.(other,alias)");
		expect(reads[1].searchParams.get("hidden")).toBe("eq.false");
		await expect(response.json()).resolves.toMatchObject({ models: {
			alias: { model_id: "direct", name: "Visible" },
			second: { model_id: "other", name: "Other" },
			chain: { model_id: "alias", name: null },
		} });
	});
});
