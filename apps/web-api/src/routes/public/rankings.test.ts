import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "key" };
afterEach(() => vi.unstubAllGlobals());

describe("public rankings routes", () => {
	it.each(["text_tokens", "image_outputs", "image_inputs", "embedding_tokens", "rerank_quad_tokens", "audio_tokens", "audio_seconds", "speech_seconds", "transcription_seconds", "video_seconds", "video_tokens", "cached_tokens", "decision_tokens"])("reads %s from modality rollups", async (metric) => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([{ model_id: "test", tokens: 2.75 }])));
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request(`https://phaseo.app/api/_web/rankings/modality-timeseries?metric=${metric}`, {}, env);
		expect(response.status).toBe(200);
		expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain(`"p_metric":"${metric}"`);
		await expect(response.json()).resolves.toMatchObject({ data: [{ tokens: 2.75 }] });
	});

	it("defaults to a supported metric and rejects unknown metrics before querying", async () => {
		const fetchMock = vi.fn(async () => new Response("[]"));
		vi.stubGlobal("fetch", fetchMock);
		expect((await app.request("https://phaseo.app/api/_web/rankings/modality-timeseries", {}, env)).status).toBe(200);
		expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"p_metric":"text_tokens"');
		expect((await app.request("https://phaseo.app/api/_web/rankings/modality-timeseries?metric=unknown", {}, env)).status).toBe(400);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("keeps failed RPCs distinct from empty successful aggregates", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "unavailable" }), { status: 400 })));
		const response = await app.request("https://phaseo.app/api/_web/rankings/modality-timeseries?metric=speech_seconds", {}, env);
		expect(response.status).toBe(503);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
	});

	it("passes URL parameters to the aggregate RPC and applies volatile caching", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([{ model_id: "openai/gpt-test", tokens: 10 }]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("https://phaseo.app/api/_web/rankings/timeseries?time_range=month&bucket_size=day&top_n=4", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("get_public_usage_timeseries");
		expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"p_time_range":"month"');
		await expect(response.json()).resolves.toEqual({ data: [{ model_id: "openai/gpt-test", tokens: 10 }] });
	});

	it("returns a compact cached benchmark leaderboard with model metadata", async () => {
		const fetchMock = vi.fn(async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("v2_benchmarks")) {
				return new Response(JSON.stringify([{
					benchmark_id: "aa-intelligence-index-v4",
					name: "Artificial Analysis Intelligence Index v4.1",
					category: "general",
					ascending_order: true,
					benchmark_type: "numerical",
					total_models: 2,
				}]), { status: 200 });
			}
			if (url.includes("v2_benchmark_results")) {
				return new Response(JSON.stringify([
					{ benchmark_id: "aa-intelligence-index-v4", model_slug: "openai/gpt-test", score_numeric: 58, rank: 2 },
					{ benchmark_id: "aa-intelligence-index-v4", model_slug: "anthropic/claude-test", score_numeric: 61, rank: 1 },
				]), { status: 200 });
			}
			if (url.includes("v2_models")) {
				return new Response(JSON.stringify([
					{ model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai", lab: { name: "OpenAI" } },
					{ model_slug: "anthropic/claude-test", name: "Claude Test", lab_slug: "anthropic", lab: { name: "Anthropic" } },
				]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request("https://phaseo.app/api/_web/rankings/benchmarks", {}, env);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		await expect(response.json()).resolves.toMatchObject({
			benchmarks: [{
				benchmark_id: "aa-intelligence-index-v4",
				entries: [
					{ model_id: "anthropic/claude-test", model_name: "Claude Test", rank: 1 },
					{ model_id: "openai/gpt-test", model_name: "GPT Test", rank: 2 },
				],
			}],
		});
	});

	it("serves one model's place on the benchmark leaderboards", async () => {
		const fetchMock = vi.fn(async (input: string | URL | Request) => {
			const url = decodeURIComponent(String(input));
			const epoch = url.includes("epoch-capabilities-index");
			if (url.includes("/v2_benchmarks?")) {
				return Response.json(epoch
					? [{ benchmark_id: "epoch-capabilities-index", name: "Epoch Capabilities Index", category: "general", ascending_order: true, total_models: 3, benchmark_type: "numerical" }]
					: [{ benchmark_id: "aa-intelligence-index-v4", name: "Artificial Analysis Intelligence Index", category: "general", ascending_order: true, benchmark_type: "numerical", total_models: 3 }]);
			}
			if (url.includes("/v2_benchmark_results?")) {
				return Response.json(epoch
					? [
						{ model_slug: "anthropic/claude-test", score: "150.5", rank: 1, other_info: null },
						{ model_slug: "hidden/model", score: "149", rank: 2, other_info: null },
						{ model_slug: "openai/gpt-test", score: "140", rank: 3, other_info: "Benchmark: ECI" },
						{ model_slug: "google/unscored", score: null, rank: null, other_info: null },
					]
					: [
						{ benchmark_id: "aa-intelligence-index-v4", model_slug: "openai/gpt-test", score_numeric: 58, other_info: "Intelligence Index v4.1", variant: "high" },
						{ benchmark_id: "aa-intelligence-index-v4", model_slug: "openai/gpt-test", score_numeric: 51, other_info: "Intelligence Index v4.1", variant: "low" },
						{ benchmark_id: "aa-intelligence-index-v4", model_slug: "anthropic/claude-test", score_numeric: 61, other_info: "Intelligence Index v4.1", variant: null },
						{ benchmark_id: "aa-intelligence-index-v4", model_slug: "google/gemini-test", score_numeric: 55, other_info: "Intelligence Index v4.1", variant: null },
					]);
			}
			if (url.includes("/v2_models?")) {
				return Response.json(url.includes("released_at,hidden")
					? [
						{ model_slug: "anthropic/claude-test", name: "Claude Test", released_at: "2026-05-01", hidden: false, lab: { lab_slug: "anthropic", name: "Anthropic", metadata: { colour: "#d97757" } } },
						{ model_slug: "hidden/model", name: "Hidden", hidden: true, lab: null },
						{ model_slug: "openai/gpt-test", name: "GPT Test", released_at: "2026-06-01", hidden: false, lab: { lab_slug: "openai", name: "OpenAI", metadata: {} } },
						{ model_slug: "google/unscored", name: "Unscored", hidden: false, lab: null },
					]
					: [
						{ model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai", lab: { name: "OpenAI" } },
						{ model_slug: "anthropic/claude-test", name: "Claude Test", lab_slug: "anthropic", lab: { name: "Anthropic" } },
						{ model_slug: "google/gemini-test", name: "Gemini Test", lab_slug: "google", lab: { name: "Google" } },
					]);
			}
			return Response.json([]);
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request("https://phaseo.app/api/_web/rankings/benchmarks/openai%2Fgpt-test", {}, env);

		expect(response.status).toBe(200);
		// Benchmark-first order lets each page walk v2_benchmark_results_benchmark_result_scored_idx.
		const indexPages = fetchMock.mock.calls.map(([input]) => decodeURIComponent(String(input)))
			.filter((url) => url.includes("/v2_benchmark_results?") && url.includes("score_numeric=not.is.null"));
		expect(indexPages.length).toBeGreaterThan(0);
		for (const url of indexPages) expect(url).toContain("order=benchmark_id.asc,result_id.asc");
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		expect(response.headers.get("cache-tag")).toBe("web-api-ranking-metadata,web-api-benchmarks,web-api-model-benchmarks");
		await expect(response.json()).resolves.toEqual({
			model_id: "openai/gpt-test",
			artificial_analysis: {
				"aa-intelligence-index-v4": {
					lower_is_better: false,
					entries: [
						{ model_id: "openai/gpt-test", version: "4.1", scores: [58, 51] },
						{ model_id: null, version: "4.1", scores: [55, 61] },
					],
				},
			},
			epoch: {
				benchmark_id: "epoch-capabilities-index",
				name: "Epoch Capabilities Index",
				category: "general",
				benchmark_type: "numerical",
				lower_is_better: false,
				total_models: 3,
				entries: [
					{ model_id: "anthropic/claude-test", model_name: "Claude Test", organisation_id: "anthropic", organisation_name: "Anthropic", organisation_colour: "#d97757", release_date: "2026-05-01", score: 150.5, rank: 1, other_info: null, source_link: null, updated_at: null },
					{ model_id: "openai/gpt-test", model_name: "GPT Test", organisation_id: "openai", organisation_name: "OpenAI", organisation_colour: null, release_date: "2026-06-01", score: 140, rank: 3, other_info: "Benchmark: ECI", source_link: null, updated_at: null },
				],
			},
		});
		expect((await app.request("https://phaseo.app/api/_web/rankings/benchmarks/%20", {}, env)).status).toBe(400);
	});

	it("serves the observed context-length distribution through the cached web API", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([
			{
				bucket_key: "under_4k",
				bucket_label: "Under 4K",
				bucket_order: 1,
				requests: 240,
				share_percent: 80,
			},
		]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/rankings/context-lengths?days=45",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(
			"public, max-age=900, stale-while-revalidate=900, stale-if-error=3600",
		);
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
			"get_public_context_length_distribution",
		);
		expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"p_days":45');
		await expect(response.json()).resolves.toMatchObject({
			days: 45,
			data: [{ bucket_key: "under_4k", requests: 240 }],
		});
	});

	it("serves model return rankings with catalogue metadata and aggregate-only fields", async () => {
		const fetchMock = vi.fn(async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("get_public_model_retention_rankings")) return new Response(JSON.stringify([{
				model_id: "openai/gpt-test", retention_rate: 72.5, returning_workspace_weeks: 29,
				workspace_weeks: 40, unique_workspaces: 18, weeks_observed: 8,
				confidence_low: 57.2, confidence_high: 83.7, rank: 1,
			}]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{
				model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai", lab: { name: "OpenAI" },
			}]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("https://phaseo.app/api/_web/rankings/model-retention?weeks=8&limit=10&min_workspace_weeks=40&min_workspaces=8&min_weeks=3", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		const rpcCall = fetchMock.mock.calls.find(([input]) => String(input).includes("get_public_model_retention_rankings"));
		expect(String(rpcCall?.[1]?.body)).toContain('"p_weeks":8');
		expect(String(rpcCall?.[1]?.body)).toContain('"p_min_workspace_weeks":40');
	 expect(String(rpcCall?.[1]?.body)).toContain('"p_min_workspaces":20');
		await expect(response.json()).resolves.toMatchObject({
			data: [{ model_id: "openai/gpt-test", model_name: "GPT Test", organisation_id: "openai", retention_rate: 72.5 }],
			methodology: { cohortWeeks: 8, minimumWorkspaceWeeks: 40, minimumWorkspaces: 20, minimumWeeks: 3 },
		});
	});

	it("does not let public callers lower retention privacy floors", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/rankings/model-retention?min_workspace_weeks=1&min_workspaces=1&min_weeks=1",
			{},
			env,
		);

		expect(response.status).toBe(200);
		const rpcCall = fetchMock.mock.calls.find(([input]) => String(input).includes("get_public_model_retention_rankings"));
		const body = String(rpcCall?.[1]?.body);
		expect(body).toContain('"p_min_workspace_weeks":25');
		expect(body).toContain('"p_min_workspaces":20');
		expect(body).toContain('"p_min_weeks":2');
	});

	it("serves Fastest Models from its dedicated cached RPC", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([
			{ model_id: "openai/gpt-test", provider: "openai", median_throughput: 42 },
		]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/rankings/fastest-models?days=30&limit=20",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(
			"public, max-age=900, stale-while-revalidate=900, stale-if-error=3600",
		);
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("get_public_fastest_models");
		expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"p_days":30');
	});

	it("serves the Intelligence Index from its dedicated cached RPC", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([{
			benchmark_id: "aa-intelligence-index-v4",
			benchmark_name: "Artificial Analysis Intelligence Index v4.1.1",
			benchmark_type: "number",
			category: "general",
			model_id: "openai/gpt-test",
			model_name: "GPT Test",
			organisation_id: "openai",
			organisation_name: "OpenAI",
			score: 60,
			rank: 1,
			total_models: 261,
		}]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/rankings/intelligence-index?limit=20",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(
			"public, max-age=3600, stale-while-revalidate=86400",
		);
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("get_public_intelligence_index");
		await expect(response.json()).resolves.toMatchObject({
			benchmark: {
				total_models: 261,
				entries: [{ model_id: "openai/gpt-test", rank: 1 }],
			},
		});
	});

	it("requests exact country rows without the former Other threshold", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([
			{ country_code: "GB", requests: 75, workspace_count: 1 },
		]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/rankings/geography?days=30",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"p_min_requests":1');
		expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"p_min_workspaces":1');
		await expect(response.json()).resolves.toMatchObject({
			data: [{ country_code: "GB", requests: 75 }],
		});
	});
});

it("paginates AA results, excludes hidden and old-version scores, and ranks costs and ties correctly", async () => {
  const ids = ["aa-intelligence-index-v4", "aa-coding-index-v4", "aa-agentic-index-v4", "aa-intelligence-index-cost-v4"];
  const info = "Test configuration; Artificial Analysis ID source-test; Intelligence Index v4.3";
  const rows = [
    ...Array.from({length: 500}, (_, index) => ({ benchmark_id: ids[0], model_slug: `test/model-${index}`, score_numeric: index, other_info: info })),
    { benchmark_id: ids[0], model_slug: "test/last", score_numeric: 900, other_info: info, variant: "max", result_key: "last:max", updated_at: "2026-10-01T10:00:00Z" },
	{ benchmark_id: ids[0], model_slug: "test/last", score_numeric: 850, other_info: info, variant: "high", result_key: "last:high", updated_at: "2026-10-01T10:00:00Z" },
    { benchmark_id: ids[0], model_slug: "test/hidden", score_numeric: 1000, other_info: info },
    { benchmark_id: ids[0], model_slug: "test/old", score_numeric: 1200, other_info: "Intelligence Index v4.1.1" },
    { benchmark_id: ids[0], model_slug: "test/preview", score_numeric: 43.6, other_info: "Intelligence Index v4.3. Preview result." },
    { benchmark_id: ids[0], model_slug: "test/malformed", score_numeric: 1300, other_info: "Intelligence Index v4.3..2" },
    { benchmark_id: ids[0], model_slug: "test/manual", score_numeric: 53, other_info: "Artificial Analysis Intelligence Index v4.3.2; High reasoning" },
    { benchmark_id: ids[3], model_slug: "test/last", score_numeric: 10.25, other_info: info },
    { benchmark_id: ids[3], model_slug: "test/last", score_numeric: 900, other_info: info, variant: "max", updated_at: "2026-10-01T10:00:00Z" },
    { benchmark_id: ids[3], model_slug: "test/last", score_numeric: 85, other_info: info, variant: "high", updated_at: "2026-10-01T10:00:00Z" },
    { benchmark_id: ids[3], model_slug: "test/model-0", score_numeric: 0, other_info: info },
    { benchmark_id: ids[3], model_slug: "test/model-1", score_numeric: 0, other_info: info },
  ];
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/v2_benchmarks')) return new Response(JSON.stringify(ids.map((id, index) => ({ benchmark_id: id, name: id, ascending_order: index !== 3, benchmark_type: 'numerical' }))));
    if (url.pathname.endsWith('/v2_benchmark_results')) {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return new Response(JSON.stringify(rows.slice(offset, offset + 500)));
    }
    if (url.pathname.endsWith('/v2_models')) {
      expect(url.searchParams.get('hidden')).toBe('eq.false');
	  expect(url.searchParams.get('select')).toContain('release_date:released_at');
      const requested = url.searchParams.get('model_slug') ?? '';
	  return new Response(JSON.stringify([...new Set(rows.map(row=>row.model_slug))].filter(id=>id !== 'test/hidden' && requested.includes(id + ',') || id !== 'test/hidden' && requested.includes(id + ')')).map(id=>({ model_slug: id, name: id, lab_slug:'test', release_date:'2026-09-01', lab:{name:'Test',colour:'#123456'} }))));
    }
    return new Response('[]');
  });
  vi.stubGlobal('fetch', fetchMock);
  const response = await app.request('https://phaseo.app/api/_web/rankings/benchmarks', {}, env);
  expect(response.status).toBe(200);
  const { benchmarks, intelligence_value } = await response.json() as any;
  expect(intelligence_value.entries).toEqual([expect.objectContaining({ model_id: 'test/last', score: 0.1, intelligence_score: 850, evaluation_cost: 85 })]);
  expect(benchmarks).toHaveLength(4);
  expect(benchmarks[0].entries[0]).toMatchObject({ model_id:'test/last', score:900, rank:1, other_info:info });
	expect(benchmarks[0].entries[0]).toMatchObject({ organisation_colour:'#123456', release_date:'2026-09-01', configurations:[{variant:'max',score:900},{variant:'high',score:850}] });
  expect(benchmarks[0].entries.some((entry:any)=>['test/old','test/hidden','test/malformed','test/manual'].includes(entry.model_id))).toBe(false);
  expect(benchmarks[0].total_models).toBe(benchmarks[0].entries.length);
  expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
  expect(benchmarks[0].entries).toEqual(expect.arrayContaining([expect.objectContaining({ model_id: 'test/preview', score: 43.6 })]));
  expect(benchmarks[3].lower_is_better).toBe(true);
  expect(benchmarks[3].entries.map((entry:any)=>[entry.score,entry.rank])).toEqual([[0,1],[0,1],[10.25,3]]);
  expect(fetchMock.mock.calls.filter(([url])=>String(url).includes('/v2_benchmark_results'))).toHaveLength(2);
  expect(fetchMock.mock.calls.filter(([url])=>String(url).includes('/v2_models'))).toHaveLength(3);
});

it("lists the AA Progress Index after the four index metrics with every configuration", async () => {
  const ids = ["aa-intelligence-index-v5", "aa-coding-index-v4", "aa-agentic-index-v4", "aa-intelligence-index-cost-v5", "aa-progress-index-v1"];
  const rows = [
    { benchmark_id: ids[0], model_slug: "test/a", score_numeric: 58, other_info: "Artificial Analysis ID a; Intelligence Index v5.0", variant: "max" },
    { benchmark_id: ids[4], model_slug: "test/a", score_numeric: 350, other_info: "A (Max); Artificial Analysis ID a; Progress Index v1", variant: "max" },
    { benchmark_id: ids[4], model_slug: "test/a", score_numeric: 325, other_info: "A (Low); Artificial Analysis ID a-low; Progress Index v1", variant: "low" },
    { benchmark_id: ids[4], model_slug: "test/old", score_numeric: 214.5, other_info: "Old; Artificial Analysis ID old; Progress Index v1", variant: null },
  ];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/v2_benchmarks")) return Response.json(ids.map((id) => ({ benchmark_id: id, name: id, ascending_order: true, benchmark_type: "numerical" })));
    if (url.pathname.endsWith("/v2_benchmark_results")) return Response.json(Number(url.searchParams.get("offset") ?? 0) ? [] : rows);
    if (url.pathname.endsWith("/v2_models")) return Response.json(["test/a", "test/old"].map((id) => ({ model_slug: id, name: id, lab_slug: "test", lab: { name: "Test", colour: null } })));
    return Response.json([]);
  }));
  const { benchmarks } = await (await app.request("https://phaseo.app/api/_web/rankings/benchmarks", {}, env)).json() as any;
  expect(benchmarks.map((benchmark: any) => benchmark.benchmark_id).at(-1)).toBe("aa-progress-index-v1");
  expect(benchmarks[0].benchmark_id).toBe("aa-intelligence-index-v5");
  expect(benchmarks.at(-1).entries).toMatchObject([
    { model_id: "test/a", score: 350, rank: 1, configurations: [{ variant: "max", score: 350 }, { variant: "low", score: 325 }] },
    { model_id: "test/old", score: 214.5, rank: 2 },
  ]);
});

describe("ranking query validation", () => {
	it("rejects cost ranking before querying the redacted public rollup", async () => {
		const fetchMock = vi.fn(async () => Response.json([]));
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("/api/_web/rankings/models?metric=cost&limit=2", {}, env);
		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({ error: "invalid_ranking_metric" });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		["", "tokens", 50],
		["?metric=tokens&limit=2", "tokens", 2],
		["?metric=requests&limit=999", "requests", 250],
	] as const)("preserves ranked rows and limits for models%s", async (query, metric, limit) => {
		const rows = [
			{ model_id: "z", rank: 1, total_cost_usd: null, prev_rank: null },
			{ model_id: "a", rank: 2, total_cost_usd: 0, prev_rank: 1 },
			{ model_id: "b", rank: 3, total_cost_usd: 2.75, prev_rank: 2 },
		];
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			if (!String(input).endsWith("/get_public_model_rankings")) return Response.json([]);
			const body = JSON.parse(String(init?.body));
			expect(body).toEqual({ p_metric: metric, p_time_range: "week", p_limit: limit });
			return Response.json(rows.slice(0, body.p_limit));
		});
		const response = await app.request(`/api/_web/rankings/models${query}`, {}, env);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ rankings: rows.slice(0, limit) });
	});

	// Every distinct URL misses the edge cache, so free-text values must never reach the database.
	it.each([
		"/rankings/timeseries?time_range=buster-1",
		"/rankings/timeseries?bucket_size=buster-2",
		"/rankings/market-share-timeseries?time_range=forever",
		"/rankings/unique-users?bucket_size=minute",
		"/rankings/tool-calls?time_range=x",
		"/rankings/models?metric=random",
		"/rankings/models?time_range=random",
	])("rejects %s before any query", async (path) => {
		const fetchMock = vi.fn(async () => new Response("[]"));
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request(`https://phaseo.app/api/_web${path}`, {}, env);
		expect(response.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	for (const range of ["today", "24h", "week", "4w", "month", "year", "all"]) {
		it.each(["15m", "hour", "day", "week", "month"])(`validates ${range}/%s before querying`, async (bucket) => {
			const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response("[]"));
			vi.stubGlobal("fetch", fetchMock);
			const response = await app.request(`https://phaseo.app/api/_web/rankings/timeseries?time_range=${range}&bucket_size=${bucket}&top_n=999`, {}, env);
			const valid = range !== "all" && bucket !== "15m" &&
				(bucket !== "hour" || ["today", "24h", "week"].includes(range));
			expect(response.status).toBe(valid ? 200 : 400);
			expect(fetchMock).toHaveBeenCalledTimes(valid ? 1 : 0);
			if (valid) {
				expect(String(fetchMock.mock.calls[0]?.[0])).toContain("get_public_usage_timeseries_json");
				expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
					p_time_range: range, p_bucket_size: bucket, p_top_n: 100,
				});
			}
		});
	}
});
