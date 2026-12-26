// Purpose: Executor for google-ai-studio / text-generate.
// Why: Isolates provider-specific behavior per capability.
// How: Transforms IR and calls the provider API for this capability.

// Google AI Studio Text Generation Executor
// Documentation: https://ai.google.dev/gemini-api/docs/text-generation
// Uses Google's native Gemini API format (NOT OpenAI-compatible)

import type { IRChatRequest, IRChatResponse, IRContentPart, IRChoice, IRStreamChunk, IRStreamDelta, IRToolCall, IRUsage } from "@core/ir";
import type { Bill, ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import type { ProviderExecutor } from "../../types";
import { buildTextExecutor, cherryPickIRParams } from "@executors/_shared/text-generate/shared";
import { getBindings } from "@/runtime/env";
import { resolveProviderKey } from "@providers/keys";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { bufferStreamToIR, resolveStreamForProtocol } from "@executors/_shared/text-generate/openai-compat";
import { withNormalizedReasoning } from "./normalize-reasoning";
import { irPartsToGeminiParts } from "../../google/shared/media";
import {
	appendGeminiFunctionResponse,
	geminiFunctionResponsePart,
	geminiFunctionCallId,
	geminiReplayableAssistantParts,
	geminiThoughtPartToIR,
	geminiSignedTextPartsToIR,
	irToolCallsToGeminiParts,
	withoutEmptyGeminiTextParts,
	GEMINI_SKIP_THOUGHT_SIGNATURE,
	requiresGeminiFunctionCallSignature,
} from "../../google/shared/function-history";
import { normalizeGoogleModelSlug, resolveGoogleModelCandidates } from "../../google/shared/model";
import { applyGoogleOutputTokenFallback, applyOpenAIUsageFallback, applyStreamedOutputTokenFallback } from "../../google/shared/usage-fallback";
import {
	getDefaultGoogleThinkingLevel,
	getLowestGoogleThinkingLevel,
	modelRejectsGoogleThinkingBudget,
	modelSupportsGoogleThinkingLevels,
	resolveGoogleThinkingLevelForEffort,
} from "../../google/shared/thinking";
import { googleUsageMetadataToIRUsage } from "@providers/google-ai-studio/usage";
import { normalizeGoogleServiceTier } from "../../google/shared/service-tier";
import { encodeOpenAIChatResponse } from "@protocols/openai-chat/encode";
import { geminiGroundingToAnnotations, geminiPartCitations, geminiTextStarts, toChatAnnotations } from "@protocols/shared/citations";
import { createSyntheticResponsesStreamFromIR } from "@executors/_shared/text-generate/synthetic-responses-stream";
import { buildSyntheticServerToolStream } from "@pipeline/surfaces/server-tools.stream";
import { sanitizeGeminiSchema } from "@executors/google/shared/schema";
import { GeminiArgumentStream } from "@executors/google/shared/function-call-stream";
import { supportsTextProviderInteractionsModel } from "@providers/textProfiles";
import { GOOGLE_REASONING_FORMAT, canReplayReasoning, sealReasoningState } from "@core/reasoning-state";

const DEFAULT_LYRIA_RETRY_ATTEMPTS = 3;
const DEFAULT_LYRIA_RETRY_DELAY_MS = 300;

function parsePositiveInt(value: unknown, fallback: number): number {
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed < 1) return fallback;
	return Math.floor(parsed);
}

function isLyriaModelName(value: string): boolean {
	return String(value ?? "").toLowerCase().includes("lyria-3");
}

function isGeminiImageModelName(value: string): boolean {
	const normalized = String(value ?? "").toLowerCase();
	return (
		normalized.includes("gemini-2-5-flash-image") ||
		normalized.includes("gemini-2.5-flash-image") ||
		normalized.includes("gemini-3-pro-image-preview") ||
		normalized.includes("image-preview") ||
		normalized.includes("flash-image")
	);
}

function supportsInteractionsThinkingLevels(value: string): boolean {
	const normalized = String(value ?? "").toLowerCase();
	return modelSupportsGoogleThinkingLevels(value) || normalized.includes("gemini-2.5");
}

export function supportsGoogleInteractions(value: string): boolean {
	return supportsTextProviderInteractionsModel(
		"google-ai-studio",
		normalizeGoogleModelSlug(value).toLowerCase(),
	);
}

function hasUsableIRResponse(response: IRChatResponse | undefined): boolean {
	if (!response?.choices?.length) return false;
	return response.choices.some((choice) => {
		if (choice.finishReason === "content_filter") return true;
		if ((choice.message?.toolCalls?.length ?? 0) > 0) return true;
		return (choice.message?.content ?? []).some((part: any) => {
			if (!part || typeof part !== "object") return false;
			if (typeof part.text === "string" && part.text.trim().length > 0) return true;
			return (
				(typeof part.data === "string" && part.data.length > 0) ||
				(typeof part.url === "string" && part.url.length > 0)
			);
		});
	});
}

function isRetryableGoogleStatus(status: number): boolean {
	return status === 429 || status >= 500;
}

async function sleep(ms: number): Promise<void> {
	if (!Number.isFinite(ms) || ms <= 0) return;
	await new Promise((resolve) => setTimeout(resolve, ms));
}

async function irToLegacyGemini(
	ir: IRChatRequest,
	modelOverride?: string | null,
	upstreamTiming?: ExecutorExecuteArgs["upstreamTiming"],
): Promise<any> {
	const contents: any[] = [];
	const systemInstructionParts: any[] = [];
	const toolNamesById = new Map<string, string>();

	for (const message of ir.messages) {
		if (message.role !== "assistant") continue;
		for (const toolCall of message.toolCalls ?? []) {
			if (toolCall.id && toolCall.name) toolNamesById.set(toolCall.id, toolCall.name);
		}
	}

	for (const message of ir.messages) {
		if (message.role === "system" || message.role === "developer") {
			systemInstructionParts.push(...await irPartsToGeminiParts(message.content, { preserveReasoningAsThought: true, upstreamTiming }));
			continue;
		}

		if (message.role === "user" || message.role === "assistant") {
			const sourceParts = message.role === "assistant"
				? geminiReplayableAssistantParts(message.content, { providerId: "google-ai-studio", model: modelOverride ?? ir.model })
				: message.content;
			const contentParts = await irPartsToGeminiParts(sourceParts, { preserveReasoningAsThought: true, upstreamTiming });
			const parts = message.role === "assistant"
				? [...withoutEmptyGeminiTextParts(contentParts), ...irToolCallsToGeminiParts(message.toolCalls, modelOverride ?? ir.model, "google-ai-studio")]
				: contentParts;
			if (message.role === "user" || parts.length > 0) {
				contents.push({ role: message.role === "assistant" ? "model" : "user", parts });
			}
			continue;
		}

		if (message.role === "tool") {
			for (const toolResult of message.toolResults) {
				let response: any = toolResult.content;
				if (typeof response === "string") {
					try {
						response = JSON.parse(response);
					} catch {
						response = { content: response };
					}
				}
				appendGeminiFunctionResponse(contents, geminiFunctionResponsePart(
					toolResult.toolCallId,
					toolNamesById.get(toolResult.toolCallId) ?? toolResult.toolCallId,
					response,
				));
			}
		}
	}

	const request: any = { contents };
	const serviceTier = normalizeGoogleServiceTier(ir.serviceTier);
	if (serviceTier) request.serviceTier = serviceTier;
	if (ir.googleCachedContent !== undefined) request.cachedContent = ir.googleCachedContent;
	if (systemInstructionParts.length > 0) request.systemInstruction = { parts: systemInstructionParts };

	const generationConfig: any = {};
	if (ir.temperature !== undefined) generationConfig.temperature = ir.temperature;
	if (ir.maxTokens !== undefined) generationConfig.maxOutputTokens = ir.maxTokens;
	if (ir.topP !== undefined) generationConfig.topP = ir.topP;
	if (ir.topK !== undefined) generationConfig.topK = ir.topK;
	if (ir.stop) generationConfig.stopSequences = Array.isArray(ir.stop) ? ir.stop : [ir.stop];
	// GenerationConfig.seed (https://ai.google.dev/api/generate-content#generationconfig).
	if (ir.seed !== undefined) generationConfig.seed = ir.seed;

	const modelName = modelOverride ?? ir.model;
	const supportsThinkingLevel = modelSupportsGoogleThinkingLevels(modelName ?? "");
	const defaultThinkingLevel = getDefaultGoogleThinkingLevel(modelName ?? "");
	const hasRequestedThinkingConfig = Boolean(
		ir.reasoning?.enabled ||
		ir.reasoning?.effort ||
		ir.reasoning?.maxTokens !== undefined ||
		ir.reasoning?.includeThoughts !== undefined,
	);
	if (hasRequestedThinkingConfig || defaultThinkingLevel || (supportsThinkingLevel && ir.reasoning?.enabled === false)) {
		const explicitlyDisabled = ir.reasoning?.enabled === false || ir.reasoning?.effort === "none";
		const thinkingConfig: any = {
			includeThoughts: explicitlyDisabled
				? false
				: hasRequestedThinkingConfig
					? ir.reasoning?.includeThoughts ?? true
					: false,
		};
		// An explicit token budget with no effort is forwarded unchanged, as on Vertex, unless the
		// model rejects budgets (Argon, Carbon). Google then accepts it or returns an explicit 400;
		// rewriting it as a level would drop the caller's limit without a signal.
		const forwardBudget = !explicitlyDisabled
			&& !ir.reasoning?.effort
			&& ir.reasoning?.maxTokens !== undefined
			&& !modelRejectsGoogleThinkingBudget(modelName ?? "");
		if (supportsThinkingLevel && !forwardBudget) {
			const requestedLevel = explicitlyDisabled
				? getLowestGoogleThinkingLevel(modelName ?? "")
				: resolveGoogleThinkingLevelForEffort(modelName ?? "", ir.reasoning?.effort)
					?? (ir.reasoning?.enabled || Number(ir.reasoning?.maxTokens ?? 0) > 0 ? "HIGH" : undefined)
					?? defaultThinkingLevel;
			if (requestedLevel) thinkingConfig.thinkingLevel = requestedLevel;
		} else if (ir.reasoning?.maxTokens !== undefined) {
			thinkingConfig.thinkingBudget = ir.reasoning.maxTokens;
		} else if (ir.reasoning?.enabled) {
			thinkingConfig.thinkingBudget = -1;
		}
		generationConfig.thinkingConfig = thinkingConfig;
	}

	if (ir.responseFormat?.type === "json_object") {
		generationConfig.responseMimeType = "application/json";
	} else if (ir.responseFormat?.type === "json_schema") {
		generationConfig.responseMimeType = "application/json";
		generationConfig.responseSchema = ir.responseFormat.schema;
	}

	const modalities = (ir.modalities ?? [])
		.map((modality) => String(modality).toUpperCase())
		.filter((modality) => modality === "TEXT" || modality === "IMAGE" || modality === "AUDIO");
	if (modalities.length > 0) generationConfig.responseModalities = modalities;

	if (ir.imageConfig) {
		const imageConfig: any = {};
		if (ir.imageConfig.aspectRatio) imageConfig.aspectRatio = ir.imageConfig.aspectRatio;
		if (ir.imageConfig.imageSize) imageConfig.imageSize = ir.imageConfig.imageSize;
		if (typeof ir.imageConfig.includeRaiReason === "boolean") imageConfig.includeRaiReason = ir.imageConfig.includeRaiReason;
		if (ir.imageConfig.referenceImages?.length) imageConfig.referenceImages = ir.imageConfig.referenceImages;
		if (Object.keys(imageConfig).length > 0) generationConfig.imageConfig = imageConfig;
	}

	if (Object.keys(generationConfig).length > 0) request.generationConfig = generationConfig;

	if (ir.tools?.length) {
		request.tools = [{ functionDeclarations: ir.tools.map((tool) => ({
			name: tool.name,
			description: tool.description,
			parameters: sanitizeGeminiSchema(tool.parameters),
		})) }];
		if (ir.toolChoice === "auto") request.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
		if (ir.toolChoice === "none") request.toolConfig = { functionCallingConfig: { mode: "NONE" } };
		if (ir.toolChoice === "required") request.toolConfig = { functionCallingConfig: { mode: "ANY" } };
		if (typeof ir.toolChoice === "object" && "name" in ir.toolChoice) {
			request.toolConfig = { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [ir.toolChoice.name] } };
		}
	}

	return request;
}

/**
 * Transform IR request to Google's Interactions API format.
 *
 * Interactions uses:
 * - `input` as content blocks, steps, turns, or text
 * - `system_instruction` as a plain string
 * - `generation_config` with snake_case parameter names
 * - `model` in the JSON body
 */
export async function irToGemini(
	ir: IRChatRequest,
	modelOverride?: string | null,
	upstreamTiming?: ExecutorExecuteArgs["upstreamTiming"],
): Promise<any> {
	const input: any[] = [];
	const systemInstructionParts: string[] = [];
	const toolNamesById = new Map<string, string>();
	const previousInteractionId = resolvePreviousInteractionId(ir);

	const messagesToMap = previousInteractionId && ir.messages.length > 0
		? [ir.messages[ir.messages.length - 1]]
		: ir.messages;

	for (const msg of ir.messages) {
		if (msg.role !== "assistant" || !Array.isArray(msg.toolCalls)) continue;
		for (const toolCall of msg.toolCalls) {
			if (!toolCall?.id || !toolCall?.name) continue;
			toolNamesById.set(toolCall.id, toolCall.name);
		}
	}

	for (const msg of messagesToMap) {
		if (msg.role === "system" || msg.role === "developer") {
			const text = await irPartsToPlainText(msg.content, upstreamTiming);
			if (text) systemInstructionParts.push(text);
		} else if (msg.role === "user") {
			input.push({
				type: "user_input",
				content: await irPartsToInteractionContent(msg.content, upstreamTiming),
			});
		} else if (msg.role === "assistant") {
			const target = { providerId: "google-ai-studio", model: modelOverride ?? ir.model };
			const replayable = geminiReplayableAssistantParts(msg.content, target);
			const toolCallIds = new Set((msg.toolCalls ?? []).map((call) => call.id));
			const thoughtStep = (part: Extract<IRContentPart, { type: "reasoning_text" }>) => {
				const summaryText = part.summary || part.text;
				return {
					type: "thought",
					...(part.thoughtSignature ? { signature: part.thoughtSignature } : {}),
					// Interactions takes a thought summary as a list of content items.
					...(summaryText ? { summary: [{ type: "text", text: summaryText }] } : {}),
				};
			};
			// Stateless Interactions needs every model-generated step back in
			// order, with its signature: thoughts, then output and calls.
			// https://ai.google.dev/gemini-api/docs/interactions/function-calling
			for (const part of replayable) {
				// A generateContent text signature has no Interactions step to go on.
				if (part.type !== "reasoning_text" || part.signsText) continue;
				if (part.beforeToolCallId && toolCallIds.has(part.beforeToolCallId)) continue;
				input.push(thoughtStep(part));
			}
			const outputContent = await irPartsToInteractionContent(
				replayable.filter((part) => part.type !== "reasoning_text"),
				upstreamTiming,
			);
			if (outputContent.length > 0) {
				input.push({
					type: "model_output",
					content: outputContent,
				});
			}
			if (Array.isArray(msg.toolCalls)) {
				// A client that dropped reasoning sends calls with no signed thought before them,
				// which stateless Interactions rejects (400 "Request contains an invalid argument",
				// seen live 2026-11-13). A thought step carrying Google's skip value is accepted,
				// as generateContent accepts it on the first functionCall.
				// https://ai.google.dev/gemini-api/docs/thought-signatures
				const signed = replayable.some((part) => part.type === "reasoning_text" && Boolean(part.thoughtSignature))
					|| msg.toolCalls.some((call) => call.thoughtSignature && canReplayReasoning(
						{ format: GOOGLE_REASONING_FORMAT, model: call.thoughtSignatureModel },
						target,
					));
				if (msg.toolCalls.length > 0 && !signed && requiresGeminiFunctionCallSignature(target.model)) {
					input.push({ type: "thought", signature: GEMINI_SKIP_THOUGHT_SIGNATURE });
				}
				for (const toolCall of msg.toolCalls) {
					for (const part of replayable) {
						if (part.type === "reasoning_text" && part.beforeToolCallId === toolCall.id) input.push(thoughtStep(part));
					}
					const signature = toolCall.thoughtSignature && canReplayReasoning(
						{ format: GOOGLE_REASONING_FORMAT, model: toolCall.thoughtSignatureModel },
						target,
					)
						? toolCall.thoughtSignature
						: undefined;
					input.push({
						type: "function_call",
						id: toolCall.id,
						name: toolCall.name,
						arguments: parseToolCallArguments(toolCall.arguments),
						...(signature ? { signature } : {}),
					});
				}
			}
		} else if (msg.role === "tool") {
			for (const toolResult of msg.toolResults) {
				const resultText = typeof toolResult.content === "string"
					? toolResult.content
					: JSON.stringify(toolResult.content);
				input.push({
					type: "function_result",
					call_id: toolResult.toolCallId,
					name: toolNamesById.get(toolResult.toolCallId) ?? toolResult.toolCallId,
					is_error: toolResult.isError,
					result: [{ type: "text", text: resultText }],
				});
			}
		}
	}

	const request: any = {
		model: modelOverride ?? ir.model,
		input,
		store: Boolean(ir.store === true || previousInteractionId || ir.background),
	};

	if (previousInteractionId) {
		request.previous_interaction_id = previousInteractionId;
	}
	if (ir.background !== undefined) {
		request.background = ir.background;
	}
	const serviceTier = normalizeGoogleServiceTier(ir.serviceTier);
	if (serviceTier) {
		request.service_tier = serviceTier;
	}

	const generationConfig: any = {};

	if (ir.maxTokens !== undefined) generationConfig.max_output_tokens = ir.maxTokens;
	if (ir.seed !== undefined) generationConfig.seed = ir.seed;
	if (ir.stop) {
		generationConfig.stop_sequences = Array.isArray(ir.stop) ? ir.stop : [ir.stop];
	}

	const hasRequestedThinkingConfig = Boolean(
		ir.reasoning?.enabled ||
		ir.reasoning?.effort ||
		(ir.reasoning?.maxTokens !== undefined) ||
		(ir.reasoning?.includeThoughts !== undefined),
	);
	const defaultThinkingLevel = getDefaultGoogleThinkingLevel(modelOverride ?? ir.model);
	const thinkingModelName = modelOverride ?? ir.model;
	const explicitlyDisabledThinking = ir.reasoning?.enabled === false || ir.reasoning?.effort === "none";
	// Disabled thinking is sent as the lowest level, as on generateContent; otherwise the
	// model would think at its default.
	if (hasRequestedThinkingConfig || defaultThinkingLevel || (explicitlyDisabledThinking && supportsInteractionsThinkingLevels(thinkingModelName ?? ""))) {
		const modelName = thinkingModelName;
		const supportsThinkingLevel = supportsInteractionsThinkingLevels(modelName ?? "");
		const explicitlyDisabled = explicitlyDisabledThinking;
		if (supportsThinkingLevel) {
			// Gemini 2.5 takes low, medium and high on Interactions; 2.5 Flash-Lite does not
			// think unless asked (https://ai.google.dev/gemini-api/docs/thinking).
			const lowerModelName = String(modelName ?? "").toLowerCase();
			const isGemini25 = lowerModelName.includes("gemini-2.5");
			const level = explicitlyDisabled
				? isGemini25
					? lowerModelName.includes("flash-lite") ? undefined : "LOW"
					: getLowestGoogleThinkingLevel(modelName ?? "")
				: resolveGoogleThinkingLevelForEffort(modelName ?? "", ir.reasoning?.effort)
					?? (isGemini25
						? ({ minimal: "LOW", low: "LOW", medium: "MEDIUM", high: "HIGH", xhigh: "HIGH", max: "HIGH" } as const)[ir.reasoning?.effort as "minimal" | "low" | "medium" | "high" | "xhigh" | "max"]
						: undefined)
					?? (ir.reasoning?.enabled ? "HIGH" : undefined)
					?? getDefaultGoogleThinkingLevel(modelName ?? "");
			if (level) generationConfig.thinking_level = level.toLowerCase();
		}

		generationConfig.thinking_summaries = explicitlyDisabled ||
			ir.reasoning?.includeThoughts === false ||
			(!hasRequestedThinkingConfig && defaultThinkingLevel)
			? "none"
			: "auto";
	}

	const responseFormatEntries: any[] = [];
	if (ir.responseFormat) {
		if (ir.responseFormat.type === "json_object") {
			responseFormatEntries.push({ type: "text", mime_type: "application/json" });
		} else if (ir.responseFormat.type === "json_schema") {
			responseFormatEntries.push({
				type: "text",
				mime_type: "application/json",
				schema: ir.responseFormat.schema,
			});
			const schemaText = (() => {
				try {
					return JSON.stringify(ir.responseFormat?.schema ?? {});
				} catch {
					return "";
				}
				})();
			if (schemaText) {
				const schemaInstruction =
					`Return only valid JSON that matches this schema exactly: ${schemaText}. ` +
					"Do not include markdown or any extra text.";
				systemInstructionParts.push(schemaInstruction);
			}
		}
	}

	const requestedModalities = Array.isArray(ir.modalities) && ir.modalities.length > 0
		? ir.modalities
		: isGeminiImageModelName(modelOverride ?? ir.model)
			? (["text", "image"] as const)
			: [];
	let mappedResponseModalities: string[] = [];
	if (requestedModalities.length > 0) {
		const mapped = requestedModalities
			.map((mode) => (typeof mode === "string" ? mode.toLowerCase() : ""))
			.filter((mode) => mode === "text" || mode === "image" || mode === "audio");
		if (mapped.length > 0) {
			mappedResponseModalities = mapped;
		}
	}

	if (ir.imageConfig) {
		const imageFormat: any = {
			type: "image",
			mime_type: "image/jpeg",
			delivery: "inline",
		};

		if (ir.imageConfig.aspectRatio) {
			imageFormat.aspect_ratio = ir.imageConfig.aspectRatio;
		}

		if (ir.imageConfig.imageSize) {
			imageFormat.image_size = ir.imageConfig.imageSize === "0.5K"
				? "512"
				: ir.imageConfig.imageSize;
		}

		responseFormatEntries.push(imageFormat);
	}

	if (mappedResponseModalities.includes("image") && !responseFormatEntries.some((entry) => entry?.type === "image")) {
		responseFormatEntries.push({
			type: "image",
			mime_type: "image/jpeg",
			delivery: "inline",
		});
	}
	if (mappedResponseModalities.includes("audio") && !responseFormatEntries.some((entry) => entry?.type === "audio")) {
		responseFormatEntries.push({
			type: "audio",
			delivery: "inline",
		});
	}

	if (Object.keys(generationConfig).length > 0) {
		request.generation_config = generationConfig;
	}

	if (systemInstructionParts.length > 0) {
		request.system_instruction = systemInstructionParts.join("\n\n");
	}

	if (responseFormatEntries.length === 1) {
		request.response_format = responseFormatEntries[0];
	} else if (responseFormatEntries.length > 1) {
		request.response_format = responseFormatEntries;
	}

	if (ir.tools && ir.tools.length > 0) {
		request.tools = ir.tools.map(tool => ({
			type: "function",
			name: tool.name,
			description: tool.description,
			parameters: sanitizeGeminiSchema(tool.parameters),
		}));

		if (ir.toolChoice) {
			if (ir.toolChoice === "auto") {
				generationConfig.tool_choice = "auto";
			} else if (ir.toolChoice === "none") {
				generationConfig.tool_choice = "none";
			} else if (ir.toolChoice === "required") {
				generationConfig.tool_choice = "any";
			} else if (typeof ir.toolChoice === "object" && "name" in ir.toolChoice) {
				generationConfig.tool_choice = {
					allowed_tools: {
						mode: "any",
						tools: [ir.toolChoice.name],
					},
				};
			}
			request.generation_config = generationConfig;
		}
	}

	return request;
}

async function irPartsToPlainText(
	parts: IRContentPart[],
	upstreamTiming?: ExecutorExecuteArgs["upstreamTiming"],
): Promise<string> {
	const mapped = await irPartsToGeminiParts(parts, { preserveReasoningAsThought: true, upstreamTiming });
	return mapped
		.map((part) => {
			if (typeof part?.text === "string") return part.text;
			if (part?.inline_data?.mime_type) return `[${part.inline_data.mime_type} omitted from system instruction]`;
			if (part?.file_data?.file_uri) return `[file: ${part.file_data.file_uri}]`;
			try {
				return JSON.stringify(part);
			} catch {
				return "";
			}
		})
		.filter((text) => text.length > 0)
		.join("\n");
}

async function irPartsToInteractionContent(
	parts: IRContentPart[],
	upstreamTiming?: ExecutorExecuteArgs["upstreamTiming"],
): Promise<any[]> {
	const mapped = await irPartsToGeminiParts(parts, { preserveReasoningAsThought: true, upstreamTiming });
	const content: any[] = [];

	for (const part of mapped) {
		content.push(...geminiPartToInteractionContent(part));
	}

	return content;
}

function geminiPartToInteractionContent(part: any): any[] {
	if (!part || typeof part !== "object") return [];
	if (typeof part.text === "string") {
		// Interactions rejects an empty text item ("Missing text in content of
		// type text"); Chat clients send content: "" next to their tool calls.
		return part.text ? [{ type: "text", text: part.text }] : [];
	}

	const inlineData = normalizeGeminiInlineData(part);
	if (inlineData?.data) {
		const mimeType = inlineData.mime_type || "application/octet-stream";
		if (mimeType.startsWith("image/")) {
			return [{
				type: "image",
				mime_type: mimeType,
				data: inlineData.data,
			}];
		}
		if (mimeType.startsWith("audio/")) {
			return [{
				type: "audio",
				mime_type: mimeType,
				data: inlineData.data,
			}];
		}
		if (mimeType.startsWith("video/")) {
			return [{
				type: "video",
				mime_type: mimeType,
				data: inlineData.data,
			}];
		}
		return [{
			type: "document",
			mime_type: mimeType,
			data: inlineData.data,
		}];
	}

	if (part.file_data?.file_uri) {
		const mimeType = part.file_data.mime_type || "application/octet-stream";
		const mediaType =
			mimeType.startsWith("image/")
				? "image"
				: mimeType.startsWith("audio/")
					? "audio"
					: mimeType.startsWith("video/")
						? "video"
						: "document";
		return [{
			type: mediaType,
			mime_type: mimeType,
			uri: part.file_data.file_uri,
		}];
	}

	return [];
}

function parseToolCallArguments(value: string): Record<string, any> {
	if (!value) return {};
	try {
		const parsed = JSON.parse(value);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? parsed
			: { value: parsed };
	} catch {
		return { value };
	}
}

function resolvePreviousInteractionId(ir: IRChatRequest): string | undefined {
	const vendorGoogle = (ir.vendor as any)?.google;
	const candidates = [
		vendorGoogle?.previous_interaction_id,
		vendorGoogle?.previousInteractionId,
		vendorGoogle?.interaction_id,
		vendorGoogle?.interactionId,
	];
	return candidates.find((value): value is string => typeof value === "string" && value.length > 0);
}

function isBlockedPrompt(payload: any): boolean {
	const reason = payload?.promptFeedback?.blockReason;
	return !payload?.candidates?.length && typeof reason === "string" &&
		reason.trim() !== "" && reason.trim() !== "BLOCK_REASON_UNSPECIFIED";
}

/**
 * Transform Google Gemini response to IR format
 */
function geminiToIR(
	json: any,
	requestId: string,
	model: string,
	provider: string,
): IRChatResponse {
	const choices: IRChoice[] = [];

	if (isBlockedPrompt(json)) {
		choices.push({ index: 0, message: { role: "assistant", content: [] }, finishReason: "content_filter" });
	}

	// Process candidates
	for (const candidate of json.candidates || []) {
		const contentParts: IRContentPart[] = [];
		const toolCalls: any[] = [];
		const callIds = new Map<string, number>();

		const textByPart = new Map<number, Extract<IRContentPart, { type: "text" }>>();
		if (candidate.content?.parts) {
			for (const [partIndex, part] of candidate.content.parts.entries()) {
				const before = contentParts.length;
				const inlineData = normalizeGeminiInlineData(part);
				if (part.thought && (part.text || part.thoughtSignature || part.thought_signature)) {
					// Thought, with its signature tagged so it goes back only to Gemini.
					contentParts.push(geminiThoughtPartToIR(part, model, provider));
				} else if ((part.thoughtSignature || part.thought_signature) && !part.functionCall && !part.inlineData && !part.inline_data) {
					// A final text answer carries its signature on its last text part.
					contentParts.push(...geminiSignedTextPartsToIR(part, model, provider));
				} else if (part.text) {
					// Regular text part
					contentParts.push({
						type: "text",
						text: part.text,
					});
				} else if (inlineData?.data) {
					const mediaPart = inlineDataToIRContentPart(inlineData);
					if (mediaPart) {
						contentParts.push(mediaPart);
					}
				} else if (part.functionCall) {
					// Tool call
					const signature = part.thoughtSignature ?? part.thought_signature;
					toolCalls.push({
						id: geminiFunctionCallId(part, callIds),
						name: part.functionCall.name,
						arguments: JSON.stringify(part.functionCall.args || {}),
						...(typeof signature === "string" && signature
							? { thoughtSignature: signature, thoughtSignatureModel: model }
							: {}),
					});
				}
				const added = contentParts[before];
				if (added?.type === "text") textByPart.set(partIndex, added);
			}
		}

		for (const { partIndex, annotation } of geminiPartCitations(candidate)) {
			const target = textByPart.get(partIndex) ?? textByPart.values().next().value;
			if (target) (target.annotations ??= []).push(annotation);
		}

		// Map finish reason (tool calls should surface as tool_calls, not stop)
		let finishReason = mapGeminiFinishReason(candidate.finishReason);
		if (finishReason === "stop" && toolCalls.length > 0) {
			finishReason = "tool_calls";
		}

		choices.push({
			index: candidate.index || 0,
			message: {
				role: "assistant",
				content: contentParts,
				toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
			},
			finishReason,
		});
	}

	// Extract usage metadata (including multimodal token details)
	const usage = googleUsageMetadataToIRUsage(json.usageMetadata);

	return {
		id: requestId,
		nativeId: json.id ?? json.responseId,
		created: Math.floor(Date.now() / 1000),
		model,
		provider,
		choices,
		usage,
	};
}

function isInteractionPayload(json: any): boolean {
	return Boolean(
		json &&
		typeof json === "object" &&
		(
			Array.isArray(json.steps) ||
			json.object === "interaction" ||
			typeof json.id === "string" && json.id.startsWith("interactions/")
		),
	);
}

function providerPayloadToIR(
	json: any,
	requestId: string,
	model: string,
	provider: string,
): IRChatResponse {
	if (isInteractionPayload(json)) {
		return interactionToIR(json, requestId, model, provider);
	}
	return geminiToIR(json, requestId, model, provider);
}

function interactionToIR(
	json: any,
	requestId: string,
	model: string,
	provider: string,
): IRChatResponse {
	const contentParts: IRContentPart[] = [];
	const toolCalls: IRToolCall[] = [];

	for (const step of Array.isArray(json?.steps) ? json.steps : []) {
		if (!step || typeof step !== "object") continue;

		if (step.type === "model_output") {
			for (const block of Array.isArray(step.content) ? step.content : []) {
				const part = interactionContentToIRPart(block);
				if (part) contentParts.push(part);
			}
		} else if (step.type === "thought") {
			const text = interactionTextFromContent(step.summary);
			const signature = typeof step.signature === "string" && step.signature ? step.signature : undefined;
			// A thought without a summary still carries the signature that
			// stateless requests must send back.
			if (text || signature) {
				contentParts.push({
					type: "reasoning_text",
					text,
					...(text ? { summary: text } : {}),
					...(signature
						? {
							thoughtSignature: signature,
							reasoningFormat: GOOGLE_REASONING_FORMAT,
							reasoningModel: model,
							reasoningProvider: provider,
						}
						: {}),
				});
			}
		} else if (step.type === "function_call") {
			const signature = typeof step.signature === "string" && step.signature ? step.signature : undefined;
			toolCalls.push({
				id: typeof step.id === "string" ? step.id : `call_${requestId}_${toolCalls.length}`,
				name: String(step.name ?? "function"),
				arguments: stringifyToolArguments(step.arguments),
				...(signature ? { thoughtSignature: signature, thoughtSignatureModel: model } : {}),
			});
		}
	}

	const finishReason = toolCalls.length > 0
		? "tool_calls"
		: mapInteractionStatusToFinishReason(json?.status);

	return {
		id: requestId,
		nativeId: json?.id ?? json?.name,
		created: Math.floor(Date.now() / 1000),
		model,
		provider,
		choices: [{
			index: 0,
			message: {
				role: "assistant",
				content: contentParts,
				toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
			},
			finishReason,
		}],
		usage: interactionUsageToIRUsage(
			json?.usage ??
			json?.metadata?.total_usage ??
			json?.usage_metadata ??
			json?.usageMetadata,
		),
	};
}

function interactionContentToIRPart(block: any): IRContentPart | null {
	if (!block || typeof block !== "object") return null;

	if (block.type === "text" && typeof block.text === "string") {
		return {
			type: "text",
			text: block.text,
		};
	}

	if (block.type === "image") {
		const mimeType = typeof block.mime_type === "string" ? block.mime_type : undefined;
		if (typeof block.data === "string") {
			return {
				type: "image",
				source: "data",
				data: block.data,
				mimeType,
			};
		}
		if (typeof block.uri === "string") {
			return {
				type: "image",
				source: "url",
				data: block.uri,
				mimeType,
			};
		}
	}

	if (block.type === "audio") {
		if (typeof block.data === "string") {
			return {
				type: "audio",
				source: "data",
				data: block.data,
				format: resolveAudioFormatFromMimeType(block.mime_type),
			};
		}
		if (typeof block.uri === "string") {
			return {
				type: "audio",
				source: "url",
				data: block.uri,
				format: resolveAudioFormatFromMimeType(block.mime_type),
			};
		}
	}

	if (block.type === "video" && typeof block.uri === "string") {
		return {
			type: "video",
			source: "url",
			url: block.uri,
		};
	}

	return null;
}

function interactionTextFromContent(value: any): string {
	if (!value) return "";
	if (typeof value === "string") return value;
	if (Array.isArray(value)) {
		return value.map(interactionTextFromContent).filter(Boolean).join("");
	}
	if (typeof value === "object") {
		if (typeof value.text === "string") return value.text;
		if (value.content) return interactionTextFromContent(value.content);
	}
	return "";
}

function stringifyToolArguments(value: any): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value ?? {});
	} catch {
		return "{}";
	}
}

function mapInteractionStatusToFinishReason(status: unknown): IRChoice["finishReason"] {
	switch (status) {
		case "failed":
		case "cancelled":
		case "expired":
			return "error";
		case "incomplete":
			return "length";
		default:
			return "stop";
	}
}

function pickFiniteUsageNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readInteractionModalityCounts(items: unknown): Record<string, number> {
	const counts: Record<string, number> = {};
	if (!Array.isArray(items)) return counts;

	for (const item of items) {
		if (!item || typeof item !== "object") continue;
		const entry = item as any;
		const modality = typeof entry.modality === "string" ? entry.modality.toLowerCase() : "text";
		const tokens = pickFiniteUsageNumber(entry.tokens ?? entry.token_count ?? entry.tokenCount);
		if (tokens == null) continue;
		counts[modality] = (counts[modality] ?? 0) + tokens;
	}

	return counts;
}

function sumUsageCounts(counts: Record<string, number>): number | undefined {
	const values = Object.values(counts).filter((value) => Number.isFinite(value));
	if (values.length === 0) return undefined;
	return values.reduce((total, value) => total + value, 0);
}

function interactionUsageToIRUsage(usage: any): IRUsage | undefined {
	if (!usage || typeof usage !== "object") return undefined;

	const inputByModality = readInteractionModalityCounts(usage.input_tokens_by_modality);
	const outputByModality = readInteractionModalityCounts(usage.output_tokens_by_modality);
	const cachedByModality = readInteractionModalityCounts(usage.cached_tokens_by_modality);

	// Unlike generateContent's toolUsePromptTokenCount, Interactions' total_tool_use_tokens is
	// not added to input: Google's function-calling example reports input 100, output 25,
	// tool use 50 and total 125 (https://ai.google.dev/api/interactions-api-v1). Thought
	// tokens are output on top of the responses (7 + 20 + 22 = 49 in the same docs), billed
	// at the output price.
	const promptTokens =
		pickFiniteUsageNumber(usage.total_input_tokens ?? usage.input_tokens) ??
		sumUsageCounts(inputByModality);
	const inputTokens = promptTokens ?? 0;
	const reasoningTokens =
		pickFiniteUsageNumber(
			usage.total_thought_tokens ??
			usage.thought_tokens ??
			usage.reasoning_tokens,
		);
	const responseTokens =
		pickFiniteUsageNumber(usage.total_output_tokens ?? usage.output_tokens) ??
		sumUsageCounts(outputByModality);
	const outputTokens = (responseTokens ?? 0) + (reasoningTokens ?? 0);
	const totalTokens = Math.max(
		pickFiniteUsageNumber(usage.total_tokens) ?? 0,
		inputTokens + outputTokens,
	);
	const cachedInputTokens =
		pickFiniteUsageNumber(usage.total_cached_tokens ?? usage.cached_tokens) ??
		sumUsageCounts(cachedByModality);

	const ext: IRUsage["_ext"] = {};
	// Media prompt tokens net of cached media: the cached part is billed through cachedInputTokens.
	const uncachedModality = (modality: string) => {
		const input = pickFiniteUsageNumber(inputByModality[modality]);
		return input == null ? undefined : Math.max(0, input - (pickFiniteUsageNumber(cachedByModality[modality]) ?? 0));
	};
	const inputImageTokens = uncachedModality("image");
	const inputAudioTokens = uncachedModality("audio");
	const inputVideoTokens = uncachedModality("video");
	if (inputImageTokens != null) ext.inputImageTokens = inputImageTokens;
	if (inputAudioTokens != null) ext.inputAudioTokens = inputAudioTokens;
	if (inputVideoTokens != null) ext.inputVideoTokens = inputVideoTokens;
	if (pickFiniteUsageNumber(outputByModality.image) != null) ext.outputImageTokens = outputByModality.image;
	if (pickFiniteUsageNumber(outputByModality.audio) != null) ext.outputAudioTokens = outputByModality.audio;
	if (pickFiniteUsageNumber(outputByModality.video) != null) ext.outputVideoTokens = outputByModality.video;

	const irUsage: IRUsage = {
		inputTokens,
		outputTokens,
		totalTokens,
	};
	const observedTier = normalizeGoogleServiceTier(usage.service_tier ?? usage.serviceTier);
	if (observedTier) irUsage.serviceTier = observedTier;

	if (cachedInputTokens != null) {
		irUsage.cachedInputTokens = cachedInputTokens;
		irUsage.cachedReadTokensAreSubsetOfInput = true;
	}
	if (reasoningTokens != null) irUsage.reasoningTokens = reasoningTokens;
	if (Object.keys(ext).length > 0) irUsage._ext = ext;

	return irUsage;
}

function mergeGeminiChunkArray(chunks: any[]): any {
	let promptFeedback;
	const byIndex = new Map<number, any>();
	let usageMetadata: any = undefined;
	let responseId: string | undefined;
	let modelVersion: string | undefined;

	for (const chunk of chunks) {
		if (!chunk || typeof chunk !== "object") continue;
		if (isBlockedPrompt(chunk)) promptFeedback = chunk.promptFeedback;
		if (chunk.usageMetadata !== undefined) {
			usageMetadata = chunk.usageMetadata;
		}
		if (typeof chunk.responseId === "string" && chunk.responseId.length > 0) {
			responseId = chunk.responseId;
		}
		if (typeof chunk.modelVersion === "string" && chunk.modelVersion.length > 0) {
			modelVersion = chunk.modelVersion;
		}

		const candidates = Array.isArray(chunk.candidates) ? chunk.candidates : [];
		for (const candidate of candidates) {
			if (!candidate || typeof candidate !== "object") continue;
			const index = Number.isFinite(candidate.index) ? Number(candidate.index) : 0;
			let merged = byIndex.get(index);
			if (!merged) {
				merged = {
					index,
					content: {
						role: candidate.content?.role ?? "model",
						parts: [],
					},
				};
				byIndex.set(index, merged);
			}

			const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
			if (parts.length > 0) {
				merged.content.parts.push(...parts);
			}
			if (candidate.groundingMetadata) merged.groundingMetadata = candidate.groundingMetadata;
			if (candidate.citationMetadata) merged.citationMetadata = candidate.citationMetadata;

			if (candidate.finishReason !== undefined) {
				merged.finishReason = candidate.finishReason;
			}
		}
	}

	return {
		promptFeedback,
		candidates: [...byIndex.values()].sort((a, b) => a.index - b.index),
		usageMetadata,
		responseId,
		modelVersion,
	};
}

function normalizeGeminiResponsePayload(payload: any): any {
	if (Array.isArray(payload)) {
		return mergeGeminiChunkArray(payload);
	}
	return payload;
}

/**
 * Map Google finish reason to IR format
 */
function mapGeminiFinishReason(reason: string | undefined): IRChoice["finishReason"] {
	switch (reason) {
		case "STOP":
			return "stop";
		case "MAX_TOKENS":
			return "length";
		// Filter outcomes documented for the Gemini API and Vertex; each can end a candidate with no content.
		case "SAFETY":
		case "RECITATION":
		case "PROHIBITED_CONTENT":
		case "SPII":
		case "BLOCKLIST":
		case "LANGUAGE":
		case "MODEL_ARMOR":
		case "ESCALATION":
		case "IMAGE_SAFETY":
		case "IMAGE_PROHIBITED_CONTENT":
		case "IMAGE_RECITATION":
			return "content_filter";
		case "MALFORMED_FUNCTION_CALL":
			return "error";
		default:
			return "stop";
	}
}

/**
 * Preprocess IR request
 */
export function preprocess(ir: IRChatRequest, args: ExecutorExecuteArgs): IRChatRequest {
	return cherryPickIRParams(ir, args.capabilityParams);
}

/**
 * Execute Google AI Studio request
 */
export async function execute(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	const { ir, providerId, providerModelSlug, requestId, pricingCard, meta } = args;
	const bindings = getBindings() as any;

	// Resolve API key: prefer decrypted BYOK for this provider, else use gateway keys.
	const keyInfo = resolveProviderKey(args, () => {
		return bindings.GOOGLE_AI_STUDIO_API_KEY;
	});
	if (ir.googleCachedContent !== undefined && keyInfo.source !== "byok") {
		return {
			kind: "completed",
			ir: undefined,
			upstream: new Response(JSON.stringify({ error: "cachedContent requires a customer-managed Google API key" }), {
				status: 400,
				headers: { "Content-Type": "application/json" },
			}),
			bill: { cost_cents: 0, currency: "USD" },
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
		};
	}

	// Determine model candidates (must be in URL, not body)
	const requestedModel = providerModelSlug || ir.model || "gemini-2.0-flash-exp";
	// Interactions is preferred where Google documents model support. Keep the
	// fully supported generateContent path for other active models and explicit caches.
	const modelCandidates = resolveGoogleModelCandidates(requestedModel);
	let model = modelCandidates[0] || "gemini-2.0-flash-exp";
	// Image models are buffered and replayed; text streams from Google as it is generated.
	let forceSyntheticStream = Boolean(ir.stream) && isGeminiImageModelName(model);

	// Google AI Studio base URL (allow env override for proxy/self-host routing)
	const baseRoot = String(
		bindings.GOOGLE_AI_STUDIO_BASE_URL ||
		bindings.GOOGLE_BASE_URL ||
		"https://generativelanguage.googleapis.com",
	).replace(/\/+$/, "");
	const baseUrl = /\/v1(beta)?$/i.test(baseRoot) ? baseRoot : `${baseRoot}/v1beta`;

	const makeEndpoint = (
		candidateModel: string,
		isInteractionsRequest: boolean,
		candidateForceSyntheticStream: boolean,
	) => {
		if (isInteractionsRequest) {
			return Boolean(ir.stream) && !candidateForceSyntheticStream
				? `${baseUrl}/interactions?alt=sse`
				: `${baseUrl}/interactions`;
		}
		return Boolean(ir.stream) && !candidateForceSyntheticStream
			? `${baseUrl}/models/${encodeURIComponent(candidateModel)}:streamGenerateContent?alt=sse`
			: `${baseUrl}/models/${encodeURIComponent(candidateModel)}:generateContent`;
	};

	const lyriaRetryAttempts = parsePositiveInt(
		bindings.GOOGLE_AI_STUDIO_LYRIA_RETRY_ATTEMPTS,
		DEFAULT_LYRIA_RETRY_ATTEMPTS,
	);
	const lyriaRetryDelayMs = parsePositiveInt(
		bindings.GOOGLE_AI_STUDIO_LYRIA_RETRY_DELAY_MS,
		DEFAULT_LYRIA_RETRY_DELAY_MS,
	);
	const shouldSleepBetweenRetries = String(bindings.NODE_ENV ?? "").toLowerCase() !== "test";

	try {
		const doRequest = async (candidateModel: string) => {
			const isInteractionsRequest =
				ir.googleCachedContent === undefined && supportsGoogleInteractions(candidateModel);
			const candidateForceSyntheticStream = Boolean(ir.stream) && isGeminiImageModelName(candidateModel);
			const requestBody = isInteractionsRequest
				? await irToGemini(ir, candidateModel, args.upstreamTiming)
				: await irToLegacyGemini(ir, candidateModel, args.upstreamTiming);
			if (isInteractionsRequest && Boolean(ir.stream) && !candidateForceSyntheticStream) {
				requestBody.stream = true;
			}
			const endpoint = makeEndpoint(candidateModel, isInteractionsRequest, candidateForceSyntheticStream);
			const response = await fetchUpstream(args, endpoint, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"x-goog-api-key": keyInfo.key,
					...upstreamTestHeaders(meta),
				},
				body: JSON.stringify(requestBody),
			});
			return { candidateModel, requestBody, response, candidateForceSyntheticStream };
		};

		let attempted: Awaited<ReturnType<typeof doRequest>> | null = null;
		for (const candidateModel of modelCandidates.length ? modelCandidates : [model]) {
			const maxAttemptsForCandidate = isLyriaModelName(candidateModel) ? lyriaRetryAttempts : 1;
			for (let attemptIndex = 0; attemptIndex < maxAttemptsForCandidate; attemptIndex++) {
				const current = await doRequest(candidateModel);
				attempted = current;
				if (current.response.ok) break;
				const shouldRetrySameCandidate =
					isRetryableGoogleStatus(current.response.status) &&
					attemptIndex + 1 < maxAttemptsForCandidate;
				if (shouldRetrySameCandidate) {
					if (shouldSleepBetweenRetries) {
						await sleep(lyriaRetryDelayMs * (attemptIndex + 1));
					}
					continue;
				}
				break;
			}
			if (attempted?.response.ok) break;
		}

		if (!attempted) {
			throw new Error("google_ai_studio_no_attempt");
		}

		model = attempted.candidateModel;
		forceSyntheticStream = attempted.candidateForceSyntheticStream;
		const googleInteractionRequest = attempted.requestBody;
		const response = attempted.response;
		const headerServiceTier = response.headers.get("x-gemini-service-tier") ?? undefined;
		const selectedDispatchAtMs =
			args.upstreamTiming?.timingFor(response)?.dispatchAtMs ?? Date.now();
		const mappedRequest = (
			meta.echoUpstreamRequest ||
			meta.returnUpstreamRequest ||
			meta.debug?.return_upstream_request ||
			meta.debug?.trace
		) ? JSON.stringify(googleInteractionRequest) : undefined;

		if (!response.ok) {
			return {
				kind: "completed",
				ir: undefined,
				upstream: response,
				bill: { cost_cents: 0, currency: "USD" },
				keySource: keyInfo.source,
				byokKeyId: keyInfo.byokId,
				mappedRequest,
			};
		}

		if (forceSyntheticStream) {
			const rawData = await response.json();
			const data = normalizeGeminiResponsePayload(rawData);
			const irResponse = providerPayloadToIR(data, requestId, model, providerId);
			const observedTier = irResponse.usage?.serviceTier ?? normalizeGoogleServiceTier(headerServiceTier);
			if (observedTier && irResponse.usage) irResponse.usage.serviceTier = observedTier;
			if (observedTier) irResponse.serviceTier = observedTier;
			applyGoogleOutputTokenFallback(irResponse);
			const bill: any = {
				cost_cents: 0,
				currency: "USD",
			};
			const usageMeters = normalizeTextUsageForPricing(irResponse.usage ?? data?.usageMetadata);
			if (usageMeters) {
				bill.usage = usageMeters;
			}
			if (!hasUsableIRResponse(irResponse)) {
				return {
					kind: "completed",
					ir: irResponse,
					upstream: response,
					bill,
					keySource: keyInfo.source,
					byokKeyId: keyInfo.byokId,
					mappedRequest,
					rawResponse: rawData,
				};
			}

			const totalMs = Date.now() - selectedDispatchAtMs;
			const finalPayload = encodeOpenAIChatResponse(irResponse, requestId);
			const protocol = args.protocol ?? (args.endpoint === "responses" ? "openai.responses" : "openai.chat.completions");
			const syntheticStream =
				protocol === "openai.chat.completions"
					? buildSyntheticServerToolStream({
						protocol,
						payload: finalPayload,
						requestId,
						model,
						created: finalPayload.created,
					})
					: createSyntheticResponsesStreamFromIR(irResponse, requestId);
			// Messages clients need Messages events (message_start ... message_stop, thinking
			// blocks), not the Responses events the synthetic stream is written in.
			const stream =
				syntheticStream && protocol === "anthropic.messages"
					? resolveStreamForProtocol(new Response(syntheticStream), args, "responses", {
						canonicalResponsesEvents: true,
					})
					: syntheticStream;

			if (!stream) {
				throw new Error("google_ai_studio_synthetic_stream_failed");
			}

			return {
				kind: "stream",
				stream,
				streamAlreadyTransformed: true,
				upstream: response,
				bill,
				keySource: keyInfo.source,
				byokKeyId: keyInfo.byokId,
				mappedRequest,
				usageFinalizer: async () => bill.usage ?? null,
				timing: {
					latencyMs: undefined,
					generationMs: totalMs,
				},
			};
		}

		const contentType = String(response.headers.get("content-type") || "").toLowerCase();
		const isJsonResponse = contentType.includes("application/json") && !contentType.includes("text/event-stream");

		if (response.body && !isJsonResponse) {
			if (ir.stream) {
				const streamingArgs = {
					...args,
					providerModelSlug: model,
				} as ExecutorExecuteArgs;
				const bill: Bill = { cost_cents: 0, currency: "USD" };
				const usageRecorder = createGeminiStreamUsageRecorder(bill);
				let sawOutput = false;
				const transformedStream = transformStream(response.body, streamingArgs, headerServiceTier, {
					onUsage: usageRecorder.onUsage,
					onUsableOutput: () => { sawOutput = true; },
				});
				// Nothing reaches the client until Google sends real output. A stream that
				// ends without any is returned as an empty reply, so routing fails over to
				// another provider instead of the client receiving a blank answer.
				const heldStream = await holdStreamUntilOutput(transformedStream, () => sawOutput);
				if (!heldStream) {
					const usageMeters = usageRecorder.snapshot();
					if (usageMeters) bill.usage = usageMeters;
					return {
						kind: "completed",
						ir: emptyIRResponse(requestId, model, providerId),
						upstream: response,
						bill,
						keySource: keyInfo.source,
						byokKeyId: keyInfo.byokId,
						mappedRequest,
					};
				}
				return {
					kind: "stream",
					stream: heldStream,
					streamAlreadyTransformed: true,
					bill,
					upstream: response,
					keySource: keyInfo.source,
					byokKeyId: keyInfo.byokId,
					mappedRequest,
					usageFinalizer: usageRecorder.finalize,
					usageFinalizerAuthoritative: true,
					usageSnapshot: usageRecorder.snapshot,
				};
			}

			const bufferingArgs = {
				...args,
				ir: {
					...args.ir,
					model,
				},
				providerModelSlug: model,
				endpoint: "chat.completions",
				protocol: "openai.chat.completions",
			} as ExecutorExecuteArgs;
			const transformedStream = transformStream(response.body, bufferingArgs, headerServiceTier);
			const transformedResponse = new Response(transformedStream, {
				status: response.status,
				headers: response.headers,
			});
			const { ir: irResponse, usage, rawResponse, firstByteMs, totalMs } = await bufferStreamToIR(
				transformedResponse,
				bufferingArgs,
				"chat",
				selectedDispatchAtMs,
			);
			const fallback = applyGoogleOutputTokenFallback(irResponse);
			if (fallback.applied) {
				applyOpenAIUsageFallback(
					(rawResponse as any)?.usage,
					irResponse.usage?.inputTokens ?? 0,
					irResponse.usage?.outputTokens ?? 0,
					irResponse.usage?.totalTokens ?? 0,
				);
			}
			const bill: any = {
				cost_cents: 0,
				currency: "USD",
			};
			const usageMeters = normalizeTextUsageForPricing(irResponse?.usage ?? usage);
			if (usageMeters) {
				bill.usage = usageMeters;
			}
			if (!hasUsableIRResponse(irResponse)) {
				return {
					kind: "completed",
					ir: irResponse,
					upstream: response,
					bill,
					keySource: keyInfo.source,
					byokKeyId: keyInfo.byokId,
					mappedRequest,
					rawResponse,
				};
			}

			return {
				kind: "completed",
				ir: irResponse,
				upstream: response,
				bill,
				keySource: keyInfo.source,
				byokKeyId: keyInfo.byokId,
				mappedRequest,
				rawResponse,
				timing: {
					latencyMs: firstByteMs ?? undefined,
					generationMs: totalMs,
				},
			};
		}

		const rawData = await response.json();
		const data = normalizeGeminiResponsePayload(rawData);
		const irResponse = providerPayloadToIR(data, requestId, model, providerId);
		const observedTier = irResponse.usage?.serviceTier ?? normalizeGoogleServiceTier(headerServiceTier);
		if (observedTier && irResponse.usage) irResponse.usage.serviceTier = observedTier;
		if (observedTier) irResponse.serviceTier = observedTier;
		applyGoogleOutputTokenFallback(irResponse);
		const bill: any = {
			cost_cents: 0,
			currency: "USD",
		};
		const usageMeters = normalizeTextUsageForPricing(irResponse.usage ?? data?.usageMetadata);
		if (usageMeters) {
			bill.usage = usageMeters;
		}
		if (!hasUsableIRResponse(irResponse)) {
			return {
				kind: "completed",
				ir: irResponse,
				upstream: response,
				bill,
				keySource: keyInfo.source,
				byokKeyId: keyInfo.byokId,
				mappedRequest,
				rawResponse: rawData,
			};
		}

		// Calculate pricing
		const totalMs = Date.now() - selectedDispatchAtMs;

		return {
			kind: "completed",
			ir: irResponse,
			upstream: response,
			bill,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			rawResponse: rawData,
			timing: {
				latencyMs: undefined,
				generationMs: totalMs,
			},
		};
	} catch (error: any) {
		const mappedRequest = (
			meta.echoUpstreamRequest ||
			meta.returnUpstreamRequest ||
			meta.debug?.return_upstream_request ||
			meta.debug?.trace
		) ? JSON.stringify({ model }) : undefined;
		return {
			kind: "completed",
			ir: undefined,
			upstream: new Response(JSON.stringify({ error: error.message }), {
				status: 500,
				headers: { "Content-Type": "application/json" },
			}),
			bill: { cost_cents: 0, currency: "USD" },
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
		};
	}
}

function normalizeGeminiInlineData(part: any): {
	data?: string;
	mime_type?: string;
	thought_signature?: string;
} | null {
	if (part?.inline_data && typeof part.inline_data === "object") {
		return part.inline_data;
	}
	if (part?.inlineData && typeof part.inlineData === "object") {
		return {
			data: part.inlineData.data,
			mime_type: part.inlineData.mimeType ?? part.inlineData.mime_type,
			thought_signature:
				part.inlineData.thoughtSignature ??
				part.inlineData.thought_signature,
		};
	}
	return null;
}

function resolveAudioFormatFromMimeType(mimeType?: string): Extract<IRContentPart, { type: "audio" }>["format"] {
	const normalized = typeof mimeType === "string" ? mimeType.toLowerCase() : "";
	switch (normalized) {
		case "audio/wav":
		case "audio/x-wav":
			return "wav";
		case "audio/mpeg":
		case "audio/mp3":
			return "mp3";
		case "audio/flac":
			return "flac";
		case "audio/mp4":
		case "audio/m4a":
		case "audio/x-m4a":
			return "m4a";
		case "audio/ogg":
			return "ogg";
		case "audio/pcm":
		case "audio/l16":
			return "pcm16";
		case "audio/l24":
			return "pcm24";
		default:
			return undefined;
	}
}

function inlineDataToIRContentPart(
	inlineData: { data?: string; mime_type?: string; thought_signature?: string },
): IRContentPart | null {
	if (!inlineData?.data) return null;
	const mimeType = typeof inlineData.mime_type === "string" ? inlineData.mime_type : undefined;
	const normalizedMimeType = mimeType?.toLowerCase();
	if (normalizedMimeType?.startsWith("audio/")) {
		return {
			type: "audio",
			source: "data",
			data: inlineData.data,
			format: resolveAudioFormatFromMimeType(mimeType),
		};
	}

	return {
		type: "image",
		source: "data",
		data: inlineData.data,
		mimeType,
		thoughtSignature: inlineData.thought_signature,
	};
}

/**
 * Postprocess IR response
 */
export function postprocess(ir: any, args: ExecutorExecuteArgs): any {
	return ir;
}

/**
 * Transform stream
 * Google SSE format:
 * data: {"candidates": [...], "usageMetadata": {...}}
 *
 * We map this to IRStreamChunk, then to GatewayCompletionsResponse chunks.
 */
export type GeminiStreamOptions = {
	/** Called with each usage report the upstream stream carries (Google's counts are cumulative). */
	onUsage?: (usage: IRUsage) => void;
	/** Called once, when the stream first carries output a client can use. */
	onUsableOutput?: () => void;
};

/**
 * Bill a Gemini stream from the upstream usage itself. Client frames carry only the
 * client protocol's usage fields, so per-modality input (image, audio, video) would
 * otherwise reach pricing as text.
 */
function emptyIRResponse(requestId: string, model: string, provider: string): IRChatResponse {
	return {
		id: requestId,
		created: Math.floor(Date.now() / 1000),
		model,
		provider,
		choices: [{ index: 0, message: { role: "assistant", content: [] }, finishReason: "stop" }],
	};
}

/**
 * Reads a stream until it has carried usable output, then hands back a stream that
 * replays what was read and continues live. Null when it ended without any output.
 */
export async function holdStreamUntilOutput(
	stream: ReadableStream<Uint8Array>,
	hasOutput: () => boolean,
): Promise<ReadableStream<Uint8Array> | null> {
	const reader = stream.getReader();
	const held: Uint8Array[] = [];
	while (!hasOutput()) {
		const { done, value } = await reader.read();
		if (done) {
			if (hasOutput()) break;
			reader.releaseLock();
			return null;
		}
		if (value) held.push(value);
	}
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of held) controller.enqueue(chunk);
			held.length = 0;
		},
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) {
				controller.close();
				return;
			}
			if (value) controller.enqueue(value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
}

export function createGeminiStreamUsageRecorder(bill: Bill): {
	onUsage: (usage: IRUsage) => void;
	finalize: () => Promise<Bill | null>;
	snapshot: () => Bill["usage"] | null;
} {
	// Kept here rather than on bill.usage: the pipeline copies the bill when the executor
	// returns, and the stream finaliser overwrites bill.usage with the client frames' usage.
	let meters: Record<string, any> | undefined;
	return {
		onUsage: (usage) => {
			meters = normalizeTextUsageForPricing(usage) ?? meters;
		},
		finalize: async () => (meters ? { ...bill, usage: { ...meters } } : null),
		snapshot: () => (meters ? { ...meters } : null),
	};
}

export function transformStream(
	stream: ReadableStream<Uint8Array>,
	args: ExecutorExecuteArgs,
	headerServiceTier?: string,
	options?: GeminiStreamOptions,
): ReadableStream<Uint8Array> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	let buf = "";
	type StreamToolState = {
		id: string;
		// Stream-wide position of this call in its candidate, so parallel calls
		// that arrive in separate frames keep distinct chat `index` values.
		toolIndex: number;
		argumentsSoFar: string;
		emittedName: boolean;
		// Whole `args` already received: Gemini sends complete calls, so another
		// complete call under the same key is a new call, not a continuation.
		complete: boolean;
	};
	type InteractionStepState = {
		type: string;
		id?: string;
		name?: string;
		argumentsSoFar: string;
		emittedName: boolean;
		toolIndex: number;
	};
	const toolStates = new Map<string, StreamToolState>();
	const partialToolStates = new Map<string, { id: string; name: string; index: number; arguments: GeminiArgumentStream }>();
	const toolCountByCandidate = new Map<number, number>();
	const interactionStepStates = new Map<number, InteractionStepState>();
	let interactionToolCallCount = 0;
	let interactionSawFunctionCall = false;
	let interactionCompleted = false;
	let sawUsableOutput = false;
	let streamedOutputChars = 0;
	const emittedAnnotationKeys = new Set<string>();
	const partStarts = new Map<number, number[]>();
	// reasoning_details entries are numbered across the whole stream, per choice.
	const reasoningDetailIndexes = new Map<number, number>();
	// The reasoning.text entry still open per choice: consecutive thought chunks
	// extend one entry, as the non-streamed reply has one entry per thought part.
	const openThoughtDetails = new Map<number, number>();
	const thoughtTextOpen = new Map<number, boolean>();
	// Answer text streamed so far per candidate: a signature on a text part records it,
	// so Chat clients send it back after that text.
	const answerTextChars = new Map<number, number>();

	let created = Math.floor(Date.now() / 1000);
	const model = args.providerModelSlug || args.ir.model || "gemini-2.0-flash-exp";
	const provider = args.providerId || "google-ai-studio";
	const toPayloadEntries = (payload: any): any[] => {
		if (Array.isArray(payload)) return payload.filter((entry) => entry && typeof entry === "object");
		return payload && typeof payload === "object" ? [payload] : [];
	};
	const splitSseBlocks = (value: string): { blocks: string[]; remainder: string } => {
		const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
		const blocks = normalized.split(/\n\n/);
		return {
			blocks: blocks.slice(0, -1),
			remainder: blocks[blocks.length - 1] ?? "",
		};
	};
	const enqueueIRChunk = (
		irChunk: IRStreamChunk,
		controller: ReadableStreamDefaultController<Uint8Array>,
	): void => {
		if (irChunk.choices.some((choice: any) => {
			// A safety block is a complete answer with no content, not a blank response.
			if (choice.finishReason === "content_filter") return true;
			if ((choice.delta?.toolCalls?.length ?? 0) > 0) return true;
			if (typeof choice.delta?.content === "string" && choice.delta.content.trim().length > 0) return true;
			return (choice.delta?.contentParts ?? []).some((part: any) => {
				if (!part || typeof part !== "object") return false;
				if (typeof part.text === "string" && part.text.trim().length > 0) return true;
				return (
					(typeof part.data === "string" && part.data.length > 0) ||
					(typeof part.url === "string" && part.url.length > 0)
				);
			});
		})) {
			if (!sawUsableOutput) {
				sawUsableOutput = true;
				try {
					options?.onUsableOutput?.();
				} catch {
					// Observers must never break the client stream.
				}
			}
		}
		for (const choice of irChunk.choices as any[]) {
			if (typeof choice.delta?.content === "string") streamedOutputChars += choice.delta.content.length;
			for (const part of choice.delta?.contentParts ?? []) {
				if ((part?.type === "text" || part?.type === "reasoning_text") && typeof part.text === "string") {
					streamedOutputChars += part.text.length;
				}
			}
		}
		// Google sometimes reports no output tokens for a streamed answer that has text;
		// estimate them from the streamed text, as for a buffered answer.
		if (irChunk.usage) applyStreamedOutputTokenFallback(irChunk.usage, streamedOutputChars);
		if (irChunk.usage && options?.onUsage) {
			try {
				options.onUsage(irChunk.usage);
			} catch {
				// Usage observers must never break the client stream.
			}
		}
		const openAIChunk = encodeIRChunkToOpenAI(irChunk, reasoningDetailIndexes, openThoughtDetails);
		controller.enqueue(encoder.encode(`data: ${JSON.stringify(openAIChunk)}\n\n`));
	};
	const buildBaseIRChunk = (): IRStreamChunk => ({
		id: args.requestId,
		created,
		model,
		provider,
		choices: [],
	});
	const emitInteractionPayloadEntry = (
		payloadEntry: any,
		controller: ReadableStreamDefaultController<Uint8Array>,
	): number | null => {
		const eventType = typeof payloadEntry?.event_type === "string" ? payloadEntry.event_type : null;
		if (!eventType) return null;

		if (eventType === "interaction.created") {
			const createdAt = Date.parse(payloadEntry?.interaction?.created ?? "");
			if (Number.isFinite(createdAt)) {
				created = Math.floor(createdAt / 1000);
			}
			return 0;
		}

		if (eventType === "step.start") {
			const index = Number.isFinite(payloadEntry.index) ? Number(payloadEntry.index) : 0;
			const step = payloadEntry.step ?? {};
			const state: InteractionStepState = {
				type: String(step.type ?? ""),
				id: typeof step.id === "string" ? step.id : undefined,
				name: typeof step.name === "string" ? step.name : undefined,
				argumentsSoFar: "",
				emittedName: false,
				toolIndex: interactionToolCallCount,
			};
			if (state.type === "function_call") {
				interactionSawFunctionCall = true;
				interactionToolCallCount += 1;
			}
			interactionStepStates.set(index, state);

			if (state.type === "function_call") {
				const irChunk = buildBaseIRChunk();
				irChunk.choices.push({
					index: 0,
					delta: {
						role: "assistant",
						toolCalls: [{
							index: state.toolIndex,
							...(state.id ? { id: state.id } : {}),
							...(state.name ? { name: state.name } : {}),
							arguments: "",
						}],
					},
				} as any);
				state.emittedName = Boolean(state.name);
				// Google starts a call with empty arguments ({}) and streams them as
				// arguments_delta; arguments already on the start event are sent as-is.
				const startArguments = step.arguments && typeof step.arguments === "object" && Object.keys(step.arguments).length > 0
					? stringifyToolArguments(step.arguments)
					: typeof step.arguments === "string" ? step.arguments : "";
				if (startArguments) {
					state.argumentsSoFar = startArguments;
					(irChunk.choices[0] as any).delta.toolCalls[0].arguments = startArguments;
				}
				enqueueIRChunk(irChunk, controller);
				return 1;
			}

			return 0;
		}

		if (eventType === "step.delta") {
			const index = Number.isFinite(payloadEntry.index) ? Number(payloadEntry.index) : 0;
			const state = interactionStepStates.get(index);
			const delta = payloadEntry.delta ?? {};
			const irChunk = buildBaseIRChunk();
			const choice: any = {
				index: 0,
				delta: {
					role: "assistant",
				},
			};

			if (delta.type === "text" && typeof delta.text === "string") {
				choice.delta.content = delta.text;
			} else if (delta.type === "image" || delta.type === "audio") {
				const part = interactionContentToIRPart(delta);
				if (part) {
					choice.delta.contentParts = [part];
				}
			} else if (delta.type === "thought_summary") {
				const text = interactionTextFromContent(delta.content);
				if (text) {
					choice.delta.contentParts = [{
						type: "reasoning_text",
						text,
					}];
				}
			} else if (delta.type === "thought_signature" && typeof delta.signature === "string" && delta.signature) {
				// The signature closes a thought or function-call step. Sealed so chat clients
				// can return it and the gateway replays it only to this Gemini model, as on
				// the generateContent stream.
				const callId = state?.type === "function_call" ? state.id : undefined;
				choice.delta.reasoningDetails = [{
					type: "reasoning.encrypted",
					...(callId ? { id: callId } : {}),
					data: sealReasoningState({
						format: GOOGLE_REASONING_FORMAT,
						kind: "signature",
						value: delta.signature,
						model,
						provider,
						...(callId ? { callId } : {}),
					}),
					format: GOOGLE_REASONING_FORMAT,
				}];
			} else if (delta.type === "arguments_delta" || delta.type === "arguments") {
				const argumentsDelta = typeof delta.partial_arguments === "string" ? delta.partial_arguments
					: typeof delta.arguments === "string" ? delta.arguments : "";
				const toolIndex = state?.toolIndex ?? 0;
				const toolDelta: {
					index: number;
					id?: string;
					name?: string;
					arguments?: string;
				} = {
					index: toolIndex,
				};
				if (state?.id) toolDelta.id = state.id;
				if (state?.name && !state.emittedName) {
					toolDelta.name = state.name;
					state.emittedName = true;
				}
				if (argumentsDelta) {
					toolDelta.arguments = argumentsDelta;
					if (state) {
						state.argumentsSoFar += argumentsDelta;
					}
				}
				choice.delta.toolCalls = [toolDelta];
			}

			const hasDelta = Object.keys(choice.delta).some((key) => key !== "role");
			if (!hasDelta) return 0;
			irChunk.choices.push(choice);
			enqueueIRChunk(irChunk, controller);
			return 1;
		}

		if (eventType === "interaction.completed") {
			interactionCompleted = true;
			for (const state of interactionStepStates.values()) {
				if (state.type !== "function_call") continue;
				if (state.argumentsSoFar) {
					try { JSON.parse(state.argumentsSoFar); }
					catch { throw new Error("google_incomplete_function_arguments"); }
				} else {
					const emptyArguments = buildBaseIRChunk();
					emptyArguments.choices.push({ index: 0, delta: { toolCalls: [{ index: state.toolIndex, arguments: "{}" }] } });
					enqueueIRChunk(emptyArguments, controller);
				}
			}
			const interaction = payloadEntry.interaction ?? {};
			const usage = interactionUsageToIRUsage(
				interaction.usage ??
				payloadEntry.usage ??
				payloadEntry.metadata?.total_usage,
			);
			const irChunk = buildBaseIRChunk();
			irChunk.choices.push({
				index: 0,
				delta: { role: "assistant" },
				finishReason: interactionSawFunctionCall
					? "tool_calls"
					: mapInteractionStatusToFinishReason(interaction.status),
			});
			if (usage) {
				usage.serviceTier ??= normalizeGoogleServiceTier(headerServiceTier);
				irChunk.usage = usage;
			}
			enqueueIRChunk(irChunk, controller);
			return 1;
		}

		if (eventType === "error") {
			const message = payloadEntry?.error?.message || "google_interaction_stream_error";
			throw new Error(message);
		}

		return 0;
	};
	const emitPayloadEntries = (
		payloadEntries: any[],
		controller: ReadableStreamDefaultController<Uint8Array>,
	): number => {
		let emitted = 0;
		for (const payloadEntry of payloadEntries) {
			const interactionEmitted = emitInteractionPayloadEntry(payloadEntry, controller);
			if (interactionEmitted !== null) {
				emitted += interactionEmitted;
				continue;
			}

			const irChunk = buildBaseIRChunk();

			if (Array.isArray(payloadEntry?.candidates)) {
				for (const cand of payloadEntry.candidates) {
					const index = cand.index || 0;
					const parts = cand.content?.parts || [];
					const starts = partStarts.get(index) ?? [];
					starts.push(...geminiTextStarts(parts, answerTextChars.get(index) ?? 0));
					partStarts.set(index, starts);

					let content = "";
					let reasoning = "";
					const mediaParts: IRContentPart[] = [];
					const toolCalls: Array<{
						index: number;
						id?: string;
						name?: string;
						arguments?: string;
					}> = [];
					// Thought signatures, sealed so chat clients can return them
					// and the gateway replays them only to this Gemini model.
					const signatureDetails: Array<Record<string, any>> = [];
					const sealGeminiSignature = (signature: string, callId?: string, onText?: { textOffset: number }) => sealReasoningState({
						format: GOOGLE_REASONING_FORMAT,
						kind: "signature",
						value: signature,
						model,
						provider,
						...(callId ? { callId } : {}),
						...(onText ? { signsText: true, ...(onText.textOffset > 0 ? { textOffset: onText.textOffset } : {}) } : {}),
					});

					for (const [partIdx, part] of parts.entries()) {
						const partSignature = part.thoughtSignature ?? part.thought_signature;
						// Thought text goes out as reasoning_details too (as in the
						// non-streamed reply), so clients that send back only
						// reasoning_details keep it for the next turn.
						if (part.thought && part.text) {
							signatureDetails.push({
								type: "reasoning.text",
								text: part.text,
								format: "unknown",
								...(thoughtTextOpen.get(index) ? { continues: true } : {}),
							});
							thoughtTextOpen.set(index, true);
						} else if (part.text || part.functionCall || part.inlineData || part.inline_data) {
							thoughtTextOpen.set(index, false);
						}
						if (part.thought && typeof partSignature === "string" && partSignature && !part.functionCall) {
							thoughtTextOpen.set(index, false);
							signatureDetails.push({
								type: "reasoning.encrypted",
								data: sealGeminiSignature(partSignature),
								format: GOOGLE_REASONING_FORMAT,
							});
						}
						if (!part.thought && part.text) answerTextChars.set(index, (answerTextChars.get(index) ?? 0) + part.text.length);
						if (!part.thought && !part.functionCall && !part.inlineData && !part.inline_data && typeof partSignature === "string" && partSignature) {
							// A final answer signs its last text part; it goes back on that text.
							signatureDetails.push({
								type: "reasoning.encrypted",
								data: sealGeminiSignature(partSignature, undefined, { textOffset: answerTextChars.get(index) ?? 0 }),
								format: GOOGLE_REASONING_FORMAT,
							});
						}
						if (part.text) {
							if (part.thought) {
								reasoning += part.text;
							} else {
								content += part.text;
							}
						} else if (part.functionCall) {
							const call = part.functionCall;
							const slot = `${index}:${partIdx}`;
							if (Array.isArray(call.partialArgs) || partialToolStates.has(slot) || ("willContinue" in call && !call.args)) {
								let state = partialToolStates.get(slot);
								const starting = !state;
								if (!state) {
									if (typeof call.name !== "string" || !call.name) throw new Error("google_function_call_name_missing");
									const toolIndex = toolCountByCandidate.get(index) ?? 0;
									toolCountByCandidate.set(index, toolIndex + 1);
									state = {
										id: typeof call.id === "string" && call.id ? call.id : `call_${args.requestId}_${index}_${toolIndex}`,
										name: call.name, index: toolIndex, arguments: new GeminiArgumentStream(),
									};
									partialToolStates.set(slot, state);
								}
								if ((call.name && call.name !== state.name) || (call.id && call.id !== state.id)) {
									throw new Error("google_function_call_changed_before_completion");
								}
								const argumentsDelta = state.arguments.append(call.partialArgs ?? [], call.willContinue !== true);
								toolCalls.push({ index: state.index, ...(starting ? { id: state.id, name: state.name } : {}), arguments: argumentsDelta });
								if (typeof partSignature === "string" && partSignature) {
									signatureDetails.push({ type: "reasoning.encrypted", id: state.id, data: sealGeminiSignature(partSignature, state.id), format: GOOGLE_REASONING_FORMAT });
								}
								if (state.arguments.done) partialToolStates.delete(slot);
								continue;
							}
							const upstreamId = typeof part.functionCall.id === "string" && part.functionCall.id
								? part.functionCall.id
								: null;
							const partialArgs = typeof part.functionCall.partialArgs === "string"
								? part.functionCall.partialArgs
								: "";
							const hasPartialArgs = partialArgs.length > 0;
							const baseKey = upstreamId
								? `${index}:id:${upstreamId}`
								: `${index}:${partIdx}:${part.functionCall.name || "tool"}`;
							const completeArguments = hasPartialArgs ? null : JSON.stringify(part.functionCall.args || {});
							let stateKey = baseKey;
							let state = toolStates.get(stateKey);
							// Without upstream ids, a different complete call at the same part
							// position and name (parallel calls in separate frames) is a new
							// call; an identical re-send stays the same call.
							for (
								let repeat = 1;
								state?.complete && completeArguments !== null && !upstreamId && state.argumentsSoFar !== completeArguments;
								repeat += 1
							) {
								stateKey = `${baseKey}#${repeat}`;
								state = toolStates.get(stateKey);
							}
							if (!state) {
								const toolIndex = toolCountByCandidate.get(index) ?? 0;
								toolCountByCandidate.set(index, toolIndex + 1);
								state = {
									id: upstreamId ?? `call_${args.requestId}_${index}_${toolIndex}`,
									toolIndex,
									argumentsSoFar: "",
									emittedName: false,
									complete: false,
								};
								toolStates.set(stateKey, state);
							}
							const toolIndex = state.toolIndex;
							if (completeArguments !== null) state.complete = true;
							const nextArguments = completeArguments ?? `${state.argumentsSoFar}${partialArgs}`;
							let argumentsDelta = "";
							if (hasPartialArgs) {
								argumentsDelta = partialArgs;
							} else if (!state.argumentsSoFar) {
								argumentsDelta = nextArguments;
							} else if (nextArguments.startsWith(state.argumentsSoFar)) {
								argumentsDelta = nextArguments.slice(state.argumentsSoFar.length);
							} else if (nextArguments !== state.argumentsSoFar) {
								argumentsDelta = nextArguments;
							}

							const functionDelta: { name?: string; arguments?: string } = {};
							if (!state.emittedName && part.functionCall.name) {
								functionDelta.name = part.functionCall.name;
								state.emittedName = true;
							}
							if (argumentsDelta) {
								functionDelta.arguments = argumentsDelta;
								state.argumentsSoFar = nextArguments;
							}

							if (Object.keys(functionDelta).length > 0) {
								toolCalls.push({
									index: toolIndex,
									id: state.id,
									name: functionDelta.name,
									arguments: functionDelta.arguments,
								});
							}
							if (typeof partSignature === "string" && partSignature) {
								signatureDetails.push({
									type: "reasoning.encrypted",
									id: state.id,
									data: sealGeminiSignature(partSignature, state.id),
									format: GOOGLE_REASONING_FORMAT,
								});
							}
						} else {
							const inlineData = normalizeGeminiInlineData(part);
							if (inlineData?.data) {
								const mediaPart = inlineDataToIRContentPart(inlineData);
								if (mediaPart) {
									mediaParts.push(mediaPart);
								}
							}
						}
					}

					const delta: IRStreamDelta = {};
					if (content) delta.content = content;
					const deltaContentParts: any[] = [];
					if (reasoning) {
						deltaContentParts.push({
							type: "reasoning_text",
							text: reasoning,
						} as any);
					}
					if (mediaParts.length > 0) {
						deltaContentParts.push(...mediaParts);
					}
					if (deltaContentParts.length > 0) {
						delta.contentParts = deltaContentParts;
					}

					let finishReason = cand.finishReason ? mapGeminiFinishReason(cand.finishReason) : undefined;
					if (finishReason && [...partialToolStates.keys()].some((key) => key.startsWith(`${index}:`))) {
						throw new Error("google_incomplete_function_arguments");
					}
					if (finishReason === "stop" && (toolCountByCandidate.get(index) ?? 0) > 0) {
						finishReason = "tool_calls";
					}

					const choice: any = {
						index,
						delta: {
							role: "assistant",
							...delta,
						},
						finishReason,
					};
					if (toolCalls.length > 0) {
						choice.delta.toolCalls = toolCalls;
					}
					if (signatureDetails.length > 0) {
						choice.delta.reasoningDetails = signatureDetails;
					}
					// Grounding citations, once each, as Chat url_citation annotations.
					const annotations = geminiGroundingToAnnotations(cand, starts).filter((annotation) => {
						const key = `${index}:${JSON.stringify(annotation)}`;
						if (emittedAnnotationKeys.has(key)) return false;
						emittedAnnotationKeys.add(key);
						return true;
					});
					if (annotations.length > 0) {
						choice.delta.annotations = annotations;
					}

					if (Object.keys(choice.delta).length > 0 || finishReason) {
						irChunk.choices.push(choice);
					}
				}
			}
			// A blocked prompt arrives as promptFeedback.blockReason with no candidates.
			if (isBlockedPrompt(payloadEntry)) {
				irChunk.choices.push({ index: 0, delta: { role: "assistant" }, finishReason: "content_filter" } as any);
			}

			const chunkUsage = googleUsageMetadataToIRUsage(payloadEntry?.usageMetadata, headerServiceTier);
			if (chunkUsage) {
				irChunk.usage = chunkUsage;
			}

			if (irChunk.choices.length === 0 && !irChunk.usage) {
				continue;
			}

			enqueueIRChunk(irChunk, controller);
			emitted += 1;
		}
		return emitted;
	};

	let rawText = "";
	let emittedChunkCount = 0;
	let finished = false;
	// Flush what is left once Google's stream ends, then close.
	const finishStream = (controller: ReadableStreamDefaultController<Uint8Array>) => {
		finished = true;
		const trimmed = buf.trim();
		if (trimmed.length > 0) {
			const { blocks, remainder } = splitSseBlocks(`${buf}\n\n`);
			buf = remainder;
			for (const block of blocks) {
				const dataStr = block
					.split(/\n/)
					.map((line) => line.replace(/\r$/, ""))
					.filter((line) => line.startsWith("data:"))
					.map((line) => line.slice(5).trimStart())
					.join("")
					.trim();
				if (!dataStr || dataStr === "[DONE]") continue;
				let payload: any;
				try {
					payload = JSON.parse(dataStr);
				} catch {
					continue;
				}
				emittedChunkCount += emitPayloadEntries(toPayloadEntries(payload), controller);
			}
		}
		if (emittedChunkCount === 0 && rawText.trim().length > 0) {
			const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
			const fallbackPayloads = normalized.startsWith("data:")
				? normalized
					.split("\n")
					.map((line) => line.trim())
					.filter((line) => line.startsWith("data:"))
					.map((line) => line.slice(5).trimStart())
					.filter((line) => line.length > 0 && line !== "[DONE]")
				: [normalized];
			for (const payloadStr of fallbackPayloads) {
				let payload: any;
				try {
					payload = JSON.parse(payloadStr);
				} catch {
					continue;
				}
				emittedChunkCount += emitPayloadEntries(toPayloadEntries(payload), controller);
			}
		}
		if (partialToolStates.size > 0 || (interactionSawFunctionCall && !interactionCompleted)) {
			throw new Error("google_incomplete_function_arguments");
		}
		if (!sawUsableOutput) {
			const errorPayload = {
				error: {
					code: "google_empty_response",
					message: "Google returned a successful response without any output.",
				},
			};
			controller.enqueue(encoder.encode(
				`event: response.failed\ndata: ${JSON.stringify({
					type: "response.failed",
						...errorPayload,
				})}\n\n`,
			));
		}
		controller.enqueue(encoder.encode("data: [DONE]\n\n"));
		controller.close();
	};
	// Reads Google's stream only as the client asks for more, and passes a cancel back
	// to Google, so a slow or departed client does not leave the upstream running.
	const openAIStream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (finished) return;
			try {
				const emittedBefore = emittedChunkCount;
				// A pull must enqueue or end the stream, or the waiting read never settles.
				while (emittedChunkCount === emittedBefore) {
					const { value, done } = await reader.read();
					if (finished) return;
					if (done) {
						finishStream(controller);
						return;
					}

					const decoded = decoder.decode(value, { stream: true });
					if (emittedChunkCount === 0) rawText += decoded;
					buf += decoded;
					const split = splitSseBlocks(buf);
					const lines = split.blocks;
					buf = split.remainder;

					for (const block of lines) {
						// Extract data payload; Gemini SSE can include multiple data: lines.
						const dataStr = block
							.split(/\r?\n/)
							.map((line) => line.replace(/\r$/, ""))
							.filter((line) => line.startsWith("data:"))
							.map((line) => line.slice(5).trimStart())
							.join("")
							.trim();
						if (!dataStr || dataStr === "[DONE]") continue;

						let payload: any;
						try {
							payload = JSON.parse(dataStr);
						} catch {
							continue;
						}
						emittedChunkCount += emitPayloadEntries(toPayloadEntries(payload), controller);
					}
					if (emittedChunkCount > 0) rawText = "";
				}
			} catch (err) {
				console.error("Gemini stream transform error:", err);
				finished = true;
				await reader.cancel(err).catch(() => {});
				if (err instanceof Error && /^google_(?:invalid|incomplete|function_)/.test(err.message)) {
					// Protocol adapters recognise explicit errors; a rejected reader can be
					// closed by an adapter before it emits a terminal failure event.
					controller.enqueue(encoder.encode(`data: ${JSON.stringify({
						error: { code: "google_invalid_function_arguments", type: "server_error", message: "Google returned incomplete or invalid tool arguments." },
					})}\n\n`));
					controller.close();
					return;
				}
				controller.error(err);
			}
		},
		cancel(reason) {
			finished = true;
			return reader.cancel(reason);
		},
	});

	const protocol = args.protocol ?? (args.endpoint === "responses" ? "openai.responses" : "openai.chat.completions");
	if (protocol === "openai.chat.completions") {
		return openAIStream;
	}

	return resolveStreamForProtocol(
		new Response(openAIStream),
		args,
		"chat",
	);
}

/**
 * Helper to encode IR Chunk to OpenAI Protocol Chunk. `reasoningDetailIndexes`
 * holds the next reasoning_details index per choice, so each entry keeps its own
 * index across chunks: a client that merges stream entries by index would
 * otherwise collapse every Gemini signature into one.
 */
function encodeIRChunkToOpenAI(
	chunk: IRStreamChunk,
	reasoningDetailIndexes?: Map<number, number>,
	openThoughtDetails?: Map<number, number>,
): any {
	const choices = chunk.choices.map(c => {
		const delta: any = {};
		if (c.delta.role) delta.role = c.delta.role;
		if (c.delta.content) delta.content = c.delta.content;

		// Handle reasoning in contentParts
		if (c.delta.contentParts) {
			for (const part of c.delta.contentParts) {
				if (part.type === "reasoning_text") {
					delta.reasoning_content = part.text;
				} else if (part.type === "text") {
					delta.content = (delta.content || "") + part.text;
				} else if (part.type === "image") {
					const imageUrl = part.source === "data"
						? `data:${part.mimeType || "image/png"};base64,${part.data}`
						: part.data;
					if (!Array.isArray(delta.images)) {
						delta.images = [];
					}
					delta.images.push({
						type: "image_url",
						image_url: { url: imageUrl },
						...(part.mimeType ? { mime_type: part.mimeType } : {}),
					});
				} else if (part.type === "audio") {
					const mimeType = (() => {
						if (part.format === "wav") return "audio/wav";
						if (part.format === "mp3") return "audio/mpeg";
						if (part.format === "flac") return "audio/flac";
						if (part.format === "m4a") return "audio/m4a";
						if (part.format === "ogg") return "audio/ogg";
						if (part.format === "pcm16") return "audio/l16";
						if (part.format === "pcm24") return "audio/l24";
						return "audio/wav";
					})();
					const audioUrl = part.source === "data"
						? `data:${mimeType};base64,${part.data}`
						: part.data;
					if (!Array.isArray(delta.audios)) {
						delta.audios = [];
					}
					delta.audios.push({
						type: "audio_url",
						audio_url: { url: audioUrl },
						...(part.format ? { format: part.format } : {}),
						mime_type: mimeType,
					});
				}
			}
		}
		const reasoningDetails = (c.delta as any).reasoningDetails;
		if (Array.isArray(reasoningDetails) && reasoningDetails.length > 0) {
			let next = reasoningDetailIndexes?.get(c.index) ?? 0;
			delta.reasoning_details = reasoningDetails.map(({ continues, ...detail }: Record<string, any>) => {
				// A thought chunk that continues the open reasoning.text entry reuses
				// its index, so clients that merge entries by index join the text.
				const open = openThoughtDetails?.get(c.index);
				const index = continues && open !== undefined ? open : next++;
				if (detail.type === "reasoning.text") openThoughtDetails?.set(c.index, index);
				else openThoughtDetails?.delete(c.index);
				return { ...detail, index };
			});
			reasoningDetailIndexes?.set(c.index, next);
		}
		const annotations = toChatAnnotations((c.delta as any).annotations);
		if (annotations.length > 0) delta.annotations = annotations;
		if (Array.isArray(c.delta.toolCalls) && c.delta.toolCalls.length > 0) {
			delta.tool_calls = c.delta.toolCalls.map((tc) => ({
				index: tc.index,
				...(tc.id ? { id: tc.id } : {}),
				type: "function",
				function: {
					...(tc.name ? { name: tc.name } : {}),
					...(typeof tc.arguments === "string" ? { arguments: tc.arguments } : {}),
				},
			}));
		}

		return {
			index: c.index,
			delta,
			finish_reason: c.finishReason || null,
		};
	});

	// Only include usage if present (OpenAI standard is to include it in the final chunk)
	const response: any = {
		id: chunk.id,
		object: "chat.completion.chunk",
		created: chunk.created,
		model: chunk.model,
		provider: chunk.provider,
		choices,
	};

	if (chunk.usage) {
		const inputDetails: Record<string, number> = {};
		const outputDetails: Record<string, number> = {};
		if (typeof chunk.usage.cachedInputTokens === "number") {
			inputDetails.cached_tokens = chunk.usage.cachedInputTokens;
		}
		if (typeof chunk.usage._ext?.inputImageTokens === "number") {
			inputDetails.input_images = chunk.usage._ext.inputImageTokens;
		}
		if (typeof chunk.usage._ext?.inputAudioTokens === "number") {
			inputDetails.input_audio = chunk.usage._ext.inputAudioTokens;
		}
		if (typeof chunk.usage._ext?.inputVideoTokens === "number") {
			inputDetails.input_videos = chunk.usage._ext.inputVideoTokens;
		}
		if (typeof chunk.usage.reasoningTokens === "number") {
			outputDetails.reasoning_tokens = chunk.usage.reasoningTokens;
		}
		if (typeof chunk.usage._ext?.cachedWriteTokens === "number") {
			outputDetails.cached_tokens = chunk.usage._ext.cachedWriteTokens;
		}
		if (typeof chunk.usage._ext?.outputImageTokens === "number") {
			outputDetails.output_images = chunk.usage._ext.outputImageTokens;
		}
		if (typeof chunk.usage._ext?.outputAudioTokens === "number") {
			outputDetails.output_audio = chunk.usage._ext.outputAudioTokens;
		}
		if (typeof chunk.usage._ext?.outputVideoTokens === "number") {
			outputDetails.output_videos = chunk.usage._ext.outputVideoTokens;
		}

		response.usage = {
			prompt_tokens: chunk.usage.inputTokens,
			completion_tokens: chunk.usage.outputTokens,
			total_tokens: chunk.usage.totalTokens,
			...(chunk.usage.serviceTier ? { service_tier: chunk.usage.serviceTier } : {}),
			...(Object.keys(inputDetails).length > 0 ? { input_tokens_details: inputDetails } : {}),
			...(Object.keys(outputDetails).length > 0 ? { output_tokens_details: outputDetails } : {}),
		};
		if (chunk.usage.serviceTier) response.service_tier = chunk.usage.serviceTier;
	}

	return response;
}

export const executor: ProviderExecutor = buildTextExecutor({
	preprocess: (ir, args) =>
		preprocess(
			withNormalizedReasoning(
				ir,
				args.capabilityParams,
				args.providerModelSlug ?? ir.model,
			),
			args,
		),
	execute,
	postprocess,
	transformStream,
});
