import { Hono, type Context } from "hono";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { withPublicCache } from "@/http/cache";
import { formatProviderOfferDisplayName, type ProviderOfferScope } from "@/lib/provider-display-name";
import { ARTIFICIAL_ANALYSIS_ID, isArtificialAnalysisEntry } from "@/benchmarks/artificial-analysis-catalogue";

export const frontendRouter = new Hono<{ Bindings: Env }>();

const SEARCH_CACHE_SECONDS = 2 * 60;
const SEARCH_STALE_SECONDS = 5 * 60;

type CompactSearchData = {
	m: unknown[];
	o: unknown[];
	b: unknown[];
	/** Benchmark publishers with matched results, for their own search rows. */
	bp: string[];
	p: unknown[];
	s: unknown[];
	c: unknown[];
};

async function fetchAllRows<T>(
	fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
	pageSize = 1_000,
): Promise<T[]> {
	const rows: T[] = [];
	for (let from = 0; ; from += pageSize) {
		const result = await fetchPage(from, from + pageSize - 1);
		if (result.error) throw result.error;
		const page = result.data ?? [];
		rows.push(...page);
		if (page.length < pageSize) return rows;
	}
}

function releaseGroupLabel(value: string | null | undefined): string | null {
	if (!value) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	return new Intl.DateTimeFormat("en", {
		month: "long",
		timeZone: "UTC",
		year: "numeric",
	}).format(date);
}

async function v2SearchIndex(c: Context<{ Bindings: Env }>): Promise<CompactSearchData> {
	const db = getDataClient(c.env);
	const [models, organisationsResult, benchmarksResult, providersResult, sourcesResult] = await Promise.all([
		fetchAllRows((from, to) => db.from("v2_models")
			.select("model_slug,name,lab_slug,released_at,announced_at,lab:v2_labs!v2_models_lab_slug_fkey(name)")
			.eq("hidden", false)
			.order("released_at", { ascending: false })
			.range(from, to)),
		db.from("v2_labs")
			.select("lab_slug,name")
			.neq("status", "disabled")
			.order("name", { ascending: true }),
		db.from("v2_benchmarks").select("benchmark_id,name,total_models,source_id").order("name", { ascending: true }),
		db.from("v2_providers")
			.select("provider_slug,name,offer_label,offer_scope,provider_family_slug")
			.order("name", { ascending: true }),
		db.from("v2_benchmark_sources").select("source_id,name,publisher,last_matched_count"),
	]);
	for (const result of [organisationsResult, benchmarksResult, providersResult, sourcesResult]) {
		if (result.error) throw result.error;
	}
	const benchmarkRows: Array<{ benchmark_id: string; name: string | null; total_models: number | null; source_id: string | null }> = benchmarksResult.data ?? [];
	// A board's publisher comes from the source it belongs to. Boards that mix hand-entered results with a source's
	// have no source of their own, so they show without one; the directory resolves those from their results.
	const sources = sourcesResult.data ?? [];
	const publisherOf = new Map(sources.map((source) => [source.source_id, source.publisher ?? source.name]));
	// A source that has never matched a model has no public page yet.
	const publishers = [...new Set(sources.filter((source) => (source.last_matched_count ?? 0) > 0).map((source) => source.publisher ?? source.name).filter((name): name is string => Boolean(name)))]
		.sort((left, right) => left.localeCompare(right));
	// Search needs a stable destination, not score coverage. Keep result scans
	// out of this short-lived global index and resolve the version on the page.
	const hasVersionedIndex = benchmarkRows.some((row) => /^aa-intelligence-index-v[1-9]\d*$/.test(row.benchmark_id) && (row.total_models ?? 0) > 0);
	const benchmarkEntries = hasVersionedIndex ? benchmarkRows.filter((row) => !isArtificialAnalysisEntry(row.benchmark_id)) : benchmarkRows;
	if (hasVersionedIndex) {
		benchmarkEntries.push({ benchmark_id: ARTIFICIAL_ANALYSIS_ID, name: "Artificial Analysis", total_models: 0, source_id: null });
	}
	const orderedModels = [...models].sort((left, right) => {
		const leftTime = Date.parse(left.released_at ?? left.announced_at ?? "");
		const rightTime = Date.parse(right.released_at ?? right.announced_at ?? "");
		const safeLeftTime = Number.isFinite(leftTime) ? leftTime : Number.NEGATIVE_INFINITY;
		const safeRightTime = Number.isFinite(rightTime) ? rightTime : Number.NEGATIVE_INFINITY;
		return safeRightTime - safeLeftTime || String(left.name).localeCompare(String(right.name));
	});
	return {
		m: orderedModels.map((model) => [model.model_slug, model.name, (Array.isArray(model.lab) ? model.lab[0] : model.lab)?.name ?? null, `/models/${model.model_slug}`, model.lab_slug, releaseGroupLabel(model.released_at ?? model.announced_at)]),
		o: (organisationsResult.data ?? []).map((organisation) => [organisation.lab_slug, organisation.name || organisation.lab_slug, null, `/organisations/${organisation.lab_slug}`, organisation.lab_slug]),
		b: benchmarkEntries.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "")).map((benchmark) => [
			benchmark.benchmark_id, benchmark.name,
			benchmark.benchmark_id === ARTIFICIAL_ANALYSIS_ID ? "Intelligence, Coding, Agentic, Evaluation Cost" : `${benchmark.total_models ?? 0} models`,
			`/benchmarks/${benchmark.benchmark_id}`,
			benchmark.benchmark_id === ARTIFICIAL_ANALYSIS_ID ? "Artificial Analysis" : (benchmark.source_id ? publisherOf.get(benchmark.source_id) ?? null : null),
			benchmark.total_models ?? 0,
		]),
		bp: publishers,
		p: (providersResult.data ?? []).map((provider) => [
			provider.provider_slug,
			formatProviderOfferDisplayName({
				providerId: provider.provider_slug,
				providerName: provider.name,
				offerLabel: provider.offer_label,
				offerScope: provider.offer_scope as ProviderOfferScope | null,
			}),
			null,
			`/api-providers/${provider.provider_slug}`,
			provider.provider_family_slug ?? provider.provider_slug,
		]),
		s: [],
		c: [],
	};
}

frontendRouter.get("/search", async (c) => {
	try {
		const payload = await v2SearchIndex(c);
		return withPublicCache(c.json(payload), {
			browserTtlSeconds: 0,
			browserStaleWhileRevalidateSeconds: 0,
			cacheTags: ["web-api-search"],
			edgeTtlSeconds: SEARCH_CACHE_SECONDS,
			staleWhileRevalidateSeconds: SEARCH_STALE_SECONDS,
		});
	} catch (error) {
		console.error("[web-api/search] failed", error);
		return c.json({ error: "search_unavailable" }, 503);
	}
});
