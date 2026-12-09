/**
 * Installed Agent Plugins and the marketplaces they come from.
 *
 * Layout under the plugins folder (in user data), after Codex's:
 *   state.json                              what is installed and on, and marketplaces people added
 *   installed/<marketplace>/<name>/<version>/  a copy of each plugin; `local` for folders installed from this computer
 *   data/<marketplace>/<name>/              PLUGIN_DATA (§9.1), kept across updates
 *   marketplaces/<id>.json                  the last copy of each catalogue
 * Bundled plugins ship with the app (`<app>/plugins/<name>`), are keyed `<name>@phaseo` and load in place.
 *
 * A plugin's MCP servers become saved MCP connections, tagged with the plugin, so sign-in, header storage, per-chat choices
 * and every agent's MCP support work for them unchanged. Its skills join the skill catalogues (see skillSources).
 */
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadPlugin, defaultCommandResolver, iconType, type CommandResolver, type LoadedPlugin, type PluginSkillFile } from "./loader";
import { detailsPin, fetchEntryDetails, type EntryDetails } from "./marketplaceDetails";
import { defaultMarketplaces, githubRepository, marketplaceIdFor, marketplaceManifests, parseMarketplace, rawGithubUrl, type MarketplaceEntry, type MarketplaceSource } from "./marketplaces";
import { fetchPluginSource, runGit, type GitRunner } from "./fetchSource";
import { parsePluginKey, pluginKey, validMarketplaceId, validPluginName, type AgentPluginCommand, type AgentPluginOrigin, type AgentPluginsOverview, type InstalledAgentPlugin, type MarketplaceListing } from "../../shared/agentPlugins";
import type { McpConnection, McpOAuthSettings } from "../../shared/mcp";

export const bundledMarketplace = "phaseo";
const localMarketplace = "local";
const listingMaxAge = 6 * 60 * 60_000, detailsMaxAge = 7 * 24 * 60 * 60_000, maximumIcon = 192 * 1024, describeConcurrency = 6;

type PluginRecord = { enabled: boolean; origin: AgentPluginOrigin; installedAt: string; directory?: string };
type State = { version: 1; plugins: Record<string, PluginRecord>; marketplaces: MarketplaceSource[] };
type Listing = { fetchedAt: string; name: string; owner?: string; entries: MarketplaceEntry[] };
/** Details looked up for one marketplace entry, by `<marketplace>/<name>`; `pin` is the source they came from (detailsPin). */
type SavedDetails = EntryDetails & { pin: string; checkedAt: string };

/** One MCP connection a plugin wants saved, with fixed header values and an OAuth client secret for the vault. */
export type PluginConnection = { connection: McpConnection; headers?: Record<string, string>; clientSecret?: string };
/** How the service saves its connections; the workspace runtime implements it (see WorkspaceRuntime.syncPluginMcp). */
export type PluginMcpSink = { syncPluginConnections(key: string, connections: PluginConnection[]): Promise<void> };
/** OAuth clients Phaseo registered with services that don't let apps register themselves (Google), by name. */
export type OAuthClients = Record<string, { clientId: string; clientSecret?: string }>;
/** The credential vault (encrypted on this device), for the person's own OAuth client. */
export type PluginSecrets = { get(id: string): Promise<string | undefined | null>; set(id: string, value: string): Promise<void> | void; remove(id: string): Promise<void> | void };
const googleClientSecret = "agent-plugins:oauth-client:google";

/** A stable connection ID for a plugin's server, so reinstalling keeps its sign-in and per-chat choices. */
export function pluginConnectionId(key: string, server: string) {
	const hex = createHash("sha256").update(`agent-plugin\0${key}\0${server}`).digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 17), 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Phaseo's per-server settings in `extensions["app.phaseo"].mcp.<server>`: `signIn: "required"` for servers that need a
 * sign-in but never answer 401 (Google's), `oauth.client` naming one of Phaseo's registered clients, `oauth.scope`.
 */
export function serverOAuth(plugin: LoadedPlugin, server: string, clients: OAuthClients): { oauth?: McpOAuthSettings; clientSecret?: string } {
	const declared = isObject(plugin.manifest.extension?.mcp) ? (plugin.manifest.extension.mcp as Record<string, unknown>)[server] : undefined;
	const spec = plugin.servers.find(value => value.name === server);
	// Google's Workspace MCP servers (gmailmcp.googleapis.com and the rest) need a sign-in, never answer 401 and don't let
	// apps register, so any plugin's server there (Cursor's and Codex's Gmail too) gets the same treatment as ours.
	const google = spec?.transport === "http" && new URL(spec.url).hostname.endsWith("mcp.googleapis.com");
	const settings: Record<string, unknown> = isObject(declared) ? declared : google ? { signIn: "required", oauth: { client: "google" } } : {};
	const oauth = isObject(settings.oauth) ? settings.oauth : {}, client = typeof oauth.client === "string" ? clients[oauth.client] : undefined;
	const declaredScope = typeof oauth.scope === "string" && oauth.scope.trim() && oauth.scope.length <= 1000 ? oauth.scope.trim() : undefined;
	const scope = declaredScope ?? (spec?.transport === "http" ? spec.scope : undefined);
	const value: McpOAuthSettings = { ...(client ? { clientId: client.clientId, ...(client.clientSecret ? { clientSecret: true } : {}) } : {}), ...(scope ? { scope } : {}), ...(settings.signIn === "required" ? { status: "needs-sign-in" as const, required: true } : {}) };
	return Object.keys(value).length ? { oauth: value, ...(client?.clientSecret ? { clientSecret: client.clientSecret } : {}) } : {};
}

export function pluginConnections(key: string, plugin: LoadedPlugin, enabled: boolean, clients: OAuthClients = {}): PluginConnection[] {
	return plugin.servers.map(server => {
		const base = { id: pluginConnectionId(key, server.name), name: plugin.servers.length === 1 ? plugin.manifest.displayName.slice(0, 100) : `${plugin.manifest.displayName} ${server.name}`.slice(0, 100), enabled, plugin: { key, server: server.name } };
		if (server.transport === "stdio") return { connection: { ...base, transport: "stdio", executable: server.executable, arguments: server.arguments, env: server.env, cwd: server.cwd } };
		const { oauth, clientSecret } = serverOAuth(plugin, server.name, clients), names = Object.keys(server.headers);
		return { connection: { ...base, transport: "http", url: server.url, ...(names.length ? { secretHeaders: names } : {}), ...(oauth ? { oauth } : {}) }, ...(names.length ? { headers: server.headers } : {}), ...(clientSecret ? { clientSecret } : {}) };
	});
}

export class AgentPluginService {
	private state: State = { version: 1, plugins: {}, marketplaces: [] };
	private readonly loaded = new Map<string, LoadedPlugin | Error>();
	private readonly listings = new Map<string, Listing | Error>();
	/** Installed plugins' icons as data URLs (or an https image), read when the plugin loads. */
	private readonly icons = new Map<string, string>();
	private readonly details = new Map<string, SavedDetails>();
	private readonly describing = new Set<string>();
	private describeQueue: { source: MarketplaceSource; entry: MarketplaceEntry }[] = [];
	private describeWorkers = 0;
	private detailsSave?: ReturnType<typeof setTimeout>;
	private queue: Promise<unknown> = Promise.resolve();
	private refreshing?: Promise<void>;
	private readonly controller = new AbortController();
	onChange?: () => void;

	/** The person's own Google client (Google Cloud Personal mode), from the vault; it wins over one built into the app. */
	private googleClient?: { clientId: string; clientSecret?: string };

	constructor(private readonly options: { root: string; bundledRoot?: string; mcp: PluginMcpSink; oauthClients?: OAuthClients; secrets?: PluginSecrets; fetcher?: typeof fetch; git?: GitRunner; resolveCommand?: CommandResolver; now?: () => Date }) {}

	private clients(): OAuthClients { return { ...this.options.oauthClients, ...(this.googleClient ? { google: this.googleClient } : {}) }; }

	private get root() { return this.options.root; }
	private dataDirectory(key: string) { const { name, marketplace } = parsePluginKey(key); return path.join(this.root, "data", marketplace, name); }
	private now() { return (this.options.now?.() ?? new Date()).toISOString(); }
	/** Mutations run one at a time, so two installs cannot interleave their state writes. */
	private serial<T>(work: () => Promise<T>): Promise<T> { const next = this.queue.then(work, work); this.queue = next.catch(() => undefined); return next; }

	async start() {
		await this.serial(async () => {
			await mkdir(this.root, { recursive: true });
			try {
				const value = JSON.parse(await readFile(path.join(this.root, "state.json"), "utf8")) as State;
				if (value?.version === 1 && isObject(value.plugins)) this.state = { version: 1, plugins: value.plugins, marketplaces: Array.isArray(value.marketplaces) ? value.marketplaces.filter(item => isObject(item) && validMarketplaceId(item.id)) : [] };
			} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Plugin state could not be read; starting empty.", error); }
			try { const saved = await this.options.secrets?.get(googleClientSecret); if (saved) this.googleClient = JSON.parse(saved) as { clientId: string; clientSecret?: string }; } catch { /* Set up again from Plugins. */ }
			await this.registerBundled();
			try { for (const [id, value] of Object.entries(JSON.parse(await readFile(path.join(this.root, "marketplaces", "details.json"), "utf8")) as Record<string, SavedDetails>)) if (isObject(value) && typeof value.pin === "string") this.details.set(id, value); } catch { /* Looked up again. */ }
			for (const source of this.marketplaceSources()) {
				try { this.listings.set(source.id, JSON.parse(await readFile(path.join(this.root, "marketplaces", `${source.id}.json`), "utf8")) as Listing); } catch { /* Fetched on first refresh. */ }
			}
			for (const key of Object.keys(this.state.plugins)) await this.reload(key);
			await this.save();
		});
	}
	close() { this.controller.abort(); if (this.detailsSave) clearTimeout(this.detailsSave); }

	/** Bundled plugins are added once, off; people turn them on (their servers need a sign-in first anyway). */
	private async registerBundled() {
		const bundled = this.options.bundledRoot; if (!bundled) return;
		let names: string[];
		try { names = (await readdir(bundled, { withFileTypes: true })).filter(entry => entry.isDirectory() && validPluginName(entry.name)).map(entry => entry.name); } catch { return; }
		for (const name of names) {
			const key = pluginKey(name, bundledMarketplace);
			this.state.plugins[key] = { enabled: this.state.plugins[key]?.enabled ?? false, origin: { kind: "bundled" }, installedAt: this.state.plugins[key]?.installedAt ?? this.now(), directory: path.join(bundled, name) };
		}
		for (const [key, record] of Object.entries(this.state.plugins)) if (record.origin.kind === "bundled" && !names.includes(parsePluginKey(key).name)) { delete this.state.plugins[key]; await this.options.mcp.syncPluginConnections(key, []); }
	}

	private async save() {
		const file = path.join(this.root, "state.json"), temporary = `${file}.${randomUUID()}.tmp`;
		await writeFile(temporary, JSON.stringify(this.state, null, "\t"), { mode: 0o600 }); await rename(temporary, file);
	}

	/** Loads a plugin from its folder and saves its MCP connections to match whether it is on. */
	private async reload(key: string) {
		const record = this.state.plugins[key]; if (!record?.directory) return;
		const data = this.dataDirectory(key);
		try {
			await mkdir(data, { recursive: true });
			const plugin = await loadPlugin(record.directory, data, this.options.resolveCommand ?? defaultCommandResolver);
			this.loaded.set(key, plugin);
			const icon = await this.readIcon(plugin);
			if (icon) this.icons.set(key, icon); else this.icons.delete(key);
			// A plugin that is off has no live connections (they are archived, keeping sign-ins), so MCP servers stays uncluttered.
			await this.options.mcp.syncPluginConnections(key, record.enabled ? pluginConnections(key, plugin, true, this.clients()) : []);
		} catch (error) {
			this.loaded.set(key, error instanceof Error ? error : new Error("The plugin could not be loaded."));
			await this.options.mcp.syncPluginConnections(key, []);
		}
	}

	/** A small icon file as a data URL; larger or unreadable ones are left out (the page shows a generic icon). */
	private async readIcon(plugin: LoadedPlugin) {
		if (!plugin.icon) return undefined;
		if ("url" in plugin.icon) return plugin.icon.url;
		try {
			const type = iconType(plugin.icon.file.toLowerCase()); if (!type || (await stat(plugin.icon.file)).size > maximumIcon) return undefined;
			return `data:${type};base64,${(await readFile(plugin.icon.file)).toString("base64")}`;
		} catch { return undefined; }
	}

	/**
	 * Looks up logos and authors for marketplace entries, six at a time, skipping ones known for the same source in the last
	 * week. Runs outside the command queue; when the queue empties, details are saved and a change is announced.
	 */
	private describe(items: { marketplace: string; plugin: string }[]) {
		for (const { marketplace, plugin } of items) {
			const source = this.marketplaceSources().find(value => value.id === marketplace), listing = this.listings.get(marketplace);
			const entry = listing && !(listing instanceof Error) ? listing.entries.find(value => value.name === plugin) : undefined;
			const id = `${marketplace}/${plugin}`, saved = this.details.get(id);
			if (!source || !entry?.pluginSource || this.describing.has(id) || (saved && saved.pin === detailsPin(entry) && Date.now() - Date.parse(saved.checkedAt) < detailsMaxAge)) continue;
			this.describing.add(id); this.describeQueue.push({ source, entry });
		}
		while (this.describeWorkers < describeConcurrency && this.describeQueue.length) { this.describeWorkers += 1; void this.describeWorker(); }
	}
	private async describeWorker() {
		try {
			for (let next = this.describeQueue.shift(); next; next = this.describeQueue.shift()) {
				const id = `${next.source.id}/${next.entry.name}`;
				try {
					const details = await fetchEntryDetails(next.entry, next.source, this.options.fetcher ?? fetch, this.controller.signal);
					this.details.set(id, { ...details, pin: detailsPin(next.entry), checkedAt: this.now() });
				} catch { /* GitHub unreachable or rate-limited: tried again the next time the entry is shown. */ }
				finally { this.describing.delete(id); }
			}
		} finally {
			this.describeWorkers -= 1;
			if (!this.describeWorkers && !this.controller.signal.aborted) { this.scheduleDetailsSave(); this.onChange?.(); }
		}
	}
	private scheduleDetailsSave() {
		if (this.detailsSave) clearTimeout(this.detailsSave);
		this.detailsSave = setTimeout(() => {
			this.detailsSave = undefined;
			void mkdir(path.join(this.root, "marketplaces"), { recursive: true }).then(() => writeFile(path.join(this.root, "marketplaces", "details.json"), JSON.stringify(Object.fromEntries(this.details)))).catch(() => undefined);
		}, 1000);
	}

	private marketplaceSources() { return [...defaultMarketplaces, ...this.state.marketplaces.filter(source => !defaultMarketplaces.some(value => value.id === source.id))]; }

	overview(): AgentPluginsOverview {
		const plugins = Object.entries(this.state.plugins).map(([key, record]): InstalledAgentPlugin => {
			const loaded = this.loaded.get(key), { name } = parsePluginKey(key);
			if (!loaded || loaded instanceof Error) return { key, name, displayName: name, format: "agent-plugins", origin: record.origin, enabled: record.enabled, installedAt: record.installedAt, skills: [], servers: [], unsupported: [], warnings: [loaded?.message ?? "Not loaded yet."] };
			const { manifest } = loaded;
			return {
				key, name: manifest.name, displayName: manifest.displayName, version: manifest.version, description: manifest.description, author: manifest.author, homepage: manifest.homepage, license: manifest.license, ...(this.icons.has(key) ? { logo: this.icons.get(key) } : {}),
				format: manifest.format, origin: record.origin, enabled: record.enabled, installedAt: record.installedAt,
				skills: loaded.skills.map(skill => ({ name: skill.name, description: skill.description })),
				servers: loaded.servers.map(server => ({ name: server.name, transport: server.transport, detail: server.transport === "http" ? server.url : path.basename(server.executable), connectionId: pluginConnectionId(key, server.name) })),
				unsupported: loaded.unsupported, warnings: loaded.warnings,
			};
		}).sort((a, b) => Number(b.origin.kind === "bundled") - Number(a.origin.kind === "bundled") || a.displayName.localeCompare(b.displayName));
		const marketplaces = this.marketplaceSources().map((source): MarketplaceListing => {
			const listing = this.listings.get(source.id), url = `https://github.com/${source.repository}`;
			if (!listing) return { id: source.id, name: source.name, url, plugins: [] };
			if (listing instanceof Error) return { id: source.id, name: source.name, url, plugins: [], error: listing.message };
			const owner = listing.owner ?? source.owner;
			return { id: source.id, name: source.name, url, fetchedAt: listing.fetchedAt, ...(owner ? { owner } : {}), plugins: listing.entries.map(({ pluginSource: _source, ...entry }) => {
				const details = this.details.get(`${source.id}/${entry.name}`), author = entry.author ?? details?.author;
				// A catalogue without display names (Cursor's) lists package names; the manifest's display name replaces those.
				return details ? { ...entry, ...(author ? { author } : {}), ...(details.logo ? { logo: details.logo } : {}), ...(details.displayName && entry.displayName === entry.name ? { displayName: details.displayName } : {}) } : entry;
			}) };
		});
		return { plugins, marketplaces, googleClient: this.googleClient ? "yours" : this.options.oauthClients?.google ? "built-in" : "none" };
	}

	/** Enabled plugins' skills, for the skill catalogues of every agent. */
	skillSources(): { key: string; displayName: string; skills: PluginSkillFile[] }[] {
		return Object.entries(this.state.plugins).flatMap(([key, record]) => { const loaded = this.loaded.get(key); return record.enabled && loaded && !(loaded instanceof Error) && loaded.skills.length ? [{ key, displayName: loaded.manifest.displayName, skills: loaded.skills }] : []; });
	}
	/**
	 * Enabled plugin folders Claude Code can load itself (its SDK `plugins` option). Plugins with hooks are left out: Claude
	 * would run them, and Phaseo does not run plugin hooks for any agent yet.
	 */
	claudePluginRoots(): string[] {
		return Object.entries(this.state.plugins).flatMap(([key, record]) => { const loaded = this.loaded.get(key); return record.enabled && loaded && !(loaded instanceof Error) && loaded.skills.length && !loaded.unsupported.includes("Hooks") ? [loaded.root] : []; });
	}

	command(command: AgentPluginCommand): Promise<AgentPluginsOverview> {
		if (command.type === "list") return Promise.resolve(this.overview());
		if (command.type === "refresh-marketplaces") return this.refreshMarketplaces(true).then(() => this.overview());
		if (command.type === "describe") { this.describe(command.plugins); return Promise.resolve(this.overview()); }
		return this.serial(async () => {
			switch (command.type) {
				case "install": await this.installFromMarketplace(command.marketplace, command.plugin); break;
				case "install-local": if (!command.path) throw new Error("Choose a plugin folder."); await this.installLocal(command.path); break;
				case "set-enabled": {
					const record = this.state.plugins[command.key]; if (!record) throw new Error("This plugin is not installed.");
					record.enabled = command.enabled; await this.save(); await this.reload(command.key); break;
				}
				case "uninstall": await this.uninstall(command.key); break;
				case "set-google-client": case "clear-google-client": {
					if (!this.options.secrets) throw new Error("Phaseo can't store the client secret on this device.");
					if (command.type === "set-google-client") { this.googleClient = { clientId: command.clientId, ...(command.clientSecret ? { clientSecret: command.clientSecret } : {}) }; await this.options.secrets.set(googleClientSecret, JSON.stringify(this.googleClient)); }
					else { this.googleClient = undefined; await this.options.secrets.remove(googleClientSecret); }
					for (const key of Object.keys(this.state.plugins)) await this.reload(key);
					break;
				}
				case "add-marketplace": await this.addMarketplace(command.url); break;
				case "remove-marketplace": {
					if (defaultMarketplaces.some(source => source.id === command.id)) throw new Error("Built-in marketplaces can't be removed.");
					this.state.marketplaces = this.state.marketplaces.filter(source => source.id !== command.id); this.listings.delete(command.id);
					await rm(path.join(this.root, "marketplaces", `${command.id}.json`), { force: true }); await this.save(); break;
				}
			}
			this.onChange?.();
			return this.overview();
		});
	}

	/** Fetches every catalogue older than six hours, or all of them when `force`. */
	refreshMarketplaces(force = false): Promise<void> {
		if (this.refreshing) return this.refreshing;
		const stale = this.marketplaceSources().filter(source => { const listing = this.listings.get(source.id); return force || !listing || listing instanceof Error || Date.now() - Date.parse(listing.fetchedAt) > listingMaxAge; });
		if (!stale.length) return Promise.resolve();
		this.refreshing = Promise.all(stale.map(source => this.fetchListing(source).catch(() => undefined))).then(() => { this.onChange?.(); }).finally(() => { this.refreshing = undefined; });
		return this.refreshing;
	}

	private async fetchListing(source: MarketplaceSource) {
		const fetcher = this.options.fetcher ?? fetch;
		try {
			let lastError: Error | undefined;
			for (const manifest of source.manifest ? [source.manifest] : marketplaceManifests) {
				const response = await fetcher(rawGithubUrl(source.repository, manifest), { signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(20_000)]), headers: { accept: "application/json" } });
				if (response.status === 404) { lastError = new Error("This repository has no marketplace.json."); continue; }
				if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
				const text = await response.text(); if (text.length > 5 * 1024 * 1024) throw new Error("This marketplace is too large.");
				const value = JSON.parse(text) as unknown, entries = parseMarketplace(value, source);
				const owner = isObject(value) && isObject(value.owner) && typeof value.owner.name === "string" && value.owner.name.trim() ? value.owner.name.trim().slice(0, 200) : undefined;
				const listing: Listing = { fetchedAt: this.now(), name: isObject(value) && isObject(value.interface) && typeof value.interface.displayName === "string" ? value.interface.displayName : source.name, ...(owner ? { owner } : {}), entries };
				this.listings.set(source.id, listing);
				await mkdir(path.join(this.root, "marketplaces"), { recursive: true });
				await writeFile(path.join(this.root, "marketplaces", `${source.id}.json`), JSON.stringify(listing));
				return listing;
			}
			throw lastError ?? new Error("This repository has no marketplace.json.");
		} catch (error) {
			const failure = new Error(error instanceof Error ? error.message.slice(0, 300) : "The marketplace could not be loaded.");
			// A failed refresh keeps the last good copy.
			if (!(this.listings.get(source.id) && !(this.listings.get(source.id) instanceof Error))) this.listings.set(source.id, failure);
			throw failure;
		}
	}

	private async addMarketplace(value: string) {
		const repository = githubRepository(value), id = marketplaceIdFor(repository);
		if (this.marketplaceSources().some(source => source.id === id)) throw new Error("This marketplace is already listed.");
		if (this.state.marketplaces.length >= 20) throw new Error("Add up to 20 marketplaces.");
		const source: MarketplaceSource = { id, name: repository, repository };
		const listing = await this.fetchListing(source).catch(error => { this.listings.delete(id); throw error; });
		this.state.marketplaces.push({ ...source, name: listing.name.slice(0, 100) }); await this.save();
	}

	/** Copies a plugin into its versioned folder, replacing an older copy only after the new one is in place. */
	private async place(key: string, folder: string, origin: AgentPluginOrigin, staged: LoadedPlugin) {
		const { name, marketplace } = parsePluginKey(key), version = staged.manifest.version && /^[A-Za-z0-9._+-]{1,64}$/.test(staged.manifest.version) && !/^\.+$/.test(staged.manifest.version) ? staged.manifest.version : "local";
		const target = path.join(this.root, "installed", marketplace, name, version), previous = this.state.plugins[key];
		const swap = `${target}.${randomUUID()}.new`;
		await mkdir(path.dirname(target), { recursive: true });
		await cp(folder, swap, { recursive: true, dereference: false, filter: source => !path.relative(folder, source).split(path.sep).includes(".git") });
		await rm(target, { recursive: true, force: true }); await rename(swap, target);
		this.state.plugins[key] = { enabled: previous?.enabled ?? true, origin, installedAt: this.now(), directory: target };
		if (previous?.directory && path.resolve(previous.directory) !== path.resolve(target) && previous.origin.kind !== "bundled") await rm(previous.directory, { recursive: true, force: true });
		await this.save(); await this.reload(key);
		const loaded = this.loaded.get(key);
		if (loaded instanceof Error) throw loaded;
	}

	/** A plugin with nothing this app runs is not installed: say what it has instead. */
	private assertUsable(plugin: LoadedPlugin) {
		if (plugin.skills.length || plugin.servers.length) return;
		const detail = plugin.unsupported.length ? ` It only has ${plugin.unsupported.join(", ").toLowerCase()}, which Phaseo doesn't run yet.` : "";
		const reasons = plugin.warnings.length ? ` ${plugin.warnings.slice(0, 3).join(" ")}` : "";
		throw new Error(`This plugin has no skills or MCP servers Phaseo can use.${detail}${reasons}`);
	}

	private async installFromMarketplace(marketplaceId: string, name: string) {
		const source = this.marketplaceSources().find(value => value.id === marketplaceId); if (!source) throw new Error("This marketplace is no longer listed.");
		let listing = this.listings.get(source.id);
		if (!listing || listing instanceof Error) listing = await this.fetchListing(source);
		const entry = listing.entries.find(value => value.name === name);
		if (!entry) throw new Error("This plugin is no longer in the marketplace.");
		if (!entry.pluginSource) throw new Error(entry.unsupported ?? "This plugin can't be installed here.");
		const staging = path.join(this.root, ".staging", randomUUID());
		try {
			const folder = await fetchPluginSource(entry.pluginSource, staging, this.controller.signal, this.options.git ?? runGit);
			const staged = await loadPlugin(folder, path.join(staging, ".data"), this.options.resolveCommand ?? defaultCommandResolver);
			this.assertUsable(staged);
			await this.place(pluginKey(name, source.id), folder, { kind: "marketplace", marketplace: source.id, source: entry.source }, staged);
		} finally { await rm(staging, { recursive: true, force: true }).catch(() => undefined); }
	}

	private async installLocal(folder: string) {
		const data = path.join(this.root, ".staging", randomUUID());
		try {
			const staged = await loadPlugin(folder, data, this.options.resolveCommand ?? defaultCommandResolver);
			this.assertUsable(staged);
			await this.place(pluginKey(staged.manifest.name, localMarketplace), staged.root, { kind: "local", path: staged.root }, staged);
		} finally { await rm(data, { recursive: true, force: true }).catch(() => undefined); }
	}

	/** Removes the plugin's copy and switches its connections off (archived, so a reinstall keeps sign-ins). Data stays. */
	private async uninstall(key: string) {
		const record = this.state.plugins[key]; if (!record) throw new Error("This plugin is not installed.");
		if (record.origin.kind === "bundled") throw new Error("Plugins that come with Phaseo can be turned off but not removed.");
		delete this.state.plugins[key]; this.loaded.delete(key); this.icons.delete(key); await this.save();
		await this.options.mcp.syncPluginConnections(key, []);
		if (record.directory) await rm(record.directory, { recursive: true, force: true });
	}
}
