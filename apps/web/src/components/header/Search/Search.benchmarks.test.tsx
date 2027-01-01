import { it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EpochLogo } from "@/components/EpochLogo";
import { benchmarkRowPublisher, benchmarkSearchAliases, isEpochSearchResult, isExactBenchmarkAlias, PUBLISHER_ROW_PREFIX, rankBenchmarks, withPublisherRows } from "./Search.benchmarks";

it.each(["/benchmarks/epoch-capabilities-index", "/fr-FR/benchmarks/epoch-capabilities-index?eciView=range"])("recognises the ECI dashboard at %s", (href) => {
	expect(isEpochSearchResult(href)).toBe(true);
	expect(benchmarkSearchAliases(href)).toEqual(expect.arrayContaining(["ECI", "Epoch AI", "Epoch Capabilities Index"]));
});
it.each(["/benchmarks/epoch-capabilities-index-other", "/benchmarks/artificial-analysis", "/models/epoch"])("does not apply ECI branding to %s", (href) => {
	expect(isEpochSearchResult(href)).toBe(false);
	expect(benchmarkSearchAliases(href)).toEqual([]);
});
it("uses the real Epoch artwork with a symbol-only viewport", () => {
	const html = renderToStaticMarkup(<EpochLogo />);
	expect(html).toContain('href="/benchmarks/epoch-ai.svg"');
	expect(html).toContain('viewBox="0 0 28 28"');
});

it("prioritises exact benchmark aliases without boosting incidental substrings", () => {
	expect(isExactBenchmarkAlias("/benchmarks/epoch-capabilities-index", " ECI ")).toBe(true);
	expect(isExactBenchmarkAlias("/benchmarks/epoch-capabilities-index", "epoch ai")).toBe(true);
	expect(isExactBenchmarkAlias("/benchmarks/epoch-capabilities-index", "ci")).toBe(false);
	expect(isExactBenchmarkAlias("/models/decision", "ECI")).toBe(false);
});

it("lists each publisher ahead of its boards, linking to its page, and never twice", () => {
	const boards = [
		{ id: "artificial-analysis", title: "Artificial Analysis", subtitle: null, href: "/benchmarks/artificial-analysis", publisher: "Artificial Analysis" },
		{ id: "vals-index", title: "Vals Index", subtitle: "38 models", href: "/benchmarks/vals-index", publisher: "Vals AI" },
	];
	const rows = withPublisherRows(boards, ["Artificial Analysis", "boggs.tech", "Intelligence (formerly Design Arena)", "Vals AI"]);
	expect(rows.map((row) => [row.id, row.href, row.publisher])).toEqual([
		[`${PUBLISHER_ROW_PREFIX}design-arena`, "/benchmarks/publishers/design-arena", "Intelligence (formerly Design Arena)"],
		[`${PUBLISHER_ROW_PREFIX}vals-ai`, "/benchmarks/publishers/vals-ai", "Vals AI"],
		["artificial-analysis", "/benchmarks/artificial-analysis", "Artificial Analysis"],
		["vals-index", "/benchmarks/vals-index", "Vals AI"],
	]);
});

it("orders a publisher, then its headline index, then other indexes, then boards by models", () => {
	const board = (id: string, title: string, models: number) => ({ id, title, subtitle: null, href: `/benchmarks/${id}`, publisher: "Epoch AI", models });
	const ranked = rankBenchmarks([
		board("epoch-chess-puzzles", "Chess Puzzles (Epoch AI)", 99),
		board("gpqa-diamond-epoch", "GPQA Diamond (Epoch AI run)", 183),
		board("vals-finance-index", "Finance Index", 39),
		board("epoch-capabilities-index", "Epoch Capabilities Index", 160),
		{ id: `${PUBLISHER_ROW_PREFIX}epoch-ai`, title: "Epoch AI", subtitle: null, href: "/benchmarks/publishers/epoch-ai", publisher: "Epoch AI" },
	]);
	expect(ranked.map((item) => item.title)).toEqual(["Epoch AI", "Epoch Capabilities Index", "Finance Index", "GPQA Diamond (Epoch AI run)", "Chess Puzzles (Epoch AI)"]);
});

it("shows only main publishers' logos, and brands AA and the ECI when the index payload has no publisher", () => {
	expect(benchmarkRowPublisher({ href: "/benchmarks/artificial-analysis" })).toBe("Artificial Analysis");
	expect(benchmarkRowPublisher({ href: "/benchmarks/aa-hle" })).toBe("Artificial Analysis");
	expect(benchmarkRowPublisher({ href: "/benchmarks/epoch-capabilities-index" })).toBe("Epoch AI");
	expect(benchmarkRowPublisher({ href: "/benchmarks/gpqa" })).toBeNull();
	expect(benchmarkRowPublisher({ href: "/benchmarks/gpqa", publisher: "Vals AI" })).toBe("Vals AI");
	expect(benchmarkRowPublisher({ href: "/benchmarks/arena-hard", publisher: "boggs.tech" })).toBeNull();
});
