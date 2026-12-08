import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { MissionService } from "./missionService";
import { onceCatchUpMs, onceDone, type MissionSchedule } from "../shared/missions";

const runAt = "2026-12-24T09:00:00.000Z", at = Date.parse(runAt), minute = 60_000;

/** A workspace with a fake agent, a scheduled task and a clock that moves only when told. */
function fixture(start = at - 10 * minute) {
	const directory = mkdtempSync(path.join(tmpdir(), "phaseo-once-")); const execute = vi.fn(async () => {});
	const runtime = new WorkspaceRuntime(directory, () => ({ run: execute, cancel: async () => {} }));
	let now = start, service = new MissionService(runtime, () => now); runtime.onChange = state => service.observe(state);
	const template = runtime.store.apply({ type: "create-task", harness: "codex", model: "default", mode: "chat" });
	const save = (schedule: MissionSchedule, id?: string) => service.command({ type: "save", ...(id ? { id } : {}), title: "Release note", prompt: "Write the release note", templateTaskId: template.id, schedule }).find(mission => !id || mission.id === id)!;
	const mission = save({ type: "once", runAt });
	return {
		runtime, execute, template, mission, save, get: () => runtime.store.missions.get(mission.id), command: (value: Parameters<MissionService["command"]>[0]) => service.command(value), tick: () => service.tick(),
		advance: (milliseconds: number) => { now += milliseconds; }, set: (value: number) => { now = value; },
		/** Quits and opens the app again at `value`, as a restart does. */
		restart: (value: number) => { service.close(); now = value; service = new MissionService(runtime, () => now); runtime.onChange = state => service.observe(state); },
		close: async () => { service.close(); await runtime.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); },
	};
}

describe("one-off scheduled tasks", () => {
	it("runs once at its time, then turns off and shows as done, with a link to its chat", async () => {
		const value = fixture(); try {
			value.command({ type: "enable", id: value.mission.id, enabled: true });
			expect(value.get()).toMatchObject({ enabled: true, nextRunAt: runAt });
			value.advance(9 * minute); value.tick(); expect(value.execute).not.toHaveBeenCalled();
			value.advance(minute); value.tick(); value.tick();
			await vi.waitFor(() => expect(value.get().lastStatus).toBe("completed"));
			expect(value.execute).toHaveBeenCalledOnce();
			const done = value.get();
			expect(done).toMatchObject({ enabled: false, runCount: 1, lastRunAt: runAt }); expect(done.nextRunAt).toBeUndefined(); expect(onceDone(done)).toBe(true);
			expect(value.runtime.store.getTask(done.lastTaskId!).missionId).toBe(value.mission.id);
			// Nothing more happens, and it is kept rather than deleted.
			value.advance(24 * 60 * minute); value.tick(); expect(value.execute).toHaveBeenCalledOnce();
			expect(value.runtime.store.missions.list()).toHaveLength(1);
			// Turning it back on with the old time is refused; editing it to a new time re-arms it.
			expect(() => value.command({ type: "enable", id: value.mission.id, enabled: true })).toThrow("The run time has passed");
			const later = new Date(at + 48 * 60 * minute).toISOString();
			value.save({ type: "once", runAt: later }, value.mission.id); expect(onceDone(value.get())).toBe(false);
			value.command({ type: "enable", id: value.mission.id, enabled: true }); expect(value.get().nextRunAt).toBe(later);
		} finally { await value.close(); }
	});

	it("refuses to save an enabled one-off with a past time, but lets a paused one keep it", async () => {
		const value = fixture(); try {
			value.command({ type: "enable", id: value.mission.id, enabled: true });
			expect(() => value.save({ type: "once", runAt: new Date(at - 60 * minute).toISOString() }, value.mission.id)).toThrow("The run time has passed");
			expect(value.get().schedule).toEqual({ type: "once", runAt });
			value.command({ type: "enable", id: value.mission.id, enabled: false });
			value.save({ type: "once", runAt: new Date(at - 60 * minute).toISOString() }, value.mission.id);
			expect(value.get()).toMatchObject({ enabled: false });
		} finally { await value.close(); }
	});

	it("Run now before its time leaves it waiting for that time", async () => {
		const value = fixture(); try {
			value.command({ type: "enable", id: value.mission.id, enabled: true });
			value.command({ type: "run", id: value.mission.id });
			await vi.waitFor(() => expect(value.get().lastStatus).toBe("completed"));
			expect(value.get()).toMatchObject({ enabled: true, nextRunAt: runAt, runCount: 1 }); expect(onceDone(value.get())).toBe(false);
			value.set(at); value.tick();
			await vi.waitFor(() => expect(value.execute).toHaveBeenCalledTimes(2)); await vi.waitFor(() => expect(value.get().lastStatus).toBe("completed"));
			expect(onceDone(value.get())).toBe(true);
		} finally { await value.close(); }
	});

	it("runs on the next start when Phaseo was closed at its time, if that is within 12 hours", async () => {
		const value = fixture(); try {
			value.command({ type: "enable", id: value.mission.id, enabled: true });
			value.restart(at + 3 * 60 * minute);
			expect(value.get()).toMatchObject({ enabled: true, nextRunAt: runAt });
			value.tick();
			await vi.waitFor(() => expect(value.get().lastStatus).toBe("completed"));
			expect(value.execute).toHaveBeenCalledOnce(); expect(onceDone(value.get())).toBe(true);
		} finally { await value.close(); }
	});

	it("is marked missed, not run, when Phaseo opens more than 12 hours after its time", async () => {
		const value = fixture(); try {
			value.command({ type: "enable", id: value.mission.id, enabled: true });
			value.restart(at + onceCatchUpMs + minute);
			const missed = value.get();
			expect(missed).toMatchObject({ enabled: false, lastStatus: "never", missedAt: new Date(at + onceCatchUpMs + minute).toISOString() }); expect(missed.nextRunAt).toBeUndefined();
			value.tick(); expect(value.execute).not.toHaveBeenCalled();
			// A new time clears it.
			value.save({ type: "once", runAt: new Date(at + 2 * onceCatchUpMs).toISOString() }, value.mission.id);
			expect(value.get().missedAt).toBeUndefined();
		} finally { await value.close(); }
	});

	it("waits for a busy chat, and is missed if the chat stays busy past the window", async () => {
		const value = fixture(); try {
			const thread = value.save({ type: "once", runAt }, value.mission.id);
			value.command({ type: "save", id: thread.id, title: thread.title, prompt: thread.prompt, templateTaskId: value.template.id, threadTaskId: value.template.id, schedule: thread.schedule });
			value.command({ type: "enable", id: value.mission.id, enabled: true });
			const busy = value.runtime.store.getTask(value.template.id); busy.status = "running"; value.runtime.store.saveTask(busy);
			value.set(at + 5 * minute); value.tick();
			// A repeating task would skip this run; a one-off keeps waiting.
			expect(value.execute).not.toHaveBeenCalled(); expect(value.get()).toMatchObject({ enabled: true, nextRunAt: runAt });
			value.set(at + onceCatchUpMs + 1); value.tick();
			expect(value.execute).not.toHaveBeenCalled(); expect(value.get()).toMatchObject({ enabled: false }); expect(value.get().missedAt).toBeDefined();
		} finally { await value.close(); }
	});
});
