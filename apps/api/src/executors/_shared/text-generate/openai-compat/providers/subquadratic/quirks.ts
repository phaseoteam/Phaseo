// Purpose: SubQ (Subquadratic) Chat Completions quirks.
// Why: SubQ Savant returns its reasoning as an opaque token (`rt1.0.…`) in
//      `message.reasoning` / `delta.reasoning`, which the shared path would show as
//      readable reasoning text. SubQ documents the field as "the model's reasoning"
//      (https://docs.subq.ai/endpoints/chat-completions-api/), but live replies carry
//      the encrypted token instead.
// How: The token becomes a sealed `reasoning.encrypted` entry in `reasoning_details`
//      (format subquadratic-v1), the same representation OpenAI encrypted_content and
//      Anthropic redacted_thinking use. Plain-text reasoning passes through unchanged.

import { SUBQUADRATIC_REASONING_FORMAT, sealReasoningState } from "@core/reasoning-state";
import type { ProviderQuirks } from "../../quirks/types";

/** SubQ's opaque reasoning token: `rt<major>.<minor>.<payload>`. */
const ENCRYPTED_REASONING = /^rt\d+\.\d+\./;

/** A start of reasoning that could still become the token's prefix (`r`, `rt1`, `rt1.0`, …). */
const PARTIAL_PREFIX = /^r(?:t(?:\d+(?:\.\d*)?)?)?$/;

export function isSubqEncryptedReasoning(value: unknown): value is string {
	return typeof value === "string" && ENCRYPTED_REASONING.test(value);
}

type Origin = { providerId?: string | null; model?: string | null };

function encryptedDetail(token: string, origin: Origin, id?: string): Record<string, unknown> {
	return {
		...(id ? { id } : {}),
		index: 0,
		type: "reasoning.encrypted",
		data: sealReasoningState({
			format: SUBQUADRATIC_REASONING_FORMAT,
			kind: "encrypted",
			value: token,
			...(origin.model ? { model: origin.model } : {}),
			...(origin.providerId ? { provider: origin.providerId } : {}),
		}),
		format: SUBQUADRATIC_REASONING_FORMAT,
	};
}

function readReasoning(holder: any): string | undefined {
	return readReasoningField(holder)?.value;
}

function readReasoningField(holder: any): { field: ReasoningField; value: string } | undefined {
	if (typeof holder?.reasoning === "string" && holder.reasoning) return { field: "reasoning", value: holder.reasoning };
	if (typeof holder?.reasoning_content === "string" && holder.reasoning_content) {
		return { field: "reasoning_content", value: holder.reasoning_content };
	}
	return undefined;
}

type ReasoningField = "reasoning" | "reasoning_content";
/**
 * token: the encrypted token so far (null until classified as one).
 * pending: reasoning held back because it could still become the token's prefix.
 */
type ChoiceState = { token: string | null; pending: string; pendingField: ReasoningField };
type StreamState = { requestId?: string; providerId?: string | null; model?: string | null; subqStates?: Map<number, ChoiceState> };

/**
 * Hold back a streamed encrypted token (it may arrive in several deltas) and emit
 * it as one sealed `reasoning.encrypted` entry once the reasoning ends: on the
 * first answer text, tool call or finish reason. The entry carries no `id`, so
 * Responses clients get it as the reasoning item's encrypted_content.
 *
 * The `rt<n>.<n>.` prefix itself may be split (`"rt1"` then `".0.…"`), so
 * reasoning that could still become it is held back until it either completes the
 * prefix or rules it out; ruled-out text is released as plain reasoning.
 */
export function normalizeSubqStreamChunk(chunk: any, state: StreamState): void {
	if (!Array.isArray(chunk?.choices)) return;
	const states = (state.subqStates ??= new Map());
	for (const choice of chunk.choices) {
		const index = Number(choice?.index ?? 0);
		const choiceState: ChoiceState = states.get(index) ?? { token: null, pending: "", pendingField: "reasoning" };
		states.set(index, choiceState);
		const delta = choice?.delta;
		if (delta && typeof delta === "object") {
			const piece = readReasoningField(delta);
			if (piece && choiceState.token !== null) {
				choiceState.token += piece.value;
				delete delta.reasoning;
				delete delta.reasoning_content;
			} else if (piece) {
				const text = choiceState.pending + piece.value;
				delete delta.reasoning;
				delete delta.reasoning_content;
				if (isSubqEncryptedReasoning(text)) {
					choiceState.token = text;
					choiceState.pending = "";
				} else if (PARTIAL_PREFIX.test(text)) {
					choiceState.pending = text;
					choiceState.pendingField = piece.field;
				} else {
					// Ruled out: plain reasoning, including anything held back.
					delta[piece.field] = text;
					choiceState.pending = "";
				}
			}
		}
		const reasoningEnded = Boolean(choice?.finish_reason)
			|| (typeof delta?.content === "string" && delta.content.length > 0)
			|| (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0);
		if (choiceState.pending && reasoningEnded) {
			// The reasoning ended before the prefix completed: it was plain text.
			choice.delta ??= {};
			choice.delta[choiceState.pendingField] = choiceState.pending;
			choiceState.pending = "";
		}
		if (choiceState.token && reasoningEnded) {
			choice.delta ??= {};
			choice.delta.reasoning_details = [
				...(Array.isArray(choice.delta.reasoning_details) ? choice.delta.reasoning_details : []),
				encryptedDetail(choiceState.token, state),
			];
			choiceState.token = "";
		}
	}
}

export const subquadraticQuirks: ProviderQuirks = {
	extractReasoning: ({ choice, rawContent, providerId, model }) => {
		const message = choice?.message;
		const token = readReasoning(message);
		if (message && isSubqEncryptedReasoning(token)) {
			delete message.reasoning;
			delete message.reasoning_content;
			// Read back by the shared sealed-reasoning step as an encrypted reasoning part.
			message.reasoning_details = [
				...(Array.isArray(message.reasoning_details) ? message.reasoning_details : []),
				encryptedDetail(token, { providerId, model }, "subq-reasoning-1"),
			];
		}
		return { main: rawContent, reasoning: [] };
	},
	transformStreamChunk: ({ chunk, accumulated }) => normalizeSubqStreamChunk(chunk, accumulated ?? {}),
};
