import type { Account, AccountStatus } from "../shared/workspace";
import { readsUsage, usageAllowed, type UsageAccess, type UsageAccessAnswer, type UsageAccessChange, type UsageAccessProvider } from "../shared/usageAccess";

/** The reason a read stopped because its agent's usage access was turned off while it ran. */
export const usageAccessRevoked = "Usage access was turned off.";
export const revokedRead = (signal: AbortSignal) => signal.aborted && signal.reason instanceof Error && signal.reason.message === usageAccessRevoked;

/** What a limits read says when it may not run: nothing was started, and sign-in is unknown rather than checked. */
export const needsUsageAccessStatus = (): AccountStatus => ({ checkedAt: new Date().toISOString(), authenticated: null, needsUsageAccess: true });

/**
 * Usage access in the main process. Answers live in the workspace preferences; each read of an agent's usage registers
 * its controller while it runs, so turning that agent's access off stops it, and every window is told which readings to
 * forget: the default login's (keyed by the agent) and each of its accounts'.
 */
export class UsageAccessGate {
	private readonly reads = new Map<AbortController, UsageAccessProvider>();
	constructor(private readonly deps: { load(): UsageAccess; save(access: UsageAccess): void; accounts(): Pick<Account, "id" | "harness">[]; broadcast(change: UsageAccessChange): void }) {}
	access() { return this.deps.load(); }
	/** Whether Phaseo may read this agent's usage now; agents it reads nothing for always may. */
	allowed(provider: string) { return usageAllowed(this.deps.load(), provider); }
	/** Registers a running read of the agent's usage until the returned function is called. */
	track(provider: string, controller: AbortController): () => void {
		if (!readsUsage(provider)) return () => {};
		this.reads.set(controller, provider);
		return () => { this.reads.delete(controller); };
	}
	set(provider: UsageAccessProvider, answer: UsageAccessAnswer): UsageAccess {
		const access = { ...this.deps.load(), [provider]: answer };
		this.deps.save(access);
		let cleared: string[] = [];
		if (answer === "denied") {
			for (const [controller, reading] of [...this.reads]) if (reading === provider) { this.reads.delete(controller); controller.abort(new Error(usageAccessRevoked)); }
			cleared = [provider, ...this.deps.accounts().filter(account => account.harness === provider).map(account => account.id)];
		}
		this.deps.broadcast({ access, cleared });
		return access;
	}
}
