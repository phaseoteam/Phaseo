import { act } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";

// The UI kit pulls in styling and a Text renderer this Jest preset can't load, so host elements stand in.
jest.mock("@/components/ui", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const host = (name: string) => ({ children, ...props }: { children?: React.ReactNode }) => createElement(name, props, children);
  return {
    Icon: () => null,
    Text: host("Text"),
    HorizontalScroll: host("HorizontalScroll"),
    Sheet: ({ open, children }: { open: boolean; children?: React.ReactNode }) => (open ? createElement("Sheet", null, children) : null),
    Callout: ({ title, children }: { title?: string; children?: React.ReactNode }) => createElement("Callout", { title }, children),
    Button: ({ label, onPress }: { label: string; onPress(): void }) => createElement("Button", { label, onPress, accessibilityRole: "button" }),
    CALLOUT_TONES: { warning: { description: "" }, info: { description: "" } },
    useToneColor: () => "#888",
  };
});
// React Native's ScrollView pulls in a renderer module this preset can't resolve; a host element stands in.
jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const ScrollView = ({ children }: { children?: React.ReactNode }) => createElement("ScrollView", null, children);
  return new Proxy(actual, { get: (target, key) => (key === "ScrollView" ? ScrollView : target[key as string]) });
});
jest.mock("@/components/Logo", () => ({ Logo: ({ id }: { id: string }) => jest.requireActual<typeof import("react")>("react").createElement("Logo", { id }) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
jest.mock("@/lib/haptics", () => ({ haptic: jest.fn() }));
jest.mock("@/lib/config", () => ({ WEB_ORIGIN: "https://phaseo.app" }));

const mockList = { current: { data: undefined as unknown, isLoading: false, isError: false, available: true } };
const mockSave = jest.fn();
const mockDraft = { current: undefined as unknown };
jest.mock("./connections", () => ({
  CONNECTIONS_SETTINGS_PATH: "/settings/connections",
  useChatConnections: () => mockList.current,
  saveMcpSettings: (...args: unknown[]) => mockSave(...args),
  draftMcpStore: { use: () => mockDraft.current },
}));
jest.mock("./state", () => ({ useChat: () => ({ chat: null }) }));

/* eslint-disable import/first */
import * as WebBrowser from "expo-web-browser";
import { ConnectionsSheet, McpToolCalls } from "./ChatConnections";
import { getPendingMcpApproval, requestMcpApproval } from "./mcpApprovals";
/* eslint-enable import/first */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  root = createRoot();
  mockSave.mockClear();
  mockDraft.current = undefined;
});
afterEach(() => act(() => root.unmount()));

const render = (element: React.ReactElement) => act(() => root.render(element));
const texts = () => root.container.queryAll((node) => typeof node.props.children === "string").map((node) => node.props.children as string);
const find = (predicate: (node: TestInstance) => boolean) => {
  const [found] = root.container.queryAll(predicate);
  if (!found) throw new Error("Not rendered");
  return found;
};
const byLabel = (label: string) => find((node) => node.props.accessibilityLabel === label && typeof node.props.onClick === "function");
/** A tap as screen readers and keyboards send it (Pressability's onClick), as switch.test.tsx does. */
const tap = (node: TestInstance) => act(() => node.props.onClick({ nativeEvent: {}, currentTarget: node, target: node, stopPropagation() {} }));
const button = (label: string) => find((node) => node.props.label === label);

const connections = [
  { id: "1", handle: "linear", display_name: "Linear", server_url: "https://mcp.linear.app/mcp", status: "active", tools_changed: ["create_issue"] },
  { id: "2", handle: "notion", display_name: "Notion", server_url: "https://mcp.notion.com/mcp", status: "needs_reauth" },
  { id: "3", handle: "wiki", display_name: "Team wiki", server_url: "https://wiki.example/mcp", status: "active" },
];

describe("the Connections sheet", () => {
  it("lists each connection with its logo, name and handle, ticks one, and disables those that need signing in again", async () => {
    mockList.current = { data: { enabled: true, chatEnabled: true, connections }, isLoading: false, isError: false, available: true };
    await render(<ConnectionsSheet open onClose={() => {}} chatId={null} workspaceId="w1" />);
    expect(texts()).toEqual(expect.arrayContaining(["Linear", "linear", "Notion", "Team wiki", "wiki", "Sign in again in Settings to use it.", "Changed: create_issue.", "Manage connections"]));
    expect(root.container.queryAll((node) => node.props.id === "linear")).not.toHaveLength(0);
    expect(byLabel("Notion").props.accessibilityState).toEqual({ checked: false, disabled: true });
    await tap(byLabel("Linear"));
    expect(mockSave).toHaveBeenCalledWith(null, { handles: ["linear"] });
  });

  it("offers Connect a service when nothing is connected, opening Settings on phaseo.app", async () => {
    mockList.current = { data: { enabled: true, chatEnabled: true, connections: [] }, isLoading: false, isError: false, available: true };
    await render(<ConnectionsSheet open onClose={() => {}} chatId="c1" workspaceId="w1" />);
    expect(texts()).toContain("You haven't connected a service yet.");
    await act(() => button("Connect a service").props.onPress());
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith("https://phaseo.app/settings/connections");
  });
});

describe("an answer's connection calls", () => {
  beforeEach(() => {
    mockList.current = { data: { enabled: true, chatEnabled: true, connections }, isLoading: false, isError: false, available: true };
  });

  it("shows each call as service and tool with its result's headline, expanding to the details and result", async () => {
    const calls = [{ id: "c1", name: "linear__create_issue", inputText: "{\"title\":\"Bug\"}", output: JSON.stringify({ status: "ok", server: "linear", tool: "create_issue", content: JSON.stringify({ identifier: "PHA-812" }) }), status: "completed" }];
    await render(<McpToolCalls messageId="m-row" calls={calls} workspaceId="w1" />);
    expect(texts()).toEqual(expect.arrayContaining(["Linear: Create issue", "PHA-812"]));
    await tap(byLabel("Linear: Create issue, PHA-812"));
    expect(texts()).toEqual(expect.arrayContaining(["Details", "Result"]));
  });

  it("asks before a handed-back call runs, and sends Approve with Always allow once every call has an answer", async () => {
    const call = { id: "c2", name: "linear__create_issue", inputText: "{\"title\":\"Bug\"}", status: "completed" };
    let decisions: unknown = null;
    void requestMcpApproval("m-card", [call]).then((value) => { decisions = value; });
    await render(<McpToolCalls messageId="m-card" calls={[call]} workspaceId="w1" />);
    expect(texts()).toEqual(expect.arrayContaining(["Waiting for approval", "This tool can change data in Linear. Check the details first."]));
    expect(find((node) => node.props.title === "Run Create issue in Linear?")).toBeTruthy();
    await tap(find((node) => node.props.accessibilityRole === "checkbox" && typeof node.props.onClick === "function"));
    await act(async () => { button("Approve").props.onPress(); });
    expect(decisions).toEqual([{ callId: "c2", approve: true, always: true }]);
    expect(getPendingMcpApproval("m-card")).toBeNull();
  });
});
