import { isHeadlineIndex, isMainPublisher } from "@/lib/benchmarks/boardResults";
import { publisherHref, publisherSlug } from "@/lib/benchmarks/publishers";
import type { SearchData } from "@/lib/fetchers/search/types";

export function isEpochSearchResult(href: string) {
	return /\/benchmarks\/epoch-capabilities-index(?:[/?#]|$)/.test(href);
}

export function benchmarkSearchAliases(href: string) {
	return isEpochSearchResult(href) ? ["ECI", "Epoch AI", "Epoch Capabilities Index"] : [];
}

export function isExactBenchmarkAlias(href: string, term: string) {
	return benchmarkSearchAliases(href).some((alias) => alias.toLowerCase() === term.trim().toLowerCase());
}

/** The id prefix of a publisher's own row among the benchmarks. */
export const PUBLISHER_ROW_PREFIX = "benchmark-publisher:";

/**
 * Each main publisher as a row of its own, ahead of the boards so "Vals" finds Vals AI before Vals Index, which
 * matches as well. Other sources get no row: their boards are benchmarks in their own right. A publisher whose page
 * is already a row (Artificial Analysis) isn't listed twice.
 */
export function withPublisherRows(boards: SearchData["benchmarks"], publishers: readonly string[]): SearchData["benchmarks"] {
	const hrefs = new Set(boards.map((board) => board.href));
	const rows = publishers.flatMap((publisher) => {
		const href = publisherHref(publisher);
		return href && !hrefs.has(href) ? [{ id: `${PUBLISHER_ROW_PREFIX}${publisherSlug(publisher)}`, title: publisher, subtitle: null, href, publisher }] : [];
	});
	return [...rows, ...boards];
}

function isArtificialAnalysisResult(href: string) {
	return /\/benchmarks\/(?:artificial-analysis|aa-[^/?#]+)(?:[/?#]|$)/.test(href);
}

/**
 * Whose logo a benchmark row shows: a main publisher's, else none. Index payloads from before boards carried their
 * publisher still brand AA and the ECI.
 */
export function benchmarkRowPublisher(item: { publisher?: string | null; href?: string }): string | null {
	if (item.publisher) return isMainPublisher(item.publisher) ? item.publisher : null;
	const href = item.href ?? "";
	return isArtificialAnalysisResult(href) ? "Artificial Analysis" : isEpochSearchResult(href) ? "Epoch AI" : null;
}

/**
 * How established a benchmark row is: a publisher, then a publisher's headline index (AA Intelligence, the ECI,
 * the Vals Index), then its other indexes, then everything else.
 */
function standing(item: SearchData["benchmarks"][number]): number {
	if (item.id.startsWith(PUBLISHER_ROW_PREFIX)) return 3;
	if (isHeadlineIndex(item.id) || isArtificialAnalysisResult(item.href)) return 2;
	return /(^|-)index(-v\d+)?$/.test(item.id) ? 1 : 0;
}

/**
 * Benchmarks in the order search shows equally good matches: by standing, then by how many models they cover, so
 * "epoch" lists Epoch AI, then the ECI, then Epoch's widest boards.
 */
export function rankBenchmarks(items: SearchData["benchmarks"]): SearchData["benchmarks"] {
	return [...items].sort((a, b) => standing(b) - standing(a) || (b.models ?? 0) - (a.models ?? 0) || a.title.localeCompare(b.title));
}
