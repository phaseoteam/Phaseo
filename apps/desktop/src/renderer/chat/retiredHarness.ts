import { retiredHarnesses, type Account, type Task } from "../../shared/workspace";
import type { ModelSelection } from "../lib/modelPreferences";

/** Whether this chat ran on an agent that is retired (Grok CLI): it stays readable but can only continue elsewhere. */
export const isRetiredChat = (task: Pick<Task, "harness">) => retiredHarnesses.includes(task.harness);

/**
 * Where a retired Grok CLI chat continues by default: Grok Build on the first usable Grok Build account, on that
 * account's default model. Undefined when no Grok Build account is connected yet.
 */
export function grokBuildContinuation(accounts: readonly Account[], now = Date.now()): ModelSelection | undefined {
	const account = accounts.find(value => value.harness === "cursor" && value.configured && !value.archived && (!value.oauthExpiresAt || Date.parse(value.oauthExpiresAt) > now));
	return account ? { harness: "cursor", accountId: account.id, model: "default" } : undefined;
}
