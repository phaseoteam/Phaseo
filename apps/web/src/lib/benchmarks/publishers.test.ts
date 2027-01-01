import { describe, expect, it } from "vitest";
import type { BenchmarkDirectoryEntry } from "@/lib/fetchers/benchmarks/types";
import { headlineBoards, leadBoards, publisherBoards, publisherHref, publisherSlug, publisherWebsite, summarisePublishers } from "./publishers";

const entry = (id: string, publisher: string | undefined, extra: Partial<BenchmarkDirectoryEntry> = {}): BenchmarkDirectoryEntry => ({
	id,
	name: id,
	higherIsBetter: true,
	publisher,
	models: 10,
	results: 20,
	independent: 20,
	category: "reasoning",
	...extra,
});

describe("publisherSlug", () => {
	it("makes URL names from publisher names", () => {
		expect(publisherSlug("Epoch AI")).toBe("epoch-ai");
		expect(publisherSlug("MathArena (SRI Lab, ETH Zurich)")).toBe("matharena");
		expect(publisherSlug("XLANG Lab, University of Hong Kong")).toBe("xlang-lab-university-of-hong-kong");
		expect(publisherSlug("Håvard Ihle")).toBe("havard-ihle");
		expect(publisherSlug("boggs.tech")).toBe("boggs-tech");
	});

	it("keeps the name people know after a rebrand", () => {
		expect(publisherSlug("Intelligence (formerly Design Arena)")).toBe("design-arena");
	});
});

describe("publisherHref", () => {
	it("sends Artificial Analysis to its dedicated page", () => {
		expect(publisherHref("Artificial Analysis")).toBe("/benchmarks/artificial-analysis");
		expect(publisherHref("Vals AI")).toBe("/benchmarks/publishers/vals-ai");
		expect(publisherHref("Intelligence (formerly Design Arena)")).toBe("/benchmarks/publishers/design-arena");
	});

	it("gives no page to sources without an overall score", () => {
		expect(publisherHref("boggs.tech")).toBeNull();
		expect(publisherHref("Lech Mazur")).toBeNull();
	});
});

describe("publisherBoards", () => {
	const directory = [
		entry("aa-intelligence-index-v4", "Artificial Analysis", { models: 300 }),
		entry("aa-intelligence-index-v5", "Artificial Analysis", { models: 160 }),
		entry("aa-gpqa-diamond", "Artificial Analysis", { models: 200 }),
		entry("aa-output-speed", "Artificial Analysis", { category: "speed", models: 400 }),
		entry("vals-index", "Vals AI"),
		entry("arena-hard", "boggs.tech"),
		entry("curated", undefined),
	];

	it("lists the publisher's boards, indexes first, without superseded index versions", () => {
		const result = publisherBoards(directory, "artificial-analysis");
		expect(result?.publisher).toBe("Artificial Analysis");
		expect(result?.boards.map((board) => [board.id, board.role])).toEqual([
			["aa-intelligence-index-v5", "index"],
			["aa-gpqa-diamond", "evaluation"],
			["aa-output-speed", "performance"],
		]);
	});

	it("returns null for an unknown publisher or a source without an overall score", () => {
		expect(publisherBoards(directory, "nobody")).toBeNull();
		expect(publisherBoards(directory, "boggs-tech")).toBeNull();
	});

	it("leads with indexes, else the widest evaluations, never performance", () => {
		expect(leadBoards(publisherBoards(directory, "artificial-analysis")!.boards).map((board) => board.id)).toEqual(["aa-intelligence-index-v5"]);
		const noIndex = publisherBoards([entry("a", "Epoch AI", { models: 5 }), entry("b", "Epoch AI", { models: 50 }), entry("s", "Epoch AI", { category: "speed", models: 99 })], "epoch-ai")!;
		expect(leadBoards(noIndex.boards).map((board) => board.id)).toEqual(["b", "a"]);
	});
});

describe("summarisePublishers", () => {
	it("counts boards, indexes and results per publisher, most boards first", () => {
		const summaries = summarisePublishers([
			entry("vals-index", "Vals AI", { results: 5, updatedAt: "2026-11-01" }),
			entry("vals-legal", "Vals AI", { category: "legal", results: 7, models: 40, updatedAt: "2026-11-20" }),
			entry("arena-text", "Arena"),
			entry("arena-hard", "boggs.tech"),
			entry("ruler", "Benchmark Heaven"),
			entry("curated", undefined),
		]);
		expect(summaries.map((summary) => summary.publisher)).toEqual(["Vals AI", "Arena"]);
		expect(summaries[0]).toMatchObject({ slug: "vals-ai", href: "/benchmarks/publishers/vals-ai", boards: 2, indexes: 1, results: 12, models: 40, updatedAt: "2026-11-20" });
	});
});

describe("headlineBoards", () => {
	it("picks each main publisher's newest headline index, widest board first, and skips other sources", () => {
		const boards = headlineBoards([
			entry("aa-intelligence-index-v4", "Artificial Analysis", { models: 300 }),
			entry("aa-intelligence-index-v5", "Artificial Analysis", { models: 250 }),
			entry("aa-coding-index-v4", "Artificial Analysis", { models: 280 }),
			entry("lmarena-text", "Arena", { models: 263 }),
			entry("vals-index", "Vals AI", { models: 70 }),
			entry("vals-legal", "Vals AI", { models: 90 }),
			entry("arena-hard", "boggs.tech", { models: 400 }),
		]);
		expect(boards.map(({ summary, board }) => [summary.publisher, board.id])).toEqual([
			["Arena", "lmarena-text"],
			["Artificial Analysis", "aa-intelligence-index-v5"],
			["Vals AI", "vals-index"],
		]);
	});
});

describe("publisherWebsite", () => {
	it("uses the shared origin of the publisher's leaderboards", () => {
		expect(publisherWebsite(["https://www.vals.ai/benchmarks/a2j", "https://www.vals.ai/benchmarks/aime"])).toBe("https://www.vals.ai");
	});

	it("keeps the full address on shared hosts and when sources disagree", () => {
		expect(publisherWebsite(["https://github.com/lechmazur"])).toBe("https://github.com/lechmazur");
		expect(publisherWebsite(["https://kodasdream.github.io/gamefeel-benchmark/"])).toBe("https://kodasdream.github.io/gamefeel-benchmark/");
		expect(publisherWebsite(["https://longtail-swe.com/", "https://swe-rebench.com/"])).toBe("https://longtail-swe.com/");
		expect(publisherWebsite([null, "not a url"])).toBeNull();
	});
});
