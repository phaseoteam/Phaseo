// Purpose: Shared OpenAI-compatible text adapter and transformations.
// Why: Consolidates OpenAI-style quirks across many providers.
// How: Maps IR to OpenAI formats and normalizes streaming events.

// Z.AI (GLM) Provider Quirks
// Handles thinking mode activation and reasoning_content extraction

import type { ProviderQuirks } from "../../quirks/types";
import { isMandatoryThinkingGlm, mandatoryThinkingGlmEffort } from "./glm-reasoning";

export const zaiQuirks: ProviderQuirks = {
	transformRequest: ({ request, ir, model }) => {
		const zaiOptions = (ir.vendor as any)?.zai;
		if (typeof zaiOptions?.tool_stream === "boolean") {
			request.tool_stream = zaiOptions.tool_stream;
		}
		// Z.AI chat compatibility docs do not define a "developer" role.
		// Normalize it to "system" before upstream dispatch.
		if (Array.isArray(request.messages)) {
			request.messages = request.messages.map((msg: any) =>
				msg?.role === "developer"
					? { ...msg, role: "system" }
					: msg,
			);
		}

		if (isMandatoryThinkingGlm(String(request.model ?? model ?? ir.model ?? ""))) {
			request.thinking = {
				type: "enabled",
				clear_thinking: false,
			};
			const effort = mandatoryThinkingGlmEffort(ir.reasoning);
			if (effort) request.reasoning_effort = effort;
			return;
		}

		// Older Z.AI models support a boolean thinking toggle via reasoning.enabled.
		// Keep effort-based fallback for older calls, but treat enabled=false as authoritative.
		const reasoningEnabled =
			ir.reasoning?.enabled ??
			(typeof ir.reasoning?.effort === "string" ? ir.reasoning.effort !== "none" : undefined);

		if (reasoningEnabled) {
			request.thinking = {
				type: "enabled",
				clear_thinking: false, // Preserve reasoning from previous turns (recommended)
			};
		} else if (reasoningEnabled === false) {
			request.thinking = {
				type: "disabled",
				clear_thinking: false,
			};
		}

		// GLM-5.2 accepts only high/max reasoning levels. Preserve the
		// requested intent while mapping the generic lower levels to high.
		if (String(model ?? "").toLowerCase() === "glm-5.2") {
			const effort = ir.reasoning?.effort;
			if (typeof effort === "string") {
				request.reasoning_effort = effort === "none"
					? "none"
					: effort === "max" || effort === "xhigh"
						? "max"
						: "high";
			} else if (ir.reasoning?.enabled === false) {
				request.reasoning_effort = "none";
			} else if (ir.reasoning?.enabled === true) {
				request.reasoning_effort = "max";
			}
		}
	},

	extractReasoning: ({ choice, rawContent }) => {
		const reasoningContent = choice.message?.reasoning_content;

		if (typeof reasoningContent === "string" && reasoningContent.length > 0) {
			return {
				main: rawContent,
				reasoning: [reasoningContent],
			};
		}

		return {
			main: rawContent,
			reasoning: [],
		};
	},

	normalizeResponse: ({ response }) => {
		// For Responses API: Z.AI returns multiple message items instead of reasoning + message
		// The first message is reasoning, the second is the actual answer
		const outputItems = response.output_items || response.output;

		if (!Array.isArray(outputItems) || outputItems.length < 2) {
			return; // Not a multi-message response
		}

		// Check if we have multiple consecutive message items (Z.AI pattern)
		const messageItems = outputItems.filter((item: any) => item.type === "message");

		if (messageItems.length >= 2) {
			// Convert the first message to a reasoning item
			const firstMessageIndex = outputItems.findIndex((item: any) => item.type === "message");

			if (firstMessageIndex !== -1) {
				// Transform to reasoning type - keep all other fields
				outputItems[firstMessageIndex].type = "reasoning";
			}
		}
	},

	transformStreamChunk: ({ chunk, accumulated }) => {
		if (!chunk || !Array.isArray(chunk.choices)) return;
		const requestId = accumulated.requestId ?? "req";
		const stateMap = (accumulated.choiceStates ??= new Map<number, { reasoningChunks: string[] }>());

		const isFinal =
			chunk.object === "chat.completion" ||
			(Array.isArray(chunk.choices) && chunk.choices.some((c: any) => c?.finish_reason));

		for (const choice of chunk.choices) {
			const idx = Number(choice.index ?? 0);
			const state = stateMap.get(idx) ?? { reasoningChunks: [] };
			if (!stateMap.has(idx)) stateMap.set(idx, state);

			if (typeof choice.delta?.reasoning_content === "string") {
				state.reasoningChunks.push(choice.delta.reasoning_content);
			}

			if (isFinal) {
				const reasoning = state.reasoningChunks.length
					? state.reasoningChunks.join("")
					: choice.message?.reasoning_content;
				if (!reasoning) continue;
				choice.message ??= {};
				choice.message.reasoning_content ??= reasoning;
				if (!choice.message.reasoning_details) {
					choice.message.reasoning_details = state.reasoningChunks.length
						? state.reasoningChunks.map((text, index) => ({
							id: `${requestId}-reasoning-${idx}-${index + 1}`,
							index,
							type: "text",
							text,
						}))
						: [{
							id: `${requestId}-reasoning-${idx}-1`,
							index: 0,
							type: "text",
							text: reasoning,
						}];
				}
			}
		}
	},
};
