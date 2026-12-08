import type { BenchmarkDirectoryEntry } from "@/lib/fetchers/benchmarks/types";
import { INDEX_DEFINITIONS, isMainPublisher, normalizeCategory, publisherRole, type BenchmarkCategory, type PublisherRole } from "@/lib/benchmarks/boardResults";

/** Publishers with a page of their own elsewhere on the site, which their publisher links lead to instead. */
const DEDICATED_PAGES: Readonly<Record<string, string>> = { "Artificial Analysis": "/benchmarks/artificial-analysis" };

/** URL names kept from before a rebrand, so the page is found by the name people know. */
const SLUG_OVERRIDES: Readonly<Record<string, string>> = { "Intelligence (formerly Design Arena)": "design-arena" };

/**
 * A publisher's URL name: "Epoch AI" is "epoch-ai", "MathArena (SRI Lab, ETH Zurich)" is "matharena", "Håvard Ihle"
 * is "havard-ihle". A trailing bracketed note (team, former name) is dropped.
 */
export function publisherSlug(publisher: string): string {
	const override = SLUG_OVERRIDES[publisher];
	if (override) return override;
	const slug = publisher
		.replace(/\s*\([^)]*\)\s*$/, "")
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "publisher";
}

/**
 * Where a publisher's name links on the site: its dedicated page if it has one, else its publisher page. Only the main
 * publishers have one; any other source gives `null`, and its name stays plain text.
 */
export function publisherHref(publisher: string): string | null {
	if (!isMainPublisher(publisher)) return null;
	return DEDICATED_PAGES[publisher] ?? `/benchmarks/publishers/${publisherSlug(publisher)}`;
}

export type PublisherBoard = {
	id: string;
	name: string;
	category: BenchmarkCategory;
	role: PublisherRole;
	models: number;
	results: number;
	higherIsBetter: boolean;
	unit?: string;
	type?: string;
	sourceId?: string;
	sourceName?: string;
	updatedAt?: string;
};

export type PublisherSummary = {
	publisher: string;
	slug: string;
	href: string;
	boards: number;
	indexes: number;
	results: number;
	/** The most models any one of its boards covers. */
	models: number;
	updatedAt: string | null;
	categories: BenchmarkCategory[];
};

const ROLE_ORDER: Record<PublisherRole, number> = { index: 0, evaluation: 1, performance: 2 };

function indexOrder(id: string) {
	const position = INDEX_DEFINITIONS.findIndex((definition) => definition.match(id) !== null);
	return position < 0 ? INDEX_DEFINITIONS.length : position;
}

/** Older versions of a versioned headline index (AA Intelligence v4 beside v5), which the publisher's page leaves out. */
function supersededIndexIds(entries: Array<{ id: string }>): Set<string> {
	const superseded = new Set<string>();
	for (const definition of INDEX_DEFINITIONS) {
		const versions = entries.flatMap((entry) => {
			const version = definition.match(entry.id);
			return version === null ? [] : [{ id: entry.id, version }];
		}).sort((a, b) => b.version - a.version);
		for (const older of versions.slice(1)) superseded.add(older.id);
	}
	return superseded;
}

function toBoard(entry: BenchmarkDirectoryEntry): PublisherBoard {
	const category = normalizeCategory(entry.category);
	return {
		id: entry.id,
		name: entry.name,
		category,
		role: publisherRole({ benchmarkId: entry.id, category }),
		models: entry.models,
		results: entry.results,
		higherIsBetter: entry.higherIsBetter,
		unit: entry.unit,
		type: entry.type,
		sourceId: entry.sourceId,
		sourceName: entry.sourceName,
		updatedAt: entry.updatedAt,
	};
}

/** A main publisher's boards from the benchmarks directory: indexes first (headline order), then by reach. */
export function publisherBoards(directory: BenchmarkDirectoryEntry[], slug: string): { publisher: string; boards: PublisherBoard[] } | null {
	const entries = directory.filter((entry) => isMainPublisher(entry.publisher) && publisherSlug(entry.publisher!) === slug);
	if (!entries.length) return null;
	const superseded = supersededIndexIds(entries);
	const boards = entries
		.filter((entry) => !superseded.has(entry.id))
		.map(toBoard)
		.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || indexOrder(a.id) - indexOrder(b.id) || b.models - a.models || a.name.localeCompare(b.name));
	// Several publishers could share a slug in principle; the one with most boards owns the page.
	const counts = new Map<string, number>();
	for (const entry of entries) counts.set(entry.publisher!, (counts.get(entry.publisher!) ?? 0) + 1);
	const publisher = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
	return { publisher, boards: boards.filter((board) => entries.find((entry) => entry.id === board.id)?.publisher === publisher) };
}

/**
 * The boards a publisher's page leads with: its indexes, or its widest evaluations when it has no index. Speed and
 * price measurements are never leaders.
 */
export function leadBoards(boards: PublisherBoard[], limit = 4): PublisherBoard[] {
	const ranked = boards.filter((board) => board.role !== "performance" && board.models > 0);
	const indexes = ranked.filter((board) => board.role === "index");
	return (indexes.length ? indexes : [...ranked].sort((a, b) => b.models - a.models)).slice(0, limit);
}

/** Every main publisher in the directory, most boards first. */
export function summarisePublishers(directory: BenchmarkDirectoryEntry[]): PublisherSummary[] {
	const groups = new Map<string, BenchmarkDirectoryEntry[]>();
	for (const entry of directory) {
		if (!entry.publisher || !isMainPublisher(entry.publisher)) continue;
		groups.set(entry.publisher, [...(groups.get(entry.publisher) ?? []), entry]);
	}
	return [...groups.entries()].map(([publisher, entries]) => {
		const superseded = supersededIndexIds(entries);
		const boards = entries.filter((entry) => !superseded.has(entry.id)).map(toBoard);
		const categories = new Map<BenchmarkCategory, number>();
		for (const board of boards) if (board.role !== "performance") categories.set(board.category, (categories.get(board.category) ?? 0) + 1);
		return {
			publisher,
			slug: publisherSlug(publisher),
			href: publisherHref(publisher)!,
			boards: boards.length,
			indexes: boards.filter((board) => board.role === "index").length,
			results: boards.reduce((sum, board) => sum + board.results, 0),
			models: Math.max(0, ...boards.map((board) => board.models)),
			updatedAt: boards.map((board) => board.updatedAt ?? "").sort().at(-1) || null,
			categories: [...categories.entries()].sort((a, b) => b[1] - a[1]).map(([category]) => category),
		};
	}).sort((a, b) => b.boards - a.boards || b.results - a.results || a.publisher.localeCompare(b.publisher));
}

/**
 * Each main publisher's headline board, the overall score it's known for: its first index in INDEX_DEFINITIONS that the
 * directory has, newest version. Widest board first, so no one publisher leads by default.
 */
export function headlineBoards(directory: BenchmarkDirectoryEntry[]): Array<{ summary: PublisherSummary; board: BenchmarkDirectoryEntry }> {
	const summaries = summarisePublishers(directory);
	return summaries.flatMap((summary) => {
		for (const definition of INDEX_DEFINITIONS.filter((candidate) => candidate.publisher === summary.publisher)) {
			const board = directory
				.flatMap((entry) => {
					const version = definition.match(entry.id);
					return version === null || entry.models <= 0 ? [] : [{ entry, version }];
				})
				.sort((a, b) => b.version - a.version)[0]?.entry;
			if (board) return [{ summary, board }];
		}
		return [];
	}).sort((a, b) => b.board.models - a.board.models || a.summary.publisher.localeCompare(b.summary.publisher));
}

/** Hosts that serve many publishers' pages; a publisher's own site is its full URL there, not the host. */
const SHARED_HOSTS = new Set(["github.com", "huggingface.co", "www.kaggle.com", "kaggle.com"]);

/**
 * The publisher's website from its sources' leaderboard URLs: their shared origin when they agree, else the first
 * URL. "https://www.vals.ai/benchmarks/a2j" gives "https://www.vals.ai".
 */
export function publisherWebsite(urls: Array<string | null | undefined>): string | null {
	const parsed = urls.flatMap((value) => {
		try {
			return value ? [new URL(value)] : [];
		} catch {
			return [];
		}
	});
	if (!parsed.length) return null;
	const origins = new Set(parsed.map((url) => url.origin));
	if (origins.size === 1 && !SHARED_HOSTS.has(parsed[0].hostname) && !parsed[0].hostname.endsWith(".github.io")) return parsed[0].origin;
	return parsed[0].href;
}
