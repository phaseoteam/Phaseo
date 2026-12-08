import { useSyncExternalStore } from "react";
import type { Account, AccountStatus, WorkspaceApi } from "../../shared/workspace";
import type { ImportableHub, UsageHub, UsageHubRequest, UsageHubSnapshot } from "../../shared/usageHubs";
import { errorText } from "../app/workspace";
import { usageAllowed, type UsageAccess } from "../../shared/usageAccess";
import { localUsageProviders, type UsageAccount, type UsageProvider } from "./usagePools";

export type UsageLocal = { key: string; harness: UsageProvider; accountId?: string; title: string };
export type UsageResult = AccountStatus | { error: string } | "checking";
export type UsageLimitsState = {
	statuses: Record<string, UsageResult>;
	hubs: UsageHub[];
	snapshots: Record<string, UsageHubSnapshot | "checking">;
	importableHubs: ImportableHub[];
	error: string;
	/** When every source was last asked, in ms; the sidebar's rings use it to decide when to ask again. */
	checkedAt?: number;
	/** The last finished reading of each source, shown while it is checked again so the rings don't blink out. */
	kept: { statuses: Record<string, Exclude<UsageResult, "checking">>; snapshots: Record<string, UsageHubSnapshot> };
};

const storageKey = "phaseo.desktop.usageLimits";
const listeners = new Set<() => void>();

/** The last readings survive a restart, so the rings show something before the first check finishes. */
function restore(): UsageLimitsState {
	const empty: UsageLimitsState = { statuses: {}, hubs: [], snapshots: {}, importableHubs: [], error: "", kept: { statuses: {}, snapshots: {} } };
	try {
		const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? "null") as Partial<UsageLimitsState> | null;
		return saved ? { ...empty, statuses: saved.statuses ?? {}, hubs: saved.hubs ?? [], snapshots: saved.snapshots ?? {}, kept: { statuses: (saved.statuses ?? {}) as UsageLimitsState["kept"]["statuses"], snapshots: (saved.snapshots ?? {}) as Record<string, UsageHubSnapshot> }, ...saved.checkedAt ? { checkedAt: saved.checkedAt } : {} } : empty;
	} catch { return empty; }
}
let state: UsageLimitsState = typeof window === "undefined" ? { statuses: {}, hubs: [], snapshots: {}, importableHubs: [], error: "", kept: { statuses: {}, snapshots: {} } } : restore();

type Kept = UsageLimitsState["kept"];
// A login without plan limits (an API key, a setup token) is a real reading, not a failed one: its note replaces the old usage.
const failedRead = (status: AccountStatus) => status.authenticated !== false && !status.noPlanLimits && !status.usage?.length && !!status.usageError;
/** A login's new reading, or its last good one when the new read failed but the login wasn't signed out. */
function keptStatus(previous: Kept["statuses"][string] | undefined, next: Kept["statuses"][string]): Kept["statuses"][string] {
	if (!previous || "error" in previous || !previous.usage?.length) return next;
	if ("error" in next) return previous;
	// Another login under the same key (signed in as someone else) shows its own status, never the last one's usage.
	if (next.identity && previous.identity?.toLowerCase() !== next.identity.toLowerCase()) return next;
	return failedRead(next) ? { ...previous, usageError: next.usageError } : next;
}
/** A hub's new snapshot, keeping each account's last good reading when the hub or that account's read failed. */
function keptSnapshot(previous: UsageHubSnapshot | undefined, next: UsageHubSnapshot): UsageHubSnapshot {
	if (!previous) return next;
	if (next.error && !next.accounts.length) return { ...previous, error: next.error };
	// The same login only: a credential replaced under the same id with another email doesn't inherit the old usage.
	const sameLogin = (value: UsageHubSnapshot["accounts"][number], account: UsageHubSnapshot["accounts"][number]) => value.email && account.email ? value.email.toLowerCase() === account.email.toLowerCase() : !value.email && !account.email;
	const before = (account: UsageHubSnapshot["accounts"][number]) => previous.accounts.find(value => (value.id === account.id && sameLogin(value, account)) || (!!account.email && value.provider === account.provider && value.email?.toLowerCase() === account.email.toLowerCase()));
	return { ...next, accounts: next.accounts.map(account => { const old = before(account); return old?.status.usage?.length && failedRead(account.status) ? { ...account, status: { ...old.status, usageError: account.status.usageError } } : account; }) };
}
/** The readings kept for the rings and pools: finished ones replace the last, except a failed read, which keeps the last good one. */
export function keepReadings(kept: Kept, statuses: Kept["statuses"], snapshots: Kept["snapshots"]): Kept {
	return {
		statuses: { ...kept.statuses, ...Object.fromEntries(Object.entries(statuses).map(([key, value]) => [key, keptStatus(kept.statuses[key], value)])) },
		snapshots: { ...kept.snapshots, ...Object.fromEntries(Object.entries(snapshots).map(([id, value]) => [id, keptSnapshot(kept.snapshots[id], value)])) },
	};
}

function update(change: (current: UsageLimitsState) => Partial<UsageLimitsState>) {
	const next = { ...state, ...change(state) };
	// Only finished readings are kept; a check cut short by quitting starts again next time.
	const settled = <T,>(values: Record<string, T | "checking">) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "checking")) as Record<string, T>;
	const hubIds = new Set(next.hubs.map(hub => hub.id));
	// Readings already kept are passed again on every update; keeping the last good one for each is idempotent.
	const kept = keepReadings(next.kept, settled(next.statuses), settled(next.snapshots));
	state = { ...next, kept: { statuses: kept.statuses, snapshots: Object.fromEntries(Object.entries(kept.snapshots).filter(([id]) => hubIds.has(id))) } };
	try { window.localStorage.setItem(storageKey, JSON.stringify({ statuses: state.kept.statuses, hubs: state.hubs, snapshots: state.kept.snapshots, checkedAt: state.checkedAt })); } catch { /* Readings are a convenience; storage failures leave the session as it is. */ }
	for (const listener of listeners) listener();
}

/** The current state, outside React (tests). */
export const usageLimitsState = () => state;
export function useUsageLimits() {
	return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => state);
}

/** The logins on this computer whose limits Phaseo reads: the default Codex and Claude Code logins and native accounts added here. */
export function usageLocals(accounts: Account[]): UsageLocal[] {
	return [
		{ key: "codex", harness: "codex", title: "Codex login" },
		{ key: "claude", harness: "claude", title: "Claude Code login" },
		...accounts.flatMap(account => {
			const harness = localUsageProviders.find(provider => provider === account.harness);
			if (!harness || account.archived || account.kind !== "native" || (harness === "antigravity" && !account.configured)) return [];
			return [{ key: account.id, harness, accountId: account.id, title: account.name }];
		}),
	];
}

/**
 * Every signed-in account with readings, from this computer first, then from usage hubs. With `access`, a login whose
 * agent has no usage access shows nothing, even a reading kept from before.
 */
export function usageAccounts(locals: UsageLocal[], { hubs, kept: { statuses, snapshots } }: Pick<UsageLimitsState, "hubs" | "kept">, access?: UsageAccess): UsageAccount[] {
	return [
		...locals.flatMap(local => { const status = statuses[local.key]; return (!access || usageAllowed(access, local.harness)) && status && !("error" in status) && status.authenticated ? [{ key: local.key, provider: local.harness, email: status.identity, label: local.title, plan: status.plan, source: local.accountId ? "Phaseo account" : "This computer", status }] : []; }),
		...hubs.flatMap(hub => { const snapshot = snapshots[hub.id]; return snapshot ? snapshot.accounts.map(account => ({ key: `${hub.id}:${account.id}`, provider: account.provider, email: account.email, label: account.id.replace(/\.json$/, ""), plan: account.status.plan, source: hub.label, status: account.status })) : []; }),
	];
}

/**
 * One login's line under Sources. An agent without usage access says so whatever its reading: turning access off
 * forgets the reading, and a missing one would otherwise read as a check that never finishes.
 */
export function usageLocalLine(status: UsageResult | undefined, allowed: boolean) {
	if (!allowed) return "Usage access not allowed";
	if (!status || status === "checking") return "Checking…";
	if ("error" in status) return "Couldn't check";
	return status.needsUsageAccess && status.authenticated === null ? "Usage access not allowed" : !status.authenticated ? "Not signed in" : status.plan ?? "Signed in";
}

/** Whether a login Phaseo may read has never been checked. One without usage access isn't new: checking it reads nothing. */
export const newUsageSource = (locals: readonly UsageLocal[], statuses: Record<string, UsageResult>, access?: UsageAccess) => locals.some(local => !statuses[local.key] && (!access || usageAllowed(access, local.harness)));

export const usageChecking = (value: UsageLimitsState) => Object.values(value.statuses).includes("checking") || Object.values(value.snapshots).includes("checking");

/** A new sign-in under the same account ID can belong to a different subscription. */
export function clearUsageLocal(key: string) {
	update(current => {
		const { [key]: _status, ...statuses } = current.statuses;
		const { [key]: _reading, ...readings } = current.kept.statuses;
		return { statuses, kept: { ...current.kept, statuses: readings } };
	});
}

const revocations = new Map<string, number>();
/** How many times this agent's usage access has been turned off while this window was open: a check started under an older count is stale. */
export const usageAccessEpoch = (provider: string) => revocations.get(provider) ?? 0;

/** Forgets these logins' readings, current and kept, as when their agent's usage access is turned off (`provider` counts the revocation). */
export function forgetUsageReadings(keys: readonly string[], provider?: string) {
	if (provider) revocations.set(provider, usageAccessEpoch(provider) + 1);
	if (!keys.some(key => key in state.statuses || key in state.kept.statuses)) return;
	update(current => {
		const drop = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key)));
		return { statuses: drop(current.statuses), kept: { ...current.kept, statuses: drop(current.kept.statuses) } };
	});
}

/** Reads again the readings these keys have, as when their agent's usage access is allowed; keys never read are left to the views. */
export function refreshUsageReadings(api: Pick<WorkspaceApi, "accountStatus">, harness: UsageProvider, keys: readonly string[]) {
	for (const key of keys) if (key in state.statuses || key in state.kept.statuses) void checkUsageLocal(api, { key, harness, title: key, ...key === harness ? {} : { accountId: key } });
}

/**
 * Asks for the login's limits only: without usage access the app starts nothing and the reading says access is needed.
 * A reading that lands after the agent's access was turned off is kept as "access needed", never as limits.
 */
export async function checkUsageLocal(api: Pick<WorkspaceApi, "accountStatus">, local: UsageLocal) {
	update(current => ({ statuses: { ...current.statuses, [local.key]: "checking" } }));
	const epoch = usageAccessEpoch(local.harness);
	try { const read = await api.accountStatus(local.harness, local.accountId, "limits"); const status: AccountStatus = epoch === usageAccessEpoch(local.harness) ? read : { checkedAt: read.checkedAt, authenticated: null, needsUsageAccess: true }; update(current => ({ statuses: { ...current.statuses, [local.key]: status } })); }
	catch (reason) { update(current => ({ statuses: { ...current.statuses, [local.key]: { error: errorText(reason) } } })); }
}

export async function checkUsageHub(api: WorkspaceApi, hub: UsageHub) {
	update(current => ({ snapshots: { ...current.snapshots, [hub.id]: "checking" } }));
	try { const snapshot = await api.usageHubs({ type: "check", id: hub.id }); update(current => ({ snapshots: { ...current.snapshots, [hub.id]: snapshot } })); }
	catch (reason) { update(current => ({ snapshots: { ...current.snapshots, [hub.id]: { hubId: hub.id, checkedAt: new Date().toISOString(), accounts: [], skipped: 0, error: errorText(reason) } } })); }
}

/** Asks every source again. Each check starts an agent or calls a hub, so callers decide how often. */
export async function checkAllUsage(api: WorkspaceApi, locals: UsageLocal[]) {
	update(() => ({ checkedAt: Date.now(), error: "" }));
	for (const local of locals) void checkUsageLocal(api, local);
	try { const list = await api.usageHubs({ type: "list" }); setUsageHubs(list); for (const hub of list) void checkUsageHub(api, hub); } catch (reason) { setUsageError(errorText(reason)); }
	void api.usageHubs({ type: "importable-hubs" }).then(setImportableHubs, () => {});
}

/** Rechecks an idle store when a local source is new (one `access` allows) or the last full check is older than `maxAgeMs`. */
export function refreshUsageIfStale(api: WorkspaceApi, locals: UsageLocal[], maxAgeMs: number, access?: UsageAccess, now = Date.now()) {
	const newSource = newUsageSource(locals, state.statuses, access);
	if (usageChecking(state) || (!newSource && state.checkedAt !== undefined && now - state.checkedAt < maxAgeMs)) return false;
	void checkAllUsage(api, locals);
	return true;
}

export function setUsageHubs(hubs: UsageHub[]) {
	update(current => ({ hubs, snapshots: Object.fromEntries(Object.entries(current.snapshots).filter(([id]) => hubs.some(hub => hub.id === id))) }));
}
export const setImportableHubs = (importableHubs: ImportableHub[]) => update(() => ({ importableHubs }));

/**
 * Adds, imports or removes a hub, then asks again which found hubs to offer, whether the change worked or not: an
 * address added by hand stops being offered, and a found hub that was removed is offered again.
 */
export async function changeUsageHubs(api: Pick<WorkspaceApi, "usageHubs">, request: Extract<UsageHubRequest, { type: "add" | "import-hubs" | "remove" }>): Promise<UsageHub[]> {
	try { return await api.usageHubs(request); }
	finally { await api.usageHubs({ type: "importable-hubs" }).then(setImportableHubs, () => {}); }
}
export const setUsageError = (error: string) => update(() => ({ error }));
