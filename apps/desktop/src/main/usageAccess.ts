import type { Account, AccountStatus } from "../shared/workspace";
import { readsUsage, usageAllowed, type UsageAccess, type UsageAccessAnswer, type UsageAccessChange, type UsageAccessProvider } from "../shared/usageAccess";

/** The reason a read stopped because its agent's usage access was turned off while it ran. */
export const usageAccessRevoked = "Usage access was turned off.";
export const revokedRead = (signal: AbortSignal) => signal.aborted && signal.reason instanceof Error && signal.reason.message === usageAccessRevoked;

/** What a limits read says when it may not run: nothing was started, and sign-in is unknown rather than checked. */
export const needsUsageAccessStatus = (): AccountStatus => ({ checkedAt: new Date().toISOString(), authenticated: null, needsUsageAccess: true });

/**
 * Usage access in the main process. Answers live in the workspace preferences; each read of an agent's usage registers
 * its controller while it runs, so turning that agent's access off stops it. Every window is told the agent's reading
 * keys, the default login's (keyed by the agent) and each of its accounts', to forget or read again.
 */
export class UsageAccessGate {
	private readonly reads = new Map<AbortController, UsageAccessProvider>();
	private readonly refusals = new Map<string, number>();
	constructor(private readonly deps: { load(): UsageAccess; save(access: UsageAccess): void; accounts(): Pick<Account, "id" | "harness">[]; broadcast(change: UsageAccessChange): void }) {}
	access() { return this.deps.load(); }
	/** Whether Phaseo may read this agent's usage now; agents it reads nothing for always may. */
	allowed(provider: string) { return usageAllowed(this.deps.load(), provider); }
	/** How many times this agent's access has been turned off: checks started under an earlier count may have been stopped. */
	generation(provider: string) { return this.refusals.get(provider) ?? 0; }
	/** Registers a running read of the agent's usage until the returned function is called. */
	track(provider: string, controller: AbortController): () => void {
		if (!readsUsage(provider)) return () => {};
		this.reads.set(controller, provider);
		return () => { this.reads.delete(controller); };
	}
	set(provider: UsageAccessProvider, answer: UsageAccessAnswer): UsageAccess {
		const access = { ...this.deps.load(), [provider]: answer };
		this.deps.save(access);
		if (answer === "denied") this.refusals.set(provider, this.generation(provider) + 1);
		if (answer === "denied") for (const [controller, reading] of [...this.reads]) if (reading === provider) { this.reads.delete(controller); controller.abort(new Error(usageAccessRevoked)); }
		this.deps.broadcast({ access, provider, answer, keys: [provider, ...this.deps.accounts().filter(account => account.harness === provider).map(account => account.id)] });
		return access;
	}
}

/** Why an account is checked: Settings' status (sign-in, and limits with access), the limit views, or sign-in alone (pickers, phones). */
export type StatusPurpose = "status" | "limits" | "sign-in";
/**
 * Which checks of a login may share one run: the same purpose under the same answer, and since the same refusal
 * (`generation`), so a check asked for after a grant never joins one that started without access or was stopped by a refusal.
 */
export const statusLane = (purpose: StatusPurpose, allowed: boolean, generation = 0) => purpose === "sign-in" ? purpose : `${purpose}:${allowed ? "allowed" : "not allowed"}:${generation}`;
/**
 * Account checks in flight per login, one at a time. A check in the same lane (statusLane) joins the running one;
 * another lane waits for it and then runs its own. A waiting check takes its lane again when it starts, since the answer
 * may have changed while it waited, so later checks join it only under the answer it actually ran with.
 */
export class StatusRuns<T> {
	private readonly runs = new Map<string, { lane: string; run: Promise<T> }[]>();
	run(key: string, lane: () => string, start: () => Promise<T>): Promise<T> {
		const list = this.runs.get(key) ?? [], wanted = lane();
		const same = list.find(entry => entry.lane === wanted); if (same) return same.run;
		const entry = { lane: wanted } as { lane: string; run: Promise<T> };
		entry.run = list.length ? Promise.all(list.map(other => other.run.catch(() => undefined))).then(() => { entry.lane = lane(); return start(); }) : start();
		this.runs.set(key, [...list, entry]);
		const remove = () => { const rest = (this.runs.get(key) ?? []).filter(value => value !== entry); if (rest.length) this.runs.set(key, rest); else this.runs.delete(key); };
		void entry.run.then(remove, remove);
		return entry.run;
	}
}
