import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountStatus } from "../../shared/workspace";
import { readWorkspacePreferences } from "../lib/workspacePreferences";
import { answerUsageAccess, applyUsageAccessChange, grantedReadings, onUsageAccessChange, usageAccessEpoch, withoutUsage } from "./usageAccess";
import { checkUsageLocal, clearUsageLocal } from "./usageLimitsStore";

const reading: AccountStatus = { checkedAt: new Date().toISOString(), authenticated: true, identity: "me@x.io", plan: "ChatGPT Plus", ordinaryUsageAllowed: true, usage: [{ id: "codex", name: "Codex", primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null }, secondary: null, spendControlReached: null }] };
const setItem = vi.fn<(key: string, value: string) => void>();
const saved = () => JSON.parse(setItem.mock.lastCall![1]).statuses;
const codex = { key: "codex", harness: "codex", title: "Codex login" } as const;
beforeEach(() => { vi.stubGlobal("window", { localStorage: { setItem } }); });
afterEach(() => { clearUsageLocal("codex"); clearUsageLocal("codex-work"); vi.unstubAllGlobals(); });

it("allowing an agent saves the answer and reads only that agent's logins; refusing anywhere forgets its readings", async () => {
	const claude = { key: "claude", harness: "claude", title: "Claude Code login" } as const;
	const accountStatus = vi.fn(async () => reading), usageAccess = vi.fn(async () => ({ codex: "allowed" as const }));
	await answerUsageAccess({ accountStatus, usageAccess }, "codex", "allowed", [codex, claude]);
	expect(usageAccess).toHaveBeenCalledWith("codex", "allowed");
	expect(readWorkspacePreferences().usageAccess).toEqual({ codex: "allowed" });
	await vi.waitFor(() => expect(accountStatus).toHaveBeenCalledTimes(1));
	expect(accountStatus).toHaveBeenCalledWith("codex", undefined, "limits");
	await checkUsageLocal({ accountStatus }, codex);
	const heard = vi.fn(), stop = onUsageAccessChange(heard);
	await applyUsageAccessChange({ access: { codex: "denied" }, provider: "codex", answer: "denied", keys: ["codex"] });
	stop();
	expect(heard).toHaveBeenCalledOnce();
	expect(readWorkspacePreferences().usageAccess).toEqual({ codex: "denied" });
	expect(saved().codex).toBeUndefined();
});

it("a reading that lands after access was turned off is kept as access needed, never as limits", async () => {
	let finish!: (status: AccountStatus) => void;
	const checking = checkUsageLocal({ accountStatus: () => new Promise(resolve => { finish = resolve; }) }, codex);
	const before = usageAccessEpoch("codex");
	await applyUsageAccessChange({ access: { codex: "denied" }, provider: "codex", answer: "denied", keys: ["codex"] });
	expect(usageAccessEpoch("codex")).toBe(before + 1);
	finish(reading); await checking;
	expect(saved().codex).toMatchObject({ authenticated: null, needsUsageAccess: true });
	expect(saved().codex.usage).toBeUndefined();
});

it("allowing an agent in another window reads again the readings this window keeps for it", async () => {
	await checkUsageLocal({ accountStatus: async () => ({ checkedAt: reading.checkedAt, authenticated: null, needsUsageAccess: true }) }, { ...codex, key: "codex-work", accountId: "codex-work" });
	const accountStatus = vi.fn(async () => reading);
	await applyUsageAccessChange({ access: { codex: "allowed" }, provider: "codex", answer: "allowed", keys: ["codex", "codex-work"] }, { accountStatus });
	expect(accountStatus.mock.calls).toEqual([["codex", "codex-work", "limits"]]);
	await vi.waitFor(() => expect(saved()["codex-work"]).toMatchObject({ usage: reading.usage }));
});

it("keeps sign-in details and drops quota when access is turned off", () => {
	expect(withoutUsage({ ...reading, extraUsage: { enabled: true, used: 1, limit: 2 }, usageError: "x" })).toEqual({ checkedAt: reading.checkedAt, authenticated: true, identity: "me@x.io", plan: "ChatGPT Plus", needsUsageAccess: true });
	expect(withoutUsage({ checkedAt: reading.checkedAt, authenticated: false })).toEqual({ checkedAt: reading.checkedAt, authenticated: false });
});

it("gives continue offers no readings without access, and never an access-needed one with it", () => {
	const kept = { codex: reading, "codex-work": { checkedAt: reading.checkedAt, authenticated: null, needsUsageAccess: true } as AccountStatus, broken: { error: "x" } };
	expect(grantedReadings(kept, "codex", {})).toEqual({});
	expect(grantedReadings(kept, "codex", { codex: "denied" })).toEqual({});
	expect(grantedReadings(kept, "codex", { codex: "allowed" })).toEqual({ codex: reading });
	expect(grantedReadings(kept, "cursor", {})).toEqual({ codex: reading });
});
