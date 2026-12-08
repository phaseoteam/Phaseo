import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeepAwake, keepAwakeGraceMs } from "./keepAwake";
import { workingChats } from "./quitGuard";

/** A fake power-save blocker: hands out ids and records which are still held. */
function blocker() {
	let next = 1;
	const held = new Set<number>(), log: string[] = [];
	return { held, log, start: () => { const id = next++; held.add(id); log.push(`start ${id}`); return id; }, stop: (id: number) => { if (!held.delete(id)) throw new Error(`stopped unknown id ${id}`); log.push(`stop ${id}`); } };
}

describe("KeepAwake", () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.useRealTimers(); });

	it("holds one blocker for a whole run, however often the state is reported, and lets go after the grace", () => {
		const fake = blocker(), keep = new KeepAwake(fake);
		keep.update(false);
		expect(fake.log).toEqual([]);
		for (let i = 0; i < 5; i++) keep.update(true);
		expect(fake.log).toEqual(["start 1"]);
		keep.update(false); keep.update(false);
		vi.advanceTimersByTime(keepAwakeGraceMs - 1);
		expect(fake.held.size).toBe(1);
		vi.advanceTimersByTime(1);
		expect(fake.log).toEqual(["start 1", "stop 1"]);
		expect(fake.held.size).toBe(0);
		expect(keep.holding).toBe(false);
	});

	it("keeps the same blocker when work starts again inside the grace", () => {
		const fake = blocker(), keep = new KeepAwake(fake);
		keep.update(true);
		keep.update(false);
		vi.advanceTimersByTime(keepAwakeGraceMs / 2);
		keep.update(true);
		vi.advanceTimersByTime(keepAwakeGraceMs * 2);
		expect(fake.log).toEqual(["start 1"]);
		keep.update(false);
		vi.advanceTimersByTime(keepAwakeGraceMs);
		expect(fake.log).toEqual(["start 1", "stop 1"]);
	});

	it("starts a fresh blocker for a later run and never leaks an id", () => {
		const fake = blocker(), keep = new KeepAwake(fake);
		const timeline: [number, boolean][] = [[0, true], [10_000, false], [100_000, true], [110_000, true], [120_000, false], [400_000, false]];
		let now = 0;
		for (const [at, wanted] of timeline) { vi.advanceTimersByTime(at - now); now = at; keep.update(wanted); }
		vi.advanceTimersByTime(keepAwakeGraceMs);
		expect(fake.log).toEqual(["start 1", "stop 1", "start 2", "stop 2"]);
		expect(fake.held.size).toBe(0);
	});

	it("releases at once on quit and ignores updates after", () => {
		const fake = blocker(), keep = new KeepAwake(fake);
		keep.update(true);
		keep.update(false);
		keep.close();
		expect(fake.log).toEqual(["start 1", "stop 1"]);
		keep.update(true);
		vi.advanceTimersByTime(keepAwakeGraceMs * 2);
		expect(fake.log).toEqual(["start 1", "stop 1"]);
	});

	it("does nothing on quit when nothing was held", () => {
		const fake = blocker(), keep = new KeepAwake(fake);
		keep.close();
		expect(fake.log).toEqual([]);
	});

	it("counts running and waiting chats, scheduled and delegated ones included, but not archived or idle ones", () => {
		expect(workingChats([{ status: "idle" }, { status: "completed" }, { status: "running", archived: true }])).toBe(0);
		expect(workingChats([{ status: "running" }, { status: "waiting" }, { status: "failed" }])).toBe(2);
	});
});
