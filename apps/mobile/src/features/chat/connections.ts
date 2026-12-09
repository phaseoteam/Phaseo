import type { ChatMcpSettings } from "@phaseo/app-kit/mcp-chat";
import { useQuery } from "@tanstack/react-query";
import { getChatConnections, type ChatConnectionsList } from "@/lib/api/connections";
import { createStore } from "@/lib/store";
import { queryClient } from "@/providers/QueryProvider";
import { connectionsAvailable } from "./connectionTurn";
import { getChat, updateChat } from "./db";
import { notifyChat } from "./state";

/** Where "Connect a service" and "Manage connections" go: Settings > Connections on phaseo.app. */
export const CONNECTIONS_SETTINGS_PATH = "/settings/connections";

const STALE_MS = 60_000;
const connectionsKey = (workspaceId: string | null) => ["chat-connections", workspaceId] as const;

/** The person's connections and whether Chat offers them, for the composer and the answers' rows. */
export function useChatConnections(workspaceId: string | null) {
  const query = useQuery({
    queryKey: connectionsKey(workspaceId),
    queryFn: () => getChatConnections(workspaceId!),
    enabled: Boolean(workspaceId),
    staleTime: STALE_MS,
    retry: 1,
  });
  return { ...query, available: connectionsAvailable(query.data) };
}

/** The same list for an answer about to start: cached for a minute, null when it can't be read (the answer sends without connections). */
export async function loadChatConnections(workspaceId: string | null): Promise<ChatConnectionsList | null> {
  if (!workspaceId) return null;
  try {
    return await queryClient.fetchQuery({ queryKey: connectionsKey(workspaceId), queryFn: () => getChatConnections(workspaceId), staleTime: STALE_MS });
  } catch {
    return null;
  }
}

/** Connections picked for a new chat before its first message; they move into the chat when it starts. */
export const draftMcpStore = createStore<ChatMcpSettings | undefined>(undefined);

export function mcpSettingsFor(chatId: string | null): ChatMcpSettings | undefined {
  return chatId ? getChat(chatId)?.mcpSettings : draftMcpStore.get();
}

/** Saves a chat's connections (or the new chat's). */
export function saveMcpSettings(chatId: string | null, settings: ChatMcpSettings) {
  const next = settings.handles.length || settings.alwaysAllow ? settings : undefined;
  if (!chatId) {
    draftMcpStore.set(next);
    return;
  }
  updateChat(chatId, { mcpSettings: next ?? null });
  notifyChat(chatId);
}
