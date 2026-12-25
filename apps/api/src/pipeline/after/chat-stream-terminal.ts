// Purpose: Keep client Chat streams to chat.completion.chunk frames.
// Why: Executors end Chat streams with a full `object: "chat.completion"` snapshot. The
//      gateway reads it internally (finish reason, usage, response plugins, the buffered
//      materialiser and its reasoning_details), but it is not a chunk, and strict OpenAI
//      SDK consumers mis-handle it.
// How: At the client boundary only, replace the snapshot with the chunks a Chat stream
//      documents: any content the stream never delivered, one finish_reason per choice,
//      and the usage-only chunk (empty choices), followed by [DONE] as before. Reasoning
//      text goes out as both `reasoning_content` and `reasoning`, the two names Chat
//      clients read it under.

import { annotationKey, missingAnnotations } from "@protocols/shared/citations";

type ChoiceState = {
	annotations: Set<string>;
	delivered: Map<string, string | null>;
	argumentsByCall: Map<number, string | null>;
	retainedCharacters: number;
	sawFinish: boolean;
};

const MAX_ARGUMENT_CHARACTERS = 64 * 1024;
const MAX_TRACKED_CALLS = 1024;

function callIndex(call: any, position: number): number {
	return Number.isSafeInteger(call?.index) && call.index >= 0 ? call.index : position;
}

function observeCalls(calls: any[], state: ChoiceState) {
	const prefixes = state.argumentsByCall;
	for (const [position, call] of calls.entries()) {
		const index = callIndex(call, position);
		const previous = prefixes.get(index);
		if (previous === null || (previous === undefined && prefixes.size >= MAX_TRACKED_CALLS)) continue;
		const fragment = call?.function?.arguments ?? "";
		if (typeof fragment !== "string" || state.retainedCharacters + fragment.length > MAX_ARGUMENT_CHARACTERS) {
			state.retainedCharacters -= previous?.length ?? 0;
			prefixes.set(index, null);
			continue;
		}
		state.retainedCharacters += fragment.length;
		prefixes.set(index, (previous ?? "") + fragment);
	}
}

function missingCalls(calls: any[], state: ChoiceState) {
	const missing = [];
	for (const [position, call] of calls.entries()) {
		const index = callIndex(call, position);
		const prefix = state.argumentsByCall.get(index);
		if (prefix === undefined) {
			// After saturation, an untracked call may already have streamed.
			if (state.argumentsByCall.size < MAX_TRACKED_CALLS) missing.push({ ...call, index });
			continue;
		}
		const args = call?.function?.arguments;
		if (prefix !== null && typeof args === "string" && args.length > prefix.length && args.startsWith(prefix)) {
			missing.push({ index, function: { arguments: args.slice(prefix.length) } });
		}
	}
	return missing;
}

const DELTA_FIELDS = [
	"content",
	"refusal",
	"reasoning_content",
	"reasoning",
	"reasoning_details",
	"images",
	"audios",
] as const;

// Chunk-level fields copied from the snapshot onto every chunk built from it.
const CHUNK_FIELDS = new Set(["id", "created", "model", "nativeResponseId", "system_fingerprint", "service_tier"]);
// Fields of the snapshot object itself, not of a chunk.
const SNAPSHOT_ONLY_FIELDS = new Set(["object", "choices", "usage"]);

function hasValue(value: unknown): boolean {
	if (value === null || value === undefined) return false;
	if (typeof value === "string") return value.length > 0;
	if (Array.isArray(value)) return value.length > 0;
	return true;
}

/** The delta a choice would have streamed, built from its snapshot message. */
function messageToDelta(message: any, state: ChoiceState): Record<string, unknown> | null {
	if (!message || typeof message !== "object") return null;
	const delta: Record<string, unknown> = {};
	if (Array.isArray(message.annotations)) {
		const missing = missingAnnotations(message.annotations, state.annotations);
		if (missing.length) delta.annotations = missing;
	}
	if (Array.isArray(message.tool_calls)) {
		const calls = missingCalls(message.tool_calls, state);
		if (calls.length) delta.tool_calls = calls;
	}
	for (const field of DELTA_FIELDS) {
		if (!hasValue(message[field])) continue;
		const prefix = state.delivered.get(field === "reasoning" ? "reasoning_content" : field);
		if (prefix !== undefined) {
			const value = message[field];
			if (prefix && typeof value === "string" && value.startsWith(prefix) && value.length > prefix.length) {
				delta[field] = value.slice(prefix.length);
			}
			continue;
		}
		delta[field] = message[field];
	}
	if (Object.keys(delta).length === 0) return null;
	return { role: "assistant", ...delta };
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

/** A chunk whose reasoning deltas carry both `reasoning_content` and `reasoning`. */
export function withChatReasoningAliases(frame: any): any {
	if (frame?.object !== "chat.completion.chunk" || !Array.isArray(frame.choices)) return frame;
	let changed = false;
	const choices = frame.choices.map((choice: any) => {
		const delta = choice?.delta;
		if (!delta || typeof delta !== "object") return choice;
		// An empty string counts as absent, so the other name's text fills it.
		if (nonEmptyString(delta.reasoning_content) && !nonEmptyString(delta.reasoning)) {
			changed = true;
			return { ...choice, delta: { ...delta, reasoning: delta.reasoning_content } };
		}
		if (nonEmptyString(delta.reasoning) && !nonEmptyString(delta.reasoning_content)) {
			changed = true;
			return { ...choice, delta: { ...delta, reasoning_content: delta.reasoning } };
		}
		return choice;
	});
	return changed ? { ...frame, choices } : frame;
}

export type ChatStreamTerminal = {
	/**
	 * The frames a client receives for one client-bound frame: the frame itself, or,
	 * for a `chat.completion` snapshot, the chunks that complete the stream.
	 */
	expand(frame: any): any[];
};

export function createChatStreamTerminal(): ChatStreamTerminal {
	const choices = new Map<number, ChoiceState>();
	let sawUsage = false;
	const stateFor = (index: number): ChoiceState => {
		let state = choices.get(index);
		if (!state) {
			state = { annotations: new Set(), delivered: new Map(), argumentsByCall: new Map(), retainedCharacters: 0, sawFinish: false };
			choices.set(index, state);
		}
		return state;
	};

	const observe = (frame: any) => {
		if (frame?.object !== "chat.completion.chunk") return;
		for (const choice of Array.isArray(frame.choices) ? frame.choices : []) {
			const state = stateFor(typeof choice?.index === "number" ? choice.index : 0);
			const delta = choice?.delta;
			if (Array.isArray(delta?.annotations)) {
				for (const value of delta.annotations) state.annotations.add(annotationKey(value));
			}
			if (Array.isArray(delta?.tool_calls)) observeCalls(delta.tool_calls, state);
			for (const field of DELTA_FIELDS) {
				const value = delta?.[field];
				if (!hasValue(value) || (field === "reasoning" && hasValue(delta.reasoning_content))) continue;
				const key = field === "reasoning" ? "reasoning_content" : field;
				const prefix = state.delivered.get(key);
				// Bound retained text. Non-text and oversized fields only need a delivered marker.
				const canAppend = typeof value === "string" && prefix !== null &&
					(prefix?.length ?? 0) + value.length <= 64 * 1024;
				state.delivered.set(key, canAppend ? (prefix ?? "") + value : null);
			}
			if (choice?.finish_reason != null) state.sawFinish = true;
		}
		if (frame.usage) sawUsage = true;
	};

	const expand = (frame: any): any[] => {
		if (frame?.object !== "chat.completion") {
			observe(frame);
			return [withChatReasoningAliases(frame)];
		}
		const base: Record<string, unknown> = { object: "chat.completion.chunk" };
		const extras: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(frame)) {
			if (SNAPSHOT_ONLY_FIELDS.has(key)) continue;
			if (CHUNK_FIELDS.has(key)) base[key] = value;
			else extras[key] = value;
		}
		const snapshotChoices: any[] = Array.isArray(frame.choices) ? frame.choices : [];
		const indexOf = (choice: any) => (typeof choice?.index === "number" ? choice.index : 0);
		const out: any[] = [];
		for (const choice of snapshotChoices) {
			const index = indexOf(choice);
			const delta = messageToDelta(choice?.message, stateFor(index));
			if (delta) out.push({ ...base, choices: [{ index, delta, finish_reason: null }] });
		}
		const finishes = snapshotChoices
			.filter((choice) => !stateFor(indexOf(choice)).sawFinish)
			.map((choice) => ({
				index: indexOf(choice),
				delta: {},
				finish_reason: choice?.finish_reason ?? "stop",
				...(choice?.logprobs ? { logprobs: choice.logprobs } : {}),
			}));
		if (finishes.length > 0) out.push({ ...base, choices: finishes });
		if (frame.usage && !sawUsage) out.push({ ...base, choices: [], usage: frame.usage });
		// Gateway fields (meta, routing_diagnostics, upstream_request, citations, ...) ride
		// on the last chunk.
		if (Object.keys(extras).length > 0) {
			if (out.length > 0) out[out.length - 1] = { ...out[out.length - 1], ...extras };
			else out.push({ ...base, choices: [], ...extras });
		}
		for (const chunk of out) observe(chunk);
		return out.map(withChatReasoningAliases);
	};

	return { expand };
}
