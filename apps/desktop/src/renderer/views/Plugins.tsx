import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen, CalendarDays, ChevronRight, CircleAlert, ExternalLink, FolderOpen, Info, KeyRound, Mail, Puzzle, RefreshCw, Search, TriangleAlert } from "lucide-react";
import { Select } from "../components/Select";
import { Switch } from "../components/ui/switch";
import { Alert, AlertDescription } from "../components/ui/alert";
import { emptyOverview, type WorkspaceOverview } from "../../shared/workspaceOverview";
import { googlePersonalModeUrl, mergeMarketplaces, pluginKey, validGoogleClientId, type AgentPluginCommand, type AgentPluginsOverview, type BrowsePlugin, type GoogleClientState, type InstalledAgentPlugin, type MarketplaceListing } from "../../shared/agentPlugins";
import type { McpConnection } from "../../shared/mcp";
import { cn } from "../lib/utils";
import { SettingsButton, SettingsNote, SettingsPageLayout, SettingsRow, SettingsSection, settingsInput } from "../settings/SettingsLayout";

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
const icons: Record<string, typeof Puzzle> = { gmail: Mail, "google-calendar": CalendarDays };
const pageSize = 50;
const count = (value: number, one: string, many: string) => `${value.toLocaleString("en-US")} ${value === 1 ? one : many}`;
/** "Cursor, Codex and Claude". */
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const capitalised = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** A plugin's own logo, or a generic icon when it has none or the image doesn't load. */
function PluginLogo({ src, fallback: Fallback = Puzzle }: { src?: string; fallback?: typeof Puzzle }) {
	const [failed, setFailed] = useState<string>();
	return src && failed !== src ? <img src={src} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" className="size-5! rounded-[4px] object-contain" onError={() => setFailed(src)} /> : <Fallback />;
}
/** "Gmail by Google": the name, then who made it, in one line. */
function Byline({ name, author, children }: { name: string; author?: string; children?: ReactNode }) {
	return <span className="flex min-w-0 items-baseline gap-1.5"><span className="truncate">{name}</span>{author && author !== name && <span className="min-w-0 truncate font-normal text-muted-foreground">by {author}</span>}{children}</span>;
}

function origin(plugin: InstalledAgentPlugin, marketplaces: MarketplaceListing[]) {
	if (plugin.origin.kind === "bundled") return "Comes with Phaseo";
	if (plugin.origin.kind === "local") return "Installed from a folder";
	const marketplace = plugin.origin.marketplace;
	return `From the ${marketplaces.find(value => value.id === marketplace)?.name ?? marketplace} marketplace`;
}

function Notice({ tone, children }: { tone: "info" | "warning" | "error"; children: React.ReactNode }) {
	return <Alert variant={tone === "error" ? "destructive" : "default"} className={cn("w-auto rounded-md px-3 py-2 text-xs", tone === "warning" && "border-warning/40 text-warning")}>
		{tone === "info" ? <Info /> : tone === "warning" ? <TriangleAlert /> : <CircleAlert />}
		<AlertDescription className={cn("text-xs", tone === "error" ? "text-destructive" : tone === "warning" ? "text-warning" : "text-muted-foreground")}>{children}</AlertDescription>
	</Alert>;
}

/**
 * Google's MCP servers need an OAuth client, and Google doesn't let apps register one themselves. Personal mode makes one in
 * Google Cloud for just your own account, with no app review; Phaseo keeps it encrypted and uses it for every Google plugin.
 */
function GoogleSetup({ busy, run }: { busy: boolean; run: (command: AgentPluginCommand) => Promise<boolean | undefined> }) {
	const [clientId, setClientId] = useState(""), [clientSecret, setClientSecret] = useState("");
	const valid = validGoogleClientId(clientId.trim());
	return <form className="flex flex-col gap-2.5 rounded-md border border-border p-3 text-xs" aria-label="Set up Google sign-in" onSubmit={event => { event.preventDefault(); void run({ type: "set-google-client", clientId: clientId.trim(), ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}) }); }}>
		<p className="font-semibold">Set up Google sign-in</p>
		<ol className="flex list-decimal flex-col gap-1.5 pl-4 text-muted-foreground">
			<li>Open Google Cloud's Personal mode. It makes a sign-in client that works only for your Google account, with no app review. Choose or create a project, name the client, keep <span className="text-foreground">Use this client for an AI-powered agent</span> ticked and accept the policy.</li>
			<li>Copy the client ID and client secret it shows into the fields below.</li>
		</ol>
		<div><SettingsButton onClick={() => void window.phaseoDesktop?.openExternal(googlePersonalModeUrl)}><ExternalLink />Open Google Cloud</SettingsButton></div>
		<div className="grid grid-cols-2 gap-2">
			<input aria-label="Google client ID" value={clientId} onChange={event => setClientId(event.target.value)} placeholder="Client ID" spellCheck={false} autoComplete="off" className={cn(settingsInput, "rounded-md font-mono text-[12px]")} />
			<input aria-label="Google client secret" type="password" value={clientSecret} onChange={event => setClientSecret(event.target.value)} placeholder="Client secret" spellCheck={false} autoComplete="off" className={cn(settingsInput, "rounded-md font-mono text-[12px]")} />
		</div>
		<p className="text-muted-foreground">Stored encrypted on this device, and used for Gmail, Google Calendar and any other Google plugin.</p>
		<div><SettingsButton type="submit" variant="primary" disabled={busy || !valid}>Save</SettingsButton></div>
	</form>;
}

/** An installed plugin: on/off, what it brings, sign-in for its servers, and what Phaseo doesn't run yet. */
function InstalledPlugin({ plugin, connections, marketplaces, googleClient, busy, run, signIn }: { plugin: InstalledAgentPlugin; connections: McpConnection[]; marketplaces: MarketplaceListing[]; googleClient: GoogleClientState; busy: boolean; run: (command: AgentPluginCommand) => Promise<boolean | undefined>; signIn: (connection: McpConnection) => void }) {
	const [open, setOpen] = useState(false);
	const needsGoogleClient = plugin.enabled && googleClient === "none" && plugin.servers.some(server => server.transport === "http" && /mcp\.googleapis\.com\//.test(server.detail));
	const Icon = icons[plugin.name] ?? Puzzle;
	const servers = plugin.servers.map(server => ({ server, connection: connections.find(value => value.id === server.connectionId) }));
	const needsSignIn = plugin.enabled ? servers.filter(({ connection }) => connection?.transport === "http" && (connection.oauth?.status === "needs-sign-in" || connection.oauth?.status === "expired")) : [];
	const parts = [plugin.skills.length ? count(plugin.skills.length, "skill", "skills") : "", plugin.servers.length ? count(plugin.servers.length, "MCP server", "MCP servers") : ""].filter(Boolean).join(", ");
	return <article data-plugin={plugin.key}>
		<SettingsRow icon={<PluginLogo src={plugin.logo} fallback={Icon} />} title={<Byline name={plugin.displayName} author={plugin.author}>{plugin.version && <span className="shrink-0 text-xs font-normal text-muted-foreground">{plugin.version}</span>}</Byline>}
			description={<span className="flex min-w-0 flex-col gap-0.5">
				{plugin.description && <span className="line-clamp-2">{plugin.description}</span>}
				<span>{[parts || "Nothing Phaseo can run", origin(plugin, marketplaces)].join(". ")}.</span>
				{needsSignIn.length > 0 && <span className="flex items-center gap-1.5 text-warning"><TriangleAlert aria-hidden className="size-3.5 shrink-0" />{needsGoogleClient ? "Set up Google sign-in below, then sign in." : `Sign in before chats can use ${needsSignIn.length === 1 ? "its server" : "its servers"}.`}</span>}
			</span>}
			control={<>
				{!needsGoogleClient && needsSignIn.map(({ connection }) => <SettingsButton key={connection!.id} variant="primary" disabled={busy} onClick={() => signIn(connection!)}><KeyRound />Sign in{needsSignIn.length > 1 ? ` to ${connection!.name}` : ""}</SettingsButton>)}
				<Switch aria-label={`${plugin.displayName} on`} checked={plugin.enabled} disabled={busy} onCheckedChange={enabled => void run({ type: "set-enabled", key: plugin.key, enabled })} />
				<SettingsButton variant="ghost" onClick={() => setOpen(value => !value)}><ChevronRight aria-hidden className={cn("transition-transform", open && "rotate-90")} />Details</SettingsButton>
			</>}>
			{needsGoogleClient && <div className="pl-12"><GoogleSetup busy={busy} run={run} /></div>}
			{open && <div className="flex flex-col gap-3 pl-12 text-xs">
				{plugin.skills.length > 0 && <div><p className="mb-1 font-semibold">Skills</p><ul className="flex flex-col gap-1">{plugin.skills.map(skill => <li key={skill.name}><code className="font-mono text-[11.5px]">{skill.name}</code> <span className="text-muted-foreground">{skill.description}</span></li>)}</ul></div>}
				{servers.length > 0 && <div><p className="mb-1 font-semibold">MCP servers</p><ul className="flex flex-col gap-1">{servers.map(({ server, connection }) => <li key={server.name} className="flex min-w-0 items-center gap-2"><span className="shrink-0">{server.name}</span><code className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground">{server.detail}</code>{connection?.transport === "http" && connection.oauth?.status === "signed-in" && <span className="shrink-0 text-muted-foreground">Signed in</span>}</li>)}</ul></div>}
				{plugin.unsupported.length > 0 && <Notice tone="info">Phaseo doesn't run this plugin's {plugin.unsupported.join(", ").toLowerCase()} yet. Its skills and MCP servers work with every agent.</Notice>}
				{plugin.warnings.map(warning => <Notice key={warning} tone="warning">{warning}</Notice>)}
				<p className="text-muted-foreground">{[plugin.license && `Licence ${plugin.license}`, plugin.format === "agent-plugins" ? "Agent Plugins format" : `${plugin.format === "codex" ? "Codex" : plugin.format === "claude" ? "Claude Code" : "Cursor"} plugin format`].filter(Boolean).join(". ")}.</p>
				{plugin.origin.kind !== "bundled" && <div><SettingsButton variant="danger" disabled={busy} onClick={() => void run({ type: "uninstall", key: plugin.key })}>Uninstall</SettingsButton></div>}
			</div>}
		</SettingsRow>
	</article>;
}

/**
 * One plugin in the merged catalogue. Listed in several marketplaces, it installs from the first by default; the picker
 * chooses another copy (Cursor's and Codex's Gmail differ, say).
 */
function BrowseRow({ plugin, busy, run }: { plugin: BrowsePlugin; busy?: string; run: (command: AgentPluginCommand, label: string) => void }) {
	const installable = plugin.sources.filter(source => !source.plugin.unsupported);
	const [choice, setChoice] = useState(installable[0]?.marketplace ?? "");
	const source = installable.find(value => value.marketplace === choice) ?? installable[0];
	const key = source ? pluginKey(source.plugin.name, source.marketplace) : "", installing = Boolean(key) && busy === `install:${key}`;
	return <SettingsRow icon={<PluginLogo src={plugin.logo} />} title={<Byline name={plugin.displayName} author={plugin.author} />}
		description={<span className="flex min-w-0 flex-col gap-0.5">
			{plugin.description && <span className="line-clamp-2">{plugin.description}</span>}
			<span>{[plugin.category && capitalised(plugin.category), `In ${list(plugin.sources.map(value => value.marketplaceName))}`].filter(Boolean).join(". ")}.</span>
			{!source && <span className="text-warning">{plugin.sources[0]?.plugin.unsupported}</span>}
		</span>}
		control={plugin.installed ? <span className="text-xs text-muted-foreground">{plugin.installed.origin.kind === "bundled" ? "Comes with Phaseo" : "Installed"}</span> : <>
			{installable.length > 1 && <div className="w-28"><Select label={`Install ${plugin.displayName} from`} value={source!.marketplace} onValueChange={setChoice} options={installable.map(value => ({ value: value.marketplace, label: value.marketplaceName }))} /></div>}
			<SettingsButton variant={installing ? "ghost" : "outline"} disabled={Boolean(busy) || !source} onClick={() => { if (source) run({ type: "install", marketplace: source.marketplace, plugin: source.plugin.name }, `install:${key}`); }}>{installing ? "Installing…" : "Install"}</SettingsButton>
		</>} />;
}

export function Plugins() {
	const workspace = window.phaseoDesktop?.workspace;
	const [overview, setOverview] = useState<AgentPluginsOverview>({ plugins: [], marketplaces: [], googleClient: "none" });
	const [mcp, setMcp] = useState<WorkspaceOverview>(emptyOverview);
	const [busy, setBusy] = useState<string>(); const [error, setError] = useState("");
	const [marketplace, setMarketplace] = useState("all"); const [query, setQuery] = useState(""); const [shown, setShown] = useState(pageSize);
	const [repository, setRepository] = useState("");
	useEffect(() => {
		if (!workspace) return; let active = true;
		void workspace.plugins({ type: "list" }).then(value => { if (active) setOverview(value); }, reason => { if (active) setError(message(reason)); });
		// Catalogues older than six hours are fetched again; the answer arrives as a change.
		void workspace.plugins({ type: "refresh-marketplaces" }).then(value => { if (active) setOverview(value); }, () => undefined);
		void workspace.overview().then(value => { if (active) setMcp(value); }, () => undefined);
		const stopPlugins = workspace.onPluginsChanged(setOverview), stopOverview = workspace.onOverviewChange(setMcp);
		return () => { active = false; stopPlugins(); stopOverview(); };
	}, [workspace]);
	async function run(command: AgentPluginCommand, label: string = command.type) {
		if (!workspace) return; setBusy(label); setError("");
		try { setOverview(await workspace.plugins(command)); return true; } catch (reason) { setError(message(reason)); return false; } finally { setBusy(undefined); }
	}
	async function signIn(connection: McpConnection) {
		if (!workspace) return; setError("");
		try { setMcp(await workspace.mcp({ type: "sign-in", id: connection.id })); } catch (reason) { const text = message(reason); if (text !== "Sign-in cancelled.") setError(`${connection.name}: ${text}`); }
	}
	const merged = useMemo(() => mergeMarketplaces(overview.marketplaces, overview.plugins), [overview]);
	const results = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return merged.filter(plugin => (marketplace === "all" || plugin.sources.some(source => source.marketplace === marketplace)) && (!needle || `${plugin.displayName} ${plugin.author ?? ""} ${plugin.description ?? ""} ${plugin.category ?? ""} ${plugin.sources.map(source => source.plugin.name).join(" ")}`.toLowerCase().includes(needle)));
	}, [merged, marketplace, query]);
	const visible = useMemo(() => results.slice(0, shown), [results, shown]);
	// Logos and authors live in each plugin's own manifest: ask for the ones on screen, once each.
	const described = useRef(new Set<string>());
	useEffect(() => {
		const wanted = visible.flatMap(plugin => plugin.sources).filter(source => !source.plugin.unsupported && !described.current.has(`${source.marketplace}/${source.plugin.name}`)).slice(0, 200);
		if (!workspace || !wanted.length) return;
		for (const source of wanted) described.current.add(`${source.marketplace}/${source.plugin.name}`);
		void workspace.plugins({ type: "describe", plugins: wanted.map(source => ({ marketplace: source.marketplace, plugin: source.plugin.name })) }).catch(() => undefined);
	}, [visible, workspace]);
	const loaded = overview.marketplaces.filter(value => value.fetchedAt), failed = overview.marketplaces.filter(value => value.error && (marketplace === "all" || value.id === marketplace));
	const custom = overview.marketplaces.filter(value => !["cursor", "openai-curated", "claude-plugins-official"].includes(value.id));
	return <SettingsPageLayout title="Plugins" description="Plugins add skills and MCP servers to every agent in Phaseo, whichever model you chat with. Phaseo reads the open Agent Plugins format and plugins made for Codex, Claude Code and Cursor.">
		{error && <Notice tone="error">{error}</Notice>}
		<SettingsSection title="Installed" label="Installed plugins" action={<SettingsButton disabled={Boolean(busy)} onClick={() => void run({ type: "install-local" }, "install-local")}><FolderOpen />Install from a folder</SettingsButton>}>
			{overview.plugins.map(plugin => <InstalledPlugin key={plugin.key} plugin={plugin} connections={mcp.mcpConnections} marketplaces={overview.marketplaces} googleClient={overview.googleClient} busy={Boolean(busy)} run={command => run(command)} signIn={connection => void signIn(connection)} />)}
			{!overview.plugins.length && <SettingsNote>No plugins yet. Browse a marketplace below, or install a plugin folder.</SettingsNote>}
		</SettingsSection>
		<SettingsSection title="Browse" label="Browse plugins" description={loaded.length ? `${count(merged.length, "plugin", "plugins")} from ${list(loaded.map(value => value.name))}, each listed once.` : undefined}
			action={<SettingsButton variant="ghost" disabled={Boolean(busy)} onClick={() => void run({ type: "refresh-marketplaces" }, "refresh")}><RefreshCw className={cn(busy === "refresh" && "animate-spin")} />Refresh</SettingsButton>}>
			<div className="flex items-center gap-2 px-4 py-3">
				<div className="w-44 shrink-0"><Select label="Marketplace" value={marketplace === "all" || overview.marketplaces.some(value => value.id === marketplace) ? marketplace : "all"} onValueChange={value => { setMarketplace(value); setShown(pageSize); }} options={[{ value: "all", label: "All marketplaces" }, ...overview.marketplaces.map(value => ({ value: value.id, label: value.name }))]} /></div>
				<label className="relative min-w-0 flex-1"><Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" /><input aria-label="Search plugins" value={query} onChange={event => { setQuery(event.target.value); setShown(pageSize); }} placeholder="Search plugins" className={cn(settingsInput, "rounded-md pl-8")} /></label>
			</div>
			{failed.map(value => <div key={value.id} className="px-4 pb-3"><Notice tone="error">{value.name}'s marketplace could not be loaded: {value.error}</Notice></div>)}
			{!loaded.length && !failed.length && <SettingsNote role="status">Loading marketplaces…</SettingsNote>}
			{visible.map(plugin => <BrowseRow key={plugin.id} plugin={plugin} busy={busy} run={(command, label) => void run(command, label)} />)}
			{loaded.length > 0 && !results.length && <SettingsNote>{query ? "No plugins match your search." : "This marketplace has no plugins."}</SettingsNote>}
			{results.length > shown && <div className="px-4 py-2.5"><SettingsButton variant="ghost" onClick={() => setShown(value => value + pageSize)}>Show more</SettingsButton></div>}
		</SettingsSection>
		{overview.googleClient === "yours" && <SettingsSection title="Google sign-in">
			<SettingsRow icon={<KeyRound />} title="Your Google client" description="Google plugins sign in with the OAuth client you made in Google Cloud's Personal mode. Forgetting it signs nothing out, but new sign-ins need a client again."
				control={<SettingsButton variant="ghost" disabled={Boolean(busy)} onClick={() => void run({ type: "clear-google-client" })}>Forget</SettingsButton>} />
		</SettingsSection>}
		<SettingsSection title="Marketplaces" description="Catalogues of plugins in GitHub repositories, in the marketplace.json format Codex, Claude Code and Cursor share.">
			{overview.marketplaces.map(value => <SettingsRow key={value.id} icon={<BookOpen />} title={value.name} description={<code className="font-mono text-[11.5px]">{value.url.replace("https://github.com/", "")}</code>}
				control={custom.some(item => item.id === value.id) ? <SettingsButton variant="ghost" disabled={Boolean(busy)} onClick={() => void run({ type: "remove-marketplace", id: value.id })}>Remove</SettingsButton> : <span className="text-xs text-muted-foreground">Built in</span>} />)}
			<form className="flex items-center gap-2 px-4 py-3" onSubmit={event => { event.preventDefault(); void run({ type: "add-marketplace", url: repository }, "add-marketplace").then(added => { if (added) setRepository(""); }); }}>
				<input aria-label="GitHub repository" value={repository} onChange={event => setRepository(event.target.value)} placeholder="owner/repo" spellCheck={false} className={cn(settingsInput, "rounded-md")} />
				<SettingsButton type="submit" disabled={Boolean(busy) || !repository.trim()}>{busy === "add-marketplace" ? "Adding…" : "Add marketplace"}</SettingsButton>
			</form>
		</SettingsSection>
	</SettingsPageLayout>;
}
