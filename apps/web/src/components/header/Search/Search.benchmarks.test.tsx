import { it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EpochLogo } from "@/components/EpochLogo";
import { benchmarkSearchAliases, isEpochSearchResult, isExactBenchmarkAlias, PUBLISHER_ROW_PREFIX, withPublisherRows } from "./Search.benchmarks";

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
	const rows = withPublisherRows(boards, ["Artificial Analysis", "Intelligence (formerly Design Arena)", "Vals AI"]);
	expect(rows.map((row) => [row.id, row.href, row.publisher])).toEqual([
		[`${PUBLISHER_ROW_PREFIX}design-arena`, "/benchmarks/publishers/design-arena", "Intelligence (formerly Design Arena)"],
		[`${PUBLISHER_ROW_PREFIX}vals-ai`, "/benchmarks/publishers/vals-ai", "Vals AI"],
		["artificial-analysis", "/benchmarks/artificial-analysis", "Artificial Analysis"],
		["vals-index", "/benchmarks/vals-index", "Vals AI"],
	]);
});
