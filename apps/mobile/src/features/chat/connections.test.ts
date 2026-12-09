import { toggleChatConnection } from "@phaseo/app-kit/mcp-chat";

const mockChats: Record<string, { mcpSettings?: unknown }> = {};
const mockUpdateChat = jest.fn((id: string, patch: { mcpSettings?: unknown }) => { mockChats[id] = { mcpSettings: patch.mcpSettings ?? undefined }; });
const mockFetchQuery = jest.fn();
jest.mock("./db", () => ({ getChat: (id: string) => mockChats[id] ?? null, updateChat: (id: string, patch: { mcpSettings?: unknown }) => mockUpdateChat(id, patch) }));
jest.mock("./state", () => ({ notifyChat: jest.fn() }));
jest.mock("@/providers/QueryProvider", () => ({ queryClient: { fetchQuery: (options: unknown) => mockFetchQuery(options) } }));
jest.mock("@/lib/api/connections", () => ({ getChatConnections: jest.fn() }));

// eslint-disable-next-line import/first
import { draftMcpStore, loadChatConnections, mcpSettingsFor, saveMcpSettings } from "./connections";

beforeEach(() => {
  draftMcpStore.set(undefined);
  mockUpdateChat.mockClear();
  for (const key of Object.keys(mockChats)) delete mockChats[key];
});

describe("the composer's connections", () => {
  test("a new chat holds its ticks in the draft until it starts", () => {
    saveMcpSettings(null, toggleChatConnection(mcpSettingsFor(null), "linear", true));
    saveMcpSettings(null, toggleChatConnection(mcpSettingsFor(null), "notion", true));
    expect(mcpSettingsFor(null)).toEqual({ handles: ["linear", "notion"] });
    expect(mockUpdateChat).not.toHaveBeenCalled();
    saveMcpSettings(null, toggleChatConnection(mcpSettingsFor(null), "linear", false));
    saveMcpSettings(null, toggleChatConnection(mcpSettingsFor(null), "notion", false));
    expect(mcpSettingsFor(null)).toBeUndefined();
  });

  test("a chat saves its own ticks, and unticking drops that connection's always-allowed tools", () => {
    mockChats.a = { mcpSettings: { handles: ["linear"], alwaysAllow: { linear: ["create_issue"] } } };
    mockChats.b = {};
    saveMcpSettings("a", toggleChatConnection(mcpSettingsFor("a"), "linear", false));
    expect(mockUpdateChat).toHaveBeenLastCalledWith("a", { mcpSettings: null });
    saveMcpSettings("b", toggleChatConnection(mcpSettingsFor("b"), "notion", true));
    expect(mockUpdateChat).toHaveBeenLastCalledWith("b", { mcpSettings: { handles: ["notion"] } });
    // Other chats and the draft are untouched.
    expect(mcpSettingsFor("a")).toBeUndefined();
    expect(mcpSettingsFor(null)).toBeUndefined();
  });

  test("stops at five connections", () => {
    let settings = mcpSettingsFor(null);
    for (const handle of ["a", "b", "c", "d", "e", "f"]) settings = toggleChatConnection(settings, handle, true);
    saveMcpSettings(null, settings!);
    expect(mcpSettingsFor(null)?.handles).toHaveLength(5);
  });

  test("an answer sends without connections when the list can't be read", async () => {
    mockFetchQuery.mockRejectedValueOnce(new Error("offline"));
    expect(await loadChatConnections("w1")).toBeNull();
    expect(await loadChatConnections(null)).toBeNull();
    mockFetchQuery.mockResolvedValueOnce({ enabled: true, chatEnabled: true, connections: [] });
    expect(await loadChatConnections("w1")).toEqual({ enabled: true, chatEnabled: true, connections: [] });
    expect(mockFetchQuery).toHaveBeenLastCalledWith(expect.objectContaining({ queryKey: ["chat-connections", "w1"] }));
  });
});
