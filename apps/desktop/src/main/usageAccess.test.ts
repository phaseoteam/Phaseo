import { describe, expect, it } from "vitest";
import type { UsageAccess, UsageAccessChange } from "../shared/usageAccess";
import { StatusRuns, statusLane, UsageAccessGate, needsUsageAccessStatus, revokedRead, usageAccessRevoked } from "./usageAccess";

function gate(initial: UsageAccess = {}) {
	let saved = initial; const changes: UsageAccessChange[] = [];
	const value = new UsageAccessGate({
		load: () => saved, save: access => { saved = access; },
		accounts: () => [{ id: "claude-work", harness: "claude" }, { id: "codex-work", harness: "codex" }, { id: "agy", harness: "antigravity" }],
		broadcast: change => { changes.push(change); },
	});
	return { value, changes, saved: () => saved };
}

describe("usage access gate", () => {
	it("refuses agents nobody has answered for, and never gates agents Phaseo reads no usage for", () => {
		const { value } = gate({ codex: "allowed", claude: "denied" });
		expect(value.allowed("codex")).toBe(true);
		expect(value.allowed("claude")).toBe(false);
		expect(value.allowed("antigravity")).toBe(false);
		expect(value.allowed("cursor")).toBe(true);
		expect(value.allowed("grok")).toBe(true);
	});
	it("turning access off stops that agent's reads only and names the readings to forget", () => {
		const { value, changes, saved } = gate({ claude: "allowed", codex: "allowed" });
		const claudeRead = new AbortController(), codexRead = new AbortController(), finished = new AbortController();
		value.track("claude", claudeRead); value.track("codex", codexRead); value.track("claude", finished)();
		expect(value.set("claude", "denied")).toEqual({ claude: "denied", codex: "allowed" });
		expect(saved()).toEqual({ claude: "denied", codex: "allowed" });
		expect(revokedRead(claudeRead.signal)).toBe(true);
		expect((claudeRead.signal.reason as Error).message).toBe(usageAccessRevoked);
		expect(codexRead.signal.aborted).toBe(false);
		expect(finished.signal.aborted).toBe(false);
		expect(changes).toEqual([{ access: { claude: "denied", codex: "allowed" }, provider: "claude", answer: "denied", keys: ["claude", "claude-work"] }]);
	});
	it("allowing access stops nothing and names the readings to read again", () => {
		const { value, changes } = gate();
		const read = new AbortController(); value.track("antigravity", read);
		value.set("antigravity", "allowed");
		expect(read.signal.aborted).toBe(false);
		expect(changes).toEqual([{ access: { antigravity: "allowed" }, provider: "antigravity", answer: "allowed", keys: ["antigravity", "agy"] }]);
	});
	it("a read cancelled for another reason isn't taken for a revoked one", () => {
		const read = new AbortController(); read.abort(new Error("Account status check cancelled."));
		expect(revokedRead(read.signal)).toBe(false);
		expect(needsUsageAccessStatus()).toMatchObject({ authenticated: null, needsUsageAccess: true });
		expect(needsUsageAccessStatus().usage).toBeUndefined();
	});
});

describe("account status runs", () => {
	it("joins a check of the same purpose, and runs another purpose of its own after it", async () => {
		const runs = new StatusRuns<string>(); const started: string[] = []; let finish!: (value: string) => void;
		const signIn = runs.run("codex", () => "sign-in", () => { started.push("sign-in"); return new Promise(resolve => { finish = resolve; }); });
		expect(runs.run("codex", () => "sign-in", async () => "never")).toBe(signIn);
		const limits = runs.run("codex", () => "limits", async () => { started.push("limits"); return "limits read"; });
		const other = runs.run("claude", () => "limits", async () => { started.push("claude"); return "claude read"; });
		await other;
		expect(started).toEqual(["sign-in", "claude"]);
		finish("signed in");
		expect(await Promise.all([signIn, limits])).toEqual(["signed in", "limits read"]);
		expect(started).toEqual(["sign-in", "claude", "limits"]);
		// Finished runs are forgotten, so the next check starts afresh.
		expect(await runs.run("codex", () => "limits", async () => "again")).toBe("again");
	});
	it("a status check asked for after a grant doesn't join one that started without access", async () => {
		const runs = new StatusRuns<string>(); let finish!: (value: string) => void;
		const before = runs.run("claude", () => statusLane("status", false), () => new Promise(resolve => { finish = resolve; }));
		const after = runs.run("claude", () => statusLane("status", true), async () => "limits read");
		expect(after).not.toBe(before);
		expect(runs.run("claude", () => statusLane("status", false), async () => "never")).toBe(before);
		expect(statusLane("sign-in", true)).toBe(statusLane("sign-in", false));
		finish("needs access");
		expect(await Promise.all([before, after])).toEqual(["needs access", "limits read"]);
	});
	it("a check queued while allowed but started after a refusal isn't joined once access is back", async () => {
		const runs = new StatusRuns<string>(); let allowed = true, finishFirst!: (value: string) => void, finishQueued!: (value: string) => void;
		const lane = () => statusLane("status", allowed);
		const first = runs.run("claude", () => "sign-in", () => new Promise(resolve => { finishFirst = resolve; }));
		const queued = runs.run("claude", lane, () => new Promise(resolve => { finishQueued = resolve; }));
		allowed = false;
		finishFirst("signed in"); await first; await new Promise(resolve => setImmediate(resolve));
		allowed = true;
		const restored = runs.run("claude", lane, async () => "limits read");
		expect(restored).not.toBe(queued);
		finishQueued("needs access");
		expect(await Promise.all([queued, restored])).toEqual(["needs access", "limits read"]);
	});
	it("a check asked for after access is turned off and on again doesn't join one the refusal stopped", async () => {
		const { value } = gate({ claude: "allowed" }), runs = new StatusRuns<string>(); let finishStopped!: (value: string) => void;
		const lane = () => statusLane("limits", value.allowed("claude"), value.generation("claude"));
		const stopped = runs.run("claude", lane, () => new Promise(resolve => { finishStopped = resolve; }));
		value.set("claude", "denied"); value.set("claude", "allowed");
		expect(value.generation("claude")).toBe(1); expect(value.generation("codex")).toBe(0);
		const fresh = runs.run("claude", lane, async () => "limits read");
		expect(fresh).not.toBe(stopped);
		finishStopped("needs access");
		expect(await Promise.all([stopped, fresh])).toEqual(["needs access", "limits read"]);
		// Without a refusal in between, a check with the same answer still shares the one running.
		const running = runs.run("claude", lane, () => new Promise(() => {}));
		expect(runs.run("claude", lane, async () => "never")).toBe(running);
	});
	it("a failed check doesn't stop the one waiting behind it", async () => {
		const runs = new StatusRuns<string>();
		const failing = runs.run("codex", () => "status", async () => { throw new Error("CLI missing"); });
		const waiting = runs.run("codex", () => "limits", async () => "read");
		await expect(failing).rejects.toThrow("CLI missing");
		expect(await waiting).toBe("read");
	});
});
