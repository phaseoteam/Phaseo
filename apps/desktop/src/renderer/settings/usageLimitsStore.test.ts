import { describe, expect, it, vi } from "vitest";
import type { Account, AccountStatus } from "../../shared/workspace";
import type { UsageHubSnapshot } from "../../shared/usageHubs";
import { changeUsageHubs, usageLimitsState, checkUsageLocal, clearUsageLocal, forgetUsageReadings, keepReadings, newUsageSource, usageAccounts, usageLocalLine, usageLocals } from "./usageLimitsStore";

const good = (usedPercent: number, extra: Partial<AccountStatus> = {}): AccountStatus => ({ checkedAt: "2026-12-01T10:00:00Z", authenticated: true, identity: "me@x.io", usage: [{ id: "claude", name: "Claude", primary: { usedPercent, windowDurationMins: 300, resetsAt: 2_000_000_000 }, secondary: null, spendControlReached: null }], ...extra });
const failed: AccountStatus = { checkedAt: "2026-12-01T11:00:00Z", authenticated: true, usageError: "Claude Code couldn't read limits." };
const empty = { statuses: {}, snapshots: {} };

it("includes signed-in native Antigravity profiles as distinct local sources", () => {
	const account: Account = { id: "agy-1", name: "Personal", kind: "native", harness: "antigravity", configured: true };
	expect(usageLocals([account, { ...account, id: "agy-2", name: "Work" }, { ...account, id: "agy-3", archived: true }, { ...account, id: "agy-4", configured: false }]).filter(local => local.harness === "antigravity")).toEqual([
		{ key: "agy-1", accountId: "agy-1", harness: "antigravity", title: "Personal" },
		{ key: "agy-2", accountId: "agy-2", harness: "antigravity", title: "Work" },
	]);
});

describe("kept usage readings", () => {
	it("clears an Antigravity profile's old reading across a new sign-in and failed quota check", async () => {
		const setItem = vi.fn<(key: string, value: string) => void>();
		vi.stubGlobal("window", { localStorage: { setItem } });
		const local = { key: "agy-sign-in", accountId: "agy-sign-in", harness: "antigravity", title: "Personal" } as const;
		const other = { ...local, key: "agy-other", accountId: "agy-other", title: "Work" };
		try {
			const reading = good(40, { identity: undefined });
			const failure = { ...failed, usageError: "Couldn't read Antigravity limits." };
			await checkUsageLocal({ accountStatus: async () => reading }, local);
			await checkUsageLocal({ accountStatus: async () => reading }, other);
			clearUsageLocal(local.key);
			const saved = () => JSON.parse(setItem.mock.lastCall![1]).statuses;
			expect(saved()[local.key]).toBeUndefined();
			await checkUsageLocal({ accountStatus: async () => failure }, local);
			expect(saved()[local.key]).toEqual(failure);
			expect(saved()[other.key]).toMatchObject({ usage: reading.usage });
		} finally {
			clearUsageLocal(local.key);
			clearUsageLocal(other.key);
			vi.unstubAllGlobals();
		}
	});
	it("keeps a login's last good reading when a check fails, but not when it signed out", () => {
		const kept = keepReadings(empty, { claude: good(40) }, {});
		expect(keepReadings(kept, { claude: { error: "Timed out" } }, {}).statuses.claude).toEqual(good(40));
		expect(keepReadings(kept, { claude: failed }, {}).statuses.claude).toEqual({ ...good(40), usageError: failed.usageError });
		expect(keepReadings(kept, { claude: { checkedAt: "2026-12-01T11:00:00Z", authenticated: false } }, {}).statuses.claude).toMatchObject({ authenticated: false });
		expect(keepReadings(kept, { claude: good(70) }, {}).statuses.claude).toEqual(good(70));
		// A switch to a login without plan limits (a setup token) replaces the old subscription reading.
		const token: AccountStatus = { checkedAt: "2026-12-01T11:00:00Z", authenticated: true, noPlanLimits: true, usageError: "This login has no plan limits." };
		expect(keepReadings(kept, { claude: token }, {}).statuses.claude).toEqual(token);
		// Nothing to keep: the failure is what there is.
		expect(keepReadings(empty, { claude: { error: "Timed out" } }, {}).statuses.claude).toEqual({ error: "Timed out" });
		// Signed in as someone else and their read failed: their own status, not the last login's usage.
		const other: AccountStatus = { ...failed, identity: "other@x.io" };
		expect(keepReadings(kept, { claude: other }, {}).statuses.claude).toEqual(other);
	});

	it("keeps a hub's accounts when the hub can't list them, and each account's reading when only its read fails", () => {
		const snapshot = (accounts: UsageHubSnapshot["accounts"], error?: string): UsageHubSnapshot => ({ hubId: "hub", checkedAt: "2026-12-01T11:00:00Z", accounts, skipped: 0, ...error ? { error } : {} });
		const kept = keepReadings(empty, {}, { hub: snapshot([{ id: "a.json", provider: "claude", email: "a@x.io", status: good(20) }, { id: "b.json", provider: "claude", email: "b@x.io", status: good(60) }]) });
		const refused = keepReadings(kept, {}, { hub: snapshot([], "The hub refused the key.") }).snapshots.hub;
		expect(refused.accounts.map(account => account.status.usage?.[0].primary?.usedPercent)).toEqual([20, 60]);
		expect(refused.error).toBe("The hub refused the key.");
		// Account a's read failed (matched by email after a rename), account b has a fresh reading.
		const partial = keepReadings(kept, {}, { hub: snapshot([{ id: "a-renamed.json", provider: "claude", email: "A@x.io", status: failed }, { id: "b.json", provider: "claude", email: "b@x.io", status: good(90) }]) }).snapshots.hub;
		expect(partial.accounts.map(account => [account.id, account.status.usage?.[0].primary?.usedPercent, account.status.usageError])).toEqual([["a-renamed.json", 20, failed.usageError], ["b.json", 90, undefined]]);
		// A credential replaced under the same id with another login keeps nothing of the old one.
		const replaced = keepReadings(kept, {}, { hub: snapshot([{ id: "a.json", provider: "claude", email: "c@x.io", status: failed }]) }).snapshots.hub;
		expect(replaced.accounts[0].status).toEqual(failed);
		// Matched by id with only one side naming its login: not proof of the same login, so nothing is kept.
		const unnamedNow = keepReadings(kept, {}, { hub: snapshot([{ id: "a.json", provider: "claude", status: failed }]) }).snapshots.hub;
		expect(unnamedNow.accounts[0].status).toEqual(failed);
		const unnamedBefore = keepReadings(empty, {}, { hub: snapshot([{ id: "n.json", provider: "claude", status: good(30) }]) });
		expect(keepReadings(unnamedBefore, {}, { hub: snapshot([{ id: "n.json", provider: "claude", email: "n@x.io", status: failed }]) }).snapshots.hub.accounts[0].status).toEqual(failed);
		// Neither names a login: the id is all there is, so the reading is kept.
		expect(keepReadings(unnamedBefore, {}, { hub: snapshot([{ id: "n.json", provider: "claude", status: failed }]) }).snapshots.hub.accounts[0].status.usage?.[0].primary?.usedPercent).toBe(30);
	});
});

describe("usage access in the limit store", () => {
	it("asks for limits only, and forgets a refused agent's readings, current and kept", async () => {
		const setItem = vi.fn<(key: string, value: string) => void>();
		vi.stubGlobal("window", { localStorage: { setItem } });
		const claudeLogin = { key: "claude", harness: "claude", title: "Claude Code login" } as const, codexLogin = { key: "codex", harness: "codex", title: "Codex login" } as const;
		try {
			const accountStatus = vi.fn(async () => good(30));
			await checkUsageLocal({ accountStatus }, claudeLogin);
			await checkUsageLocal({ accountStatus }, codexLogin);
			expect(accountStatus).toHaveBeenCalledWith("claude", undefined, "limits");
			forgetUsageReadings(["claude", "claude-work"]);
			const saved = JSON.parse(setItem.mock.lastCall![1]).statuses;
			expect(saved.claude).toBeUndefined();
			expect(saved.codex).toMatchObject({ usage: [{ primary: { usedPercent: 30 } }] });
		} finally {
			clearUsageLocal(claudeLogin.key); clearUsageLocal(codexLogin.key);
			vi.unstubAllGlobals();
		}
	});
	it("shows no account for an agent without usage access, even from a reading kept before", () => {
		const locals = usageLocals([]), kept = { statuses: { claude: good(30), codex: good(50) }, snapshots: {} };
		expect(usageAccounts(locals, { hubs: [], kept }).map(account => account.provider)).toEqual(["codex", "claude"]);
		expect(usageAccounts(locals, { hubs: [], kept }, { codex: "allowed", claude: "denied" }).map(account => account.provider)).toEqual(["codex"]);
		expect(usageAccounts(locals, { hubs: [], kept }, {})).toEqual([]);
	});
	it("says a login's usage access is off instead of checking forever once its reading is forgotten", () => {
		const signedIn = good(30, { plan: "Claude Max" });
		for (const status of [undefined, "checking" as const, signedIn, { error: "boom" }]) expect(usageLocalLine(status, false)).toBe("Usage access not allowed");
		expect(usageLocalLine(undefined, true)).toBe("Checking…");
		expect(usageLocalLine(signedIn, true)).toBe("Claude Max");
		expect(usageLocalLine({ checkedAt: signedIn.checkedAt, authenticated: null, needsUsageAccess: true }, true)).toBe("Usage access not allowed");
		expect(usageLocalLine({ checkedAt: signedIn.checkedAt, authenticated: false }, true)).toBe("Not signed in");
		expect(usageLocalLine({ error: "boom" }, true)).toBe("Couldn't check");
	});
	it("counts only logins it may read as new sources, so turning access off doesn't check everything again", () => {
		const locals = usageLocals([]), statuses = { codex: good(50) };
		expect(newUsageSource(locals, statuses, { codex: "allowed", claude: "denied" })).toBe(false);
		expect(newUsageSource(locals, statuses, { codex: "allowed" })).toBe(false);
		expect(newUsageSource(locals, statuses, { codex: "allowed", claude: "allowed" })).toBe(true);
		expect(newUsageSource(locals, statuses)).toBe(true);
	});
});

describe("usage hub changes", () => {
	it("asks for the hubs to offer again after every add, import and removal, even one that fails", async () => {
		vi.stubGlobal("window", { localStorage: { setItem: () => {} } });
		const hub = { id: "hub-1", label: "Home", url: "http://127.0.0.1:8317", createdAt: "2026-12-01T00:00:00Z" };
		const requests: string[] = [];
		const found = { label: "Home", url: hub.url };
		// The other app offers the hub until it is added, and again once it is removed.
		let saved = false;
		const usageHubs = vi.fn(async (request: { type: string; id?: string }) => {
			requests.push(request.type);
			if (request.type === "remove") { if (request.id !== hub.id) throw new Error("This hub is no longer set up."); saved = false; return []; }
			if (request.type === "importable-hubs") return saved ? [] : [found];
			saved = true; return [hub];
		});
		const api = { usageHubs } as unknown as Parameters<typeof changeUsageHubs>[0];
		try {
			expect(await changeUsageHubs(api, { type: "add", url: hub.url, key: "secret" })).toEqual([hub]);
			expect(usageLimitsState().importableHubs).toEqual([]);
			await changeUsageHubs(api, { type: "import-hubs", url: hub.url });
			await expect(changeUsageHubs(api, { type: "remove", id: "hub-2" })).rejects.toThrow("no longer set up");
			expect(usageLimitsState().importableHubs).toEqual([]);
			await changeUsageHubs(api, { type: "remove", id: hub.id });
			expect(usageLimitsState().importableHubs).toEqual([found]);
			expect(requests).toEqual(["add", "importable-hubs", "import-hubs", "importable-hubs", "remove", "importable-hubs", "remove", "importable-hubs"]);
		} finally { vi.unstubAllGlobals(); }
	});
});
