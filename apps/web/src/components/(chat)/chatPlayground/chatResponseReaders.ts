// Reads gateway responses for Chat: service tier, provider and request metadata, stream frames, reply content and request errors.
import type { ChatRequestErrorDetails } from "@/components/(chat)/ChatRequestErrorNotice";
import { getChatPayloadRequestId } from "@/components/(chat)/chatMessageMetadata";
import {
	appendImagesToText,
	coerceResponseText,
	extractReasoningText,
	extractResponseImages,
	extractResponseText,
	extractResponseToolCalls,
	type ChatTraceEvent,
} from "@/components/(chat)/chatPayload";
import {
	extractTotalCostUsd,
	nowIso,
} from "@/components/(chat)/playground/chat-playground-core";
import {
	parseChatStreamErrorFrame,
	type ChatErrorPayload,
} from "@/components/(chat)/playground/chat-request-errors";
import type { UnifiedChatEndpoint } from "@/lib/indexeddb/chats";
import { enrichToolCallWithRequestInput } from "./chatServerToolResults";
import type { ChatStreamToolTrace } from "./chatStreamToolTrace";

export const normalizeChatServiceTier = (value: unknown): string | null => {
	if (typeof value !== "string") return null;
	const normalized = value.trim().toLowerCase();
	if (!normalized) return null;
	if (normalized === "default") return "standard";
	if (normalized === "fast") return "priority";
	return normalized;
};

export const resolvePayloadServiceTier = (payload: any): string | null => {
	for (const candidate of [
		payload?.service_tier,
		payload?.serviceTier,
		payload?.meta?.service_tier,
		payload?.meta?.serviceTier,
		payload?.response?.service_tier,
		payload?.response?.serviceTier,
		payload?.response?.meta?.service_tier,
		payload?.response?.meta?.serviceTier,
		payload?.response?.metadata?.service_tier,
		payload?.response?.metadata?.serviceTier,
		payload?.usage?.service_tier,
		payload?.usage?.serviceTier,
		payload?.response?.usage?.service_tier,
		payload?.response?.usage?.serviceTier,
		payload?.response?.output?.usage?.service_tier,
		payload?.response?.output?.usage?.serviceTier,
	]) {
		const normalized = normalizeChatServiceTier(candidate);
		if (normalized) return normalized;
	}
	return null;
};

export const resolveMetaProviderId = (
	meta: Record<string, unknown> | null | undefined,
): string | null => {
	if (!meta) return null;
	if (
		typeof meta.provider === "string" &&
		meta.provider.trim().length > 0
	) {
		return meta.provider.trim();
	}
	const routing =
		meta.routing &&
		typeof meta.routing === "object" &&
		!Array.isArray(meta.routing)
			? (meta.routing as Record<string, unknown>)
			: null;
	if (
		routing &&
		typeof routing.selected_provider === "string" &&
		routing.selected_provider.trim().length > 0
	) {
		return routing.selected_provider.trim();
	}
	return null;
};

export const resolvePayloadProviderId = (payload: any): string | null => {
	for (const candidate of [
		payload?.provider,
		payload?.response?.provider,
	]) {
		if (typeof candidate === "string" && candidate.trim().length > 0) {
			return candidate.trim();
		}
	}
	return (
		resolveMetaProviderId(payload?.meta ?? null) ??
		resolveMetaProviderId(payload?.response?.meta ?? null) ??
		resolveMetaProviderId(payload?.response?.metadata ?? null)
	);
};

export const extractChatPayloadMeta = (
	payload: any,
	endpoint: UnifiedChatEndpoint,
): Record<string, unknown> | null => {
	const meta =
		payload?.meta ??
		payload?.response?.meta ??
		payload?.response?.metadata ??
		null;
	const normalizedMeta =
		meta && typeof meta === "object" && !Array.isArray(meta)
			? (meta as Record<string, unknown>)
			: null;
	const requestId = getChatPayloadRequestId(payload, endpoint);
	if (!normalizedMeta && !requestId) return null;
	return {
		...(normalizedMeta ?? {}),
		...(requestId ? { request_id: requestId } : {}),
	};
};

/** Splits one server-sent event frame into its event type and joined data. */
export function parseChatSseFrame(frame: string) {
	const lines = frame.split(/\r?\n/);
	let frameEventType = "";
	const frameDataLines: string[] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (trimmed.startsWith("event:")) {
			frameEventType = trimmed.slice(6).trim();
			continue;
		}
		if (trimmed.startsWith("data:")) {
			frameDataLines.push(trimmed.slice(5).trimStart());
		}
	}
	const data = frameDataLines.join("").trim();
	return { frameEventType, data };
}

/** Joins the streamed reasoning summary parts in index order. */
export const rebuildReasoningSummaryText = (
	reasoningSummaries: Record<number, string>,
) => {
	const indices = Object.keys(
		reasoningSummaries,
	)
		.map((value) => Number(value))
		.filter((value) =>
			Number.isFinite(value),
		)
		.sort((a, b) => a - b);
	return indices
		.map(
			(index) =>
				reasoningSummaries[index],
		)
		.filter(Boolean)
		.join("\n\n");
};

type ChatStreamFrameState = {
	trace: ChatStreamToolTrace;
	reasoningSummaries: Record<number, string>;
	assistantContent: string;
	reasoningContent: string;
};

/** Applies one parsed Responses stream event to the reply, reasoning and tool call state. */
export function applyChatStreamFrame(
	parsed: any,
	frameEventType: string,
	state: ChatStreamFrameState,
) {
	const {
		streamToolCalls,
		resolveStreamToolId,
		aliasStreamToolId,
		upsertStreamToolCall,
		appendStreamToolArguments,
		upsertReasoningTrace,
		upsertToolTrace,
	} = state.trace;
	const { reasoningSummaries } = state;
	let { assistantContent, reasoningContent } = state;
	let responseText = "";
	let delta = "";
	let reasoningDelta = "";
	let summaryUpdated = false;
	let toolCallUpdated = false;
	const summaryIndex =
		typeof parsed?.summary_index === "number"
			? parsed.summary_index
			: typeof parsed?.summaryIndex === "number"
				? parsed.summaryIndex
				: null;
	const appendSummaryDelta = (
		deltaText: string,
	) => {
		if (summaryIndex == null) return false;
		const previous =
			reasoningSummaries[summaryIndex] ?? "";
		const next = previous + deltaText;
		if (next === previous) return false;
		reasoningSummaries[summaryIndex] = next;
		return true;
	};
	const setSummaryText = (text: string) => {
		if (summaryIndex == null) return false;
		if (
			reasoningSummaries[summaryIndex] ===
			text
		)
			return false;
		reasoningSummaries[summaryIndex] = text;
		return true;
	};
	const frameType = parsed?.type ?? frameEventType;
	if (
		frameType === "response.output_item.added" ||
		frameType === "response.output_item.done"
	) {
		const item =
			parsed?.item &&
			typeof parsed.item === "object"
				? {
						...parsed.item,
						status:
							parsed.item.status ??
							(frameType ===
							"response.output_item.added"
								? "in_progress"
								: "completed"),
					}
				: null;
		const toolCalls = extractResponseToolCalls({
			output: item ? [item] : [],
		});
		for (const toolCall of toolCalls) {
			aliasStreamToolId(
				parsed?.item?.id,
				toolCall.id,
			);
			aliasStreamToolId(
				parsed?.item?.call_id,
				toolCall.id,
			);
			aliasStreamToolId(
				parsed?.item_id,
				toolCall.id,
			);
			upsertStreamToolCall(toolCall);
			upsertToolTrace(toolCall.id);
			toolCallUpdated = true;
		}
		if (
			toolCalls.length === 0 &&
			frameType ===
				"response.output_item.done"
		) {
			responseText = extractResponseText({
				output: item ? [item] : [],
			});
		}
	} else if (
		frameType ===
		"response.function_call_arguments.delta"
	) {
		if (parsed?.call_id) {
			aliasStreamToolId(
				parsed?.item_id,
				parsed.call_id,
			);
		}
		const resolvedId =
			resolveStreamToolId(
				parsed?.call_id ??
					parsed?.item_id,
			);
		if (
			resolvedId &&
			typeof parsed?.delta === "string"
		) {
			appendStreamToolArguments(
				resolvedId,
				parsed.delta,
			);
			upsertToolTrace(resolvedId);
			toolCallUpdated = true;
		}
	} else if (
		frameType ===
		"response.function_call_arguments.done"
	) {
		const parsedToolName =
			typeof parsed?.name === "string"
				? parsed.name.trim()
				: "";
		if (parsedToolName === "tool_call") {
			return { skip: true as const };
		}
		if (parsed?.call_id) {
			aliasStreamToolId(
				parsed?.item_id,
				parsed.call_id,
			);
		}
		const resolvedId =
			resolveStreamToolId(
				parsed?.call_id ??
					parsed?.item_id,
			);
		if (resolvedId) {
			const existing =
				streamToolCalls.get(resolvedId);
			const toolCalls =
				extractResponseToolCalls({
					output: [
						{
							type: "function_call",
							id: resolvedId,
							call_id: resolvedId,
							name:
								parsed?.name ??
								existing?.name,
							arguments:
								parsed?.arguments ??
								existing?.inputText,
							status: "completed",
						},
					],
				});
			for (const toolCall of toolCalls) {
				upsertStreamToolCall(toolCall);
				upsertToolTrace(toolCall.id);
				toolCallUpdated = true;
			}
		}
	} else if (
		frameType === "response.output_text.delta"
	) {
		if (typeof parsed?.delta === "string") {
			delta = parsed.delta;
		}
	} else if (
		frameType === "response.reasoning.delta" ||
		frameType === "response.reasoning_text.delta"
	) {
		if (typeof parsed?.delta === "string") {
			reasoningDelta = parsed.delta;
		}
	} else if (
		frameType ===
			"response.output_item.delta" &&
		parsed?.item?.type === "reasoning"
	) {
		const deltaText =
			parsed?.delta?.text ??
			parsed?.delta?.content ??
			parsed?.delta;
		if (typeof deltaText === "string") {
			reasoningDelta = deltaText;
		}
	} else if (
		frameType ===
		"response.reasoning_summary_text.delta"
	) {
		if (typeof parsed?.delta === "string") {
			summaryUpdated =
				appendSummaryDelta(parsed.delta) ||
				summaryUpdated;
		}
	} else if (
		frameType ===
		"response.reasoning_summary_text.done"
	) {
		if (typeof parsed?.text === "string") {
			summaryUpdated =
				setSummaryText(parsed.text) ||
				summaryUpdated;
		}
	} else if (
		frameType ===
		"response.reasoning_summary_part.done"
	) {
		const partText = parsed?.part?.text;
		if (
			typeof partText === "string" &&
			partText
		) {
			if (
				summaryIndex != null &&
				!reasoningSummaries[summaryIndex]
			) {
				summaryUpdated =
					setSummaryText(partText) ||
					summaryUpdated;
			}
		}
	} else if (
		frameType === "response.output_text.done"
	) {
		if (typeof parsed?.text === "string") {
			responseText = parsed.text;
		}
	} else if (
		frameType ===
		"response.content_part.done"
	) {
		const partText =
			parsed?.part?.text ??
			parsed?.content?.text ??
			parsed?.text;
		if (typeof partText === "string") {
			responseText = partText;
		}
	} else if (
		frameType === "error" ||
		frameType === "response.failed"
	) {
		const streamError = parseChatStreamErrorFrame(
			parsed,
			frameType,
		);
		if (streamError) throw streamError;
	} else if (frameType === "response.completed") {
		responseText = extractResponseText(
			parsed?.response ?? parsed,
		);
		for (const toolCall of extractResponseToolCalls(
			parsed?.response ?? parsed,
		)) {
			upsertStreamToolCall(toolCall);
			upsertToolTrace(toolCall.id);
			toolCallUpdated = true;
		}
		const images = extractResponseImages(
			parsed?.response ?? parsed,
		);
		if (images.length > 0) {
			assistantContent = appendImagesToText(
				responseText || assistantContent,
				images,
			);
			responseText = assistantContent;
		}
		if (!reasoningContent) {
			reasoningContent = extractReasoningText(
				parsed?.response ?? parsed,
			);
			if (reasoningContent) {
				upsertReasoningTrace(
					reasoningContent,
				);
			}
		}
	} else {
		const responseDelta =
			typeof parsed?.delta === "string"
				? parsed.delta
				: typeof parsed?.text === "string"
					? parsed.text
					: "";
		responseText =
			coerceResponseText(
				parsed?.response?.output_text,
			) ||
			coerceResponseText(parsed?.output_text);
		delta =
			parsed?.choices?.[0]?.delta?.content ??
			parsed?.choices?.[0]?.message
				?.content ??
			responseDelta ??
			"";
	}
	return {
		skip: false as const,
		responseText,
		delta,
		reasoningDelta,
		summaryUpdated,
		toolCallUpdated,
		assistantContent,
		reasoningContent,
	};
}

/** Builds the reply text for a non-streamed response and records its reasoning, tool calls and trace in `mergedMeta`. */
export function buildNonStreamAssistantContent(
	data: any,
	mergedMeta: Record<string, unknown>,
	{
		endpoint,
		reply,
		images,
		finalUsage,
		requestServerToolInputs,
	}: {
		endpoint: UnifiedChatEndpoint;
		reply: string;
		images: ReturnType<typeof extractResponseImages>;
		finalUsage: Record<string, unknown> | null;
		requestServerToolInputs: Map<string, Record<string, unknown>>;
	},
) {
	const reasoningText =
		endpoint === "responses"
			? extractReasoningText(data)
			: "";
	if (reasoningText) {
		mergedMeta.reasoning_text = reasoningText;
	}
	const toolCalls = extractResponseToolCalls(data).map(
		(toolCall) =>
			enrichToolCallWithRequestInput(
				toolCall,
				requestServerToolInputs,
			),
	);
	if (toolCalls.length) {
		mergedMeta.tool_calls = toolCalls;
	}
	const traceEvents: ChatTraceEvent[] = [];
	if (reasoningText) {
		traceEvents.push({
			id: "reasoning",
			type: "reasoning",
			sequence: traceEvents.length,
			text: reasoningText,
		});
	}
	for (const toolCall of toolCalls) {
		traceEvents.push({
			id: `tool:${toolCall.id}`,
			type: "tool_call",
			sequence: traceEvents.length,
			toolCallId: toolCall.id,
		});
	}
	if (
		!reply.trim() &&
		images.length === 0 &&
		!reasoningText.trim() &&
		toolCalls.length === 0
	) {
		const emptyResponseError = new Error(
			"The provider returned an empty response. Please retry.",
		) as Error & { code: string };
		emptyResponseError.code = "empty_response";
		throw emptyResponseError;
	}
	const totalCostUsd = extractTotalCostUsd(finalUsage);
	if (totalCostUsd) {
		mergedMeta.total_cost_usd = totalCostUsd;
	}
	let assistantContent = appendImagesToText(reply, images);
	if (!assistantContent) {
		assistantContent = "Request completed.";
	}
	if (assistantContent) {
		traceEvents.push({
			id: "response",
			type: "response",
			sequence: traceEvents.length,
			text: assistantContent,
		});
	}
	if (traceEvents.length) {
		mergedMeta.trace_events = traceEvents;
	}
	return assistantContent;
}

/** Turns a failed Chat request into the message and details the error notice shows. */
export function buildChatRequestErrorDetails(
	err: unknown,
	{
		selectedModelId,
		effectiveProviderId,
		endpoint,
	}: {
		selectedModelId: string;
		effectiveProviderId: string | null | undefined;
		endpoint: UnifiedChatEndpoint;
	},
) {
	const message =
		err instanceof Error
			? err.message
			: "Failed to send message.";
	const structuredError = err as ChatErrorPayload;
	const errorCode =
		typeof structuredError?.code === "string"
			? structuredError.code
			: "";
	const nextRequestError: ChatRequestErrorDetails = {
		status:
			typeof structuredError?.status === "number"
				? structuredError.status
				: null,
		message,
		errorCode: errorCode || null,
		requestId:
			typeof structuredError?.requestId === "string"
				? structuredError.requestId
				: null,
		description:
			typeof structuredError?.description === "string"
				? structuredError.description
				: null,
		details: Array.isArray(structuredError?.details)
			? structuredError.details
			: [],
		routingDiagnostics:
			structuredError?.routingDiagnostics ?? null,
		rawPayload: structuredError?.rawPayload ?? null,
		modelId: selectedModelId,
		providerId: effectiveProviderId ?? null,
		endpoint,
		timestamp: nowIso(),
	};
	return { message, nextRequestError };
}
