import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { buildLeaderboard, toBoardRows } from "@/lib/benchmarks/boardResults";
import { headlineBoards } from "@/lib/benchmarks/publishers";
import { fetchFrontendBenchmark, fetchFrontendBenchmarkDirectory } from "@/lib/fetchers/frontend/fetchPublicCatalog";

/** How many leading models each overall score lists on the benchmarks page. */
const LEADERS = 3;

export type OverallLeader = { rank: number | null; modelId: string; modelName: string; organisationId: string | null; score: number; selfReported: boolean };
export type OverallBoard = {
	publisher: string;
	href: string;
	/** How many boards the publisher has, for the link to its page. */
	boards: number;
	boardId: string;
	boardName: string;
	models: number;
	unit: string | null;
	type: string | null;
	higherIsBetter: boolean;
	leaders: OverallLeader[];
};

/**
 * The main publishers' overall scores with each one's leading models, built on the server so only the top three
 * reach the page rather than every board's full results.
 */
export const getOverallBoards = createServerFn({ method: "GET" }).handler(async (): Promise<OverallBoard[]> => {
	const directory = await fetchFrontendBenchmarkDirectory().catch(() => []);
	const headlines = headlineBoards(directory);
	const pages = await Promise.all(headlines.map(({ board }) => fetchFrontendBenchmark(board.id).catch(() => null)));
	return headlines.flatMap(({ summary, board }, index) => {
		const page = pages[index];
		if (!page) return [];
		const leaders = buildLeaderboard(toBoardRows(page), { higherIsBetter: board.higherIsBetter })
			.filter((entry) => entry.best.score != null)
			.slice(0, LEADERS)
			.map(({ rank, best }) => ({ rank, modelId: best.modelId, modelName: best.modelName, organisationId: best.organisationId, score: best.score!, selfReported: best.selfReported }));
		return leaders.length ? [{
			publisher: summary.publisher,
			href: summary.href,
			boards: summary.boards,
			boardId: board.id,
			boardName: board.name,
			models: board.models,
			unit: board.unit ?? null,
			type: board.type ?? null,
			higherIsBetter: board.higherIsBetter,
			leaders,
		}] : [];
	});
});

export const overallBoardsQuery = () =>
	queryOptions({
		queryKey: ["public-catalog", "benchmark-overall"],
		queryFn: () => getOverallBoards(),
	});
