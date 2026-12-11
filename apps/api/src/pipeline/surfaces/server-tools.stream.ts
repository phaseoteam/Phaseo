// Purpose: Stream synthesis and stream-to-IR normalization for server tools.

import type { IRChatResponse, IRContentPart, IRToolCall, IRUsage } from "@core/ir";
import { isSealedReasoningValue } from "@core/reasoning-state";
import { resolveCacheTokenUsage } from "@core/cache-usage";
import { normalizeFinishReason } from "@core/finish-reason";
import type { Protocol } from "@protocols/detect";
import { createStreamCitationCollector } from "./stream-citations";
import { encodeUnifiedStreamEvent, type StreamProtocol } from "@protocols/stream/encode";
import { detectStreamProtocol, extractUnifiedStreamEvents, type UnifiedStreamEvent } from "../after/stream-events";
import { accumulateStreamUsage } from "@core/usage-normalization";
import { SseParser } from "@core/sse-parser";
import { createStreamReasoningStateCollector } from "./stream-reasoning-state";
import { UpstreamStreamError } from "@core/stream-errors";
import { isBillableToolCall } from "../after/response-output";
import { isOpenAIAstraOutputItem } from "@core/nativeTools";

export type ServerToolTraceItem = {
	id: string;
	name: string;
	arguments?: string;
	output?: unknown;
	isError?: boolean;
};

function toStreamProtocol(protocol: Protocol): StreamProtocol | null {
	switch (protocol) {
		case "openai.chat.completions":
		case "openai.responses":
		case "anthropic.messages":
			return protocol;
		default:
			return null;
	}
}

function buildServerToolTraceEvents(
	traceItems: readonly ServerToolTraceItem[] | undefined,
): UnifiedStreamEvent[] {
	if (!traceItems?.length) return [];
	const events: UnifiedStreamEvent[] = [];
	for (let index = 0; index < traceItems.length; index += 1) {
		const item = traceItems[index];
		if (!item.id || !item.name || item.name === "tool_call") continue;
		events.push({
			type: "delta_tool",
			toolCallId: item.id,
			toolName: item.name,
			arguments: item.arguments ?? "",
			choiceIndex: 0,
			toolIndex: index,
			payload:
				item.output !== undefined || item.isError
					? {
							server_tool_result: {
								...(item.output !== undefined ? { output: item.output } : {}),
								...(item.isError ? { is_error: true } : {}),
							},
						}
					: undefined,
		});
	}
	return events;
}

function readResponseToolCallName(item: any): string | null {
	const candidates = [
		item?.name,
		item?.function?.name,
		item?.tool_name,
		item?.tool?.name,
	];
	for (const candidate of candidates) {
		if (typeof candidate !== "string") continue;
		const trimmed = candidate.trim();
		if (trimmed && trimmed !== "tool_call") return trimmed;
	}
	return null;
}

function readResponseToolCallArguments(item: any): string | undefined {
	const raw =
		item?.arguments ??
		item?.function?.arguments ??
		item?.args ??
		item?.input;
	if (typeof raw === "string") return raw;
	if (raw == null) return undefined;
	try {
		return JSON.stringify(raw);
	} catch {
		return undefined;
	}
}

function readResponseToolCallId(item: any): string | undefined {
	const candidates = [item?.call_id, item?.id, item?.tool_call_id];
	for (const candidate of candidates) {
		if (typeof candidate === "string" && candidate.trim().length > 0) {
			return candidate;
		}
	}
	return undefined;
}

function isExecutableResponseToolItem(item: any): boolean {
	const itemType = String(item?.type ?? "").toLowerCase();
	return (itemType === "function_call" || itemType === "tool_call") && readResponseToolCallName(item) !== null;
}

function buildUnifiedEventsFromChatCompletionsPayload(payload: any): UnifiedStreamEvent[] {
	const events: UnifiedStreamEvent[] = [
		{ type: "start", protocol: "openai.chat.completions", payload },
	];
	const choices = Array.isArray(payload?.choices) ? payload.choices : [];
	for (let choiceIndex = 0; choiceIndex < choices.length; choiceIndex += 1) {
		const choice = choices[choiceIndex] ?? {};
		const message = choice?.message ?? {};
		const reasoningDetails = Array.isArray(message?.reasoning_details) ? message.reasoning_details : [];
		for (const detail of reasoningDetails) {
			if (typeof detail?.text === "string" && detail.text.length > 0) {
				events.push({
					type: "delta_text",
					channel: "reasoning_text",
					text: detail.text,
					choiceIndex,
				});
			}
		}
		const reasoningState = reasoningDetails.filter((detail: any) =>
			isSealedReasoningValue(detail?.signature) || isSealedReasoningValue(detail?.data));
		if (reasoningState.length > 0) {
			events.push({ type: "reasoning_state", details: reasoningState, choiceIndex });
		}
		if (reasoningDetails.length === 0 && typeof message?.reasoning_content === "string" && message.reasoning_content.length > 0) {
			events.push({
				type: "delta_text",
				channel: "reasoning_text",
				text: message.reasoning_content,
				choiceIndex,
			});
		}
		if (typeof message?.content === "string" && message.content.length > 0) {
			events.push({
				type: "delta_text",
				channel: "output_text",
				text: message.content,
				choiceIndex,
			});
		}
		for (const part of parseChatMediaParts(message?.images)) {
			events.push({
				type: "delta_content_part",
				part,
				choiceIndex,
			});
		}
		for (const part of parseChatMediaParts(message?.audios)) {
			events.push({
				type: "delta_content_part",
				part,
				choiceIndex,
			});
		}
		const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
		for (let toolIndex = 0; toolIndex < toolCalls.length; toolIndex += 1) {
			const toolCall = toolCalls[toolIndex] ?? {};
			events.push({
				type: "delta_tool",
				toolCallId: typeof toolCall?.id === "string" ? toolCall.id : undefined,
				toolName: typeof toolCall?.function?.name === "string" ? toolCall.function.name : undefined,
				arguments:
					typeof toolCall?.function?.arguments === "string"
						? toolCall.function.arguments
						: undefined,
				choiceIndex,
				toolIndex,
			});
		}
	}
	if (payload?.usage && typeof payload.usage === "object") {
		events.push({ type: "usage", usage: payload.usage, payload });
	}
	events.push({
		type: "stop",
		finishReason: String(choices?.[0]?.finish_reason ?? "stop"),
		payload,
	});
	return events;
}

function buildUnifiedEventsFromResponsesPayload(payload: any): UnifiedStreamEvent[] {
	const events: UnifiedStreamEvent[] = [
		{ type: "start", protocol: "openai.responses", payload },
	];
	const outputItems = Array.isArray(payload?.output)
		? payload.output
		: (Array.isArray(payload?.output_items) ? payload.output_items : []);
	for (let outputIndex = 0; outputIndex < outputItems.length; outputIndex += 1) {
		const item = outputItems[outputIndex] ?? {};
		const itemType = String(item?.type ?? "").toLowerCase();
		if (itemType === "message") {
			const contentParts = Array.isArray(item?.content) ? item.content : [];
			for (const part of contentParts) {
				if (part?.type === "output_text" && typeof part?.text === "string" && part.text.length > 0) {
					events.push({
						type: "delta_text",
						channel: "output_text",
						text: part.text,
						choiceIndex: 0,
					});
				}
				if (part?.type === "reasoning_text" && typeof part?.text === "string" && part.text.length > 0) {
					events.push({
						type: "delta_text",
						channel: "reasoning_text",
						text: part.text,
						choiceIndex: 0,
					});
				}
				for (const mediaPart of parseResponsesMediaParts([part])) {
					events.push({
						type: "delta_content_part",
						part: mediaPart,
						choiceIndex: 0,
					});
				}
			}
		}
		if (itemType === "reasoning") {
			const contentParts = Array.isArray(item?.content) ? item.content : [];
			for (const part of contentParts) {
				if ((part?.type === "reasoning_text" || part?.type === "output_text") && typeof part?.text === "string" && part.text.length > 0) {
					events.push({
						type: "delta_text",
						channel: "reasoning_text",
						text: part.text,
						choiceIndex: 0,
					});
				}
			}
		}
		if (isExecutableResponseToolItem(item)) {
			events.push({
				type: "delta_tool",
				toolCallId: readResponseToolCallId(item),
				toolName: readResponseToolCallName(item) ?? undefined,
				arguments: readResponseToolCallArguments(item),
				choiceIndex: 0,
			});
		}
	}
	if (payload?.usage && typeof payload.usage === "object") {
		events.push({ type: "usage", usage: payload.usage, payload });
	} else {
		events.push({
			type: "stop",
			finishReason: String(payload?.status ?? "completed"),
			payload,
		});
	}
	return events;
}

function buildUnifiedEventsFromAnthropicPayload(payload: any): UnifiedStreamEvent[] {
	const events: UnifiedStreamEvent[] = [
		{ type: "start", protocol: "anthropic.messages", payload },
	];
	const contentBlocks = Array.isArray(payload?.content) ? payload.content : [];
	for (let index = 0; index < contentBlocks.length; index += 1) {
		const block = contentBlocks[index] ?? {};
		const blockType = String(block?.type ?? "").toLowerCase();
		if (blockType === "text" && typeof block?.text === "string" && block.text.length > 0) {
			events.push({
				type: "delta_text",
				channel: "output_text",
				text: block.text,
				choiceIndex: 0,
			});
		}
		if (blockType === "thinking" && typeof block?.thinking === "string" && block.thinking.length > 0) {
			events.push({
				type: "delta_text",
				channel: "reasoning_text",
				text: block.thinking,
				choiceIndex: 0,
			});
		}
		if (blockType === "tool_use") {
			events.push({
				type: "delta_tool",
				toolCallId: typeof block?.id === "string" ? block.id : undefined,
				toolName: typeof block?.name === "string" ? block.name : undefined,
				arguments: block?.input != null ? JSON.stringify(block.input) : "{}",
				choiceIndex: 0,
			});
		}
	}
	if (payload?.usage && typeof payload.usage === "object") {
		events.push({ type: "usage", usage: payload.usage, payload });
	}
	events.push({
		type: "stop",
		finishReason: String(payload?.stop_reason ?? "end_turn"),
		payload,
	});
	return events;
}

function buildUnifiedEventsFromPayload(protocol: StreamProtocol, payload: any): UnifiedStreamEvent[] {
	switch (protocol) {
		case "openai.chat.completions":
			return buildUnifiedEventsFromChatCompletionsPayload(payload);
		case "openai.responses":
			return buildUnifiedEventsFromResponsesPayload(payload);
		case "anthropic.messages":
			return buildUnifiedEventsFromAnthropicPayload(payload);
		default:
			return [];
	}
}

export type ResponsesOutputFrame = { eventName: string; frame: Record<string, any> };

function responsesFrame(eventName: string, frame: Record<string, any>): ResponsesOutputFrame {
	return { eventName, frame: { type: eventName, ...frame } };
}

function isMediaPart(part: any): boolean {
	const type = String(part?.type ?? "").toLowerCase();
	return type === "output_image" || type === "image" || type === "image_url" ||
		type === "output_audio" || type === "audio" || type === "audio_url";
}

/** A server tool call the gateway already ran, as the function_call item it streams. */
export function serverToolTraceOutputItem(item: ServerToolTraceItem): Record<string, any> {
	return {
		type: "function_call",
		id: item.id,
		call_id: item.id,
		name: item.name,
		arguments: item.arguments ?? "",
		status: item.isError ? "failed" : "completed",
		...(item.output !== undefined ? { output: item.output } : {}),
		...(item.isError ? { error: { message: "Server tool returned an error." } } : {}),
	};
}

/**
 * The stream events for finished Responses output items, in the order an upstream
 * Responses stream sends them: the item added (empty), each content part added, its
 * deltas and done events, then the item done. Items without an id get one, and the
 * returned items carry it, so a final response can list exactly what streamed.
 * Media parts keep the gateway's own form, an added message holding only that part,
 * so stream readers see each one once and in order.
 * https://platform.openai.com/docs/api-reference/responses-streaming
 */
export function responsesOutputItemFrames(
	output: readonly any[],
	opts: { firstOutputIndex: number; idPrefix: string },
): { frames: ResponsesOutputFrame[]; items: Record<string, any>[] } {
	const frames: ResponsesOutputFrame[] = [];
	const items: Record<string, any>[] = [];
	output.forEach((raw, offset) => {
		const outputIndex = opts.firstOutputIndex + offset;
		const item: Record<string, any> = raw && typeof raw === "object" ? { ...raw } : { type: "message", content: [] };
		if (typeof item.id !== "string" || !item.id) item.id = `${opts.idPrefix}_${outputIndex}`;
		const type = String(item.type ?? "");
		if (!item.status && (type === "message" || type === "function_call" || type === "custom_tool_call")) item.status = "completed";
		items.push(item);
		const at = { item_id: item.id, output_index: outputIndex };
		const added = (shell: Record<string, any>) =>
			frames.push(responsesFrame("response.output_item.added", { output_index: outputIndex, item: shell }));
		let done: Record<string, any> = item;

		if (type === "message") {
			const content: any[] = Array.isArray(item.content) ? item.content : [];
			let announced = false;
			content.forEach((part, contentIndex) => {
				if (isMediaPart(part)) {
					frames.push(responsesFrame("response.output_item.added", {
						output_index: outputIndex,
						item: { type: "message", role: item.role ?? "assistant", status: "in_progress", content: [part] },
					}));
					return;
				}
				const refusal = part?.type === "refusal" && typeof part.refusal === "string";
				const text = part?.type === "output_text" && typeof part.text === "string";
				if (!refusal && !text) return;
				if (!announced) {
					announced = true;
					added({ id: item.id, type: "message", role: item.role ?? "assistant", status: "in_progress", content: [] });
				}
				const located = { ...at, content_index: contentIndex };
				frames.push(responsesFrame("response.content_part.added", {
					...located,
					part: refusal ? { type: "refusal", refusal: "" } : { type: "output_text", text: "", annotations: [] },
				}));
				if (refusal) {
					frames.push(responsesFrame("response.refusal.delta", { ...located, delta: part.refusal }));
					frames.push(responsesFrame("response.refusal.done", { ...located, refusal: part.refusal }));
				} else {
					frames.push(responsesFrame("response.output_text.delta", { ...located, delta: part.text }));
					(Array.isArray(part.annotations) ? part.annotations : []).forEach((annotation: any, annotationIndex: number) => {
						frames.push(responsesFrame("response.output_text.annotation.added", { ...located, annotation_index: annotationIndex, annotation }));
					});
					frames.push(responsesFrame("response.output_text.done", { ...located, text: part.text }));
				}
				frames.push(responsesFrame("response.content_part.done", { ...located, part }));
			});
			// A message of media only was sent as its media parts.
			if (!announced) return;
			// Its media parts were their own added messages; listing them again would repeat them.
			done = { ...item, status: "completed", content: content.filter((part) => !isMediaPart(part)) };
		} else if (type === "reasoning") {
			added({ id: item.id, type: "reasoning", summary: [], content: [] });
			(Array.isArray(item.summary) ? item.summary : []).forEach((part: any, summaryIndex: number) => {
				if (typeof part?.text !== "string") return;
				const located = { ...at, summary_index: summaryIndex };
				frames.push(responsesFrame("response.reasoning_summary_part.added", { ...located, part: { type: "summary_text", text: "" } }));
				frames.push(responsesFrame("response.reasoning_summary_text.delta", { ...located, delta: part.text }));
				frames.push(responsesFrame("response.reasoning_summary_text.done", { ...located, text: part.text }));
				frames.push(responsesFrame("response.reasoning_summary_part.done", { ...located, part: { type: "summary_text", text: part.text } }));
			});
			(Array.isArray(item.content) ? item.content : []).forEach((part: any, contentIndex: number) => {
				if ((part?.type !== "reasoning_text" && part?.type !== "output_text") || typeof part.text !== "string") return;
				const located = { ...at, content_index: contentIndex };
				frames.push(responsesFrame("response.content_part.added", { ...located, part: { type: "reasoning_text", text: "" } }));
				frames.push(responsesFrame("response.reasoning_text.delta", { ...located, delta: part.text }));
				frames.push(responsesFrame("response.reasoning_text.done", { ...located, text: part.text }));
				frames.push(responsesFrame("response.content_part.done", { ...located, part: { type: "reasoning_text", text: part.text } }));
			});
		} else if (type === "function_call") {
			const argumentsText = typeof item.arguments === "string" ? item.arguments : "";
			added({ id: item.id, type: "function_call", call_id: item.call_id, name: item.name, arguments: "", status: "in_progress" });
			if (argumentsText) frames.push(responsesFrame("response.function_call_arguments.delta", { ...at, delta: argumentsText }));
			frames.push(responsesFrame("response.function_call_arguments.done", { ...at, name: item.name, arguments: argumentsText }));
			done = { ...item, status: item.status ?? "completed" };
		} else if (type === "custom_tool_call") {
			const input = typeof item.input === "string" ? item.input : "";
			added({ id: item.id, type: "custom_tool_call", call_id: item.call_id, name: item.name, input: "", status: "in_progress" });
			if (input) frames.push(responsesFrame("response.custom_tool_call_input.delta", { ...at, delta: input }));
			frames.push(responsesFrame("response.custom_tool_call_input.done", { ...at, input }));
			done = { ...item, status: item.status ?? "completed" };
		} else {
			added({ ...item, ...(item.status ? { status: "in_progress" } : {}) });
		}
		frames.push(responsesFrame("response.output_item.done", { output_index: outputIndex, item: done }));
	});
	return { frames, items };
}

/**
 * A finished Responses body as the stream an upstream sends: response.created, the
 * server tools the gateway already ran (each with its result), the body's own output
 * items, then the terminal event carrying the whole body. Every data object names its
 * event in `type`, as clients that dispatch on `data.type` need.
 */
function buildSyntheticResponsesFrames(args: {
	payload: any;
	requestId: string;
	model?: string | null;
	serverToolTrace?: readonly ServerToolTraceItem[];
}): ResponsesOutputFrame[] {
	const payload = args.payload && typeof args.payload === "object" ? args.payload : {};
	const id = typeof payload.id === "string" && payload.id ? payload.id : args.requestId;
	const model = payload.model ?? args.model ?? undefined;
	const frames: ResponsesOutputFrame[] = [responsesFrame("response.created", {
		response: {
			id,
			object: "response",
			...(typeof payload.created_at === "number" ? { created_at: payload.created_at } : {}),
			model,
			status: "in_progress",
			output: [],
		},
	})];
	const trace = (args.serverToolTrace ?? [])
		.filter((item) => item.id && item.name && item.name !== "tool_call")
		.map(serverToolTraceOutputItem);
	const traced = responsesOutputItemFrames(trace, { firstOutputIndex: 0, idPrefix: `fc_${id}` });
	const output = Array.isArray(payload.output) ? payload.output : [];
	const final = responsesOutputItemFrames(output, { firstOutputIndex: traced.items.length, idPrefix: `item_${id}` });
	frames.push(...traced.frames, ...final.frames);
	// The terminal event carries the body as a buffered request returns it: the final
	// turn's output (the server tools streamed above are not part of it).
	const status = String(payload.status ?? "completed");
	frames.push(responsesFrame(status === "incomplete" ? "response.incomplete" : "response.completed", {
		response: { ...payload, id, model, output: final.items },
	}));
	return frames;
}

export function buildSyntheticServerToolStream(args: {
	protocol: Protocol;
	payload: any;
	requestId: string;
	model?: string | null;
	created?: number | null;
	serverToolTrace?: readonly ServerToolTraceItem[];
}): ReadableStream<Uint8Array> | null {
	const streamProtocol = toStreamProtocol(args.protocol);
	if (!streamProtocol) return null;
	if (streamProtocol === "openai.responses") {
		const frames = buildSyntheticResponsesFrames(args);
		const encoder = new TextEncoder();
		return new ReadableStream<Uint8Array>({
			start(controller) {
				for (const { eventName, frame } of frames) {
					controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(frame)}\n\n`));
				}
				controller.enqueue(encoder.encode("data: [DONE]\n\n"));
				controller.close();
			},
		});
	}
	const payloadEvents = buildUnifiedEventsFromPayload(streamProtocol, args.payload);
	const traceEvents = buildServerToolTraceEvents(args.serverToolTrace);
	const events =
		traceEvents.length > 0 && payloadEvents[0]?.type === "start"
			? [payloadEvents[0], ...traceEvents, ...payloadEvents.slice(1)]
			: [...traceEvents, ...payloadEvents];
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const event of events) {
				const encoded = encodeUnifiedStreamEvent(streamProtocol, event, {
					requestId: args.requestId,
					model: args.model ?? null,
					created: args.created ?? null,
				});
				if (!encoded) continue;
				const prefix = encoded.eventName ? `event: ${encoded.eventName}\n` : "";
				controller.enqueue(encoder.encode(`${prefix}data: ${JSON.stringify(encoded.frame)}\n\n`));
			}
			if (streamProtocol !== "anthropic.messages") {
				controller.enqueue(encoder.encode("data: [DONE]\n\n"));
			}
			controller.close();
		},
	});
}

type StreamChoiceAccumulator = {
	outputParts: IRContentPart[];
	reasoningParts: string[];
	toolCallsByKey: Map<string, IRToolCall>;
	toolCallOrder: string[];
	finishReason?: IRChatResponse["choices"][number]["finishReason"];
	finishDetail?: IRChatResponse["choices"][number]["finishDetail"];
	stopSequence?: string;
};

type AccumulationState = {
	sawOutputTextDelta: boolean;
	sawReasoningTextDelta: boolean;
	sawToolDelta: boolean;
	sawContentPartDelta: boolean;
};

function parseUsageNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

function usageRawToIR(usageRaw: any): IRUsage | undefined {
	if (!usageRaw || typeof usageRaw !== "object") return undefined;

	const inputTokens =
		parseUsageNumber(usageRaw.input_tokens) ??
		parseUsageNumber(usageRaw.prompt_tokens) ??
		parseUsageNumber(usageRaw.inputTokens) ??
		0;
	const outputTokens =
		parseUsageNumber(usageRaw.output_tokens) ??
		parseUsageNumber(usageRaw.completion_tokens) ??
		parseUsageNumber(usageRaw.outputTokens) ??
		0;
	const totalTokens =
		parseUsageNumber(usageRaw.total_tokens) ??
		parseUsageNumber(usageRaw.totalTokens) ??
		(inputTokens + outputTokens);
	// The stream carries the client protocol's usage: OpenAI-style details (reads and writes
	// inside input) for Chat and Responses, Anthropic's top-level cache fields (on top of
	// input) for Messages. Keep that reading in IR, so the re-encoded body and the bill agree.
	const cache = resolveCacheTokenUsage(usageRaw, inputTokens, { readSubsetDefault: true });
	const cachedInputTokens =
		cache.readTokens ??
		parseUsageNumber(usageRaw.cached_read_tokens) ??
		parseUsageNumber(usageRaw.cached_input_tokens) ??
		parseUsageNumber(usageRaw.cached_tokens) ??
		parseUsageNumber(usageRaw.prompt_cache_hit_tokens) ??
		parseUsageNumber(usageRaw.cache_read_input_tokens) ??
		parseUsageNumber(usageRaw.prompt_tokens_details?.cached_tokens) ??
		parseUsageNumber(usageRaw.input_tokens_details?.cached_tokens) ??
		parseUsageNumber(usageRaw.input_details?.cached_tokens);
	const reasoningTokens =
		parseUsageNumber(usageRaw.reasoning_tokens) ??
		parseUsageNumber(usageRaw.output_tokens_details?.reasoning_tokens) ??
		parseUsageNumber(usageRaw.completion_tokens_details?.reasoning_tokens);

	const ext: NonNullable<IRUsage["_ext"]> = {};
	const inputImageTokens =
		parseUsageNumber(usageRaw.input_tokens_details?.input_images) ??
		parseUsageNumber(usageRaw.input_image_tokens);
	if (inputImageTokens != null) ext.inputImageTokens = inputImageTokens;
	const inputAudioTokens =
		parseUsageNumber(usageRaw.input_tokens_details?.input_audio) ??
		parseUsageNumber(usageRaw.input_audio_tokens);
	if (inputAudioTokens != null) ext.inputAudioTokens = inputAudioTokens;
	const inputVideoTokens =
		parseUsageNumber(usageRaw.input_tokens_details?.input_videos) ??
		parseUsageNumber(usageRaw.input_video_tokens);
	if (inputVideoTokens != null) ext.inputVideoTokens = inputVideoTokens;
	const outputImageTokens =
		parseUsageNumber(usageRaw.output_tokens_details?.output_images) ??
		parseUsageNumber(usageRaw.output_image_tokens);
	if (outputImageTokens != null) ext.outputImageTokens = outputImageTokens;
	const outputAudioTokens =
		parseUsageNumber(usageRaw.output_tokens_details?.output_audio) ??
		parseUsageNumber(usageRaw.output_audio_tokens);
	if (outputAudioTokens != null) ext.outputAudioTokens = outputAudioTokens;
	const outputVideoTokens =
		parseUsageNumber(usageRaw.output_tokens_details?.output_videos) ??
		parseUsageNumber(usageRaw.output_video_tokens);
	if (outputVideoTokens != null) ext.outputVideoTokens = outputVideoTokens;
	const cachedWriteTokens =
		cache.writeTokens ??
		parseUsageNumber(usageRaw.output_tokens_details?.cached_tokens) ??
		parseUsageNumber(usageRaw.input_tokens_details?.cache_creation_input_tokens) ??
		parseUsageNumber(usageRaw.prompt_tokens_details?.cache_creation_input_tokens) ??
		parseUsageNumber(usageRaw.input_tokens_details?.cache_creation_tokens) ??
		parseUsageNumber(usageRaw.prompt_tokens_details?.cache_creation_tokens) ??
		parseUsageNumber(usageRaw.cache_creation_input_tokens) ??
		parseUsageNumber(usageRaw.cached_write_text_tokens) ??
		parseUsageNumber(usageRaw.cached_write_tokens);
	if (cachedWriteTokens != null) ext.cachedWriteTokens = cachedWriteTokens;
	const cachedWriteTokens5m =
		cache.write5mTokens ??
		parseUsageNumber(usageRaw.cached_write_text_tokens_5m) ??
		parseUsageNumber(usageRaw.cache_creation?.ephemeral_5m_input_tokens);
	if (cachedWriteTokens5m != null) ext.cachedWriteTokens5m = cachedWriteTokens5m;
	const cachedWriteTokens1h =
		cache.write1hTokens ??
		parseUsageNumber(usageRaw.cached_write_text_tokens_1h) ??
		parseUsageNumber(usageRaw.cache_creation?.ephemeral_1h_input_tokens);
	if (cachedWriteTokens1h != null) ext.cachedWriteTokens1h = cachedWriteTokens1h;
	// OpenAI 30-minute / 12-hour split (resolveCacheTokenUsage reads every documented shape).
	if (cache.write30mTokens != null) ext.cachedWriteTokens30m = cache.write30mTokens;
	if (cache.write12hTokens != null) ext.cachedWriteTokens12h = cache.write12hTokens;
	const datetimeRequests =
		parseUsageNumber(usageRaw.server_tool_use?.datetime_requests) ??
		parseUsageNumber(usageRaw.serverToolUse?.datetime_requests);
	const webSearchRequests =
		parseUsageNumber(usageRaw.server_tool_use?.web_search_requests) ??
		parseUsageNumber(usageRaw.serverToolUse?.web_search_requests);
	const webSearchResults =
		parseUsageNumber(usageRaw.server_tool_use?.web_search_results) ??
		parseUsageNumber(usageRaw.serverToolUse?.web_search_results);
	const webSearchExtraResults =
		parseUsageNumber(usageRaw.server_tool_use?.web_search_extra_results) ??
		parseUsageNumber(usageRaw.serverToolUse?.web_search_extra_results);
	const webFetchRequests =
		parseUsageNumber(usageRaw.server_tool_use?.web_fetch_requests) ??
		parseUsageNumber(usageRaw.serverToolUse?.web_fetch_requests);
	const advisorRequests =
		parseUsageNumber(usageRaw.server_tool_use?.advisor_requests) ??
		parseUsageNumber(usageRaw.serverToolUse?.advisor_requests);
	const imageGenerationRequests =
		parseUsageNumber(usageRaw.server_tool_use?.image_generation_requests) ??
		parseUsageNumber(usageRaw.serverToolUse?.image_generation_requests);
	const applyPatchRequests =
		parseUsageNumber(usageRaw.server_tool_use?.apply_patch_requests) ??
		parseUsageNumber(usageRaw.serverToolUse?.apply_patch_requests);
	if (
		datetimeRequests != null ||
		webSearchRequests != null ||
		webSearchResults != null ||
		webSearchExtraResults != null ||
		webFetchRequests != null ||
		advisorRequests != null ||
		imageGenerationRequests != null ||
		applyPatchRequests != null
	) {
		ext.serverToolUse = {
			...(datetimeRequests != null ? { datetime_requests: datetimeRequests } : {}),
			...(webSearchRequests != null ? { web_search_requests: webSearchRequests } : {}),
			...(webSearchResults != null ? { web_search_results: webSearchResults } : {}),
			...(webSearchExtraResults != null ? { web_search_extra_results: webSearchExtraResults } : {}),
			...(webFetchRequests != null ? { web_fetch_requests: webFetchRequests } : {}),
			...(advisorRequests != null ? { advisor_requests: advisorRequests } : {}),
			...(imageGenerationRequests != null ? { image_generation_requests: imageGenerationRequests } : {}),
			...(applyPatchRequests != null ? { apply_patch_requests: applyPatchRequests } : {}),
		};
	}

	return {
		inputTokens,
		outputTokens,
		totalTokens,
		...(typeof usageRaw.service_tier === "string" ? { serviceTier: usageRaw.service_tier } : {}),
		...(cachedInputTokens != null ? { cachedInputTokens } : {}),
		...(cache.readTokens != null ? { cachedReadTokensAreSubsetOfInput: cache.readSubset } : {}),
		...(cache.writeTokens != null ? { cachedWriteTokensAreSubsetOfInput: cache.writeSubset } : {}),
		...(reasoningTokens != null ? { reasoningTokens } : {}),
		...(Object.keys(ext).length > 0 ? { _ext: ext } : {}),
	};
}

function resolveRawPayloadForUsage(payload: any): any {
	if (payload?.response && typeof payload.response === "object") return payload.response;
	return payload;
}

function resolveNativeId(payload: any): string | undefined {
	if (typeof payload?.id === "string" && payload.id.length > 0) return payload.id;
	if (typeof payload?.response?.id === "string" && payload.response.id.length > 0) return payload.response.id;
	return undefined;
}

function resolveModelFromPayload(payload: any): string | undefined {
	if (typeof payload?.model === "string" && payload.model.length > 0) return payload.model;
	if (typeof payload?.response?.model === "string" && payload.response.model.length > 0) return payload.response.model;
	return undefined;
}

function getChoiceAccumulator(
	choices: Map<number, StreamChoiceAccumulator>,
	index: number,
): StreamChoiceAccumulator {
	const existing = choices.get(index);
	if (existing) return existing;
	const created: StreamChoiceAccumulator = {
		outputParts: [],
		reasoningParts: [],
		toolCallsByKey: new Map(),
		toolCallOrder: [],
	};
	choices.set(index, created);
	return created;
}

function applyUnifiedEventToAccumulators(args: {
	event: UnifiedStreamEvent;
	choices: Map<number, StreamChoiceAccumulator>;
	state: AccumulationState;
	setGlobalFinishReason: (reason: IRChatResponse["choices"][number]["finishReason"]) => void;
	requestId: string;
}): void {
	const { event, choices, state, setGlobalFinishReason, requestId } = args;
	if (event.type === "delta_text") {
		const index = Number.isFinite(event.choiceIndex as number)
			? Number(event.choiceIndex)
			: 0;
		const accumulator = getChoiceAccumulator(choices, index);
		if (event.channel === "reasoning_text") {
			accumulator.reasoningParts.push(event.text);
			state.sawReasoningTextDelta = true;
		} else {
			accumulator.outputParts.push({
				type: "text",
				text: event.text,
			});
			state.sawOutputTextDelta = true;
		}
		return;
	}

	if (event.type === "delta_content_part") {
		const index = Number.isFinite(event.choiceIndex as number)
			? Number(event.choiceIndex)
			: 0;
		const accumulator = getChoiceAccumulator(choices, index);
		accumulator.outputParts.push(event.part);
		state.sawContentPartDelta = true;
		return;
	}

	if (event.type === "delta_tool") {
		const index = Number.isFinite(event.choiceIndex as number)
			? Number(event.choiceIndex)
			: 0;
		const accumulator = getChoiceAccumulator(choices, index);
		const eventToolName =
			typeof event.toolName === "string" && event.toolName.trim().length > 0
				? event.toolName.trim()
				: null;
		const eventToolKey =
			typeof event.toolCallKey === "string" && event.toolCallKey.trim().length > 0
				? event.toolCallKey.trim()
				: null;
		const eventToolCallId =
			typeof event.toolCallId === "string" && event.toolCallId.trim().length > 0
				? event.toolCallId.trim()
				: null;
		const key =
			eventToolKey ??
			(Number.isFinite(event.toolIndex as number)
				? `tool_${index}_${Number(event.toolIndex)}`
				: (eventToolCallId ?? `tool_${index}_${accumulator.toolCallOrder.length}`));
		let toolCall = accumulator.toolCallsByKey.get(key);
		if (!toolCall) {
			const name = eventToolName && eventToolName !== "tool_call" ? eventToolName : "";
			const firstArguments = typeof event.arguments === "string" ? event.arguments : (event.argumentsDelta ?? "");
			// Kept once it names a tool or carries arguments, as a buffered response's tool call is
			// (isBillableToolCall): a nameless call with arguments is output; an empty placeholder is not.
			if (!isBillableToolCall({ name, arguments: firstArguments })) {
				return;
			}
			toolCall = {
				id: eventToolCallId ?? eventToolKey ?? `${requestId}_${key}`,
				name,
				arguments: "",
			};
			accumulator.toolCallsByKey.set(key, toolCall);
			accumulator.toolCallOrder.push(key);
		}
		if (eventToolName && eventToolName !== "tool_call") {
			toolCall.name = eventToolName;
		}
		if (eventToolCallId) {
			toolCall.id = eventToolCallId;
		}
		if (typeof event.argumentsDelta === "string") {
			toolCall.arguments += event.argumentsDelta;
		}
		if (typeof event.arguments === "string") {
			toolCall.arguments = event.arguments;
		}
		state.sawToolDelta = true;
		return;
	}

	if (event.type === "stop") {
		// A stop without a reason (Anthropic message_stop) only ends the stream; it
		// must not replace the reason from the preceding message_delta.
		if (event.finishReason == null) return;
		const { finishReason, finishDetail } = normalizeFinishReason(event.finishReason);
		const indexed = Number.isFinite(event.choiceIndex);
		// Choice 0 carries the detail of a stream-wide stop (Messages and Responses).
		const accumulator = getChoiceAccumulator(choices, indexed ? Number(event.choiceIndex) : 0);
		if (indexed) accumulator.finishReason = finishReason;
		accumulator.finishDetail = finishDetail;
		accumulator.stopSequence = typeof event.stopSequence === "string" && event.stopSequence
			? event.stopSequence
			: undefined;
		setGlobalFinishReason(finishReason);
	}
}

function parseChatMediaParts(value: any): Array<Extract<IRContentPart, { type: "image" | "audio" }>> {
	if (!Array.isArray(value)) return [];
	const parts: Array<Extract<IRContentPart, { type: "image" | "audio" }>> = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const type = String(item.type ?? "").toLowerCase();
		if (type === "image_url") {
			const rawUrl =
				typeof item.image_url === "string"
					? item.image_url
					: (typeof item.image_url?.url === "string" ? item.image_url.url : null);
			if (!rawUrl) continue;
			if (rawUrl.startsWith("data:")) {
				const match = rawUrl.match(/^data:([^;,]+)?;base64,(.+)$/i);
				if (!match) continue;
				parts.push({
					type: "image",
					source: "data",
					data: match[2],
					mimeType:
						(typeof item.mime_type === "string" ? item.mime_type : match[1]) || "image/png",
				});
				continue;
			}
			parts.push({
				type: "image",
				source: "url",
				data: rawUrl,
				...(typeof item.mime_type === "string" ? { mimeType: item.mime_type } : {}),
			});
			continue;
		}
		if (type === "audio_url") {
			const rawUrl =
				typeof item.audio_url === "string"
					? item.audio_url
					: (typeof item.audio_url?.url === "string" ? item.audio_url.url : null);
			if (!rawUrl) continue;
			if (rawUrl.startsWith("data:")) {
				const match = rawUrl.match(/^data:([^;,]+)?;base64,(.+)$/i);
				if (!match) continue;
				parts.push({
					type: "audio",
					source: "data",
					data: match[2],
					format: item.format,
				});
				continue;
			}
			parts.push({
				type: "audio",
				source: "url",
				data: rawUrl,
				format: item.format,
			});
		}
	}
	return parts;
}

function parseResponsesMediaParts(value: any): Array<Extract<IRContentPart, { type: "image" | "audio" }>> {
	if (!Array.isArray(value)) return [];
	const parts: Array<Extract<IRContentPart, { type: "image" | "audio" }>> = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const type = String(item.type ?? "").toLowerCase();
		if (type === "output_image" || type === "image" || type === "image_url") {
			if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
				parts.push({
					type: "image",
					source: "data",
					data: item.b64_json,
					...(typeof item.mime_type === "string" ? { mimeType: item.mime_type } : {}),
				});
				continue;
			}
			const rawUrl =
				typeof item.image_url === "string"
					? item.image_url
					: (typeof item.image_url?.url === "string" ? item.image_url.url : null);
			if (!rawUrl) continue;
			parts.push({
				type: "image",
				source: "url",
				data: rawUrl,
				...(typeof item.mime_type === "string" ? { mimeType: item.mime_type } : {}),
			});
			continue;
		}
		if (type === "output_audio" || type === "audio" || type === "audio_url") {
			if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
				parts.push({
					type: "audio",
					source: "data",
					data: item.b64_json,
					format: item.format,
				});
				continue;
			}
			const rawUrl =
				typeof item.audio_url === "string"
					? item.audio_url
					: (typeof item.audio_url?.url === "string" ? item.audio_url.url : null);
			if (!rawUrl) continue;
			parts.push({
				type: "audio",
				source: "url",
				data: rawUrl,
				format: item.format,
			});
		}
	}
	return parts;
}

function buildIRFromAccumulatedEvents(args: {
	requestId: string;
	model: string;
	provider: string;
	choices: Map<number, StreamChoiceAccumulator>;
	globalFinishReason: IRChatResponse["choices"][number]["finishReason"] | null;
	usageRaw: any;
	nativeId?: string;
	modelFromStream?: string;
}): IRChatResponse {
	const sortedIndices = [...args.choices.keys()].sort((a, b) => a - b);
	if (sortedIndices.length === 0) sortedIndices.push(0);

	const outputChoices: IRChatResponse["choices"] = sortedIndices.map((choiceIndex) => {
		const accumulator = args.choices.get(choiceIndex) ?? {
			outputParts: [],
			reasoningParts: [],
			toolCallsByKey: new Map<string, IRToolCall>(),
			toolCallOrder: [],
		};

		const content: IRContentPart[] = [];
		const reasoningText = accumulator.reasoningParts.join("");
		if (reasoningText.length > 0) {
			content.push({
				type: "reasoning_text",
				text: reasoningText,
			});
		}
		for (const part of accumulator.outputParts) {
			const previous = content[content.length - 1];
			if (part.type === "text" && previous?.type === "text") {
				(previous as Extract<IRContentPart, { type: "text" }>).text += part.text;
				continue;
			}
			content.push(part);
		}

		const toolCalls = accumulator.toolCallOrder
			.map((key) => accumulator.toolCallsByKey.get(key))
			.filter((value): value is IRToolCall => Boolean(value));
		// A stream-wide truncation (Responses response.incomplete) wins over an accumulated
		// tool call: its arguments may be cut off, and tool_calls would invite running them.
		const truncated = args.globalFinishReason === "length" || args.globalFinishReason === "content_filter"
			? args.globalFinishReason
			: null;
		const finishReason =
			accumulator.finishReason ??
			truncated ??
			(toolCalls.length > 0 ? "tool_calls" : null) ??
			args.globalFinishReason ??
			"stop";

		return {
			index: choiceIndex,
			message: {
				role: "assistant",
				content,
				...(toolCalls.length > 0 ? { toolCalls } : {}),
			},
			finishReason,
			...(accumulator.finishDetail ? { finishDetail: accumulator.finishDetail } : {}),
			...(accumulator.stopSequence ? { stopSequence: accumulator.stopSequence } : {}),
		};
	});

	return {
		id: args.requestId,
		...(args.nativeId ? { nativeId: args.nativeId } : {}),
		created: Math.floor(Date.now() / 1000),
		model: args.modelFromStream ?? args.model,
		provider: args.provider,
		choices: outputChoices,
		usage: usageRawToIR(args.usageRaw),
	};
}

export async function consumeTextProtocolStreamToIR(args: {
	protocol: Protocol;
	stream: ReadableStream<Uint8Array>;
	onEvent?: (event: UnifiedStreamEvent) => void;
	requestId: string;
	model: string;
	provider: string;
	startedAtMs?: number;
}): Promise<{
	ir: IRChatResponse;
	rawResponse: any;
	usageRaw: any;
	frameCount: number;
	sawDone: boolean;
	firstFrameMs: number | null;
	totalMs: number | null;
}> {
	const reader = args.stream.getReader();
	const parser = new SseParser();
	const materializeStartMs = Date.now();
	let firstFrameMs: number | null = null;
	let frameCount = 0;
	let sawDone = false;
	let lastPayload: any = null;
	let finalSnapshot: any = null;
	let usageRaw: any = null;
	let nativeId: string | undefined;
	let modelFromStream: string | undefined;
	let globalFinishReason: IRChatResponse["choices"][number]["finishReason"] | null = null;
	let streamErrorMessage: string | null = null;
	const choiceAccumulators = new Map<number, StreamChoiceAccumulator>();
	const reasoningState = createStreamReasoningStateCollector(args.protocol);
	const accumulationState: AccumulationState = {
		sawOutputTextDelta: false,
		sawReasoningTextDelta: false,
		sawToolDelta: false,
		sawContentPartDelta: false,
	};
	const citations = createStreamCitationCollector();
	// Usage accumulates by the protocol of the frame that carried it.
	const accumulateUsage = (eventName: string | null, frame: any, usage: any) => {
		const frameProtocol = detectStreamProtocol({ protocol: undefined, eventName, frame }) ?? args.protocol;
		usageRaw = accumulateStreamUsage(frameProtocol, usageRaw, usage);
	};

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		for (const frame of parser.pushBytes(value)) {
			const eventName = frame.event || null;
			const data = frame.data;
			if (!data) continue;
			if (data === "[DONE]") {
				sawDone = true;
				continue;
			}

			let payload: any;
			try {
				payload = JSON.parse(data);
			} catch {
				continue;
			}

			frameCount += 1;
			if (firstFrameMs === null) {
				const baseStartedAt = args.startedAtMs ?? materializeStartMs;
				firstFrameMs = Math.max(0, Date.now() - baseStartedAt);
			}
			lastPayload = payload;
			reasoningState.push(eventName, payload);
			const normalizedPayloadForMeta = resolveRawPayloadForUsage(payload);
			nativeId = nativeId ?? resolveNativeId(normalizedPayloadForMeta);
			modelFromStream = modelFromStream ?? resolveModelFromPayload(normalizedPayloadForMeta);
			citations.observe(eventName, payload);
			const events = extractUnifiedStreamEvents({
				protocol: args.protocol,
				eventName,
				frame: payload,
			});

			for (const event of events) {
				args.onEvent?.(event);
				if (event.type === "error") { streamErrorMessage ??= event.message ?? "stream_error"; continue; }
				if (event.type === "snapshot" && event.isFinal) {
					finalSnapshot = event.payload;
					nativeId = nativeId ?? resolveNativeId(event.payload);
					modelFromStream = modelFromStream ?? resolveModelFromPayload(event.payload);
					continue;
				}

				if (event.type === "usage") {
					accumulateUsage(eventName, payload, event.usage);
					continue;
				}
				applyUnifiedEventToAccumulators({
					event,
					choices: choiceAccumulators,
					state: accumulationState,
					setGlobalFinishReason: (reason) => {
						globalFinishReason = reason;
					},
					requestId: args.requestId,
				});
			}
		}
	}

	for (const frame of parser.flush()) {
		const eventName = frame.event || null;
		const data = frame.data;
		if (data === "[DONE]") {
			sawDone = true;
		} else if (data.length > 0) {
			try {
				const payload = JSON.parse(data);
				frameCount += 1;
				if (firstFrameMs === null) {
					const baseStartedAt = args.startedAtMs ?? materializeStartMs;
					firstFrameMs = Math.max(0, Date.now() - baseStartedAt);
				}
				lastPayload = payload;
				reasoningState.push(eventName, payload);
				const events = extractUnifiedStreamEvents({
					protocol: args.protocol,
					eventName,
					frame: payload,
				});
				citations.observe(eventName, payload);
				for (const event of events) {
					args.onEvent?.(event);
					if (event.type === "error") { streamErrorMessage ??= event.message ?? "stream_error"; continue; }
					if (event.type === "snapshot" && event.isFinal) {
						finalSnapshot = event.payload;
						nativeId = nativeId ?? resolveNativeId(event.payload);
						modelFromStream = modelFromStream ?? resolveModelFromPayload(event.payload);
						continue;
					}
					if (event.type === "usage") {
						accumulateUsage(eventName, payload, event.usage);
						continue;
					}
					applyUnifiedEventToAccumulators({
						event,
						choices: choiceAccumulators,
						state: accumulationState,
						setGlobalFinishReason: (reason) => {
							globalFinishReason = reason;
						},
						requestId: args.requestId,
					});
				}
			} catch {
				// ignore trailing invalid data frame
			}
		}
	}

	const rawResponse = finalSnapshot ?? resolveRawPayloadForUsage(lastPayload);
	const effectiveUsageRaw =
		usageRaw ??
		rawResponse?.usage ??
		lastPayload?.usage ??
		lastPayload?.response?.usage ??
		null;

	if (rawResponse && typeof rawResponse === "object") {
		const streamProtocol = toStreamProtocol(args.protocol);
		if (streamProtocol) {
			const fallbackEvents = buildUnifiedEventsFromPayload(streamProtocol, rawResponse);
			for (const event of fallbackEvents) {
				if (event.type === "stop" && globalFinishReason !== null) continue;
				if (
					event.type === "delta_text" &&
					((event.channel === "output_text" && accumulationState.sawOutputTextDelta) ||
						(event.channel === "reasoning_text" && accumulationState.sawReasoningTextDelta))
				) {
					continue;
				}
				if (event.type === "delta_content_part" && accumulationState.sawContentPartDelta) {
					continue;
				}
				if (event.type === "delta_tool" && accumulationState.sawToolDelta) {
					continue;
				}
				if (event.type === "usage" && usageRaw) {
					continue;
				}
				if (event.type === "usage") {
					usageRaw = event.usage;
					continue;
				}
				applyUnifiedEventToAccumulators({
					event,
					choices: choiceAccumulators,
					state: accumulationState,
					setGlobalFinishReason: (reason) => {
						globalFinishReason = reason;
					},
					requestId: args.requestId,
				});
			}
		}
	}

	const ir = buildIRFromAccumulatedEvents({
		requestId: args.requestId,
		model: args.model,
		provider: args.provider,
		choices: choiceAccumulators,
		globalFinishReason,
		usageRaw: effectiveUsageRaw,
		nativeId,
		modelFromStream,
	});
	reasoningState.apply(ir);
	// The event accumulator handles text and executable functions; retain these
	// provider-native items from the final Responses snapshot for client replay.
	if (args.protocol === "openai.responses" && (args.provider === "openai" || args.provider === "openai-eu") && Array.isArray(rawResponse?.output)) {
		const items = rawResponse.output.filter(isOpenAIAstraOutputItem);
		if (items.length && ir.choices[0]) {
			ir.choices[0].message.content.push(...items.map((item: Record<string, any>) => ({ type: "responses_item" as const, item: { ...item } })));
			ir.choices[0].message.responsesOutput = rawResponse.output.map((item: Record<string, any>) => ({ ...item }));
			ir.choices[0].message.responsesOutputOrigin = { provider: args.provider, model: args.model };
		}
	}
	// The upstream reported a failure after output began: never a completion.
	if (streamErrorMessage !== null) throw new UpstreamStreamError(streamErrorMessage, { ir, rawResponse: rawResponse ?? null, usageRaw: effectiveUsageRaw });

	return {
		ir: citations.apply(ir),
		rawResponse: rawResponse ?? null,
		usageRaw: effectiveUsageRaw,
		frameCount,
		sawDone,
		firstFrameMs,
		totalMs: Math.max(0, Date.now() - (args.startedAtMs ?? materializeStartMs)),
	};
}
