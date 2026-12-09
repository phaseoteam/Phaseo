/**
 * Turns that use connections go to the gateway's Responses route (web-api /api/chat/text) instead of chat
 * completions: approval before a tool runs is a Responses round trip. A call that needs approval ends the
 * response as a `function_call` with no result, and the next request answers it with an `mcp_approval_response`
 * (see @phaseo/app-kit/mcp-chat). This file builds that request and reads its stream.
 */
import type { WireMessage } from "./request";
import { settingsRequestFields, systemPromptFor, type ModelSettings, type RequestCapabilities } from "./settings";
import { StreamError, type StreamHandlers, type StreamUsage } from "./stream";
import type { ChatToolCall } from "./types";

export type { ChatToolCall };

type InputPart = { type: "input_text"; text: string } | { type: "input_image"; image_url: string } | { type: "input_audio"; input_audio: { data: string; format: string } };
export type ResponsesInputMessage = { role: WireMessage["role"]; content: string | InputPart[] };

/** Chat messages as Responses input: the same roles, with each part in its Responses form. */
export function toResponsesInput(messages: WireMessage[]): ResponsesInputMessage[] {
  return messages.map((message) => ({
    role: message.role,
    content: typeof message.content === "string"
      ? message.content
      : message.content.map((part): InputPart => (part.type === "text" ? { type: "input_text", text: part.text } : part.type === "image_url" ? { type: "input_image", image_url: part.image_url.url } : { type: "input_audio", input_audio: part.input_audio })),
  }));
}

/** The settings fields as /v1/responses names them: as chat completions, but the output limit is `max_output_tokens`. */
export function responsesSettingsFields(settings: ModelSettings | undefined, capabilities?: RequestCapabilities): Record<string, unknown> {
  const { max_tokens: maxTokens, ...fields } = settingsRequestFields(settings, capabilities);
  return maxTokens == null ? fields : { ...fields, max_output_tokens: maxTokens };
}

/** The Responses body for one model: its system prompt first, then the thread, the connections, then its settings. */
export function buildResponsesBody(args: { model: string; messages: WireMessage[]; settings?: ModelSettings; capabilities?: RequestCapabilities; tools: Record<string, unknown>[] }) {
  const system = systemPromptFor(args.settings);
  const messages: WireMessage[] = system ? [{ role: "system", content: system }, ...args.messages] : args.messages;
  return {
    model: args.model,
    input: toResponsesInput(messages) as unknown[],
    tools: args.tools as unknown[],
    stream: true,
    ...responsesSettingsFields(args.settings, args.capabilities),
  };
}

export type ResponsesBody = ReturnType<typeof buildResponsesBody>;

export type ResponsesResult = { text: string; reasoning: string; usage?: StreamUsage; toolCalls: ChatToolCall[] };

export type ResponsesHandlers = StreamHandlers & {
  /** Every tool call so far, whenever one starts, gets its arguments or finishes. */
  onToolCalls?(calls: ChatToolCall[]): void;
};

const errorText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : value && typeof value === "object" ? errorText((value as Record<string, unknown>).message) ?? errorText((value as Record<string, unknown>).error) : undefined;

type Item = { id?: string; call_id?: string; type?: string; name?: string; arguments?: string; output?: unknown; status?: string; error?: unknown };

/** Responses usage with the chat-completions names the runner reads (prompt_tokens, completion_tokens). */
function usageOf(value: unknown): StreamUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const usage = value as Record<string, unknown>;
  const number = (key: string) => (typeof usage[key] === "number" ? usage[key] as number : undefined);
  return { ...usage, prompt_tokens: number("prompt_tokens") ?? number("input_tokens"), completion_tokens: number("completion_tokens") ?? number("output_tokens") };
}

/**
 * Decodes one streamed response: its text, reasoning, usage and function calls. A call the gateway ran arrives
 * with its result (`output`); a call handed back for approval arrives without one.
 */
export async function readResponsesStream(body: ReadableStream<Uint8Array>, handlers: ResponsesHandlers, idleMs = 120_000): Promise<ResponsesResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let text = "";
  let reasoning = "";
  let finished = false;
  let usage: StreamUsage | undefined;
  const calls = new Map<string, ChatToolCall>();
  const aliases = new Map<string, string>();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { stalled = true; void reader.cancel().catch(() => undefined); }, idleMs);
  };
  const changed = () => handlers.onToolCalls?.([...calls.values()]);
  const resolve = (id: unknown) => (typeof id === "string" ? aliases.get(id) ?? (calls.has(id) ? id : null) : null);

  const upsertItem = (item: Item, done: boolean) => {
    if (item.type !== "function_call" || !item.name) return;
    const id = item.call_id || item.id;
    if (!id) return;
    if (item.id) aliases.set(item.id, id);
    const previous = calls.get(id);
    const hasOutput = item.output !== undefined && item.output !== null && item.output !== "";
    const failed = item.status === "failed" || Boolean(item.error);
    calls.set(id, {
      id,
      name: item.name,
      inputText: typeof item.arguments === "string" && item.arguments ? item.arguments : previous?.inputText ?? "",
      ...(hasOutput ? { output: item.output } : previous?.output !== undefined ? { output: previous.output } : {}),
      ...(failed ? { errorText: errorText(item.error) ?? "The tool returned an error." } : {}),
      status: failed ? "failed" : done || hasOutput ? "completed" : previous?.status ?? "running",
    });
    changed();
  };

  const consume = (block: string) => {
    let eventType = "";
    const lines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventType = line.slice(6).trim();
      else if (line.startsWith("data:")) lines.push(line.slice(5).trimStart());
    }
    const data = lines.join("\n");
    if (!data) return;
    if (data === "[DONE]") { finished = true; return; }
    let packet: Record<string, any>;
    try { packet = JSON.parse(data) as Record<string, any>; } catch { return; }
    const type = typeof packet.type === "string" ? packet.type : eventType;
    switch (type) {
      case "response.output_text.delta":
        if (typeof packet.delta === "string" && packet.delta) { text += packet.delta; handlers.onText(packet.delta); }
        return;
      case "response.reasoning_text.delta":
      case "response.reasoning.delta":
      case "response.reasoning_summary_text.delta":
        if (typeof packet.delta === "string" && packet.delta) { reasoning += packet.delta; handlers.onReasoning?.(packet.delta); }
        return;
      case "response.output_item.added":
      case "response.output_item.done":
        if (packet.item && typeof packet.item === "object") upsertItem(packet.item as Item, type === "response.output_item.done");
        return;
      case "response.function_call_arguments.delta": {
        const id = resolve(packet.call_id) ?? resolve(packet.item_id);
        const call = id ? calls.get(id) : null;
        if (call && typeof packet.delta === "string") { call.inputText += packet.delta; changed(); }
        return;
      }
      case "response.function_call_arguments.done": {
        const id = resolve(packet.call_id) ?? resolve(packet.item_id);
        const call = id ? calls.get(id) : null;
        if (call && typeof packet.arguments === "string") { call.inputText = packet.arguments; changed(); }
        return;
      }
      case "response.completed": {
        finished = true;
        usage = usageOf(packet.response?.usage) ?? usage;
        for (const item of Array.isArray(packet.response?.output) ? packet.response.output as Item[] : []) upsertItem(item, true);
        return;
      }
      case "response.incomplete": {
        const reason = packet.response?.incomplete_details?.reason;
        if (reason === "max_output_tokens") throw new StreamError("The answer reached the model's output limit before it finished.", "max_output_tokens", false);
        if (reason === "content_filter") throw new StreamError("The provider's content filter stopped the answer.", "content_filter", false);
        finished = true;
        usage = usageOf(packet.response?.usage) ?? usage;
        return;
      }
      case "response.failed":
      case "error":
        throw new StreamError(errorText(packet.response?.error) ?? errorText(packet.error) ?? errorText(packet) ?? "The model reported an error partway through the answer.", "stream_error", true);
      default:
        if (packet.error) throw new StreamError(errorText(packet.error) ?? "The model reported an error partway through the answer.", "stream_error", true);
    }
  };

  try {
    arm();
    while (true) {
      const { done, value } = await reader.read().catch((error: unknown) => {
        throw error instanceof TypeError ? new StreamError("The connection dropped before the answer finished.", "stream_dropped", true) : error;
      });
      arm();
      if (stalled) throw new StreamError(`The model sent nothing for ${Math.round(idleMs / 1000)} seconds.`, "stream_idle", true);
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (buffer.length > 8 * 1024 * 1024) throw new StreamError("The answer stream was too large.", "stream_too_large", false);
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        consume(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
      if (done) {
        if (buffer.trim()) consume(buffer);
        break;
      }
    }
    const toolCalls = [...calls.values()];
    if (!finished && (!text || toolCalls.length)) throw new StreamError("The answer ended before it started.", "stream_truncated", true);
    return { text, reasoning, usage, toolCalls };
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
  }
}
