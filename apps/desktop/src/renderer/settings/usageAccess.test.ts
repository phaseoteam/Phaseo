import { expect, it, vi } from "vitest";
import type { AccountStatus } from "../../shared/workspace";
import { readWorkspacePreferences } from "../lib/workspacePreferences";
import { answerUsageAccess, applyUsageAccessChange } from "./usageAccess";
import { checkUsageLocal, clearUsageLocal } from "./usageLimitsStore";

const reading: AccountStatus = { checkedAt: "2026-12-07T10:00:00Z", authenticated: true, usage: [{ id: "codex", name: "Codex", primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null }, secondary: null, spendControlReached: null }] };

it("allowing an agent saves the answer and reads only that agent's logins; a change from another window forgets readings", async () => {
	const setItem = vi.fn<(key: string, value: string) => void>();
	vi.stubGlobal("window", { localStorage: { setItem } });
	const locals = [{ key: "codex", harness: "codex", title: "Codex login" }, { key: "claude", harness: "claude", title: "Claude Code login" }] as const;
	try {
		const accountStatus = vi.fn(async () => reading), usageAccess = vi.fn(async () => ({ codex: "allowed" as const }));
		await answerUsageAccess({ accountStatus, usageAccess }, "codex", "allowed", locals);
		expect(usageAccess).toHaveBeenCalledWith("codex", "allowed");
		expect(readWorkspacePreferences().usageAccess).toEqual({ codex: "allowed" });
		await vi.waitFor(() => expect(accountStatus).toHaveBeenCalledTimes(1));
		expect(accountStatus).toHaveBeenCalledWith("codex", undefined, "limits");
		await checkUsageLocal({ accountStatus }, locals[0]);
		await applyUsageAccessChange({ access: { codex: "denied" }, cleared: ["codex"] });
		expect(readWorkspacePreferences().usageAccess).toEqual({ codex: "denied" });
		expect(JSON.parse(setItem.mock.lastCall![1]).statuses.codex).toBeUndefined();
	} finally {
		clearUsageLocal("codex");
		vi.unstubAllGlobals();
	}
});
