import { capabilityBoards, supersededCapabilityIds } from "./capability-indexes";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { databaseModelMappings, fetchModels, matchModel, matchModels, matchModelsWithConflicts, mergeResults, methodologyVersionFromHtml, reasoningVariant, reassignedArtificialAnalysisResultIds, resultsFor, resultsForConfigurations, type SourceModel } from "./core";
import { writeBenchmarks } from "./catalog";

const source = (overrides: Partial<SourceModel> = {}): SourceModel => ({
	id: "aa-1", name: "Example 1", slug: "example-1", model_creator: { id: "creator-1", name: "OpenAI" },
	evaluations: { artificial_analysis_intelligence_index: 42, artificial_analysis_coding_index: 0, artificial_analysis_agentic_index: null },
	artificial_analysis_intelligence_index_cost: { total_cost: 12.34, cost_per_task: { total_cost: 0.05 } }, ...overrides,
});
const model = { model_id: "openai/example-1", organisation_id: "openai", name: "Example 1" };
const config = { models: {}, creators: {} };
test("reads the full methodology version and preserves the API version separately", () => {
	assert.equal(methodologyVersionFromHtml('<strong>Current version: v4.3.2.</strong>', 4.3), "4.3.2");
	assert.throws(() => methodologyVersionFromHtml('Current version: v4.4.1.', 4.3), /does not match/);
	assert.throws(() => methodologyVersionFromHtml('No version available', 4.3), /missing/);
	const results = resultsFor(source(), 4.3, [source()], "2026-10-01", "4.3.2");
	assert.match(results[0].other_info, /Intelligence Index v4\.3\.2; API Intelligence Index version 4\.3$/);
});
test("remapping an AA family retires former owners while preserving current and unclaimed sources", () => {
	const result = (result_id: string, model_slug: string, source: string) => ({ result_id, model_slug, other_info: `Example; Artificial Analysis ID ${source}; Intelligence Index v4.3` });
	const rows = [result("old-high", "lab/old", "high-id"), result("old-low", "lab/old", "low-id"), result("current", "lab/new", "high-id"), result("unclaimed", "lab/unmatched", "unclaimed-id")];
	assert.deepEqual(reassignedArtificialAnalysisResultIds(rows, new Map([["high-id", "lab/new"], ["low-id", "lab/new"]])), ["old-high", "old-low"]);
	assert.deepEqual(reassignedArtificialAnalysisResultIds(rows, new Map()), []);
});
test("database IDs attach renamed models and preserve all reasoning configurations", () => {
	const id = "092a3b0e-c5c8-45dc-bf1b-53673c8ff352";
	const models = [{ model_id: "openai/new-name", metadata: { external_ids: { artificial_analysis: id } } }];
	const sources = [source({ id, name: "Example 1 (high)", slug: "example-1-high" }), source({ id: "other", name: "Example 1 (low)", slug: "example-1-low" })];
	const [match] = matchModels(models, sources, { models: databaseModelMappings(models), creators: {} });
	assert.equal(match.status, "matched");
	assert.deepEqual(match.sources.map((entry) => entry.id), [id, "other"]);
	assert.deepEqual(databaseModelMappings([{ model_id: "openai/excluded", metadata: { external_ids: { artificial_analysis: null } } }, model]), { "openai/excluded": null });
});
const page = (models: SourceModel[], number = 1, more = false, version = 4.3) => Response.json({ intelligence_index_version: version, pagination: { page: number, has_more: more }, data: models });

test("fetches all free endpoint pages once and forwards server-side authentication", async () => {
	let calls = 0;
	const fetched = await fetchModels("test-key", async (url, init) => {
		calls++;
		assert.equal(String(url), `https://artificialanalysis.ai/api/v2/language/models/free?page=${calls}`);
		assert.equal((init?.headers as Record<string, string>)["x-api-key"], "test-key");
		return page([source({ id: `aa-${calls}` })], calls, calls === 1);
	});
	assert.equal(calls, 2);
	assert.equal(fetched.models.length, 2);
	assert.equal(fetched.version, 4.3);
});
test("fails on later-page errors instead of accepting a partial snapshot", async () => {
	let calls = 0;
	await assert.rejects(fetchModels("key", async () => ++calls === 1 ? page([source()], 1, true) : new Response(null, { status: 429 })), /429/);
});
test("accepts unavailable evaluation-cost and evaluation objects from the live free API", async () => {
	const withoutCost = source({ artificial_analysis_intelligence_index_cost: null });
	const withoutEvaluations = source({ id: "aa-2", evaluations: null });
	const snapshot = await fetchModels("key", async () => page([withoutCost, withoutEvaluations]));
	assert.equal(snapshot.models.length, 2);
	assert.equal(resultsFor(withoutCost, 4.3, snapshot.models).some((result) => result.benchmark_id === "aa-intelligence-index-cost-v4"), false);
	assert.equal(resultsFor(withoutEvaluations, 4.3, snapshot.models).length, 1);
});
test("rejects unknown major versions, empty data, duplicate IDs and broken metrics", async () => {
	for (const response of [page([source()], 1, false, 6), page([]), page([source(), source()]), page([source({ evaluations: {} })]), page([source({ artificial_analysis_intelligence_index_cost: { total_cost: -1 } })])]) {
		await assert.rejects(fetchModels("key", async () => response));
	}
});
test("rejects a changing index version or repeated page during pagination", async () => {
	for (const nextPage of [page([source({ id: "aa-2" })], 2, false, 4.4), page([source({ id: "aa-2" })], 1)]) {
		let calls = 0;
		await assert.rejects(fetchModels("key", async () => ++calls === 1 ? page([source()], 1, true) : nextPage), /inconsistent/);
	}
});
test("matches creator-scoped identifiers but never a different creator", () => {
	assert.equal(matchModel(model, [source()], config).source?.id, "aa-1");
	assert.equal(matchModel({ ...model, organisation_id: "other" }, [source()], config).status, "unmatched");
});
test("does not strip date, quantization or effort variants", () => {
	for (const suffix of ["-high", "-2026-01-01", "-int4", "-thinking"]) {
		assert.equal(matchModel(model, [source({ slug: `example-1${suffix}`, name: `Example 1${suffix}` })], config).status, "unmatched");
	}
});
test("keeps plus model families distinct", () => {
	const plus = source({ name: "Command R+", slug: "command-r-plus" });
	assert.equal(matchModel({ ...model, name: "Command R", model_id: "openai/command-r" }, [plus], config).status, "unmatched");
	assert.equal(matchModel({ ...model, name: "Command R+", model_id: "openai/command-r-plus" }, [plus], config).status, "matched");
});
test("ambiguous source variants require a stable ID mapping, not the highest score", () => {
	const sources = [source(), source({ id: "aa-2" })];
	assert.equal(matchModel(model, sources, config).status, "ambiguous");
	assert.equal(matchModel(model, sources, { ...config, models: { [model.model_id]: "aa-2" } }).source?.id, "aa-2");
	assert.throws(() => matchModel(model, sources, { ...config, models: { [model.model_id]: "missing" } }), /missing/);
	assert.equal(matchModel(model, sources, { ...config, models: { [model.model_id]: null } }).status, "excluded");
});

test("an explicit mapping retains every reasoning configuration in the source family", () => {
	const variants = [
		source({ id: "aa-low", name: "Example 1 (low)", slug: "example-1-low" }),
		source({ id: "aa-high", name: "Example 1 (high)", slug: "example-1-high" }),
		source({ id: "aa-max", name: "Example 1 (Adaptive Reasoning, Max Effort)", slug: "example-1-max" }),
		source({ id: "aa-preview", name: "Example 1 (Preview)", slug: "example-1-preview" }),
	];
	const match = matchModel(model, variants, { ...config, models: { [model.model_id]: "aa-high" } });
	assert.deepEqual(match.sources.map((item) => item.id), ["aa-low", "aa-high", "aa-max"]);
	assert.deepEqual(match.sources.map(reasoningVariant), ["low", "high", "max"]);
});

test("reasoning variants come from configuration labels without misreading family names", () => {
	assert.equal(reasoningVariant(source({ name: "Claude Sonnet (Non-reasoning, Low Effort)", slug: "claude-sonnet" })), "low");
	assert.equal(reasoningVariant(source({ name: "Example 1", slug: "example-1-xhigh" })), "xhigh");
	assert.equal(reasoningVariant(source({ name: "Mistral Medium 3.5", slug: "mistral-medium-3-5" })), null);
});

test("groups effort levels with the same fallback while preserving other evaluation settings", () => {
	const variants = [
		source({ id: "aa-low", name: "Example 1 (Low, Default Fallback)", slug: "example-1-low" }),
		source({ id: "aa-max", name: "Example 1 (Max, Default Fallback)", slug: "example-1" }),
		source({ id: "aa-adaptive", name: "Example 1 (Adaptive Reasoning, High Effort, Default Fallback)", slug: "example-1-high" }),
		source({ id: "aa-other-fallback", name: "Example 1 (Max, Custom Fallback)", slug: "example-1-custom" }),
		source({ id: "aa-no-fallback", name: "Example 1 (Max)", slug: "example-1-no-fallback" }),
		source({ id: "aa-preview", name: "Example 1 (Max, Default Fallback, Preview)", slug: "example-1-preview" }),
	];
	const match = matchModel(model, variants, { ...config, models: { [model.model_id]: "aa-max" } });
	assert.deepEqual(match.sources.map((item) => item.id), ["aa-low", "aa-max", "aa-adaptive"]);
	assert.deepEqual(match.sources.map(reasoningVariant), ["low", "max", "high"]);
});

test("slug/name variant disagreements require an explicit mapping", () => {
	const variant = source({ name: "Example 1 (high)" });
	for (const candidate of [model, { ...model, model_id: "openai/example-1-high", name: "Example 1 (high)" }]) {
		assert.equal(matchModel(candidate, [variant], config).status, "unmatched");
	}
});

test("a source shared by catalog aliases requires explicit mapping", () => {
	const alias = { ...model, model_id: "openai/example_1" };
	assert.deepEqual(matchModels([model, alias], [source()], config).map((match) => match.status), ["ambiguous", "ambiguous"]);
	const mapped = matchModels([model, alias], [source()], { ...config, models: { [model.model_id]: "aa-1" } });
	assert.deepEqual(mapped.map((match) => match.status), ["matched", "ambiguous"]);
});

test("two models pinned to one source are skipped and reported without blocking the others", () => {
	const alias = { ...model, model_id: "openai/example_1" };
	const other = { model_id: "openai/other", organisation_id: "openai", name: "Other" };
	const sources = [source(), source({ id: "aa-2", name: "Other", slug: "other" })];
	const { matches, conflicts } = matchModelsWithConflicts([model, alias, other], sources, { ...config, models: { [model.model_id]: "aa-1", [alias.model_id]: "aa-1" } });
	assert.deepEqual(conflicts, [{ sourceId: "aa-1", models: [alias.model_id, model.model_id].sort() }]);
	assert.deepEqual(matches.map((match) => match.status), ["ambiguous", "ambiguous", "matched"]);
	assert.deepEqual(matches[0].sources, []);
	assert.equal(matches[2].source?.id, "aa-2");
	assert.deepEqual(matchModelsWithConflicts([model, other], sources, config).conflicts, []);
	// A model that only matches the contested source by name does not quietly take it over.
	const bystander = { ...model, model_id: "openai/example-one-more" };
	const [, , taken] = matchModelsWithConflicts([model, alias, bystander], [source()], { ...config, models: { [model.model_id]: "aa-1", [alias.model_id]: "aa-1" } }).matches;
	assert.equal(taken.status, "ambiguous");
});

test("two models whose mapped families overlap are skipped and reported", () => {
	// "medium" belongs to both families and neither model owns it directly.
	const variants = ["low", "medium", "high"].map((effort) => source({ id: `aa-${effort}`, name: `Example 1 (${effort})`, slug: `example-1-${effort}` }));
	const twin = { ...model, model_id: "openai/example-1-twin" };
	const { matches, conflicts } = matchModelsWithConflicts([model, twin], variants, { ...config, models: { [model.model_id]: "aa-low", [twin.model_id]: "aa-high" } });
	assert.deepEqual(matches.map((match) => match.status), ["ambiguous", "ambiguous"]);
	assert.deepEqual(conflicts, [{ sourceId: "aa-medium", models: [twin.model_id, model.model_id].sort() }]);
});

test("a pin to a source AA no longer lists is skipped and reported without blocking the others", () => {
	const pin = (id: string) => ({ model_id: `openai/${id}`, organisation_id: "openai", name: id });
	const [a, b, c] = ["a", "b", "c"].map(pin);
	const sources = [source({ id: "aa-a", name: "a", slug: "a" }), source({ id: "aa-b", name: "b", slug: "b" })];
	const { matches, missingMappings, conflicts } = matchModelsWithConflicts([a, b, c], sources, { ...config, models: { [a.model_id]: "aa-a", [b.model_id]: "aa-b", [c.model_id]: "aa-gone" } });
	assert.deepEqual(matches.map((match) => match.status), ["matched", "matched", "unmatched"]);
	assert.deepEqual(matches[2].sources, []);
	assert.deepEqual(missingMappings, [{ model_id: c.model_id, sourceId: "aa-gone" }]);
	assert.deepEqual(conflicts, []);
	assert.deepEqual(matchModelsWithConflicts([a, b], sources, { ...config, models: { [a.model_id]: "aa-a", [b.model_id]: "aa-b" } }).missingMappings, []);
	// A null pin opts a model out and is never counted as missing.
	assert.deepEqual(matchModelsWithConflicts([a, c], sources, { ...config, models: { [a.model_id]: "aa-a", [c.model_id]: null } }).missingMappings, []);
});

test("losing most pinned sources at once fails closed", () => {
	const pin = (id: string) => ({ model_id: `openai/${id}`, organisation_id: "openai", name: id });
	const [a, b, c] = ["a", "b", "c"].map(pin);
	const sources = [source({ id: "aa-a", name: "a", slug: "a" })];
	assert.throws(() => matchModelsWithConflicts([a, b, c], sources, { ...config, models: { [a.model_id]: "aa-a", [b.model_id]: "aa-x", [c.model_id]: "aa-y" } }), /2 of 3 Artificial Analysis mappings refer to missing source IDs/);
	// Exactly half is tolerated, as for Epoch.
	assert.equal(matchModelsWithConflicts([a, b], sources, { ...config, models: { [a.model_id]: "aa-a", [b.model_id]: "aa-x" } }).missingMappings.length, 1);
	// Models skipped for an overlapping reasoning family do not count towards the pins that remain: 2 of 3, not 2 of 5.
	const variants = ["low", "medium", "high"].map((effort) => source({ id: `aa-${effort}`, name: `Example 1 (${effort})`, slug: `example-1-${effort}` }));
	const twin = { ...model, model_id: "openai/example-1-twin" };
	const models = [model, twin, a, b, c];
	const pins = { [model.model_id]: "aa-low", [twin.model_id]: "aa-high", [a.model_id]: "aa-a", [b.model_id]: "aa-x", [c.model_id]: "aa-y" };
	assert.throws(() => matchModelsWithConflicts(models, [...variants, source({ id: "aa-a", name: "a", slug: "a" })], { ...config, models: pins }), /2 of 3 Artificial Analysis mappings refer to missing source IDs/);
});

test("a separately catalogued reasoning configuration stays with its canonical model", () => {
	const variants = [
		source({ id: "aa-low", name: "Example 1 (low)", slug: "example-1-low" }),
		source({ id: "aa-high", name: "Example 1 (high)", slug: "example-1-high" }),
	];
	const highModel = { ...model, model_id: "openai/example-1-high", name: "Example 1 (high)" };
	const matches = matchModels([model, highModel], variants, { ...config, models: { [model.model_id]: "aa-low" } });
	assert.equal(matches[0].status, "matched");
	assert.deepEqual(matches[0].sources.map((item) => item.id), ["aa-low"]);
	assert.equal(matches[1].status, "matched");
	assert.deepEqual(matches[1].sources.map((item) => item.id), ["aa-high"]);
});

test("catalog writes preserve surrounding compact JSON, newline style and snapshot time", () => {
	const timestamp = "2026-09-07T22:00:00.000Z";
	const rows = resultsFor(source(), 4.3, [source()], timestamp);
	for (const eol of ["\n", "\r\n"]) {
		const prefix = '{' + eol + '  "links": [{"url":"https://example.com"}],' + eol + '  "benchmarks": ';
		const suffix = ',' + eol + '  "limits": {"input": 100}' + eol + '}' + eol;
		const output = writeBenchmarks(prefix + '[]' + suffix, rows);
		assert.ok(output.startsWith(prefix));
		assert.ok(output.endsWith(suffix));
		assert.ok(JSON.parse(output).benchmarks.every((row: { updated_at: string }) => row.updated_at === timestamp));
		assert.equal(writeBenchmarks(output, rows), output);
	}
	const noBenchmarks = '{\n  "links": [{"url":"https://example.com"}]\n}\n';
	assert.ok(writeBenchmarks(noBenchmarks, rows).includes('"links": [{"url":"https://example.com"}]'));
});
test("creator aliases support catalog naming differences", () => {
	assert.equal(matchModel({ ...model, organisation_id: "open-ai" }, [source()], { ...config, creators: { "open-ai": "creator-1" } }).source?.id, "aa-1");
});
test("imports zero, skips null, preserves exact cost and records evaluation provenance", () => {
	const results = resultsFor(source(), 4.3, [source()]);
	assert.equal(results.length, 3);
	assert.equal(results.find((row) => row.benchmark_id === "aa-coding-index-v4")?.score, 0);
	const cost = results.find((row) => row.benchmark_id === "aa-intelligence-index-cost-v4")!;
	assert.equal(cost.score, 12.34);
	assert.match(cost.other_info, /aa-1; Intelligence Index v4.3; USD 0.05 per task/);
});
test("stores the normalized reasoning configuration on every metric result", () => {
	const rows = resultsFor(source({ name: "Example 1 (xhigh)", slug: "example-1-xhigh" }), 4.3, [source()]);
	assert.ok(rows.length > 0);
	assert.ok(rows.every((row) => row.variant === "xhigh"));
});
test("retains every metric result for every reasoning configuration", () => {
	const configurations = [
		source({ id: "aa-low", name: "Example 1 (low)", slug: "example-1-low" }),
		source({ id: "aa-max", name: "Example 1 (max)", slug: "example-1-max" }),
	];
	const rows = resultsForConfigurations(configurations, 4.3, configurations);
	assert.equal(rows.length, 6);
	assert.deepEqual(new Set(rows.map((row) => row.variant)), new Set(["low", "max"]));
	assert.equal(rows.filter((row) => row.benchmark_id === "aa-intelligence-index-v4").length, 2);
});
test("ranks costs lower-first, intelligence higher-first, and ties equally", () => {
	const cheaper = source({ id: "aa-2", artificial_analysis_intelligence_index_cost: { total_cost: 1 } });
	const rows = resultsFor(source(), 4.3, [source(), cheaper]);
	assert.equal(rows.find((row) => row.benchmark_id === "aa-intelligence-index-cost-v4")?.rank, 2);
	assert.equal(rows.find((row) => row.benchmark_id === "aa-intelligence-index-v4")?.rank, 1);
});
test("repeated sync is idempotent, clears null managed scores and preserves other benchmarks", () => {
	const other = { benchmark_id: "mmlu", score: 89, source_link: "https://example.com" };
	const existing = { ...model, benchmarks: [other, { benchmark_id: "aa-agentic-index-v4", score: 99 }] };
	const rows = resultsFor(source(), 4.3, [source()]);
	const merged = mergeResults(existing, rows, 4.3);
	assert.deepEqual(merged, [other, ...rows]);
	assert.deepEqual(mergeResults({ ...model, benchmarks: merged }, rows, 4.3), merged);
});

test("stores V5 separately while preserving V4 results", async () => {
	const snapshot = await fetchModels("key", async () => page([source()], 1, false, 5));
	const v4 = resultsFor(source(), 4.3, [source()]);
	const v5 = resultsFor(source(), snapshot.version, snapshot.models);
	assert.ok(v5.every((row) => row.benchmark_id.endsWith("-v5")));
	const merged = mergeResults({ ...model, benchmarks: v4 }, v5, snapshot.version);
	assert.equal(merged.filter((row) => String(row.benchmark_id).endsWith("-v4")).length, v4.length);
	assert.equal(merged.filter((row) => String(row.benchmark_id).endsWith("-v5")).length, v5.length);
});

test("requires matching V5 methodology and rejects a V4/V5 rollout split", () => {
	assert.equal(methodologyVersionFromHtml("Current version: v5.0.1", 5), "5.0.1");
	assert.throws(() => methodologyVersionFromHtml("Current version: v4.3.2", 5), /does not match/);
	assert.throws(() => methodologyVersionFromHtml("Current version: v5.0", 4.3), /does not match/);
});

test("rejects a major-version transition partway through the API pages", async () => {
	let request = 0;
	await assert.rejects(() => fetchModels("key", async () => ++request === 1
		? page([source()], 1, true, 4.3)
		: page([source({ id: "aa-next" })], 2, false, 5)), /inconsistent/);
});

test("v5.1 accepts retired fields as null or absent and keeps capability scores separate", async () => {
	assert.equal(methodologyVersionFromHtml("<strong>Current version: v5.1.</strong>", 5.1), "5.1");
	for (const retired of [{}, { artificial_analysis_coding_index: null, artificial_analysis_agentic_index: null }] as Record<string, null>[]) {
		const model = source({ evaluations: { ...retired, artificial_analysis_intelligence_index: 0, artificial_analysis_engineering_index: 84 } });
		const snapshot = await fetchModels("key", async () => page([model], 1, false, 5.1));
		assert.deepEqual(resultsFor(model, snapshot.version, snapshot.models).map(row => [row.benchmark_id, row.score]), [
			["aa-intelligence-index-v5", 0], ["aa-intelligence-index-cost-v5", 12.34],
		]);
	}
	await assert.rejects(fetchModels("key", async () => page([source({ evaluations: {} })], 1, false, 5.1)), /Invalid artificial_analysis_intelligence_index/);
});

const capabilityScores = {
	artificial_analysis_finance_and_accounting_index: 42,
	artificial_analysis_strategy_and_ops_index: 47,
	artificial_analysis_legal_index: 36,
	artificial_analysis_healthcare_and_medical_index: 39,
	artificial_analysis_engineering_index: 38,
	artificial_analysis_economics_index: 39,
};

test("maps all six capability scores independently of Intelligence Index and cost", () => {
	const boards = capabilityBoards([source({ evaluations: capabilityScores })], new Map([["aa-1", model.model_id]]));
	assert.deepEqual(boards.map(({ id, rows }) => [id, rows[0].score_numeric]), [
		["aa-capability-finance-and-accounting-index", 42],
		["aa-capability-strategy-and-ops-index", 47],
		["aa-capability-legal-index", 36],
		["aa-capability-healthcare-and-medical-index", 39],
		["aa-capability-engineering-index", 38],
		["aa-capability-economics-index", 39],
	]);
	assert.equal(new Set(boards.map(({ rows }) => rows[0].result_key)).size, 6);
	assert.ok(boards.every(({ rows }) => !rows[0].other_info.includes("Intelligence Index")));
});

test("ranks configurations against all scored sources, preserving ties, zero and null coverage", () => {
	const models = [73, 60.25, 60.25, 0, null].map((score, i) => source({
		id: String(i), name: i === 1 ? "Example (High)" : "Example (Low)",
		evaluations: { ...capabilityScores, artificial_analysis_legal_index: score },
	}));
	const owners = new Map(["1", "2", "3", "4"].map(id => [id, model.model_id]));
	const board = capabilityBoards(models, owners)[2];
	assert.equal(board.total, 4);
	assert.deepEqual(board.rows.map(row => [row.rank, row.score_numeric, row.variant]), [[2, 60.25, "high"], [2, 60.25, "low"], [4, 0, "low"]]);
	const old = (id: string, slug = model.model_id) => ({ result_id: id, result_key: `${slug}:${board.id}:${id}`, model_slug: slug });
	assert.deepEqual(supersededCapabilityIds([old("0"), old("1"), old("2", "previous/model"), old("4"), { ...old("3"), result_key: null }], board, owners), ["2", "4"]);
});

test("skips older feeds and rejects partial or invalid capability schemas before publication", () => {
	assert.deepEqual(capabilityBoards([source()], new Map()), []);
	assert.throws(() => capabilityBoards([source({ evaluations: { artificial_analysis_legal_index: 1 } })], new Map()), /Invalid artificial_analysis_finance/);
	assert.throws(() => capabilityBoards([source({ evaluations: { ...capabilityScores, artificial_analysis_legal_index: NaN } })], new Map()), /Invalid artificial_analysis_legal/);
});
