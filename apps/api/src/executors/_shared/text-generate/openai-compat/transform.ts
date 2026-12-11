// Purpose: Shared OpenAI-compatible text adapter and transformations.
// Why: Consolidates OpenAI-style quirks across many providers.
// How: Maps IR to OpenAI formats and normalizes streaming events.

// Transformation functions between IR and OpenAI Responses API format

import type { IRChatRequest, IRChatResponse, IRMessage, IRContentPart, IRChoice, IRUsage, IRTool, IRToolResult } from "@core/ir";
import { readAsyncResponseStatus } from "@core/ir";
import { isIRNativeToolDefinition, isOpenAIAstraOutputItem } from "@core/nativeTools";
import { readGatewayStop } from "@core/finish-reason";
import { applyResponsesRequestQuirks, applyResponsesResponseQuirks } from "./responses-quirks";
import { applyReasoningParams } from "./reasoning";
import { getProviderQuirks } from "./quirks";
import { applyPromptCacheFieldPolicy, cacheMarkFields, promptCacheBreakpointValue } from "./prompt-cache-policy";
import { normalizeProviderId } from "@/lib/config/providerAliases";
import { normalizeTextProviderServiceTier } from "@providers/textProfiles";
import { isDiscountedCompletionWindow, routeSupportsBackgroundOptions } from "@core/background-windows";
import { imageDetailForProvider } from "./media-parts";
import { decodeResponsesReasoningItem } from "@protocols/shared/reasoning";
import {
	canReplayReasoning,
	effortRecordFromState,
	openReasoningState,
	reasoningFormatForRoute,
} from "@core/reasoning-state";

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

function readResponseToolCallArguments(item: any): string {
	const raw =
		item?.arguments ??
		item?.function?.arguments ??
		item?.args ??
		item?.input;
	if (typeof raw === "string") return raw || "{}";
	if (raw == null) return "{}";
	try {
		return JSON.stringify(raw);
	} catch {
		return "{}";
	}
}

function readResponseToolCallId(item: any): string | null {
	const candidates = [item?.call_id, item?.id, item?.tool_call_id];
	for (const candidate of candidates) {
		if (typeof candidate === "string" && candidate.trim().length > 0) {
			return candidate;
		}
	}
	return null;
}

function readExecutableResponseToolCall(item: any): { id: string | null; name: string; arguments: string; type: "function" } | null {
	const itemType = String(item?.type ?? "").toLowerCase();
	if (itemType !== "function_call" && itemType !== "tool_call") return null;
	const name = readResponseToolCallName(item);
	if (!name) return null;
	return {
		id: readResponseToolCallId(item),
		name,
		arguments: readResponseToolCallArguments(item),
		type: "function",
	};
}

function readCustomResponseToolCall(item: any): { id: string | null; name: string; arguments: string; type: "custom" } | null {
	if (String(item?.type ?? "").toLowerCase() !== "custom_tool_call") return null;
	const name = readResponseToolCallName(item);
	if (!name) return null;
	return {
		id: readResponseToolCallId(item),
		name,
		arguments: typeof item?.input === "string" ? item.input : readResponseToolCallArguments(item),
		type: "custom",
	};
}

/**
 * Providers whose Responses API takes OpenAI's flat function tools
 * (`{type, name, parameters}`), object `tool_choice` and `text.format`.
 * SambaNova, Scaleway and Ambient publish OpenAPI specs with exactly that shape.
 * The others listed get chat-style `tools[].function` and `response_format`.
 */
function usesOpenAIResponsesShape(providerId?: string): boolean {
	const canonicalProviderId = providerId ? normalizeProviderId(providerId) : providerId;
	return (
		canonicalProviderId === "openai" ||
		canonicalProviderId === "sambanova" ||
		canonicalProviderId === "scaleway" ||
		canonicalProviderId === "ambient" ||
		canonicalProviderId === "openai-eu" ||
		canonicalProviderId === "empiriolabs" ||
		canonicalProviderId === "xiaomi" ||
		canonicalProviderId === "deepseek" ||
		canonicalProviderId === "meta" ||
		canonicalProviderId === "amazon-bedrock" ||
		canonicalProviderId === "byteplus" ||
		canonicalProviderId === "clarifai" ||
		canonicalProviderId === "darkbloom" ||
		canonicalProviderId === "doubleword" ||
		canonicalProviderId === "stepfun" ||
		canonicalProviderId === "sakana" ||
		canonicalProviderId === "sail-research" ||
		canonicalProviderId === "ovhcloud" ||
		canonicalProviderId === "nebius-token-factory" ||
		canonicalProviderId === "nebius-token-factory-eu-north-1" ||
		canonicalProviderId === "nebius-token-factory-us-central-1"
	);
}

// Responses APIs whose function_call_output.output may be a list of input_text,
// input_image and input_file parts (Moonshot's has no input_file), from each provider's
// published spec. The others (SambaNova, Groq, Fireworks, DeepInfra, OVHcloud, Perplexity) take a string.
const TOOL_OUTPUT_PARTS_PROVIDERS = new Set([
	"openai", "openai-eu", "azure", "ambient", "moonshot-ai", "moonshotai",
	"nebius-token-factory", "nebius-token-factory-eu-north-1", "nebius-token-factory-us-central-1",
]);
const TOOL_OUTPUT_NO_FILE_PROVIDERS = new Set(["moonshot-ai", "moonshotai"]);

/**
 * function_call_output.output: the client's content parts where the provider
 * accepts a list, otherwise the text parts joined (never a JSON string of the list).
 * A Responses input_file decodes to an IR file part (older decoders kept it as a provider_block).
 */
function mapToolResultOutput(result: IRToolResult, providerId?: string): any {
	const canonicalProviderId = providerId ? normalizeProviderId(providerId) : providerId;
	if (result.parts?.length && canonicalProviderId && TOOL_OUTPUT_PARTS_PROVIDERS.has(canonicalProviderId)) {
		const takesFiles = !TOOL_OUTPUT_NO_FILE_PROVIDERS.has(canonicalProviderId);
		const parts = result.parts
			.filter((part) => part.type === "text" || part.type === "image"
				|| (takesFiles && (part.type === "file" || (part.type === "provider_block" && part.block?.type === "input_file"))))
			.map((part) => mapContentPart(part, providerId));
		if (parts.length > 0) return parts;
	}
	// OpenAI accepts a breakpoint on an input_text block inside
	// function_call_output; the cache policy collapses it elsewhere.
	return result.cacheControl
		? [mapContentPart({ type: "text", text: result.content, cacheControl: result.cacheControl }, providerId)]
		: result.content;
}

function supportsOpenAIAsyncToolCalling(providerId?: string): boolean {
	const canonicalProviderId = providerId ? normalizeProviderId(providerId) : providerId;
	return canonicalProviderId === "openai" || canonicalProviderId === "openai-eu";
}

function addMetaWebSearchTool(request: any, ir: IRChatRequest): void {
	if (ir.webSearchOptions === undefined) return;
	const tools = Array.isArray(request.tools) ? [...request.tools] : [];
	const hasWebSearchTool = tools.some((tool) => {
		if (!tool || typeof tool !== "object") return false;
		const type = String(tool.type ?? "").toLowerCase();
		return type === "web_search" || type.startsWith("web_search_");
	});
	if (hasWebSearchTool) return;

	const options = ir.webSearchOptions && typeof ir.webSearchOptions === "object"
		? ir.webSearchOptions as Record<string, unknown>
		: {};
	const searchContextSize = typeof options.search_context_size === "string"
		&& ["low", "medium", "high"].includes(options.search_context_size)
		? options.search_context_size
		: undefined;
	const rawLocation = options.user_location;
	const userLocationFields = rawLocation && typeof rawLocation === "object" && !Array.isArray(rawLocation)
		? Object.fromEntries(Object.entries(rawLocation as Record<string, unknown>).filter(
			([key, value]) => ["country", "region", "city", "timezone"].includes(key)
				&& typeof value === "string"
				&& value.length <= 128,
		))
		: {};
	const userLocation = Object.keys(userLocationFields).length > 0
		? { type: "approximate", ...userLocationFields }
		: undefined;

	tools.push({
		...(searchContextSize ? { search_context_size: searchContextSize } : {}),
		...(userLocation ? { user_location: userLocation } : {}),
		// Keep the fixed type last so no caller-controlled field can replace it.
		type: "web_search_preview",
	});
	request.tools = tools;
}
/**
 * Transform IR request to OpenAI Responses API format
 *
 * The Responses API uses "input" items instead of "messages":
 * - message items (conversation turns)
 * - function_call items (tool calls from assistant)
 * - function_call_output items (tool results from user)
 *
 * @param ir - IR chat request
 * @param providerModelSlug - Provider's native model name (optional)
 * @returns OpenAI Responses API request
 */
export function irToOpenAIResponses(
	ir: IRChatRequest,
	providerModelSlug?: string | null,
	providerId?: string,
	capabilityParams?: Record<string, any> | null,
	actualProviderId?: string,
	options?: { replayModel?: string | null },
): any {
	const asyncToolProviderId = actualProviderId ?? providerId;
	const inputItems: any[] = [];
	// Azure deployment names need not name the model, so callers can pass the model to compare.
	const replayTarget = { providerId: actualProviderId ?? providerId, model: options?.replayModel ?? providerModelSlug ?? ir.model };

	// Convert IR messages to Responses API input items
	for (const msg of ir.messages) {
		// Input items the IR keeps verbatim go back as they came, in place. The
		// execute stage has already removed them for providers other than OpenAI.
		if (msg.role !== "tool" && msg.role !== "assistant" && msg.content.some((part) => part.type === "responses_item")) {
			let pending: any[] = [];
			const flush = () => {
				if (pending.length) inputItems.push({ type: "message", role: msg.role, content: pending });
				pending = [];
			};
			for (const part of msg.content) {
				if (part.type === "responses_item") {
					flush();
					inputItems.push({ ...part.item });
				} else {
					pending.push(mapContentPart(part, providerId));
				}
			}
			flush();
			continue;
		}
		if (msg.role === "system") {
			inputItems.push({
				type: "message",
				role: "system",
				content: msg.content.map((part) => mapContentPart(part, providerId)),
			});
		} else if (msg.role === "developer") {
			inputItems.push({
				type: "message",
				role: "developer",
				content: msg.content.map((part) => mapContentPart(part, providerId)),
			});
		} else if (msg.role === "user") {
			inputItems.push({
				type: "message",
				role: "user",
				content: msg.content.map((part) => mapContentPart(part, providerId)),
			});
		} else if (msg.role === "assistant") {
			if ((asyncToolProviderId === "openai" || asyncToolProviderId === "openai-eu") && msg.responsesOutput?.some(isOpenAIAstraOutputItem)) {
				for (const item of msg.responsesOutput) {
					if (item.type !== "reasoning") { inputItems.push({ ...item }); continue; }
					const decoded = decodeResponsesReasoningItem(item);
					if (decoded?.kind !== "part") continue;
					const origin = msg.responsesOutputOrigin;
					const replay = toResponsesReasoningInputItem({ ...decoded.part, reasoningModel: decoded.part.reasoningModel ?? origin?.model, reasoningProvider: decoded.part.reasoningProvider ?? origin?.provider }, replayTarget);
					if (replay) inputItems.push(replay);
				}
				continue;
			}
			// Reasoning items go back only to the provider family (and model)
			// that issued their encrypted_content; others are dropped. Items go back
			// in the order the provider wrote them ("keep those items in their
			// original order"), so text written before a later reasoning item is its
			// own message item ahead of that reasoning, and reasoning written between
			// tool calls goes before the call it preceded.
			const toolCallIds = new Set((msg.toolCalls ?? []).map((call) => call.id));
			const anchoredReasoning = new Map<string, any[]>();
			let pendingContent: any[] = [];
			const flushAssistantMessage = () => {
				// Assistant message with optional tool calls
				if (hasMeaningfulAssistantContent(pendingContent)) {
					inputItems.push({
						type: "message",
						role: "assistant",
						content: pendingContent,
						...(msg.phase !== undefined ? { phase: msg.phase } : {}),
					});
				}
				pendingContent = [];
			};
			for (const part of msg.content) {
				if (part.type === "responses_item") {
					flushAssistantMessage();
					inputItems.push({ ...part.item });
					continue;
				}
				if (part.type !== "reasoning_text") {
					const mapped = mapAssistantContentPart(part);
					if (mapped) pendingContent.push(mapped);
					continue;
				}
				const item = toResponsesReasoningInputItem(part, replayTarget);
				if (!item) continue;
				if (part.beforeToolCallId && toolCallIds.has(part.beforeToolCallId)) {
					anchoredReasoning.set(part.beforeToolCallId, [...(anchoredReasoning.get(part.beforeToolCallId) ?? []), item]);
				} else {
					flushAssistantMessage();
					inputItems.push(item);
				}
			}
			flushAssistantMessage();

			// Add tool calls as function_call items
			if (msg.toolCalls) {
				for (const tc of msg.toolCalls) {
					inputItems.push(...(anchoredReasoning.get(tc.id) ?? []));
					inputItems.push(tc.type === "custom"
						? {
							type: "custom_tool_call",
							call_id: tc.id,
							name: tc.name,
							input: tc.arguments,
						}
						: {
							type: "function_call",
							call_id: tc.id,
							name: tc.name,
							arguments: tc.arguments,
						});
				}
			}
		} else if (msg.role === "tool") {
			// Tool results as function_call_output items
			for (const result of msg.toolResults) {
				inputItems.push({
					type: result.type === "custom" ? "custom_tool_call_output" : "function_call_output",
					call_id: result.toolCallId,
					output: mapToolResultOutput(result, providerId),
				});
			}
		}
	}

	// Build Responses API request
	const useOpenAIShape = usesOpenAIResponsesShape(providerId);
	// Every Responses API (OpenAI's and the compatible ones) takes the
	// conversation as `input`; `input_items` is not a request field anywhere.
	const request: any = {
		model: providerModelSlug || ir.model,
		input: inputItems,
	};

	// Add generation parameters
	if (ir.maxTokens !== undefined) request.max_output_tokens = ir.maxTokens;
	if (ir.temperature !== undefined) request.temperature = ir.temperature;
	if (ir.topP !== undefined) request.top_p = ir.topP;
	if (ir.seed !== undefined) request.seed = ir.seed;

	// Add tool configuration
	if (ir.tools && ir.tools.length > 0) {
		if (useOpenAIShape) {
			request.tools = ir.tools.map((tool) => toOpenAIResponsesTool(tool, true, asyncToolProviderId));
		} else {
			request.tools = ir.tools.map((tool) => toOpenAIResponsesTool(tool, false, asyncToolProviderId));
		}
	}

	if (ir.toolChoice) {
		const rawOpenAIToolChoice = (ir.vendor as any)?.openai?.tool_choice;
		if (useOpenAIShape && rawOpenAIToolChoice && typeof rawOpenAIToolChoice === "object") {
			request.tool_choice = rawOpenAIToolChoice;
		} else if (typeof ir.toolChoice === "string") {
			request.tool_choice = ir.toolChoice;
		} else {
			const selectedToolName = ir.toolChoice.name;
			const selectedTool = ir.tools?.find((tool) => tool.name === selectedToolName);
			if (isIRNativeToolDefinition(selectedTool)) {
				request.tool_choice = selectedToolName;
			} else if (useOpenAIShape) {
				request.tool_choice = {
					type: "function",
					name: selectedToolName,
				};
			} else {
				request.tool_choice = {
					type: "function",
					function: { name: selectedToolName },
				};
			}
		}
	}

	if (ir.parallelToolCalls !== undefined) {
		request.parallel_tool_calls = ir.parallelToolCalls;
	}

	// Add reasoning configuration
	applyReasoningParams({ ir, request, providerId, providerModelSlug });
	if (ir.reasoning?.persistentDeadline && (providerId === "openai" || providerId === "openai-eu")) {
		request.reasoning = { ...(request.reasoning ?? {}), experimental: { persistent: { deadline: ir.reasoning.persistentDeadline } } };
	}

	// Add response format
	// For Responses API: use text.format instead of response_format
	if (ir.responseFormat) {
		if (useOpenAIShape) {
			// OpenAI Responses API uses text.format
			if (ir.responseFormat.type === "json_object") {
				request.text = { format: { type: "json_object" } };
			} else if (ir.responseFormat.type === "json_schema") {
				// Ensure schema has additionalProperties: false for OpenAI strict mode.
				// StepFun defaults strict to false and does not document this OpenAI-only constraint.
				const schema = ir.responseFormat.schema;
				if (providerId !== "stepfun" && schema && typeof schema === "object" && !("additionalProperties" in schema)) {
					schema.additionalProperties = false;
				}

				request.text = {
					format: {
						type: "json_schema",
						name: ir.responseFormat.name || "response",
						schema: schema,
						strict: providerId === "stepfun"
							? ir.responseFormat.strict ?? false
							: ir.responseFormat.strict !== false,
					},
				};
			}
		} else {
			// Other providers (like Xiaomi) may use response_format
			if (ir.responseFormat.type === "json_object") {
				request.response_format = { type: "json_object" };
			} else if (ir.responseFormat.type === "json_schema") {
				// Ensure schema has additionalProperties: false for strict mode
				const schema = ir.responseFormat.schema;
				if (schema && typeof schema === "object" && !("additionalProperties" in schema)) {
					schema.additionalProperties = false;
				}

				request.response_format = {
					type: "json_schema",
					json_schema: {
						name: ir.responseFormat.name || "response",
						schema: schema,
						strict: ir.responseFormat.strict !== false, // Default to true
					},
				};
			}
		}
	}

	// Add advanced parameters
	if (ir.frequencyPenalty !== undefined) request.frequency_penalty = ir.frequencyPenalty;
	if (ir.presencePenalty !== undefined) request.presence_penalty = ir.presencePenalty;
	if (ir.logitBias) request.logit_bias = ir.logitBias;
	if (ir.stop) request.stop = ir.stop;
	if (ir.logprobs) request.logprobs = ir.logprobs;
	if (ir.topLogprobs) request.top_logprobs = ir.topLogprobs;
	if (ir.maxToolCalls !== undefined) request.max_tool_calls = ir.maxToolCalls;
	if (ir.background !== undefined) request.background = ir.background;
	if (ir.serviceTier !== undefined) {
		// The provider's own name for the tier (OpenAI, Azure and DeepInfra call standard "default").
		request.service_tier = normalizeTextProviderServiceTier(actualProviderId ?? providerId ?? "", ir.serviceTier) ?? ir.serviceTier;
	}
	// Routing only sends background_options to routes that run them (see core/background-windows).
	if (ir.backgroundOptions && routeSupportsBackgroundOptions(actualProviderId ?? providerId)) {
		const { completionWindow, continuationId } = ir.backgroundOptions;
		request.background_options = {
			...(completionWindow ? { completion_window: completionWindow } : {}),
			...(continuationId ? { continuation_id: continuationId } : {}),
		};
		// The discount applies only on Standard processing; "auto" could pick another tier.
		if (isDiscountedCompletionWindow(completionWindow)) request.service_tier = "default";
	}
	if (ir.store !== undefined) request.store = ir.store;
	// CreateResponse's stream_options only defines include_obfuscation. Chat's include_usage is
	// rejected by Responses APIs (Groq returns 400 "unknown field `include_usage`").
	if (ir.streamOptions && typeof ir.streamOptions === "object") {
		const { include_usage: _includeUsage, ...responsesStreamOptions } = ir.streamOptions as Record<string, unknown>;
		if (Object.keys(responsesStreamOptions).length > 0) request.stream_options = responsesStreamOptions;
	}
	if (ir.truncation !== undefined) request.truncation = ir.truncation;
	if (ir.include !== undefined) request.include = ir.include;
	if (ir.conversation !== undefined) request.conversation = ir.conversation;
	if (ir.previousResponseId !== undefined) request.previous_response_id = ir.previousResponseId;
	if (ir.prompt !== undefined) request.prompt = ir.prompt;
	// Never send null: absent keys stay absent. The pipeline has already namespaced the key per workspace.
	if (typeof ir.promptCacheKey === "string" && ir.promptCacheKey.length > 0) request.prompt_cache_key = ir.promptCacheKey;
	if (ir.promptCacheRetention !== undefined) request.prompt_cache_retention = ir.promptCacheRetention;
	if (ir.promptCacheOptions !== undefined) request.prompt_cache_options = ir.promptCacheOptions;
	if (ir.safetyIdentifier !== undefined) request.safety_identifier = ir.safetyIdentifier;
	if (ir.webSearchOptions !== undefined) request.web_search_options = ir.webSearchOptions;
	if (providerId && normalizeProviderId(providerId) === "meta") addMetaWebSearchTool(request, ir);
	const openAIContextManagement = ir.contextManagement
		?? (ir.vendor as any)?.openai?.context_management;
	if (
		(providerId === "openai" || providerId === "openai-eu")
		&& openAIContextManagement
	) {
		const entries = Array.isArray(openAIContextManagement)
			? openAIContextManagement
			: [openAIContextManagement];
		request.context_management = entries.map((entry: any) => ({
			type: entry.type,
			...(typeof entry.compact_threshold === "number"
				? { compact_threshold: entry.compact_threshold }
				: {}),
		}));
	}
	if (ir.textVerbosity !== undefined) {
		request.text = {
			...(request.text ?? {}),
			verbosity: ir.textVerbosity,
		};
	}
	if (ir.modalities !== undefined) request.modalities = ir.modalities;
	if (ir.imageConfig !== undefined) {
		request.image_config = {
			...(ir.imageConfig.aspectRatio !== undefined ? { aspect_ratio: ir.imageConfig.aspectRatio } : {}),
			...(ir.imageConfig.imageSize !== undefined ? { image_size: ir.imageConfig.imageSize } : {}),
			...(Array.isArray(ir.imageConfig.fontInputs)
				? {
					font_inputs: ir.imageConfig.fontInputs.map((entry) => ({
						font_url: entry.fontUrl,
						text: entry.text,
					})),
				}
				: {}),
			...(Array.isArray(ir.imageConfig.superResolutionReferences)
				? { super_resolution_references: ir.imageConfig.superResolutionReferences }
				: {}),
		};
	}
	const rawRequest = ir.rawRequest && typeof ir.rawRequest === "object" && !Array.isArray(ir.rawRequest)
		? ir.rawRequest as Record<string, any>
		: {};
	if (rawRequest.quality !== undefined) request.quality = rawRequest.quality;
	if (rawRequest.background !== undefined) request.background = rawRequest.background;
	if (rawRequest.output_format !== undefined) request.output_format = rawRequest.output_format;
	if (rawRequest.output_compression !== undefined) request.output_compression = rawRequest.output_compression;
	if (rawRequest.moderation !== undefined) request.moderation = rawRequest.moderation;
	if (ir.userId) request.user = ir.userId;
	if (ir.metadata) request.metadata = ir.metadata;

	applyPromptCacheFieldPolicy(request, { providerId: actualProviderId ?? providerId, model: providerModelSlug, irModel: ir.model });

	// Apply provider-specific request transformations (e.g., Z.AI thinking mode)
	applyResponsesRequestQuirks({
		ir,
		providerId,
		model: providerModelSlug,
		request,
	});

	return request;
}

function toOpenAIResponsesTool(tool: IRTool, useOpenAIShape: boolean, providerId?: string): any {
	const supportsAsync = supportsOpenAIAsyncToolCalling(providerId);
	if (isIRNativeToolDefinition(tool)) {
		const raw = { ...(tool.raw ?? {}) };
		delete raw.async;
		if (supportsAsync && tool.type === "custom") {
			const nestedCustom = raw.custom && typeof raw.custom === "object"
				? raw.custom as Record<string, any>
				: {};
			delete raw.custom;
			return {
				...raw,
				type: "custom",
				name: tool.name,
				description: tool.description ?? nestedCustom.description,
				format: raw.format ?? nestedCustom.format,
				...(tool.async !== undefined ? { async: tool.async } : {}),
			};
		}
		return {
			...raw,
			type: tool.type,
			...(supportsAsync && tool.async !== undefined ? { async: tool.async } : {}),
		};
	}

	if (useOpenAIShape) {
		return {
			type: "function",
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
			...(tool.strict !== undefined ? { strict: tool.strict } : {}),
			...(supportsAsync && tool.async !== undefined ? { async: tool.async } : {}),
			...cacheMarkFields(tool.cacheControl),
		};
	}

	return {
		type: "function",
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
			...(tool.strict !== undefined ? { strict: tool.strict } : {}),
		},
		...cacheMarkFields(tool.cacheControl),
	};
}

/**
 * Map IR content part to Responses API content item
 */
function mapContentPart(part: IRContentPart, providerId?: string): any {
	if (part.type === "responses_media") return { ...part.block };
	if (part.type === "text") {
		const promptCacheBreakpoint = part.cacheControl?.type === "prompt_cache_breakpoint"
			? promptCacheBreakpointValue(part.cacheControl)
			: undefined;
		return {
			type: "input_text",
			text: part.text,
			...(promptCacheBreakpoint
				? { prompt_cache_breakpoint: promptCacheBreakpoint }
				: part.cacheControl ? { cache_control: part.cacheControl } : {}),
		};
	}

	if (part.type === "reasoning_text") {
		return { type: "input_text", text: part.text };
	}

	if (part.type === "image") {
		const detail = imageDetailForProvider(part.detail, providerId);
		// Responses `input_image` takes an image_url (URL or data URL) or a file_id.
		// https://platform.openai.com/docs/api-reference/responses/create
		const image = part.source === "id"
			? { file_id: part.data }
			: {
				image_url: part.source === "url" || part.data.startsWith("data:")
					? part.data
					: `data:${part.mimeType || "image/jpeg"};base64,${part.data}`,
			};
		return {
			type: "input_image",
			...image,
			...(detail ? { detail } : {}),
			...cacheMarkFields(part.cacheControl),
		};
	}

	if (part.type === "audio") {
		if (part.responsesBlock && (providerId === "openai" || providerId === "openai-eu")) return { ...part.responsesBlock };
		const inputAudio = part.source === "url"
			? { url: part.data, ...(part.format ? { format: part.format } : {}) }
			: { data: part.data, format: part.format || "wav" };
		return {
			type: "input_audio",
			input_audio: inputAudio,
			...(part.cacheControl?.type === "prompt_cache_breakpoint"
				? { prompt_cache_breakpoint: promptCacheBreakpointValue(part.cacheControl) }
				: {}),
		};
	}

	if (part.type === "file") {
		// Responses `input_file`: file_data (a data URL), file_url or file_id.
		// https://platform.openai.com/docs/api-reference/responses/create
		const filename = part.filename ? { filename: part.filename } : {};
		const file = part.source === "data"
			? { file_data: `data:${part.mimeType || "application/pdf"};base64,${part.data}` }
			: part.source === "url"
				? { file_url: part.data }
				: { file_id: part.data };
		return { type: "input_file", ...filename, ...file, ...cacheMarkFields(part.cacheControl) };
	}

	if (part.type === "provider_block") return { ...part.block };

	// Responses video parts are `input_video` with `video_url` as a string
	// (SambaNova's and BytePlus's Responses references).
	if (part.type === "video") {
		return {
			type: "input_video",
			video_url: part.url,
		};
	}

	// Fallback: unknown type -> text
	return { type: "input_text", text: String(part) };
}

/**
 * A Responses `reasoning` input item carrying the part's encrypted_content,
 * or null unless the target route issued it. Without the server-side store,
 * OpenAI, Azure and xAI continue reasoning only from encrypted_content.
 * https://platform.openai.com/docs/guides/reasoning#encrypted-reasoning-items
 */
/**
 * Responses APIs that continue from plain reasoning text sent back as a
 * `reasoning` item with `reasoning_text` content (they issue no encrypted state):
 * Groq (https://console.groq.com/docs/responses-api), DeepSeek (which needs it in
 * tool loops) and Xiaomi MiMo.
 */
function takesPlainResponsesReasoning(providerId: string | undefined): boolean {
	return providerId === "groq" || providerId === "deepseek" || providerId === "xiaomi";
}

function toResponsesReasoningInputItem(
	part: Extract<IRContentPart, { type: "reasoning_text" }>,
	target: { providerId?: string; model?: string | null },
): any | null {
	// A reasoning item a native Responses stream passed through keeps the provider's own
	// unsealed encrypted_content (DeepSeek's is an id), which decodes with no origin. Its
	// text still goes back; sealed values from another provider record their origin and don't.
	const unsealed = !part.reasoningProvider && !part.reasoningModel && (!part.reasoningFormat || part.reasoningFormat === "openai-responses-v1");
	if (unsealed && part.text && takesPlainResponsesReasoning(target.providerId)) {
		return { type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: part.text }] };
	}
	if (!part.encryptedContent) return null;
	const origin = { format: part.reasoningFormat, model: part.reasoningModel, provider: part.reasoningProvider };
	if (!canReplayReasoning(origin, { providerId: target.providerId, model: target.model })) return null;
	const summaryText = part.summary ?? "";
	return {
		type: "reasoning",
		...(part.reasoningId ? { id: part.reasoningId } : {}),
		summary: summaryText ? [{ type: "summary_text", text: summaryText }] : [],
		encrypted_content: part.encryptedContent,
	};
}

/**
 * The gateway sends Responses requests with `store: false`, so reasoning can
 * only continue across tool-loop steps through encrypted reasoning items.
 * Request them for reasoning models, as OpenAI and xAI recommend for
 * stateless use.
 */
export function ensureEncryptedReasoningInclude(request: any): void {
	if (!request || typeof request !== "object") return;
	const include = Array.isArray(request.include) ? [...request.include] : [];
	if (!include.includes("reasoning.encrypted_content")) include.push("reasoning.encrypted_content");
	request.include = include;
}

/** Whether a route's capability params describe a reasoning model. */
export function capabilitySupportsReasoning(capabilityParams?: Record<string, any> | null): boolean {
	if (!capabilityParams || typeof capabilityParams !== "object") return false;
	const isReasoningKey = (key: unknown) => typeof key === "string"
		&& (key === "reasoning" || key.startsWith("reasoning.") || key === "reasoning_effort");
	const declares = (raw: unknown): boolean => {
		if (Array.isArray(raw)) return raw.some(isReasoningKey);
		if (raw && typeof raw === "object") {
			return Object.entries(raw).some(([key, value]) => isReasoningKey(key) && value !== false && value != null);
		}
		return false;
	};
	// Catalogue capabilities keep params as top-level keys (`reasoning`, `reasoning.effort`);
	// some routes nest them under request.allowlist, request.params or params.
	return declares(capabilityParams.request?.allowlist)
		|| declares(capabilityParams.request?.params)
		|| declares(capabilityParams.params)
		|| declares(capabilityParams);
}

function mapAssistantContentPart(part: IRContentPart): any {
	if (part.type === "text") {
		return { type: "output_text", text: part.text };
	}
	if (part.type === "reasoning_text" || part.type === "provider_block" || part.type === "file") {
		// Reasoning travels as reasoning items; provider blocks (for example
		// Claude thinking from a Messages client) have no Responses equivalent.
		return null;
	}
	return { type: "output_text", text: String(part) };
}

function hasMeaningfulAssistantContent(content: any[]): boolean {
	return content.some((part) => {
		if (!part || typeof part !== "object") return false;
		return typeof part.text === "string" && part.text.length > 0;
	});
}

/**
 * Transform OpenAI Responses API response to IR format
 *
 * Responses API output_items contain:
 * - message items (text/reasoning responses)
 * - function_call items (tool calls)
 *
 * @param json - OpenAI Responses API response
 * @param requestId - Gateway request ID
 * @param model - Model name
 * @param provider - Provider name
 * @returns IR chat response
 */
export function openAIResponsesToIR(
	json: any,
	requestId: string,
	model: string,
	provider: string,
): IRChatResponse {
	const choices: IRChoice[] = [];

	// Apply provider-specific response normalization (e.g., Z.AI multi-message format)
	const quirks = getProviderQuirks(provider);

	if (quirks.normalizeResponse) {
		quirks.normalizeResponse({ response: json, ir: null as any });
	}

	// Process output items
	// Responses output_index is an output item position, not a choice index.
	// The Responses API does not expose chat-style n-best choices, so keep all output
	// items for a response on the same assistant choice.
	const choicesMap = new Map<number, IRChoice>();
	const toInlineImagePart = (value: any): IRContentPart | null => {
		if (!value || typeof value !== "object") return null;
		const type = String(value.type ?? "").toLowerCase();
		const isImageType =
			type === "output_image" ||
			type === "image" ||
			type === "image_url" ||
			type === "input_image";
		if (!isImageType) return null;

		const b64 =
			typeof value.b64_json === "string"
				? value.b64_json
				: typeof value.data === "string"
					? value.data
					: null;
		const mimeType =
			typeof value.mime_type === "string"
				? value.mime_type
				: typeof value.mimeType === "string"
					? value.mimeType
					: undefined;

		if (b64) {
			return {
				type: "image",
				source: "data",
				data: b64,
				...(mimeType ? { mimeType } : {}),
			};
		}

		const urlValue =
			typeof value.image_url === "string"
				? value.image_url
				: typeof value.image_url?.url === "string"
					? value.image_url.url
					: typeof value.url === "string"
						? value.url
						: null;
		if (!urlValue) return null;

		return {
			type: "image",
			source: "url",
			data: urlValue,
			...(mimeType ? { mimeType } : {}),
		};
	};

	const extractInlineImages = (value: any): IRContentPart[] => {
		if (!Array.isArray(value)) return [];
		const out: IRContentPart[] = [];
		for (const part of value) {
			const imagePart = toInlineImagePart(part);
			if (imagePart) out.push(imagePart);
		}
		return out;
	};

	const toInlineAudioPart = (value: any): IRContentPart | null => {
		if (!value || typeof value !== "object") return null;
		const type = String(value.type ?? "").toLowerCase();
		const isAudioType =
			type === "output_audio" ||
			type === "audio" ||
			type === "audio_url" ||
			type === "input_audio";
		if (!isAudioType) return null;

		const mimeType =
			typeof value.mime_type === "string"
				? value.mime_type
				: typeof value.mimeType === "string"
					? value.mimeType
					: undefined;
		const normalizedMimeType = mimeType?.toLowerCase();
		const format =
			typeof value.format === "string"
				? value.format
				: normalizedMimeType === "audio/wav" || normalizedMimeType === "audio/x-wav"
					? "wav"
					: normalizedMimeType === "audio/mpeg" || normalizedMimeType === "audio/mp3"
						? "mp3"
						: normalizedMimeType === "audio/flac"
							? "flac"
							: normalizedMimeType === "audio/m4a" || normalizedMimeType === "audio/mp4" || normalizedMimeType === "audio/x-m4a"
								? "m4a"
								: normalizedMimeType === "audio/ogg"
									? "ogg"
									: normalizedMimeType === "audio/l16" || normalizedMimeType === "audio/pcm"
										? "pcm16"
										: normalizedMimeType === "audio/l24"
											? "pcm24"
											: undefined;

		const b64 =
			typeof value.b64_json === "string"
				? value.b64_json
				: typeof value.audio_base64 === "string"
					? value.audio_base64
					: typeof value.data === "string"
						? value.data
						: null;
		if (b64) {
			return {
				type: "audio",
				source: "data",
				data: b64,
				...(format ? { format } : {}),
			};
		}

		const urlValue =
			typeof value.audio_url === "string"
				? value.audio_url
				: typeof value.audio_url?.url === "string"
					? value.audio_url.url
					: typeof value.url === "string"
						? value.url
						: null;
		if (!urlValue) return null;

		return {
			type: "audio",
			source: "url",
			data: urlValue,
			...(format ? { format } : {}),
		};
	};

	const extractInlineAudios = (value: any): IRContentPart[] => {
		if (!Array.isArray(value)) return [];
		const out: IRContentPart[] = [];
		for (const part of value) {
			const audioPart = toInlineAudioPart(part);
			if (audioPart) out.push(audioPart);
		}
		return out;
	};

	const outputItems = Array.isArray(json?.output_items)
		? json.output_items
		: (Array.isArray(json?.output) ? json.output : []);

	const reasoningAfterCall: Array<Extract<IRContentPart, { type: "reasoning_text" }>> = [];
	for (const item of outputItems) {
		const index = 0;

		if (!choicesMap.has(index)) {
			choicesMap.set(index, {
				index,
				message: {
					role: "assistant",
					content: [], // Array of content parts
					toolCalls: [],
				},
				finishReason: null,
			});
		}

		const choice = choicesMap.get(index)!;

		// Handle different output item types
		if (item.type === "message") {
			if (item.phase !== undefined) {
				choice.message.phase = item.phase;
			}
			// Check if the item has pre-parsed content parts (e.g., from Google Nano Banana quirk)
			// This allows quirks to provide already-structured IR content parts
			if (item._contentParts && Array.isArray(item._contentParts)) {
				// Use the pre-parsed content parts directly
				choice.message.content.push(...item._contentParts);
			} else {
				// Regular assistant message
				const contentItems = Array.isArray(item.content) ? item.content : [];
				const content = extractTextFromContent(contentItems);
				const annotations = contentItems.flatMap((part: any) =>
					Array.isArray(part?.annotations) ? part.annotations : []);
				const refusal = contentItems.find((part: any) =>
					part?.type === "refusal" && typeof part?.refusal === "string")?.refusal;
				if (typeof refusal === "string") choice.message.refusal = refusal;

				// Apply provider-specific reasoning extraction
				const { main, reasoning } = applyResponsesResponseQuirks({
					providerId: provider,
					item,
					rawContent: content,
				});

				// Add reasoning as reasoning_text content parts
				if (reasoning.length > 0) {
					for (const reasoningText of reasoning) {
						choice.message.content.push({
							type: "reasoning_text",
							text: reasoningText,
						});
					}
				}

				// Add main content as text part
				if (main) {
					choice.message.content.push({
						type: "text",
						text: main,
						...(annotations.length > 0 ? { annotations } : {}),
					});
				}

				choice.message.content.push(...extractInlineImages(item.content));
				choice.message.content.push(...extractInlineAudios(item.content));
			}
		} else if (item.type === "reasoning" || item.type === "reasoning_details") {
			// The gateway's own Claude effort record (see sealEffortRecord) is not
			// reasoning: it belongs on the message, never in its content.
			const effortRecord = effortRecordFromState(openReasoningState(item?.encrypted_content));
			if (effortRecord) {
				choice.message.effortRecord = effortRecord;
				continue;
			}
			const reasoningText = extractReasoningText(item);
			const reasoningPart = readResponsesReasoningState(item, reasoningText, provider, model)
				?? (reasoningText ? { type: "reasoning_text" as const, text: reasoningText } : null);
			if (reasoningPart) {
				choice.message.content.push(reasoningPart);
				// Reasoning written after a tool call precedes the next one.
				if ((choice.message.toolCalls?.length ?? 0) > 0) reasoningAfterCall.push(reasoningPart);
			}
		} else if (
			item.type === "output_image" ||
			item.type === "image" ||
			item.type === "image_url"
		) {
			const imagePart = toInlineImagePart(item);
			if (imagePart) {
				choice.message.content.push(imagePart);
			}
		} else if (
			item.type === "output_audio" ||
			item.type === "audio" ||
			item.type === "audio_url"
		) {
			const audioPart = toInlineAudioPart(item);
			if (audioPart) {
				choice.message.content.push(audioPart);
			}
		} else if ((provider === "openai" || provider === "openai-eu") && isOpenAIAstraOutputItem(item)) {
			choice.message.content.push({ type: "responses_item", item: { ...item } });
		} else {
			const toolCall = readCustomResponseToolCall(item) ?? readExecutableResponseToolCall(item);
			if (!toolCall) continue;
			// Tool call from assistant
			choice.message.toolCalls = choice.message.toolCalls || [];
			const callId = toolCall.id || `call_${requestId}_${index}_${choice.message.toolCalls.length}`;
			choice.message.toolCalls.push({
				id: callId,
				name: toolCall.name,
				arguments: toolCall.arguments,
				...(toolCall.type === "custom" ? { type: "custom" as const } : {}),
			});
			for (const part of reasoningAfterCall.splice(0)) part.beforeToolCallId = callId;
		}
	}

	// Convert map to array and determine finish reasons
	const choicesList = Array.from(choicesMap.values());
	if ((provider === "openai" || provider === "openai-eu") && outputItems.some(isOpenAIAstraOutputItem) && choicesList[0]) {
		choicesList[0].message.responsesOutput = outputItems.map((item: Record<string, any>) => ({ ...item }));
		choicesList[0].message.responsesOutputOrigin = { provider, model };
	}

	for (const choice of choicesList) {
		// Determine finish reason
		if (json.status === "failed" || json.error) {
			choice.finishReason = "error";
		} else if (json.status === "incomplete") {
			const reason = json.incomplete_details?.reason;
			choice.finishReason = reason === "content_filter" ? "content_filter" : "length";
			if (reason === "reasoning_deadline_exceeded") choice.finishDetail = reason;
		} else if (choice.message.toolCalls && choice.message.toolCalls.length > 0) {
			choice.finishReason = "tool_calls";
		} else if (json.finish_reason === "length" || json.finish_reason === "max_tokens") {
			choice.finishReason = "length";
		} else if (json.finish_reason === "content_filter") {
			choice.finishReason = "content_filter";
		} else {
			choice.finishReason = "stop";
		}
		// Anthropic's stop_sequence, pause_turn and refusal, carried internally on the
		// canonical Responses stream, and OpenAI-style refusal text.
		const gatewayStop = readGatewayStop(json);
		if (gatewayStop && choice.finishReason !== "error") {
			choice.finishDetail = gatewayStop.reason;
			if (gatewayStop.sequence) choice.stopSequence = gatewayStop.sequence;
		} else if (
			typeof choice.message.refusal === "string" &&
			(choice.finishReason === "stop" || choice.finishReason === "content_filter")
		) {
			choice.finishDetail = "refusal";
		}

		choices.push(choice);
	}

	// A background request the provider has queued or is still running: no output yet, and no
	// finish reason (it has not finished).
	const asyncStatus = readAsyncResponseStatus(json);

	// If no choices were extracted, create a default one
	if (choices.length === 0) {
		choices.push({
			index: 0,
			message: {
				role: "assistant",
				content: [],
			},
			finishReason: asyncStatus ? null : json.status === "incomplete" ? (json.incomplete_details?.reason === "content_filter" ? "content_filter" : "length") : "stop",
			...(json.status === "incomplete" && json.incomplete_details?.reason === "reasoning_deadline_exceeded" ? { finishDetail: "reasoning_deadline_exceeded" as const } : {}),
		});
	}

	// Extract usage
	const usage = normalizeUsage(json.usage);

	// Validate ID presence
	if (!json.id) {
		console.warn(`[ID-VALIDATION] Provider ${provider} did not return response ID in OpenAI Responses format`);
	}

	return {
		id: requestId,
		nativeId: json.id,
		created: json.created_at || json.created || Math.floor(Date.now() / 1000),
		model,
		provider,
		choices,
		usage,
		serviceTier: json.service_tier,
		systemFingerprint: json.system_fingerprint,
		...(asyncStatus ? { asyncStatus } : {}),
	};
}

/**
 * Extract text content from Responses API content array
 */
function extractTextFromContent(content: any[]): string {
	return content
		.filter((item) => item.type === "text" || item.type === "input_text" || item.type === "output_text")
		.map((item) => item.text || "")
		.join("");
}

/**
 * A reasoning part carrying the item's `encrypted_content`. Values sealed by
 * the gateway's own stream transformers (Claude) keep their recorded origin;
 * raw values belong to the provider that returned them (OpenAI, Azure, xAI).
 */
function readResponsesReasoningState(
	item: any,
	text: string,
	provider: string,
	model: string,
): Extract<IRContentPart, { type: "reasoning_text" }> | null {
	const state = openReasoningState(item?.encrypted_content, {
		format: reasoningFormatForRoute(provider, model),
		kind: "encrypted",
	});
	if (!state) return null;
	const summary = Array.isArray(item?.summary)
		? item.summary.map((entry: any) => (typeof entry?.text === "string" ? entry.text : "")).join("")
		: "";
	return {
		type: "reasoning_text",
		text,
		...(summary ? { summary } : {}),
		...(state.kind === "signature" ? { thoughtSignature: state.value } : {}),
		...(state.kind === "redacted" ? { redactedData: state.value } : {}),
		...(state.kind === "encrypted" ? { encryptedContent: state.value } : {}),
		reasoningFormat: state.format,
		reasoningModel: state.model ?? model,
		reasoningProvider: state.provider ?? provider,
		...(state.kind === "encrypted" && typeof item?.id === "string" && item.id ? { reasoningId: item.id } : {}),
	};
}

function extractReasoningText(item: any): string {
	const summary = Array.isArray(item?.summary) ? item.summary : [];
	const content = Array.isArray(item?.content) ? item.content : [];
	const summaryText = summary
		.map((s: any) => (typeof s?.text === "string" ? s.text : ""))
		.join("");
	const contentText = content
		.map((c: any) => (typeof c?.text === "string" ? c.text : ""))
		.join("");
	return contentText || summaryText;
}

function firstFiniteUsageNumber(...values: unknown[]): number | undefined {
	for (const value of values) {
		if (typeof value === "number" && Number.isFinite(value)) return value;
	}
	return undefined;
}

/**
 * Normalize usage from OpenAI format to IR format
 */
function normalizeUsage(usage: any): IRUsage | undefined {
	if (!usage || typeof usage !== "object") return undefined;

	const inputTokens = usage.input_tokens ?? usage.prompt_tokens ?? 0;
	const outputTokens = usage.output_tokens ?? usage.completion_tokens ?? 0;
	const totalTokens = usage.total_tokens ?? inputTokens + outputTokens;

	const inputDetails = usage.input_tokens_details ?? usage.prompt_tokens_details;
	const outputDetails = usage.output_tokens_details ?? usage.completion_tokens_details;
	// Top-level fallbacks (StepFun, DeepSeek, SiliconFlow style) also count inside input.
	const cachedInputTokens = firstFiniteUsageNumber(
		inputDetails?.cached_tokens,
		usage.cached_tokens,
		usage.prompt_cache_hit_tokens,
		usage.cached_input_tokens,
	);
	// Writes nested in input details (OpenAI/Azure GPT-5.6+, Kimi, Alibaba) are part of
	// input tokens; the top-level and output-detail forms are reported on top of input.
	const nestedCachedWriteTokens = firstFiniteUsageNumber(
		inputDetails?.cache_write_tokens,
		inputDetails?.cache_creation_input_tokens,
		inputDetails?.cache_creation_tokens,
	);
	const cachedWriteTokens = nestedCachedWriteTokens ?? firstFiniteUsageNumber(
		usage.cache_write_tokens,
		usage.cache_creation_input_tokens,
		outputDetails?.cached_tokens,
	);
	const cachedWriteTokens5m = firstFiniteUsageNumber(
		usage.cached_write_text_tokens_5m,
		usage.cache_creation?.ephemeral_5m_input_tokens,
	);
	const cachedWriteTokens1h = firstFiniteUsageNumber(
		usage.cached_write_text_tokens_1h,
		usage.cache_creation?.ephemeral_1h_input_tokens,
	);
	// OpenAI GPT-5.6+ (Responses): writes split by lifetime, summing to cache_write_tokens.
	const cachedWriteTokens30m = firstFiniteUsageNumber(
		usage.cached_write_text_tokens_30m,
		inputDetails?.cache_write_tokens_details?.ttl_30m_tokens,
	);
	const cachedWriteTokens12h = firstFiniteUsageNumber(
		usage.cached_write_text_tokens_12h,
		inputDetails?.cache_write_tokens_details?.ttl_12h_tokens,
	);
	const reasoningTokens = outputDetails?.reasoning_tokens;
	const cachedReadTokensAreSubsetOfInput = typeof cachedInputTokens === "number" ? true : undefined;
	const cachedWriteTokensAreSubsetOfInput = typeof nestedCachedWriteTokens === "number" || typeof usage.cache_write_tokens === "number"
		? true
		: typeof cachedWriteTokens === "number" ? false : undefined;
	const serverToolUseRaw =
		usage.server_tool_use && typeof usage.server_tool_use === "object"
			? usage.server_tool_use
			: usage.serverToolUse && typeof usage.serverToolUse === "object"
				? usage.serverToolUse
				: null;
	const datetimeRequests =
		typeof serverToolUseRaw?.datetime_requests === "number"
			? serverToolUseRaw.datetime_requests
			: undefined;
	const webSearchRequests =
		typeof serverToolUseRaw?.web_search_requests === "number"
			? serverToolUseRaw.web_search_requests
			: undefined;
	const webSearchResults =
		typeof serverToolUseRaw?.web_search_results === "number"
			? serverToolUseRaw.web_search_results
			: undefined;
	const webSearchExtraResults =
		typeof serverToolUseRaw?.web_search_extra_results === "number"
			? serverToolUseRaw.web_search_extra_results
			: undefined;
	const webFetchRequests =
		typeof serverToolUseRaw?.web_fetch_requests === "number"
			? serverToolUseRaw.web_fetch_requests
			: undefined;
	const advisorRequests =
		typeof serverToolUseRaw?.advisor_requests === "number"
			? serverToolUseRaw.advisor_requests
			: undefined;
	const imageGenerationRequests =
		typeof serverToolUseRaw?.image_generation_requests === "number"
			? serverToolUseRaw.image_generation_requests
			: undefined;
	const applyPatchRequests =
		typeof serverToolUseRaw?.apply_patch_requests === "number"
			? serverToolUseRaw.apply_patch_requests
			: undefined;
	const serverToolUse =
		datetimeRequests != null ||
		webSearchRequests != null ||
		webSearchResults != null ||
		webSearchExtraResults != null ||
		webFetchRequests != null ||
		advisorRequests != null ||
		imageGenerationRequests != null ||
		applyPatchRequests != null
			? {
				...(datetimeRequests != null ? { datetime_requests: datetimeRequests } : {}),
				...(webSearchRequests != null ? { web_search_requests: webSearchRequests } : {}),
				...(webSearchResults != null ? { web_search_results: webSearchResults } : {}),
				...(webSearchExtraResults != null ? { web_search_extra_results: webSearchExtraResults } : {}),
				...(webFetchRequests != null ? { web_fetch_requests: webFetchRequests } : {}),
				...(advisorRequests != null ? { advisor_requests: advisorRequests } : {}),
				...(imageGenerationRequests != null ? { image_generation_requests: imageGenerationRequests } : {}),
				...(applyPatchRequests != null ? { apply_patch_requests: applyPatchRequests } : {}),
			}
			: undefined;

	return {
		inputTokens,
		outputTokens,
		totalTokens,
		cachedInputTokens,
		cachedReadTokensAreSubsetOfInput,
		...(cachedWriteTokensAreSubsetOfInput !== undefined ? { cachedWriteTokensAreSubsetOfInput } : {}),
		reasoningTokens,
		_ext: {
			inputImageTokens: inputDetails?.input_images,
			inputAudioTokens: inputDetails?.audio_tokens ?? inputDetails?.input_audio,
			inputVideoTokens: inputDetails?.input_videos,
			outputImageTokens: outputDetails?.output_images,
			outputAudioTokens: outputDetails?.audio_tokens ?? outputDetails?.output_audio,
			outputVideoTokens: outputDetails?.output_videos,
			cachedWriteTokens,
			...(cachedWriteTokens5m !== undefined ? { cachedWriteTokens5m } : {}),
			...(cachedWriteTokens1h !== undefined ? { cachedWriteTokens1h } : {}),
			...(cachedWriteTokens30m !== undefined ? { cachedWriteTokens30m } : {}),
			...(cachedWriteTokens12h !== undefined ? { cachedWriteTokens12h } : {}),
			...(serverToolUse ? { serverToolUse } : {}),
		},
	};
}
