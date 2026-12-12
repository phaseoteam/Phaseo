import { parseNumber } from "../parse";
import type { BenchmarkSource, SourceObservation } from "../types";

const SITE = "https://rolandgao.com/blog/gobench/";
const FEED = "https://raw.githubusercontent.com/RolandGao/gobench/main/log/summary/benchmark.json";
// Track 1 is the language-model board; tracks 2 and 3 rate Go engines and an opening book.
const TRACK_ID = 1;

type GoBenchResult = {
	model?: string;
	reasoning_setting?: string;
	elo?: number;
	ci95_low?: number;
	ci95_high?: number;
	games_scored?: number;
	wins?: number;
	draws?: number;
	losses?: number;
	run_url?: string;
	cost_usd_per_move?: number;
	seconds_per_move?: number;
};

/** `ratings_as_of` dates the joint fit every Elo and interval comes from. */
type GoBenchFeed = { ratings_as_of?: string; tracks?: Array<{ id?: number; results?: GoBenchResult[] }> };

/** GoBench's reasoning settings ("Low", "High", "Extra high", "Max") as effort ids. */
export function goBenchEffort(setting: string | undefined): string | undefined {
	const text = (setting ?? "").toLowerCase().replace(/[\s_-]+/g, " ").trim();
	if (text === "extra high" || text === "xhigh") return "xhigh";
	if (text === "none" || text === "off") return "none";
	return ["minimal", "low", "medium", "high", "max"].includes(text) ? text : undefined;
}

export function parseGoBench(feed: GoBenchFeed): SourceObservation[] {
	const track = feed.tracks?.find((candidate) => candidate.id === TRACK_ID);
	if (!track || !Array.isArray(track.results)) throw new Error("GoBench format changed: expected tracks[id=1].results.");
	const observedOn = feed.ratings_as_of?.slice(0, 10) || undefined;
	return track.results.flatMap((row): SourceObservation[] => {
		const value = parseNumber(row.elo);
		const label = row.model?.trim();
		if (value === null || !label) return [];
		const games = parseNumber(row.games_scored);
		const record = [row.wins, row.draws, row.losses].every((count) => typeof count === "number") ? ` (${row.wins}-${row.draws}-${row.losses})` : "";
		return [{
			benchmarkId: "gobench-track-1",
			label,
			effort: goBenchEffort(row.reasoning_setting),
			value,
			ciLow: parseNumber(row.ci95_low) ?? undefined,
			ciHigh: parseNumber(row.ci95_high) ?? undefined,
			costUsd: parseNumber(row.cost_usd_per_move) ?? undefined,
			durationSeconds: parseNumber(row.seconds_per_move) ?? undefined,
			observedOn,
			note: games ? `${games} games${record}` : undefined,
			url: row.run_url || undefined,
		}];
	});
}

export const gobench: BenchmarkSource = {
	id: "gobench",
	name: "GoBench",
	publisher: "Roland Gao",
	url: SITE,
	attribution: "GoBench by Roland Gao (rolandgao.com/blog/gobench), results MIT licensed",
	minRows: 25,
	benchmarks: [
		{
			id: "gobench-track-1",
			name: "GoBench Track 1",
			url: SITE,
			category: "games",
			type: "numerical",
			higherIsBetter: true,
			unit: "Elo",
			description: "The model plays complete 9×9 Go games move by move through the API, with the game's conversation history and no tools, against a calibrated ladder of KataGo opponents. Elo from a joint Bradley–Terry fit anchored at a random player (0 Elo), with a 95% interval, per model and reasoning setting, plus cost and time per move.",
		},
	],
	async fetch(ctx) {
		return parseGoBench(await ctx.fetchJson<GoBenchFeed>(FEED));
	},
};
