import { fetchChatWebApi } from "@/lib/web-api/client";
import { extractResponseText } from "@/components/(chat)/chatPayload";
import { resolvePayloadProviderId, extractChatPayloadMeta, parseChatSseFrame } from "@/components/(chat)/chatPlayground/chatResponseReaders";
import { modelTryRequest } from "./modelTryRequest";

type TurnMeta = Record<string, unknown>;
type Turn = Parameters<typeof modelTryRequest>[1][number];
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
export type SendError = { kind: "signed_out" | "no_credits" | "other"; message: string };
type SendResult = { error: SendError } | { usage: Record<string, unknown> | null; meta: TurnMeta };

/** Streams one Responses call with the whole conversation as input. */
export async function streamReply(model: string, turns: Turn[], signal: AbortSignal, onDelta: (delta: string) => void, failure: string): Promise<SendResult> {
	const startedAt = performance.now();
	const response = await fetchChatWebApi("/api/chat/text", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		signal,
		body: JSON.stringify({ requestBody: modelTryRequest(model, turns) }),
	}).catch(() => null);
	if (!response) return { error: { kind: "other", message: failure } };
	if (!response.ok) {
		const payload = (await response.json().catch(() => null)) as { message?: string; error?: string; code?: string } | null;
		const detail = payload?.message || payload?.error;
		const message = failure;
		if (response.status === 401) return { error: { kind: "signed_out", message } };
		if (response.status === 402 || /credit|balance|insufficient/i.test(typeof detail === "string" ? detail : "")) return { error: { kind: "no_credits", message } };
		return { error: { kind: "other", message } };
	}
	let meta: TurnMeta = { request_id: response.headers.get("x-request-id") ?? undefined };
	let usage: Record<string, unknown> | null = null;
	let firstTokenAt: number | null = null;
	const noteFirstToken = () => { if (firstTokenAt === null) firstTokenAt = performance.now(); };
	const interrupted = { error: { kind: "other", message: failure } } as const;
	if (response.headers.get("content-type")?.includes("application/json")) {
		const payload = await response.json().catch(() => null);
		const text = extractResponseText(payload);
		if (!text || payload?.error || payload?.status === "incomplete") return interrupted;
		noteFirstToken();
		onDelta(text);
		if (typeof payload.id === "string") meta.request_id = payload.id;
		meta = { ...meta, ...extractChatPayloadMeta(payload, "responses") };
		meta.provider ??= resolvePayloadProviderId(payload);
		usage = isRecord(payload) && isRecord(payload.usage) ? payload.usage : null;
	} else {
		if (!response.body) return interrupted;
		const reader = response.body.getReader();
		let receivedCompletion = false;
		const decoder = new TextDecoder();
		let buffer = "";
		let text = "";
		const consume = (frame: string) => {
			const { data, frameEventType } = parseChatSseFrame(frame);
			if (!data || data === "[DONE]") return;
			const parsed = JSON.parse(data);
			const type = parsed.type ?? frameEventType;
			if (type === "error" || type === "response.failed" || type === "response.incomplete" || parsed.error) {
				throw new Error(failure);
			}
			if (type === "response.reasoning_text.delta") noteFirstToken();
			if (type === "response.output_text.delta" && typeof parsed.delta === "string") {
				noteFirstToken();
				text += parsed.delta;
				onDelta(parsed.delta);
			} else if (type === "response.completed") {
				receivedCompletion = true;
				const completed = parsed.response ?? parsed;
				const done = extractResponseText(completed);
				if (done.length > text.length) { onDelta(done.slice(text.length)); text = done; }
				if (isRecord(completed?.usage)) usage = completed.usage;
				if (typeof completed?.id === "string") meta.request_id = completed.id;
				// Asked for with `meta: true`, as Chat does: provider, routing and gateway timings.
				const gatewayMeta = extractChatPayloadMeta(parsed, "responses");
				if (gatewayMeta) meta = { ...meta, ...gatewayMeta };
			}
		};
		while (!receivedCompletion) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const frames = buffer.split(/\r?\n\r?\n/);
			buffer = frames.pop() ?? "";
			for (const frame of frames) consume(frame);
		}
		if (!receivedCompletion && buffer) consume(buffer);
		if (!receivedCompletion || !text) return interrupted;
	}
	// Browser-measured timings only fill in what the gateway didn't send.
	const finishedAt = performance.now();
	meta.end_to_end_ms ??= Math.round(finishedAt - startedAt);
	if (firstTokenAt !== null) {
		meta.latency_ms ??= Math.round(firstTokenAt - startedAt);
		meta.generation_ms ??= Math.round(finishedAt - firstTokenAt);
	}
	return { usage, meta };
}
