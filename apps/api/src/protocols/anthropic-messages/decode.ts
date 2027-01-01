// Purpose: Protocol adapter for client-facing payloads.
// Why: Keeps protocol encoding/decoding separate from provider logic.
// How: Maps between protocol payloads and IR structures.

// Anthropic Messages Protocol - Decoder
// Transforms Anthropic Messages Request -> IR

import type {
	IRChatRequest,
	IRMessage,
	IRContentPart,
	IRToolCall,
	IRToolResult,
	IRTool,
} from "@core/ir";
import { extractToolNameOrType, isNativeAdvisorTool, isNativeWebFetchTool, isNativeWebSearchTool } from "@core/nativeTools";
import { mapAnthropicEffortToIr } from "@core/reasoningEffort";
import { applyToolCallSignatures, decodeAnthropicThinkingBlock, type ToolCallSignature } from "../shared/reasoning";
import {
	normalizeProviderGeoPreferences,
	normalizeProviderCacheOptions,
	resolveTextServiceTier,
} from "../shared/text-normalizers";

/**
 * Anthropic Messages request type
 * Based on: https://docs.anthropic.com/claude/reference/messages_post
 */
export type AnthropicMessagesRequest = {
	model: string;
	messages: AnthropicMessage[];
	system?: string | AnthropicContentBlock[];
	max_tokens: number;
	temperature?: number;
	top_p?: number;
	top_k?: number;
	stream?: boolean;
	tools?: Array<AnthropicTool | AnthropicNativeWebSearchTool | AnthropicNativeWebFetchTool | AnthropicNativeAdvisorTool | Record<string, any>>;
	tool_choice?: AnthropicToolChoice;
	metadata?: Record<string, any>;
	service_tier?: string;
	thinking?: {
		type: "enabled" | "disabled" | "adaptive" | "between_tools";
		budget_tokens?: number;
		display?: "summarized" | "omitted" | "titles";
		block_binding?: IRChatRequest["anthropicBlockBinding"];
	};
	mcp_servers?: IRChatRequest["anthropicMcpServers"];
	output_format?: { type: "json_schema"; schema: Record<string, any> };
	output_config?: {
		task_budget?: IRChatRequest["anthropicTaskBudget"];
		effort?: "low" | "medium" | "high" | "xhigh" | "max";
		format?: { type: "json_schema"; schema: Record<string, any> } | null;
	};
	provider_options?: Record<string, any>;
	providerOptions?: Record<string, any>;
	cache_control?: AnthropicCacheControl;
	cacheControl?: AnthropicCacheControl;
	inference_geo?: "global" | "us" | string;
	web_search_options?: Record<string, any>;
	webSearchOptions?: Record<string, any>;
	stop_sequences?: string[];
	reasoning?: {
		effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
		enabled?: boolean | null;
		summary?: "auto" | "concise" | "detailed" | null;
		max_tokens?: number | null;
	};
	context_management?: Record<string, any>;
	user?: string;
	prompt_cache_key?: string | null;
	image_config?: {
		aspect_ratio?: string;
		image_size?: "0.5K" | "1K" | "2K" | "4K";
		font_inputs?: Array<{ font_url?: string; text?: string }>;
		super_resolution_references?: string[];
	};
};

export type AnthropicMessage =
	| {
		role: "user" | "assistant";
		content: string | AnthropicContentBlock[];
	}
	| {
		// Mid-conversation system message: a string or text blocks. With
		// `output_config.effort` and empty content it is an effort-only message.
		role: "system";
		content: string | Array<Extract<AnthropicContentBlock, { type: "text" | "tool_addition" | "tool_removal" }>>;
		output_config?: { effort?: "low" | "medium" | "high" | "xhigh" | "max" };
	};

export type AnthropicCacheControl = {
	type?: string;
	ttl?: string;
	scope?: string;
	[key: string]: any;
};

export type AnthropicContentBlock =
	| { type: "tool_addition" | "tool_removal"; tool: Record<string, unknown> }
	| { type: "text"; text: string; cache_control?: AnthropicCacheControl }
	| { type: "image"; cache_control?: AnthropicCacheControl; source: { type: "base64" | "url" | "file"; data?: string; url?: string; media_type?: string; file_id?: string } }
	| { type: "tool_use"; id: string; name: string; input: Record<string, any> }
	| { type: "tool_result"; tool_use_id: string; content: string | any[]; cache_control?: AnthropicCacheControl }
	| { type: "server_tool_use"; id: string; name: string; input?: Record<string, any> }
	| { type: "advisor_tool_result"; tool_use_id: string; content?: string | any[] };

export type AnthropicTool = {
	name: string;
	description?: string;
	input_schema: Record<string, any>;
	cache_control?: AnthropicCacheControl;
	strict?: boolean;
	async?: boolean;
};

export type AnthropicNativeWebSearchTool = {
	type: string;
	name?: string;
	description?: string;
	[key: string]: any;
};

export type AnthropicNativeWebFetchTool = {
	type: string;
	name?: string;
	description?: string;
	max_uses?: number;
	max_content_tokens?: number;
	allowed_domains?: string[];
	blocked_domains?: string[];
	[key: string]: any;
};

export type AnthropicNativeAdvisorTool = {
	type: string;
	name?: string;
	model: string;
	max_tokens?: number;
	caching?: Record<string, any>;
	[key: string]: any;
};

export type AnthropicToolChoice = (
	| { type: "auto" }
	| { type: "any" }
	| { type: "none" }
	| { type: "tool"; name: string }
) & { disable_parallel_tool_use?: boolean };

/**
 * Decode Anthropic Messages request to IR format
 *
 * Anthropic differences:
 * - System prompt is a separate field; a `role: "system"` entry in messages is
 *   a mid-conversation instruction and stays where it was sent
 *   (the executors decide whether the target model can take it in place)
 * - Tools use input_schema instead of parameters
 * - Tool calls are content blocks with type="tool_use"
 * - Tool results are in user messages as content blocks with type="tool_result"
 *
 * @param req - Anthropic Messages request
 * @returns IR chat request
 */
export function decodeAnthropicMessagesRequest(req: AnthropicMessagesRequest): IRChatRequest {
	const format = req.output_config?.format ?? req.output_format;
	const messages: IRMessage[] = [];

	// Handle system message (can be string or content blocks)
	if (req.system) {
		const systemContent =
			typeof req.system === "string"
				? [{ type: "text" as const, text: req.system }]
				: req.system.map(normalizeAnthropicContent);

		messages.push({
			role: "system",
			content: systemContent,
		});
	}

	// Transform messages
	for (const msg of req.messages) {
		if (msg.role === "system" && msg.output_config?.effort) {
			// Per-message effort: an effort-only system message, kept in place.
			messages.push({ role: "system", content: [], effort: msg.output_config.effort });
			continue;
		}
		if (msg.role === "system") {
			const content =
				typeof msg.content === "string"
					? [{ type: "text" as const, text: msg.content }]
					: msg.content.map(normalizeAnthropicContent).filter((part): part is IRContentPart => Boolean(part));
			messages.push({ role: "system", content });
			continue;
		}
		if (msg.role === "user") {
			if (typeof msg.content === "string") {
				messages.push({
					role: "user",
					content: [{ type: "text", text: msg.content }],
				});
				continue;
			}

			const contentParts: IRContentPart[] = [];
			const toolResults: IRToolResult[] = [];

			for (const block of msg.content) {
				if (block.type === "tool_result") {
					const parts = toolResultParts(block.content);
					toolResults.push({
						toolCallId: block.tool_use_id,
						content: normalizeToolResultContent(block.content),
						cacheControl: normalizeAnthropicCacheControl((block as any).cache_control),
						...(parts ? { parts } : {}),
						...((block as any).is_error === true ? { isError: true } : {}),
					});
					continue;
				}

				const normalized = normalizeAnthropicContent(block);
				if (normalized) {
					contentParts.push(normalized);
				}
			}

			if (contentParts.length > 0) {
				messages.push({
					role: "user",
					content: contentParts,
				});
			}

			if (toolResults.length === 0 && contentParts.length === 0) {
				messages.push({
					role: "user",
					content: [],
				});
			}

			if (toolResults.length > 0) {
				messages.push({
					role: "tool",
					toolResults,
				});
			}
		} else if (msg.role === "assistant") {
			// Extract text content and tool calls from assistant message
			const content = normalizeAnthropicMessageContent(msg.content);
			const toolCalls: IRToolCall[] = [];

			// Separate tool_use blocks from text content
			const textContent: IRContentPart[] = [];
			const toolSignatures = new Map<string, ToolCallSignature>();
			const unanchored: Array<Extract<IRContentPart, { type: "reasoning_text" }>> = [];
			for (const part of content) {
				if ((part as any).type === "tool_use") {
					const toolUse = part as any;
					toolCalls.push({
						id: toolUse.id,
						name: toolUse.name,
						arguments: JSON.stringify(toolUse.input),
					});
					// Thinking generated after an earlier tool call precedes this one.
					for (const reasoning of unanchored.splice(0)) reasoning.beforeToolCallId = toolUse.id;
					continue;
				}
				const thinking = part.type === "provider_block" ? decodeAnthropicThinkingBlock(part.block) : null;
				if (thinking?.kind === "tool_signature") {
					toolSignatures.set(thinking.callId, thinking.signature);
					continue;
				}
				// The gateway's own effort record: never sent to a provider.
				if (thinking?.kind === "effort") continue;
				if (thinking?.kind === "part") {
					textContent.push(thinking.part);
					if (toolCalls.length > 0) unanchored.push(thinking.part);
					continue;
				}
				textContent.push(part);
			}
			applyToolCallSignatures(toolCalls, toolSignatures);

			messages.push({
				role: "assistant",
				content: textContent,
				toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
			});
		}
	}

	// Transform tools
	const tools: IRTool[] | undefined = req.tools?.map((tool) =>
		decodeAnthropicTool(tool),
	);

	// Transform tool choice
	const toolChoice = normalizeAnthropicToolChoice(req.tool_choice);
	const providerCacheOptions = normalizeProviderCacheOptions(req as any);
	const providerOptions = req.provider_options ?? req.providerOptions;
	const vendor = decodeVendorProviderOptions(providerOptions);
	const providerGeo = normalizeProviderGeoPreferences(req as any);
	const explicitInferenceGeo =
		typeof req.inference_geo === "string" && req.inference_geo.trim().length > 0
			? req.inference_geo.trim()
			: undefined;
	const geo =
		providerGeo || explicitInferenceGeo
			? {
				...(providerGeo ?? {}),
				...(explicitInferenceGeo ? { inferenceGeo: explicitInferenceGeo } : {}),
			}
			: undefined;

	return {
		messages,
		model: req.model,
		stream: req.stream ?? false,

		// Generation parameters
		maxTokens: req.max_tokens ?? (req as any).max_output_tokens,
		temperature: req.temperature,
		topP: req.top_p,
		topK: req.top_k,

		// Tool calling
		tools,
		toolChoice,
		parallelToolCalls: req.tool_choice?.disable_parallel_tool_use === true ? false : undefined,
		webSearchOptions:
			req.web_search_options && typeof req.web_search_options === "object"
				? req.web_search_options
				: req.webSearchOptions && typeof req.webSearchOptions === "object"
					? req.webSearchOptions
					: undefined,

		// Reasoning
		reasoning: resolveRequestedReasoning(req),
		responseFormat: format?.type === "json_schema"
			? {
				type: "json_schema",
				schema: format.schema,
				strict: true,
			}
			: undefined,

		// Advanced parameters
		stop: req.stop_sequences,
		metadata: req.metadata,
		// As on Chat; Claude routes send it as metadata.user_id unless metadata sets one.
		userId: typeof req.user === "string" && req.user.length > 0 ? req.user : undefined,
		...(req.mcp_servers ? { anthropicMcpServers: req.mcp_servers } : {}),
		...(req.output_config?.task_budget ? { anthropicTaskBudget: req.output_config.task_budget } : {}),
		...(req.thinking?.type === "adaptive" && req.thinking.block_binding ? { anthropicBlockBinding: req.thinking.block_binding } : {}),
		...(req.thinking?.display ? { anthropicThinkingDisplay: req.thinking.display } : {}),
		anthropicContextManagement:
			req.context_management && typeof req.context_management === "object" && !Array.isArray(req.context_management)
				? { ...req.context_management }
				: undefined,
		// Anthropic's "auto" picks no gateway tier (routing and pricing read the
		// body and ignore it) but is kept so the Anthropic executor sends it.
		serviceTier: isAutoServiceTier(req.service_tier)
			? "auto"
			: resolveTextServiceTier({ service_tier: req.service_tier }),
		// As on Chat and Responses: namespaced per workspace before it is sent upstream.
		promptCacheKey: typeof req.prompt_cache_key === "string" ? req.prompt_cache_key : undefined,
		// provider_options apply as they do on Chat and Responses.
		promptCacheRetention: providerCacheOptions.promptCacheRetention,
		promptCacheOptions: providerOptions?.openai?.prompt_cache_options,
		anthropicCacheControl: providerCacheOptions.anthropicCacheControl &&
			!(req.provider_options ?? req.providerOptions)?.anthropic?.cache_control &&
			!(req.provider_options ?? req.providerOptions)?.anthropic?.cacheControl &&
			!providerCacheOptions.anthropicCacheControl.scope
			? { ...providerCacheOptions.anthropicCacheControl, scope: "automatic" }
			: providerCacheOptions.anthropicCacheControl,
		googleCachedContent: providerCacheOptions.googleCachedContent,
		xaiConversationId: providerCacheOptions.xaiConversationId,
		vendor,
		geo,
		modalities: Array.isArray((req as any).modalities) ? (req as any).modalities : undefined,
		imageConfig: req.image_config
			? {
				aspectRatio: req.image_config.aspect_ratio,
				imageSize: req.image_config.image_size,
				fontInputs: Array.isArray(req.image_config.font_inputs)
					? req.image_config.font_inputs
						.filter((entry) => typeof entry?.font_url === "string" && typeof entry?.text === "string")
						.map((entry) => ({
							fontUrl: entry.font_url as string,
							text: entry.text as string,
						}))
					: undefined,
				superResolutionReferences: req.image_config.super_resolution_references,
			}
			: undefined,
	};
}

function isAutoServiceTier(value: unknown): boolean {
	return typeof value === "string" && value.trim().toLowerCase() === "auto";
}

/**
 * Provider-scoped options that the Chat decoder passes to executors as
 * vendor options. Each executor reads only its own entry.
 */
function decodeVendorProviderOptions(providerOptions: Record<string, any> | undefined): IRChatRequest["vendor"] {
	if (!providerOptions || typeof providerOptions !== "object") return undefined;
	const vendor: Record<string, Record<string, any>> = {};
	for (const [key, target] of [["deepinfra", "deepinfra"], ["fireworks", "fireworks"], ["gmicloud", "gmicloud"], ["scaledown", "scaledown"], ["venice", "venice"], ["zai", "zai"], ["z-ai", "zai"]] as const) {
		const value = providerOptions[key];
		if (value && typeof value === "object" && !Array.isArray(value) && !vendor[target]) vendor[target] = { ...value };
	}
	return Object.keys(vendor).length > 0 ? vendor as IRChatRequest["vendor"] : undefined;
}

function resolveRequestedReasoning(req: AnthropicMessagesRequest): IRChatRequest["reasoning"] {
	const reasoningReq = req.reasoning;
	const effort = mapAnthropicEffortToIr(reasoningReq?.effort ?? req.output_config?.effort);
	const enabled =
		typeof reasoningReq?.enabled === "boolean"
			? reasoningReq.enabled
			: req.thinking?.type === "disabled" || req.thinking?.type === "between_tools"
				? false
				: req.thinking?.type === "enabled" || req.thinking?.type === "adaptive"
					? true
			: undefined;
	const summary =
		reasoningReq?.summary === "auto" ||
		reasoningReq?.summary === "concise" ||
		reasoningReq?.summary === "detailed"
			? reasoningReq.summary
			: undefined;
	const maxTokensCandidate = reasoningReq?.max_tokens ?? req.thinking?.budget_tokens;
	const maxTokens =
		typeof maxTokensCandidate === "number" && Number.isFinite(maxTokensCandidate)
			? maxTokensCandidate
			: undefined;

	if (
		effort === undefined &&
		enabled === undefined &&
		summary === undefined &&
		maxTokens === undefined
	) {
		return undefined;
	}

	return {
		effort,
		enabled,
		summary,
		maxTokens,
	};
}

/**
 * Normalize Anthropic message content to IR content parts
 */
function normalizeAnthropicMessageContent(
	content: string | AnthropicContentBlock[],
): IRContentPart[] {
	if (typeof content === "string") {
		return [{ type: "text", text: content }];
	}

	return content.map(normalizeAnthropicContent);
}

/**
 * Normalize single Anthropic content block to IR content part
 */
function normalizeAnthropicContent(block: AnthropicContentBlock): IRContentPart | any {
	if (block.type === "text") {
		return {
			type: "text",
			text: block.text,
			cacheControl: normalizeAnthropicCacheControl((block as any).cache_control),
		};
	}

	if (block.type === "image") {
		const cacheControl = normalizeAnthropicCacheControl((block as any).cache_control);
		if (block.source.type === "file") {
			// A Files API upload. https://platform.claude.com/docs/en/build-with-claude/files
			return {
				type: "image",
				source: "id" as const,
				data: block.source.file_id || "",
				mimeType: block.source.media_type,
				cacheControl,
			};
		}
		if (block.source.type === "url") {
			return {
				type: "image",
				source: "url" as const,
				data: block.source.url || "",
				mimeType: block.source.media_type,
				cacheControl,
			};
		} else {
			return {
				type: "image",
				source: "data" as const,
				data: block.source.data || "",
				mimeType: block.source.media_type,
				cacheControl,
			};
		}
	}

	if (block.type === "tool_use") {
		// Pass through tool_use blocks - will be extracted in parent function
		return block as any;
	}

	if (block.type === "tool_result") {
		// Tool results will be handled separately
		return undefined;
	}

	if (block.type === "server_tool_use" || block.type === "advisor_tool_result") {
		return {
			type: "provider_block",
			block: { ...(block as any) },
		};
	}

	const document = documentBlockToIRFile(block as any);
	if (document) return document;

	// Preserve thinking, citations, and provider-native tool blocks (and
	// documents with no file form) losslessly so the native executor can
	// forward them unchanged.
	if (block && typeof block === "object") {
		return { type: "provider_block", block: { ...(block as any) } };
	}
	return { type: "text", text: String(block) };
}


function utf8ToBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

/**
 * An Anthropic `document` block as an IR file part, keeping the block itself
 * for Claude routes. Other providers then get a PDF or text file in their own
 * shape instead of a block they reject. A `content` document of text blocks
 * becomes a text file; any other source stays a provider block.
 * https://platform.claude.com/docs/en/build-with-claude/pdf-support
 * https://platform.claude.com/docs/en/build-with-claude/citations
 */
function documentBlockToIRFile(block: Record<string, any> | null | undefined): IRContentPart | null {
	if (!block || block.type !== "document") return null;
	const source = block.source;
	if (!source || typeof source !== "object") return null;
	const title = typeof block.title === "string" && block.title.trim() ? { filename: block.title.trim() } : {};
	const cacheControl = normalizeAnthropicCacheControl(block.cache_control);
	const common = { ...title, ...(cacheControl ? { cacheControl } : {}), nativeBlock: { ...block } };
	if (source.type === "base64" && typeof source.data === "string" && source.data) {
		const mimeType = typeof source.media_type === "string" && source.media_type ? source.media_type : "application/pdf";
		return { type: "file", source: "data", data: source.data, mimeType, ...common };
	}
	if (source.type === "text" && typeof source.data === "string") {
		const mimeType = typeof source.media_type === "string" && source.media_type ? source.media_type : "text/plain";
		return { type: "file", source: "data", data: utf8ToBase64(source.data), mimeType, ...common };
	}
	if (source.type === "url" && typeof source.url === "string" && source.url) {
		// URL documents are PDFs.
		return { type: "file", source: "url", data: source.url, mimeType: "application/pdf", ...common };
	}
	if (source.type === "file" && typeof source.file_id === "string" && source.file_id) {
		return { type: "file", source: "id", data: source.file_id, ...common };
	}
	if (
		source.type === "content" && Array.isArray(source.content) && source.content.length > 0
		&& source.content.every((entry: any) => entry?.type === "text" && typeof entry.text === "string")
	) {
		const text = source.content.map((entry: any) => entry.text).join("\n\n");
		return { type: "file", source: "data", data: utf8ToBase64(text), mimeType: "text/plain", ...common };
	}
	return null;
}

function normalizeAnthropicCacheControl(value: unknown): AnthropicCacheControl | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const next = { ...(value as Record<string, any>) } as AnthropicCacheControl;
	if (typeof next.type === "string") next.type = next.type.trim();
	if (typeof next.ttl === "string") next.ttl = next.ttl.trim();
	if (typeof next.scope === "string") next.scope = next.scope.trim();
	return Object.keys(next).length > 0 ? next : undefined;
}
/** Text and image blocks of an array tool result, kept so they reach upstreams that take them. */
function toolResultParts(content: unknown): IRContentPart[] | undefined {
	if (!Array.isArray(content)) return undefined;
	const parts = content
		.filter((block) => block && (block.type === "text" || block.type === "image"))
		.map((block) => normalizeAnthropicContent(block) as IRContentPart)
		.filter(Boolean);
	return parts.length > 0 ? parts : undefined;
}

function normalizeToolResultContent(content: string | any[]): string {
	if (typeof content === "string") {
		return content;
	}

	if (Array.isArray(content)) {
		return content
			.map((part) => (part && part.type === "text" ? part.text : ""))
			.join("");
	}

	return String(content);
}

/**
 * Normalize Anthropic tool choice to IR format
 */
function normalizeAnthropicToolChoice(choice: any): IRChatRequest["toolChoice"] {
	if (!choice) return undefined;

	if (typeof choice === "object") {
		if (choice.type === "auto") return "auto";
		if (choice.type === "any") return "required";
		if (choice.type === "none") return "none";
		if (choice.type === "tool" && choice.name) {
			return { name: choice.name };
		}
	}

	return undefined;
}

function decodeAnthropicTool(
	tool: AnthropicTool | AnthropicNativeWebSearchTool | AnthropicNativeWebFetchTool | AnthropicNativeAdvisorTool | Record<string, any>,
): IRTool {
	const isGenericNative = typeof (tool as any)?.type === "string" && !(tool as any)?.input_schema;
	if (isNativeWebSearchTool(tool) || isNativeWebFetchTool(tool) || isNativeAdvisorTool(tool) || isGenericNative) {
		const nativeTool = tool as AnthropicNativeWebSearchTool | AnthropicNativeWebFetchTool | AnthropicNativeAdvisorTool;
		return {
			name:
				extractToolNameOrType(nativeTool) ??
				(isNativeAdvisorTool(tool) ? "advisor" : isNativeWebFetchTool(tool) ? "web_fetch" : "web_search"),
			type: nativeTool.type,
			description: nativeTool.description,
			parameters: {},
			raw: { ...(nativeTool as Record<string, any>) },
		};
	}

	return {
		name: (tool as AnthropicTool).name,
		description: (tool as AnthropicTool).description,
		parameters: (tool as AnthropicTool).input_schema,
		strict: (tool as AnthropicTool).strict,
		async: typeof (tool as AnthropicTool).async === "boolean" ? (tool as AnthropicTool).async : undefined,
		cacheControl: normalizeAnthropicCacheControl((tool as AnthropicTool).cache_control),
	};
}
