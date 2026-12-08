/**
 * Usage access: the person's answer, per agent, to whether Phaseo may read that agent's subscription usage (its plan
 * limits, and for Claude Code and Codex the session history the Usage page counts). Nobody is asked on their behalf:
 * an agent without an answer is read like one that was refused, and the places that would show its limits ask instead.
 * Saved in WorkspacePreferences.usageAccess and changed only through the `workspace:usage-access` IPC, which also stops
 * reads that are running when access is turned off.
 */
export const usageAccessProviders = ["codex", "claude", "cursor", "grok", "antigravity"] as const;
export type UsageAccessProvider = typeof usageAccessProviders[number];
export type UsageAccessAnswer = "allowed" | "denied";
/** A missing provider has not been asked yet. */
export type UsageAccess = Partial<Record<UsageAccessProvider, UsageAccessAnswer>>;
/**
 * What `workspace:usage-access-changed` sends every window: the answers now, the answer that changed, and the keys of
 * that agent's usage readings (its default login's, keyed by the agent, and each account's): forgotten when refused,
 * read again when allowed.
 */
export type UsageAccessChange = { access: UsageAccess; provider: UsageAccessProvider; answer: UsageAccessAnswer; keys: string[] };

/** The agents Phaseo reads usage for today. Grok Build reports sign-in only, so there is nothing to ask about yet (`grok` is the retired Grok CLI). */
export const usageReaders: readonly UsageAccessProvider[] = ["codex", "claude", "antigravity"];
export const readsUsage = (provider: string): provider is UsageAccessProvider => usageReaders.includes(provider as UsageAccessProvider);
/** Whether Phaseo may read this agent's usage. An agent it reads nothing for needs no answer. */
export const usageAllowed = (access: UsageAccess | undefined, provider: string) => !readsUsage(provider) || access?.[provider] === "allowed";

/** What allowing usage access lets Phaseo read for each agent, shown beside its switch and in prompts. Keep in step with its reader. */
export const usageAccessReads: Record<UsageAccessProvider, string> = {
	codex: "Asks Codex for your plan's 5-hour and weekly limits, and reads its session history for the Usage page.",
	claude: "Asks Claude Code for your plan's limits, and reads its session history for the Usage page.",
	cursor: "Phaseo doesn't read Grok Build usage.",
	grok: "Grok CLI is no longer supported.",
	antigravity: "Runs agy usage for each signed-in profile to read its model limits.",
};

const isProvider = (value: unknown): value is UsageAccessProvider => usageAccessProviders.includes(value as UsageAccessProvider);
const isAnswer = (value: unknown): value is UsageAccessAnswer => value === "allowed" || value === "denied";

/** Saved answers; preferences from before usage access omit them, and an unknown agent or answer is dropped, not trusted. */
export function validateUsageAccess(value: unknown): UsageAccess {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(Object.entries(value).filter(([provider, answer]) => isProvider(provider) && isAnswer(answer))) as UsageAccess;
}

/** One answer from a window, or a readable error. */
export function validateUsageAccessAnswer(provider: unknown, answer: unknown): { provider: UsageAccessProvider; answer: UsageAccessAnswer } {
	if (!isProvider(provider) || !isAnswer(answer)) throw new Error("Invalid usage access request.");
	return { provider, answer };
}
