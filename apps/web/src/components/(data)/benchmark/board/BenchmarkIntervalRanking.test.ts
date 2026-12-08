import { describe, expect, it } from "vitest";
import type { BoardRow, LeaderboardEntry } from "@/lib/benchmarks/boardResults";
import { intervalDomain, intervalTicks } from "./BenchmarkIntervalRanking";

const entry = (score: number | null, ciLow: number | null, ciHigh: number | null): LeaderboardEntry => ({
	rank: 1,
	others: [],
	best: { score, ciLow, ciHigh } as BoardRow,
});

describe("interval ranking scale", () => {
	it("puts round ticks across the range", () => {
		expect(intervalTicks(829, 2704)).toEqual([1000, 1500, 2000, 2500]);
		expect(intervalTicks(41.2, 78.9)).toEqual([50, 60, 70]);
		expect(intervalTicks(5, 5)).toEqual([5]);
	});

	it("covers every score and bound with a little padding", () => {
		const [min, max] = intervalDomain([entry(2564, 2424, 2704), entry(915, 700, null), entry(null, null, null)]);
		expect(min).toBeLessThan(700);
		expect(max).toBeGreaterThan(2704);
		expect(max - min).toBeLessThan((2704 - 700) * 1.1);
		expect(intervalDomain([])).toEqual([0, 1]);
	});
});
