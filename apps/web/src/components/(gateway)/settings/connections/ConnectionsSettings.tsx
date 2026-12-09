import { useState, useTransition } from "react";
import { useSearchParams } from "@/lib/navigation";
import { useTranslations } from "@/i18n/react";
import { toast } from "sonner";
import { PrivateSettingsQuery, useSettingsRouter } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { disconnectConnection, startConnection, updateConnection } from "@/features/settings/connections/actions";
import { CONNECTORS } from "./connectorsCatalog";

type Connection = {
	id: string;
	handle: string;
	display_name: string;
	server_url: string;
	status: "active" | "needs_reauth" | "revoked";
	tools_changed?: string[] | null;
	last_used_at: string | null;
	created_at: string;
};

type ConnectionsData = { enabled: boolean; mcpUrl: string; connections: Connection[] };

const CALLBACK_ERRORS = ["access_denied", "state_expired", "state_invalid", "session_mismatch", "sign_in_required", "handle_taken"] as const;
/** Mirrors HANDLE_PATTERN in packages/shared/mcp-connections. */
const HANDLE_PATTERN = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

export default function ConnectionsSettings() {
	const t = useTranslations("SettingsUI.connections");
	return (
		<div className="mx-auto space-y-6">
			<SettingsPageHeader title={t("title")} description={t("description")} />
			<CallbackNotice />
			<PrivateSettingsQuery<ConnectionsData> path="/api/account/settings/connections">
				{(data) => data.enabled ? <ConnectionsBody data={data} /> : <p className="text-sm text-muted-foreground">{t("unavailable")}</p>}
			</PrivateSettingsQuery>
		</div>
	);
}

/** The OAuth callback redirects back here with ?connected=<handle> or ?error=<code>. */
export function CallbackNotice() {
	const t = useTranslations("SettingsUI.connections");
	const params = useSearchParams();
	const connected = params.get("connected");
	const error = params.get("error");
	if (connected) return <p role="status" className="rounded-md border px-4 py-3 text-sm">{t("connectedNotice")}</p>;
	if (!error) return null;
	const known = (CALLBACK_ERRORS as readonly string[]).includes(error) ? error as (typeof CALLBACK_ERRORS)[number] : null;
	return <p role="alert" className="rounded-md border border-destructive/40 px-4 py-3 text-sm text-destructive">{known ? t(`errors.${known}`) : t("errors.generic")}</p>;
}

export function ConnectionsBody({ data }: { data: ConnectionsData }) {
	const t = useTranslations("SettingsUI.connections");
	const router = useSettingsRouter();
	const [pending, startTransition] = useTransition();
	const [busyUrl, setBusyUrl] = useState<string | null>(null);
	const [url, setUrl] = useState("");
	const [name, setName] = useState("");
	const byServer = new Map(data.connections.map((connection) => [connection.server_url, connection]));

	function connect(serverUrl: string, displayName: string, connectionId?: string) {
		setBusyUrl(connectionId ?? serverUrl);
		startTransition(async () => {
			const result = await startConnection({ data: connectionId ? { connectionId } : { serverUrl, name: displayName } });
			if (result.ok && result.mode === "authorize") {
				window.location.assign(result.authorizationUrl);
				return;
			}
			setBusyUrl(null);
			if (result.ok) {
				toast.success(t("connectedNotice"));
				setUrl("");
				setName("");
				router.refresh();
			} else {
				toast.error(result.message ?? t("errors.generic"));
			}
		});
	}

	return (
		<div className="space-y-8">
			<section className="space-y-3">
				<h2 className="text-base font-medium">{t("serverHeading")}</h2>
				<p className="text-sm text-muted-foreground">{t("serverHelp")}</p>
				<CommandLine value={data.mcpUrl} />
				<CommandLine value={`claude mcp add --transport http phaseo ${data.mcpUrl}`} />
				<p className="text-sm text-muted-foreground">{t("personalNote")}</p>
			</section>

			{data.connections.filter((connection) => (connection.tools_changed ?? []).length > 0).map((connection) => (
				<ToolsChangedAlert key={connection.id} connection={connection} onDone={() => router.refresh()} />
			))}

			<section className="space-y-3">
				<h2 className="text-base font-medium">{t("connectedHeading")}</h2>
				{data.connections.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty")}</p> : (
					<ul className="divide-y rounded-md border">
						{data.connections.map((connection) => (
							<li key={connection.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
								<div className="min-w-0">
									<div className="flex items-center gap-2">
										<span className="font-medium">{connection.display_name}</span>
										<Badge variant={connection.status === "active" ? "secondary" : "destructive"} className="rounded-md">{t(`status.${connection.status}`)}</Badge>
									</div>
									<p className="truncate font-mono text-xs text-muted-foreground">{connection.server_url}</p>
									<HandleEditor connection={connection} onDone={() => router.refresh()} />
								</div>
								<div className="flex gap-2">
									{connection.status !== "active" ? (
										<Button size="sm" variant="outline" disabled={pending} onClick={() => connect(connection.server_url, connection.display_name, connection.id)}>{busyUrl === connection.id ? t("connecting") : t("reconnect")}</Button>
									) : null}
									<DisconnectButton connection={connection} onDone={() => router.refresh()} />
								</div>
							</li>
						))}
					</ul>
				)}
			</section>

			<section className="space-y-3">
				<h2 className="text-base font-medium">{t("catalogHeading")}</h2>
				<ul className="grid gap-2 sm:grid-cols-2">
					{CONNECTORS.map((connector) => {
						const existing = byServer.get(connector.serverUrl);
						return (
							<li key={connector.id} className="flex items-center justify-between gap-3 rounded-md border px-4 py-3">
								<div className="min-w-0">
									<p className="font-medium">{connector.name}</p>
									{connector.note ? <p className="text-xs text-muted-foreground">{t(`notes.${connector.note}`)}</p> : null}
								</div>
								<Button size="sm" variant={existing ? "outline" : "default"} disabled={pending} onClick={() => connect(connector.serverUrl, connector.name)}>
									{busyUrl === connector.serverUrl ? t("connecting") : existing ? t("connectAnother") : t("connect")}
								</Button>
							</li>
						);
					})}
				</ul>
				<form
					className="grid gap-3 rounded-md border p-4 sm:grid-cols-[1fr_12rem_auto] sm:items-end"
					onSubmit={(event) => { event.preventDefault(); if (url.trim()) connect(url.trim(), name.trim()); }}
				>
					<div className="space-y-1.5">
						<Label htmlFor="mcp-server-url">{t("urlLabel")}</Label>
						<Input id="mcp-server-url" type="url" inputMode="url" required placeholder="https://example.com/mcp" value={url} onChange={(event) => setUrl(event.target.value)} />
					</div>
					<div className="space-y-1.5">
						<Label htmlFor="mcp-server-name">{t("nameLabel")}</Label>
						<Input id="mcp-server-name" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
					</div>
					<Button type="submit" disabled={pending || !url.trim()}>{busyUrl === url.trim() ? t("connecting") : t("addByUrl")}</Button>
				</form>
			</section>
		</div>
	);
}

function CommandLine({ value }: { value: string }) {
	return (
		<div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
			<code className="min-w-0 flex-1 truncate font-mono text-xs">{value}</code>
			<CopyButton content={value} size="sm" variant="ghost" />
		</div>
	);
}

/** The connection's handle, with an inline rename. Tool names and requests use it. */
function HandleEditor({ connection, onDone }: { connection: Connection; onDone: () => void }) {
	const t = useTranslations("SettingsUI.connections");
	const [editing, setEditing] = useState(false);
	const [value, setValue] = useState(connection.handle);
	const [pending, startTransition] = useTransition();
	const valid = HANDLE_PATTERN.test(value);
	const inputId = `connection-handle-${connection.id}`;

	if (!editing) {
		return (
			<div className="flex min-w-0 items-center gap-2">
				<p className="truncate font-mono text-xs text-muted-foreground">{t("toolPrefix", { prefix: `${connection.handle}__` })}</p>
				<Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => { setValue(connection.handle); setEditing(true); }}>{t("rename")}</Button>
			</div>
		);
	}

	function save() {
		if (!valid) return;
		startTransition(async () => {
			const result = await updateConnection({ data: { connectionId: connection.id, handle: value } });
			if (result.ok) {
				toast.success(t("renamed", { handle: result.handle }));
				setEditing(false);
				onDone();
			} else {
				toast.error(result.code === "handle_taken" ? t("errors.handle_taken") : result.message ?? t("errors.rename"));
			}
		});
	}

	return (
		<form className="mt-1 flex flex-col gap-1.5" onSubmit={(event) => { event.preventDefault(); save(); }}>
			<Label htmlFor={inputId} className="text-xs">{t("handleLabel")}</Label>
			<div className="flex items-center gap-2">
				<Input
					id={inputId}
					value={value}
					maxLength={40}
					autoComplete="off"
					spellCheck={false}
					aria-invalid={!valid}
					aria-describedby={`${inputId}-help`}
					className="h-8 max-w-56 rounded-md font-mono text-xs"
					onChange={(event) => setValue(event.target.value.toLowerCase())}
				/>
				<Button type="submit" size="sm" disabled={pending || !valid}>{t("save")}</Button>
				<Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>{t("cancel")}</Button>
			</div>
			<p id={`${inputId}-help`} className="text-xs text-muted-foreground">{valid ? t("handleHelp") : t("invalidHandle")}</p>
		</form>
	);
}

/** A server whose tool names or descriptions changed since the person last looked. */
function ToolsChangedAlert({ connection, onDone }: { connection: Connection; onDone: () => void }) {
	const t = useTranslations("SettingsUI.connections");
	const [pending, startTransition] = useTransition();
	return (
		<Alert>
			<AlertTitle>{t("toolsChangedTitle", { name: connection.display_name })}</AlertTitle>
			<AlertDescription className="space-y-2">
				<p>{t("toolsChangedBody", { tools: (connection.tools_changed ?? []).map((tool) => `${connection.handle}__${tool}`).join(", ") })}</p>
				<Button
					size="sm"
					variant="outline"
					disabled={pending}
					onClick={() => startTransition(async () => {
						const result = await updateConnection({ data: { connectionId: connection.id, toolsReviewed: true } });
						if (result.ok) onDone();
						else toast.error(t("errors.review"));
					})}
				>
					{t("markReviewed")}
				</Button>
			</AlertDescription>
		</Alert>
	);
}

function DisconnectButton({ connection, onDone }: { connection: Connection; onDone: () => void }) {
	const t = useTranslations("SettingsUI.connections");
	const [pending, startTransition] = useTransition();
	return (
		<AlertDialog>
			<AlertDialogTrigger asChild><Button size="sm" variant="ghost" disabled={pending}>{t("disconnect")}</Button></AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{t("disconnectTitle", { name: connection.display_name })}</AlertDialogTitle>
					<AlertDialogDescription>{t("disconnectBody")}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
					<AlertDialogAction
						className="bg-destructive text-white hover:bg-destructive/90"
						onClick={() => startTransition(async () => {
							const result = await disconnectConnection({ data: connection.id });
							if (result.ok) onDone();
							else toast.error(t("errors.disconnect"));
						})}
					>
						{t("disconnect")}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
