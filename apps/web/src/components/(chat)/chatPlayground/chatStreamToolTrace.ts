// Collects the tool calls and ordered trace events of one streamed Chat reply.
import type { ChatToolCall, ChatTraceEvent } from "@/components/(chat)/chatPayload";
import {
	DATETIME_TOOL_NAMES,
	enrichToolCallWithRequestInput,
} from "./chatServerToolResults";

export function createChatStreamToolTrace(
	requestServerToolInputs: Map<string, Record<string, unknown>>,
	requestUsesGatewayDatetimeServerTool: boolean,
) {
	const streamToolCalls = new Map<string, ChatToolCall>();
	const streamToolAliases = new Map<string, string>();
	const resolveStreamToolId = (value: unknown) => {
		if (typeof value !== "string" || !value.trim()) return null;
		const trimmed = value.trim();
		return streamToolAliases.get(trimmed) ?? trimmed;
	};
	const aliasStreamToolId = (
		source: unknown,
		target: string | null,
	) => {
		if (
			typeof source !== "string" ||
			!source.trim() ||
			!target
		) {
			return;
		}
		streamToolAliases.set(source.trim(), target);
	};
	const upsertStreamToolCall = (toolCall: ChatToolCall) => {
		const enrichedToolCall = enrichToolCallWithRequestInput(
			toolCall,
			requestServerToolInputs,
		);
		const existing = streamToolCalls.get(enrichedToolCall.id);
		const next: ChatToolCall = existing
			? {
					...existing,
					...enrichedToolCall,
					input:
						enrichedToolCall.input ?? existing.input,
					inputText:
						enrichedToolCall.inputText ??
						existing.inputText,
					output:
						enrichedToolCall.output ??
						existing.output,
					errorText:
						enrichedToolCall.errorText ??
						existing.errorText,
					status:
						enrichedToolCall.status === "running" &&
						existing.status !== "running"
							? existing.status
							: enrichedToolCall.status,
				}
			: enrichedToolCall;
		streamToolCalls.set(next.id, next);
	};
	const appendStreamToolArguments = (
		id: string,
		deltaText: string,
	) => {
		const existing =
			streamToolCalls.get(id) ??
			({
				id,
				type: "function_call",
				name: "tool",
				status: "running",
			} satisfies ChatToolCall);
		const inputText = `${existing.inputText ?? ""}${deltaText}`;
		upsertStreamToolCall({
			...existing,
			inputText,
			status: "running",
		});
	};
	const getStreamToolCalls = () =>
		Array.from(streamToolCalls.values());
	const streamTraceEvents = new Map<string, ChatTraceEvent>();
	let nextTraceSequence = 0;
	let activeResponseTraceId: string | null = null;
	const ensureTraceEvent = (
		id: string,
		create: (sequence: number) => ChatTraceEvent,
	) => {
		const existing = streamTraceEvents.get(id);
		if (existing) return existing;
		const event = create(nextTraceSequence++);
		streamTraceEvents.set(id, event);
		return event;
	};
	const upsertReasoningTrace = (text: string) => {
		if (!text) return;
		ensureTraceEvent("reasoning", (sequence) => ({
			id: "reasoning",
			type: "reasoning",
			sequence,
			text,
		}));
		const event = streamTraceEvents.get("reasoning");
		if (event?.type === "reasoning") {
			streamTraceEvents.set("reasoning", {
				...event,
				text,
			});
		}
	};
	const upsertToolTrace = (toolCallId: string) => {
		if (!toolCallId) return;
		activeResponseTraceId = null;
		const id = `tool:${toolCallId}`;
		ensureTraceEvent(id, (sequence) => ({
			id,
			type: "tool_call",
			sequence,
			toolCallId,
		}));
	};
	const upsertResponseTrace = (text: string) => {
		if (!text) return;
		const id =
			activeResponseTraceId ?? `response:${nextTraceSequence}`;
		activeResponseTraceId = id;
		ensureTraceEvent(id, (sequence) => ({
			id,
			type: "response",
			sequence,
			text,
		}));
		const event = streamTraceEvents.get(id);
		if (event?.type === "response") {
			streamTraceEvents.set(id, {
				...event,
				text,
			});
		}
	};
	const getTraceEvents = () =>
		Array.from(streamTraceEvents.values()).sort(
			(a, b) => a.sequence - b.sequence,
		);
	const getPendingClientDatetimeToolCalls = () => {
		if (requestUsesGatewayDatetimeServerTool) return [];
		return getStreamToolCalls().filter(
			(toolCall) =>
				DATETIME_TOOL_NAMES.has(toolCall.name) &&
				toolCall.status !== "running" &&
				toolCall.output === undefined &&
				!toolCall.errorText,
		);
	};
	return {
		streamToolCalls,
		resolveStreamToolId,
		aliasStreamToolId,
		upsertStreamToolCall,
		appendStreamToolArguments,
		getStreamToolCalls,
		upsertReasoningTrace,
		upsertToolTrace,
		upsertResponseTrace,
		getTraceEvents,
		getPendingClientDatetimeToolCalls,
	};
}

export type ChatStreamToolTrace = ReturnType<typeof createChatStreamToolTrace>;
