import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { buildLeaderboard, toBoardRows } from "@/lib/benchmarks/boardResults";
import { leadBoards, publisherBoards, publisherWebsite, summarisePublishers, type PublisherBoard } from "@/lib/benchmarks/publishers";
import { fetchFrontendBenchmark, fetchFrontendBenchmarkDirectory } from "@/lib/fetchers/frontend/fetchPublicCatalog";

/** How many leading models each lead board shows. */
const LEADERS = 5;

export type PublisherLeader = { rank: number | null; modelId: string; modelName: string; organisationId: string | null; score: number | null };
export type PublisherLeadBoard = PublisherBoard & { leaders: PublisherLeader[] };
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
				const leaders = buildLeaderboard(toBoardRows(page), { higherIsBetter: board.higherIsBetter })
					.slice(0, LEADERS)
					.map((entry) => ({ rank: entry.rank, modelId: entry.best.modelId, modelName: entry.best.modelName, organisationId: entry.best.organisationId, score: entry.best.score }));
				return leaders.length ? [{ ...board, leaders }] : [];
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
