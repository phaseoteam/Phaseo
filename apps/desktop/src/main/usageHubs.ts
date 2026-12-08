import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { AccountStatus, UsageWindow } from "../shared/workspace";
import type { ImportableHub, UsageHub, UsageHubAccount, UsageHubRequest, UsageHubSnapshot } from "../shared/usageHubs";
import { claudeLimits } from "./claudeLimits";
import { planName } from "./accountStatus";

/** Where management keys live: the app's encrypted credential store. */
export type HubSecrets = { set: (id: string, value: string) => Promise<void>; get: (id: string) => Promise<string>; remove: (id: string) => void };
type Fetch = typeof fetch;

const CODEX_USAGE = "https://chatgpt.com/backend-api/wham/usage";
const CLAUDE_USAGE = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_PROFILE = "https://api.anthropic.com/api/oauth/profile";
const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined;

class HubError extends Error {}

/** Codex's wham/usage: used_percent 0–100, reset_at in epoch seconds, limit_window_seconds for the length. */
export function codexHubUsage(value: unknown, fallbackPlan?: string): Pick<AccountStatus, "usage" | "plan"> {
	const body = object(value), limits = object(body.rate_limit);
	const window = (input: unknown, fallbackMinutes: number): UsageWindow | null => {
		const entry = object(input);
		if (typeof entry.used_percent !== "number" || !Number.isFinite(entry.used_percent)) return null;
		return { usedPercent: Math.min(100, Math.max(0, entry.used_percent)), windowDurationMins: typeof entry.limit_window_seconds === "number" && entry.limit_window_seconds > 0 ? Math.round(entry.limit_window_seconds / 60) : fallbackMinutes, resetsAt: typeof entry.reset_at === "number" && entry.reset_at > 0 ? entry.reset_at : null };
	};
	const plan = planName("codex", text(body.plan_type) ?? fallbackPlan);
	return { usage: [{ id: "codex", name: "Codex", primary: window(limits.primary_window, 300), secondary: window(limits.secondary_window, 10080), spendControlReached: null }], ...plan ? { plan } : {} };
}

/** Anthropic's oauth/usage, the same windows Claude Code's /usage shows. */
export function claudeHubUsage(value: unknown): Pick<AccountStatus, "usage" | "extraUsage"> {
	return claudeLimits(object(value) as Parameters<typeof claudeLimits>[0]);
}

/**
 * The plan from Claude's OAuth profile, which usage doesn't report: Team seats by seat tier, Max by its multiplier.
 * Accounts on different plans have different-sized limits, so the rings group by it.
 */
export function claudeProfilePlan(value: unknown): string | undefined {
	const organization = object(object(value).organization);
	const type = text(organization.organization_type), seat = text(organization.seat_tier), multiplier = text(organization.rate_limit_tier)?.match(/max_(\d+x)\b/)?.[1];
	// A premium seat's rate tier says how big it is (max_5x), which is what the tag beside its rings shows.
	if (type === "claude_team") return seat === "team_standard" ? "Team standard" : seat ? `Team premium${multiplier ? ` ${multiplier}` : ""}` : "Claude Team";
	if (type === "claude_max") return multiplier ? `Claude Max ${multiplier}` : "Claude Max";
	if (type === "claude_pro") return "Claude Pro";
	if (type === "claude_enterprise") return "Claude Enterprise";
	return undefined;
}

/** Runs tasks a few at a time, keeping their order. */
async function limited<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length); let next = 0;
	await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const index = next++; results[index] = await run(items[index]); } }));
	return results;
}

/**
 * Hubs another desktop app on this computer is set up with: its settings in ~/.t3/userdata name each CLIProxyAPI
 * source, and its secret store keeps the management key in a file named after the source id.
 */
export function importableHubs(userData = path.join(homedir(), ".t3", "userdata")): (ImportableHub & { key: string })[] {
	let settings: Record<string, unknown>;
	try { settings = object(JSON.parse(readFileSync(path.join(userData, "settings.json"), "utf8"))); } catch { return []; }
	return Object.entries(object(settings.usageLimitSources)).flatMap(([id, value]) => {
		const source = object(value);
		if (source.kind !== "cliproxy" || source.enabled === false || typeof source.url !== "string") return [];
		let key: string;
		try { key = readFileSync(path.join(userData, "secrets", `usage-limit-source-${Buffer.from(id).toString("base64url")}.bin`), "utf8").trim(); } catch { return []; }
		if (!key || /[^\x20-\x7e]/.test(key)) return [];
		let url: string;
		try { url = new URL(source.url).origin; } catch { return []; }
		return [{ label: text(source.label) ?? new URL(url).host, url, key }];
	});
}

/** A hub's address as it is saved: the origin, so "http://host:8317/" and "http://host:8317" are one hub. */
const hubOrigin = (address: string) => { try { return new URL(address.includes("://") ? address : `http://${address}`).origin; } catch { return undefined; } };

export class UsageHubs {
	private hubs: UsageHub[];
	/** Adds, imports and removals run one at a time, so a click racing another never saves an address twice. */
	private changes: Promise<unknown> = Promise.resolve();
	/** Plans rarely change, so each account's profile is read once per launch. */
	private readonly plans = new Map<string, string | null>();
	constructor(private readonly file: string, private readonly secrets: HubSecrets, private readonly fetcher: Fetch = fetch, private readonly found: () => ReturnType<typeof importableHubs> = () => importableHubs()) {
		// The file was a bare list of hubs, then also listed removed ones while found hubs were connected on their own.
		let stored: unknown;
		try { stored = JSON.parse(readFileSync(file, "utf8")) as unknown; } catch { stored = []; }
		const hubs = Array.isArray(stored) ? stored : object(stored).hubs;
		this.hubs = Array.isArray(hubs) ? hubs.filter((hub): hub is UsageHub => typeof hub?.id === "string" && typeof hub?.url === "string" && typeof hub?.label === "string") : [];
	}
	private serial<T>(change: () => Promise<T>): Promise<T> {
		const next = this.changes.then(change, change);
		this.changes = next.catch(() => undefined);
		return next;
	}
	/** Found hubs not saved yet, one per address however many entries the other app has for it. */
	private missing() {
		const seen = new Set(this.hubs.map(hub => hub.url));
		return this.found().flatMap(hub => { const url = hubOrigin(hub.url); if (!url || seen.has(url)) return []; seen.add(url); return [{ ...hub, url }]; });
	}
	/** Saves `hubs` and only then makes them the list, so a failed write leaves memory and the file in step. */
	private save(hubs: UsageHub[]) { writeFileSync(`${this.file}.tmp`, JSON.stringify({ hubs }, null, 2)); renameSync(`${this.file}.tmp`, this.file); this.hubs = hubs; }

	/**
	 * Hubs found in another app's settings are never connected on their own: Settings offers them, and each is added
	 * only when the person adds it (`import-hubs`). A hub they add, typed or found, is their permission to read what it
	 * reports. Hubs already saved stay connected.
	 */
	async request(request: UsageHubRequest): Promise<UsageHub[] | UsageHubSnapshot | ImportableHub[]> {
		if (request.type === "list") return this.hubs;
		if (request.type === "importable-hubs") return this.missing().map(({ label, url }) => ({ label, url }));
		if (request.type === "import-hubs") return this.serial(async () => {
			const wanted = request.url === undefined ? undefined : hubOrigin(request.url);
			// A given address that can't be read names no hub; it must never fall through to adding them all.
			if (request.url !== undefined && wanted === undefined) throw new Error("Enter the hub's address, such as http://127.0.0.1:8317.");
			// Already added (by a click that won a race, or typed in): nothing to do.
			if (wanted && this.hubs.some(hub => hub.url === wanted)) return this.hubs;
			const chosen = this.missing().filter(hub => wanted === undefined || hub.url === wanted);
			if (wanted !== undefined && !chosen.length) throw new Error("That hub is no longer set up in the other app.");
			for (const hub of chosen) await this.add(hub.url, hub.key, hub.label);
			return this.hubs;
		});
		if (request.type === "remove") return this.serial(async () => {
			// Only a hub's own key: the vault holds other credentials too, so an unknown id deletes nothing.
			if (!this.hubs.some(hub => hub.id === request.id)) throw new Error("This hub is no longer set up.");
			// The record goes first: if it can't be saved, the hub and its key both stay. If the key can't be deleted, the
			// record comes back, so Remove can be tried again instead of leaving a key no hub points to. When the file can't
			// be written either, the hub stays in this session's list, so Remove can still be retried before quitting.
			const before = this.hubs;
			this.save(before.filter(hub => hub.id !== request.id));
			try { this.secrets.remove(request.id); } catch (error) { try { this.save(before); } catch { this.hubs = before; } throw error; }
			return this.hubs;
		});
		if (request.type === "check") {
			const hub = this.hubs.find(value => value.id === request.id);
			if (!hub) throw new Error("This hub is no longer set up.");
			return this.check(hub, await this.secrets.get(hub.id));
		}
		return this.serial(() => this.add(request.url, request.key, request.label));
	}

	/** Saves a hub after checking its key, unless one at the same address is saved already. Callers hold `serial`. */
	private async add(address: string, key: string, label?: string) {
		let url: URL;
		try { url = new URL(address.includes("://") ? address : `http://${address}`); } catch { throw new Error("Enter the hub's address, such as http://127.0.0.1:8317."); }
		if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Use an http or https address without a username or password.");
		if (this.hubs.some(hub => hub.url === url.origin)) return this.hubs;
		const hub: UsageHub = { id: `hub-${randomUUID()}`, label: label ?? url.host, url: url.origin, createdAt: new Date().toISOString() };
		// Listing accounts once proves the address and key before anything is saved.
		await this.accounts(hub, key);
		await this.secrets.set(hub.id, key);
		// A hub that can't be saved isn't kept in memory either, so a retry saves it instead of finding it "already added".
		try { this.save([...this.hubs, hub]); } catch (error) { this.secrets.remove(hub.id); throw error; }
		return this.hubs;
	}

	private async management(hub: UsageHub, key: string, endpoint: string, body?: unknown): Promise<unknown> {
		let response: Response;
		try {
			response = await this.fetcher(new URL(`/v0/management/${endpoint}`, hub.url), { method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${key}`, ...body === undefined ? {} : { "Content-Type": "application/json" } }, ...body === undefined ? {} : { body: JSON.stringify(body) }, signal: AbortSignal.timeout(15_000) });
		} catch { throw new HubError(`Couldn't reach the hub at ${hub.url}.`); }
		if (response.status === 401) throw new HubError("The hub rejected the management key. CLIProxyAPI blocks an address for 30 minutes after five wrong keys, so check it before trying again.");
		if (response.status === 403) throw new HubError("The hub refused management access. If it runs on another computer, turn on remote management (allow-remote) in its config.");
		if (response.status === 404) throw new HubError("This hub has no management API. Set a management secret key in its config.");
		if (!response.ok) throw new HubError(`The hub answered HTTP ${response.status}.`);
		try { return await response.json(); } catch { throw new HubError("The hub sent a reply Phaseo couldn't read."); }
	}

	private async accounts(hub: UsageHub, key: string) {
		const files = object(await this.management(hub, key, "auth-files")).files;
		if (!Array.isArray(files)) throw new HubError("The hub sent an account list Phaseo couldn't read.");
		return files.map(object).filter(file => typeof file.auth_index === "string" && !file.disabled);
	}

	/** The hub calls the provider with the account's own token, substituted for $TOKEN$. */
	private async upstream(hub: UsageHub, key: string, authIndex: string, url: string, header: Record<string, string>) {
		const result = object(await this.management(hub, key, "api-call", { auth_index: authIndex, method: "GET", url, header }));
		const status = typeof result.status_code === "number" ? result.status_code : 0;
		if (status < 200 || status > 299) throw new HubError(`The provider refused the hub's request (HTTP ${status}).`);
		try { return JSON.parse(typeof result.body === "string" ? result.body : "null") as unknown; } catch { throw new HubError("The provider sent usage Phaseo couldn't read."); }
	}

	/** Best effort: without a plan the account is still shown, just not grouped by tier. */
	private async claudePlan(hub: UsageHub, key: string, file: Record<string, unknown>) {
		const id = `${hub.id}:${String(file.id ?? file.auth_index)}`;
		if (this.plans.has(id)) return this.plans.get(id) ?? undefined;
		try { const plan = claudeProfilePlan(await this.upstream(hub, key, file.auth_index as string, CLAUDE_PROFILE, { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20" })); this.plans.set(id, plan ?? null); return plan; }
		catch { return undefined; }
	}

	async check(hub: UsageHub, key: string): Promise<UsageHubSnapshot> {
		const checkedAt = new Date().toISOString();
		let files: Record<string, unknown>[];
		try { files = await this.accounts(hub, key); }
		catch (error) { return { hubId: hub.id, checkedAt, accounts: [], skipped: 0, error: error instanceof HubError ? error.message : "The hub could not list its accounts." }; }
		const readable = files.filter(file => file.provider === "codex" || file.provider === "claude");
		const accounts = await limited(readable, 4, async (file): Promise<UsageHubAccount> => {
			const provider = file.provider as "codex" | "claude", token = object(file.id_token), email = text(file.email);
			const base: AccountStatus = { checkedAt: new Date().toISOString(), authenticated: true, ...email ? { identity: email } : {} };
			try {
				if (provider === "codex") {
					const account = text(token.chatgpt_account_id);
					const body = await this.upstream(hub, key, file.auth_index as string, CODEX_USAGE, { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", "OpenAI-Beta": "codex-1", Originator: "Codex Desktop", ...account ? { "Chatgpt-Account-Id": account } : {} });
					// CLIProxyAPI names the plan plan_type in the token summary.
					Object.assign(base, codexHubUsage(body, text(token.plan_type) ?? text(token.chatgpt_plan_type)));
				} else {
					const [usage, plan] = await Promise.all([this.upstream(hub, key, file.auth_index as string, CLAUDE_USAGE, { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20" }), this.claudePlan(hub, key, file)]);
					Object.assign(base, claudeHubUsage(usage), plan ? { plan } : {});
				}
			} catch (error) { base.usageError = error instanceof HubError ? error.message : "Phaseo couldn't read this account's usage."; }
			return { id: text(file.id) ?? (file.auth_index as string), provider, ...email ? { email } : {}, status: base };
		});
		// The providers left out are named, so "not read" says which ones rather than looking like missing accounts.
		const unreadProviders = [...new Set(files.filter(file => !readable.includes(file)).map(file => text(file.provider) ?? "unknown"))].sort();
		return { hubId: hub.id, checkedAt, accounts, skipped: files.length - readable.length, ...unreadProviders.length ? { unreadProviders } : {} };
	}
}

export const usageHubFile = (directory: string) => path.join(directory, "usage-hubs.json");
