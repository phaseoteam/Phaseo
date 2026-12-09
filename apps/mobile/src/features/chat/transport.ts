import { fetch as streamingFetch } from "expo/fetch";
import { authHeaders, buildUrl, workspaceCookie } from "@/lib/api/http";
import { endTimer } from "@/lib/diagnostics";
import { perf } from "@/perf";
import { buildRequestBody, loggableRequest, type WireMessage } from "./request";
import type { ModelSettings, RequestCapabilities } from "./settings";
import { readResponsesStream, type ResponsesBody, type ResponsesHandlers, type ResponsesResult } from "./responses";
import { readChatCompletion, StreamError, type StreamHandlers, type StreamToolCall, type StreamUsage } from "./stream";

export class ChatRequestError extends Error {
  constructor(message: string, public code: string, public status: number) {
    super(message);
  }
}

export type CompletionResult = { text: string; reasoning: string; usage?: StreamUsage; toolCalls: StreamToolCall[] };

/**
 * Streams an answer through phaseo.app's chat proxy, which bills the user's
 * workspace with the same managed key as web chat. The proxy picks the workspace
 * from the `activeWorkspaceId` cookie (checked against the user's memberships).
 */
export async function streamCompletion(args: { model: string; messages: WireMessage[]; settings?: ModelSettings; capabilities?: RequestCapabilities; workspaceId: string | null; signal: AbortSignal } & StreamHandlers): Promise<CompletionResult> {
  // The perf build can point chat at a local stand-in (scripts/perf/sse-standin.mjs), which takes no sign-in.
  const standIn = perf?.chatStandIn() ?? null;
  const headers: Record<string, string> = { ...(standIn ? standIn.headers : await authHeaders()), ...workspaceCookie(args.workspaceId), "content-type": "application/json", accept: "text/event-stream" };
  const started = performance.now();
  const requestBody = buildRequestBody(args);
  // Opt-in (EXPO_PUBLIC_CHAT_DEBUG=1 at build time) proof of what was sent; the bearer token is in the headers, never logged.
  if (process.env.EXPO_PUBLIC_CHAT_DEBUG === "1") console.info(`[phaseo-chat] POST /api/chat/chat-completions ${JSON.stringify({ workspaceId: args.workspaceId ? "<workspace>" : null, requestBody: loggableRequest(requestBody) })}`);
  const body = JSON.stringify({ workspaceId: args.workspaceId, requestBody });
  endTimer("Request built", started, () => `${args.model}, ${requestBody.messages.length} messages, ${Math.round(body.length / 1024)} KB`);
  perf?.log("request.body", { model: args.model, ms: Math.round((performance.now() - started) * 10) / 10, kb: Math.round(body.length / 1024), messages: requestBody.messages.length, images: requestBody.messages.reduce((sum, message) => sum + (Array.isArray(message.content) ? message.content.filter((part) => part.type === "image_url").length : 0), 0) });
  return postCompletion({ requestBody, body, headers, standIn, signal: args.signal }, args);
}

/** Streams any chat-completions body through the same proxy (triage's agent sends tools and tool results). */
export async function streamRequestBody(args: { requestBody: Record<string, unknown>; workspaceId: string | null; signal: AbortSignal } & StreamHandlers): Promise<CompletionResult> {
  const headers: Record<string, string> = { ...(await authHeaders()), ...workspaceCookie(args.workspaceId), "content-type": "application/json", accept: "text/event-stream" };
  const body = JSON.stringify({ workspaceId: args.workspaceId, requestBody: args.requestBody });
  return postCompletion({ requestBody: args.requestBody, body, headers, standIn: null, signal: args.signal }, args);
}

/**
 * Streams a Responses body through the same proxy's /api/chat/text (the gateway's /v1/responses). Answers that use
 * the chat's connections go this way, since approving a tool call is a Responses round trip (connectionTurn.ts).
 */
export async function streamResponses(args: { requestBody: ResponsesBody; workspaceId: string | null; signal: AbortSignal } & ResponsesHandlers): Promise<ResponsesResult> {
  const headers: Record<string, string> = { ...(await authHeaders()), ...workspaceCookie(args.workspaceId), "content-type": "application/json", accept: "text/event-stream" };
  if (process.env.EXPO_PUBLIC_CHAT_DEBUG === "1") console.info(`[phaseo-chat] POST /api/chat/text ${JSON.stringify({ model: args.requestBody.model, items: args.requestBody.input.length, tools: args.requestBody.tools.length })}`);
  const body = JSON.stringify({ workspaceId: args.workspaceId, requestBody: args.requestBody });
  return readResponsesStream(await openStream("/api/chat/text", { body, headers, standIn: null, signal: args.signal }), args);
}

async function postCompletion(request: { requestBody: unknown; body: string; headers: Record<string, string>; standIn: { origin: string } | null; signal: AbortSignal }, handlers: StreamHandlers): Promise<CompletionResult> {
  return readChatCompletion(await openStream("/api/chat/chat-completions", request), handlers);
}

async function openStream(path: string, { body, headers, standIn, signal }: { body: string; headers: Record<string, string>; standIn: { origin: string } | null; signal: AbortSignal }): Promise<ReadableStream<Uint8Array>> {
  const response = await streamingFetch(standIn ? new URL(path, standIn.origin).toString() : buildUrl(path), {
    method: "POST",
    headers,
    signal,
    body,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
    const nested = body.error && typeof body.error === "object" ? body.error as Record<string, unknown> : null;
    const code = String(body.code ?? nested?.code ?? (typeof body.error === "string" ? body.error : "") ?? "");
    const message = String(body.message ?? nested?.message ?? (response.status === 402 ? "Your workspace is out of credit." : "The model couldn't answer."));
    throw new ChatRequestError(message, code || `http_${response.status}`, response.status);
  }
  if (!response.body) throw new StreamError("No answer stream came back.", "no_stream", true);
  return response.body as ReadableStream<Uint8Array>;
}
