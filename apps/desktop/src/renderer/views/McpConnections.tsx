import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Globe, KeyRound, Plus, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { ArgumentFields } from "../components/ArgumentFields";
import { Select } from "../components/Select";
import { Switch } from "../components/ui/switch";
import { useSettingsOverview } from "../settings/useSettingsOverview";
import { maximumMcpEnvironment, maximumMcpHeaders, type McpCommand, type McpConnection, type McpOAuthSettings } from "../../shared/mcp";
import type { AgentMcpServer } from "../../shared/agentMcp";
import { harnessNames } from "../../shared/harnessNames";
import { HarnessLogo } from "../components/HarnessLogo";
import { cn } from "../lib/utils";
import { useOrbits } from "../orbits/orbitsData";
import { SettingsButton, SettingsField, SettingsNote, SettingsPageLayout, SettingsRow, SettingsSection, settingsInput } from "../settings/SettingsLayout";

/** A header row: `saved` rows have a value in the vault that is never sent here; typing one replaces it. */
export type HeaderRow = { name: string; value: string; saved: boolean };
const rowInput = "h-8 min-w-0 flex-1 rounded-lg border border-input bg-background/40 px-2.5 font-mono text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring focus:ring-2 focus:ring-ring/20";
const headerCount = (connection: McpConnection) => connection.transport === "http" && connection.secretHeaders?.length ? `, ${connection.secretHeaders.length} ${connection.secretHeaders.length === 1 ? "header" : "headers"}` : connection.transport === "stdio" && connection.secretEnvironment?.length ? `, ${connection.secretEnvironment.length} ${connection.secretEnvironment.length === 1 ? "variable" : "variables"}` : "";
/** What a server's sign-in needs, said plainly; nothing for servers that never asked for one. */
const signInLine = (connection: McpConnection) => connection.transport !== "http" ? undefined : connection.oauth?.status === "needs-sign-in" ? { warning: true, text: "Needs you to sign in before chats can use it." } : connection.oauth?.status === "expired" ? { warning: true, text: "Sign-in expired or was revoked. Sign in again." } : connection.oauth?.status === "signed-in" ? { warning: false, text: "Signed in" } : undefined;

/** The OAuth client fields: for servers that don't let Phaseo register itself, or to use a client you registered. */
export type OAuthClientDraft = { clientId: string; clientSecret: string; savedSecret: boolean; scope: string; redirectPort: string };
export function OAuthClientFields({ value, onChange }: { value: OAuthClientDraft; onChange: (value: OAuthClientDraft) => void }) {
	const [open, setOpen] = useState(Boolean(value.clientId || value.scope || value.redirectPort));
	const update = (change: Partial<OAuthClientDraft>) => onChange({ ...value, ...change });
	return <div className="oauth-client flex min-w-0 flex-col gap-2">
		<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="-ml-2 inline-flex h-8 w-fit items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
			<ChevronRight aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-90")} />Your own OAuth client
		</button>
		{open && <div className="grid grid-cols-2 gap-3">
			<p className="col-span-2 text-xs text-muted-foreground">Only for servers that ask for one. Phaseo signs in through your browser and comes back to http://127.0.0.1/callback on the port below, or any free port when it's empty. The secret is stored encrypted on this device.</p>
			<SettingsField label="Client ID"><input value={value.clientId} onChange={event => update({ clientId: event.target.value })} maxLength={500} spellCheck={false} autoComplete="off" className={settingsInput} /></SettingsField>
			<SettingsField label="Client secret"><input type="password" value={value.clientSecret} onChange={event => update({ clientSecret: event.target.value })} maxLength={4000} spellCheck={false} autoComplete="off" disabled={!value.clientId.trim()} placeholder={value.savedSecret ? "Saved, type to replace" : "Leave empty for a public client"} className={settingsInput} /></SettingsField>
			<SettingsField label="Scope"><input value={value.scope} onChange={event => update({ scope: event.target.value })} maxLength={1000} spellCheck={false} placeholder="What the server asks for" className={settingsInput} /></SettingsField>
			<SettingsField label="Redirect port"><input inputMode="numeric" value={value.redirectPort} onChange={event => update({ redirectPort: event.target.value.replace(/\D/g, "").slice(0, 5) })} placeholder="Any free port" className={settingsInput} /></SettingsField>
		</div>}
	</div>;
}
const emptyClient: OAuthClientDraft = { clientId: "", clientSecret: "", savedSecret: false, scope: "", redirectPort: "" };

/** HTTP headers such as Authorization, or a local server's environment variables. Values are stored encrypted on this device and are not shown again. */
export function HeaderFields({ value, onChange, kind = "header" }: { value: HeaderRow[]; onChange: (value: HeaderRow[]) => void; kind?: "header" | "variable" }) {
	const noun = kind === "header" ? "Header" : "Variable", maximum = kind === "header" ? maximumMcpHeaders : maximumMcpEnvironment;
	const update = (index: number, change: Partial<HeaderRow>) => onChange(value.map((row, position) => position === index ? { ...row, ...change } : row));
	return <fieldset className="header-fields flex min-w-0 flex-col gap-1.5">
		<legend className="mb-1.5 text-xs font-medium text-muted-foreground">{kind === "header" ? "Headers" : "Environment variables"} <span className="font-normal">(values are stored encrypted on this device and not shown again)</span></legend>
		{value.map((row, index) => <div className="header-row flex items-center gap-1.5" key={index}>
			{row.saved
				? <code className="flex h-8 min-w-0 flex-1 items-center truncate px-2.5 font-mono text-[12.5px] text-foreground" aria-label={`${noun} ${index + 1} name`}>{row.name}</code>
				: <input aria-label={`${noun} ${index + 1} name`} value={row.name} maxLength={100} placeholder={kind === "header" ? "Authorization" : "API_KEY"} required spellCheck={false} onChange={event => update(index, { name: event.target.value })} className={rowInput} />}
			<input aria-label={`${row.name || `${noun} ${index + 1}`} value`} type="password" autoComplete="off" spellCheck={false} value={row.value} maxLength={8000} required={!row.saved} placeholder={row.saved ? "Saved, type to replace" : kind === "header" ? "Bearer …" : "Value"} onChange={event => update(index, { value: event.target.value })} className={rowInput} />
			<button type="button" aria-label={`Remove ${noun.toLowerCase()} ${row.name || index + 1}`} title={`Remove ${noun.toLowerCase()}`} onClick={() => onChange(value.filter((_, position) => position !== index))}
				className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"><X className="size-3.5" /></button>
		</div>)}
		<button className="add-header -ml-2 inline-flex h-8 w-fit items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50" type="button" disabled={value.length >= maximum}
			onClick={() => onChange([...value, { name: "", value: "", saved: false }])}><Plus className="size-3.5" />Add {noun.toLowerCase()}</button>
	</fieldset>;
}

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

export function McpConnections() {
	const api = window.phaseoDesktop?.workspace;
	const { orbits } = useOrbits();
	const [editing, setEditing] = useState<string>(); const [name, setName] = useState(""); const [projectId, setProjectId] = useState(""); const [transport, setTransport] = useState<"stdio" | "http">("stdio");
	const [executable, setExecutable] = useState(""); const [argumentsValue, setArgumentsValue] = useState<string[]>([]); const [url, setUrl] = useState(""); const [headers, setHeaders] = useState<HeaderRow[]>([]); const [environment, setEnvironment] = useState<HeaderRow[]>([]); const [enabled, setEnabled] = useState(true);
	const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [archived, setArchived] = useState(false);
	const { overview: workspace, setOverview: setWorkspace } = useSettingsOverview(setError);
	const [editorError, setEditorError] = useState(""); const [client, setClient] = useState<OAuthClientDraft>(emptyClient);
	/** Servers whose browser sign-in is open; each can be cancelled. */
	const [signingIn, setSigningIn] = useState<string[]>([]);
	const savePending = useRef(false); const form = useRef<HTMLFormElement>(null);
	/** Servers other agents on this computer are set up with; undefined until read. */
	const [found, setFound] = useState<AgentMcpServer[]>(); const [importing, setImporting] = useState<string>();
	// Read again whenever the list changes, so servers just added or archived show as such.
	const connectionsKey = workspace.mcpConnections.map(connection => `${connection.id}:${connection.name}:${connection.archived ? 1 : 0}:${connection.transport === "http" ? connection.url : [connection.executable, ...connection.arguments].join(" ")}`).join("\n");
	useEffect(() => { if (!api?.agentMcpServers) return; let active = true; void api.agentMcpServers().then(value => { if (active) setFound(value); }, () => { if (active) setFound([]); }); return () => { active = false; }; }, [api, connectionsKey]);
	useEffect(() => { if (editing) { form.current?.closest(".connection-editor")?.scrollIntoView({ block: "nearest" }); form.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true }); } }, [editing]);
	useEffect(() => {
		if (!api) return;
		// Asks HTTP servers whether they need a sign-in; the answers arrive with the next overview.
		void api.mcp({ type: "check" }).catch(() => {});
	}, [api]);
	function reset() { setEditorError(""); setEditing(undefined); setName(""); setProjectId(""); setTransport("stdio"); setExecutable(""); setArgumentsValue([]); setUrl(""); setHeaders([]); setEnvironment([]); setEnabled(true); setClient(emptyClient); }
	async function runSignIn(connection: McpConnection, type: Extract<McpCommand, { id: string }>["type"]) {
		if (!api) return;
		setError("");
		if (type === "sign-in") setSigningIn(value => [...value, connection.id]);
		try { setWorkspace(await api.mcp({ type, id: connection.id })); }
		catch (reason) { const text = message(reason); if (text !== "Sign-in cancelled.") setError(`${connection.name}: ${text}`); }
		finally { if (type === "sign-in") setSigningIn(value => value.filter(id => id !== connection.id)); }
	}
	async function save(connection: McpConnection, editor = false, values?: Record<string, string>, clientSecret?: string) { if (!api || savePending.current) return false; savePending.current = true; setBusy(true); (editor ? setEditorError : setError)(""); try { setWorkspace(await api.mcp({ type: "save", connection, ...(values && Object.keys(values).length ? connection.transport === "http" ? { headers: values } : { environment: values } : {}), ...(clientSecret ? { clientSecret } : {}) })); return true; } catch (reason) { (editor ? setEditorError : setError)(message(reason)); return false; } finally { savePending.current = false; setBusy(false); } }
	async function submit() {
		const common = { id: editing ?? crypto.randomUUID(), name, ...projectId.startsWith("orbit:") ? { orbitId: projectId.slice(6) } : { projectId: projectId ? projectId.slice(8) : undefined }, enabled };
		// Only typed values travel; a saved row left empty keeps its value in main.
		const named = (transport === "http" ? headers : environment).map(row => ({ ...row, name: row.name.trim() })), values = Object.fromEntries(named.filter(row => row.value).map(row => [row.name, row.value]));
		const clientId = client.clientId.trim(), oauth: McpOAuthSettings = { ...(clientId ? { clientId } : {}), ...(client.scope.trim() ? { scope: client.scope.trim() } : {}), ...(client.redirectPort ? { redirectPort: Number(client.redirectPort) } : {}) };
		if (await save(transport === "stdio" ? { ...common, transport, executable, arguments: [...argumentsValue], ...(named.length ? { secretEnvironment: named.map(row => row.name) } : {}) } : { ...common, transport, url, ...(named.length ? { secretHeaders: named.map(row => row.name) } : {}), ...(Object.keys(oauth).length ? { oauth } : {}) }, true, values, transport === "http" && clientId && client.clientSecret ? client.clientSecret : undefined)) { reset(); if (transport === "http") void api?.mcp({ type: "check" }).catch(() => {}); }
	}
	function edit(connection: McpConnection) {
		setEditorError(""); setEditing(connection.id); setName(connection.name); setProjectId(connection.orbitId ? `orbit:${connection.orbitId}` : connection.projectId ? `project:${connection.projectId}` : ""); setTransport(connection.transport); setEnabled(connection.enabled);
		setExecutable(connection.transport === "stdio" ? connection.executable : ""); setArgumentsValue(connection.transport === "stdio" ? [...connection.arguments] : []); setUrl(connection.transport === "http" ? connection.url : "");
		setHeaders(connection.transport === "http" ? (connection.secretHeaders ?? []).map(name => ({ name, value: "", saved: true })) : []);
		setEnvironment(connection.transport === "stdio" ? (connection.secretEnvironment ?? []).map(name => ({ name, value: "", saved: true })) : []);
		const oauth = connection.transport === "http" ? connection.oauth : undefined;
		setClient({ clientId: oauth?.clientId ?? "", clientSecret: "", savedSecret: Boolean(oauth?.clientSecret), scope: oauth?.scope ?? "", redirectPort: oauth?.redirectPort ? String(oauth.redirectPort) : "" });
	}
	/** Adds a found server. One whose values point at variables this computer lacks opens in the editor to enter them. */
	async function importServer(server: AgentMcpServer) {
		if (!api || importing) return;
		const before = new Set(workspace.mcpConnections.map(connection => connection.id));
		setError(""); setImporting(server.key);
		try {
			const next = await api.mcp({ type: "import", key: server.key }); setWorkspace(next);
			const created = next.mcpConnections.find(connection => !before.has(connection.id));
			if (created && server.missing.length) {
				edit(created);
				const rows = server.missing.map(name => ({ name, value: "", saved: false }));
				(created.transport === "http" ? setHeaders : setEnvironment)(value => [...value, ...rows]);
				setEnabled(true);
			}
			if (created?.transport === "http") void api.mcp({ type: "check" }).catch(() => {});
		} catch (reason) { setError(`${server.name}: ${message(reason)}`); }
		finally { setImporting(undefined); }
	}
	const projectName = (id?: string) => id ? workspace.projects.find(project => project.id === id)?.name : undefined;
	const scope = (connection: McpConnection) => connection.orbitId ? `Only ${orbits.find(orbit => orbit.id === connection.orbitId)?.name ?? "a removed Orbit"}` : connection.projectId ? workspace.projects.find(project => project.id === connection.projectId)?.name ?? "Missing project" : "All projects";
	const visibleConnections = workspace.mcpConnections.filter(connection => Boolean(connection.archived) === archived);
	return <SettingsPageLayout title="MCP servers" description="Tools your Code and Plan chats and your Orbits can use, from Model Context Protocol servers. Servers that are on here are on for new chats; each chat can turn them on or off from its message box. Phaseo, Codex, Claude Code, OpenCode and compatible ACP agents pick up changes on their next turn.">
		{error && <p className="text-[13px] text-destructive" role="alert">{error}</p>}
		<SettingsSection title={archived ? "Archived servers" : "Servers"} label="MCP servers"
			action={<SettingsButton variant="ghost" disabled={busy} onClick={() => { setArchived(value => !value); reset(); }}>{archived ? "Active servers" : "Archived servers"}</SettingsButton>}>
			{visibleConnections.map(connection => { const signIn = signInLine(connection), pending = signingIn.includes(connection.id); return <article key={connection.id}>
				<SettingsRow icon={connection.transport === "stdio" ? <SquareTerminal /> : <Globe />} title={connection.name}
					description={<span className="flex min-w-0 flex-col gap-0.5">
						<span className="flex min-w-0 items-center gap-1.5"><span className="shrink-0">{connection.transport === "stdio" ? "Local process" : "HTTP"}, {scope(connection)}{headerCount(connection)}</span><code className="min-w-0 truncate font-mono text-[11.5px]">{connection.transport === "stdio" ? [connection.executable, ...connection.arguments].join(" ") : connection.url}</code></span>
						{signIn && !connection.archived && <span data-mcp-sign-in={connection.transport === "http" ? connection.oauth?.status : undefined} className={cn("flex items-center gap-1.5", signIn.warning && "text-warning")}>{signIn.warning ? <TriangleAlert aria-hidden className="size-3.5 shrink-0" /> : <KeyRound aria-hidden className="size-3.5 shrink-0" />}{pending ? "Finish signing in in your browser." : signIn.text}</span>}
					</span>}
					control={<>
						{!connection.archived && signIn && (pending
							? <SettingsButton variant="ghost" onClick={() => void runSignIn(connection, "cancel-sign-in")}>Cancel sign-in</SettingsButton>
							: signIn.warning ? <SettingsButton variant="primary" disabled={busy} onClick={() => void runSignIn(connection, "sign-in")}>Sign in</SettingsButton>
							: <SettingsButton variant="ghost" disabled={busy} onClick={() => void runSignIn(connection, "sign-out")}>Sign out</SettingsButton>)}
						{!connection.archived && <Switch aria-label={`${connection.name} enabled`} checked={connection.enabled} disabled={busy} onCheckedChange={value => void save({ ...connection, enabled: value })} />}
						{!connection.archived && <SettingsButton variant="ghost" disabled={busy} onClick={() => edit(connection)}>Edit</SettingsButton>}
						<SettingsButton variant="ghost" disabled={busy} onClick={() => { reset(); void save({ ...connection, archived: !connection.archived, enabled: false }); }}>{connection.archived ? "Restore" : "Archive"}</SettingsButton>
					</>} />
			</article>; })}
			{!visibleConnections.length && <SettingsNote>{archived ? "No archived servers." : "No servers yet. Add a local MCP server or an HTTP endpoint below."}</SettingsNote>}
		</SettingsSection>
		{!archived && found && <SettingsSection title="Found in your agents" label="MCP servers found in your agents" description="Servers Claude Code, Codex and your other agents are set up with. Adding one copies it here, with its keys stored encrypted. The agent's own settings don't change.">
			{found.map(server => <AgentServerRow key={server.key} server={server} project={projectName(server.projectId)} busy={busy || Boolean(importing)} adding={importing === server.key} onAdd={() => void importServer(server)} />)}
			{!found.length && <SettingsNote>No servers found in Claude Code, Codex, Grok Build, Antigravity or OpenCode settings on this computer.</SettingsNote>}
		</SettingsSection>}
		{!archived && <SettingsSection title={editing ? "Edit server" : "Add a server"} className="connection-editor">
			<form ref={form} aria-label="MCP connection" className="flex flex-col gap-3 p-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
				{editorError && <p className="text-xs text-destructive" role="alert">{editorError}</p>}
				<fieldset className="connection-fields flex flex-col gap-3" disabled={busy}>
					<div className="grid grid-cols-2 gap-3">
						<SettingsField label="Name"><input value={name} onChange={event => setName(event.target.value)} required maxLength={100} className={settingsInput} /></SettingsField>
						<SettingsField label="Available in"><Select label="MCP scope" value={projectId} onValueChange={setProjectId} options={[{ value: "", label: "All projects" }, ...workspace.projects.map(project => ({ value: `project:${project.id}`, label: project.name })), ...orbits.filter(orbit => !orbit.archived).map(orbit => ({ value: `orbit:${orbit.id}`, label: `Only the Orbit ${orbit.name}` }))]} /></SettingsField>
						<SettingsField label="Transport"><Select label="MCP transport" value={transport} onValueChange={value => setTransport(value as "stdio" | "http")} options={[{ value: "stdio", label: "Local process" }, { value: "http", label: "HTTP" }]} /></SettingsField>
						{transport === "stdio"
							? <SettingsField label="Executable"><input value={executable} onChange={event => setExecutable(event.target.value)} placeholder="Absolute path to an executable" required className={settingsInput} /></SettingsField>
							: <SettingsField label="URL"><input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://example.com/mcp" required className={settingsInput} /></SettingsField>}
					</div>
					{transport === "stdio" ? <><ArgumentFields value={argumentsValue} onChange={setArgumentsValue} disabled={busy} /><HeaderFields kind="variable" value={environment} onChange={setEnvironment} /></> : <><HeaderFields value={headers} onChange={setHeaders} /><OAuthClientFields key={editing ?? "new"} value={client} onChange={setClient} /></>}
					<div className="account-form-actions flex items-center gap-2">
						<SettingsButton variant="primary" type="submit" disabled={busy || !api}>{busy ? "Saving…" : editing ? "Save server" : "Add server"}</SettingsButton>
						{editing && <SettingsButton variant="ghost" disabled={busy} onClick={reset}>Cancel</SettingsButton>}
						<label className="ml-auto flex items-center gap-2 text-[13px] text-muted-foreground"><Switch aria-label="Turn on after saving" checked={enabled} disabled={busy} onCheckedChange={setEnabled} />Turn on</label>
					</div>
				</fieldset>
			</form>
		</SettingsSection>}
	</SettingsPageLayout>;
}

const list = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
/** One server found in another agent's settings: where it came from, what comes along, and Add. */
export function AgentServerRow({ server, project, busy, adding, onAdd }: { server: AgentMcpServer; project?: string; busy: boolean; adding: boolean; onAdd: () => void }) {
	const agents = [...new Set(server.sources.map(source => harnessNames[source.agent]))];
	const notes = [
		server.problem && { warning: true, text: server.problem },
		!server.problem && server.missing.length > 0 && { warning: true, text: `Needs ${list(server.missing)}, which this computer doesn't set. You'll enter ${server.missing.length === 1 ? "it" : "them"} after adding.` },
		server.secrets.length > 0 && { warning: false, text: `Brings ${list(server.secrets)} along, stored encrypted.` },
		server.disabled && { warning: false, text: `Turned off in ${agents[0]}, so it's added turned off.` },
		server.leftOut.length > 0 && { warning: false, text: `Leaves out ${list(server.leftOut)}.` },
	].filter((note): note is { warning: boolean; text: string } => Boolean(note));
	return <article data-agent-mcp={server.key}>
		<SettingsRow icon={<HarnessLogo harness={server.sources[0]!.agent} />} title={server.name}
			description={<span className="flex min-w-0 flex-col gap-0.5">
				<span className="flex min-w-0 items-center gap-1.5"><span className="shrink-0">{server.transport === "stdio" ? "Local process" : "HTTP"}{project ? `, ${project}` : ""}</span><code className="min-w-0 truncate font-mono text-[11.5px]">{server.target}</code></span>
				<span className="truncate" title={server.sources.map(source => source.file).join("\n")}>From {list(agents)}, {list([...new Set(server.sources.map(source => source.file))])}</span>
				{notes.map(note => <span key={note.text} className={cn("flex items-start gap-1.5", note.warning && "text-warning")}>{note.warning && <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />}{note.text}</span>)}
			</span>}
			control={server.added
				? <span className="inline-flex h-8 items-center gap-1.5 px-2 text-[13px] text-muted-foreground"><Check aria-hidden className="size-3.5" />Added</span>
				: server.problem ? undefined
				: <SettingsButton disabled={busy} onClick={onAdd}>{adding ? "Adding…" : <><Plus />Add</>}</SettingsButton>} />
	</article>;
}
