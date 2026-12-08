import type { UsageAccessChange } from "../../shared/usageAccess";
import type { AccountStatus } from "../../shared/workspace";
import { withoutUsage } from "../settings/usageAccess";
import type { UsageProvider } from "../settings/usagePools";

/** The chat Usage notice's reading, bound to the check, chat and login (`key`: the account, else the agent) that asked for it. */
export type ShownLimits = { check: number; taskId: string; harness: UsageProvider; key: string; value: AccountStatus | { error: string } | "loading" };

/** A finished check lands only on the notice it started: not after a newer check, a chat switch or a dismissal. */
export const landReading = (current: ShownLimits | undefined, check: number, value: AccountStatus | { error: string }) => current?.check === check ? { ...current, value } : current;

/** Turning access off for the shown login drops its limits, whichever chat is open now; other logins are untouched. */
export function revokeShown(current: ShownLimits | undefined, change: UsageAccessChange): ShownLimits | undefined {
	if (!current || change.answer !== "denied" || current.harness !== change.provider || !change.keys.includes(current.key) || current.value === "loading" || "error" in current.value) return current;
	return { ...current, value: withoutUsage(current.value) };
}
