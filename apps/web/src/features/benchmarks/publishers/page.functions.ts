import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { buildLeaderboard, neighbourWindow, toBoardRows, type BoardRow, type LeaderboardEntry } from "@/lib/benchmarks/boardResults";
import { leadBoards, publisherBoards, publisherWebsite, summarisePublishers, type PublisherBoard } from "@/lib/benchmarks/publishers";
import { fetchFrontendBenchmark, fetchFrontendBenchmarkDirectory } from "@/lib/fetchers/frontend/fetchPublicCatalog";

/** How many leading models each lead board shows. */
const LEADERS = 5;

export type PublisherLeader = { rank: number | null; modelId: string; modelName: string; organisationId: string | null; organisationColour: string | null; score: number | null; barWidth: number };
/** A lead board with its top models and, for the chart, every model's best result (configurations left out). */
export type PublisherLeadBoard = PublisherBoard & { leaders: PublisherLeader[]; chart: LeaderboardEntry[] };

/** Only what the score chart reads; the rest of a row stays on the board's own page. */
function chartRow(row: BoardRow): BoardRow {
	return {
		...row,
		harness: null, config: null, variant: null, ciLow: null, ciHigh: null, durationSeconds: null, outputTokens: null,
		observedOn: null, link: null, note: null, sourceId: null, organisationName: null,
	};
}
export type PublisherPageData = {
	publisher: string;
	slug: string;
	website: string | null;
	attribution: string | null;
	boards: PublisherBoard[];
	leads: PublisherLeadBoard[];
	/** Every board's results added up, and the most models any one board covers. */
	results: number;
	models: number;
	updatedAt: string | null;
};

/**
 * One publisher's page, built on the server from the cached benchmarks directory and its lead boards, so only the
 * summary reaches the page rather than every board's full results.
 */
export const getPublisherPageData = createServerFn({ method: "GET" })
	.validator((slug: string) => slug)
	.handler(async ({ data: slug }): Promise<PublisherPageData | null> => {
		const directory = await fetchFrontendBenchmarkDirectory().catch(() => []);
		const found = publisherBoards(directory, slug);
		if (!found) return null;
		const leads = leadBoards(found.boards);
		const pages = await Promise.all(leads.map((board) => fetchFrontendBenchmark(board.id).catch(() => null)));
		const sources = pages.flatMap((page) => page?.sources ?? []).filter((source) => (source.publisher ?? source.name) === found.publisher);
		const summary = summarisePublishers(directory).find((item) => item.slug === slug);
		return {
			publisher: found.publisher,
			slug,
			website: publisherWebsite(sources.map((source) => source.url)),
			attribution: sources.find((source) => source.attribution)?.attribution ?? null,
			boards: found.boards,
			leads: leads.flatMap((board, index) => {
				const page = pages[index];
				if (!page) return [];
				const entries = buildLeaderboard(toBoardRows(page), { higherIsBetter: board.higherIsBetter });
				// Bars are scaled within the top five, like the model page's nearby-model chart, so close scores still differ.
				const top = entries.slice(0, LEADERS);
				const widths = new Map(neighbourWindow(top, top[0]?.best.modelId ?? "", { around: LEADERS, higherIsBetter: board.higherIsBetter }).entries.map((item) => [item.entry.best.modelId, item.width]));
				const leaders = top.map((entry) => ({
					rank: entry.rank,
					modelId: entry.best.modelId,
					modelName: entry.best.modelName,
					organisationId: entry.best.organisationId,
					organisationColour: entry.best.organisationColour,
					score: entry.best.score,
					barWidth: widths.get(entry.best.modelId) ?? 0,
				}));
				const chart = entries.filter((entry) => entry.best.score != null).map((entry) => ({ rank: entry.rank, best: chartRow(entry.best), others: [] }));
				return leaders.length ? [{ ...board, leaders, chart }] : [];
			}),
			results: summary?.results ?? 0,
			models: summary?.models ?? 0,
			updatedAt: summary?.updatedAt ?? null,
		};
	});

export const publisherPageQuery = (slug: string) =>
	queryOptions({
		queryKey: ["public-catalog", "benchmark-publisher", slug],
		queryFn: () => getPublisherPageData({ data: slug }),
	});

/** Every publisher with boards in the directory. */
export const publishersQuery = () =>
	queryOptions({
		queryKey: ["public-catalog", "benchmark-publishers"],
		queryFn: async () => summarisePublishers(await fetchFrontendBenchmarkDirectory().catch(() => [])),
	});
