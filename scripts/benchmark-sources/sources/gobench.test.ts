import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { goBenchEffort, parseGoBench } from "./gobench";

describe("GoBench", () => {
	it("reads Track 1 only, with effort, interval, cost, time and game record", () => {
		const rows = parseGoBench({
			ratings_as_of: "2026-12-05T17:22:16+00:00",
			tracks: [
				{
					id: 1,
					results: [
						{ model: "GPT-6.2 Astra", reasoning_setting: "Extra high", elo: 2363.4, ci95_low: 2230.1, ci95_high: 2496.7, games_scored: 30, wins: 17, draws: 1, losses: 12, run_url: "https://example.test/run.json", cost_usd_per_move: 0.05, seconds_per_move: 41.2 },
						{ model: "Claude Fable 5.2", reasoning_setting: "High", elo: 2563.8, games_scored: 30 },
						{ model: "DeepSeek-V4.1-Flash-1017", reasoning_setting: "Max", elo: 1632.1 },
						{ model: "", reasoning_setting: "High", elo: 1000 },
						{ model: "No score", reasoning_setting: "High" },
					],
				},
				{ id: 2, results: [{ model: "KataGo b28", reasoning_setting: "high", elo: 3861 }] },
			],
		});
		assert.deepEqual(rows.map((row) => [row.label, row.effort, Math.round(row.value)]), [
			["GPT-6.2 Astra", "xhigh", 2363],
			["Claude Fable 5.2", "high", 2564],
			["DeepSeek-V4.1-Flash-1017", "max", 1632],
		]);
		assert.equal(rows[0].benchmarkId, "gobench-track-1");
		assert.equal(rows[0].ciLow, 2230.1);
		assert.equal(rows[0].ciHigh, 2496.7);
		assert.equal(rows[0].costUsd, 0.05);
		assert.equal(rows[0].durationSeconds, 41.2);
		// Every Elo comes from the dated joint fit, not from when the model's own games finished.
		assert.equal(rows[0].observedOn, "2026-12-05");
		assert.equal(rows[1].observedOn, "2026-12-05");
		assert.equal(rows[0].note, "30 games (17-1-12)");
		assert.equal(rows[0].url, "https://example.test/run.json");
		assert.equal(rows[1].note, "30 games");
		assert.equal(rows[2].note, undefined);
	});

	it("maps reasoning settings to effort ids", () => {
		assert.equal(goBenchEffort("Low"), "low");
		assert.equal(goBenchEffort("Extra high"), "xhigh");
		assert.equal(goBenchEffort("extra_high"), "xhigh");
		assert.equal(goBenchEffort("Max"), "max");
		assert.equal(goBenchEffort("Default"), undefined);
		assert.equal(goBenchEffort(undefined), undefined);
	});

	it("refuses a feed without Track 1", () => {
		assert.throws(() => parseGoBench({ tracks: [{ id: 2, results: [] }] }), /GoBench format changed/);
		assert.throws(() => parseGoBench({}), /GoBench format changed/);
	});
});
