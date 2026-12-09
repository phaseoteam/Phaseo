import type { ChatConnection, ChatConnectionStatus } from "@phaseo/app-kit/mcp-chat";
import { request } from "./http";

/** The person's connections (Settings > Connections on phaseo.app), as Chat reads them. */
export type ChatConnectionsList = {
  /** Connections are on for this person: the mcp_connections gate, decided by web-api (and false without the encryption key). */
  enabled: boolean;
  /** The same answer, reported with `?for=chat`. Chat needs both. */
  chatEnabled: boolean;
  connections: ChatConnection[];
};

const STATUSES: ChatConnectionStatus[] = ["active", "needs_reauth", "revoked"];

function toConnection(value: unknown): ChatConnection | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.handle !== "string") return null;
  const status = STATUSES.includes(row.status as ChatConnectionStatus) ? row.status as ChatConnectionStatus : "revoked";
  const changed = Array.isArray(row.tools_changed) ? row.tools_changed.filter((tool): tool is string => typeof tool === "string") : null;
  return {
    id: row.id,
    handle: row.handle,
    display_name: typeof row.display_name === "string" && row.display_name.trim() ? row.display_name : row.handle,
    server_url: typeof row.server_url === "string" ? row.server_url : "",
    status,
    tools_changed: changed,
  };
}

/** Reads the list with `for=chat`, which also asks web-api whether the mcp_connections gate passes for this person. */
export async function getChatConnections(workspaceId: string): Promise<ChatConnectionsList> {
  const raw = await request<Record<string, unknown>>("/api/account/settings/connections", { auth: true, query: { workspaceId, for: "chat" } });
  const connections = Array.isArray(raw?.connections) ? raw.connections.map(toConnection).filter((row): row is ChatConnection => row !== null) : [];
  return { enabled: raw?.enabled === true, chatEnabled: raw?.chatEnabled === true, connections };
}
