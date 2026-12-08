import { usageAllowed, type UsageAccess, type UsageAccessAnswer, type UsageAccessChange, type UsageAccessProvider } from "../../shared/usageAccess";
import type { AccountStatus, WorkspaceApi } from "../../shared/workspace";
import { fetchWorkspacePreferences, publishWorkspacePreferences, useWorkspacePreferences } from "../lib/workspacePreferences";
import { checkUsageLocal, forgetUsageReadings, refreshUsageReadings, usageAccessEpoch, type UsageLocal } from "./usageLimitsStore";

export { usageAccessEpoch };

type AccessApi = Pick<WorkspaceApi, "usageAccess" | "accountStatus">;
const listeners = new Set<(change: UsageAccessChange) => void>();

/** Calls `listener` with every answer that changes, in any window, for views that keep readings of their own. */
export function onUsageAccessChange(listener: (change: UsageAccessChange) => void) {
	watch(typeof window === "undefined" ? undefined : window.phaseoDesktop?.workspace);
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** What a view keeps of a status when the agent's access is turned off: sign-in, plan and identity, no quota. */
export function withoutUsage(status: AccountStatus): AccountStatus {
	const { usage: _usage, extraUsage: _extra, ordinaryUsageAllowed: _allowed, usageError: _error, noPlanLimits: _none, needsUsageAccess: _needs, ...rest } = status;
	return rest.authenticated === false ? rest : { ...rest, needsUsageAccess: true };
}

/**
 * The kept readings a view may use for this agent: none without usage access (not even one kept from before it
 * was asked), and never an "access needed" one, so a grant reads again at once instead of looking fresh.
 */
export function grantedReadings(kept: Record<string, AccountStatus | { error: string }>, harness: string | undefined, access: UsageAccess): Record<string, AccountStatus> {
	if (!harness || !usageAllowed(access, harness)) return {};
	return Object.fromEntries(Object.entries(kept).flatMap(([key, value]) => "error" in value || value.needsUsageAccess ? [] : [[key, value]]));
}
async function publishAccess(access: UsageAccess) {
	// Waits for the saved preferences, so publishing the answers never stands in defaults for the rest.
	const preferences = await fetchWorkspacePreferences();
	publishWorkspacePreferences({ ...preferences, usageAccess: access });
}

/**
 * Takes an answer from any window. Refused: the agent's shared readings are forgotten and views drop their own. Allowed:
 * the shared readings it has are read again, so a kept "access needed" reading doesn't linger as fresh.
 */
export async function applyUsageAccessChange(change: UsageAccessChange, api?: Pick<WorkspaceApi, "accountStatus">) {
	if (change.answer === "denied") forgetUsageReadings(change.keys, change.provider);
	else if (api && change.provider !== "grok") refreshUsageReadings(api, change.provider, change.keys);
	for (const listener of listeners) listener(change);
	await publishAccess(change.access);
}

let watching = false;
function watch(api: Pick<WorkspaceApi, "onUsageAccessChange" | "accountStatus"> | undefined) {
	if (watching || !api?.onUsageAccessChange) return;
	watching = true;
	api.onUsageAccessChange(change => void applyUsageAccessChange(change, api));
}

/** The answers per agent, kept current with changes made in any window. */
export function useUsageAccess(): UsageAccess {
	watch(typeof window === "undefined" ? undefined : window.phaseoDesktop?.workspace);
	return useWorkspacePreferences().usageAccess;
}

/**
 * Saves an answer. Every window, this one included, hears it through the broadcast; this also shows it here at once and,
 * when allowed, reads `locals` of that agent that have no reading yet.
 */
export async function answerUsageAccess(api: AccessApi, provider: UsageAccessProvider, answer: UsageAccessAnswer, locals: readonly UsageLocal[] = []) {
	const access = await api.usageAccess(provider, answer);
	await publishAccess(access);
	if (answer === "allowed") for (const local of locals) if (local.harness === provider) void checkUsageLocal(api, local);
	return access;
}
