import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { UsageHubs, claudeHubUsage, claudeProfilePlan, codexHubUsage, importableHubs, usageHubFile } from "./usageHubs";
import { validateUsageHubRequest, type UsageHub, type UsageHubSnapshot } from "../shared/usageHubs";

/** A CLIProxyAPI stand-in: auth-files lists accounts, api-call answers with the provider's usage. */
function hubFixture({ key = "secret", down = false, files = [] as Record<string, unknown>[], upstream = (() => ({ status_code: 200, body: "{}" })) as (url: string, authIndex: string) => { status_code: number; body: string } } = {}) {
	const calls: { url: string; body?: unknown; authorization?: string }[] = [];
	const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
		if (down) throw new TypeError("fetch failed");
		const url = String(input), headers = init?.headers as Record<string, string>, body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
		calls.push({ url, body, authorization: headers.Authorization });
		if (headers.Authorization !== `Bearer ${key}`) return new Response("{}", { status: 401 });
		if (url.endsWith("/v0/management/auth-files")) return Response.json({ files });
		if (url.endsWith("/v0/management/api-call")) return Response.json(upstream(String(body?.url), String(body?.auth_index)));
		return new Response("", { status: 404 });
	});
	return { fetcher: fetcher as unknown as typeof fetch, calls };
}
function store() {
	const secrets = new Map<string, string>();
	return { secrets, vault: { set: async (id: string, value: string) => { secrets.set(id, value); }, get: async (id: string) => secrets.get(id) ?? "", remove: (id: string) => { secrets.delete(id); } } };
}
/** No importable hubs, so tests never read this computer's. */
const none = () => [];
async function withDirectory(test: (directory: string) => Promise<void>) { const directory = mkdtempSync(path.join(tmpdir(), "phaseo-hubs-")); try { await test(directory); } finally { rmSync(directory, { recursive: true, force: true }); } }

describe("usage hub responses", () => {
	it("reads Codex wham/usage windows, lengths, reset times and plan", () => {
		expect(codexHubUsage({ plan_type: "pro", rate_limit: { primary_window: { used_percent: 12.5, reset_at: 1_800_000_000, limit_window_seconds: 18_000 }, secondary_window: { used_percent: 140, reset_at: null } } })).toEqual({
			plan: "ChatGPT Pro", usage: [{ id: "codex", name: "Codex", spendControlReached: null, primary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: null } }],
		});
		expect(codexHubUsage({}, "plus")).toMatchObject({ plan: "ChatGPT Plus", usage: [{ primary: null, secondary: null }] });
	});
	it("reads Claude oauth/usage windows, per-model limits and extra usage", () => {
		const result = claudeHubUsage({ five_hour: { utilization: 10, resets_at: "2026-10-15T12:00:00Z" }, seven_day: { utilization: 50, resets_at: null }, limits: [{ kind: "weekly_scoped", percent: 30, scope: { model: { display_name: "Opus" } } }, { kind: "other", percent: 1 }], extra_usage: { is_enabled: true, monthly_limit: 50, used_credits: 12.5 } });
		expect(result.usage).toEqual([
			{ id: "claude", name: "Claude", spendControlReached: null, primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: Date.parse("2026-10-15T12:00:00Z") / 1000 }, secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: null } },
			{ id: "claude:Opus", name: "Opus weekly", spendControlReached: null, primary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: null }, secondary: null },
		]);
		expect(result.extraUsage).toEqual({ enabled: true, used: 12.5, limit: 50 });
		// Accounts that only list their windows in limits[]: the session window stands in for five_hour.
		expect(claudeHubUsage({ five_hour: null, seven_day: null, limits: [{ kind: "session", group: "session", percent: 7, resets_at: "2026-10-15T18:00:00Z", scope: null }, { kind: "weekly_scoped", group: "weekly", percent: 0, scope: { model: { display_name: "Fable" } } }] }).usage?.map(bucket => [bucket.name, bucket.primary?.usedPercent, bucket.secondary])).toEqual([["Claude", 7, null], ["Fable weekly", 0, null]]);
	});
	it("names Claude plans from the OAuth profile: Team seats by tier, Max by multiplier", () => {
		const profile = (organization: Record<string, unknown>) => claudeProfilePlan({ organization });
		expect(profile({ organization_type: "claude_team", seat_tier: "team_tier_1", rate_limit_tier: "default_claude_max_5x" })).toBe("Team premium 5x");
		expect(profile({ organization_type: "claude_team", seat_tier: "team_standard", rate_limit_tier: "default_raven" })).toBe("Team standard");
		expect(profile({ organization_type: "claude_max", rate_limit_tier: "default_claude_max_20x" })).toBe("Claude Max 20x");
		expect(profile({ organization_type: "claude_pro" })).toBe("Claude Pro");
		expect(claudeProfilePlan({})).toBeUndefined();
	});
});

describe("UsageHubs", () => {
	it("checks the key before saving a hub, and keeps the key out of the hub list", async () => withDirectory(async directory => {
		const { secrets, vault } = store(), { fetcher } = hubFixture();
		const hubs = new UsageHubs(usageHubFile(directory), vault, fetcher, none);
		await expect(hubs.request({ type: "add", url: "127.0.0.1:8317", key: "wrong" })).rejects.toThrow("rejected the management key");
		expect(await hubs.request({ type: "list" })).toEqual([]);
		const [hub] = await hubs.request({ type: "add", url: "http://127.0.0.1:8317/some/path", key: "secret", label: "Home hub" }) as UsageHub[];
		expect(hub).toMatchObject({ label: "Home hub", url: "http://127.0.0.1:8317" });
		expect(secrets.get(hub.id)).toBe("secret");
		expect(JSON.stringify(await new UsageHubs(usageHubFile(directory), vault, fetcher, none).request({ type: "list" }))).not.toContain("secret");
		await expect(hubs.request({ type: "add", url: "ftp://hub", key: "secret" })).rejects.toThrow("http or https");
		await hubs.request({ type: "remove", id: hub.id });
		expect(secrets.has(hub.id)).toBe(false);
	}));
	it("reads Codex and Claude accounts through api-call, skipping others and reporting failures per account", async () => withDirectory(async directory => {
		const files = [
			{ id: "codex.json", auth_index: "1", provider: "codex", email: "a@example.invalid", id_token: { chatgpt_account_id: "acct", plan_type: "plus" } },
			{ id: "claude.json", auth_index: "2", provider: "claude", email: "b@example.invalid" },
			{ id: "broken.json", auth_index: "3", provider: "claude" },
			{ id: "gemini.json", auth_index: "4", provider: "gemini" },
			{ id: "off.json", auth_index: "5", provider: "codex", disabled: true },
		];
		const { vault } = store();
		const { fetcher, calls } = hubFixture({ files, upstream: (url, authIndex) => authIndex === "3" ? { status_code: 401, body: "{}" } : url.includes("chatgpt") ? { status_code: 200, body: JSON.stringify({ rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18_000 } } }) } : url.endsWith("/profile") ? { status_code: 200, body: JSON.stringify({ organization: { organization_type: "claude_max", rate_limit_tier: "default_claude_max_5x" } }) } : { status_code: 200, body: JSON.stringify({ five_hour: { utilization: 20, resets_at: null } }) } });
		const hubs = new UsageHubs(usageHubFile(directory), vault, fetcher, none);
		const [hub] = await hubs.request({ type: "add", url: "http://hub.local:8317", key: "secret" }) as UsageHub[];
		const snapshot = await hubs.request({ type: "check", id: hub.id }) as UsageHubSnapshot;
		expect(snapshot.skipped).toBe(1);
		expect(snapshot.unreadProviders).toEqual(["gemini"]);
		expect(snapshot.accounts.map(account => [account.id, account.provider, account.email])).toEqual([["codex.json", "codex", "a@example.invalid"], ["claude.json", "claude", "b@example.invalid"], ["broken.json", "claude", undefined]]);
		expect(snapshot.accounts[0].status).toMatchObject({ plan: "ChatGPT Plus", identity: "a@example.invalid", usage: [{ primary: { usedPercent: 40, windowDurationMins: 300 } }] });
		expect(snapshot.accounts[1].status).toMatchObject({ plan: "Claude Max 5x", usage: [{ primary: { usedPercent: 20 } }] });
		expect(snapshot.accounts[2].status.usageError).toBe("The provider refused the hub's request (HTTP 401).");
		const codexCall = calls.find(call => call.url.endsWith("api-call") && (call.body as { auth_index: string }).auth_index === "1")!.body as { header: Record<string, string>; method: string };
		expect(codexCall).toMatchObject({ method: "GET", header: { Authorization: "Bearer $TOKEN$", "Chatgpt-Account-Id": "acct", "OpenAI-Beta": "codex-1" } });
		expect(calls.every(call => call.authorization === "Bearer secret" || call.url.endsWith("auth-files"))).toBe(true);
	}));
	it("reports a hub it can't reach without failing the check", async () => withDirectory(async directory => {
		const { vault } = store(), reachable = hubFixture();
		const [hub] = await new UsageHubs(usageHubFile(directory), vault, reachable.fetcher, none).request({ type: "add", url: "http://hub.local:8317", key: "secret" }) as UsageHub[];
		const snapshot = await new UsageHubs(usageHubFile(directory), vault, hubFixture({ down: true }).fetcher, none).request({ type: "check", id: hub.id }) as UsageHubSnapshot;
		expect(snapshot).toMatchObject({ accounts: [], error: "Couldn't reach the hub at http://hub.local:8317." });
	}));
});

describe("importable hubs", () => {
	it("reads enabled CLIProxyAPI sources and their keys from the other app's settings, skipping the rest", async () => withDirectory(async directory => {
		mkdirSync(path.join(directory, "secrets"));
		writeFileSync(path.join(directory, "settings.json"), JSON.stringify({ usageLimitSources: {
			"claude-pool-hub": { kind: "cliproxy", label: "Claude", url: "http://127.0.0.1:8317/", enabled: true, managementKey: "••••••" },
			"off-hub": { kind: "cliproxy", url: "http://10.0.0.2:8317", enabled: false },
			"no-key": { kind: "cliproxy", url: "http://10.0.0.3:8317" },
			"other": { kind: "something-else", url: "http://10.0.0.4" },
		} }));
		const secret = (id: string, value: string) => writeFileSync(path.join(directory, "secrets", `usage-limit-source-${Buffer.from(id).toString("base64url")}.bin`), value);
		secret("claude-pool-hub", "secret\n"); secret("off-hub", "x");
		expect(importableHubs(directory)).toEqual([{ label: "Claude", url: "http://127.0.0.1:8317", key: "secret" }]);
		expect(importableHubs(path.join(directory, "missing"))).toEqual([]);
		const { vault, secrets } = store(), { fetcher } = hubFixture();
		const hubs = new UsageHubs(usageHubFile(directory), vault, fetcher, () => importableHubs(directory));
		expect(await hubs.request({ type: "importable-hubs" })).toEqual([{ label: "Claude", url: "http://127.0.0.1:8317" }]);
		const [hub] = await hubs.request({ type: "import-hubs" }) as UsageHub[];
		expect(hub).toMatchObject({ label: "Claude", url: "http://127.0.0.1:8317" }); expect(secrets.get(hub.id)).toBe("secret");
		expect(await hubs.request({ type: "importable-hubs" })).toEqual([]);
	}));
	it("never connects a found hub on its own: it is offered until the person adds it, one at a time", async () => withDirectory(async directory => {
		const { vault, secrets } = store(), { fetcher, calls } = hubFixture();
		const found = vi.fn(() => [{ label: "Claude", url: "http://127.0.0.1:8317", key: "secret" }, { label: "Old", url: "http://10.0.0.9:8317", key: "wrong" }]);
		const hubs = new UsageHubs(usageHubFile(directory), vault, fetcher, found);
		expect(await hubs.request({ type: "list" })).toEqual([]);
		expect(calls).toHaveLength(0); expect(secrets.size).toBe(0);
		expect(await hubs.request({ type: "importable-hubs" })).toEqual([{ label: "Claude", url: "http://127.0.0.1:8317" }, { label: "Old", url: "http://10.0.0.9:8317" }]);
		const [added] = await hubs.request({ type: "import-hubs", url: "http://127.0.0.1:8317" }) as UsageHub[];
		expect(added).toMatchObject({ label: "Claude", url: "http://127.0.0.1:8317" }); expect(secrets.get(added.id)).toBe("secret");
		expect(calls.filter(call => call.authorization === "Bearer wrong")).toHaveLength(0);
		expect(await hubs.request({ type: "importable-hubs" })).toEqual([{ label: "Old", url: "http://10.0.0.9:8317" }]);
		await expect(hubs.request({ type: "import-hubs", url: "http://10.0.0.5:8317" })).rejects.toThrow("no longer");
		// A hub the person added stays connected next launch; one they removed is offered again, never reconnected.
		expect((await new UsageHubs(usageHubFile(directory), vault, fetcher, found).request({ type: "list" }) as UsageHub[]).map(hub => hub.url)).toEqual(["http://127.0.0.1:8317"]);
		await hubs.request({ type: "remove", id: added.id });
		const relaunched = new UsageHubs(usageHubFile(directory), vault, fetcher, found);
		expect(await relaunched.request({ type: "list" })).toEqual([]);
		expect((await relaunched.request({ type: "importable-hubs" }) as { url: string }[]).map(hub => hub.url)).toEqual(["http://127.0.0.1:8317", "http://10.0.0.9:8317"]);
	}));
	it("saves a hub once however many entries or clicks name its address", async () => withDirectory(async directory => {
		const { vault, secrets } = store(), { fetcher } = hubFixture();
		const found = () => [{ label: "Claude", url: "http://127.0.0.1:8317/", key: "secret" }, { label: "Claude again", url: "http://127.0.0.1:8317", key: "secret" }];
		const hubs = new UsageHubs(usageHubFile(directory), vault, fetcher, found);
		expect(await hubs.request({ type: "importable-hubs" })).toEqual([{ label: "Claude", url: "http://127.0.0.1:8317" }]);
		expect(await hubs.request({ type: "import-hubs", url: "http://127.0.0.1:8317" })).toHaveLength(1);
		const racing = new UsageHubs(path.join(directory, "racing-hubs.json"), vault, fetcher, found);
		const [typed, imported, again] = await Promise.all([racing.request({ type: "add", url: "http://127.0.0.1:8317/", key: "secret" }), racing.request({ type: "import-hubs", url: "http://127.0.0.1:8317" }).catch(() => "gone"), racing.request({ type: "add", url: "127.0.0.1:8317", key: "secret" })]);
		expect(typed).toHaveLength(1); expect(again).toHaveLength(1); expect(imported === "gone" || (imported as UsageHub[]).length === 1).toBe(true);
		expect(await racing.request({ type: "list" })).toHaveLength(1);
		expect(secrets.size).toBe(2);
	}));
	it("refuses an unreadable address instead of adding every found hub", async () => withDirectory(async directory => {
		const { vault, secrets } = store(), { fetcher, calls } = hubFixture();
		const hubs = new UsageHubs(usageHubFile(directory), vault, fetcher, () => [{ label: "Claude", url: "http://127.0.0.1:8317", key: "secret" }, { label: "Other", url: "http://10.0.0.9:8317", key: "secret" }]);
		await expect(hubs.request({ type: "import-hubs", url: "http://[bad" })).rejects.toThrow("Enter the hub's address");
		expect(await hubs.request({ type: "list" })).toEqual([]); expect(calls).toHaveLength(0); expect(secrets.size).toBe(0);
	}));
	it("keeps memory, file and vault in step when saving fails", async () => withDirectory(async directory => {
		const { vault, secrets } = store(), { fetcher } = hubFixture(), file = usageHubFile(directory);
		const hubs = new UsageHubs(file, vault, fetcher, none);
		// A directory where the temporary file goes makes every save fail.
		mkdirSync(`${file}.tmp`);
		await expect(hubs.request({ type: "add", url: "http://127.0.0.1:8317", key: "secret" })).rejects.toThrow();
		expect(await hubs.request({ type: "list" })).toEqual([]); expect(secrets.size).toBe(0);
		rmSync(`${file}.tmp`, { recursive: true });
		// The retry saves it rather than finding it already added.
		const [hub] = await hubs.request({ type: "add", url: "http://127.0.0.1:8317", key: "secret" }) as UsageHub[];
		expect((await new UsageHubs(file, vault, fetcher, none).request({ type: "list" }) as UsageHub[]).map(value => value.id)).toEqual([hub.id]);
		mkdirSync(`${file}.tmp`);
		await expect(hubs.request({ type: "remove", id: hub.id })).rejects.toThrow();
		expect(await hubs.request({ type: "list" })).toEqual([hub]); expect(secrets.get(hub.id)).toBe("secret");
	}));
	it("keeps a hub removable when its key can't be deleted", async () => withDirectory(async directory => {
		const { vault, secrets } = store(), { fetcher } = hubFixture(), file = usageHubFile(directory);
		let failing = true;
		const flaky = { ...vault, remove: (id: string) => { if (failing) throw new Error("locked"); vault.remove(id); } };
		const hubs = new UsageHubs(file, flaky, fetcher, none);
		const [hub] = await hubs.request({ type: "add", url: "http://127.0.0.1:8317", key: "secret" }) as UsageHub[];
		await expect(hubs.request({ type: "remove", id: hub.id })).rejects.toThrow("locked");
		expect(await hubs.request({ type: "list" })).toEqual([hub]); expect(secrets.get(hub.id)).toBe("secret");
		expect(await new UsageHubs(file, flaky, fetcher, none).request({ type: "list" })).toEqual([hub]);
		failing = false;
		expect(await hubs.request({ type: "remove", id: hub.id })).toEqual([]); expect(secrets.size).toBe(0);
		// The key and then the file both fail: the hub stays listed this session, so Remove can be tried again.
		const [second] = await hubs.request({ type: "add", url: "http://127.0.0.1:8318", key: "secret" }) as UsageHub[];
		failing = true;
		const realSave = (hubs as unknown as { save: (list: UsageHub[]) => void }).save.bind(hubs);
		let saves = 0;
		(hubs as unknown as { save: (list: UsageHub[]) => void }).save = list => { if (++saves > 1) throw new Error("disk full"); realSave(list); };
		await expect(hubs.request({ type: "remove", id: second.id })).rejects.toThrow("locked");
		expect(await hubs.request({ type: "list" })).toEqual([second]);
		failing = false; (hubs as unknown as { save: (list: UsageHub[]) => void }).save = realSave;
		expect(await hubs.request({ type: "remove", id: second.id })).toEqual([]); expect(secrets.size).toBe(0);
	}));
	it("removes only a hub it has: another credential's id leaves the vault alone", async () => withDirectory(async directory => {
		const { vault, secrets } = store(), { fetcher } = hubFixture();
		secrets.set("issue-tracker-key", "keep me");
		const hubs = new UsageHubs(usageHubFile(directory), vault, fetcher, none);
		await expect(hubs.request({ type: "remove", id: "issue-tracker-key" })).rejects.toThrow("no longer set up");
		expect(secrets.get("issue-tracker-key")).toBe("keep me");
	}));
	it("takes one found hub's address from a window, or none for all of them", () => {
		expect(validateUsageHubRequest({ type: "import-hubs", url: "http://127.0.0.1:8317" })).toEqual({ type: "import-hubs", url: "http://127.0.0.1:8317" });
		expect(validateUsageHubRequest({ type: "import-hubs" })).toEqual({ type: "import-hubs" });
		expect(() => validateUsageHubRequest({ type: "import-hubs", url: 3 })).toThrow("Invalid usage hub url.");
	});
	it("keeps hubs saved by an earlier version", async () => withDirectory(async directory => {
		const saved = { id: "hub-1", label: "Home", url: "http://127.0.0.1:8317", createdAt: "2026-12-01T00:00:00Z" };
		writeFileSync(usageHubFile(directory), JSON.stringify({ hubs: [saved], declined: ["http://10.0.0.9:8317"] }));
		const { vault } = store(), { fetcher } = hubFixture();
		expect(await new UsageHubs(usageHubFile(directory), vault, fetcher, none).request({ type: "list" })).toEqual([saved]);
	}));
});
