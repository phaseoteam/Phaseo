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
	if (typeof holder?.reasoning === "string" && holder.reasoning) return holder.reasoning;
	if (typeof holder?.reasoning_content === "string" && holder.reasoning_content) return holder.reasoning_content;
	return undefined;
}

type ChoiceState = { token: string | null };
type StreamState = { requestId?: string; providerId?: string | null; model?: string | null; subqStates?: Map<number, ChoiceState> };

/**
 * Hold back a streamed encrypted token (it may arrive in several deltas) and emit
 * it as one sealed `reasoning.encrypted` entry once the reasoning ends: on the
 * first answer text, tool call or finish reason. The entry carries no `id`, so
 * Responses clients get it as the reasoning item's encrypted_content.
 */
export function normalizeSubqStreamChunk(chunk: any, state: StreamState): void {
	if (!Array.isArray(chunk?.choices)) return;
	const states = (state.subqStates ??= new Map());
	for (const choice of chunk.choices) {
		const index = Number(choice?.index ?? 0);
		const choiceState = states.get(index) ?? { token: null };
		states.set(index, choiceState);
		const delta = choice?.delta;
		if (delta && typeof delta === "object") {
			const piece = readReasoning(delta);
			if (piece !== undefined && (choiceState.token !== null || isSubqEncryptedReasoning(piece))) {
				choiceState.token = (choiceState.token ?? "") + piece;
				delete delta.reasoning;
				delete delta.reasoning_content;
			}
		}
		const reasoningEnded = Boolean(choice?.finish_reason)
			|| (typeof delta?.content === "string" && delta.content.length > 0)
			|| (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0);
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
