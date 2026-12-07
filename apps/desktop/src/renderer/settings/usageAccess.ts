import type { UsageAccess, UsageAccessAnswer, UsageAccessChange, UsageAccessProvider } from "../../shared/usageAccess";
import type { WorkspaceApi } from "../../shared/workspace";
import { fetchWorkspacePreferences, publishWorkspacePreferences, useWorkspacePreferences } from "../lib/workspacePreferences";
import { checkUsageLocal, forgetUsageReadings, type UsageLocal } from "./usageLimitsStore";

/** Takes an answer from any window: the preferences this window shows, and forgetting readings of an agent turned off. */
export async function applyUsageAccessChange(change: UsageAccessChange) {
	forgetUsageReadings(change.cleared);
	// Waits for the saved preferences, so publishing the answers never stands in defaults for the rest.
	const preferences = await fetchWorkspacePreferences();
	publishWorkspacePreferences({ ...preferences, usageAccess: change.access });
}

let watching = false;
/** The answers per agent, kept current with changes made in any window. */
export function useUsageAccess(): UsageAccess {
	const api = typeof window === "undefined" ? undefined : window.phaseoDesktop?.workspace;
	if (!watching && api?.onUsageAccessChange) { watching = true; api.onUsageAccessChange(change => void applyUsageAccessChange(change)); }
	return useWorkspacePreferences().usageAccess;
}

/** Saves an answer; allowing reads the agent's logins straight away, so its limits replace the prompt. */
export async function answerUsageAccess(api: Pick<WorkspaceApi, "usageAccess" | "accountStatus">, provider: UsageAccessProvider, answer: UsageAccessAnswer, locals: readonly UsageLocal[] = []) {
	const access = await api.usageAccess(provider, answer);
	await applyUsageAccessChange({ access, cleared: [] });
	if (answer === "allowed") for (const local of locals) if (local.harness === provider) void checkUsageLocal(api, local);
	return access;
}
