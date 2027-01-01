import assert from "node:assert/strict";
import test from "node:test";
import { progressIndexRows, staleProgressResultIds, unownedProgressResultIds } from "./progress-index";

const anchors = [
	{ id: "076f2674-bc4b-4925-be59-50832eb8c090", name: "o3-mini (High)", score: 220 },
	{ id: "1f054429-397e-4fdb-9e71-67bc92c1735e", name: "GPT-5.5 (Xhigh)", score: 320 },
];

test("keeps matched configurations with their variant, highest first", () => {
	const models = [...anchors, { id: "a", name: "Model (Max)", score: 350.5 }, { id: "b", name: "Model (Low)", score: 325 }, { id: "c", name: "Unmatched", score: 300 }, { id: "d", name: "Unscored", score: null }];
	const owners = new Map([["a", "lab/model"], ["b", "lab/model"], ["d", "lab/other"]]);
	const { rows, scored } = progressIndexRows(models, owners, new Map([["a", "max"], ["b", "low"]]));
	assert.equal(scored, 5);
	assert.deepEqual(rows.map((row) => [row.modelSlug, row.variant, row.score]), [["lab/model", "max", 350.5], ["lab/model", "low", 325]]);
});

test("reads the progressIndex field AA has published since 2026-11-26", () => {
	const current = [...anchors.map(({ score, ...model }) => ({ ...model, progressIndex: score })), { id: "a", name: "Model (Max)", progressIndex: 359.1, intelligenceIndex: 80 }, { id: "b", name: "Unscored", progressIndex: null }];
	const { rows, scored } = progressIndexRows(current, new Map([["a", "lab/model"], ["b", "lab/model"]]), new Map([["a", "max"]]));
	assert.equal(scored, 3);
	assert.deepEqual(rows.map((row) => [row.modelSlug, row.variant, row.score]), [["lab/model", "max", 359.1]]);
	assert.throws(() => progressIndexRows([{ id: anchors[0].id, progressIndex: 221 }, anchors[1]], new Map(), new Map()), /anchor/);
});

test("refuses a payload whose scale anchors moved", () => {
	assert.throws(() => progressIndexRows([anchors[0], { ...anchors[1], score: 57 }], new Map(), new Map()), /anchor/);
	assert.throws(() => progressIndexRows([anchors[0]], new Map(), new Map()), /anchor/);
});

test("retires rows absent from the latest fit but refuses a collapsed run", () => {
	assert.deepEqual(staleProgressResultIds(["1", "2", "3"], ["1", "2", "4"]), ["3"]);
	assert.deepEqual(staleProgressResultIds([], ["1"]), []);
	assert.throws(() => staleProgressResultIds(["1", "2", "3"], ["1"]), /refusing/);
});

test("a configuration AA still scores but no model owns keeps its earlier result", () => {
	// "b" lost its owner to a mapping conflict, "gone" was dropped from AA's fit, "a" is owned and incoming.
	const models = [...anchors, { id: "a", name: "A", score: 330 }, { id: "b", name: "B", score: 340 }, { id: "unscored", name: "U", score: null }];
	const owners = new Map([["a", "lab/a"]]);
	const { rows, scoredIds } = progressIndexRows(models, owners, new Map());
	assert.deepEqual(rows.map((row) => row.sourceId), ["a"]);
	const key = (model: string, source: string) => `${model}:aa-progress-index-v1:${source}`;
	const active = [
		{ result_id: "r-a", result_key: key("lab/a", "a") },
		{ result_id: "r-b", result_key: key("lab/b", "b") },
		{ result_id: "r-gone", result_key: key("lab/gone", "gone") },
		{ result_id: "r-other", result_key: "lab/c:other-benchmark:b" },
		{ result_id: "r-null", result_key: null },
	];
	const kept = unownedProgressResultIds(active, scoredIds, owners);
	assert.deepEqual(kept, ["r-b"]);
	// Only the dropped configuration retires; the guard still counts the rest as active.
	const stale = staleProgressResultIds(active.filter((row) => !kept.includes(row.result_id)).map((row) => row.result_id), ["r-a", "r-other", "r-null"]);
	assert.deepEqual(stale, ["r-gone"]);
	// Once "b" has an owner again it is incoming and owned, not kept.
	assert.deepEqual(unownedProgressResultIds(active, scoredIds, new Map([["a", "lab/a"], ["b", "lab/b"]])), []);
});
