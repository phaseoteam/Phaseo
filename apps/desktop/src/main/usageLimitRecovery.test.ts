import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { limitRecoveryPlan, limitResetAt, usageLimitError, bucketCovers } from "../shared/usageLimitRecovery";
import { WorkspaceRuntime } from "./workspaceRuntime";

describe("usage-limit errors", () => {
	const now = Date.parse("2026-10-27T12:00:00Z");
	it("recognises Claude and Codex limit messages and reads their reset times", () => {
		expect(usageLimitError("Claude AI usage limit reached|1761580800", now)).toEqual({ resetsAt: 1761580800000 });
		expect(usageLimitError("You've hit your usage limit. Upgrade to Pro or try again in 2 hours 13 minutes.", now)).toEqual({ resetsAt: now + (2 * 60 + 13) * 60_000 });
		expect(usageLimitError("5-hour limit reached ∙ resets 3pm", now)).toEqual({});
		expect(usageLimitError("Claude stopped before completing the turn.", now)).toBeUndefined();
	});

	it("reads Codex's local reset time, CLIProxyAPI cooldowns and Google's quota durations", () => {
		const local = (day: number, hour: number, minute: number) => new Date(2026, 9, day, hour, minute).getTime();
		const morning = local(27, 9, 0);
		// Codex drops the seconds, so the resume waits for the minute after; a time already past is unknown.
		expect(usageLimitError("You've hit your usage limit. Try again at 3:37 PM.", morning)).toEqual({ resetsAt: local(27, 15, 38) });
		expect(usageLimitError("You've hit your usage limit. Upgrade, or try again at Nov 11th, 2026 12:05 AM.", morning)).toEqual({ resetsAt: new Date(2026, 10, 11, 0, 6).getTime() });
		expect(usageLimitError("You've hit your usage limit. Try again at 8:15 AM.", morning)).toEqual({});
		expect(usageLimitError("API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down via provider claude (last error: rate_limit_error: Please try again later.) (reset after 2h16m10s)", now)).toEqual({ resetsAt: now + (2 * 3600 + 16 * 60 + 10) * 1000 });
		expect(usageLimitError("API Error: Request rejected (429) · All credentials for model gpt-6 are cooling down (reset after 4m 6s)", now)).toEqual({ resetsAt: now + 246_000 });
		expect(usageLimitError("You have reached your Antigravity quota for this period. Resets in 4m42s.", now)).toEqual({ resetsAt: now + 282_000 });
		expect(usageLimitError("Error 429, Message: Resource has been exhausted, Status: RESOURCE_EXHAUSTED [reason:QUOTA_EXHAUSTED quotaResetDelay:1h30m0.5s]", now)).toEqual({ resetsAt: now + 5_400_500 });
		expect(usageLimitError("RESOURCE_EXHAUSTED (code 429): slow down [retryDelay:30s]", now)).toEqual({ resetsAt: now + 30_000 });
		expect(usageLimitError("QUOTA_EXHAUSTED [quotaResetTimeStamp:2026-10-27T18:00:00Z]", now)).toEqual({ resetsAt: Date.parse("2026-10-27T18:00:00Z") });
	});

	it("takes the latest reset among exhausted limit windows", () => {
		const window = (usedPercent: number, resetsAt: number) => ({ usedPercent, windowDurationMins: 300, resetsAt });
		const status = { usage: [{ id: "a", name: "Plan", primary: window(100, now / 1000 + 3600), secondary: window(100, now / 1000 + 7200), spendControlReached: null }, { id: "b", name: "Other", primary: window(40, now / 1000 + 60), secondary: null, spendControlReached: null }] };
		expect(limitResetAt(status, now)).toBe(now + 7_200_000);
		expect(limitResetAt({ usage: [{ id: "b", name: "Other", primary: window(40, now / 1000 + 60), secondary: null, spendControlReached: null }] }, now)).toBeUndefined();
		// A spent Opus weekly limit gives the reset for an Opus chat only.
		const opus = { usage: [{ id: "claude", name: "Claude", primary: window(30, now / 1000 + 60), secondary: null, spendControlReached: null }, { id: "claude:Opus", name: "Opus weekly", primary: window(100, now / 1000 + 86_400), secondary: null, spendControlReached: null }] };
		expect(limitResetAt(opus, now, "claude-opus-5-5")).toBe(now + 86_400_000);
		expect(limitResetAt(opus, now, "claude-sonnet-5-5")).toBeUndefined();
		expect(limitResetAt(opus, now)).toBeUndefined();
	});
});

describe("usage limit settings", () => {
	const now = Date.parse("2026-10-27T12:00:00Z"), at = new Date(now - 60_000).toISOString(), reset = now + 3_600_000;
	const limited = (usageLimit: object = {}, extra: object = {}) => ({ status: "limited", usageLimit: { at, resetsAt: new Date(reset).toISOString(), ...usageLimit }, ...extra });
	const both = { autoResumeLimited: true, snoozeLimited: true };
	it("resumes a minute after the reset and snoozes until it, only when each switch is on", () => {
		expect(limitRecoveryPlan(limited(), both, now)).toEqual({ resumeAt: new Date(reset + 60_000).toISOString(), snoozeUntil: new Date(reset).toISOString() });
		expect(limitRecoveryPlan(limited(), { autoResumeLimited: true, snoozeLimited: false }, now)).toEqual({ resumeAt: new Date(reset + 60_000).toISOString() });
		expect(limitRecoveryPlan(limited(), { autoResumeLimited: false, snoozeLimited: true }, now)).toEqual({ snoozeUntil: new Date(reset).toISOString() });
		expect(limitRecoveryPlan(limited(), { autoResumeLimited: false, snoozeLimited: false }, now)).toEqual({});
	});

	it("leaves chats alone that are not limited, have no known or a stale reset, or were already handled", () => {
		expect(limitRecoveryPlan({ ...limited(), status: "failed" }, both, now)).toEqual({});
		expect(limitRecoveryPlan(limited({ resetsAt: undefined }), both, now)).toEqual({});
		expect(limitRecoveryPlan(limited({}, { archived: true }), both, now)).toEqual({});
		// A reset before the stop is an old window, and one over a day ago is left for the person.
		expect(limitRecoveryPlan(limited({ resetsAt: new Date(now - 120_000).toISOString() }), both, now)).toEqual({});
		expect(limitRecoveryPlan(limited({ at: new Date(now - 3 * 86_400_000).toISOString(), resetsAt: new Date(now - 2 * 86_400_000).toISOString() }), both, now)).toEqual({});
		// Already resuming, cancelled by the person, or already snoozed by the setting.
		expect(limitRecoveryPlan(limited({ resumeAt: new Date(reset).toISOString(), snoozed: true }), both, now)).toEqual({});
		expect(limitRecoveryPlan(limited({ resumeCancelled: true }), { autoResumeLimited: true, snoozeLimited: false }, now)).toEqual({});
	});

	it("resumes a reset that has passed right away, but does not snooze it, and waits for the person's own longer snooze", () => {
		const passed = limited({ resetsAt: new Date(now - 30_000).toISOString() });
		expect(limitRecoveryPlan(passed, both, now)).toEqual({ resumeAt: new Date(now + 60_000).toISOString() });
		const later = new Date(reset + 7_200_000).toISOString();
		expect(limitRecoveryPlan(limited({}, { snoozedUntil: later }), both, now)).toEqual({ resumeAt: new Date(reset + 7_200_000 + 60_000).toISOString() });
		expect(limitRecoveryPlan(limited({}, { settledOverride: "settled" }), { autoResumeLimited: false, snoozeLimited: true }, now)).toEqual({});
		expect(limitRecoveryPlan(limited({}, { settledOverride: "settled" }), both, now)).toEqual({});
	});
});

describe("usage-limit recovery in the runtime", () => {
	it("arms the resume and the snooze on its own when the settings are on, and drops the resume when turned off", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-usage-limit-auto-"));
		const adapter = () => ({ run: async () => { throw new Error("Claude AI usage limit reached|1900000000"); }, cancel: async () => {} });
		const runtime = new WorkspaceRuntime(directory, adapter);
		try {
			const resetsAt = Date.now() + 3_600_000;
			runtime.usageLimitReset = async () => resetsAt;
			const preferences = runtime.store.getPreferences();
			runtime.store.savePreferences({ ...preferences, threads: { ...preferences.threads, autoResumeLimited: true, snoozeLimited: true } });
			const id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "code" })).tasks[0].id;
			// The runtime announces every change; this resolves on the one that arms the resume.
			const armed = new Promise<void>(resolve => { runtime.onChange = () => { if (runtime.store.getTask(id).usageLimit?.resumeAt) resolve(); }; });
			await runtime.command({ type: "send", id, text: "Fix the build" });
			await armed;
			expect(runtime.store.getTask(id).usageLimit?.resumeAt).toBe(new Date(resetsAt + 60_000).toISOString());
			const task = runtime.store.getTask(id);
			expect(task.usageLimit).toMatchObject({ autoResume: true, snoozed: true });
			expect(task.snoozedUntil).toBe(new Date(resetsAt).toISOString());
			expect(Date.parse(task.snoozedAt!)).toBeGreaterThanOrEqual(Date.parse(task.updatedAt));
			runtime.store.savePreferences({ ...preferences, threads: { ...preferences.threads, autoResumeLimited: false, snoozeLimited: true } });
			runtime.limitPreferencesChanged();
			expect(runtime.store.getTask(id).usageLimit?.resumeAt).toBeUndefined();
			// A resume the person asked for in the chat is theirs, and the setting being off does not drop it.
			await runtime.command({ type: "resume-at-reset", id });
			runtime.limitPreferencesChanged();
			expect(runtime.store.getTask(id).usageLimit?.resumeAt).toBe(new Date(resetsAt + 60_000).toISOString());
			// Settling the chat puts it away: the armed resume is dropped and the settings don't arm it again.
			const queued = runtime.store.getTask(id); queued.queue = []; runtime.store.saveTask(queued);
			await runtime.command({ type: "settle", id });
			expect(runtime.store.getTask(id).usageLimit?.resumeAt).toBeUndefined();
			runtime.store.savePreferences({ ...preferences, threads: { ...preferences.threads, autoResumeLimited: true, snoozeLimited: true } });
			runtime.limitPreferencesChanged();
			expect(runtime.store.getTask(id).usageLimit?.resumeAt).toBeUndefined();
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
	}, 30000);

	it("pauses a limited chat, schedules its resume from the limits data, and offers chats a quit interrupted", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-usage-limit-"));
		let fail = true;
		let release: (() => void) | undefined;
		const adapter = () => ({ run: async () => { if (fail) throw new Error("Claude AI usage limit reached|1900000000"); await new Promise<void>(resolve => { release = resolve; }); }, cancel: async () => { release?.(); } });
		let runtime = new WorkspaceRuntime(directory, adapter);
		try {
			const resetsAt = Date.now() + 3_600_000;
			runtime.usageLimitReset = async () => resetsAt;
			const id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "code" })).tasks[0].id;
			await runtime.command({ type: "send", id, text: "Fix the build" });
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("limited"));
			// The unanswered message waits in the queue, and the limits data replaces the error's reset time.
			expect(runtime.store.getTask(id).queue.map(message => message.text)).toEqual(["Fix the build"]);
			await vi.waitFor(() => expect(runtime.store.getTask(id).usageLimit?.resetsAt).toBe(new Date(resetsAt).toISOString()));
			await runtime.command({ type: "resume-at-reset", id });
			expect(runtime.store.getTask(id).usageLimit?.resumeAt).toBe(new Date(resetsAt + 60_000).toISOString());
			await runtime.command({ type: "resume-at-reset", id, cancel: true });
			expect(runtime.store.getTask(id).usageLimit?.resumeAt).toBeUndefined();
			// Continue now sends the queued message; quitting mid-turn marks the chat for the offer.
			fail = false;
			await runtime.command({ type: "resume", id });
			await vi.waitFor(() => expect(release).toBeDefined());
			expect(runtime.store.getTask(id).usageLimit).toBeUndefined();
			await runtime.close();
			runtime = new WorkspaceRuntime(directory, adapter);
			expect(runtime.quitInterrupted()).toEqual([id]);
			expect(runtime.store.getTask(id).error).toBe("Phaseo quit during this turn. Resume to continue.");
			// A retired agent's chat (Grok CLI) can't resume, so the offer leaves it out; it continues elsewhere instead.
			const retired = runtime.store.getTask(id); retired.harness = "grok"; runtime.store.saveTask(retired);
			expect(runtime.store.getTask(id).interruptedByQuit).toBe(true);
			expect(runtime.quitInterrupted()).toEqual([]);
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
	}, 30000);
	it("counts an unnamed Codex model bucket for every model, a named one only for its model", () => {
		expect(bucketCovers({ id: "codex_bengalfox", name: "codex_bengalfox" }, "gpt-5.3-codex-spark")).toBe(true);
		expect(bucketCovers({ id: "codex_bengalfox", name: "GPT-5.3-Codex-Spark" }, "gpt-5.3-codex-spark")).toBe(true);
		expect(bucketCovers({ id: "codex_bengalfox", name: "GPT-5.3-Codex-Spark" }, "gpt-5.5")).toBe(false);
	});
});
