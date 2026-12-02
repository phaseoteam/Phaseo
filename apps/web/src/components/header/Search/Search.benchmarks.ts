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
 * Each publisher as a row of its own, ahead of the boards so "Vals" finds Vals AI before Vals Index, which
 * matches as well. A publisher whose page is already a row (Artificial Analysis) isn't listed twice.
 */
export function withPublisherRows(boards: SearchData["benchmarks"], publishers: readonly string[]): SearchData["benchmarks"] {
	const hrefs = new Set(boards.map((board) => board.href));
	const rows = publishers
		.filter((publisher) => !hrefs.has(publisherHref(publisher)))
		.map((publisher) => ({ id: `${PUBLISHER_ROW_PREFIX}${publisherSlug(publisher)}`, title: publisher, subtitle: null, href: publisherHref(publisher), publisher }));
	return [...rows, ...boards];
}
