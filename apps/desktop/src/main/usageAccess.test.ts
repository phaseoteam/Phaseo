import { describe, expect, it } from "vitest";
import type { UsageAccess, UsageAccessChange } from "../shared/usageAccess";
import { UsageAccessGate, needsUsageAccessStatus, revokedRead, usageAccessRevoked } from "./usageAccess";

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
		expect(changes).toEqual([{ access: { claude: "denied", codex: "allowed" }, cleared: ["claude", "claude-work"] }]);
	});
	it("allowing access stops nothing and forgets nothing", () => {
		const { value, changes } = gate();
		const read = new AbortController(); value.track("antigravity", read);
		value.set("antigravity", "allowed");
		expect(read.signal.aborted).toBe(false);
		expect(changes).toEqual([{ access: { antigravity: "allowed" }, cleared: [] }]);
	});
	it("a read cancelled for another reason isn't taken for a revoked one", () => {
		const read = new AbortController(); read.abort(new Error("Account status check cancelled."));
		expect(revokedRead(read.signal)).toBe(false);
		expect(needsUsageAccessStatus()).toMatchObject({ authenticated: null, needsUsageAccess: true });
		expect(needsUsageAccessStatus().usage).toBeUndefined();
	});
});
