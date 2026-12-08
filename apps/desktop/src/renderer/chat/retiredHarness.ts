import { retiredHarnesses, type Account, type Harness, type Task } from "../../shared/workspace";
import type { ModelSelection } from "../lib/modelPreferences";

/** Whether this chat ran on an agent that is retired (Grok CLI): it stays readable but can only continue elsewhere. */
export const isRetiredChat = (task: Pick<Task, "harness">) => retiredHarnesses.includes(task.harness);

const usable = (account: Account, now: number) => account.harness === "cursor" && account.configured && !account.archived && (!account.oauthExpiresAt || Date.parse(account.oauthExpiresAt) > now);

/**
 * The Grok Build account whose models the picker lists: the preferred one (the chat's own) while it is usable, else the
 * first usable one. Grok Build lists models per account, so without one it has none to offer.
 */
export function grokBuildAccountId(accounts: readonly Account[], preferred?: string, now = Date.now()): string | undefined {
	return accounts.find(account => account.id === preferred && usable(account, now))?.id ?? accounts.find(account => usable(account, now))?.id;
}

/**
 * Where a retired Grok CLI chat continues by default: Grok Build on the first usable Grok Build account, on that
 * account's default model. Undefined when no Grok Build account is connected yet, or the chat's project turns Grok Build off.
 */
export function grokBuildContinuation(accounts: readonly Account[], now = Date.now(), hidden?: readonly Harness[]): ModelSelection | undefined {
	if (hidden?.includes("cursor")) return undefined;
	const accountId = grokBuildAccountId(accounts, undefined, now);
	return accountId ? { harness: "cursor", accountId, model: "default" } : undefined;
}
