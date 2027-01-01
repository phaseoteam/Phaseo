import { afterEach, expect, it, vi } from "vitest";
import { capabilityIndexes } from "@/benchmarks/capabilityIndexes";
import { loadBenchmarkRankings } from "./rankings";

afterEach(() => vi.unstubAllGlobals());

it("lists scored capability boards independently without mixing them into intelligence value", async () => {
	const ids = capabilityIndexes.map(({ id }) => id);
	vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
		const url = new URL(String(input));
		if (url.pathname.endsWith("/v2_models")) return Response.json([{ model_slug: "lab/model", name: "Model", lab_slug: "lab" }]);
		for (const id of ids) expect(url.searchParams.get("benchmark_id")).toContain(id);
		if (url.pathname.endsWith("/v2_benchmarks")) return Response.json(ids.map(benchmark_id => ({ benchmark_id, name: benchmark_id, ascending_order: true })));
		return Response.json(ids.slice(0, -1).flatMap(benchmark_id => [0, 45].map(score_numeric => ({
			benchmark_id, model_slug: "lab/model", score_numeric, variant: score_numeric ? "high" : "low", other_info: null,
		}))));
	}));
	const result = await loadBenchmarkRankings({ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" });
	expect(result.benchmarks.map(board => board.benchmark_id)).toEqual(ids.slice(0, -1));
	expect(result.benchmarks[0].entries).toMatchObject([{ score: 45, rank: 1, configurations: [{ score: 45 }, { score: 0 }] }]);
	expect(result.intelligence_value.entries).toEqual([]);
});
