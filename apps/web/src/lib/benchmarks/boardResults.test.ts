import { describe, expect, it } from "vitest";
import {
	publisherShortName,
	activeChartAxis,
	activeEffort,
	boardColumns,
	rowsAtProfileEffort,
	boardSourceLink,
	showEffortFilter,
	buildLeaderboard,
	benchmarkFreshness,
	buildProfile,
	chartAxes,
	citationLabel,
	comparableScore,
	directoryCategories,
	CATEGORY_SECTIONS,
	BENCHMARK_CATEGORIES,
	formatBenchmarkValue,
	formatInterval,
	groupByCategory,
	groupByPublisher,
	splitFeaturedPublishers,
	FEATURED_PUBLISHERS,
	INDEX_DEFINITIONS,
	isMainPublisher,
	neighbourWindow,
	chartFrontier,
	niceTicks,
	headlineIndexes,
	normalizeCategory,
	profileEfforts,
	publisherDisplayName,
	publisherRole,
	sortEfforts,
	topPercent,
	unitKind,
	visibleLabColour,
	withoutSupersededIndexes,
	utcDateFormat,
	type BoardRow,
	type ProfileRow,
} from "./boardResults";

const locale = "en-GB";

describe("formatBenchmarkValue", () => {
	it("formats by unit", () => {
		expect(formatBenchmarkValue(57.345, { unit: "%" }, locale)).toBe("57.3%");
		expect(formatBenchmarkValue(0.43, { unit: "%" }, locale)).toBe("0.43%");
		expect(formatBenchmarkValue(0, { type: "percentage" }, locale)).toBe("0%");
		expect(formatBenchmarkValue(1526.54, { unit: "Elo" }, locale)).toBe("1,527");
		expect(formatBenchmarkValue(0.7806, { unit: "USD" }, locale)).toBe("$0.7806");
		expect(formatBenchmarkValue(12.5, { unit: "USD" }, locale)).toBe("$12.5");
		expect(formatBenchmarkValue(0.0042, { unit: "USD" }, locale)).toBe("$0.0042");
		expect(formatBenchmarkValue(1.925, { unit: "s" }, locale)).toBe("1.93 s");
		expect(formatBenchmarkValue(95, { unit: "s" }, locale)).toBe("1.6 min");
		expect(formatBenchmarkValue(33674.5, { unit: "tokens" }, locale)).toBe("33.7k");
		expect(formatBenchmarkValue(212, { unit: "tokens/s" }, locale)).toBe("212 tok/s");
		expect(formatBenchmarkValue(3.75, { unit: "USD/1M tokens" }, locale)).toBe("$3.75/1M");
		expect(formatBenchmarkValue(61.24, { unit: "index" }, locale)).toBe("61.2");
		expect(formatBenchmarkValue(42, { unit: "bugs of 105" }, locale)).toBe("42 bugs of 105");
	});

	it("formats intervals", () => {
		expect(formatInterval(1516.9, 1536.2, { unit: "Elo" }, locale)).toBe("1,517–1,536");
		expect(formatInterval(93.4, 97.5, { unit: "%" }, locale)).toBe("93.4%–97.5%");
		expect(formatInterval(null, 2, { unit: "%" }, locale)).toBeNull();
	});

	it("formats percentages with the locale's sign and spacing", () => {
		expect(formatBenchmarkValue(57.345, { unit: "%" }, "fr-FR")).toBe(new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 }).format(0.57345));
		expect(formatBenchmarkValue(57.345, { unit: "%" }, "fr-FR")).toMatch(/^57,3\s%$/u);
		expect(formatBenchmarkValue(57.3, { unit: "%" }, "tr-TR")).toBe("%57,3");
		expect(formatInterval(93.4, 97.5, { unit: "%" }, "tr-TR")).toBe("%93,4–%97,5");
	});

	it("keeps sub-cent costs distinct", () => {
		const usd = (value: number) => formatBenchmarkValue(value, { unit: "USD" }, locale);
		expect([0.00001, 0.00002, 0.00003].map(usd)).toEqual(["$0.00001", "$0.00002", "$0.00003"]);
		expect(usd(0.000123)).toBe("$0.000123");
		expect(usd(0)).toBe("$0");
		expect(usd(0.05)).toBe("$0.05");
		const ticks = [0.00001, 0.00002, 0.00005, 0.0001].map(usd);
		expect(new Set(ticks).size).toBe(ticks.length);
	});

	it("classifies units", () => {
		expect(unitKind({ unit: null, type: "percentage" })).toBe("percent");
		expect(unitKind({ unit: "TrueSkill" })).toBe("plain");
		expect(unitKind({ unit: "years" })).toBe("suffix");
	});
});

describe("comparableScore", () => {
	it("never rescales scraped results, even below 1", () => {
		for (const value of [0.21, 0.76, 1, 57]) expect(comparableScore({ score_numeric: value, source_id: "board" }, "percentage")).toBe(value);
	});
	it("keeps the fraction heuristic for hand-entered percentages", () => {
		expect(comparableScore({ score: "0.76", source_id: null }, "percentage")).toBe(76);
		expect(comparableScore({ score: "76%", source_id: null }, null)).toBe(76);
		expect(comparableScore({ score: "0.76", source_id: null }, "numerical")).toBe(0.76);
		expect(comparableScore({ score: "n/a" }, "percentage")).toBeNull();
	});
});

function row(overrides: Partial<BoardRow>): BoardRow {
	return {
		id: overrides.id ?? Math.random().toString(36), modelId: "lab/a", modelName: "A", organisationId: "lab", organisationName: "Lab", organisationColour: null,
		releaseDate: null, score: null, selfReported: false, sourceId: "board", effort: null, harness: null, config: null, variant: null,
		ciLow: null, ciHigh: null, costUsd: null, durationSeconds: null, outputTokens: null, observedOn: null, link: null, note: null,
		...overrides,
	};
}

describe("buildLeaderboard", () => {
	const rows = [
		row({ id: "a-high", modelId: "lab/a", modelName: "A", score: 80, effort: "high" }),
		row({ id: "a-low", modelId: "lab/a", modelName: "A", score: 60, effort: "low" }),
		row({ id: "a-claim", modelId: "lab/a", modelName: "A", score: 95, selfReported: true, sourceId: null }),
		row({ id: "b", modelId: "lab/b", modelName: "B", score: 80, effort: "high" }),
		row({ id: "c-claim", modelId: "lab/c", modelName: "C", score: 70, selfReported: true, sourceId: null }),
		row({ id: "d", modelId: "lab/d", modelName: "D", score: null }),
	];

	it("collapses each model into its best independent configuration with competition ranks", () => {
		const board = buildLeaderboard(rows, { higherIsBetter: true });
		expect(board.map((entry) => [entry.best.id, entry.rank])).toEqual([["a-high", 1], ["b", 1], ["c-claim", 3], ["d", null]]);
		expect(board[0].others.map((other) => other.id)).toEqual(["a-claim", "a-low"]);
	});

	it("filters by effort and honours lower-is-better", () => {
		expect(buildLeaderboard(rows, { higherIsBetter: true, effort: "low" }).map((entry) => entry.best.id)).toEqual(["a-low"]);
		expect(buildLeaderboard(rows.slice(0, 2), { higherIsBetter: false }).map((entry) => entry.best.id)).toEqual(["a-low"]);
	});

	it("shows only columns the board has", () => {
		expect(boardColumns(rows)).toMatchObject({ effort: true, harness: false, cost: false, selfReported: true });
		expect(chartAxes(rows)).toEqual([]);
		expect(chartAxes([1, 2, 3].map((n) => row({ score: n, costUsd: n, releaseDate: "2026-01-01" })))).toEqual(["release", "cost"]);
	});

	it("falls back to an axis the board still has", () => {
		expect(activeChartAxis(["release", "cost"], null)).toBe("cost");
		expect(activeChartAxis(["release", "cost"], "release")).toBe("release");
		expect(activeChartAxis(["release"], "cost")).toBe("release");
	});

	it("keeps the effort filter reachable", () => {
		expect(showEffortFilter(["high"], true, "high")).toBe(true);
		expect(showEffortFilter(["high"], true, null)).toBe(true);
		expect(showEffortFilter(["high"], false, null)).toBe(false);
		expect(showEffortFilter(["low", "high"], false, null)).toBe(true);
		expect(showEffortFilter([], true, null)).toBe(false);
	});

	it("labels the outbound link with the site it opens", () => {
		// Two boards from one source keep their own pages: WeirdML v2 must not open v3.
		const weirdml = { url: "https://htihle.github.io/weirdml.html", publisher: "Håvard Tveit Ihle" };
		expect(boardSourceLink("https://htihle.github.io/weirdml_v2.html", weirdml)).toEqual({ href: "https://htihle.github.io/weirdml_v2.html", sourceName: "Håvard Tveit Ihle" });
		expect(boardSourceLink("https://bench.example/paper", { url: "https://evals.example", publisher: "Evals" })).toEqual({ href: "https://bench.example/paper", sourceName: null });
		expect(boardSourceLink(null, { url: "https://evals.example", publisher: "Evals" })).toEqual({ href: "https://evals.example", sourceName: "Evals" });
		expect(boardSourceLink("https://bench.example/paper", { url: null, publisher: "Evals" })).toEqual({ href: "https://bench.example/paper", sourceName: null });
		expect(boardSourceLink(null, undefined)).toBeNull();
	});
});

function profile(overrides: Partial<ProfileRow>): ProfileRow {
	return { id: overrides.id ?? Math.random().toString(36), benchmarkId: "gpqa", benchmarkName: "GPQA", higherIsBetter: true, selfReported: false, ...overrides };
}

describe("buildProfile", () => {
	const rows = [
		profile({ id: "gpqa-claim", benchmarkId: "gpqa", score: 88, selfReported: true, category: "science" }),
		profile({ id: "gpqa-high", benchmarkId: "gpqa", score: 84, effort: "high", sourceId: "vals", rank: 4, rankedModels: 120, category: "science" }),
		profile({ id: "gpqa-low", benchmarkId: "gpqa", score: 79, effort: "low", sourceId: "vals", category: "science" }),
		profile({ id: "swe-claim", benchmarkId: "swe", benchmarkName: "SWE-bench", score: 70, selfReported: true, category: "coding" }),
		profile({ id: "elo", benchmarkId: "lmarena-text", benchmarkName: "LMArena Text", score: 1500, unit: "Elo", sourceId: "lmarena", rank: 2, rankedModels: 200, category: "general" }),
	];

	it("shows the independent result first and attaches the self-reported one", () => {
		const gpqa = buildProfile(rows).find((item) => item.benchmarkId === "gpqa")!;
		expect(gpqa.primary.id).toBe("gpqa-high");
		expect(gpqa.selfReported?.id).toBe("gpqa-claim");
		expect(gpqa.others.map((other) => other.id)).toEqual(["gpqa-low"]);
		const swe = buildProfile(rows).find((item) => item.benchmarkId === "swe")!;
		expect(swe.primary.id).toBe("swe-claim");
		expect(swe.selfReported).toBeUndefined();
	});

	it("filters by effort without hiding benchmarks that have no effort data", () => {
		const low = buildProfile(rows, "low");
		expect(low.find((item) => item.benchmarkId === "gpqa")?.primary.id).toBe("gpqa-low");
		expect(low.map((item) => item.benchmarkId).sort()).toEqual(["gpqa", "lmarena-text", "swe"]);
		expect(buildProfile(rows, "max").map((item) => item.benchmarkId).sort()).toEqual(["lmarena-text", "swe"]);
		expect(profileEfforts(rows)).toEqual(["low", "high"]);
	});

	it("drops a selected effort the current rows no longer offer", () => {
		expect(activeEffort(["low", "high"], "high")).toBe("high");
		expect(activeEffort(["low"], "high")).toBeNull();
		expect(activeEffort(["low"], null)).toBeNull();
	});

	it("drops the best-configuration rank when an effort filter shows another configuration", () => {
		const gpqaRows = rows.filter((row) => row.benchmarkId === "gpqa").map((row) => (row.id === "gpqa-low" ? { ...row, rank: 4, rankedModels: 120 } : row));
		expect(buildProfile(gpqaRows)[0]).toMatchObject({ rank: 4, rankedModels: 120 });
		expect(buildProfile(gpqaRows, "high")[0].rank).toBe(4);
		expect(buildProfile(gpqaRows, "low")[0]).toMatchObject({ rank: undefined, rankedModels: 120 });
	});

	it("groups by normalised category, largest first", () => {
		const groups = groupByCategory(buildProfile(rows));
		expect(groups.map((group) => group.category).sort()).toEqual(["code", "general", "science"]);
		expect(normalizeCategory("coding")).toBe("code");
		expect(normalizeCategory("instruction_following")).toBe("instruction-following");
		expect(normalizeCategory(null)).toBe("other");
		expect(normalizeCategory("unheard-of")).toBe("other");
	});

	it("folds the narrower labels sources use into a reader-facing category", () => {
		expect(normalizeCategory("biology")).toBe("science");
		expect(normalizeCategory("general-knowledge")).toBe("knowledge");
		expect(normalizeCategory("lean_reasoning")).toBe("math");
		expect(normalizeCategory("image_to_text")).toBe("vision");
		expect(normalizeCategory("embeddings")).toBe("embeddings");
	});

	it("puts every category but other in exactly one sidebar section", () => {
		const listed = CATEGORY_SECTIONS.flatMap((section) => section.categories);
		expect(new Set(listed).size).toBe(listed.length);
		expect([...listed, "other"].sort()).toEqual([...BENCHMARK_CATEGORIES].sort());
	});

	it("picks headline indexes that have a value, newest AA version first", () => {
		const indexes = headlineIndexes(buildProfile([
			profile({ benchmarkId: "aa-intelligence-index-v4", score: 60 }),
			profile({ benchmarkId: "aa-intelligence-index-v5", score: 52, rank: 3, rankedModels: 150 }),
			profile({ benchmarkId: "lmarena-text", score: 1500, rank: 2, rankedModels: 200 }),
			profile({ benchmarkId: "design-arena-overall" }),
		]));
		expect(indexes.map((item) => [item.key, item.benchmark.benchmarkId, item.topPercent])).toEqual([
			["aaIntelligence", "aa-intelligence-index-v5", 2],
			["arenaText", "lmarena-text", 1],
		]);
	});
});

describe("visibleLabColour", () => {
	it("keeps mid colours and drops ones that vanish on a light or dark page", () => {
		expect(visibleLabColour("#d97757")).toBe("#d97757");
		expect(visibleLabColour("000000")).toBeNull();
		expect(visibleLabColour("#ffffff")).toBeNull();
		expect(visibleLabColour("#0a0a0a")).toBeNull();
		expect(visibleLabColour("#333333")).toBeNull();
		expect(visibleLabColour("#4285F4")).toBe("#4285F4");
		expect(visibleLabColour("#fff59d")).toBeNull();
		expect(visibleLabColour("teal")).toBeNull();
		expect(visibleLabColour(null)).toBeNull();
	});
});

describe("rowsAtProfileEffort", () => {
	it("ranks each model by the result its own profile row shows, whatever the other models report", () => {
		const boardRows = [
			// m: an untagged independent 70 and a "low" developer claim of 90. Its profile shows 70 at "low".
			row({ id: "a", modelId: "m", score: 70, effort: null }),
			row({ id: "b", modelId: "m", score: 90, effort: "low", selfReported: true }),
			// n reports efforts: only its "low" result counts.
			row({ id: "c", modelId: "n", score: 50, effort: "low" }),
			row({ id: "d", modelId: "n", score: 95, effort: "high" }),
			// o reports efforts but not "low": it leaves the board, as the benchmark leaves its profile.
			row({ id: "e", modelId: "o", score: 99, effort: "high" }),
			// p has only claims: its claim at "low" counts.
			row({ id: "f", modelId: "p", score: 60, effort: "low", selfReported: true }),
			row({ id: "g", modelId: "p", score: 80, effort: "high", selfReported: true }),
		];
		const board = buildLeaderboard(rowsAtProfileEffort(boardRows, "low"), { higherIsBetter: true });
		expect(board.map((entry) => [entry.best.modelId, entry.best.score])).toEqual([["m", 70], ["p", 60], ["n", 50]]);
		const profileRows = [profile({ id: "a", benchmarkId: "x", score: 70 }), profile({ id: "b", benchmarkId: "x", score: 90, effort: "low", selfReported: true })];
		expect(buildProfile(profileRows, "low")[0].primary.score).toBe(70);
		expect(rowsAtProfileEffort(boardRows, null)).toBe(boardRows);
	});
});

describe("neighbourWindow", () => {
	const board = buildLeaderboard(Array.from({ length: 20 }, (_, index) => row({ id: String(index), modelId: `m${index}`, modelName: `M${index}`, score: 100 - index })), { higherIsBetter: true });

	it("centres on the model and fills from the other side at the edges", () => {
		expect(neighbourWindow(board, "m10", { around: 2 }).entries.map(({ entry }) => entry.best.modelId)).toEqual(["m8", "m9", "m10", "m11", "m12"]);
		expect(neighbourWindow(board, "m0", { around: 2 }).entries.map(({ entry }) => entry.best.modelId)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
		expect(neighbourWindow(board, "m19", { around: 2 }).entries.map(({ entry }) => entry.best.modelId)).toEqual(["m15", "m16", "m17", "m18", "m19"]);
		expect(neighbourWindow(board, "missing", { around: 1 }).entries.map(({ entry }) => entry.best.modelId)).toEqual(["m0", "m1", "m2"]);
		expect(neighbourWindow(board, "m10").total).toBe(20);
	});

	it("gives the better score the longer bar in either direction", () => {
		const [best, , worst] = neighbourWindow(board, "m1", { around: 1 }).entries;
		expect([best.width, worst.width]).toEqual([100, 15]);
		const lower = neighbourWindow(board, "m1", { around: 1, higherIsBetter: false }).entries;
		expect([lower[0].width, lower[2].width]).toEqual([15, 100]);
	});
});

describe("groupByPublisher", () => {
	const aa = { publisher: "Artificial Analysis", sourceName: "Artificial Analysis evaluations", sourceUrl: "https://artificialanalysis.ai/evaluations" };
	const rows = [
		profile({ id: "ii4", benchmarkId: "aa-intelligence-index-v4", benchmarkName: "Artificial Analysis Intelligence Index", score: 40.7, category: "general", rank: 31, rankedModels: 397, ...aa }),
		profile({ id: "ii5", benchmarkId: "aa-intelligence-index-v5", benchmarkName: "Artificial Analysis Intelligence Index", score: 44, category: "general", rank: 9, rankedModels: 139, ...aa }),
		profile({ id: "coding", benchmarkId: "aa-coding-index-v4", benchmarkName: "Artificial Analysis Coding Index", score: 73.6, category: "coding", ...aa }),
		profile({ id: "gpqa", benchmarkId: "aa-gpqa-diamond", benchmarkName: "GPQA Diamond (AA)", score: 91.4, sourceId: "artificial-analysis", category: "science", rankedModels: 261, ...aa }),
		profile({ id: "hle", benchmarkId: "aa-hle", benchmarkName: "Humanity's Last Exam (AA)", score: 42.3, sourceId: "artificial-analysis", category: "reasoning", rankedModels: 283, ...aa }),
		profile({ id: "speed", benchmarkId: "aa-output-speed", benchmarkName: "Output speed (Artificial Analysis)", score: 82, sourceId: "artificial-analysis", category: "speed", ...aa }),
		profile({ id: "arena", benchmarkId: "lmarena-text", benchmarkName: "LMArena Text", score: 1501, sourceId: "lmarena", publisher: "Arena", category: "general", rankedModels: 263 }),
		profile({ id: "curated", benchmarkId: "old-eval", benchmarkName: "Old eval", score: 50, category: "general" }),
		profile({ id: "clock", benchmarkId: "clockbench", benchmarkName: "ClockBench", score: 15, sourceId: "clockbench", publisher: "ClockBench", category: "reasoning", rankedModels: 32 }),
		profile({ id: "claim", benchmarkId: "swe", benchmarkName: "SWE-bench", score: 70, selfReported: true, category: "coding" }),
	];
	const groups = groupByPublisher(buildProfile(rows));

	it("keeps a publisher's indexes, evaluations and measurements together, newest index version only", () => {
		const [first] = groups;
		expect(first.publisher).toBe("Artificial Analysis");
		expect(first.indexes.map((item) => item.benchmarkId)).toEqual(["aa-intelligence-index-v5", "aa-coding-index-v4"]);
		expect(first.evaluations.map((item) => item.benchmarkId)).toEqual(["aa-hle", "aa-gpqa-diamond"]);
		expect(first.performance.map((item) => item.benchmarkId)).toEqual(["aa-output-speed"]);
		expect(first.url).toBe("https://artificialanalysis.ai/evaluations");
		expect(first.count).toBe(5);
	});

	it("orders publishers by headline index, then puts small publishers, unattributed results and claims last", () => {
		expect(groups.map((group) => group.publisher ?? group.kind)).toEqual(["Artificial Analysis", "Arena", "other", "claims"]);
		expect(groups.find((group) => group.kind === "other")?.evaluations.map((item) => item.benchmarkId)).toEqual(["clockbench", "old-eval"]);
	});

	it("keeps small publishers' speed and price unranked and drops older index versions anywhere", () => {
		const merged = groupByPublisher(buildProfile([
			profile({ id: "v4", benchmarkId: "aa-intelligence-index-v4", benchmarkName: "Intelligence Index", score: 40, category: "general" }),
			profile({ id: "v5", benchmarkId: "aa-intelligence-index-v5", benchmarkName: "Intelligence Index", score: 44, category: "general" }),
			profile({ id: "ttft", benchmarkId: "tiny-ttft", benchmarkName: "TTFT", score: 2, sourceId: "tiny", publisher: "Tiny", category: "speed", rank: 5, rankedModels: 9 }),
		]));
		const other = merged.find((group) => group.kind === "other")!;
		expect(other.evaluations.map((item) => item.benchmarkId)).toEqual(["aa-intelligence-index-v5"]);
		expect(other.performance.map((item) => item.benchmarkId)).toEqual(["tiny-ttft"]);
	});

	it("keeps unattributed and self-reported speed results unranked", () => {
		const groups = groupByPublisher(buildProfile([
			profile({ id: "speed", benchmarkId: "plain-speed", benchmarkName: "Speed", score: 50, category: "speed", rank: 2, rankedModels: 9 }),
			profile({ id: "claim", benchmarkId: "claimed-speed", benchmarkName: "Claimed speed", score: 60, selfReported: true, category: "speed" }),
		]));
		expect(groups.find((group) => group.kind === "other")?.performance.map((item) => item.benchmarkId)).toEqual(["plain-speed"]);
		expect(groups.find((group) => group.kind === "claims")?.performance.map((item) => item.benchmarkId)).toEqual(["claimed-speed"]);
	});

	it("drops superseded index versions before any search or grouping", () => {
		const current = withoutSupersededIndexes(buildProfile(rows)).map((item) => item.benchmarkId);
		expect(current).not.toContain("aa-intelligence-index-v4");
		expect(current).toContain("aa-intelligence-index-v5");
		expect(current).toContain("aa-gpqa-diamond");
	});

	it("keeps v4 out at an effort v5 lacks", () => {
		const versions = [
			profile({ id: "v4", benchmarkId: "aa-intelligence-index-v4", score: 40, effort: "low" }),
			profile({ id: "v5", benchmarkId: "aa-intelligence-index-v5", score: 44, effort: "max" }),
		];
		const all = buildProfile(versions);
		expect(withoutSupersededIndexes(buildProfile(versions, "low"), all).map((item) => item.benchmarkId)).toEqual([]);
		expect(withoutSupersededIndexes(all).map((item) => item.benchmarkId)).toEqual(["aa-intelligence-index-v5"]);
	});

	it("keeps an index whose only result is text, since no shown version supersedes it", () => {
		const textOnly = buildProfile([profile({ id: "eci", benchmarkId: "epoch-capabilities-index", score: null, scoreText: "n/a" })]);
		expect(withoutSupersededIndexes(textOnly).map((item) => item.benchmarkId)).toEqual(["epoch-capabilities-index"]);
	});

	it("opens the featured publishers first, in their own order, even with a single result", () => {
		const { featured, rest } = splitFeaturedPublishers(groupByPublisher(buildProfile([
			...rows,
			profile({ id: "vals", benchmarkId: "vals-index", benchmarkName: "Vals Index", score: 61, sourceId: "vals-index", publisher: "Vals AI", category: "general" }),
			profile({ id: "design", benchmarkId: "design-arena-website", benchmarkName: "Design Arena: Website", score: 1300, sourceId: "design-arena", publisher: "Intelligence (formerly Design Arena)", category: "creative" }),
		])));
		expect(featured.map((group) => group.publisher)).toEqual(["Artificial Analysis", "Intelligence (formerly Design Arena)", "Vals AI", "Arena"]);
		expect(featured.find((group) => group.publisher === "Intelligence (formerly Design Arena)")?.evaluations.map((item) => item.benchmarkId)).toEqual(["design-arena-website"]);
		expect(rest.map((group) => group.publisher ?? group.kind)).toEqual(["other", "claims"]);
	});

	it("treats exactly the publishers with a headline index as main publishers", () => {
		expect(new Set(INDEX_DEFINITIONS.map((definition) => definition.publisher))).toEqual(new Set(FEATURED_PUBLISHERS));
		expect(isMainPublisher("Arena")).toBe(true);
		expect(isMainPublisher("boggs.tech")).toBe(false);
		expect(isMainPublisher(null)).toBe(false);
	});

	it("names roles", () => {
		expect(publisherRole({ benchmarkId: "aa-openness-index", category: "general" })).toBe("index");
		expect(publisherRole({ benchmarkId: "aa-intelligence-index-cost-v4", category: "cost" })).toBe("performance");
		expect(publisherRole({ benchmarkId: "aa-gpqa-diamond", category: "science" })).toBe("evaluation");
	});
});

describe("publisherDisplayName", () => {
	const aa = ["Artificial Analysis", "Artificial Analysis evaluations"];
	it("drops Vals' short tag from either end, but keeps the Vals Index whole", () => {
		const vals = ["Vals AI", "Vals AI LegalBench"];
		expect(publisherDisplayName("LegalBench (Vals)", vals)).toBe("LegalBench");
		expect(publisherDisplayName("Vals TaxEval v2", vals)).toBe("TaxEval v2");
		expect(publisherDisplayName("Vals Multimodal Index v1.2", vals)).toBe("Multimodal Index v1.2");
		expect(publisherDisplayName("Vals Index", vals)).toBe("Vals Index");
	});
	it("drops the publisher tag inside its own section", () => {
		expect(publisherDisplayName("GPQA Diamond (AA)", aa)).toBe("GPQA Diamond");
		expect(publisherDisplayName("Output speed (Artificial Analysis)", aa)).toBe("Output speed");
		expect(publisherDisplayName("Artificial Analysis Coding Index", aa)).toBe("Coding Index");
		expect(publisherDisplayName("AIME 2026 (MathArena run)", ["MathArena (SRI Lab, ETH Zurich)", "MathArena"])).toBe("AIME 2026");
	});

	it("drops a former name for the short form", () => {
		expect(publisherShortName("Intelligence (formerly Design Arena)")).toBe("Intelligence");
		expect(publisherShortName("MathArena (SRI Lab, ETH Zurich)")).toBe("MathArena (SRI Lab, ETH Zurich)");
	});

	it("keeps names that would lose their meaning", () => {
		expect(publisherDisplayName("AA-LCR v1.1", aa)).toBe("AA-LCR v1.1");
		expect(publisherDisplayName("Design Arena Overall", ["Design Arena"])).toBe("Design Arena Overall");
		expect(publisherDisplayName("Artificial Analysis", aa)).toBe("Artificial Analysis");
		expect(publisherDisplayName("LMArena Text", ["Arena", "Arena leaderboards"])).toBe("LMArena Text");
		expect(publisherDisplayName("FrontierMath Tiers 1–3", ["Epoch AI", "FrontierMath"])).toBe("FrontierMath Tiers 1–3");
	});
});

describe("efforts in variants", () => {
	it("reads a known effort from the variant of hand-entered rows and matches claims at the selected effort", () => {
		const rows = [
			profile({ id: "aa-max", benchmarkId: "aa-intelligence-index-v5", score: 27.9, variant: "max" }),
			profile({ id: "aa-low", benchmarkId: "aa-intelligence-index-v5", score: 9.7, variant: "low" }),
			profile({ id: "claim-low", benchmarkId: "aa-intelligence-index-v5", score: 12, selfReported: true, variant: "low" }),
			profile({ id: "claim-max", benchmarkId: "aa-intelligence-index-v5", score: 30, selfReported: true, variant: "max" }),
			profile({ id: "odd", benchmarkId: "other", score: 1, variant: "instruct-max" }),
		];
		expect(profileEfforts(rows)).toEqual(["low", "max"]);
		const low = buildProfile(rows, "low").find((item) => item.benchmarkId === "aa-intelligence-index-v5")!;
		expect([low.primary.id, low.selfReported?.id]).toEqual(["aa-low", "claim-low"]);
		expect(buildProfile(rows, "low").some((item) => item.benchmarkId === "other")).toBe(true);
	});
});

describe("helpers", () => {
	it("orders efforts and computes top percent", () => {
		expect(sortEfforts(["high", "max", "custom", "low", "high"])).toEqual(["low", "high", "max", "custom"]);
		expect(topPercent(3, 150)).toBe(2);
		expect(topPercent(1, 1)).toBeNull();
	});
});

describe("directoryCategories", () => {
	it("keeps the selected category when the other filters leave it empty", () => {
		const { category, counts } = directoryCategories(["general", "general", "other"], "code");
		expect(category).toBe("code");
		expect(counts).toEqual([["general", 2], ["code", 0], ["other", 1]]);
	});

	it("ignores unknown categories", () => {
		expect(directoryCategories(["general"], "not-a-category").category).toBeNull();
		expect(directoryCategories(["general"], "").category).toBeNull();
	});
});

describe("benchmarkFreshness", () => {
	it("prefers the source sync over later observations and edits, like the benchmarks index", () => {
		expect(benchmarkFreshness("2026-11-20T00:00:00Z", ["2026-11-25"], ["2026-11-27T00:00:00Z"])?.toISOString()).toBe("2026-11-20T00:00:00.000Z");
	});

	it("falls back to the newest observation, then the newest edit", () => {
		expect(benchmarkFreshness(null, ["2026-11-22", "2026-11-25", null], ["2026-11-27T00:00:00Z"])?.toISOString()).toBe("2026-11-25T00:00:00.000Z");
		expect(benchmarkFreshness(undefined, [], ["2026-11-01T00:00:00Z", "bad"])?.toISOString()).toBe("2026-11-01T00:00:00.000Z");
		expect(benchmarkFreshness(null, [], [])).toBeNull();
	});
});

describe("citationLabel", () => {
	it("uses the source, else the link host", () => {
		expect(citationLabel("Publisher", "https://example.com/report")).toBe("Publisher");
		expect(citationLabel(undefined, "https://www.example.com/launch")).toBe("example.com");
		expect(citationLabel(undefined, "not a url")).toBeNull();
		expect(citationLabel(undefined, undefined)).toBeNull();
	});
});

describe("utcDateFormat", () => {
	it("keeps UTC month ticks in their month in any time zone", () => {
		const format = utcDateFormat("en-US", { month: "short", year: "numeric" });
		expect(format.resolvedOptions().timeZone).toBe("UTC");
		expect(format.format(new Date(Date.UTC(2026, 2, 1)))).toBe("Mar 2026");
	});
});

describe("chartFrontier", () => {
	const points = [{ x: 3, y: 50 }, { x: 1, y: 40 }, { x: 2, y: 35 }, { x: 4, y: 70 }, { x: 4, y: 60 }, { x: 5, y: 65 }];

	it("keeps each point that beats every point to its left", () => {
		expect(chartFrontier(points, true)).toEqual([{ x: 1, y: 40 }, { x: 3, y: 50 }, { x: 4, y: 70 }]);
	});

	it("follows the lowest score when lower is better", () => {
		expect(chartFrontier(points, false)).toEqual([{ x: 1, y: 40 }, { x: 2, y: 35 }]);
	});
});

describe("niceTicks", () => {
	it("picks round steps", () => {
		expect(niceTicks(1380, 1512)).toEqual([1400, 1450, 1500]);
		expect(niceTicks(12.3, 87.9)).toEqual([20, 40, 60, 80]);
		expect(niceTicks(0.02, 0.11)).toEqual([0.05, 0.1]);
	});

	it("handles a single value", () => {
		expect(niceTicks(5, 5)).toEqual([5]);
	});
});
