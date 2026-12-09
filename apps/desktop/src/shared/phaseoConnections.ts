// Connections in Phaseo Chat: the person's connected MCP servers (Settings > Connections on the web), picked per chat
// and run by the gateway as `phaseo:mcp` tools. The request and approval rules are shared with the web app
// (@phaseo/app-kit/mcp-connections); this file holds what the desktop app adds: the key's scope, the saved choice and
// the composer's rows.
import { isValidConnectionHandle, MAX_CHAT_CONNECTIONS, type ChatConnection, type ChatMcpSettings } from "@phaseo/app-kit/mcp-connections";
import type { Account, Task } from "./workspace";

export type { ChatConnection, ChatMcpSettings } from "@phaseo/app-kit/mcp-connections";

/** The scope a desktop key needs before the gateway lets its requests use the person's connections. */
export const CONNECTIONS_USE_SCOPE = "connections:use";
/** Where people add and manage connections: the web app's Settings > Connections. */
export const CONNECTIONS_SETTINGS_URL = "https://phaseo.app/settings/connections";

/** What the composer needs: whether Connections are on for this person, the list, and whether the key may use them. */
export type PhaseoConnectionsState = {
	/** Connections are on for this person: web-api's answer to the mcp_connections gate. Off hides everything. */
	enabled: boolean;
	connections: ChatConnection[];
	/** The account's key carries connections:use. When it doesn't, turning one on asks the person to sign in again. */
	scopeGranted: boolean;
};

/** Whether a Phaseo account's key can use connections. A key issued before the app kept its scopes can't. */
export function accountCanUseConnections(account: Pick<Account, "harness" | "phaseoScopes"> | undefined) {
	return account?.harness === "phaseo" && (account.phaseoScopes ?? []).includes(CONNECTIONS_USE_SCOPE);
}

/** Whether a chat can use connections at all: Phaseo Chat (not Code or Plan) with a Phaseo account. */
export function chatSupportsConnections(task: Pick<Task, "harness" | "mode">) {
	return task.harness === "phaseo" && task.mode === "chat";
}

/** A saved choice from the renderer, checked before it is kept. */
export function validatePhaseoConnections(value: unknown): ChatMcpSettings {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid connections.");
	const { handles, alwaysAllow } = value as Record<string, unknown>;
	if (!Array.isArray(handles) || handles.length > MAX_CHAT_CONNECTIONS || handles.some(handle => !isValidConnectionHandle(handle)) || new Set(handles).size !== handles.length) throw new Error("Invalid connections.");
	if (alwaysAllow === undefined) return { handles: [...handles] };
	if (!alwaysAllow || typeof alwaysAllow !== "object" || Array.isArray(alwaysAllow)) throw new Error("Invalid connections.");
	const entries = Object.entries(alwaysAllow as Record<string, unknown>);
	if (entries.length > MAX_CHAT_CONNECTIONS || entries.some(([handle, tools]) => !isValidConnectionHandle(handle) || !Array.isArray(tools) || tools.length > 128 || tools.some(tool => typeof tool !== "string" || !tool || tool.length > 128 || [...tool].some(character => character.charCodeAt(0) < 32)))) throw new Error("Invalid connections.");
	return entries.length ? { handles: [...handles], alwaysAllow: Object.fromEntries(entries.map(([handle, tools]) => [handle, [...new Set(tools as string[])]])) } : { handles: [...handles] };
}

export type ConnectionRow = {
	connection: ChatConnection;
	checked: boolean;
	/** Why the box can't be ticked: the connection needs a new sign-in on the web, or the chat has five already. */
	disabled?: "needs_reauth" | "limit";
	/** The tools the server changed since the person last reviewed them. */
	toolsChanged: string[];
};

/** The composer's rows: each connection with its box, in the list's order. */
export function connectionRows(connections: ChatConnection[], settings: ChatMcpSettings | undefined): ConnectionRow[] {
	const saved = new Set(settings?.handles ?? []);
	const usable = connections.filter(connection => connection.status === "active");
	const atLimit = usable.filter(connection => saved.has(connection.handle)).length >= MAX_CHAT_CONNECTIONS;
	return connections.map(connection => {
		const active = connection.status === "active", checked = active && saved.has(connection.handle);
		return {
			connection, checked,
			...(!active ? { disabled: "needs_reauth" as const } : !checked && atLimit ? { disabled: "limit" as const } : {}),
			toolsChanged: active ? connection.tools_changed ?? [] : [],
		};
	});
}

/**
 * What ticking a box does: turning the first connection on with a key that lacks connections:use asks the person to
 * sign in again instead of saving a choice the gateway would refuse. Turning one off never asks.
 */
export function connectionToggle(state: Pick<PhaseoConnectionsState, "scopeGranted">, on: boolean): "save" | "sign-in" {
	return on && !state.scopeGranted ? "sign-in" : "save";
}

/** A connections list from the web API, kept to what Chat reads. */
export function parseConnectionsResponse(body: unknown): Omit<PhaseoConnectionsState, "scopeGranted"> {
	const record = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
	if (record.enabled !== true || !Array.isArray(record.connections)) return { enabled: false, connections: [] };
	const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max ? value : undefined;
	const connections = record.connections.slice(0, 100).flatMap((raw): ChatConnection[] => {
		const row = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
		const id = text(row.id, 100), handle = row.handle, name = text(row.display_name, 200), url = text(row.server_url, 2048);
		const status = row.status === "active" || row.status === "needs_reauth" || row.status === "revoked" ? row.status : undefined;
		if (!id || !isValidConnectionHandle(handle) || !url || !status) return [];
		const changed = Array.isArray(row.tools_changed) ? row.tools_changed.filter((tool): tool is string => typeof tool === "string" && tool.length <= 128).slice(0, 50) : [];
		return [{ id, handle, display_name: name || handle, server_url: url, status, ...(changed.length ? { tools_changed: changed } : {}) }];
	});
	return { enabled: true, connections };
}

/**
 * Names a service's logo might have, from its server's address: `mcp.linear.app` gives "linear", then "app". Words
 * every server uses (mcp, api, www) are skipped.
 */
export function connectionLogoCandidates(serverUrl: string | null | undefined): string[] {
	if (!serverUrl) return [];
	let host: string;
	try { host = new URL(serverUrl).hostname.toLowerCase(); } catch { return []; }
	const labels = host.split(".").filter(label => label && !["mcp", "api", "www", "server", "remote"].includes(label));
	// The last label is the top-level domain, which is never the service.
	return [...new Set(labels.slice(0, -1).reverse())];
}
