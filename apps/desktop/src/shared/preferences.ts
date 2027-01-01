import { activeAgentsLimit } from "./orchestration";
import { autoSettleDays } from "./threadLifecycle";
import type { PullRequestMergeMethod } from "./pullRequestView";
import { defaultChatPreferences, validateChatPreferences, type ChatPreferences } from "./chatPreferences";
import { defaultBrowserPreferences, validateBrowserPreferences, type BrowserPreferences } from "./browserPreferences";
import { defaultSourceControlPreferences, validateSourceControlPreferences, type SourceControlPreferences } from "./sourceControlPreferences";
import { defaultThreadPreferences, validateThreadPreferences, type ThreadPreferences } from "./threadPreferences";
import { validateUsageAccess, type UsageAccess } from "./usageAccess";

/**
 * maxActiveAgents caps concurrently active delegated agents across the workspace (Settings → General). autoSettleAfterDays settles idle Code chats; null never does. titleModel names new chats with that Phaseo model; null keeps the first message. autoSettleOnMerge and keepPullRequests are the pull request rules for auto-settle.
 * openPullRequestsInApp opens pull request links in Phaseo's pull request pane rather than on GitHub; pullRequestMergeMethod is the merge method pull requests start with, null for the last one chosen; diffFilesCollapsed starts diffs and the Code tab with files folded.
 * autopilot allows chats to run in Autopilot (Settings → Experimental, off by default); autopilotModel answers for chats whose own model is not on Phaseo, null for the title model.
 * worktreeCleanup holds the worktree cleanup rules; enabled runs them on their own (off by default), while Clean up now uses them either way.
 * chat, browser, sourceControl and threads are groups kept in their own files (shared/chatPreferences.ts and so on), one per settings area.
 * usageAccess is each agent's answer to Phaseo reading its subscription usage (shared/usageAccess.ts); only its own IPC changes it.
 */
export type WorktreeCleanupRules = { enabled: boolean; /** Inactive for this many days; null never. */ afterDays: number | null; /** Every chat settled for this many days; null never. */ settledAfterDays: number | null; onMerge: boolean; unchanged: boolean; /** No chat uses it any more (its chats were deleted). */ orphaned: boolean };
export const defaultWorktreeCleanup: WorktreeCleanupRules = { enabled: false, afterDays: 30, settledAfterDays: 7, onMerge: true, unchanged: true, orphaned: true };
export type WorkspacePreferences = { analyticsEnabled: boolean; notifications: "off" | "attention" | "all"; notificationTitles: boolean; /** Toasts about other chats while Phaseo has focus. */ inAppNotifications: boolean; /** The unread count on the dock or taskbar icon. */ notificationBadge: boolean; maxActiveAgents: number; autoSettleAfterDays: number | null; autoSettleOnMerge: boolean; keepPullRequests: boolean; titleModel: string | null; openPullRequestsInApp: boolean; pullRequestMergeMethod: PullRequestMergeMethod | null; diffFilesCollapsed: boolean; autopilot: boolean; autopilotModel: string | null; /** Thread groups (Settings → Experimental, off by default): shows chats' groups in the sidebar and lets agents change them. */ threadGroups: boolean; worktreeCleanup: WorktreeCleanupRules; chat: ChatPreferences; browser: BrowserPreferences; sourceControl: SourceControlPreferences; threads: ThreadPreferences; usageAccess: UsageAccess };
export const defaultPreferences: WorkspacePreferences = { analyticsEnabled: false, notifications: "off", notificationTitles: false, inAppNotifications: true, notificationBadge: true, maxActiveAgents: activeAgentsLimit.default, autoSettleAfterDays: autoSettleDays.default, autoSettleOnMerge: true, keepPullRequests: false, titleModel: null, openPullRequestsInApp: true, pullRequestMergeMethod: null, diffFilesCollapsed: false, autopilot: false, autopilotModel: null, threadGroups: false, worktreeCleanup: defaultWorktreeCleanup, chat: defaultChatPreferences, browser: defaultBrowserPreferences, sourceControl: defaultSourceControlPreferences, threads: defaultThreadPreferences, usageAccess: {} };
export const isMergeMethod = (value: unknown): value is PullRequestMergeMethod => value === "merge" || value === "squash" || value === "rebase";
function validateWorktreeCleanup(value: unknown): WorktreeCleanupRules {
	if (value === undefined) return { ...defaultWorktreeCleanup };
	const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	const days = (entry: unknown) => entry === null || (typeof entry === "number" && Number.isInteger(entry) && entry >= 0 && entry <= 3650);
	if (!input || !days(input.afterDays) || !days(input.settledAfterDays) || ["enabled", "onMerge", "unchanged", "orphaned"].some(key => typeof input[key] !== "boolean")) throw new Error("Invalid worktree cleanup setting.");
	return { enabled: input.enabled as boolean, afterDays: input.afterDays as number | null, settledAfterDays: input.settledAfterDays as number | null, onMerge: input.onMerge as boolean, unchanged: input.unchanged as boolean, orphaned: input.orphaned as boolean };
}
export function validatePreferences(value: unknown): WorkspacePreferences {
	if (!value || typeof value !== "object") throw new Error("Invalid workspace preferences.");
	const input = value as Record<string, unknown>;
	if (typeof input.notifications !== "string" || !["off", "attention", "all"].includes(input.notifications) || typeof input.notificationTitles !== "boolean") throw new Error("Invalid notification preferences.");
	// Preferences saved before the agent limit existed omit it.
	const maxActiveAgents = input.maxActiveAgents === undefined ? activeAgentsLimit.default : input.maxActiveAgents;
	if (typeof maxActiveAgents !== "number" || !Number.isInteger(maxActiveAgents) || maxActiveAgents < activeAgentsLimit.minimum || maxActiveAgents > activeAgentsLimit.maximum) throw new Error(`Agents running at once must be a whole number from ${activeAgentsLimit.minimum} to ${activeAgentsLimit.maximum}.`);
	const autoSettleAfterDays = input.autoSettleAfterDays === undefined ? autoSettleDays.default : input.autoSettleAfterDays;
	if (autoSettleAfterDays !== null && (typeof autoSettleAfterDays !== "number" || !Number.isInteger(autoSettleAfterDays) || autoSettleAfterDays < autoSettleDays.minimum || autoSettleAfterDays > autoSettleDays.maximum)) throw new Error(`Auto-settle must be a whole number of days from ${autoSettleDays.minimum} to ${autoSettleDays.maximum}, or never.`);
	const titleModel = input.titleModel === undefined ? null : input.titleModel;
	if (titleModel !== null && (typeof titleModel !== "string" || !titleModel.trim() || titleModel.length > 200 || [...titleModel].some(character => character.charCodeAt(0) < 32))) throw new Error("Choose a valid model for chat titles.");
	const autopilotModel = input.autopilotModel === undefined ? null : input.autopilotModel;
	if (autopilotModel !== null && (typeof autopilotModel !== "string" || !autopilotModel.trim() || autopilotModel.length > 200 || [...autopilotModel].some(character => character.charCodeAt(0) < 32))) throw new Error("Choose a valid model for Autopilot.");
	const flag = (key: string, fallback: boolean, message = "Invalid auto-settle setting.") => { const value = input[key] === undefined ? fallback : input[key]; if (typeof value !== "boolean") throw new Error(message); return value; };
	const mergeMethod = input.pullRequestMergeMethod ?? null;
	if (mergeMethod !== null && !isMergeMethod(mergeMethod)) throw new Error("Choose a merge method.");
	return { analyticsEnabled: flag("analyticsEnabled", false, "Invalid analytics setting."), notifications: input.notifications as WorkspacePreferences["notifications"], notificationTitles: input.notificationTitles, inAppNotifications: flag("inAppNotifications", true, "Invalid notification preferences."), notificationBadge: flag("notificationBadge", true, "Invalid notification preferences."), maxActiveAgents, autoSettleAfterDays, autoSettleOnMerge: flag("autoSettleOnMerge", true), keepPullRequests: flag("keepPullRequests", false), titleModel, openPullRequestsInApp: flag("openPullRequestsInApp", true, "Invalid pull request setting."), pullRequestMergeMethod: mergeMethod, diffFilesCollapsed: flag("diffFilesCollapsed", false, "Invalid diff setting."), autopilot: flag("autopilot", false, "Invalid Autopilot setting."), autopilotModel, threadGroups: flag("threadGroups", false, "Invalid thread groups setting."), worktreeCleanup: validateWorktreeCleanup(input.worktreeCleanup), chat: validateChatPreferences(input.chat), browser: validateBrowserPreferences(input.browser), sourceControl: validateSourceControlPreferences(input.sourceControl), threads: validateThreadPreferences(input.threads), usageAccess: validateUsageAccess(input.usageAccess) };
}
