// Connections in Chat on the phone, like the website's components/(chat)/connections/ChatConnections.tsx: the
// composer's Connections sheet, a tool row for each call, and the approval card for calls the gateway handed back.
// The rules are shared with the website (@phaseo/app-kit/mcp-chat).
import {
  connectionLogoId,
  describeMcpToolCall,
  humanizeToolName,
  MAX_CHAT_CONNECTIONS,
  parseMcpToolName,
  toggleChatConnection,
  usableHandles,
  type ChatConnection,
  type McpApprovalDecision,
  type McpToolCallLike,
  type McpToolCallState,
} from "@phaseo/app-kit/mcp-chat";
import * as WebBrowser from "expo-web-browser";
import { Check, ChevronDown, ChevronRight, Plug, ShieldQuestion } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { Logo } from "@/components/Logo";
import { Button, Callout, CALLOUT_TONES, HorizontalScroll, Icon, Sheet, Text, useToneColor } from "@/components/ui";
import { cn } from "@/lib/cn";
import { WEB_ORIGIN } from "@/lib/config";
import { haptic } from "@/lib/haptics";
import { CONNECTIONS_SETTINGS_PATH, draftMcpStore, saveMcpSettings, useChatConnections } from "./connections";
import { answerMcpApproval, usePendingMcpApproval } from "./mcpApprovals";
import { useChat } from "./state";

/** Opens Settings > Connections on phaseo.app, where services are connected and reviewed. */
export const openConnectionsSettings = () => void WebBrowser.openBrowserAsync(`${WEB_ORIGIN}${CONNECTIONS_SETTINGS_PATH}`);

/** A connection's service logo, kept apart from its name. A plug when the service has no logo. */
export function ConnectionIcon({ serverUrl, size = 16 }: { serverUrl: string | null | undefined; size?: number }) {
  const id = connectionLogoId(serverUrl);
  return id ? <Logo id={id} size={size} bare /> : <Icon icon={Plug} tone="muted" size={size - 2} />;
}

function Checkbox({ checked, disabled }: { checked: boolean; disabled?: boolean }) {
  return (
    <View className={cn("h-5 w-5 items-center justify-center rounded-[4px] border", checked ? "border-primary bg-primary" : "border-border bg-background", disabled && "opacity-50")}>
      {checked ? <Icon icon={Check} tone="primary-foreground" size={13} strokeWidth={2.5} /> : null}
    </View>
  );
}

/** The chat's saved connections (or the new chat's), kept current as they change. */
function useMcpSettings(chatId: string | null) {
  const { chat } = useChat(chatId);
  const draft = draftMcpStore.use();
  return chatId ? chat?.mcpSettings : draft;
}

/** How many of the chat's ticked connections are usable, for the composer menu. Null while Connections are off. */
export function useChatConnectionCount(chatId: string | null, workspaceId: string | null): number | null {
  const settings = useMcpSettings(chatId);
  const { data, available } = useChatConnections(workspaceId);
  return available ? usableHandles(settings, data?.connections ?? []).length : null;
}

/** The composer's Connections sheet: tick the connections this chat may use, up to five. */
export function ConnectionsSheet({ open, onClose, chatId, workspaceId }: { open: boolean; onClose(): void; chatId: string | null; workspaceId: string | null }) {
  const settings = useMcpSettings(chatId);
  const { data, isLoading, isError } = useChatConnections(workspaceId);
  const connections = data?.connections ?? [];
  const ticked = new Set(settings?.handles ?? []);
  const atLimit = usableHandles(settings, connections).length >= MAX_CHAT_CONNECTIONS;
  const toggle = (connection: ChatConnection, on: boolean) => {
    haptic("selection");
    saveMcpSettings(chatId, toggleChatConnection(settings, connection.handle, on));
  };
  return (
    <Sheet open={open} onClose={onClose}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-1 px-4 pb-2 pt-2">
        <Text variant="heading">Connections</Text>
        <Text variant="muted" className="mb-2">Pick the services this chat may use.</Text>
        {isLoading ? (
          <Text variant="muted" className="py-6 text-center">Loading your connections…</Text>
        ) : isError ? (
          <Text variant="muted" className="py-6 text-center">{"Couldn't load your connections."}</Text>
        ) : connections.length === 0 ? (
          <View className="items-center gap-3 py-6">
            <Text variant="muted" className="text-center">{"You haven't connected a service yet."}</Text>
            <Button label="Connect a service" variant="outline" size="sm" onPress={openConnectionsSettings} />
          </View>
        ) : (
          <View accessibilityLabel="Connections" className="gap-1">
            {connections.map((connection) => {
              const usable = connection.status === "active";
              const checked = usable && ticked.has(connection.handle);
              const disabled = !usable || (!checked && atLimit);
              const changed = connection.tools_changed ?? [];
              return (
                <View key={connection.id} className="gap-1">
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel={connection.display_name}
                    accessibilityState={{ checked, disabled }}
                    disabled={disabled}
                    onPress={() => toggle(connection, !checked)}
                    className={cn("min-h-12 flex-row items-center gap-3 rounded-md px-2 py-2", disabled ? "opacity-60" : "active:bg-accent")}
                  >
                    <ConnectionIcon serverUrl={connection.server_url} />
                    <Text variant="body" numberOfLines={1} className="min-w-0 flex-1">{connection.display_name}</Text>
                    <Text variant="mono" numberOfLines={1} className="max-w-[40%]">{connection.handle}</Text>
                    <Checkbox checked={checked} disabled={disabled} />
                  </Pressable>
                  {!usable ? <Text variant="caption" className="pl-9">Sign in again in Settings to use it.</Text> : null}
                  {usable && changed.length ? (
                    <Callout tone="warning" title="Its tools changed" className="rounded-md">
                      <Text variant="muted" className={CALLOUT_TONES.warning.description}>{`Changed: ${changed.join(", ")}.`}</Text>
                      <Pressable accessibilityRole="link" onPress={openConnectionsSettings} className="mt-1 self-start active:opacity-60">
                        <Text variant="label" className="text-link">Review in Settings</Text>
                      </Pressable>
                    </Callout>
                  ) : null}
                </View>
              );
            })}
            {atLimit ? <Text variant="caption" className="px-2 pt-1">{`A chat can use up to ${MAX_CHAT_CONNECTIONS} connections.`}</Text> : null}
            <Pressable accessibilityRole="link" onPress={openConnectionsSettings} className="mt-1 self-start rounded-md px-2 py-2 active:bg-accent">
              <Text variant="label" className="text-link">Manage connections</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </Sheet>
  );
}

const STATE_LABELS: Partial<Record<McpToolCallState, string>> = {
  running: "Running",
  waiting: "Waiting for approval",
  failed: "Failed",
  declined: "Denied",
  not_run: "Not run",
};

function pretty(value: unknown): string {
  let parsed = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { return value; }
  }
  try {
    const text = JSON.stringify(parsed, null, 2) ?? "";
    return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
  } catch {
    return String(value);
  }
}

function argumentsText(call: McpToolCallLike) {
  const text = pretty(call.inputText || (call.input === undefined ? "" : call.input));
  return text && text !== "{}" ? text : "";
}

function CodeBlock({ label, text }: { label: string; text: string }) {
  return (
    <View className="gap-1">
      <Text variant="caption">{label}</Text>
      <HorizontalScroll className="max-h-48 rounded-md bg-muted/70" contentContainerClassName="px-2.5 py-2">
        <Text variant="mono" selectable className="text-foreground">{text}</Text>
      </HorizontalScroll>
    </View>
  );
}

/** One connection's call in an answer: service and tool, a short detail from the result, and its state; tap for the details and result. */
function McpToolRow({ call, connections, waiting }: { call: McpToolCallLike; connections: ChatConnection[]; waiting: boolean }) {
  const [open, setOpen] = useState(false);
  const spinner = useToneColor("muted");
  const row = describeMcpToolCall(call, connections, { waiting });
  if (!row) return null;
  const state = STATE_LABELS[row.state];
  const args = argumentsText(call);
  const failed = row.state === "failed";
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[`${row.serviceName}: ${row.toolLabel}`, row.headline, state].filter(Boolean).join(", ")}
        onPress={() => setOpen(!open)}
        className="-ml-1 min-h-9 flex-row items-center gap-2 self-start rounded-md px-1 py-1.5 active:bg-accent"
      >
        <ConnectionIcon serverUrl={row.serverUrl} size={14} />
        <Text variant="small" numberOfLines={1} className="shrink font-semibold">{`${row.serviceName}: ${row.toolLabel}`}</Text>
        {row.headline ? <Text variant="caption" numberOfLines={1} className="shrink font-mono">{row.headline}</Text> : null}
        {row.state === "running" ? <ActivityIndicator size={10} color={spinner} /> : null}
        {state ? <Text variant="caption" className={cn(failed && "text-destructive")}>{state}</Text> : null}
        <Icon icon={open ? ChevronDown : ChevronRight} tone="muted" size={13} />
      </Pressable>
      {open ? (
        <View className="mb-1 ml-1 gap-2 border-l-2 border-border pl-3">
          {args ? <CodeBlock label="Details" text={args} /> : null}
          {row.result !== undefined && row.result !== null && row.result !== "" ? <CodeBlock label={failed ? "Error" : "Result"} text={pretty(row.result)} /> : call.errorText ? <CodeBlock label="Error" text={call.errorText} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** An answer's connection calls, in the order they were made, then the approval card while calls wait. */
export function McpToolCalls({ messageId, calls, workspaceId }: { messageId: string; calls: McpToolCallLike[]; workspaceId: string | null }) {
  const { data } = useChatConnections(workspaceId);
  const pending = usePendingMcpApproval(messageId);
  const connections = data?.connections ?? [];
  if (!calls.length && !pending?.length) return null;
  const waiting = new Set((pending ?? []).map((call) => call.id));
  return (
    <View className="mb-2">
      {calls.map((call) => <McpToolRow key={call.id} call={call} connections={connections} waiting={waiting.has(call.id)} />)}
      {pending?.length ? <McpApprovalCard messageId={messageId} calls={pending} connections={connections} /> : null}
    </View>
  );
}

/**
 * The approval card under an answer that stopped at calls needing approval: each call with its details, Approve
 * and Deny, and "Always allow this tool in this chat". The answer goes back once every call has one.
 */
export function McpApprovalCard({ messageId, calls, connections }: { messageId: string; calls: McpToolCallLike[]; connections: ChatConnection[] }) {
  const [answers, setAnswers] = useState<Record<string, McpApprovalDecision>>({});
  const [always, setAlways] = useState<Record<string, boolean>>({});
  const handles = connections.map((connection) => connection.handle);
  const decide = (callId: string, approve: boolean) => {
    haptic(approve ? "success" : "selection");
    const next = { ...answers, [callId]: { callId, approve, always: approve && always[callId] === true } };
    setAnswers(next);
    if (calls.every((call) => next[call.id])) {
      answerMcpApproval(messageId, calls.map((call) => next[call.id]!));
      setAnswers({});
      setAlways({});
    }
  };
  return (
    <View className="mt-1 gap-2">
      {calls.map((call) => {
        const parsed = parseMcpToolName(call.name, handles);
        const connection = parsed ? connections.find((entry) => entry.handle === parsed.handle) : undefined;
        const service = connection?.display_name ?? parsed?.handle ?? call.name;
        const tool = humanizeToolName(parsed?.tool ?? call.name);
        const answered = answers[call.id];
        const args = argumentsText(call);
        return (
          <Callout key={call.id} tone="info" icon={ShieldQuestion} role="alert" title={`Run ${tool} in ${service}?`} className="rounded-md">
            <View className="gap-2">
              <Text variant="muted" className={CALLOUT_TONES.info.description}>{`This tool can change data in ${service}. Check the details first.`}</Text>
              {args ? <CodeBlock label="Details" text={args} /> : null}
              {answered ? (
                <Text variant="label">{answered.approve ? "Approved" : "Denied"}</Text>
              ) : (
                <>
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Approve" size="sm" onPress={() => decide(call.id, true)} />
                    <Button label="Deny" size="sm" variant="outline" onPress={() => decide(call.id, false)} />
                  </View>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: always[call.id] === true }}
                    onPress={() => setAlways((current) => ({ ...current, [call.id]: !current[call.id] }))}
                    className="min-h-10 flex-row items-center gap-2 self-start rounded-md py-1 active:opacity-70"
                  >
                    <Checkbox checked={always[call.id] === true} />
                    <Text variant="muted" className="shrink">Always allow this tool in this chat</Text>
                  </Pressable>
                </>
              )}
            </View>
          </Callout>
        );
      })}
    </View>
  );
}
