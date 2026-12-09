import { useCallback, useEffect, useRef, useState } from "react";
import { Cable, ExternalLink, TriangleAlert } from "lucide-react";
import { MAX_CHAT_CONNECTIONS, toggleChatConnection } from "@phaseo/app-kit/mcp-connections";
import { CONNECTIONS_SETTINGS_URL, connectionRows, connectionToggle, type ChatMcpSettings, type PhaseoConnectionsState } from "../../shared/phaseoConnections";
import type { Task } from "../../shared/workspace";
import type { WorkspaceOverview } from "../../shared/workspaceOverview";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Tip } from "../components/ui/tooltip";
import { ConnectionIcon } from "../components/ConnectionIcon";
import { PhaseoSignInForm } from "../components/PhaseoSignInForm";
import { controlClass } from "./ComposerControls";

/** The `/connections` action opens the menu through this window event. */
export const openConnectionsEvent = "phaseo:open-connections";

const openSettings = () => void window.phaseoDesktop?.workspace.openLink(CONNECTIONS_SETTINGS_URL);

/**
 * The message box's Connections menu for Phaseo Chat: the person's connected services (Settings > Connections on the
 * web) this chat may use, up to five. The gateway runs their tools and asks before anything that isn't read-only. A
 * key signed in before the app asked for connections:use is signed in again the first time a connection is turned on.
 */
export function ChatConnections({ task, accountId, onChange, onSignedIn, disabled }: {
	task: Pick<Task, "id" | "phaseoConnections">;
	accountId: string;
	onChange: (settings: ChatMcpSettings) => Promise<void>;
	onSignedIn: (workspace: WorkspaceOverview) => void;
	disabled?: boolean;
}) {
	const [state, setState] = useState<PhaseoConnectionsState | "loading" | "failed">("loading");
	const [open, setOpen] = useState(false);
	const [signIn, setSignIn] = useState<string>();
	// Ticks sent but not yet saved, so quick clicks build on each other.
	const pending = useRef<ChatMcpSettings | undefined>(undefined);
	const settings = pending.current ?? task.phaseoConnections;
	const load = useCallback(async () => {
		const api = window.phaseoDesktop?.workspace;
		if (!api) return undefined;
		try { const next = await api.phaseoConnections(accountId); setState(next); return next; } catch { setState(current => typeof current === "object" ? current : "failed"); return undefined; }
	}, [accountId]);
	useEffect(() => { void load(); }, [load]);
	useEffect(() => {
		const show = () => { setOpen(true); void load(); };
		window.addEventListener(openConnectionsEvent, show);
		return () => window.removeEventListener(openConnectionsEvent, show);
	}, [load]);

	if (state === "loading" || (typeof state === "object" && !state.enabled)) return null;
	const loaded = typeof state === "object" ? state : undefined;
	const save = async (next: ChatMcpSettings) => {
		pending.current = next;
		try { await onChange(next); } finally { if (pending.current === next) pending.current = undefined; }
	};
	const toggle = (handle: string, on: boolean) => {
		if (!loaded) return;
		if (connectionToggle(loaded, on) === "sign-in") { setOpen(false); setSignIn(handle); return; }
		void save(toggleChatConnection(settings, handle, on));
	};
	const rows = loaded ? connectionRows(loaded.connections, settings) : [];
	const on = rows.filter(row => row.checked).length;
	const label = on ? `Connections: ${on} on` : "Connections";
	return <>
		<DropdownMenu open={open} onOpenChange={value => { setOpen(value); if (value) void load(); }}>
			<Tip label={label}>
				<DropdownMenuTrigger disabled={disabled} render={<button type="button" aria-label={label} data-composer-connections className={controlClass("sm")} />}>
					<Cable aria-hidden />{on > 0 && <span data-composer-control-label>{on}</span>}
				</DropdownMenuTrigger>
			</Tip>
			<DropdownMenuContent align="start" side="top" sideOffset={8} className="w-auto min-w-64 max-w-80 p-1">
				<DropdownMenuLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Connections for this chat</DropdownMenuLabel>
				{state === "failed" ? <p className="px-2 py-2 text-xs text-muted-foreground">Couldn't load your connections.</p>
					: !rows.length ? <p className="px-2 py-2 text-xs text-muted-foreground">You haven't connected a service yet.</p>
					: rows.map(row => <div key={row.connection.id}>
						<DropdownMenuCheckboxItem checked={row.checked} disabled={Boolean(row.disabled)} closeOnClick={false} data-connection={row.connection.handle}
							onCheckedChange={value => toggle(row.connection.handle, value)}>
							<ConnectionIcon serverUrl={row.connection.server_url} />
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="flex min-w-0 items-baseline gap-2">
									<span className="min-w-0 truncate text-[13px]">{row.connection.display_name}</span>
									<span className="shrink-0 font-mono text-[11px] text-muted-foreground">{row.connection.handle}</span>
								</span>
								{row.disabled === "needs_reauth" && <span className="text-xs text-muted-foreground">Sign in again in Settings to use it.</span>}
							</span>
						</DropdownMenuCheckboxItem>
						{row.toolsChanged.length > 0 && <Alert className="my-1 rounded-md px-3 py-2">
							<TriangleAlert />
							<AlertTitle className="text-xs">Its tools changed</AlertTitle>
							<AlertDescription className="text-xs">
								<span>Changed: {row.toolsChanged.join(", ")}.</span>
								<button type="button" onClick={openSettings} className="font-medium text-foreground underline-offset-2 hover:underline">Review in Settings</button>
							</AlertDescription>
						</Alert>}
					</div>)}
				{rows.some(row => row.disabled === "limit") && <p className="px-2 py-1.5 text-xs text-muted-foreground">A chat can use up to {MAX_CHAT_CONNECTIONS} connections.</p>}
				<DropdownMenuSeparator />
				<DropdownMenuItem onClick={openSettings}><ExternalLink aria-hidden />{rows.length ? "Manage connections" : "Connect a service"}</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
		<Dialog open={signIn !== undefined} onOpenChange={value => { if (!value) setSignIn(undefined); }}>
			<DialogContent className="max-w-sm rounded-md">
				<DialogHeader>
					<DialogTitle>Sign in again to use connections</DialogTitle>
					<DialogDescription>This app signed in before it could use your connections. Sign in once more and it can.</DialogDescription>
				</DialogHeader>
				<PhaseoSignInForm accountId={accountId} onCancel={() => setSignIn(undefined)} onConnected={workspace => {
					const handle = signIn;
					setSignIn(undefined); onSignedIn(workspace);
					// The box is ticked once the new key may use connections.
					void load().then(next => { if (handle && next?.scopeGranted) void save(toggleChatConnection(settings, handle, true)); });
				}} />
			</DialogContent>
		</Dialog>
	</>;
}
