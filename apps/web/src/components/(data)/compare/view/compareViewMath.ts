import type {
	CompareEffort,
	ComparePriceKind,
	CompareViewBenchmark,
	CompareViewBenchmarkResult,
	CompareViewCondition,
	CompareViewModel,
	CompareViewPriceRow,
	CompareViewProvider,
	CompareViewUsageByModel,
} from "./types";

export const TIER_ORDER = ["standard", "batch", "flex", "priority"];
export const EFFORT_ORDER: CompareEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
export const ECI_BENCHMARK_ID = "epoch-capabilities-index";

export type Direction = "higher" | "lower";

export function sortTiers(tiers: Iterable<string>): string[] {
	const rank = (tier: string) => {
		const index = TIER_ORDER.indexOf(tier);
		return index === -1 ? TIER_ORDER.length : index;
	};
	return [...new Set(tiers)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * One base row per meter for a tier: the unconditional row when there is one,
 * otherwise the first conditional row (the API lists a meter's base band first,
 * e.g. "input tokens ≤ 272K"). Surcharge bands stay on the model page.
 */
export function tierRows(model: CompareViewModel, tier: string): CompareViewPriceRow[] | null {
	const rows = model.pricing?.tiers[tier];
	if (!rows) return null;
	const byMeter = new Map<string, CompareViewPriceRow[]>();
	for (const row of rows) byMeter.set(row.meter, [...(byMeter.get(row.meter) ?? []), row]);
	return [...byMeter.values()].map((group) => group.find((row) => !row.conditional) ?? group[0]!);
}

/** The other bands of a meter, e.g. "input tokens > 200K" after the base band. */
export function extraBands(model: CompareViewModel, tier: string, base: CompareViewPriceRow): CompareViewPriceRow[] {
	return (model.pricing?.tiers[tier] ?? []).filter((row) => row.meter === base.meter && row !== base && row.conditional);
}

/** Message keys for the request fields prices are conditioned on; others show their own name. */
export const CONDITION_FIELDS: Record<string, string> = {
	input_tokens: "input",
	long_context_input_tokens: "input",
	seconds: "duration",
	input_video_seconds: "inputVideo",
	resolution: "resolution",
	quality: "quality",
	aspect_ratio: "aspectRatio",
	audio: "audio",
	generate_audio: "audio",
	mode: "mode",
	draft: "draft",
	cache_ttl: "cacheDuration",
	inference_geo: "region",
	service_tier: "serviceTier",
};

const CONDITION_SYMBOLS = { lt: "<", lte: "≤", gt: ">", gte: "≥" } as const;

export type ConditionWords = {
	field: (field: string) => string;
	is: (field: string, value: string) => string;
	isNot: (field: string, value: string) => string;
	on: string;
	off: string;
	/** Compact token counts ("272K"); used only when they are exact. */
	tokens: (value: number) => string;
	/** A plain number ("272,001"). */
	number: (value: number) => string;
	seconds: (value: number) => string;
};

const LEGACY_OPS: Record<string, CompareViewCondition["op"]> = { "=": "eq", ne: "ne", "≠": "ne", "<": "lt", "≤": "lte", ">": "gt", "≥": "gte", in: "in" };

/**
 * The web API deployed before structured conditions sends only text, such as
 * "video params.mode ne v2v and video params.draft = 1" or "input tokens > 272K".
 * Reading it back into conditions lets those responses (and cached copies) format
 * the same way. Returns null for text it can't read, which then shows as sent.
 */
export function parseLegacyCondition(text: string | null | undefined): CompareViewCondition[] | null {
	if (!text) return null;
	const conditions: CompareViewCondition[] = [];
	for (const part of text.split(" and ")) {
		const match = /^(.+?) (=|ne|≠|<|≤|>|≥|in) (.+)$/.exec(part.trim());
		if (!match) return null;
		const field = match[1]!.split(".").at(-1)!.trim().replace(/ /g, "_");
		const op = LEGACY_OPS[match[2]!]!;
		const read = (raw: string): string | number => {
			const value = raw.trim();
			// Token limits were shortened ("272K", "1M"); "2K" elsewhere is a resolution name.
			const short = /tokens$/.test(field) ? /^(\d+(?:\.\d+)?)([KM])$/.exec(value) : null;
			if (short) return Number(short[1]) * (short[2] === "M" ? 1_000_000 : 1_000);
			return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
		};
		conditions.push({ field, op, value: op === "in" ? match[3]!.split(",").map(read) : read(match[3]!) });
	}
	return conditions;
}

/** "480p", "2K", "audio to video": request values as a reader would write them. */
function optionValue(value: string | number | boolean): string {
	const label = String(value).trim();
	if (/^\d+p$/i.test(label)) return label.toLowerCase();
	if (/^\d+k$/i.test(label) || /^(sd|hd|fhd|qhd|uhd)$/i.test(label)) return label.toUpperCase();
	return label.replace(/_/g, " ");
}

/**
 * One condition as a short phrase: "Input > 272K", "Resolution: 480p", "Mode: not v2v", "Draft: on".
 * An "in" list drops aliases of the same option ("480P", "854x480") and keeps the short names.
 */
export function describeCondition(condition: CompareViewCondition, words: ConditionWords): string {
	const field = words.field(condition.field);
	const timed = /seconds$/.test(condition.field);
	const counted = /tokens$/.test(condition.field);
	// A price boundary is shown exactly: "272K" only when it is 272,000.
	const number = (value: number) => (counted ? (value % 1_000 === 0 ? words.tokens(value) : words.number(value)) : timed ? words.seconds(value) : String(value));
	const { op, value } = condition;
	if (Array.isArray(value)) {
		const labels = [...new Map(value.map((item) => [optionValue(item).toLowerCase(), typeof item === "number" ? number(item) : optionValue(item)])).values()];
		const short = labels.filter((label) => /^\d+(p|K)$/.test(label));
		return words.is(field, (short.length ? short : labels).join(" / "));
	}
	const flag = typeof value === "boolean" ? value : !counted && !timed && (value === 0 || value === 1) ? value === 1 : null;
	if (flag !== null && (op === "eq" || op === "ne")) return words.is(field, (op === "eq") === flag ? words.on : words.off);
	if (op === "lt" || op === "lte" || op === "gt" || op === "gte") return `${field} ${CONDITION_SYMBOLS[op]} ${typeof value === "number" ? number(value) : optionValue(value)}`;
	const raw = typeof value === "number" ? number(value) : optionValue(value);
	// Region codes ("us", "eu") read as codes.
	const label = /geo|region/.test(condition.field) && /^[a-z]{2,3}$/i.test(raw) ? raw.toUpperCase() : raw;
	return op === "ne" ? words.isNot(field, label) : words.is(field, label);
}

// Routes

export type ProviderLine = { id: string; name: string; logoId: string; routes: Array<CompareViewProvider | null> };

/**
 * Every provider that serves at least one compared model, with each model's route on it.
 * Providers serving more of the compared models come first; then the one nearest the top
 * of a model's own list, which the API sends cheapest first.
 */
export function providerLines(models: CompareViewModel[]): ProviderLine[] {
	const lines = new Map<string, ProviderLine & { rank: number }>();
	models.forEach((model, index) => model.providers.forEach((provider, rank) => {
		const line = lines.get(provider.id) ?? { id: provider.id, name: provider.name, logoId: provider.logoId ?? provider.id, routes: models.map(() => null), rank };
		line.routes[index] = provider;
		line.rank = Math.min(line.rank, rank);
		lines.set(provider.id, line);
	}));
	const served = (line: ProviderLine) => line.routes.filter(Boolean).length;
	return [...lines.values()].sort((left, right) => served(right) - served(left) || left.rank - right.rank || left.name.localeCompare(right.name));
}

/** The route and tier a reader picked for a model. A null provider means the headline (cheapest) route. */
export type RouteChoice = { provider: string | null; tier: string | null };

/**
 * The model priced on the chosen route. Older cached responses carry no
 * per-route prices; then only the headline route can be priced.
 */
export function applyRoute(model: CompareViewModel, provider: string | null | undefined): CompareViewModel {
	if (!provider || provider === model.pricing?.provider.id) return model;
	const route = model.providers.find((entry) => entry.id === provider);
	if (!route?.pricing) return model;
	return { ...model, pricing: { provider: { id: route.id, name: route.name, logoId: route.logoId, routed: true }, tiers: route.pricing } };
}

/** Routes a reader can pick: those with their own prices, plus the headline route. */
export function routeOptions(model: CompareViewModel): Array<{ id: string; name: string; logoId: string }> {
	const headline = model.pricing?.provider;
	const routes = model.providers.filter((route) => route.pricing || route.id === headline?.id).map((route) => ({ id: route.id, name: route.name, logoId: route.logoId ?? route.id }));
	if (headline && !routes.some((route) => route.id === headline.id)) routes.unshift({ id: headline.id, name: headline.name, logoId: headline.logoId ?? headline.id });
	return routes;
}

export function routeTiers(model: CompareViewModel): string[] {
	return sortTiers(Object.keys(model.pricing?.tiers ?? {}));
}

/** The chosen tier when the route offers it, else standard, else the route's first tier. */
export function activeTier(model: CompareViewModel, chosen: string | null | undefined): string {
	const tiers = routeTiers(model);
	if (chosen && tiers.includes(chosen)) return chosen;
	return tiers.includes("standard") ? "standard" : tiers[0] ?? "standard";
}

/**
 * The cheapest row of a kind. A model with no plain input or output row (a
 * voice model priced per character, an image model priced per image token)
 * falls back to its own input_* or output_* meter.
 */
export function priceRow(model: CompareViewModel, kind: ComparePriceKind, tier = "standard"): CompareViewPriceRow | null {
	const rows = tierRows(model, tier) ?? [];
	const cheapest = (candidates: CompareViewPriceRow[]) =>
		candidates.reduce<CompareViewPriceRow | null>((best, row) => (!best || row.price < best.price ? row : best), null);
	const direct = cheapest(rows.filter((row) => row.kind === kind));
	if (direct || (kind !== "input" && kind !== "output")) return direct;
	return cheapest(rows.filter((row) => row.kind === "other" && row.meter.startsWith(`${kind}_`) && !row.meter.includes("reasoning")));
}

/** USD per million tokens for a token-priced kind, or null when the model isn't priced per token. */
export function tokenPrice(model: CompareViewModel, kind: ComparePriceKind, tier = "standard"): number | null {
	const row = priceRow(model, kind, tier);
	if (!row || row.unit !== "token") return null;
	return (row.price / row.per) * 1_000_000;
}

export type Workload = { inputTokens: number; outputTokens: number; cachedShare: number };

function matchesWorkload({ field, op, value }: CompareViewCondition, workload: Workload): boolean | null {
	const count = field === "input_tokens" || field === "long_context_input_tokens" ? workload.inputTokens
		: field === "output_tokens" ? workload.outputTokens : null;
	if (count == null) return null;
	const threshold = typeof value === "string" && value.trim() ? Number(value) : value;
	if (typeof threshold !== "number" || !Number.isFinite(threshold)) return null;
	switch (op) {
		case "lt": return count < threshold;
		case "lte": return count <= threshold;
		case "gt": return count > threshold;
		case "gte": return count >= threshold;
		case "eq": return count === threshold;
		case "ne": return count !== threshold;
		default: return null;
	}
}

// Display rows collapse context bands. Use the full tier and never infer
// exact bounds from rounded labels in older responses.
function workloadRate(rows: CompareViewPriceRow[], kind: ComparePriceKind, workload: Workload): number | null {
	let specificity = -1;
	const rates = new Set<number>();
	for (const row of rows) {
		if (row.kind !== kind || row.unit !== "token") continue;
		const conditions = row.conditions ?? [];
		if (row.conditional && !conditions.length) return null;
		const matches = conditions.map((condition) => matchesWorkload(condition, workload));
		if (matches.includes(false)) continue;
		if (matches.includes(null)) return null;
		if (conditions.length < specificity) continue;
		if (conditions.length > specificity) rates.clear();
		specificity = conditions.length;
		rates.add(row.price / row.per);
	}
	const [rate] = rates;
	return rates.size === 1 && rate != null && Number.isFinite(rate) && rate >= 0 ? rate : null;
}

export function requestCost(model: CompareViewModel, workload: Workload, tier = "standard"): number | null {
	const rows = model.pricing?.tiers[tier] ?? [];
	const input = workloadRate(rows, "input", workload);
	const output = workloadRate(rows, "output", workload);
	if (input == null || output == null) return null;
	const cached = workload.inputTokens * Math.min(1, Math.max(0, workload.cachedShare));
	// Only fall back to ordinary input when the tier has no cache meter.
	const cacheRead = cached > 0 && rows.some((row) => row.kind === "cacheRead")
		? workloadRate(rows, "cacheRead", workload) : input;
	if (cacheRead == null) return null;
	return (workload.inputTokens - cached) * input + cached * cacheRead + workload.outputTokens * output;
}

export function cheapestCosts(costs: Array<number | null>): Set<number> {
	return costs.includes(null) ? new Set() : bestIndices(costs, "lower");
}

export const TYPICAL_REQUEST: Workload = { inputTokens: 2000, outputTokens: 500, cachedShare: 0 };

/**
 * Indices holding the best value in a row. Nothing is best when fewer than two
 * models have a value or every model ties: a highlight should mean something.
 */
export function bestIndices(values: Array<number | null | undefined>, direction: Direction): Set<number> {
	const present = values
		.map((value, index) => ({ value, index }))
		.filter((entry): entry is { value: number; index: number } => entry.value != null && Number.isFinite(entry.value));
	if (present.length < 2) return new Set();
	const target = direction === "higher"
		? Math.max(...present.map((entry) => entry.value))
		: Math.min(...present.map((entry) => entry.value));
	const winners = present.filter((entry) => entry.value === target).map((entry) => entry.index);
	return winners.length === values.length ? new Set() : new Set(winners);
}

/**
 * The fewest significant digits (from `min`) at which different values also
 * read differently. 1,050,000 and 1,048,576 are both "1.05M" at three digits,
 * which would make a highlight on one of them look like a broken tie.
 */
export function distinctDigits(values: Array<number | null | undefined>, render: (value: number, digits: number) => string, min = 3, max = 7): number {
	const distinct = [...new Set(values.filter((value): value is number => value != null && Number.isFinite(value)))];
	for (let digits = min; digits < max; digits++) {
		if (new Set(distinct.map((value) => render(value, digits))).size === distinct.length) return digits;
	}
	return max;
}

/** Models that share no output type do different jobs, so there's no "best" across them. */
export function doSameJob(models: CompareViewModel[]): boolean {
	const typed = models.filter((model) => model.outputTypes.length > 0);
	if (typed.length < 2) return true;
	return typed[0]!.outputTypes.some((type) => typed.every((model) => model.outputTypes.includes(type)));
}

/** Catalogue dates often lack a zone ("2024-10-01T00:00:00"); read them as UTC so months don't shift. */
export function asUtc(value: string): string {
	return /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value) ? `${value}Z` : value;
}

export function timeValue(value: string | null): number | null {
	if (!value) return null;
	const time = Date.parse(asUtc(value));
	return Number.isFinite(time) ? time : null;
}

// Benchmarks

/** Only these evaluators run one model at several effort levels with the same harness. */
export function matchesEffort(benchmark: CompareViewBenchmark): boolean {
	return benchmark.source === "artificial-analysis";
}

export function benchmarkEfforts(benchmark: CompareViewBenchmark, modelId: string): Set<CompareEffort> {
	return new Set((benchmark.results[modelId] ?? []).map((result) => result.effort).filter((effort): effort is CompareEffort => effort != null));
}

export type EffortLevel = { effort: CompareEffort; models: number };

/** Effort levels any selected model reports, with how many models report each. */
export function effortLevels(benchmarks: CompareViewBenchmark[], modelIds: string[]): EffortLevel[] {
	const byModel = new Map<string, Set<CompareEffort>>();
	for (const benchmark of benchmarks.filter(matchesEffort)) {
		for (const modelId of modelIds) {
			const efforts = benchmarkEfforts(benchmark, modelId);
			if (!efforts.size) continue;
			const set = byModel.get(modelId) ?? new Set<CompareEffort>();
			for (const effort of efforts) set.add(effort);
			byModel.set(modelId, set);
		}
	}
	return EFFORT_ORDER.flatMap((effort) => {
		const models = [...byModel.values()].filter((set) => set.has(effort)).length;
		return models ? [{ effort, models }] : [];
	});
}

/** The highest level every model with effort data reports, else the most reported. */
export function defaultEffort(levels: EffortLevel[]): CompareEffort | null {
	if (!levels.length) return null;
	const most = Math.max(...levels.map((level) => level.models));
	const shared = levels.filter((level) => level.models === most);
	return shared.at(-1)!.effort;
}

export type PickedResult =
	| { kind: "result"; result: CompareViewBenchmarkResult }
	| { kind: "notAtEffort" }
	| { kind: "none" };

/**
 * The result to show for a model: the chosen effort level when the evaluator
 * ran the model at several levels, otherwise the model's best variant. Lab
 * results keep their own settings, so they're never hidden by the effort switch.
 */
export function pickResult(benchmark: CompareViewBenchmark, modelId: string, effort: CompareEffort | null): PickedResult {
	const results = benchmark.results[modelId] ?? [];
	if (!results.length) return { kind: "none" };
	const withEffort = matchesEffort(benchmark) ? results.filter((result) => result.effort != null) : [];
	if (effort && withEffort.length) {
		const match = withEffort.filter((result) => result.effort === effort);
		if (!match.length) return { kind: "notAtEffort" };
		return { kind: "result", result: bestResult(match, benchmark.higherIsBetter) };
	}
	return { kind: "result", result: bestResult(results, benchmark.higherIsBetter) };
}

/**
 * The best of the picked results, only when they are comparable. A lab reports
 * its own model with its own harness, version and task subset (Agents' Last
 * Exam v1 at xhigh effort against another lab's launch-chart pass rate), so
 * lab-reported scores are shown side by side without a winner.
 */
export function bestBenchmarkIndices(picks: PickedResult[], higherIsBetter: boolean): Set<number> {
	if (picks.some((picked) => picked.kind === "result" && picked.result.selfReported)) return new Set();
	return bestIndices(picks.map((picked) => (picked.kind === "result" ? picked.result.score : null)), higherIsBetter ? "higher" : "lower");
}

function bestResult(results: CompareViewBenchmarkResult[], higherIsBetter: boolean): CompareViewBenchmarkResult {
	return results.reduce((best, result) =>
		(higherIsBetter ? result.score > best.score : result.score < best.score) ? result : best
	);
}

export function intervalsOverlap(a: [number, number], b: [number, number]): boolean {
	return a[0] <= b[1] && b[0] <= a[1];
}

export type BenchmarkGroups = { shared: CompareViewBenchmark[]; single: CompareViewBenchmark[] };

const SOURCE_RANK: Record<CompareViewBenchmark["source"], number> = { epoch: 0, "artificial-analysis": 1, independent: 2, lab: 3 };

/** Benchmarks at least two selected models report, and the rest. One model: everything is "shared". */
export function groupBenchmarks(benchmarks: CompareViewBenchmark[], modelIds: string[]): BenchmarkGroups {
	const sorted: { benchmark: CompareViewBenchmark; count: number }[] = [];
	for (const benchmark of benchmarks) {
		let count = 0;
		for (const id of modelIds) {
			if ((benchmark.results[id]?.length ?? 0) > 0) count++;
		}
		if (count) sorted.push({ benchmark, count });
	}
	sorted.sort((a, b) =>
		b.count - a.count ||
		SOURCE_RANK[a.benchmark.source] - SOURCE_RANK[b.benchmark.source] ||
		a.benchmark.name.localeCompare(b.benchmark.name)
	);

	const threshold = modelIds.length > 1 ? 2 : 1;
	const groups: BenchmarkGroups = { shared: [], single: [] };
	for (const { benchmark, count } of sorted) {
		(count >= threshold ? groups.shared : groups.single).push(benchmark);
	}
	return groups;
}

// Verdicts

export type VerdictReason =
	| { type: "cheapest"; value: number }
	| { type: "largestContext"; value: number }
	| { type: "largestOutput"; value: number }
	| { type: "fastest"; value: number }
	| { type: "lowestLatency"; value: number }
	| { type: "topCapability"; value: number }
	| { type: "onlyInput"; modalities: string[] }
	| { type: "mostPlans"; value: number }
	| { type: "latestCutoff"; value: string }
	| { type: "mostRoutes"; value: number };

export type Verdicts = {
	byModel: Record<string, VerdictReason[]>;
	/** The capability index can't separate the models: every pair of intervals overlaps. */
	capabilityTie: boolean;
};

/** Up to three reasons per model, each one a row where that model alone is best. */
export function buildVerdicts(
	models: CompareViewModel[],
	usage: CompareViewUsageByModel,
	benchmarks: CompareViewBenchmark[],
	/** The tier each model is priced at, aligned with `models`. */
	tiers: string[] = [],
): Verdicts {
	const byModel: Record<string, VerdictReason[]> = Object.fromEntries(models.map((model) => [model.id, []]));
	if (models.length < 2) return { byModel, capabilityTie: false };
	const sameJob = doSameJob(models);
	const sole = (values: Array<number | null | undefined>, direction: Direction, reason: (index: number, value: number) => VerdictReason) => {
		const best = bestIndices(values, direction);
		if (best.size !== 1) return;
		const [index] = [...best];
		byModel[models[index!]!.id]!.push(reason(index!, values[index!]!));
	};

	const eci = benchmarks.find((benchmark) => benchmark.id === ECI_BENCHMARK_ID);
	const eciResults = models.map((model) => (eci ? pickResult(eci, model.id, null) : { kind: "none" as const }));
	const intervals = eciResults.map((picked) => (picked.kind === "result" ? picked.result.ci : null));
	const withInterval = intervals.filter((interval): interval is [number, number] => interval != null);
	const capabilityTie = withInterval.length >= 2 && withInterval.every((a) => withInterval.every((b) => intervalsOverlap(a, b)));
	if (!capabilityTie) {
		sole(eciResults.map((picked) => (picked.kind === "result" ? picked.result.score : null)), "higher", (_, value) => ({ type: "topCapability", value }));
	}
	if (sameJob) {
		const costs = models.map((model, index) => requestCost(model, TYPICAL_REQUEST, tiers[index]));
		if (!costs.includes(null)) sole(costs, "lower", (_, value) => ({ type: "cheapest", value }));
	}
	sole(models.map((model) => model.contextWindow?.tokens), "higher", (_, value) => ({ type: "largestContext", value }));
	sole(models.map((model) => usage[model.id]?.throughputP50TokPerSec30m), "higher", (_, value) => ({ type: "fastest", value }));
	sole(models.map((model) => usage[model.id]?.latencyP50Ms30m), "lower", (_, value) => ({ type: "lowestLatency", value }));
	for (const model of models) {
		const others = models.filter((other) => other.id !== model.id);
		const only = model.inputTypes.filter((type) => others.every((other) => !other.inputTypes.includes(type)));
		if (only.length && others.every((other) => other.inputTypes.length > 0)) byModel[model.id]!.push({ type: "onlyInput", modalities: only });
	}
	sole(models.map((model) => model.maxOutput?.tokens), "higher", (_, value) => ({ type: "largestOutput", value }));
	sole(models.map((model) => model.subscriptionPlans.length || null), "higher", (_, value) => ({ type: "mostPlans", value }));
	sole(models.map((model) => timeValue(model.knowledgeCutoff)), "higher", (index) => ({ type: "latestCutoff", value: models[index]!.knowledgeCutoff! }));
	sole(models.map((model) => model.providers.length || null), "higher", (_, value) => ({ type: "mostRoutes", value }));

	for (const id of Object.keys(byModel)) byModel[id] = byModel[id]!.slice(0, 3);
	return { byModel, capabilityTie };
}

// Rows

/** A row is the same everywhere when every model shows the same text. */
export function isUniform(values: string[]): boolean {
	return values.length > 1 && values.every((value) => value === values[0]);
}

/** The models a phone shows: two at a time. */
export function visibleOnPhone(index: number, page: number, perPage = 2): boolean {
	return Math.floor(index / perPage) === page;
}
