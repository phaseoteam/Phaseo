import { useState } from "react";
import { Bell, Check, Copy, Globe, Plus, SquareTerminal, Webhook, X } from "lucide-react";
import { mcpInOrbitScope, type McpConnection } from "../../shared/mcp";
import { watchLabel, type Orbit } from "../../shared/orbits";
import { errorText, useWorkspace } from "../app/workspace";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { Select } from "../components/Select";
import { ArgumentFields } from "../components/ArgumentFields";
import { HeaderFields, type HeaderRow } from "../views/McpConnections";
import { cn } from "../lib/utils";
import { useDesktopFlags } from "../lib/DesktopFlags";
import type { useOrbits } from "./orbitsData";

type Run = ReturnType<typeof useOrbits>["run"];

/**
 * The MCP servers an Orbit can use (every chat's, its project's and its own), what it watches on each, and a form to add a
 * server just for this Orbit. The Orbit adds most watches itself when asked ("tell me when a new invoice arrives"); the
 * switch here turns a server's alerts on or off.
 */
export function OrbitConnections({ orbit, run }: { orbit: Orbit; run: Run }) {
	const { overview } = useWorkspace();
	const [adding, setAdding] = useState(false);
	const { orbitWebhooks } = useDesktopFlags();
	const servers = overview.mcpConnections.filter(connection => !connection.archived && !connection.orchestration && (connection.enabled || connection.orbitId === orbit.id) && mcpInOrbitScope(connection, orbit.projectId, orbit.id));
	const scope = (connection: McpConnection) => connection.orbitId ? "Only this Orbit" : connection.projectId ? overview.projects.find(project => project.id === connection.projectId)?.name ?? "Its project" : "Every chat and Orbit";
	return <div className="flex flex-col gap-2 px-2 pb-1">
		{orbitWebhooks && <OrbitWebhook orbit={orbit} run={run} />}
		{servers.length ? servers.map(server => {
			const watches = (orbit.watches ?? []).filter(watch => watch.connectionId === server.id), alerts = watches.find(watch => watch.kind === "messages");
			const status = orbit.watchStatus?.[server.id];
			return <div key={server.id} className="flex flex-col gap-1 border-l-2 border-border py-0.5 pl-2.5">
				<div className="flex items-center gap-2">
					{server.transport === "stdio" ? <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : <Globe aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
					<div className="min-w-0 flex-1">
						<p className="truncate text-[13px] font-medium">{server.name}</p>
						<p className="truncate text-2xs text-muted-foreground">{!server.enabled ? "Off" : scope(server)}{status && `, ${status.state === "connected" ? "listening" : status.state === "connecting" ? "connecting" : "can't connect"}`}</p>
					</div>
					<label className="flex items-center gap-1.5 text-2xs text-muted-foreground" title="Wake the Orbit when this server raises a warning or error">
						<Bell aria-hidden className="size-3" />Alerts
						<Switch aria-label={`Alerts from ${server.name}`} checked={Boolean(alerts)} disabled={!server.enabled} onCheckedChange={on => void run(on ? { type: "watch", id: orbit.id, watch: { connectionId: server.id, kind: "messages", level: "warning" } } : { type: "unwatch", id: orbit.id, watchId: alerts!.id })} />
					</label>
				</div>
				{status?.state === "failed" && status.error && <p title={status.error} className="line-clamp-2 break-all text-2xs text-destructive">{status.error}</p>}
				{watches.filter(watch => watch.kind !== "messages").map(watch => <div key={watch.id} className="group flex items-start gap-1.5 text-xs">
					<p className="min-w-0 flex-1"><span className="break-all">{watchLabel(watch, server.name).replace(`${server.name}: `, "")}</span>{watch.note && <span className="block text-2xs text-muted-foreground">{watch.note}</span>}</p>
					<button type="button" aria-label="Stop watching" title="Stop watching" onClick={() => void run({ type: "unwatch", id: orbit.id, watchId: watch.id })} className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100"><X className="size-3" /></button>
				</div>)}
			</div>;
		}) : <p className="text-xs text-muted-foreground">No MCP servers yet. Connect email, a calendar, a tracker or anything else with an MCP server, and the Orbit can use it and be woken by it.</p>}
		{adding ? <AddServer orbit={orbit} onDone={() => setAdding(false)} /> : <Button size="xs" variant="ghost" className="w-fit" onClick={() => setAdding(true)}><Plus />Add a server</Button>}
		<p className="text-2xs text-muted-foreground">Ask it to watch something, such as "tell me when a new invoice arrives". Servers for every chat are in Settings, under MCP servers.</p>
	</div>;
}

/**
 * The Orbit's webhook address on Phaseo Connect: what services POST there wakes it, and waits on the relay (up to 3 days)
 * while this computer is off. Behind the desktop_orbit_webhooks flag.
 */
function OrbitWebhook({ orbit, run }: { orbit: Orbit; run: Run }) {
	const [copied, setCopied] = useState(false);
	const url = orbit.inbox && orbit.inboxUrl;
	const copy = () => { if (!url) return; void navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); };
	return <div className="flex flex-col gap-1 border-l-2 border-border py-0.5 pl-2.5">
		<div className="flex items-center gap-2">
			<Webhook aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
			<p className="min-w-0 flex-1 truncate text-[13px] font-medium">Webhook address</p>
			{orbit.inbox && <button type="button" aria-label="Remove the webhook address" title="Remove the webhook address" onClick={() => void run({ type: "inbox-remove", id: orbit.id })} className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><X className="size-3" /></button>}
		</div>
		{url ? <>
			<div className="flex items-center gap-1">
				<code title={url} className="min-w-0 flex-1 truncate rounded-md bg-muted px-1.5 py-0.5 text-2xs">{url}</code>
				<Button size="xs" variant="ghost" onClick={copy}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy"}</Button>
			</div>
			<p className="text-2xs text-muted-foreground">{orbit.inbox!.lastAt ? `Last webhook ${new Date(orbit.inbox!.lastAt).toLocaleString()}.` : "Nothing received yet."} Anyone with this address can wake the Orbit, so share it only with the service that sends to it.</p>
			<Button size="xs" variant="ghost" className="w-fit" onClick={() => void run({ type: "inbox-create", id: orbit.id })}>New address</Button>
		</> : <>
			<p className="text-2xs text-muted-foreground">Paste it into GitHub, Stripe, Linear or anything else that sends webhooks, and what they send wakes this Orbit. Webhooks wait up to 3 days while this computer is off. Uses Phaseo Connect.</p>
			<Button size="xs" variant="ghost" className="w-fit" onClick={() => void run({ type: "inbox-create", id: orbit.id })}><Plus />Create a webhook address</Button>
		</>}
	</div>;
}

/** A server just for this Orbit (its home chat and its workers). */
function AddServer({ orbit, onDone }: { orbit: Orbit; onDone: () => void }) {
	const api = window.phaseoDesktop?.workspace;
	const [name, setName] = useState(""), [transport, setTransport] = useState<"http" | "stdio">("http");
	const [url, setUrl] = useState(""), [headers, setHeaders] = useState<HeaderRow[]>([]);
	const [executable, setExecutable] = useState(""), [argumentsValue, setArgumentsValue] = useState<string[]>([]);
	const [busy, setBusy] = useState(false), [error, setError] = useState("");
	const save = async () => {
		if (!api) return;
		setBusy(true); setError("");
		const named = headers.map(row => ({ ...row, name: row.name.trim() })), values = Object.fromEntries(named.filter(row => row.value).map(row => [row.name, row.value]));
		const common = { id: crypto.randomUUID(), name: name.trim(), orbitId: orbit.id, enabled: true };
		try {
			await api.mcp({ type: "save", connection: transport === "stdio" ? { ...common, transport, executable: executable.trim(), arguments: [...argumentsValue] } : { ...common, transport, url: url.trim(), ...named.length ? { secretHeaders: named.map(row => row.name) } : {} }, ...transport === "http" && Object.keys(values).length ? { headers: values } : {} });
			onDone();
		} catch (reason) { setError(errorText(reason)); }
		finally { setBusy(false); }
	};
	return <form aria-label="Add an MCP server" className="flex flex-col gap-2 rounded-md border border-border p-2" onSubmit={event => { event.preventDefault(); void save(); }}>
		<fieldset disabled={busy} className="flex flex-col gap-2">
			<Input aria-label="Server name" value={name} maxLength={100} required placeholder="Name, such as Mail" className="h-7 text-xs" onChange={event => setName(event.target.value)} />
			<Select label="Server transport" value={transport} onValueChange={value => setTransport(value as "http" | "stdio")} options={[{ value: "http", label: "HTTP" }, { value: "stdio", label: "Local process" }]} />
			{transport === "http"
				? <><Input aria-label="Server URL" value={url} required placeholder="https://example.com/mcp" className="h-7 font-mono text-xs" onChange={event => setUrl(event.target.value)} /><HeaderFields value={headers} onChange={setHeaders} /></>
				: <><Input aria-label="Executable" value={executable} required placeholder="Absolute path to the server program" className="h-7 font-mono text-xs" onChange={event => setExecutable(event.target.value)} /><ArgumentFields value={argumentsValue} onChange={setArgumentsValue} /></>}
		</fieldset>
		{error && <p role="alert" className="text-2xs text-destructive">{error}</p>}
		<div className={cn("flex gap-1")}>
			<Button size="xs" type="submit" disabled={busy || !name.trim() || !(transport === "http" ? url.trim() : executable.trim())}>{busy ? "Adding…" : "Add server"}</Button>
			<Button size="xs" type="button" variant="ghost" disabled={busy} onClick={onDone}>Cancel</Button>
		</div>
	</form>;
}
