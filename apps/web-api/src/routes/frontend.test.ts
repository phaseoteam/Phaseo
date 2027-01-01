import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";

const env = {
	ENV: "development" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("frontend search route", () => {
	it("serves the database-composed index with a short edge cache and no browser cache", async () => {
		const payload = {
			m: [["openai/gpt-test", "GPT Test", "OpenAI", "/models/openai/gpt-test", "openai", "July 2026"]],
			o: [["openai", "OpenAI", null, "/organisations/openai", "openai"]],
			b: [],
			bp: [],
			p: [["mistral-eu", "Mistral (EU)", null, "/api-providers/mistral-eu", "mistral"]],
			s: [],
			c: [],
		};
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			let value: unknown[];
			if (url.includes("v2_models")) value = [{ model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai", released_at: "2026-07-01", lab: { name: "OpenAI" } }];
			else if (url.includes("v2_labs")) value = [{ lab_slug: "openai", name: "OpenAI" }];
			else if (url.includes("v2_providers")) value = [{
				provider_slug: "mistral-eu",
				provider_family_slug: "mistral",
				name: "Mistral",
				offer_label: "EU",
				offer_scope: "regional",
			}];
			else value = [];
			return new Response(JSON.stringify(value), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/search",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(5);
		const requestedUrls = fetchMock.mock.calls.map(([input]) => String(input));
		expect(requestedUrls.find((url) => url.includes("/v2_labs?"))).toContain(
			"status=neq.disabled",
		);
		expect(requestedUrls.find((url) => url.includes("v2_providers"))).toContain(
			"provider_family_slug",
		);
		expect(response.headers.get("cache-control")).toBe(
			"public, max-age=0",
		);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(
			"public, max-age=120, stale-while-revalidate=300",
		);
		expect(response.headers.get("cache-tag")).toBe("web-api-search");
		await expect(response.json()).resolves.toEqual(payload);
	});

	it("tags each board with its source's publisher and lists publishers with matched results", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			let value: unknown[] = [];
			if (url.includes("v2_benchmark_sources")) value = [
				{ source_id: "vals", name: "Vals AI leaderboards", publisher: "Vals AI", last_matched_count: 120 },
				{ source_id: "vals-finance", name: "Vals AI Finance Agent v2", publisher: "Vals AI", last_matched_count: 30 },
				{ source_id: "simplebench", name: "SimpleBench", publisher: null, last_matched_count: 12 },
				{ source_id: "broken", name: "Broken board", publisher: "Never Matched", last_matched_count: null },
			];
			else if (url.includes("v2_benchmarks")) value = [
				{ benchmark_id: "vals-index", name: "Vals Index", total_models: 38, source_id: "vals" },
				{ benchmark_id: "gpqa", name: "GPQA", total_models: 90, source_id: null },
			];
			return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
		}));

		const response = await app.request("https://phaseo.app/api/_web/search", {}, env);
		const body = await response.json() as { b: unknown[]; bp: string[] };

		expect(body.b).toEqual([
			["gpqa", "GPQA", "90 models", "/benchmarks/gpqa", null, 90],
			["vals-index", "Vals Index", "38 models", "/benchmarks/vals-index", "Vals AI", 38],
		]);
		expect(body.bp).toEqual(["SimpleBench", "Vals AI"]);
	});
});
