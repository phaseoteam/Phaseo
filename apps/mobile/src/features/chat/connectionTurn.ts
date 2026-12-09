/**
 * One answer that may use the chat's connections. Turns with connections go to the Responses route, because
 * approval before a tool runs is a Responses round trip: the gateway hands a call that needs approval back as a
 * `function_call` with no result, the approval card asks the person, and the next request answers it with an
 * `mcp_approval_response`. The rest of the reply streams into the same answer, for up to MAX_APPROVAL_ROUNDS
 * exchanges. The rules are shared with the website (@phaseo/app-kit/mcp-chat); streaming and asking are passed in.
 */
import {
  applyAlwaysAllow,
  buildMcpConnectionTools,
  buildMcpContinuationInput,
  pendingMcpApprovals,
  replaceMcpTools,
  usableHandles,
  type ChatMcpSettings,
  type McpApprovalDecision,
  type McpReplyRound,
  type McpToolCallLike,
} from "@phaseo/app-kit/mcp-chat";
import type { ChatConnectionsList } from "@/lib/api/connections";
import type { ChatToolCall, ResponsesBody, ResponsesHandlers, ResponsesResult } from "./responses";
import type { StreamUsage } from "./stream";

/** Approval exchanges one answer may go through before it stops asking (the website's limit). */
export const MAX_APPROVAL_ROUNDS = 8;

/** The connections an answer uses: the usable handles and the chat's saved choices. */
export type McpTurnPlan = { handles: string[]; settings?: ChatMcpSettings };

/** Whether Chat offers Connections: the deployment runs them and the mcp_connections gate passes. */
export const connectionsAvailable = (list: ChatConnectionsList | null | undefined) => Boolean(list?.enabled && list.chatEnabled);

/** The connections for an answer, or null when it sends without them (Connections off, or none usable ticked). */
export function planMcpTurn(list: ChatConnectionsList | null | undefined, settings: ChatMcpSettings | undefined): McpTurnPlan | null {
  if (!list || !connectionsAvailable(list)) return null;
  const handles = usableHandles(settings, list.connections);
  return handles.length ? { handles, ...(settings ? { settings } : {}) } : null;
}

/** Which web-api chat route an answer goes to: Responses ("text") with connections, chat completions without. */
export const chatRouteFor = (plan: McpTurnPlan | null) => (plan && plan.handles.length ? "text" : "chat-completions");

/** The connections as the request's tools. */
export const mcpToolsFor = (plan: McpTurnPlan) => buildMcpConnectionTools(plan.handles, plan.settings);

function costOf(usage: StreamUsage | undefined) {
  if (typeof usage?.cost === "number") return usage.cost;
  const total = usage?.pricing && typeof usage.pricing === "object" ? (usage.pricing as Record<string, unknown>).total_usd_str : undefined;
  const parsed = typeof total === "string" ? Number(total) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Usage across an answer's requests: tokens and cost added up. */
export function addUsage(total: StreamUsage | undefined, next: StreamUsage | undefined): StreamUsage | undefined {
  if (!next) return total;
  if (!total) return { prompt_tokens: next.prompt_tokens, completion_tokens: next.completion_tokens, cost: costOf(next) };
  const add = (a: number | undefined, b: number | undefined) => (a == null && b == null ? undefined : (a ?? 0) + (b ?? 0));
  return { prompt_tokens: add(total.prompt_tokens, next.prompt_tokens), completion_tokens: add(total.completion_tokens, next.completion_tokens), cost: add(costOf(total), costOf(next)) };
}

export class ApprovalStoppedError extends Error {
  constructor() {
    super("Stopped while waiting for approval.");
  }
}

export type ConnectionTurnArgs = {
  messageId: string;
  body: ResponsesBody;
  plan: McpTurnPlan;
  signal: AbortSignal;
  stream(body: ResponsesBody, handlers: ResponsesHandlers): Promise<ResponsesResult>;
  requestApproval(messageId: string, calls: McpToolCallLike[], signal: AbortSignal): Promise<McpApprovalDecision[]>;
  /** "Always allow" changed the chat's choices; save them. */
  onSettingsChange(settings: ChatMcpSettings): void;
  /** While the answer waits for the person. */
  onWaiting?(waiting: boolean): void;
  maxRounds?: number;
} & ResponsesHandlers;

/** Streams an answer with connections, asking for approval whenever the gateway hands calls back. */
export async function runConnectionTurn(args: ConnectionTurnArgs): Promise<ResponsesResult> {
  const maxRounds = args.maxRounds ?? MAX_APPROVAL_ROUNDS;
  const calls = new Map<string, ChatToolCall>();
  const rounds: McpReplyRound[] = [];
  const decisions = new Map<string, McpApprovalDecision>();
  const seen = new Set<string>();
  let settings = args.plan.settings;
  let body = args.body;
  let text = "";
  let reasoning = "";
  let usage: StreamUsage | undefined;
  const publish = () => args.onToolCalls?.([...calls.values()]);

  for (let round = 0; ; round += 1) {
    let roundText = "";
    const result = await args.stream(body, {
      onText: (delta) => {
        // Each reply of the exchange starts a new paragraph of the same answer.
        if (!roundText && text) { text += "\n\n"; args.onText("\n\n"); }
        roundText += delta;
        text += delta;
        args.onText(delta);
      },
      onReasoning: (delta) => { reasoning += delta; args.onReasoning?.(delta); },
      onToolCalls: (list) => { for (const call of list) calls.set(call.id, call); publish(); },
    });
    usage = addUsage(usage, result.usage);
    for (const call of result.toolCalls) calls.set(call.id, call);
    publish();
    const callIds = result.toolCalls.map((call) => call.id).filter((id) => !seen.has(id));
    for (const id of callIds) seen.add(id);
    rounds.push({ text: roundText, callIds });

    const waiting = pendingMcpApprovals([...calls.values()], args.plan.handles).filter((call) => !decisions.has(call.id));
    if (!waiting.length || round + 1 >= maxRounds) break;

    args.onWaiting?.(true);
    const answers = await args.requestApproval(args.messageId, waiting, args.signal);
    args.onWaiting?.(false);
    if (args.signal.aborted) throw new ApprovalStoppedError();
    for (const answer of answers) decisions.set(answer.callId, answer);
    const next = applyAlwaysAllow(settings, waiting, answers, args.plan.handles);
    if (next && next !== settings) {
      settings = next;
      args.onSettingsChange(next);
    }
    for (const call of waiting) {
      const current = calls.get(call.id);
      if (current && decisions.get(call.id)?.approve) calls.set(call.id, { ...current, status: "running" });
    }
    publish();
    body = {
      ...args.body,
      input: buildMcpContinuationInput(args.body.input, rounds, calls, decisions),
      tools: replaceMcpTools(args.body.tools, buildMcpConnectionTools(args.plan.handles, settings)),
    };
  }
  return { text, reasoning, usage, toolCalls: [...calls.values()] };
}
