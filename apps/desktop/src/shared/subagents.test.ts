import { describe, expect, it } from "vitest";
import type { TaskOverview } from "./workspaceOverview";
import { autoOpenSubagents, needsInput, stopAllPlan, subagentInputFor, subagentTree, subagentTreeLines } from "./subagents";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 10, minute)).toISOString();
let order = 0;
const task = (id: string, parent: string | undefined, status: TaskOverview["status"], extra: Partial<TaskOverview> = {}): TaskOverview => ({
	id, title: id, harness: "phaseo", model: "m", mode: "code", status, pinned: false, archived: false, createdAt: at(order++), updatedAt: at(0), revision: 1, attentionKey: "",
	approvalsCount: 0, answersCount: 0, ...(parent ? { delegation: { parentTaskId: parent, requestId: id } } : {}), ...extra,
} as TaskOverview);

describe("subagents", () => {
	const tasks = [
		task("parent", undefined, "idle"),
		task("a", "parent", "running"),
		task("a1", "a", "waiting", { approvalsCount: 1 }),
		task("b", "parent", "completed"),
		task("b1", "b", "running"),
		task("side", "parent", "running", { delegation: { parentTaskId: "parent", requestId: "side", kind: "side" } as TaskOverview["delegation"] }),
		task("gone", "parent", "running", { archived: true }),
		task("other", undefined, "running"),
	];

	it("lists a chat's agents depth first, without side chats or archived ones", () => {
		expect(subagentTree(tasks, "parent").map(({ task, depth }) => [task.id, depth])).toEqual([["a", 0], ["a1", 1], ["b", 0], ["b1", 1]]);
		expect(subagentTree(tasks, "other")).toEqual([]);
	});

	it("knows when an agent needs input", () => {
		expect(tasks.filter(needsInput).map(value => value.id)).toEqual(["a1"]);
		expect(needsInput(task("q", undefined, "idle", { answersCount: 2 }))).toBe(true);
	});

	it("marks every chat above an agent that needs input", () => {
		expect(subagentInputFor(tasks, "parent")).toBe(1);
		expect(subagentInputFor(tasks, "a")).toBe(1);
		expect(subagentInputFor(tasks, "b")).toBe(0);
		expect(subagentInputFor(tasks, "a1")).toBe(0);
		// Archived agents and side chats don't count.
		expect(subagentInputFor([...tasks, task("x", "b", "waiting", { archived: true }), task("s", "b", "waiting", { delegation: { parentTaskId: "b", requestId: "s", kind: "side" } as TaskOverview["delegation"] })], "b")).toBe(0);
	});

	it("stops the topmost working agents, counting all that will stop", () => {
		// a's stop takes a1 with it; b is done, so its running child b1 is stopped itself.
		expect(stopAllPlan(subagentTree(tasks, "parent"))).toEqual({ ids: ["a", "b1"], count: 3 });
		expect(stopAllPlan(subagentTree(tasks, "other"))).toEqual({ ids: [], count: 0 });
	});

	it("opens the panel once, when an agent starts while the chat is watched", () => {
		// The first look at a chat only sets what was already there.
		expect(autoOpenSubagents(undefined, ["a"], false)).toBe(false);
		expect(autoOpenSubagents([], ["a"], false)).toBe(true);
		expect(autoOpenSubagents(["a"], ["a"], false)).toBe(false);
		expect(autoOpenSubagents(["a"], ["a", "b"], false)).toBe(true);
		expect(autoOpenSubagents(["a"], [], false)).toBe(false);
		// Once opened in a chat it doesn't open again there, closed or not.
		expect(autoOpenSubagents([], ["a"], true)).toBe(false);
	});

	it("draws tree lines: elbows on last agents, lines that carry on past nested agents to a later sibling", () => {
		// parent agents a (with a1, a2; a1 has x) and b (with b1)
		const lines = subagentTreeLines([0, 1, 2, 1, 0, 1].map(depth => ({ depth })));
		expect(lines.map(line => line.last)).toEqual([false, false, true, true, true, true]);
		expect(lines.map(line => line.afterParent)).toEqual([false, true, true, false, false, true]);
		// x (depth 2) sits under a1, which has a later sibling a2, so the level-1 line runs past x.
		expect(lines[2].rails).toEqual([true]);
		expect(lines[1].rails).toEqual([]);
	});
});
