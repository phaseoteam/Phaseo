import { expect, it } from "vitest";
import type { AccountStatus } from "../../shared/workspace";
import { landReading, restartReading, revokeShown, type ShownLimits } from "./usageNotice";

const status: AccountStatus = { checkedAt: "2026-12-08T10:00:00Z", authenticated: true, plan: "ChatGPT Plus", usage: [{ id: "codex", name: "Codex", primary: null, secondary: null, spendControlReached: null }] };
const codexChat: ShownLimits = { check: 1, taskId: "codex-chat", harness: "codex", key: "codex", value: "loading" };

it("a Codex check lands only on the notice that started it, never on a Claude chat opened since", () => {
	expect(landReading(codexChat, 1, status)).toMatchObject({ taskId: "codex-chat", value: status });
	const claudeChat: ShownLimits = { check: 2, taskId: "claude-chat", harness: "claude", key: "claude", value: "loading" };
	expect(landReading(claudeChat, 1, status)).toBe(claudeChat);
	expect(landReading(undefined, 1, status)).toBeUndefined();
});

it("a Codex refusal drops the Codex login's limits whichever chat is open, and leaves other logins alone", () => {
	const shown = { ...codexChat, value: status };
	expect(revokeShown(shown, { access: { codex: "denied" }, provider: "codex", answer: "denied", keys: ["codex"] })?.value).toEqual({ checkedAt: status.checkedAt, authenticated: true, plan: "ChatGPT Plus", needsUsageAccess: true });
	expect(revokeShown(shown, { access: { claude: "denied" }, provider: "claude", answer: "denied", keys: ["claude"] })).toBe(shown);
	expect(revokeShown({ ...shown, key: "codex-work" }, { access: { codex: "denied" }, provider: "codex", answer: "denied", keys: ["codex"] })?.value).toBe(status);
	expect(revokeShown(shown, { access: { codex: "allowed" }, provider: "codex", answer: "allowed", keys: ["codex"] })).toBe(shown);
});

it("Allow on a Codex notice re-checks only that notice, not a Claude notice shown before the grant finished", () => {
	const asking: ShownLimits = { ...codexChat, value: { checkedAt: status.checkedAt, authenticated: true, needsUsageAccess: true } };
	expect(restartReading(asking, asking, 3)).toMatchObject({ check: 3, taskId: "codex-chat", value: "loading" });
	const claudeChat: ShownLimits = { check: 2, taskId: "claude-chat", harness: "claude", key: "claude", value: "loading" };
	expect(restartReading(claudeChat, asking, 3)).toBe(claudeChat);
	expect(landReading(restartReading(claudeChat, asking, 3), 3, status)).toBe(claudeChat);
});
