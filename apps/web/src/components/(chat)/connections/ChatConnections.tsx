// Connections in Chat: the composer's Connections panel, the service icon, and
// the approval card for calls the gateway handed back. The pure rules (request
// tools, pending calls, continuation input) are in lib/chat/mcpConnections.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Plug, ShieldQuestion, TriangleAlert } from "lucide-react";
import { useTranslations } from "@/i18n/react";
import { Link } from "@/i18n/navigation";
import { Logo } from "@/components/Logo";
import { getKnownLogoIds } from "@/lib/logos";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CONNECTORS } from "@/components/(gateway)/settings/connections/connectorsCatalog";
import { fetchAccountWebApi } from "@/lib/web-api/client";
import { answerMcpApproval, usePendingMcpApproval } from "@/lib/chat/mcpApprovalStore";
import {
	MAX_CHAT_CONNECTIONS,
	parseMcpToolName,
	toggleChatConnection,
	usableHandles,
	humanizeToolName,
	type ChatConnection,
	type ChatConnectionsResponse,
	type ChatMcpSettings,
	type McpApprovalDecision,
} from "@/lib/chat/mcpConnections";
import type { ChatThread } from "@/lib/indexeddb/chats";
import { cn } from "@/lib/utils";

export const CONNECTIONS_SETTINGS_PATH = "/settings/connections";

export type ChatConnectionsValue = {
	/** The gate is on, the deployment offers Connections and the list loaded. */
	available: boolean;
	loading: boolean;
	failed: boolean;
	connections: ChatConnection[];
	settings: ChatMcpSettings | undefined;
	/** Ticked handles that still name a usable connection. */
	selectedHandles: string[];
	toggle: (handle: string, on: boolean) => void;
	/** For requests: the thread's usable handles and saved choices, or null when Connections are off. */
	resolveMcp: (thread: ChatThread) => { handles: string[]; settings?: ChatMcpSettings } | null;
};

const ChatConnectionsContext = createContext<ChatConnectionsValue | null>(null);

export function ChatConnectionsProvider({ value, children }: { value: ChatConnectionsValue; children: ReactNode }) {
	return <ChatConnectionsContext.Provider value={value}>{children}</ChatConnectionsContext.Provider>;
}

/** Null outside Chat or before the provider mounts. */
export function useChatConnections(): ChatConnectionsValue | null {
	return useContext(ChatConnectionsContext);
}

async function loadConnections(workspaceId: string | null): Promise<ChatConnectionsResponse> {
	const { getBrowserAccessToken } = await import("@/lib/fetchers/internal/accountAuthClient");
	const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
	return fetchAccountWebApi<ChatConnectionsResponse>(`/api/account/settings/connections${query}`, await getBrowserAccessToken());
}

/**
 * The state behind the provider. `gateEnabled` is the Statsig gate
 * (mcp_connections); the list's `enabled` is web-api's answer to the same gate for
 * this person (false without the encryption key). Either off hides everything.
 */
export function useChatConnectionsState({
	gateEnabled,
	isAuthenticated,
	workspaceId,
	activeThread,
	onSettingsChange,
}: {
	gateEnabled: boolean;
	isAuthenticated: boolean;
	workspaceId: string | null;
	activeThread: ChatThread | null;
	onSettingsChange: (settings: ChatMcpSettings) => void;
}): ChatConnectionsValue {
	const query = useQuery({
		queryKey: ["chat-connections", workspaceId],
		queryFn: () => loadConnections(workspaceId),
		enabled: gateEnabled && isAuthenticated,
		staleTime: 60_000,
		retry: 1,
	});
	const connections = useMemo(() => query.data?.connections ?? [], [query.data]);
	const available = gateEnabled && isAuthenticated && query.data?.enabled === true;
	const settings = activeThread?.settings.mcpConnections;
	const selectedHandles = useMemo(() => (available ? usableHandles(settings, connections) : []), [available, connections, settings]);

	// Requests read the latest list through a ref, so the send callback keeps its identity.
	const latest = useRef({ available, connections });
	useEffect(() => {
		latest.current = { available, connections };
	}, [available, connections]);
	const resolveMcp = useCallback((thread: ChatThread) => {
		const current = latest.current;
		if (!current.available) return null;
		const handles = usableHandles(thread.settings.mcpConnections, current.connections);
		return handles.length > 0 ? { handles, settings: thread.settings.mcpConnections } : null;
	}, []);

	const toggle = useCallback((handle: string, on: boolean) => {
		onSettingsChange(toggleChatConnection(settings, handle, on));
	}, [onSettingsChange, settings]);

	return {
		available,
		loading: query.isLoading,
		failed: query.isError,
		connections,
		settings,
		selectedHandles,
		toggle,
		resolveMcp,
	};
}

const knownLogoIds = new Set<string>(getKnownLogoIds());

/**
 * The logo id for a connection: the catalogue entry for its server, else a
 * known logo matching the service's name ("GitHub" -> github), so servers
 * outside the catalogue still get their logo.
 */
export function connectionLogoId(serverUrl: string | null | undefined, name?: string | null): string | null {
	if (serverUrl) {
		try {
			const host = new URL(serverUrl).host;
			const id = CONNECTORS.find((connector) => new URL(connector.serverUrl).host === host)?.id;
			if (id) return id;
		} catch {
			// Not a URL: fall through to the name.
		}
	}
	const slug = name?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
	return slug && knownLogoIds.has(slug) ? slug : null;
}

/** A connection's service icon, shown apart from its name. A plug when the service has no logo. */
export function ConnectionIcon({ serverUrl, name, className }: { serverUrl: string | null | undefined; name?: string | null; className?: string }) {
	const fallback = <Plug aria-hidden className={cn("size-3.5 text-muted-foreground", className)} />;
	const id = connectionLogoId(serverUrl, name);
	if (!id) return fallback;
	return <Logo id={id} alt="" width={14} height={14} className={cn("size-3.5 shrink-0", className)} fallback={fallback} />;
}

/** The composer's Connections panel: tick the connections this chat may use. */
export function ChatConnectionsPanel({ onBack }: { onBack: () => void }) {
	const t = useTranslations("Product.chatRooms.connections");
	const state = useChatConnections();
	if (!state) return null;
	const selected = new Set(state.settings?.handles ?? []);
	const atLimit = state.selectedHandles.length >= MAX_CHAT_CONNECTIONS;
	return (
		<div className="grid gap-2 p-2" data-testid="chat-connections-panel">
			<div className="flex items-start gap-2">
				<Button type="button" variant="ghost" size="icon-sm" className="mt-0.5 h-7 w-7 shrink-0" onClick={onBack}>
					<ArrowLeft className="h-3.5 w-3.5" />
					<span className="sr-only">{t("back")}</span>
				</Button>
				<div className="min-w-0 flex-1">
					<div className="text-sm font-medium text-foreground">{t("title")}</div>
					<div className="text-xs text-muted-foreground">{t("description")}</div>
				</div>
			</div>
			{state.loading ? (
				<div className="px-2 py-4 text-center text-sm text-muted-foreground">{t("loading")}</div>
			) : state.failed ? (
				<div className="px-2 py-4 text-center text-sm text-muted-foreground">{t("loadFailed")}</div>
			) : state.connections.length === 0 ? (
				<div className="grid justify-items-center gap-2 px-2 py-4 text-center">
					<div className="text-sm text-muted-foreground">{t("empty")}</div>
					<Button asChild size="sm" variant="outline" className="rounded-md">
						<Link href={CONNECTIONS_SETTINGS_PATH}>{t("connectService")}</Link>
					</Button>
				</div>
			) : (
				<div className="grid gap-0.5" role="group" aria-label={t("title")}>
					{state.connections.map((connection) => {
						const usable = connection.status === "active";
						const checked = usable && selected.has(connection.handle);
						const changed = (connection.tools_changed ?? []).length > 0;
						return (
							<div key={connection.id} className="grid gap-1">
								<label
									className={cn(
										"flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
										usable ? "cursor-pointer hover:bg-muted" : "cursor-not-allowed opacity-60",
									)}
								>
									<ConnectionIcon serverUrl={connection.server_url} name={connection.display_name} />
									<span className="min-w-0 flex-1 truncate text-foreground">{connection.display_name}</span>
									<span className="shrink-0 font-mono text-xs text-muted-foreground">{connection.handle}</span>
									<Checkbox
										checked={checked}
										disabled={!usable || (!checked && atLimit)}
										onCheckedChange={(value) => state.toggle(connection.handle, value === true)}
										aria-label={connection.display_name}
									/>
								</label>
								{!usable ? (
									<div className="px-2 pl-8 text-xs text-muted-foreground">{t("needsReauth")}</div>
								) : null}
								{usable && changed ? (
									<Alert className="rounded-md px-3 py-2">
										<TriangleAlert />
										<AlertTitle className="text-xs">{t("toolsChangedTitle")}</AlertTitle>
										<AlertDescription className="text-xs">
											{t("toolsChanged", { tools: (connection.tools_changed ?? []).join(", ") })}{" "}
											<Link href={CONNECTIONS_SETTINGS_PATH}>{t("review")}</Link>
										</AlertDescription>
									</Alert>
								) : null}
							</div>
						);
					})}
					{atLimit ? <div className="px-2 pt-1 text-xs text-muted-foreground">{t("limit", { count: MAX_CHAT_CONNECTIONS })}</div> : null}
					<div className="px-2 pt-1">
						<Link href={CONNECTIONS_SETTINGS_PATH} className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
							{t("manage")}
						</Link>
					</div>
				</div>
			)}
		</div>
	);
}

function formatArguments(call: { inputText?: string; input?: unknown }): string {
	const raw = call.inputText ?? (call.input === undefined ? "" : JSON.stringify(call.input));
	try {
		return JSON.stringify(JSON.parse(raw || "{}"), null, 2);
	} catch {
		return raw;
	}
}

/**
 * The approval card under an assistant message whose reply stopped at calls
 * needing approval: each call with its arguments, Approve and Deny, and
 * "always allow this tool in this chat". The answer goes back once every call
 * has one.
 */
export function McpApprovalCard({ messageId }: { messageId: string }) {
	const t = useTranslations("Product.chatRooms.connections");
	const calls = usePendingMcpApproval(messageId);
	const state = useChatConnections();
	const [answers, setAnswers] = useState<Record<string, McpApprovalDecision>>({});
	const [always, setAlways] = useState<Record<string, boolean>>({});
	if (!calls || calls.length === 0) return null;
	const handles = state?.connections.map((connection) => connection.handle) ?? [];

	const decide = (callId: string, approve: boolean) => {
		const next = { ...answers, [callId]: { callId, approve, always: approve && always[callId] === true } };
		setAnswers(next);
		if (calls.every((call) => next[call.id])) {
			answerMcpApproval(messageId, calls.map((call) => next[call.id]!));
			setAnswers({});
			setAlways({});
		}
	};

	return (
		<div className="not-prose grid gap-2 py-1" data-testid="mcp-approval-card">
			{calls.map((call) => {
				const parsed = parseMcpToolName(call.name, handles);
				const connection = parsed ? state?.connections.find((entry) => entry.handle === parsed.handle) : undefined;
				const service = connection?.display_name ?? parsed?.handle ?? call.name;
				const tool = humanizeToolName(parsed?.tool ?? call.name);
				const answered = answers[call.id];
				const args = formatArguments(call);
				return (
					<Alert key={call.id} className="rounded-md">
						<ShieldQuestion />
						<AlertTitle className="flex items-center gap-1.5">
							<ConnectionIcon serverUrl={connection?.server_url} name={connection?.display_name ?? parsed?.handle} />
							<span>{t("approvalTitle", { service, tool })}</span>
						</AlertTitle>
						<AlertDescription className="grid gap-2">
							<span>{t("approvalDescription", { service })}</span>
							{args && args !== "{}" ? (
								<div className="grid gap-1">
									<span className="text-[11px] text-muted-foreground">{t("arguments")}</span>
									<pre className="max-h-48 overflow-auto rounded-md bg-muted/70 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-foreground">{args}</pre>
								</div>
							) : null}
							{answered ? (
								<span className="text-xs">{answered.approve ? t("approved") : t("declined")}</span>
							) : (
								<div className="flex flex-wrap items-center gap-2">
									<Button type="button" size="sm" className="rounded-md" onClick={() => decide(call.id, true)}>
										{t("approve")}
									</Button>
									<Button type="button" size="sm" variant="outline" className="rounded-md" onClick={() => decide(call.id, false)}>
										{t("deny")}
									</Button>
									<label className="flex items-center gap-2 text-xs text-muted-foreground">
										<Checkbox
											checked={always[call.id] === true}
											onCheckedChange={(value) => setAlways((current) => ({ ...current, [call.id]: value === true }))}
										/>
										{t("alwaysAllow")}
									</label>
								</div>
							)}
						</AlertDescription>
					</Alert>
				);
			})}
		</div>
	);
}
