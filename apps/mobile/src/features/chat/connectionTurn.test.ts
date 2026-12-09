import type { McpApprovalDecision, McpToolCallLike } from "@phaseo/app-kit/mcp-chat";
import type { ChatConnectionsList } from "@/lib/api/connections";
import { addUsage, ApprovalStoppedError, chatRouteFor, mcpToolsFor, planMcpTurn, runConnectionTurn, type McpTurnPlan } from "./connectionTurn";
import { buildResponsesBody, type ChatToolCall, type ResponsesBody, type ResponsesHandlers, type ResponsesResult } from "./responses";

const connection = (handle: string, status: "active" | "needs_reauth" = "active") => ({ id: handle, handle, display_name: handle, server_url: `https://${handle}.example/mcp`, status });
const list = (overrides: Partial<ChatConnectionsList> = {}): ChatConnectionsList => ({ enabled: true, chatEnabled: true, connections: [connection("linear"), connection("notion", "needs_reauth")], ...overrides });

describe("which route an answer takes", () => {
  test("connections send through Responses only when the gate and the deployment are on and a ticked one is usable", () => {
    const settings = { handles: ["linear", "notion"] };
    expect(planMcpTurn(list(), settings)).toEqual({ handles: ["linear"], settings });
    expect(chatRouteFor(planMcpTurn(list(), settings))).toBe("text");
    // The gate off, the hub off, nothing ticked, or only a connection that needs signing in again: chat completions as before.
    expect(planMcpTurn(list({ chatEnabled: false }), settings)).toBeNull();
    expect(planMcpTurn(list({ enabled: false }), settings)).toBeNull();
    expect(planMcpTurn(list(), undefined)).toBeNull();
    expect(planMcpTurn(list(), { handles: ["notion"] })).toBeNull();
    expect(planMcpTurn(null, settings)).toBeNull();
    expect(chatRouteFor(null)).toBe("chat-completions");
  });
});

describe("the Responses request", () => {
  test("sends each connection as a phaseo:mcp tool that asks before tools that aren't read-only", () => {
    const plan: McpTurnPlan = { handles: ["linear", "notion"], settings: { handles: ["linear", "notion"], alwaysAllow: { linear: ["list_issues"] } } };
    expect(mcpToolsFor(plan)).toEqual([
      { type: "phaseo:mcp", server: "linear", require_approval: { mode: "unless_read_only", never: { tool_names: ["list_issues"] } } },
      { type: "phaseo:mcp", server: "notion", require_approval: { mode: "unless_read_only" } },
    ]);
  });
});

const call = (id: string, name: string, extra: Partial<ChatToolCall> = {}): ChatToolCall => ({ id, name, inputText: "{\"title\":\"Bug\"}", status: "completed", ...extra });

/** A fake stream per request: each answers with its text, then its calls. */
function streams(replies: { text: string; calls?: ChatToolCall[]; usage?: Record<string, number> }[]) {
  const bodies: ResponsesBody[] = [];
  const stream = jest.fn(async (body: ResponsesBody, handlers: ResponsesHandlers): Promise<ResponsesResult> => {
    const reply = replies[bodies.length]!;
    bodies.push(body);
    if (reply.text) handlers.onText(reply.text);
    handlers.onToolCalls?.(reply.calls ?? []);
    return { text: reply.text, reasoning: "", usage: reply.usage, toolCalls: reply.calls ?? [] };
  });
  return { stream, bodies };
}

const plan: McpTurnPlan = { handles: ["linear"], settings: { handles: ["linear"] } };
const body = () => buildResponsesBody({ model: "openai/gpt-6.1", messages: [{ role: "user", content: "File a bug" }], tools: mcpToolsFor(plan) });

function run(replies: Parameters<typeof streams>[0], answer: (calls: McpToolCallLike[]) => McpApprovalDecision[], signal = new AbortController().signal) {
  const { stream, bodies } = streams(replies);
  const asked: McpToolCallLike[][] = [];
  const shown: string[] = [];
  const saved: unknown[] = [];
  const waiting: boolean[] = [];
  const result = runConnectionTurn({
    messageId: "m1",
    body: body(),
    plan,
    signal,
    stream,
    requestApproval: async (_id, calls) => { asked.push(calls); return answer(calls); },
    onSettingsChange: (settings) => saved.push(settings),
    onWaiting: (value) => waiting.push(value),
    onText: (text) => shown.push(text),
  });
  return { result, bodies, asked, shown, saved, waiting };
}

describe("approving a connection's call", () => {
  test("an answer whose calls all ran needs one request and no approval", async () => {
    const { result, bodies, asked } = run([{ text: "Here are your issues.", calls: [call("c1", "linear__list_issues", { output: "{\"status\":\"ok\"}" })] }], () => []);
    expect((await result).text).toBe("Here are your issues.");
    expect(bodies).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  test("a handed-back call waits for the card, then the answer goes back and the reply continues in the same answer", async () => {
    const handedBack = call("c1", "linear__create_issue");
    const { result, bodies, asked, shown, saved, waiting } = run([
      { text: "I'll file it.", calls: [handedBack], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.01 } },
      { text: "Filed PHA-812.", calls: [call("c1", "linear__create_issue", { output: "{\"status\":\"ok\",\"content\":\"{\\\"identifier\\\":\\\"PHA-812\\\"}\"}" })], usage: { prompt_tokens: 20, completion_tokens: 6, cost: 0.02 } },
    ], (calls) => calls.map((entry) => ({ callId: entry.id, approve: true, always: true })));
    const done = await result;
    expect(asked.map((calls) => calls.map((entry) => entry.id))).toEqual([["c1"]]);
    expect(waiting).toEqual([true, false]);
    // The continuation repeats the turn's text and call, then the person's answer.
    expect(bodies[1]!.input.slice(2)).toEqual([
      { role: "assistant", content: "I'll file it." },
      { type: "function_call", call_id: "c1", name: "linear__create_issue", arguments: "{\"title\":\"Bug\"}" },
      { type: "mcp_approval_response", approval_request_id: "c1", approve: true },
    ]);
    // "Always allow" is saved for the chat and sent from this request on.
    expect(saved).toEqual([{ handles: ["linear"], alwaysAllow: { linear: ["create_issue"] } }]);
    expect(bodies[1]!.tools).toEqual([{ type: "phaseo:mcp", server: "linear", require_approval: { mode: "unless_read_only", never: { tool_names: ["create_issue"] } } }]);
    expect(shown.join("")).toBe("I'll file it.\n\nFiled PHA-812.");
    expect(done.text).toBe("I'll file it.\n\nFiled PHA-812.");
    expect(done.toolCalls.map((entry) => [entry.id, Boolean(entry.output)])).toEqual([["c1", true]]);
    expect(done.usage).toEqual({ prompt_tokens: 30, completion_tokens: 11, cost: 0.03 });
  });

  test("a denied call goes back as denied and isn't asked about again", async () => {
    const { result, bodies, asked, saved } = run([
      { text: "", calls: [call("c1", "linear__delete_issue")] },
      { text: "Okay, I left it.", calls: [] },
    ], (calls) => calls.map((entry) => ({ callId: entry.id, approve: false, always: true })));
    await result;
    expect(asked).toHaveLength(1);
    expect(bodies[1]!.input.at(-1)).toEqual({ type: "mcp_approval_response", approval_request_id: "c1", approve: false });
    expect(saved).toEqual([]);
  });

  test("an earlier call's result goes back with it, so nothing runs twice", async () => {
    const { result, bodies } = run([
      { text: "", calls: [call("c0", "linear__list_issues", { output: "{\"status\":\"ok\"}" }), call("c1", "linear__create_issue")] },
      { text: "Done.", calls: [] },
    ], (calls) => calls.map((entry) => ({ callId: entry.id, approve: true })));
    await result;
    expect(bodies[1]!.input.slice(2)).toEqual([
      { type: "function_call", call_id: "c0", name: "linear__list_issues", arguments: "{\"title\":\"Bug\"}" },
      { type: "function_call", call_id: "c1", name: "linear__create_issue", arguments: "{\"title\":\"Bug\"}" },
      { type: "function_call_output", call_id: "c0", output: "{\"status\":\"ok\"}" },
      { type: "mcp_approval_response", approval_request_id: "c1", approve: true },
    ]);
  });

  test("Stop while the card waits ends the answer without sending the approval", async () => {
    const controller = new AbortController();
    const { result, bodies } = run([{ text: "", calls: [call("c1", "linear__create_issue")] }], (calls) => {
      controller.abort();
      return calls.map((entry) => ({ callId: entry.id, approve: false }));
    }, controller.signal);
    await expect(result).rejects.toBeInstanceOf(ApprovalStoppedError);
    expect(bodies).toHaveLength(1);
  });

  test("stops asking after the last allowed exchange", async () => {
    const replies = Array.from({ length: 3 }, (_, index) => ({ text: `step ${index}`, calls: [call(`c${index}`, "linear__create_issue")] }));
    const { stream } = streams(replies);
    const asked: number[] = [];
    await runConnectionTurn({ messageId: "m", body: body(), plan, signal: new AbortController().signal, stream, maxRounds: 3, requestApproval: async (_id, calls) => { asked.push(calls.length); return calls.map((entry) => ({ callId: entry.id, approve: true })); }, onSettingsChange: () => {}, onText: () => {} });
    expect(stream).toHaveBeenCalledTimes(3);
    expect(asked).toEqual([1, 1]);
  });

  test("usage adds up across requests, reading cost from the proxy's pricing too", () => {
    expect(addUsage(undefined, { prompt_tokens: 1, completion_tokens: 2, pricing: { total_usd_str: "0.5" } })).toEqual({ prompt_tokens: 1, completion_tokens: 2, cost: 0.5 });
    expect(addUsage({ prompt_tokens: 1, completion_tokens: 2, cost: 0.5 }, { prompt_tokens: 3, cost: 0.25 })).toEqual({ prompt_tokens: 4, completion_tokens: 2, cost: 0.75 });
    expect(addUsage({ prompt_tokens: 1 }, undefined)).toEqual({ prompt_tokens: 1 });
  });
});
