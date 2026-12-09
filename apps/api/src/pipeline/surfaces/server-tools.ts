// Purpose: Text surface server-tool helpers.
// Why: Let gateway-managed tools run server-side without client round-trips.
// How: Rewrites request tools into callable function tools and executes supported calls.

import type { IRChatResponse, IRContentPart, IRMessage, IRToolCall, IRToolResult, IRUsage } from "@core/ir";
import type { ServerToolPricing } from "@core/types";
import type { Protocol } from "@protocols/detect";
import { encodeUnifiedStreamEvent, type StreamProtocol } from "@protocols/stream/encode";
import { extractUnifiedStreamEvents, type UnifiedStreamEvent } from "../after/stream-events";
import { getBindings } from "@/runtime/env";
import { validateWebhookEndpointUrlForDelivery } from "@core/webhook-endpoints";
import { webSearchToolCapsResults } from "@core/nativeTools";
import {
	executeGatewayMcpToolCall,
	gatewayMcpCallNeedsApproval,
	gatewayMcpToolDefinitions,
	isGatewayMcpToolCall,
	type GatewayMcpToolset,
} from "./mcp-gateway-tools";
import {
	DEFAULT_WEB_SEARCH_MODE,
	deepSeekToolCharge,
	EXA_RESEARCH_MODES,
	exaAgentCharge,
	exaContentsCharge,
	exaSearchCharge,
	PARALLEL_RESEARCH_MODES,
	parallelExtractCharge,
	parallelSearchCharge,
	parallelTaskCharge,
	perplexitySearchCharge,
	searchChargesToPricing,
	WEB_SEARCH_MODES,
	type SearchCharge,
} from "./search-pricing";

export const DATETIME_SERVER_TOOL_TYPE = "phaseo:datetime";
export const LEGACY_DATETIME_SERVER_TOOL_TYPE = "gateway:datetime";
export const DATETIME_SERVER_TOOL_FUNCTION_NAME = "gateway_datetime";
export const WEB_SEARCH_SERVER_TOOL_TYPE = "phaseo:web_search";
export const GATEWAY_WEB_SEARCH_SERVER_TOOL_TYPE = "gateway:web_search";
export const WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME = "phaseo_web_search";
export const WEB_FETCH_SERVER_TOOL_TYPE = "phaseo:web_fetch";
export const GATEWAY_WEB_FETCH_SERVER_TOOL_TYPE = "gateway:web_fetch";
export const WEB_FETCH_SERVER_TOOL_FUNCTION_NAME = "phaseo_web_fetch";
export const ADVISOR_SERVER_TOOL_TYPE = "phaseo:advisor";
export const ADVISOR_SERVER_TOOL_FUNCTION_NAME = "phaseo_advisor";
export const IMAGE_GENERATION_SERVER_TOOL_TYPE = "phaseo:image_generation";
export const IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME = "phaseo_image_generation";
export const APPLY_PATCH_SERVER_TOOL_TYPE = "phaseo:apply_patch";
export const APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME = "phaseo_apply_patch";
export const SUBAGENT_SERVER_TOOL_TYPE = "phaseo:subagent";
export const SUBAGENT_SERVER_TOOL_FUNCTION_NAME = "phaseo_subagent";
export const FUSION_SERVER_TOOL_TYPE = "phaseo:fusion";
export const FUSION_SERVER_TOOL_FUNCTION_NAME = "phaseo_fusion";
export const SEARCH_MODELS_SERVER_TOOL_TYPE = "phaseo:search_models";
export const SEARCH_MODELS_SERVER_TOOL_FUNCTION_NAME = "phaseo_search_models";
const DEFAULT_TIMEZONE = "UTC";
const MAX_DATETIME_TIMEZONES = 5;
const DEFAULT_WEB_SEARCH_MAX_RESULTS = 5;
const MAX_WEB_SEARCH_RESULTS = 25;
const DEFAULT_WEB_SEARCH_MAX_TOTAL_RESULTS = 25;
const MAX_WEB_SEARCH_MAX_TOTAL_RESULTS = 100;
const DEFAULT_WEB_FETCH_MAX_CHARS = 12000;
const MAX_WEB_FETCH_MAX_CHARS = 100000;
const SERVER_TOOL_FETCH_TIMEOUT_MS = 15000;
// Exa deep search takes 4–15 s (https://exa.ai/pricing), past the default limit.
const DEEP_SEARCH_TIMEOUT_MS = 45_000;
// Research modes (Exa Agent minimal/low, Parallel Task lite/base) take 10–100 s. Past this
// the run is abandoned and not charged to the customer.
const RESEARCH_TIMEOUT_MS = 120_000;
const RESEARCH_POLL_INTERVAL_MS = 2_000;
// Neither research API takes a source allowlist or blocklist we have confirmed, and an
// answer synthesized from a blocked source cannot be filtered afterwards.
const RESEARCH_DOMAINS_UNSUPPORTED = "Research modes (agent-minimal, agent-low, task-lite, task-base) cannot be limited to allowed or excluded domains; remove the domain filters or use a search mode.";
const isResearchMode = (mode: string) =>
	(EXA_RESEARCH_MODES as readonly string[]).includes(mode) || (PARALLEL_RESEARCH_MODES as readonly string[]).includes(mode);
const SERVER_TOOL_DIRECT_FETCH_MAX_REDIRECTS = 5;
// Direct web fetch reads at most this much of a page; the rest is dropped and
// the result is marked truncated, since the tool only returns maxChars anyway.
const SERVER_TOOL_DIRECT_FETCH_MAX_BODY_BYTES = 2 * 1024 * 1024;
const SERVER_TOOL_DIRECT_FETCH_MAX_ERROR_BYTES = 4096;
const DEFAULT_EXA_BASE_URL = "https://api.exa.ai";
const DEFAULT_PARALLEL_BASE_URL = "https://api.parallel.ai";
const DEFAULT_FIRECRAWL_BASE_URL = "https://api.firecrawl.dev";
const DEFAULT_PERPLEXITY_BASE_URL = "https://api.perplexity.ai";
const DEFAULT_TINYFISH_SEARCH_BASE_URL = "https://api.search.tinyfish.ai";
const DEFAULT_DEEPSEEK_TOOLS_BASE_URL = "https://api.deepseek.com";
// DeepSeek Search takes a query of 1-128 characters and returns 1-50 results
// (https://api-docs.deepseek.com/guides/search).
const DEEPSEEK_SEARCH_MAX_QUERY_CHARS = 128;
const DEEPSEEK_SEARCH_MAX_COUNT = 50;
// Up to 50 results, each with full page content when need_content is set.
const DEEPSEEK_SEARCH_MAX_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_WEB_SEARCH_ENGINE = "exa";
const DEFAULT_WEB_FETCH_ENGINE = "direct";
const DEFAULT_IMAGE_GENERATION_MODEL = "openai/gpt-image-2";

const WEB_SEARCH_ENGINE_VALUES = ["auto", "native", "exa", "firecrawl", "parallel", "perplexity", "tinyfish", "deepseek"] as const;
const WEB_FETCH_ENGINE_VALUES = ["auto", "native", "direct", "exa", "firecrawl", "parallel", "deepseek"] as const;

const DATETIME_TOOL_DESCRIPTION =
	"Get the current date and time. Optionally provide one or more IANA timezones (for example, Europe/London).";
const DATETIME_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		timezones: {
			type: "array",
			items: { type: "string" },
			maxItems: MAX_DATETIME_TIMEZONES,
			description:
				"IANA timezone names to return in one call. Use this when comparing local time with UTC or another timezone. Maximum 5.",
		},
	},
	additionalProperties: false,
} as const;

const WEB_SEARCH_TOOL_DESCRIPTION =
	"Search the web and return fresh sources with titles, URLs, highlights, and optional page text.";
const WEB_SEARCH_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		query: {
			type: "string",
			description: "The search query to run.",
		},
		max_results: {
			type: "integer",
			description: "Maximum number of results per search call. Defaults to 5 and caps at 25.",
		},
		max_total_results: {
			type: "integer",
			description: "Maximum cumulative result count across all search calls in this request.",
		},
		engine: {
			type: "string",
			enum: WEB_SEARCH_ENGINE_VALUES,
			description: "Search engine. auto resolves to managed Exa search; native is converted to a provider-native web search tool.",
		},
		search_context_size: {
			type: "string",
			enum: ["low", "medium", "high"],
			description: "Requested search context budget for returned highlights/text.",
		},
		allowed_domains: {
			type: "array",
			items: { type: "string" },
			description: "Only return results from these domains when supported by the engine.",
		},
		excluded_domains: {
			type: "array",
			items: { type: "string" },
			description: "Exclude results from these domains when supported by the engine.",
		},
		include_text: {
			type: "boolean",
			description: "Include extracted page text for each result. Defaults to false.",
		},
		include_highlights: {
			type: "boolean",
			description: "Include query-relevant highlights for each result. Defaults to true.",
		},
		max_characters: {
			type: "integer",
			description: "Maximum characters of text per result when include_text is true.",
		},
		user_location: {
			type: "object",
			description: "Approximate user location for engines that support localized search.",
			additionalProperties: true,
		},
		language: {
			type: "string",
			description: "Preferred result language code for search engines that support localized search.",
		},
		page: {
			type: "integer",
			minimum: 0,
			maximum: 10,
			description: "Result page for search engines that support pagination. TinyFish accepts pages 0 through 10.",
		},
	},
	required: ["query"],
	additionalProperties: false,
} as const;

const WEB_FETCH_TOOL_DESCRIPTION =
	"Fetch one HTTP(S) page and return bounded text content for grounding or follow-up extraction.";
const WEB_FETCH_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		url: {
			type: "string",
			description: "HTTP(S) URL to fetch.",
		},
		engine: {
			type: "string",
			enum: WEB_FETCH_ENGINE_VALUES,
			description: "Fetch engine. direct uses gateway HTTP fetch; exa uses Exa contents extraction.",
		},
		max_chars: {
			type: "integer",
			description: "Maximum number of characters to return. Defaults to 12000 and caps at 100000.",
		},
		max_content_tokens: {
			type: "integer",
			description: "Token-style bounded fetch size alias; approximated as max_chars when max_chars is omitted.",
		},
		allowed_domains: {
			type: "array",
			items: { type: "string" },
			description: "Only fetch URLs from these domains.",
		},
		blocked_domains: {
			type: "array",
			items: { type: "string" },
			description: "Reject fetches for these domains.",
		},
	},
	required: ["url"],
	additionalProperties: false,
} as const;

const IMAGE_GENERATION_TOOL_DESCRIPTION =
	"Generate an image from a text prompt using a Phaseo image generation model.";
const IMAGE_GENERATION_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		prompt: {
			type: "string",
			description: "Detailed description of the image to generate.",
		},
		description: {
			type: "string",
			description: "Alias for prompt. Use this when the model describes the image to generate.",
		},
		model: {
			type: "string",
			description: "Optional image generation model override when the tool definition does not pin one.",
		},
		quality: {
			type: "string",
			description: "Model-dependent image quality level such as low, medium, or high.",
		},
		size: {
			type: "string",
			description: "Model-dependent output size such as 1024x1024.",
		},
		aspect_ratio: {
			type: "string",
			description: "Requested aspect ratio such as 1:1, 16:9, or 4:3.",
		},
		background: {
			type: "string",
			description: "Requested background style such as transparent or opaque.",
		},
		output_format: {
			type: "string",
			description: "Requested output format such as png, jpeg, or webp. GPT Image 2.6 models also take gif (animated) and svg.",
		},
		complexity: {
			type: "string",
			enum: ["low", "medium", "high"],
			description: "GPT Image 2.6 only: how much the model plans before rendering, separate from quality.",
		},
		frame_count: {
			type: "number",
			description: "GIF output only: number of animation frames (2 to 64).",
		},
		frame_duration_ms: {
			type: "number",
			description: "GIF output only: milliseconds per frame (20 to 2000).",
		},
		svg_model: {
			type: "string",
			description: "SVG output only: the OpenAI text model that writes the SVG, such as openai/gpt-5-nano.",
		},
		output_compression: {
			type: "number",
			description: "Compression level from 0 to 100 for lossy output formats.",
		},
		moderation: {
			type: "string",
			description: "Model-dependent moderation setting.",
		},
	},
	additionalProperties: false,
} as const;

const APPLY_PATCH_TOOL_DESCRIPTION =
	"Propose a file create, update, or delete as a V4A-style patch. Phaseo validates the patch but does not apply it.";
const APPLY_PATCH_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		operation: {
			type: "object",
			properties: {
				type: {
					type: "string",
					enum: ["create_file", "update_file", "delete_file"],
					description: "Patch operation type.",
				},
				path: {
					type: "string",
					description: "Target file path for the patch operation.",
				},
				diff: {
					type: "string",
					description: "Patch diff. Required for create_file and update_file.",
				},
			},
			required: ["type", "path"],
			additionalProperties: false,
		},
	},
	required: ["operation"],
	additionalProperties: false,
} as const;

const SUBAGENT_TOOL_DESCRIPTION =
	"Delegate a self-contained task to a focused worker model and return its result.";
const SUBAGENT_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		task_name: { type: "string", description: "Short name for the delegated task." },
		task_description: { type: "string", description: "Complete task, context, and expected output." },
	},
	required: ["task_description"],
	additionalProperties: false,
} as const;

const SEARCH_MODELS_TOOL_DESCRIPTION =
	"Search Phaseo's model catalogue by name, capabilities, modalities, context length, provider, price, or availability.";
const SEARCH_MODELS_TOOL_PARAMETERS = {
	type: "object",
	properties: {
		query: { type: "string" },
		input_modalities: { type: "array", items: { type: "string" } },
		output_modalities: { type: "array", items: { type: "string" } },
		series: { type: "string" },
		provider: { type: "string" },
		required_params: { type: "array", items: { type: "string" } },
	},
	additionalProperties: false,
} as const;

const FUSION_TOOL_DESCRIPTION =
	"Run several analysis models in parallel and ask an analyst model to synthesize their findings.";
const FUSION_TOOL_PARAMETERS = {
	type: "object",
	properties: { prompt: { type: "string", description: "Question that benefits from multiple perspectives." } },
	required: ["prompt"],
	additionalProperties: false,
} as const;

export type ImageGenerationServerToolConfig = {
	model?: string;
	quality?: string;
	size?: string;
	aspectRatio?: string;
	background?: string;
	outputFormat?: string;
	outputCompression?: number;
	moderation?: string;
	complexity?: string;
	frameCount?: number;
	frameDurationMs?: number;
	svgModel?: string;
};

const ADVISOR_MIN_MAX_TOKENS = 1024;
const DEFAULT_ADVISOR_MAX_TOKENS = 1400;
const DEFAULT_ADVISOR_MAX_USES = 1;
// Upper bounds for the model calls a server tool makes.
const ADVISOR_MAX_USES_LIMIT = 8;
const FUSION_MAX_USES_LIMIT = 4;
const SUB_MODEL_MAX_TOKENS_LIMIT = 32_000;
const ADVISOR_NAME_PATTERN = /^[A-Za-z0-9 _-]{1,64}$/;

export const ADVISOR_DEFAULT_INSTRUCTIONS =
	"You are an expert advisor model. Provide concise, actionable guidance for the calling model. Do not answer the user directly unless the prompt asks for it; give advice the calling model can use.";

function advisorToolParameters(allowModelOverride: boolean, requirePrompt: boolean) {
	return {
		type: "object",
		properties: {
			prompt: {
				type: "string",
				description: "The specific question, plan, or context to ask the advisor model to review.",
			},
			...(allowModelOverride
				? {
					model: {
						type: "string",
						description: "Advisor model to call when the tool definition does not pin one.",
					},
				}
				: {}),
		},
		...(requirePrompt ? { required: ["prompt"] } : {}),
		additionalProperties: false,
	} as const;
}

export type AdvisorServerToolConfig = {
	functionName: string;
	name?: string;
	model?: string;
	instructions?: string;
	forwardTranscript: boolean;
	maxUses: number;
	maxTokens: number;
	reasoning?: Record<string, unknown>;
	temperature?: number;
};

export type SubagentServerToolConfig = Omit<AdvisorServerToolConfig, "functionName" | "forwardTranscript" | "name"> & {
	functionName: typeof SUBAGENT_SERVER_TOOL_FUNCTION_NAME;
};

export type FusionServerToolConfig = {
	analysisModels: string[];
	analystModel: string;
	instructions?: string;
	maxUses: number;
	maxTokens: number;
};

function advisorInputSchema(config: AdvisorServerToolConfig) {
	return advisorToolParameters(!config.model, !config.forwardTranscript);
}

function advisorToolDescription(config: AdvisorServerToolConfig): string {
	const name = config.name ? ` "${config.name}"` : "";
	return `Consult the${name} advisor model for planning, review, or course correction. Provide a concise prompt describing what advice is needed.`;
}

function sanitizeAdvisorFunctionName(name: string | undefined): string {
	if (!name) return ADVISOR_SERVER_TOOL_FUNCTION_NAME;
	const suffix = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_+|_+$/g, "");
	return suffix ? `${ADVISOR_SERVER_TOOL_FUNCTION_NAME}_${suffix}` : ADVISOR_SERVER_TOOL_FUNCTION_NAME;
}

type WebSearchEngine = (typeof WEB_SEARCH_ENGINE_VALUES)[number];
type WebSearchContextSize = "low" | "medium" | "high";
type WebFetchEngine = (typeof WEB_FETCH_ENGINE_VALUES)[number];

export type ServerToolConfig = {
	enabled: boolean;
	clientToolFunctionNames?: string[];
	datetimeDefaultTimezones: string[];
	webSearchEnabled: boolean;
	webSearchEngine?: WebSearchEngine;
	webSearchMaxResults: number;
	webSearchMaxUses?: number;
	/** The tool's search mode for its own engine (see search-pricing WEB_SEARCH_MODES). */
	webSearchMode?: string;
	webSearchMaxTotalResults?: number;
	webSearchContextSize?: WebSearchContextSize;
	webSearchMaxCharacters?: number;
	webSearchIncludeText: boolean;
	webSearchIncludeHighlights: boolean;
	webSearchAllowedDomains?: string[];
	webSearchExcludedDomains?: string[];
	/** The searcher's location set on the tool (flat: country, city, region, timezone, language). */
	webSearchUserLocation?: Record<string, unknown>;
	webFetchEnabled: boolean;
	webFetchEngine?: WebFetchEngine;
	webFetchMaxChars: number;
	webFetchMaxUses?: number;
	webFetchAllowedDomains?: string[];
	webFetchBlockedDomains?: string[];
	advisorEnabled?: boolean;
	advisors?: Record<string, AdvisorServerToolConfig>;
	defaultAdvisorFunctionName?: string;
	defaultAdvisorModel?: string;
	imageGenerationEnabled?: boolean;
	imageGeneration?: ImageGenerationServerToolConfig;
	applyPatchEnabled?: boolean;
	subagent?: SubagentServerToolConfig;
	fusion?: FusionServerToolConfig;
	searchModelsMaxResults?: number;
	usageCounts?: Record<string, number>;
	/** Search results already returned in earlier continuation rounds of this request. */
	webSearchResultsUsed?: number;
	/** MCP servers' tools the gateway runs itself (mcp-gateway-tools.ts). */
	mcp?: GatewayMcpToolset;
};

type PrepareRequestResult =
	| {
		ok: true;
		body: any;
		config: ServerToolConfig;
	}
	| {
		ok: false;
		message: string;
		/** Defaults to 400 invalid_request. */
		status?: number;
		code?: string;
	};

export type ServerToolExecutionMetrics = {
	datetimeRequests: number;
	webSearchRequests: number;
	billableWebSearchRequests?: number;
	webSearchResults: number;
	webSearchExtraResults: number;
	/** Extra results billed on the flat meter; a search priced per call carries its own. Defaults to webSearchExtraResults. */
	billableWebSearchExtraResults?: number;
	webFetchRequests: number;
	/** Fetches that cost Phaseo money; direct fetches are free. Defaults to webFetchRequests. */
	billableWebFetchRequests?: number;
	advisorRequests: number;
	imageGenerationRequests: number;
	applyPatchRequests: number;
	subagentRequests: number;
	fusionRequests: number;
	searchModelsRequests: number;
	/** Calls that reached an MCP server run by the gateway. Free for now; counted for metering. */
	mcpToolCalls?: number;
};

export type ServerToolContinuation = {
	assistantMessage: Extract<IRMessage, { role: "assistant" }>;
	toolResults: IRToolResult[];
	serverToolCallCount: number;
	limitExceeded?: boolean;
	usage: ServerToolExecutionMetrics;
	advisorUsage?: IRUsage;
	/** Each tool image priced on its own model's card, added to the request total by the after stage. */
	imageGenerationPricing?: ServerToolPricing[];
	/** This round's paid searches and fetches at what each provider bills Phaseo, added the same way. */
	searchPricing?: ServerToolPricing;
};

export type AdvisorExecutionResult = {
	ok: true;
	content: string;
	usage?: IRUsage;
} | {
	ok: false;
	message: string;
};

export type AdvisorExecutor = (args: {
	model: string;
	prompt: string;
	maxTokens: number;
	instructions?: string;
	forwardTranscript: boolean;
	reasoning?: Record<string, unknown>;
	temperature?: number;
}) => Promise<AdvisorExecutionResult>;

export type ModelSearchExecutor = (args: Record<string, unknown> & { maxResults: number }) => Promise<unknown>;

export type ImageGenerationExecutionResult = {
	ok: true;
	imageUrl?: string;
	b64Json?: string;
	mimeType?: string;
	model: string;
	pricing?: ServerToolPricing;
} | {
	ok: false;
	message: string;
};

export type ImageGenerationExecutor = (args: {
	model: string;
	prompt: string;
	quality?: string;
	size?: string;
	aspectRatio?: string;
	background?: string;
	outputFormat?: string;
	outputCompression?: number;
	moderation?: string;
	complexity?: string;
	frameCount?: number;
	frameDurationMs?: number;
	svgModel?: string;
}) => Promise<ImageGenerationExecutionResult>;

function cloneBody(body: any): any {
	if (!body || typeof body !== "object") return {};
	try {
		return structuredClone(body);
	} catch {
		return JSON.parse(JSON.stringify(body));
	}
}

function toNonEmptyString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function appendTimezone(timezones: string[], value: unknown): boolean {
	const timezone = toNonEmptyString(value);
	if (!timezone || timezones.includes(timezone)) return true;
	if (timezones.length >= MAX_DATETIME_TIMEZONES) return false;
	timezones.push(timezone);
	return true;
}

function appendTimezoneList(timezones: string[], value: unknown): boolean {
	if (!Array.isArray(value)) return true;
	for (const item of value) {
		if (!appendTimezone(timezones, item)) return false;
	}
	return true;
}

function parseDatetimeToolTimezones(tool: any): { timezones: string[]; tooMany: boolean } {
	const timezones: string[] = [];
	const singularOk = appendTimezone(timezones, tool?.parameters?.timezone);
	const listOk = appendTimezoneList(timezones, tool?.parameters?.timezones);
	return { timezones, tooMany: !singularOk || !listOk };
}

function readBooleanWithFallback(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function readPositiveIntWithFallback(
	value: unknown,
	fallback: number,
	maximum: number,
): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const next = Math.floor(value);
	if (next <= 0) return fallback;
	return Math.min(maximum, next);
}

function readStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.map((entry) => toNonEmptyString(entry))
		.filter((entry): entry is string => Boolean(entry));
}

function readWebSearchEngine(value: unknown): WebSearchEngine {
	const normalized = toNonEmptyString(value)?.toLowerCase();
	if (WEB_SEARCH_ENGINE_VALUES.includes(normalized as WebSearchEngine)) {
		return normalized as WebSearchEngine;
	}
	return DEFAULT_WEB_SEARCH_ENGINE;
}

function readWebSearchContextSize(value: unknown): WebSearchContextSize {
	const normalized = toNonEmptyString(value)?.toLowerCase();
	if (normalized === "low" || normalized === "medium" || normalized === "high") {
		return normalized;
	}
	return "medium";
}

function readWebFetchEngine(value: unknown): WebFetchEngine {
	const normalized = toNonEmptyString(value)?.toLowerCase();
	if (WEB_FETCH_ENGINE_VALUES.includes(normalized as WebFetchEngine)) {
		return normalized as WebFetchEngine;
	}
	return DEFAULT_WEB_FETCH_ENGINE;
}

function resolveDefaultWebFetchEngine(protocol: Protocol): WebFetchEngine {
	if (protocol === "anthropic.messages") return "native";
	return resolveExaSearchConfig() ? "exa" : "direct";
}

function parseWebSearchToolDefaults(tool: any): {
	engine: WebSearchEngine;
	maxResults: number;
	maxTotalResults: number;
	searchContextSize: WebSearchContextSize;
	maxCharacters: number | null;
	includeText: boolean;
	includeHighlights: boolean;
	allowedDomains: string[];
	excludedDomains: string[];
} {
	const parameters =
		tool?.parameters && typeof tool.parameters === "object"
			? tool.parameters
			: {};
	const maxResultsRaw = parameters?.max_results ?? tool?.max_results;
	const maxResults = readPositiveIntWithFallback(
		maxResultsRaw,
		DEFAULT_WEB_SEARCH_MAX_RESULTS,
		MAX_WEB_SEARCH_RESULTS,
	);
	const maxTotalResults = readPositiveIntWithFallback(
		parameters?.max_total_results ?? tool?.max_total_results,
		Math.max(DEFAULT_WEB_SEARCH_MAX_TOTAL_RESULTS, maxResults),
		MAX_WEB_SEARCH_MAX_TOTAL_RESULTS,
	);
	const includeText = readBooleanWithFallback(
		parameters?.include_text ?? tool?.include_text,
		false,
	);
	const includeHighlights = readBooleanWithFallback(
		parameters?.include_highlights ?? tool?.include_highlights,
		true,
	);
	return {
		engine: readWebSearchEngine(parameters?.engine ?? tool?.engine),
		maxResults,
		maxTotalResults: Math.max(maxResults, maxTotalResults),
		searchContextSize: readWebSearchContextSize(
			parameters?.search_context_size ?? tool?.search_context_size,
		),
		maxCharacters:
			typeof (parameters?.max_characters ?? tool?.max_characters) === "number"
				? readPositiveIntWithFallback(
					parameters?.max_characters ?? tool?.max_characters,
					0,
					MAX_WEB_FETCH_MAX_CHARS,
				)
				: null,
		includeText,
		includeHighlights,
		allowedDomains: readStringArray(
			parameters?.allowed_domains ?? parameters?.include_domains ?? tool?.allowed_domains ?? tool?.include_domains,
		),
		excludedDomains: readStringArray(
			parameters?.excluded_domains ?? parameters?.exclude_domains ?? tool?.excluded_domains ?? tool?.exclude_domains,
		),
	};
}

/**
 * Anthropic's web search `user_location` is flat ({type, city, region, country, timezone});
 * OpenAI Chat's `web_search_options.user_location` nests the fields under `approximate`.
 * https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool#localization
 */
function flattenUserLocation(location: Record<string, any>): Record<string, any> {
	const nested = location.approximate;
	if (!nested || typeof nested !== "object") return location;
	const { approximate: _approximate, ...rest } = location;
	return { ...rest, type: "approximate", ...nested };
}

function buildNativeWebSearchTool(tool: any, protocol: Protocol): any {
	const parameters = tool?.parameters && typeof tool.parameters === "object" ? tool.parameters : {};
	const searchContextSize =
		parameters?.search_context_size ?? tool?.search_context_size;
	const userLocation = parameters?.user_location ?? tool?.user_location;
	const allowedDomains =
		parameters?.allowed_domains ?? parameters?.include_domains ?? tool?.allowed_domains ?? tool?.include_domains;
	const blockedDomains =
		parameters?.blocked_domains ?? parameters?.excluded_domains ?? parameters?.exclude_domains ??
		tool?.blocked_domains ?? tool?.excluded_domains ?? tool?.exclude_domains;
	const maxUses = parameters?.max_uses ?? tool?.max_uses;

	if (protocol === "anthropic.messages") {
		return {
			type: "web_search_20250305",
			name: toNonEmptyString(tool?.name) ?? "web_search",
			...(typeof maxUses === "number" ? { max_uses: maxUses } : {}),
			...(Array.isArray(allowedDomains) ? { allowed_domains: allowedDomains } : {}),
			...(Array.isArray(blockedDomains) ? { blocked_domains: blockedDomains } : {}),
			...(userLocation && typeof userLocation === "object" ? { user_location: flattenUserLocation(userLocation) } : {}),
		};
	}

	return {
		type: "web_search_preview",
		...(toNonEmptyString(searchContextSize) ? { search_context_size: searchContextSize } : {}),
		...(userLocation && typeof userLocation === "object" ? { user_location: userLocation } : {}),
		...(Array.isArray(allowedDomains) ? { allowed_domains: allowedDomains } : {}),
		...(Array.isArray(blockedDomains) ? { blocked_domains: blockedDomains } : {}),
	};
}

function nativeWebSearchToolChoice(protocol: Protocol): any {
	if (protocol === "anthropic.messages") {
		return { type: "tool", name: "web_search" };
	}
	return "web_search_preview";
}

function buildNativeWebFetchTool(tool: any, protocol: Protocol): any | null {
	if (protocol !== "anthropic.messages") return null;
	const parameters = tool?.parameters && typeof tool.parameters === "object" ? tool.parameters : {};
	const maxContentTokens =
		parameters?.max_content_tokens ?? parameters?.max_chars ?? tool?.max_content_tokens ?? tool?.max_chars;
	const allowedDomains =
		parameters?.allowed_domains ?? tool?.allowed_domains;
	const blockedDomains =
		parameters?.blocked_domains ?? parameters?.excluded_domains ?? tool?.blocked_domains ?? tool?.excluded_domains;

	return {
		type: "web_fetch_20260209",
		name: toNonEmptyString(tool?.name) ?? "web_fetch",
		...(typeof tool?.max_uses === "number" ? { max_uses: tool.max_uses } : {}),
		...(typeof maxContentTokens === "number" ? {
			max_content_tokens: readPositiveIntWithFallback(
				maxContentTokens,
				DEFAULT_WEB_FETCH_MAX_CHARS,
				MAX_WEB_FETCH_MAX_CHARS,
			),
		} : {}),
		...(Array.isArray(allowedDomains) ? { allowed_domains: allowedDomains } : {}),
		...(Array.isArray(blockedDomains) ? { blocked_domains: blockedDomains } : {}),
	};
}

function nativeWebFetchToolChoice(protocol: Protocol): any {
	if (protocol === "anthropic.messages") {
		return { type: "tool", name: "web_fetch" };
	}
	return null;
}

function parseAdvisorToolDefaults(tool: any): AdvisorServerToolConfig | { error: string } {
	const parameters = tool?.parameters && typeof tool.parameters === "object" ? tool.parameters : {};
	const name = toNonEmptyString(parameters?.name ?? tool?.name) ?? undefined;
	if (name && !ADVISOR_NAME_PATTERN.test(name)) {
		return {
			error: "Advisor name must be 1-64 characters and can contain letters, numbers, spaces, underscores, and dashes.",
		};
	}
	const advisorModel =
		toNonEmptyString(parameters?.model) ??
		toNonEmptyString(tool?.model) ??
		undefined;
	const maxTokens =
		parameters?.max_completion_tokens ??
		tool?.max_completion_tokens ??
		parameters?.max_tokens ??
		tool?.max_tokens;
	const maxUses = parameters?.max_uses ?? tool?.max_uses;
	// Values above the supported bounds are refused, on every protocol, rather than lowered.
	if (typeof maxUses === "number" && maxUses > ADVISOR_MAX_USES_LIMIT) {
		return { error: `max_uses can be at most ${ADVISOR_MAX_USES_LIMIT}.` };
	}
	if (typeof maxTokens === "number" && maxTokens > SUB_MODEL_MAX_TOKENS_LIMIT) {
		return { error: `max_tokens can be at most ${SUB_MODEL_MAX_TOKENS_LIMIT}.` };
	}
	const instructions = toNonEmptyString(parameters?.instructions ?? tool?.instructions) ?? undefined;
	const forwardTranscript =
		typeof parameters?.forward_transcript === "boolean"
			? parameters.forward_transcript
			: typeof tool?.forward_transcript === "boolean"
				? tool.forward_transcript
				: false;
	const reasoning =
		parameters?.reasoning && typeof parameters.reasoning === "object" && !Array.isArray(parameters.reasoning)
			? parameters.reasoning as Record<string, unknown>
			: tool?.reasoning && typeof tool.reasoning === "object" && !Array.isArray(tool.reasoning)
				? tool.reasoning as Record<string, unknown>
				: undefined;
	const temperature =
		typeof parameters?.temperature === "number"
			? parameters.temperature
			: typeof tool?.temperature === "number"
				? tool.temperature
				: undefined;
	return {
		functionName: sanitizeAdvisorFunctionName(name),
		...(name ? { name } : {}),
		...(advisorModel ? { model: advisorModel } : {}),
		...(instructions ? { instructions } : {}),
		forwardTranscript,
		maxUses: typeof maxUses === "number"
			? Math.max(1, Math.floor(maxUses))
			: DEFAULT_ADVISOR_MAX_USES,
		maxTokens: typeof maxTokens === "number"
			? Math.max(ADVISOR_MIN_MAX_TOKENS, Math.floor(maxTokens))
			: DEFAULT_ADVISOR_MAX_TOKENS,
		...(reasoning ? { reasoning } : {}),
		...(typeof temperature === "number" ? { temperature } : {}),
	};
}

function positiveInteger(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

/** The SVG author, as svg.model (Images API shape) or svg_model (tool argument). */
function svgAuthorModel(source: any): string | null {
	return toNonEmptyString(source?.svg?.model) ?? toNonEmptyString(source?.svg_model);
}

function parseImageGenerationToolDefaults(tool: any): ImageGenerationServerToolConfig {
	const parameters = tool?.parameters && typeof tool.parameters === "object" ? tool.parameters : {};
	const outputCompression = parameters?.output_compression ?? tool?.output_compression;
	return {
		...(toNonEmptyString(parameters?.model ?? tool?.model) ? { model: toNonEmptyString(parameters?.model ?? tool?.model)! } : {}),
		...(toNonEmptyString(parameters?.quality ?? tool?.quality) ? { quality: toNonEmptyString(parameters?.quality ?? tool?.quality)! } : {}),
		...(toNonEmptyString(parameters?.size ?? tool?.size) ? { size: toNonEmptyString(parameters?.size ?? tool?.size)! } : {}),
		...(toNonEmptyString(parameters?.aspect_ratio ?? tool?.aspect_ratio) ? { aspectRatio: toNonEmptyString(parameters?.aspect_ratio ?? tool?.aspect_ratio)! } : {}),
		...(toNonEmptyString(parameters?.background ?? tool?.background) ? { background: toNonEmptyString(parameters?.background ?? tool?.background)! } : {}),
		...(toNonEmptyString(parameters?.output_format ?? tool?.output_format) ? { outputFormat: toNonEmptyString(parameters?.output_format ?? tool?.output_format)! } : {}),
		...(typeof outputCompression === "number" && Number.isFinite(outputCompression)
			? { outputCompression: Math.max(0, Math.min(100, outputCompression)) }
			: {}),
		...(toNonEmptyString(parameters?.moderation ?? tool?.moderation) ? { moderation: toNonEmptyString(parameters?.moderation ?? tool?.moderation)! } : {}),
		...(toNonEmptyString(parameters?.complexity ?? tool?.complexity) ? { complexity: toNonEmptyString(parameters?.complexity ?? tool?.complexity)! } : {}),
		...(positiveInteger(parameters?.frame_count ?? tool?.frame_count) != null ? { frameCount: positiveInteger(parameters?.frame_count ?? tool?.frame_count)! } : {}),
		...(positiveInteger(parameters?.frame_duration_ms ?? tool?.frame_duration_ms) != null ? { frameDurationMs: positiveInteger(parameters?.frame_duration_ms ?? tool?.frame_duration_ms)! } : {}),
		...(svgAuthorModel(parameters) ?? svgAuthorModel(tool) ? { svgModel: (svgAuthorModel(parameters) ?? svgAuthorModel(tool))! } : {}),
	};
}

type ApplyPatchOperation = {
	type: "create_file" | "update_file" | "delete_file";
	path: string;
	diff?: string;
};

function normalizeApplyPatchOperation(args: Record<string, unknown>): ApplyPatchOperation | { error: string } {
	const rawOperation =
		args.operation && typeof args.operation === "object" && !Array.isArray(args.operation)
			? args.operation as Record<string, unknown>
			: args;
	const type = toNonEmptyString(rawOperation.type);
	const path = toNonEmptyString(rawOperation.path);
	const diff = toNonEmptyString(rawOperation.diff) ?? undefined;
	if (type !== "create_file" && type !== "update_file" && type !== "delete_file") {
		return { error: "operation.type must be create_file, update_file, or delete_file." };
	}
	if (!path) {
		return { error: "operation.path is required." };
	}
	if (path.includes("\0")) {
		return { error: "operation.path cannot contain null bytes." };
	}
	if ((type === "create_file" || type === "update_file") && !diff) {
		return { error: `operation.diff is required for ${type}.` };
	}
	if (type === "create_file" && diff) {
		const invalidLine = diff.split(/\r?\n/).find((line) => line.length > 0 && !line.startsWith("+"));
		if (invalidLine != null) {
			return { error: "create_file diff lines must start with +." };
		}
	}
	if (type === "update_file" && diff) {
		const invalidLine = diff
			.split(/\r?\n/)
			.find((line) =>
				line.length > 0 &&
				!line.startsWith("@@") &&
				!line.startsWith("+") &&
				!line.startsWith("-") &&
				!line.startsWith(" "),
			);
		if (invalidLine != null) {
			return { error: "update_file diff lines must start with @@, space, +, or -." };
		}
	}
	return {
		type,
		path,
		...(diff ? { diff } : {}),
	};
}

function isWebSearchAliasToolChoice(toolChoice: any): boolean {
	if (typeof toolChoice === "string") {
		return toolChoice === WEB_SEARCH_SERVER_TOOL_TYPE || toolChoice === GATEWAY_WEB_SEARCH_SERVER_TOOL_TYPE;
	}
	if (!toolChoice || typeof toolChoice !== "object") return false;
	const choiceName =
		toNonEmptyString(toolChoice?.function?.name) ??
		toNonEmptyString(toolChoice?.name) ??
		null;
	return choiceName === WEB_SEARCH_SERVER_TOOL_TYPE || choiceName === GATEWAY_WEB_SEARCH_SERVER_TOOL_TYPE;
}

function isWebFetchAliasToolChoice(toolChoice: any): boolean {
	if (typeof toolChoice === "string") {
		return toolChoice === WEB_FETCH_SERVER_TOOL_TYPE || toolChoice === GATEWAY_WEB_FETCH_SERVER_TOOL_TYPE;
	}
	if (!toolChoice || typeof toolChoice !== "object") return false;
	const choiceName =
		toNonEmptyString(toolChoice?.function?.name) ??
		toNonEmptyString(toolChoice?.name) ??
		null;
	return choiceName === WEB_FETCH_SERVER_TOOL_TYPE || choiceName === GATEWAY_WEB_FETCH_SERVER_TOOL_TYPE;
}

function isAdvisorAliasToolChoice(toolChoice: any): boolean {
	if (typeof toolChoice === "string") {
		return toolChoice === ADVISOR_SERVER_TOOL_TYPE;
	}
	if (!toolChoice || typeof toolChoice !== "object") return false;
	const choiceName =
		toNonEmptyString(toolChoice?.function?.name) ??
		toNonEmptyString(toolChoice?.name) ??
		null;
	return choiceName === ADVISOR_SERVER_TOOL_TYPE;
}

function isImageGenerationAliasToolChoice(toolChoice: any): boolean {
	if (typeof toolChoice === "string") {
		return toolChoice === IMAGE_GENERATION_SERVER_TOOL_TYPE;
	}
	if (!toolChoice || typeof toolChoice !== "object") return false;
	const choiceName =
		toNonEmptyString(toolChoice?.function?.name) ??
		toNonEmptyString(toolChoice?.name) ??
		null;
	return choiceName === IMAGE_GENERATION_SERVER_TOOL_TYPE;
}

function isApplyPatchAliasToolChoice(toolChoice: any): boolean {
	if (typeof toolChoice === "string") {
		return toolChoice === APPLY_PATCH_SERVER_TOOL_TYPE;
	}
	if (!toolChoice || typeof toolChoice !== "object") return false;
	const choiceName =
		toNonEmptyString(toolChoice?.function?.name) ??
		toNonEmptyString(toolChoice?.name) ??
		null;
	return choiceName === APPLY_PATCH_SERVER_TOOL_TYPE;
}

function parseWebFetchToolDefaults(tool: any): {
	engine: WebFetchEngine;
	maxChars: number;
	allowedDomains: string[];
	blockedDomains: string[];
} {
	const parameters =
		tool?.parameters && typeof tool.parameters === "object"
			? tool.parameters
			: {};
	const maxContentTokens = parameters?.max_content_tokens ?? tool?.max_content_tokens;
	return {
		engine: readWebFetchEngine(parameters?.engine ?? tool?.engine),
		maxChars: readPositiveIntWithFallback(
			parameters?.max_chars ?? tool?.max_chars ?? maxContentTokens,
			DEFAULT_WEB_FETCH_MAX_CHARS,
			MAX_WEB_FETCH_MAX_CHARS,
		),
		allowedDomains: readStringArray(
			parameters?.allowed_domains ?? tool?.allowed_domains,
		),
		blockedDomains: readStringArray(
			parameters?.blocked_domains ?? parameters?.excluded_domains ?? tool?.blocked_domains ?? tool?.excluded_domains,
		),
	};
}

function isValidTimezone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
		return true;
	} catch {
		return false;
	}
}

function hasOpenAIFunctionToolNamed(tools: any[], name: string): boolean {
	return tools.some((tool) => {
		if (!tool || typeof tool !== "object") return false;
		if (tool.type !== "function") return false;
		const toolName = toNonEmptyString(tool?.function?.name) ?? toNonEmptyString(tool?.name);
		return toolName === name;
	});
}

function hasAnthropicToolNamed(tools: any[], name: string): boolean {
	return tools.some((tool) => {
		if (!tool || typeof tool !== "object") return false;
		const toolName = toNonEmptyString(tool?.name);
		return toolName === name;
	});
}

function getToolFunctionName(tool: any, protocol: Protocol): string | null {
	if (!tool || typeof tool !== "object") return null;
	if (protocol === "anthropic.messages") {
		return toNonEmptyString(tool?.name);
	}
	return toNonEmptyString(tool?.function?.name) ?? toNonEmptyString(tool?.name);
}

function collectClientToolFunctionNames(
	tools: any[],
	protocol: Protocol,
	serverToolNames: Set<string>,
): string[] {
	const names: string[] = [];
	for (const tool of tools) {
		const name = getToolFunctionName(tool, protocol);
		if (!name || serverToolNames.has(name) || names.includes(name)) continue;
		names.push(name);
	}
	return names;
}

function rewriteToolChoice(toolChoice: any, protocol: Protocol, advisorFunctionName = ADVISOR_SERVER_TOOL_FUNCTION_NAME): any {
	if (toolChoice == null) return toolChoice;
	const requestedName = typeof toolChoice === "string"
		? toolChoice
		: toNonEmptyString(toolChoice?.function?.name) ?? toNonEmptyString(toolChoice?.name);
	const managedName = requestedName === DATETIME_SERVER_TOOL_TYPE || requestedName === LEGACY_DATETIME_SERVER_TOOL_TYPE
		? DATETIME_SERVER_TOOL_FUNCTION_NAME
		: requestedName === SUBAGENT_SERVER_TOOL_TYPE
			? SUBAGENT_SERVER_TOOL_FUNCTION_NAME
			: requestedName === FUSION_SERVER_TOOL_TYPE
				? FUSION_SERVER_TOOL_FUNCTION_NAME
				: requestedName === SEARCH_MODELS_SERVER_TOOL_TYPE
					? SEARCH_MODELS_SERVER_TOOL_FUNCTION_NAME
					: null;
	if (managedName) {
		return protocol === "anthropic.messages"
			? { type: "tool", name: managedName }
			: { type: "function", function: { name: managedName } };
	}
	if (typeof toolChoice === "string") {
		if (toolChoice === DATETIME_SERVER_TOOL_TYPE) {
			if (protocol === "anthropic.messages") {
				return { type: "tool", name: DATETIME_SERVER_TOOL_FUNCTION_NAME };
			}
			return {
				type: "function",
				function: { name: DATETIME_SERVER_TOOL_FUNCTION_NAME },
			};
		}
		if (toolChoice === WEB_SEARCH_SERVER_TOOL_TYPE || toolChoice === GATEWAY_WEB_SEARCH_SERVER_TOOL_TYPE) {
			if (protocol === "anthropic.messages") {
				return { type: "tool", name: WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME };
			}
			return {
				type: "function",
				function: { name: WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME },
			};
		}
		if (toolChoice === WEB_FETCH_SERVER_TOOL_TYPE || toolChoice === GATEWAY_WEB_FETCH_SERVER_TOOL_TYPE) {
			if (protocol === "anthropic.messages") {
				return { type: "tool", name: WEB_FETCH_SERVER_TOOL_FUNCTION_NAME };
			}
			return {
				type: "function",
				function: { name: WEB_FETCH_SERVER_TOOL_FUNCTION_NAME },
			};
		}
		if (toolChoice === ADVISOR_SERVER_TOOL_TYPE) {
			if (protocol === "anthropic.messages") {
				return { type: "tool", name: advisorFunctionName };
			}
			return {
				type: "function",
				function: { name: advisorFunctionName },
			};
		}
		if (toolChoice === IMAGE_GENERATION_SERVER_TOOL_TYPE) {
			if (protocol === "anthropic.messages") {
				return { type: "tool", name: IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME };
			}
			return {
				type: "function",
				function: { name: IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME },
			};
		}
		if (toolChoice === APPLY_PATCH_SERVER_TOOL_TYPE) {
			return {
				type: "function",
				function: { name: APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME },
			};
		}
		return toolChoice;
	}
	if (!toolChoice || typeof toolChoice !== "object") return toolChoice;

	const choiceName =
		toNonEmptyString((toolChoice as any)?.function?.name) ??
		toNonEmptyString((toolChoice as any)?.name) ??
		null;

	if (choiceName === DATETIME_SERVER_TOOL_TYPE) {
		if (protocol === "anthropic.messages") {
			return {
				type: "tool",
				name: DATETIME_SERVER_TOOL_FUNCTION_NAME,
			};
		}

		return {
			type: "function",
			function: { name: DATETIME_SERVER_TOOL_FUNCTION_NAME },
		};
	}

	if (choiceName === WEB_SEARCH_SERVER_TOOL_TYPE || choiceName === GATEWAY_WEB_SEARCH_SERVER_TOOL_TYPE) {
		if (protocol === "anthropic.messages") {
			return {
				type: "tool",
				name: WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME,
			};
		}

		return {
			type: "function",
			function: { name: WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME },
		};
	}

	if (choiceName === WEB_FETCH_SERVER_TOOL_TYPE || choiceName === GATEWAY_WEB_FETCH_SERVER_TOOL_TYPE) {
		if (protocol === "anthropic.messages") {
			return {
				type: "tool",
				name: WEB_FETCH_SERVER_TOOL_FUNCTION_NAME,
			};
		}

		return {
			type: "function",
			function: { name: WEB_FETCH_SERVER_TOOL_FUNCTION_NAME },
		};
	}

	if (choiceName === ADVISOR_SERVER_TOOL_TYPE) {
		if (protocol === "anthropic.messages") {
			return {
				type: "tool",
				name: advisorFunctionName,
			};
		}

		return {
			type: "function",
			function: { name: advisorFunctionName },
		};
	}

	if (choiceName === IMAGE_GENERATION_SERVER_TOOL_TYPE) {
		if (protocol === "anthropic.messages") {
			return {
				type: "tool",
				name: IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME,
			};
		}

		return {
			type: "function",
			function: { name: IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME },
		};
	}

	if (choiceName === APPLY_PATCH_SERVER_TOOL_TYPE) {
		return {
			type: "function",
			function: { name: APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME },
		};
	}

	return toolChoice;
}

function disabledServerToolConfig(defaultAdvisorModel: string | undefined): ServerToolConfig {
	return {
		enabled: false,
		datetimeDefaultTimezones: [DEFAULT_TIMEZONE],
		webSearchEnabled: false,
		webSearchEngine: DEFAULT_WEB_SEARCH_ENGINE,
		webSearchMaxResults: DEFAULT_WEB_SEARCH_MAX_RESULTS,
		webSearchMaxTotalResults: DEFAULT_WEB_SEARCH_MAX_TOTAL_RESULTS,
		webSearchContextSize: "medium",
		webSearchMaxCharacters: undefined,
		webSearchIncludeText: false,
		webSearchIncludeHighlights: true,
		webSearchAllowedDomains: [],
		webSearchExcludedDomains: [],
		webFetchEnabled: false,
		webFetchEngine: DEFAULT_WEB_FETCH_ENGINE,
		webFetchMaxChars: DEFAULT_WEB_FETCH_MAX_CHARS,
		webFetchAllowedDomains: [],
		webFetchBlockedDomains: [],
		advisorEnabled: false,
		advisors: {},
		defaultAdvisorFunctionName: undefined,
		defaultAdvisorModel,
		imageGenerationEnabled: false,
		imageGeneration: {},
		applyPatchEnabled: false,
	};
}

/** Every tool type the preparation loop below rewrites or activates. */
function isServerToolType(type: unknown): boolean {
	return (
		type === DATETIME_SERVER_TOOL_TYPE ||
		type === LEGACY_DATETIME_SERVER_TOOL_TYPE ||
		type === WEB_SEARCH_SERVER_TOOL_TYPE ||
		type === GATEWAY_WEB_SEARCH_SERVER_TOOL_TYPE ||
		type === WEB_FETCH_SERVER_TOOL_TYPE ||
		type === GATEWAY_WEB_FETCH_SERVER_TOOL_TYPE ||
		type === ADVISOR_SERVER_TOOL_TYPE ||
		type === SUBAGENT_SERVER_TOOL_TYPE ||
		type === FUSION_SERVER_TOOL_TYPE ||
		type === SEARCH_MODELS_SERVER_TOOL_TYPE ||
		type === IMAGE_GENERATION_SERVER_TOOL_TYPE ||
		type === APPLY_PATCH_SERVER_TOOL_TYPE
	);
}

export function prepareServerToolsForTextRequest(
	body: any,
	protocol: Protocol,
): PrepareRequestResult {
	// Without any server-tool entry the loop below leaves the body untouched, so
	// skip the deep clone of the full request (messages, images, ...) that every
	// text request used to pay.
	const requestTools = body && typeof body === "object" && Array.isArray(body.tools) ? body.tools : [];
	if (!requestTools.some((tool: any) => tool && typeof tool === "object" && isServerToolType(tool.type))) {
		const requestBody = body && typeof body === "object" ? body : {};
		return {
			ok: true,
			body: requestBody,
			config: disabledServerToolConfig(toNonEmptyString(requestBody.model) ?? undefined),
		};
	}

	const nextBody = cloneBody(body);
	const tools = Array.isArray(nextBody?.tools) ? nextBody.tools : [];
	const defaultAdvisorModel = toNonEmptyString(nextBody?.model) ?? undefined;

	let datetimeEnabled = false;
	let datetimeDefaultTimezones = [DEFAULT_TIMEZONE];
	let webSearchEnabled = false;
	let webSearchEngine: WebSearchEngine = DEFAULT_WEB_SEARCH_ENGINE;
	let webSearchMaxResults = DEFAULT_WEB_SEARCH_MAX_RESULTS;
	let webSearchMaxUses: number | undefined;
	let webSearchMode: string | undefined;
	let webSearchMaxTotalResults = DEFAULT_WEB_SEARCH_MAX_TOTAL_RESULTS;
	let webSearchContextSize: WebSearchContextSize = "medium";
	let webSearchMaxCharacters: number | undefined;
	let webSearchIncludeText = false;
	let webSearchIncludeHighlights = true;
	let webSearchAllowedDomains: string[] = [];
	let webSearchExcludedDomains: string[] = [];
	let webSearchUserLocation: Record<string, unknown> | undefined;
	let nativeWebSearchRequested = false;
	let nativeWebFetchRequested = false;
	let advisorEnabled = false;
	const advisors: Record<string, AdvisorServerToolConfig> = {};
	const advisorNames = new Set<string>();
	let defaultAdvisorFunctionName: string | undefined;
	let unnamedAdvisorSeen = false;
	let imageGenerationEnabled = false;
	let imageGeneration: ImageGenerationServerToolConfig = {};
	let applyPatchEnabled = false;
	let subagent: SubagentServerToolConfig | undefined;
	let fusion: FusionServerToolConfig | undefined;
	let searchModelsMaxResults: number | undefined;
	let webFetchEnabled = false;
	let webFetchEngine: WebFetchEngine = DEFAULT_WEB_FETCH_ENGINE;
	let webFetchMaxChars = DEFAULT_WEB_FETCH_MAX_CHARS;
	let webFetchMaxUses: number | undefined;
	let webFetchAllowedDomains: string[] = [];
	let webFetchBlockedDomains: string[] = [];
	const filteredTools: any[] = [];

	for (const tool of tools) {
		if (!tool || typeof tool !== "object") {
			filteredTools.push(tool);
			continue;
		}

		if (tool.type === DATETIME_SERVER_TOOL_TYPE || tool.type === LEGACY_DATETIME_SERVER_TOOL_TYPE) {
			datetimeEnabled = true;
			const requested = parseDatetimeToolTimezones(tool);
			if (requested.tooMany) {
				return {
					ok: false,
					message: `Datetime tool supports at most ${MAX_DATETIME_TIMEZONES} timezones per request.`,
				};
			}
			const requestedTimezones = requested.timezones;
			if (requestedTimezones.length > 0) {
				const invalidTimezone = requestedTimezones.find(
					(timezone) => !isValidTimezone(timezone),
				);
				if (invalidTimezone) {
					return {
						ok: false,
						message: `Invalid datetime tool timezone "${invalidTimezone}". Use valid IANA timezone names.`,
					};
				}
				datetimeDefaultTimezones = requestedTimezones;
			}
			continue;
		}

		if (tool.type === WEB_SEARCH_SERVER_TOOL_TYPE || tool.type === GATEWAY_WEB_SEARCH_SERVER_TOOL_TYPE) {
			const defaults = parseWebSearchToolDefaults(tool);
			// A provider's own search cannot enforce result caps (Claude's takes max_uses
			// only), so a capped search runs on Phaseo's default engine instead.
			const nativeDropsCaps = webSearchToolCapsResults(tool, { nativeMaxUses: protocol === "anthropic.messages" });
			const requestedMode = tool.parameters?.mode ?? tool.mode;
			if (defaults.engine === "native" && requestedMode != null) {
				return { ok: false, message: 'Web search engine "native" has no modes; remove "mode" or choose a Phaseo engine.' };
			}
			if (defaults.engine === "native" && !nativeDropsCaps) {
				nativeWebSearchRequested = true;
				filteredTools.push(buildNativeWebSearchTool(tool, protocol));
				continue;
			}
			webSearchEnabled = true;
			webSearchEngine = defaults.engine === "native" ? DEFAULT_WEB_SEARCH_ENGINE : defaults.engine;
			if (requestedMode != null) {
				const modeEngine = webSearchEngine === "auto" ? DEFAULT_WEB_SEARCH_ENGINE : webSearchEngine;
				const modes = WEB_SEARCH_MODES[modeEngine] ?? [];
				const mode = typeof requestedMode === "string" ? requestedMode.trim().toLowerCase() : "";
				if (!modes.includes(mode)) {
					return {
						ok: false,
						message: modes.length > 0
							? `Web search mode "${String(requestedMode)}" is not available for engine "${modeEngine}". Use one of: ${modes.join(", ")}.`
							: `Web search engine "${modeEngine}" has no modes; remove "mode".`,
					};
				}
				webSearchMode = mode;
			}
			webSearchMaxResults = defaults.maxResults;
			webSearchMaxUses = readPositiveIntWithFallback(tool.parameters?.max_uses ?? tool.max_uses, 10, 100);
			webSearchMaxTotalResults = defaults.maxTotalResults;
			webSearchContextSize = defaults.searchContextSize;
			webSearchMaxCharacters = defaults.maxCharacters ?? undefined;
			webSearchIncludeText = defaults.includeText;
			webSearchIncludeHighlights = defaults.includeHighlights;
			webSearchAllowedDomains = defaults.allowedDomains;
			webSearchExcludedDomains = defaults.excludedDomains;
			if (webSearchMode && isResearchMode(webSearchMode) && (webSearchAllowedDomains.length > 0 || webSearchExcludedDomains.length > 0)) {
				return { ok: false, message: RESEARCH_DOMAINS_UNSUPPORTED };
			}
			const userLocation = tool.parameters?.user_location ?? tool.user_location;
			webSearchUserLocation = userLocation && typeof userLocation === "object" && !Array.isArray(userLocation)
				? flattenUserLocation(userLocation)
				: undefined;
			continue;
		}

		if (tool.type === WEB_FETCH_SERVER_TOOL_TYPE || tool.type === GATEWAY_WEB_FETCH_SERVER_TOOL_TYPE) {
			const defaults = parseWebFetchToolDefaults(tool);
			const resolvedEngine =
				defaults.engine === "auto" ? resolveDefaultWebFetchEngine(protocol) : defaults.engine;
			if (resolvedEngine === "native") {
				const nativeTool = buildNativeWebFetchTool(tool, protocol);
				if (!nativeTool) {
					return {
						ok: false,
						message: "Native web fetch is currently available through the Anthropic Messages surface. Use engine \"direct\" for gateway-managed fetch on this request surface.",
					};
				}
				nativeWebFetchRequested = true;
				filteredTools.push(nativeTool);
				continue;
			}
			webFetchEnabled = true;
			webFetchEngine = resolvedEngine;
			webFetchMaxChars = defaults.maxChars;
			webFetchMaxUses = readPositiveIntWithFallback(tool.parameters?.max_uses ?? tool.max_uses, 10, 100);
			webFetchAllowedDomains = defaults.allowedDomains;
			webFetchBlockedDomains = defaults.blockedDomains;
			continue;
		}

		if (tool.type === ADVISOR_SERVER_TOOL_TYPE) {
			const defaults = parseAdvisorToolDefaults(tool);
			if ("error" in defaults) {
				return {
					ok: false,
					message: defaults.error,
				};
			}
			const normalizedName = defaults.name?.trim().toLowerCase();
			if (!normalizedName) {
				if (unnamedAdvisorSeen) {
					return {
						ok: false,
						message: "Only one unnamed Advisor tool can be configured. Add parameters.name to use multiple advisors.",
					};
				}
				unnamedAdvisorSeen = true;
			} else if (advisorNames.has(normalizedName)) {
				return {
					ok: false,
					message: `Duplicate Advisor name "${defaults.name}". Advisor names must be unique after trimming.`,
				};
			} else {
				advisorNames.add(normalizedName);
			}
			if (advisors[defaults.functionName]) {
				return {
					ok: false,
					message: `Advisor function name collision for "${defaults.name ?? "default"}". Choose a different Advisor name.`,
				};
			}
			advisorEnabled = true;
			advisors[defaults.functionName] = defaults;
			defaultAdvisorFunctionName ??= defaults.functionName;
			continue;
		}

		if (tool.type === SUBAGENT_SERVER_TOOL_TYPE) {
			const parsed = parseAdvisorToolDefaults({ ...tool, name: undefined, forward_transcript: false });
			if ("error" in parsed) return { ok: false, message: parsed.error };
			subagent = { ...parsed, functionName: SUBAGENT_SERVER_TOOL_FUNCTION_NAME };
			continue;
		}

		if (tool.type === FUSION_SERVER_TOOL_TYPE) {
			const parameters = tool.parameters ?? {};
			const analysisModels = Array.isArray(parameters.analysis_models)
				? parameters.analysis_models.filter((entry: unknown): entry is string => typeof entry === "string" && entry.length > 0)
				: [];
			if (analysisModels.length < 2) return { ok: false, message: "Fusion requires at least two analysis_models." };
			fusion = {
				analysisModels,
				analystModel: toNonEmptyString(parameters.model) ?? defaultAdvisorModel ?? analysisModels[0],
				instructions: toNonEmptyString(parameters.instructions) ?? undefined,
				maxUses: readPositiveIntWithFallback(parameters.max_uses, 1, FUSION_MAX_USES_LIMIT),
				maxTokens: readPositiveIntWithFallback(parameters.max_completion_tokens, DEFAULT_ADVISOR_MAX_TOKENS, SUB_MODEL_MAX_TOKENS_LIMIT),
			};
			continue;
		}

		if (tool.type === SEARCH_MODELS_SERVER_TOOL_TYPE) {
			searchModelsMaxResults = readPositiveIntWithFallback(tool.parameters?.max_results, 5, 20);
			continue;
		}

		if (tool.type === IMAGE_GENERATION_SERVER_TOOL_TYPE) {
			imageGenerationEnabled = true;
			imageGeneration = parseImageGenerationToolDefaults(tool);
			continue;
		}

		if (tool.type === APPLY_PATCH_SERVER_TOOL_TYPE) {
			if (protocol !== "openai.responses") {
				return {
					ok: false,
					message: "phaseo:apply_patch is only supported on the Responses API.",
				};
			}
			applyPatchEnabled = true;
			continue;
		}

		if (tool.type !== DATETIME_SERVER_TOOL_TYPE) {
			filteredTools.push(tool);
		}
	}

	if (
		!datetimeEnabled &&
		!webSearchEnabled &&
		!webFetchEnabled &&
		!advisorEnabled &&
		!imageGenerationEnabled &&
		!applyPatchEnabled &&
		!subagent &&
		!fusion &&
		!searchModelsMaxResults &&
		!nativeWebSearchRequested &&
		!nativeWebFetchRequested
	) {
		return {
			ok: true,
			body: nextBody,
			config: disabledServerToolConfig(defaultAdvisorModel),
		};
	}

	if (protocol === "anthropic.messages") {
		if (datetimeEnabled && !hasAnthropicToolNamed(filteredTools, DATETIME_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				name: DATETIME_SERVER_TOOL_FUNCTION_NAME,
				description: DATETIME_TOOL_DESCRIPTION,
				input_schema: DATETIME_TOOL_PARAMETERS,
			});
		}
		if (webSearchEnabled && !hasAnthropicToolNamed(filteredTools, WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				name: WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME,
				description: WEB_SEARCH_TOOL_DESCRIPTION,
				input_schema: WEB_SEARCH_TOOL_PARAMETERS,
			});
		}
		if (webFetchEnabled && !hasAnthropicToolNamed(filteredTools, WEB_FETCH_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				name: WEB_FETCH_SERVER_TOOL_FUNCTION_NAME,
				description: WEB_FETCH_TOOL_DESCRIPTION,
				input_schema: WEB_FETCH_TOOL_PARAMETERS,
			});
		}
		for (const advisor of Object.values(advisors)) {
			if (!hasAnthropicToolNamed(filteredTools, advisor.functionName)) {
				filteredTools.push({
					name: advisor.functionName,
					description: advisorToolDescription(advisor),
				input_schema: advisorInputSchema(advisor),
				});
			}
		}
		if (imageGenerationEnabled && !hasAnthropicToolNamed(filteredTools, IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				name: IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME,
				description: IMAGE_GENERATION_TOOL_DESCRIPTION,
				input_schema: IMAGE_GENERATION_TOOL_PARAMETERS,
			});
		}
	} else {
		if (datetimeEnabled && !hasOpenAIFunctionToolNamed(filteredTools, DATETIME_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				type: "function",
				function: {
					name: DATETIME_SERVER_TOOL_FUNCTION_NAME,
					description: DATETIME_TOOL_DESCRIPTION,
					parameters: DATETIME_TOOL_PARAMETERS,
				},
			});
		}
		if (webSearchEnabled && !hasOpenAIFunctionToolNamed(filteredTools, WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				type: "function",
				function: {
					name: WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME,
					description: WEB_SEARCH_TOOL_DESCRIPTION,
					parameters: WEB_SEARCH_TOOL_PARAMETERS,
				},
			});
		}
		if (webFetchEnabled && !hasOpenAIFunctionToolNamed(filteredTools, WEB_FETCH_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				type: "function",
				function: {
					name: WEB_FETCH_SERVER_TOOL_FUNCTION_NAME,
					description: WEB_FETCH_TOOL_DESCRIPTION,
					parameters: WEB_FETCH_TOOL_PARAMETERS,
				},
			});
		}
		for (const advisor of Object.values(advisors)) {
			if (!hasOpenAIFunctionToolNamed(filteredTools, advisor.functionName)) {
				filteredTools.push({
					type: "function",
					function: {
						name: advisor.functionName,
						description: advisorToolDescription(advisor),
						parameters: advisorInputSchema(advisor),
					},
				});
			}
		}
		if (imageGenerationEnabled && !hasOpenAIFunctionToolNamed(filteredTools, IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				type: "function",
				function: {
					name: IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME,
					description: IMAGE_GENERATION_TOOL_DESCRIPTION,
					parameters: IMAGE_GENERATION_TOOL_PARAMETERS,
				},
			});
		}
		if (applyPatchEnabled && !hasOpenAIFunctionToolNamed(filteredTools, APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME)) {
			filteredTools.push({
				type: "function",
				function: {
					name: APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME,
					description: APPLY_PATCH_TOOL_DESCRIPTION,
					parameters: APPLY_PATCH_TOOL_PARAMETERS,
				},
			});
		}
	}

	const appendManagedTool = (name: string, description: string, parameters: unknown) => {
		if (protocol === "anthropic.messages") {
			if (!hasAnthropicToolNamed(filteredTools, name)) filteredTools.push({ name, description, input_schema: parameters });
		} else if (!hasOpenAIFunctionToolNamed(filteredTools, name)) {
			filteredTools.push({ type: "function", function: { name, description, parameters } });
		}
	};
	if (subagent) appendManagedTool(SUBAGENT_SERVER_TOOL_FUNCTION_NAME, SUBAGENT_TOOL_DESCRIPTION, SUBAGENT_TOOL_PARAMETERS);
	if (fusion) appendManagedTool(FUSION_SERVER_TOOL_FUNCTION_NAME, FUSION_TOOL_DESCRIPTION, FUSION_TOOL_PARAMETERS);
	if (searchModelsMaxResults) appendManagedTool(SEARCH_MODELS_SERVER_TOOL_FUNCTION_NAME, SEARCH_MODELS_TOOL_DESCRIPTION, SEARCH_MODELS_TOOL_PARAMETERS);

	nextBody.tools = filteredTools;
	if (nativeWebSearchRequested && isWebSearchAliasToolChoice(nextBody.tool_choice)) {
		nextBody.tool_choice = nativeWebSearchToolChoice(protocol);
	} else if (nativeWebFetchRequested && isWebFetchAliasToolChoice(nextBody.tool_choice)) {
		nextBody.tool_choice = nativeWebFetchToolChoice(protocol);
	} else {
		nextBody.tool_choice = rewriteToolChoice(nextBody.tool_choice, protocol, defaultAdvisorFunctionName);
	}

	const serverToolNames = new Set<string>();
	if (datetimeEnabled) serverToolNames.add(DATETIME_SERVER_TOOL_FUNCTION_NAME);
	if (webSearchEnabled) serverToolNames.add(WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME);
	if (webFetchEnabled) serverToolNames.add(WEB_FETCH_SERVER_TOOL_FUNCTION_NAME);
	if (imageGenerationEnabled) serverToolNames.add(IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME);
	if (applyPatchEnabled) serverToolNames.add(APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME);
	if (subagent) serverToolNames.add(SUBAGENT_SERVER_TOOL_FUNCTION_NAME);
	if (fusion) serverToolNames.add(FUSION_SERVER_TOOL_FUNCTION_NAME);
	if (searchModelsMaxResults) serverToolNames.add(SEARCH_MODELS_SERVER_TOOL_FUNCTION_NAME);
	for (const advisor of Object.values(advisors)) {
		serverToolNames.add(advisor.functionName);
	}
	const clientToolFunctionNames = collectClientToolFunctionNames(
		filteredTools,
		protocol,
		serverToolNames,
	);

	return {
		ok: true,
		body: nextBody,
		config: {
			enabled: datetimeEnabled || webSearchEnabled || webFetchEnabled || advisorEnabled || imageGenerationEnabled || applyPatchEnabled || Boolean(subagent) || Boolean(fusion) || Boolean(searchModelsMaxResults),
			clientToolFunctionNames,
			datetimeDefaultTimezones,
			webSearchEnabled,
			webSearchEngine,
			webSearchMaxResults,
			webSearchMaxUses,
			...(webSearchMode ? { webSearchMode } : {}),
			webSearchMaxTotalResults,
			webSearchContextSize,
			webSearchMaxCharacters,
			webSearchIncludeText,
			webSearchIncludeHighlights,
			webSearchAllowedDomains,
			webSearchExcludedDomains,
			...(webSearchUserLocation ? { webSearchUserLocation } : {}),
			webFetchEnabled,
			webFetchEngine,
			webFetchMaxChars,
			webFetchMaxUses,
			webFetchAllowedDomains,
			webFetchBlockedDomains,
			advisorEnabled,
			advisors,
			defaultAdvisorFunctionName,
			defaultAdvisorModel,
			imageGenerationEnabled,
			imageGeneration,
			applyPatchEnabled,
			subagent,
			fusion,
			searchModelsMaxResults,
			usageCounts: {},
		},
	};
}

/**
 * Adds MCP servers' tools (already listed) to a prepared request as server
 * tools: function tools the model can call, which the continuation runs.
 */
export function attachGatewayMcpTools(
	prepared: Extract<PrepareRequestResult, { ok: true }>,
	toolset: GatewayMcpToolset,
	protocol: Protocol,
): PrepareRequestResult {
	if (toolset.tools.size === 0) return prepared;
	const body = { ...prepared.body };
	const existing: any[] = Array.isArray(body.tools) ? body.tools : [];
	for (const name of toolset.tools.keys()) {
		if (getToolNames(existing, protocol).has(name)) {
			return { ok: false, message: `The MCP tool "${name}" has the same name as another tool in the request; rename the MCP server.` };
		}
	}
	body.tools = [...existing, ...gatewayMcpToolDefinitions(toolset, protocol)];
	const serverToolNames = new Set<string>(toolset.tools.keys());
	const config: ServerToolConfig = { ...prepared.config, enabled: true, mcp: toolset };
	// A request with no other server tools has no client tool list yet; without it the
	// loop could not tell the client's own function calls from unknown ones.
	const clientNames = new Set(prepared.config.clientToolFunctionNames ?? collectClientToolFunctionNames(existing, protocol, new Set()));
	for (const name of serverToolNames) clientNames.delete(name);
	config.clientToolFunctionNames = [...clientNames];
	config.usageCounts ??= {};
	return { ok: true, body, config };
}

function getToolNames(tools: any[], protocol: Protocol): Set<string> {
	const names = new Set<string>();
	for (const tool of tools) {
		const name = getToolFunctionName(tool, protocol) ?? (typeof tool?.name === "string" ? tool.name : null);
		if (name) names.add(name);
	}
	return names;
}

function parseJsonObject(value: string | undefined): Record<string, unknown> {
	if (typeof value !== "string" || value.trim().length === 0) return {};
	try {
		const parsed = JSON.parse(value);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// Ignore invalid arguments and treat as empty object.
	}
	return {};
}

function readDatetimeTimezones(
	args: Record<string, unknown>,
	fallback: string[],
): { timezones: string[]; tooMany: boolean } {
	const timezones: string[] = [];
	const ok = appendTimezoneList(timezones, args.timezones);
	if (!ok) return { timezones: [], tooMany: true };
	const resolved = timezones.length > 0
		? timezones
		: fallback.length > 0
			? fallback
			: [DEFAULT_TIMEZONE];
	return { timezones: resolved.slice(0, MAX_DATETIME_TIMEZONES), tooMany: false };
}

function extractOffsetString(date: Date, timezone: string): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		timeZoneName: "shortOffset",
		hour: "2-digit",
	}).formatToParts(date);
	const rawOffset =
		parts.find((part) => part.type === "timeZoneName")?.value ??
		"GMT+00:00";
	if (rawOffset === "UTC" || rawOffset === "GMT") {
		return "+00:00";
	}
	const match = rawOffset.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/i);
	if (!match) return "+00:00";
	const sign = match[1];
	const hours = String(Number(match[2])).padStart(2, "0");
	const minutes = String(Number(match[3] ?? "0")).padStart(2, "0");
	return `${sign}${hours}:${minutes}`;
}

function formatIsoInTimezone(date: Date, timezone: string): string {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	}).formatToParts(date);

	const partMap = new Map(parts.map((part) => [part.type, part.value]));
	const year = partMap.get("year") ?? "0000";
	const month = partMap.get("month") ?? "01";
	const day = partMap.get("day") ?? "01";
	const hour = partMap.get("hour") ?? "00";
	const minute = partMap.get("minute") ?? "00";
	const second = partMap.get("second") ?? "00";
	const milliseconds = String(date.getUTCMilliseconds()).padStart(3, "0");
	const offset = extractOffsetString(date, timezone);
	return `${year}-${month}-${day}T${hour}:${minute}:${second}.${milliseconds}${offset}`;
}

function executeDatetimeToolCall(
	call: { id: string; arguments: string },
	defaultTimezones: string[],
): IRToolResult {
	const args = parseJsonObject(call.arguments);
	const requested = readDatetimeTimezones(args, defaultTimezones);
	const timezones = requested.timezones;
	if (requested.tooMany) {
		return {
			toolCallId: call.id,
			isError: true,
			content: JSON.stringify({
				error: "too_many_timezones",
				max_timezones: MAX_DATETIME_TIMEZONES,
				message: `timezones must contain at most ${MAX_DATETIME_TIMEZONES} entries`,
			}),
		};
	}
	const invalidTimezone = timezones.find((timezone) => !isValidTimezone(timezone));
	if (invalidTimezone) {
		return {
			toolCallId: call.id,
			isError: true,
			content: JSON.stringify({
				error: "invalid_timezone",
				timezone: invalidTimezone,
				message: "timezones must contain valid IANA timezone names",
			}),
		};
	}

	const now = new Date();
	const results = timezones.map((timezone) => ({
		timezone,
		datetime: formatIsoInTimezone(now, timezone),
	}));
	return {
		toolCallId: call.id,
		content: JSON.stringify({
			timezones: results,
		}),
	};
}

function resolveExaSearchConfig(): { apiKey: string; baseUrl: string } | null {
	try {
		const bindings = getBindings();
		const apiKey = String(bindings.EXA_API_KEY ?? "").trim();
		if (!apiKey) return null;
		const baseUrl = String(bindings.EXA_BASE_URL ?? DEFAULT_EXA_BASE_URL).trim() || DEFAULT_EXA_BASE_URL;
		return {
			apiKey,
			baseUrl: baseUrl.replace(/\/+$/, ""),
		};
	} catch {
		return null;
	}
}

function parseWebSearchQuery(args: Record<string, unknown>): string | null {
	return toNonEmptyString(args.query);
}

function parseWebFetchUrl(args: Record<string, unknown>): string | null {
	const rawUrl = toNonEmptyString(args.url);
	if (!rawUrl) return null;
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return null;
		}
		return parsed.toString();
	} catch {
		return null;
	}
}

function resolveParallelSearchConfig(): { apiKey: string; baseUrl: string } | null {
	try {
		const bindings = getBindings();
		const apiKey = String(bindings.PARALLEL_API_KEY ?? "").trim();
		if (!apiKey) return null;
		const baseUrl = String(bindings.PARALLEL_BASE_URL ?? DEFAULT_PARALLEL_BASE_URL).trim() || DEFAULT_PARALLEL_BASE_URL;
		return {
			apiKey,
			baseUrl: baseUrl.replace(/\/+$/, ""),
		};
	} catch {
		return null;
	}
}

function resolveFirecrawlSearchConfig(): { apiKey: string; baseUrl: string } | null {
	try {
		const bindings = getBindings();
		const apiKey = String(bindings.FIRECRAWL_API_KEY ?? "").trim();
		if (!apiKey) return null;
		const baseUrl = String(bindings.FIRECRAWL_BASE_URL ?? DEFAULT_FIRECRAWL_BASE_URL).trim() || DEFAULT_FIRECRAWL_BASE_URL;
		return {
			apiKey,
			baseUrl: baseUrl.replace(/\/+$/, ""),
		};
	} catch {
		return null;
	}
}

function resolvePerplexitySearchConfig(): { apiKey: string; baseUrl: string } | null {
	try {
		const bindings = getBindings();
		const apiKey = String(bindings.PERPLEXITY_API_KEY ?? "").trim();
		if (!apiKey) return null;
		const baseUrl = String(bindings.PERPLEXITY_BASE_URL ?? DEFAULT_PERPLEXITY_BASE_URL).trim() || DEFAULT_PERPLEXITY_BASE_URL;
		return { apiKey, baseUrl: baseUrl.replace(/\/+$/, "") };
	} catch {
		return null;
	}
}

function resolveTinyfishSearchConfig(): { apiKey: string; baseUrl: string } | null {
	try {
		const bindings = getBindings();
		const apiKey = String(bindings.TINYFISH_API_KEY ?? "").trim();
		if (!apiKey) return null;
		const baseUrl = String(bindings.TINYFISH_SEARCH_BASE_URL ?? DEFAULT_TINYFISH_SEARCH_BASE_URL).trim() || DEFAULT_TINYFISH_SEARCH_BASE_URL;
		const parsedBaseUrl = new URL(baseUrl);
		if (parsedBaseUrl.protocol !== "https:") return null;
		return { apiKey, baseUrl: parsedBaseUrl.toString().replace(/\/+$/, "") };
	} catch {
		return null;
	}
}

/**
 * DeepSeek's Search and Fetch APIs run on the same key as its models
 * (https://api-docs.deepseek.com/guides/search). DEEPSEEK_BASE_URL may carry the
 * `/v1` prefix the model endpoints use; the tool paths add their own.
 */
function resolveDeepSeekToolsConfig(): { apiKey: string; baseUrl: string } | null {
	try {
		const bindings = getBindings();
		const apiKey = String(bindings.DEEPSEEK_API_KEY ?? "").trim();
		if (!apiKey) return null;
		const baseUrl = String(bindings.DEEPSEEK_BASE_URL ?? DEFAULT_DEEPSEEK_TOOLS_BASE_URL).trim() || DEFAULT_DEEPSEEK_TOOLS_BASE_URL;
		return { apiKey, baseUrl: baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "") };
	} catch {
		return null;
	}
}

/**
 * DeepSeek Search filters by language and domain with query operators (`lang:`,
 * `site:`, `-site:`), and the whole query, operators included, must fit in 128
 * characters. The operators are kept whole and the query is shortened to fit;
 * returns null when the operators leave no room for the query itself.
 * Allowed domains are joined with a bare `OR`: live on 2026-11-16,
 * `q site:a OR site:b` returned only those two domains, while the grouped
 * `q (site:a OR site:b)` returned no results.
 */
export function buildDeepSeekSearchQuery(
	query: string,
	allowedDomains: string[],
	excludedDomains: string[],
	languageCodes: string[] = [],
): string | null {
	const clean = (domains: string[]) => domains
		.map((domain) => domain.trim().replace(/^\*\./, ""))
		.filter(Boolean);
	const allowed = clean(allowedDomains);
	const excluded = clean(excludedDomains);
	const operators = [
		...(languageCodes.length > 0 ? [`lang:${languageCodes.join(",")}`] : []),
		...(allowed.length > 0 ? [allowed.map((domain) => `site:${domain}`).join(" OR ")] : []),
		...excluded.map((domain) => `-site:${domain}`),
	].join(" ");
	const trimmedQuery = query.trim().replace(/\s+/g, " ");
	if (!operators) return Array.from(trimmedQuery).slice(0, DEEPSEEK_SEARCH_MAX_QUERY_CHARS).join("");
	const room = DEEPSEEK_SEARCH_MAX_QUERY_CHARS - Array.from(operators).length - 1;
	if (room <= 0) return null;
	return `${Array.from(trimmedQuery).slice(0, room).join("").trim()} ${operators}`;
}

async function executeDeepSeekSearchToolCall(args: {
	call: { id: string; arguments: string };
	query: string;
	maxResults: number;
	includeText: boolean;
	includeHighlights: boolean;
	maxCharacters: number | undefined;
	allowedDomains: string[];
	excludedDomains: string[];
	language: string | null;
	searchConfig: { apiKey: string; baseUrl: string };
}): Promise<{
	toolResult: IRToolResult;
	webSearchResults: number;
	webSearchExtraResults: number;
	billableWebSearchRequests: number;
}> {
	const failed = (content: Record<string, unknown>) => ({
		toolResult: { toolCallId: args.call.id, isError: true, content: JSON.stringify({ engine: "deepseek", ...content }) },
		webSearchResults: 0,
		webSearchExtraResults: 0,
		billableWebSearchRequests: 0,
	});
	const languageCodes = (args.language ?? "")
		.split(",")
		.map((code) => code.trim().toLowerCase())
		.filter((code) => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(code));
	const searchQuery = buildDeepSeekSearchQuery(args.query, args.allowedDomains, args.excludedDomains, languageCodes);
	if (!searchQuery) {
		return failed({
			error: "search_query_too_long",
			message: `DeepSeek Search takes at most ${DEEPSEEK_SEARCH_MAX_QUERY_CHARS} characters, language and domain filters included. Use fewer domains or languages.`,
		});
	}
	try {
		const response = await fetchWithTimeout(`${args.searchConfig.baseUrl}/v1/tools/search`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${args.searchConfig.apiKey}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				query: searchQuery,
				count: Math.min(DEEPSEEK_SEARCH_MAX_COUNT, Math.max(1, args.maxResults)),
				need_content: args.includeText,
			}),
		});
		if (!response.ok) {
			const { text: failureText } = await readResponseTextPrefix(response, SERVER_TOOL_DIRECT_FETCH_MAX_ERROR_BYTES);
			return failed({ error: "search_request_failed", status: response.status, message: failureText.slice(0, 1000) });
		}
		const json = await readDeepSeekToolJson(response, DEEPSEEK_SEARCH_MAX_BODY_BYTES);
		if (!json) return failed({ error: "search_response_invalid", message: "DeepSeek Search returned a response that was too large or not JSON." });
		const rawResults = Array.isArray(json.results) ? json.results : [];
		const results = rawResults.slice(0, args.maxResults).map((result: any) => {
			const snippet = toNonEmptyString(result?.snippet);
			const summary = toNonEmptyString(result?.summary);
			const content = args.includeText ? toNonEmptyString(result?.content) : null;
			return {
				title: toNonEmptyString(result?.title) ?? null,
				url: toNonEmptyString(result?.url) ?? null,
				site_name: toNonEmptyString(result?.site_name) ?? null,
				published_date: toNonEmptyString(result?.date) ?? null,
				snippet: snippet ?? null,
				// DeepSeek writes `summary` (600-800 characters) for a model to read.
				highlights: args.includeHighlights ? [summary ?? snippet].filter((entry): entry is string => Boolean(entry)) : [],
				text: content && args.maxCharacters ? content.slice(0, args.maxCharacters) : content,
				relevance: typeof result?.rerank_score === "number" ? result.rerank_score : null,
			};
		});
		return {
			toolResult: {
				toolCallId: args.call.id,
				content: JSON.stringify({
					provider: "deepseek",
					engine: "deepseek",
					request_id: null,
					query: args.query,
					search_query: searchQuery,
					allowed_domains: args.allowedDomains,
					excluded_domains: args.excludedDomains,
					results,
				}),
			},
			webSearchResults: results.length,
			webSearchExtraResults: Math.max(0, results.length - 10),
			// DeepSeek bills only searches that return results.
			billableWebSearchRequests: rawResults.length > 0 ? 1 : 0,
		};
	} catch (error) {
		return failed({ error: "search_request_error", message: error instanceof Error ? error.message : String(error) });
	}
}

async function executeDeepSeekFetchToolCall(args: {
	call: { id: string; arguments: string };
	url: string;
	maxChars: number;
	searchConfig: { apiKey: string; baseUrl: string };
}): Promise<{ toolResult: IRToolResult; webFetchRequests: number }> {
	const failed = (content: Record<string, unknown>) => ({
		toolResult: { toolCallId: args.call.id, isError: true, content: JSON.stringify({ engine: "deepseek", ...content }) },
		webFetchRequests: 0,
	});
	try {
		const response = await fetchWithTimeout(`${args.searchConfig.baseUrl}/v1/tools/fetch`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${args.searchConfig.apiKey}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ url: args.url }),
		});
		if (!response.ok) {
			const { text: failureText } = await readResponseTextPrefix(response, SERVER_TOOL_DIRECT_FETCH_MAX_ERROR_BYTES);
			// 403: refused by DeepSeek's security policy; 404: no usable content.
			return failed({ error: "fetch_request_failed", status: response.status, message: failureText.slice(0, 1000) });
		}
		const json = await readDeepSeekToolJson(response, SERVER_TOOL_DIRECT_FETCH_MAX_BODY_BYTES);
		if (!json) return failed({ error: "fetch_response_invalid", message: "DeepSeek Fetch returned a response that was too large or not JSON." });
		const rawText = typeof json.content === "string" ? json.content : "";
		const text = rawText.slice(0, args.maxChars).trim();
		// A page with no text is a failed fetch: unbilled, and the model is told so.
		if (!text) return failed({ error: "fetch_empty", message: "DeepSeek Fetch returned no page content." });
		return {
			toolResult: {
				toolCallId: args.call.id,
				content: JSON.stringify({
					provider: "deepseek",
					engine: "deepseek",
					url: args.url,
					final_url: args.url,
					title: toNonEmptyString(json.title) ?? null,
					content_type: "text/markdown",
					text,
					truncated: rawText.length > text.length,
					returned_chars: text.length,
				}),
			},
			webFetchRequests: 1,
		};
	} catch (error) {
		return failed({ error: "fetch_request_error", message: error instanceof Error ? error.message : String(error) });
	}
}

function readTinyfishPage(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(10, Math.floor(value)));
}

function buildTinyfishSearchQuery(query: string, allowedDomains: string[], excludedDomains: string[]): string {
	const allowed = allowedDomains
		.map((domain) => domain.trim().replace(/^\*\./, ""))
		.filter(Boolean);
	const excluded = excludedDomains
		.map((domain) => domain.trim().replace(/^\*\./, ""))
		.filter(Boolean);
	const operators = [
		...(allowed.length > 0 ? [`(${allowed.map((domain) => `site:${domain}`).join(" OR ")})`] : []),
		...excluded.map((domain) => `-site:${domain}`),
	];
	return [query, ...operators].join(" ");
}

function hostnameMatchesDomain(hostname: string, domain: string): boolean {
	const normalizedHost = hostname.toLowerCase();
	const normalizedDomain = domain.trim().toLowerCase().replace(/^\*\./, "");
	if (!normalizedDomain) return false;
	return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

function parseIPv4Address(hostname: string): number[] | null {
	const parts = hostname.split(".");
	if (parts.length !== 4) return null;
	const bytes = parts.map((part) => {
		if (!/^\d{1,3}$/.test(part)) return Number.NaN;
		const value = Number(part);
		return Number.isInteger(value) && value >= 0 && value <= 255 ? value : Number.NaN;
	});
	return bytes.every((value) => Number.isFinite(value)) ? bytes : null;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
	const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (!normalized) return true;
	if (
		normalized === "localhost" ||
		normalized.endsWith(".localhost") ||
		normalized.endsWith(".local") ||
		normalized.endsWith(".internal")
	) {
		return true;
	}
	const ipv4 = parseIPv4Address(normalized);
	if (ipv4) {
		const [a, b] = ipv4;
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168)
		);
	}
	return (
		normalized === "::1" ||
		normalized.startsWith("fc") ||
		normalized.startsWith("fd") ||
		normalized.startsWith("fe80:")
	);
}

function isUrlAllowedByDomainPolicy(
	url: string,
	allowedDomains: string[],
	blockedDomains: string[],
): boolean {
	let hostname: string;
	try {
		hostname = new URL(url).hostname;
	} catch {
		return false;
	}
	if (isPrivateOrLocalHostname(hostname)) {
		return false;
	}
	if (allowedDomains.length === 0 && blockedDomains.length === 0) return true;
	if (blockedDomains.some((domain) => hostnameMatchesDomain(hostname, domain))) {
		return false;
	}
	if (allowedDomains.length > 0) {
		return allowedDomains.some((domain) => hostnameMatchesDomain(hostname, domain));
	}
	return true;
}

// The timeout signal stays armed after the headers arrive, so it also bounds
// the time spent reading the body.
async function fetchWithTimeout(
	input: RequestInfo | URL,
	init: RequestInit = {},
	options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<Response> {
	const timeout = AbortSignal.timeout(options.timeoutMs ?? SERVER_TOOL_FETCH_TIMEOUT_MS);
	return fetch(input, {
		...init,
		signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
	});
}

/**
 * Parses a DeepSeek tool response read through the byte limit. Returns null when
 * the body is over the limit (a cut-off body is not valid JSON) or is not a JSON object.
 */
async function readDeepSeekToolJson(response: Response, maxBytes: number): Promise<Record<string, any> | null> {
	const { text, truncated } = await readResponseTextPrefix(response, maxBytes);
	if (truncated) return null;
	try {
		const parsed: unknown = JSON.parse(text);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, any> : null;
	} catch {
		return null;
	}
}

// Reads up to maxBytes of the body as text, then cancels the rest.
async function readResponseTextPrefix(
	response: Response,
	maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
	if (!response.body) return { text: "", truncated: false };
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let remaining = maxBytes;
	let text = "";
	let truncated = false;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value?.byteLength) continue;
			if (value.byteLength > remaining) {
				text += decoder.decode(value.subarray(0, remaining), { stream: true });
				truncated = true;
				await reader.cancel("response_body_limit_reached").catch(() => undefined);
				break;
			}
			text += decoder.decode(value, { stream: true });
			remaining -= value.byteLength;
		}
		text += decoder.decode();
		return { text, truncated };
	} finally {
		reader.releaseLock();
	}
}

function parseWebFetchMaxChars(
	args: Record<string, unknown>,
	fallback: number,
): number {
	return readPositiveIntWithFallback(
		args.max_chars ?? args.max_content_tokens,
		fallback,
		MAX_WEB_FETCH_MAX_CHARS,
	);
}

function decodeHtmlEntities(value: string): string {
	return value
		.replace(/&nbsp;/gi, " ")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/&amp;/gi, "&");
}

function collapseWhitespace(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function extractHtmlTitle(value: string): string | null {
	const match = value.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	if (!match) return null;
	return collapseWhitespace(decodeHtmlEntities(match[1] ?? ""));
}

function htmlToText(value: string): string {
	const stripped = value
		.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, " ")
		.replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, " ")
		.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\b[^>]*>/gi, " ")
		.replace(/<svg\b[^>]*>[\s\S]*?<\/svg\b[^>]*>/gi, " ")
		.replace(/<[^>]+>/g, " ");
	return collapseWhitespace(decodeHtmlEntities(stripped));
}

function isSupportedFetchedContentType(contentType: string | null): boolean {
	if (!contentType) return true;
	const normalized = contentType.toLowerCase();
	return (
		normalized.startsWith("text/") ||
		normalized.includes("json") ||
		normalized.includes("xml") ||
		normalized.includes("javascript")
	);
}

function parseWebSearchMaxResults(
	args: Record<string, unknown>,
	config: ServerToolConfig,
	remainingResults: number,
): number {
	const requested = readPositiveIntWithFallback(
		args.max_results,
		config.webSearchMaxResults,
		MAX_WEB_SEARCH_RESULTS,
	);
	return Math.max(0, Math.min(requested, remainingResults));
}

function parseWebSearchMaxCharacters(
	args: Record<string, unknown>,
	config: ServerToolConfig,
): number | undefined {
	const raw = args.max_characters ?? config.webSearchMaxCharacters;
	if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
	return readPositiveIntWithFallback(raw, DEFAULT_WEB_FETCH_MAX_CHARS, MAX_WEB_FETCH_MAX_CHARS);
}

// The tool's lists are a policy: the model can narrow allowed_domains and add exclusions, never widen either.
function resolveSearchDomains(args: Record<string, unknown>, config: ServerToolConfig): {
	allowedDomains: string[];
	excludedDomains: string[];
	noAllowedOverlap: boolean;
} {
	const requestedAllowedDomains = readStringArray(args.allowed_domains ?? args.include_domains);
	const configuredAllowedDomains = config.webSearchAllowedDomains ?? [];
	const allowedDomains = configuredAllowedDomains.length === 0
		? requestedAllowedDomains
		: requestedAllowedDomains.length === 0
			? configuredAllowedDomains
			: requestedAllowedDomains.filter((requested) =>
				configuredAllowedDomains.some((configured) =>
					hostnameMatchesDomain(requested.replace(/^\*\./, ""), configured),
				),
			);
	const excludedDomains = Array.from(new Set([
		...(config.webSearchExcludedDomains ?? []),
		...readStringArray(args.excluded_domains ?? args.exclude_domains),
	]));
	return {
		allowedDomains,
		excludedDomains,
		noAllowedOverlap: configuredAllowedDomains.length > 0 && requestedAllowedDomains.length > 0 && allowedDomains.length === 0,
	};
}

function resolveFetchDomains(args: Record<string, unknown>, config: ServerToolConfig): {
	allowedDomains: string[];
	blockedDomains: string[];
} {
	const requestedAllowedDomains = readStringArray(args.allowed_domains);
	const configuredAllowedDomains = config.webFetchAllowedDomains ?? [];
	const allowedDomains = configuredAllowedDomains.length === 0
		? requestedAllowedDomains
		: requestedAllowedDomains.length === 0
			? configuredAllowedDomains
			: requestedAllowedDomains.filter((requested) =>
				configuredAllowedDomains.some((configured) =>
					hostnameMatchesDomain(requested.replace(/^\*\./, ""), configured),
				),
			);
	const blockedDomains = Array.from(new Set([
		...(config.webFetchBlockedDomains ?? []),
		...readStringArray(args.blocked_domains ?? args.excluded_domains),
	]));
	return {
		allowedDomains,
		blockedDomains,
	};
}

function buildExaContentsForSearch(args: {
	includeText: boolean;
	includeHighlights: boolean;
	searchContextSize: WebSearchContextSize;
	maxCharacters?: number;
}): Record<string, unknown> {
	const contents: Record<string, unknown> = {};
	const highlightCount =
		args.searchContextSize === "high" ? 5 : args.searchContextSize === "low" ? 2 : 3;
	if (args.includeText) {
		contents.text =
			typeof args.maxCharacters === "number" && args.maxCharacters > 0
				? { maxCharacters: args.maxCharacters }
				: true;
	}
	if (args.includeHighlights || !args.includeText) {
		contents.highlights = {
			numSentences: highlightCount,
			highlightsPerUrl: highlightCount,
		};
	}
	return contents;
}

async function executeExaFetchToolCall(args: {
	call: { id: string; arguments: string };
	url: string;
	maxChars: number;
	searchConfig: { apiKey: string; baseUrl: string };
}): Promise<{ toolResult: IRToolResult; webFetchRequests: number; charge?: SearchCharge }> {
	try {
		const response = await fetchWithTimeout(`${args.searchConfig.baseUrl}/contents`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": args.searchConfig.apiKey,
			},
			body: JSON.stringify({
				urls: [args.url],
				text: true,
			}),
		});

		if (!response.ok) {
			const failureText = await response.text();
			return {
				toolResult: {
					toolCallId: args.call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_request_failed",
						engine: "exa",
						status: response.status,
						message: failureText.slice(0, 1000),
					}),
				},
				webFetchRequests: 0,
			};
		}

		const json = await response.json() as Record<string, any>;
		const result = Array.isArray(json.results) ? json.results[0] : null;
		const normalizedText = toNonEmptyString(result?.text) ?? "";
		const text = normalizedText.slice(0, args.maxChars);
		return {
			toolResult: {
				toolCallId: args.call.id,
				content: JSON.stringify({
					provider: "exa",
					url: args.url,
					final_url: toNonEmptyString(result?.url) ?? args.url,
					title: toNonEmptyString(result?.title) ?? null,
					text,
					truncated: normalizedText.length > text.length,
					returned_chars: text.length,
				}),
			},
			webFetchRequests: 1,
			charge: exaContentsCharge(1, json.costDollars),
		};
	} catch (error) {
		return {
			toolResult: {
				toolCallId: args.call.id,
				isError: true,
				content: JSON.stringify({
					error: "fetch_request_error",
					engine: "exa",
					message: error instanceof Error ? error.message : String(error),
				}),
			},
			webFetchRequests: 0,
		};
	}
}

function extractCountryFromUserLocation(value: unknown): string | null {
	if (!value || typeof value !== "object") return null;
	const location = value as Record<string, unknown>;
	return (
		toNonEmptyString(location.country) ??
		toNonEmptyString(location.country_code) ??
		null
	);
}

/** A model-sent location may use OpenAI's nested `approximate` shape. */
function flattenUserLocationValue(value: unknown): unknown {
	return value && typeof value === "object" && !Array.isArray(value)
		? flattenUserLocation(value as Record<string, any>)
		: value;
}

function extractLocationStringFromUserLocation(value: unknown): string | null {
	if (!value || typeof value !== "object") return null;
	const location = value as Record<string, unknown>;
	const direct = toNonEmptyString(location.location);
	if (direct) return direct;
	const parts = [
		toNonEmptyString(location.city),
		toNonEmptyString(location.region),
		toNonEmptyString(location.country),
	].filter(Boolean);
	return parts.length > 0 ? parts.join(", ") : null;
}

async function executeParallelSearchToolCall(args: {
	call: { id: string; arguments: string };
	query: string;
	mode: string;
	maxResults: number;
	searchContextSize: WebSearchContextSize;
	maxCharacters?: number;
	allowedDomains: string[];
	excludedDomains: string[];
	userLocation?: unknown;
	searchConfig: { apiKey: string; baseUrl: string };
}): Promise<{ toolResult: IRToolResult; webSearchResults: number; webSearchExtraResults: number; charge?: SearchCharge }> {
	const advancedSettings: Record<string, unknown> = {
		max_results: args.maxResults,
	};
	const sourcePolicy: Record<string, unknown> = {};
	if (args.allowedDomains.length > 0) sourcePolicy.include_domains = args.allowedDomains;
	if (args.excludedDomains.length > 0) sourcePolicy.exclude_domains = args.excludedDomains;
	if (Object.keys(sourcePolicy).length > 0) advancedSettings.source_policy = sourcePolicy;
	if (typeof args.maxCharacters === "number" && args.maxCharacters > 0) {
		advancedSettings.excerpt_settings = { max_chars_per_result: args.maxCharacters };
	}
	const country = extractCountryFromUserLocation(args.userLocation);
	if (country) advancedSettings.location = country.toLowerCase();

	try {
		const response = await fetchWithTimeout(`${args.searchConfig.baseUrl}/v1/search`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": args.searchConfig.apiKey,
			},
			body: JSON.stringify({
				objective: args.query,
				search_queries: [args.query],
				mode: args.mode,
				advanced_settings: advancedSettings,
			}),
		});

		if (!response.ok) {
			const failureText = await response.text();
			return {
				toolResult: {
					toolCallId: args.call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_request_failed",
						engine: "parallel",
						status: response.status,
						message: failureText.slice(0, 1000),
					}),
				},
				webSearchResults: 0,
				webSearchExtraResults: 0,
			};
		}

		const json = await response.json() as Record<string, any>;
		const rawResults = Array.isArray(json.results) ? json.results : [];
		const normalizedResults = rawResults.slice(0, args.maxResults).map((result) => ({
			title: toNonEmptyString(result?.title) ?? null,
			url: toNonEmptyString(result?.url) ?? null,
			published_date: toNonEmptyString(result?.publish_date) ?? toNonEmptyString(result?.published_date) ?? null,
			author: null,
			highlights: Array.isArray(result?.excerpts)
				? result.excerpts.filter((entry: unknown) => typeof entry === "string")
				: [],
			text: null,
			summary: null,
		}));
		const webSearchResults = normalizedResults.length;

		return {
			toolResult: {
				toolCallId: args.call.id,
				content: JSON.stringify({
					provider: "parallel",
					engine: "parallel",
					mode: args.mode,
					request_id: toNonEmptyString(json.search_id) ?? null,
					query: args.query,
					search_context_size: args.searchContextSize,
					allowed_domains: args.allowedDomains,
					excluded_domains: args.excludedDomains,
					results: normalizedResults,
				}),
			},
			webSearchResults,
			webSearchExtraResults: Math.max(0, webSearchResults - 10),
			// Parallel bills the results it returned, not the ones kept here.
			charge: parallelSearchCharge(args.mode, rawResults.length),
		};
	} catch (error) {
		return {
			toolResult: {
				toolCallId: args.call.id,
				isError: true,
				content: JSON.stringify({
					error: "search_request_error",
					engine: "parallel",
					message: error instanceof Error ? error.message : String(error),
				}),
			},
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}
}

async function executeFirecrawlSearchToolCall(args: {
	call: { id: string; arguments: string };
	query: string;
	maxResults: number;
	includeText: boolean;
	maxCharacters?: number;
	allowedDomains: string[];
	excludedDomains: string[];
	userLocation?: unknown;
	searchConfig: { apiKey: string; baseUrl: string };
}): Promise<{ toolResult: IRToolResult; webSearchResults: number; webSearchExtraResults: number }> {
	if (args.allowedDomains.length > 0 && args.excludedDomains.length > 0) {
		return {
			toolResult: {
				toolCallId: args.call.id,
				isError: true,
				content: JSON.stringify({
					error: "invalid_domain_policy",
					engine: "firecrawl",
					message: "Firecrawl web search supports allowed_domains or excluded_domains, not both.",
					allowed_domains: args.allowedDomains,
					excluded_domains: args.excludedDomains,
				}),
			},
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}
	const body: Record<string, unknown> = {
		query: args.query,
		limit: args.maxResults,
	};
	if (args.allowedDomains.length > 0) body.includeDomains = args.allowedDomains;
	if (args.excludedDomains.length > 0) body.excludeDomains = args.excludedDomains;
	const country = extractCountryFromUserLocation(args.userLocation);
	if (country) body.country = country.toUpperCase();
	const location = extractLocationStringFromUserLocation(args.userLocation);
	if (location) body.location = location;
	if (args.includeText) {
		body.scrapeOptions = {
			formats: [{ type: "markdown" }],
			...(typeof args.maxCharacters === "number" && args.maxCharacters > 0
				? { maxAge: 0, onlyMainContent: true }
				: {}),
		};
	}

	try {
		const response = await fetchWithTimeout(`${args.searchConfig.baseUrl}/v2/search`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${args.searchConfig.apiKey}`,
			},
			body: JSON.stringify(body),
		});

		if (!response.ok) {
			const failureText = await response.text();
			return {
				toolResult: {
					toolCallId: args.call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_request_failed",
						engine: "firecrawl",
						status: response.status,
						message: failureText.slice(0, 1000),
					}),
				},
				webSearchResults: 0,
				webSearchExtraResults: 0,
			};
		}

		const json = await response.json() as Record<string, any>;
		const webResults = Array.isArray(json?.data?.web) ? json.data.web : [];
		const normalizedResults = webResults.slice(0, args.maxResults).map((result) => {
			const text = toNonEmptyString(result?.markdown);
			const boundedText =
				text && typeof args.maxCharacters === "number" && args.maxCharacters > 0
					? text.slice(0, args.maxCharacters).trim()
					: text;
			return {
				title: toNonEmptyString(result?.title) ?? toNonEmptyString(result?.metadata?.title) ?? null,
				url: toNonEmptyString(result?.url) ?? toNonEmptyString(result?.metadata?.sourceURL) ?? null,
				published_date: null,
				author: null,
				highlights: toNonEmptyString(result?.description) ? [String(result.description)] : [],
				text: args.includeText ? (boundedText ?? null) : null,
				summary: toNonEmptyString(result?.description) ?? toNonEmptyString(result?.metadata?.description) ?? null,
			};
		});
		const webSearchResults = normalizedResults.length;

		return {
			toolResult: {
				toolCallId: args.call.id,
				content: JSON.stringify({
					provider: "firecrawl",
					engine: "firecrawl",
					request_id: toNonEmptyString(json.id) ?? null,
					query: args.query,
					credits_used: typeof json.creditsUsed === "number" ? json.creditsUsed : null,
					allowed_domains: args.allowedDomains,
					excluded_domains: args.excludedDomains,
					results: normalizedResults,
				}),
			},
			webSearchResults,
			webSearchExtraResults: Math.max(0, webSearchResults - 10),
		};
	} catch (error) {
		return {
			toolResult: {
				toolCallId: args.call.id,
				isError: true,
				content: JSON.stringify({
					error: "search_request_error",
					engine: "firecrawl",
					message: error instanceof Error ? error.message : String(error),
				}),
			},
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}
}

async function executeParallelFetchToolCall(args: {
	call: { id: string; arguments: string };
	url: string;
	maxChars: number;
	searchConfig: { apiKey: string; baseUrl: string };
}): Promise<{ toolResult: IRToolResult; webFetchRequests: number }> {
	try {
		const response = await fetchWithTimeout(`${args.searchConfig.baseUrl}/v1/extract`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": args.searchConfig.apiKey,
			},
			body: JSON.stringify({
				urls: [args.url],
				advanced_settings: {
					full_content: {
						max_chars_per_result: args.maxChars,
					},
				},
			}),
		});

		if (!response.ok) {
			const failureText = await response.text();
			return {
				toolResult: {
					toolCallId: args.call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_request_failed",
						engine: "parallel",
						status: response.status,
						message: failureText.slice(0, 1000),
					}),
				},
				webFetchRequests: 0,
			};
		}

		const json = await response.json() as Record<string, any>;
		const result = Array.isArray(json.results) ? json.results[0] : null;
		const rawText =
			toNonEmptyString(result?.full_content) ??
			(Array.isArray(result?.excerpts)
				? result.excerpts.filter((entry: unknown) => typeof entry === "string").join("\n\n")
				: "");
		const text = rawText.slice(0, args.maxChars).trim();
		return {
			toolResult: {
				toolCallId: args.call.id,
				content: JSON.stringify({
					provider: "parallel",
					engine: "parallel",
					request_id: toNonEmptyString(json.extract_id) ?? null,
					url: args.url,
					final_url: toNonEmptyString(result?.url) ?? args.url,
					title: toNonEmptyString(result?.title) ?? null,
					published_date: toNonEmptyString(result?.publish_date) ?? null,
					text,
					truncated: rawText.length > text.length,
					returned_chars: text.length,
				}),
			},
			webFetchRequests: 1,
		};
	} catch (error) {
		return {
			toolResult: {
				toolCallId: args.call.id,
				isError: true,
				content: JSON.stringify({
					error: "fetch_request_error",
					engine: "parallel",
					message: error instanceof Error ? error.message : String(error),
				}),
			},
			webFetchRequests: 0,
		};
	}
}

async function executeFirecrawlFetchToolCall(args: {
	call: { id: string; arguments: string };
	url: string;
	maxChars: number;
	searchConfig: { apiKey: string; baseUrl: string };
}): Promise<{ toolResult: IRToolResult; webFetchRequests: number }> {
	try {
		const response = await fetchWithTimeout(`${args.searchConfig.baseUrl}/v2/scrape`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${args.searchConfig.apiKey}`,
			},
			body: JSON.stringify({
				url: args.url,
				formats: ["markdown"],
				onlyMainContent: true,
			}),
		});

		if (!response.ok) {
			const failureText = await response.text();
			return {
				toolResult: {
					toolCallId: args.call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_request_failed",
						engine: "firecrawl",
						status: response.status,
						message: failureText.slice(0, 1000),
					}),
				},
				webFetchRequests: 0,
			};
		}

		const json = await response.json() as Record<string, any>;
		const data = json?.data && typeof json.data === "object" ? json.data : {};
		const metadata = data?.metadata && typeof data.metadata === "object" ? data.metadata : {};
		const rawText = toNonEmptyString(data?.markdown) ?? "";
		const text = rawText.slice(0, args.maxChars).trim();
		return {
			toolResult: {
				toolCallId: args.call.id,
				content: JSON.stringify({
					provider: "firecrawl",
					engine: "firecrawl",
					request_id: toNonEmptyString(json.id) ?? null,
					url: args.url,
					final_url: toNonEmptyString(metadata?.sourceURL) ?? toNonEmptyString(metadata?.url) ?? args.url,
					title: toNonEmptyString(metadata?.title) ?? null,
					content_type: toNonEmptyString(metadata?.contentType) ?? null,
					status: typeof metadata?.statusCode === "number" ? metadata.statusCode : null,
					text,
					truncated: rawText.length > text.length,
					returned_chars: text.length,
				}),
			},
			webFetchRequests: 1,
		};
	} catch (error) {
		return {
			toolResult: {
				toolCallId: args.call.id,
				isError: true,
				content: JSON.stringify({
					error: "fetch_request_error",
					engine: "firecrawl",
					message: error instanceof Error ? error.message : String(error),
				}),
			},
			webFetchRequests: 0,
		};
	}
}

/**
 * A managed search or fetch on a paid engine runs on Phaseo's key and is billed to the
 * workspace, so it needs the same wallet credit as a paid model; a free main model does not
 * cover it.
 */
function insufficientCreditsToolResult(callId: string, tool: "web search" | "web fetch", engine: string): IRToolResult {
	return {
		toolCallId: callId,
		isError: true,
		content: JSON.stringify({
			error: "insufficient_credits",
			engine,
			message: `Add credits to use gateway ${tool} with engine "${engine}".`,
		}),
	};
}

type ResearchToolOutcome = {
	toolResult: IRToolResult;
	webSearchResults: number;
	webSearchExtraResults: number;
	billableWebSearchRequests: number;
	charge?: SearchCharge;
};

function researchFailed(callId: string, engine: string, mode: string, content: Record<string, unknown>): ResearchToolOutcome {
	return {
		toolResult: { toolCallId: callId, isError: true, content: JSON.stringify({ engine, mode, ...content }) },
		webSearchResults: 0,
		webSearchExtraResults: 0,
		billableWebSearchRequests: 0,
	};
}

function waitForPoll(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener("abort", () => {
			clearTimeout(timer);
			resolve();
		}, { once: true });
	});
}

/** Cited pages in a research answer: every object with a `url` string, in order, once each. */
function collectCitedPages(value: unknown, pages: Array<{ title: string | null; url: string; highlights: string[] }> = [], depth = 0): typeof pages {
	if (depth > 5 || !value || typeof value !== "object") return pages;
	if (Array.isArray(value)) {
		for (const entry of value) collectCitedPages(entry, pages, depth + 1);
		return pages;
	}
	const record = value as Record<string, unknown>;
	const url = toNonEmptyString(record.url);
	if (url && !pages.some((page) => page.url === url)) {
		const excerpts = Array.isArray(record.excerpts) ? record.excerpts.filter((entry): entry is string => typeof entry === "string") : [];
		pages.push({ title: toNonEmptyString(record.title) ?? null, url, highlights: excerpts });
	}
	for (const [key, nested] of Object.entries(record)) {
		if (key !== "url" && nested && typeof nested === "object") collectCitedPages(nested, pages, depth + 1);
	}
	return pages;
}

function researchResult(args: {
	callId: string;
	engine: string;
	mode: string;
	query: string;
	runId: string | null;
	answer: string | null;
	pages: Array<{ title: string | null; url: string; highlights: string[] }>;
	maxResults: number;
	charge: SearchCharge;
}): ResearchToolOutcome {
	const results = args.pages.slice(0, args.maxResults).map((page) => ({ ...page, text: null }));
	return {
		toolResult: {
			toolCallId: args.callId,
			content: JSON.stringify({
				provider: args.engine,
				engine: args.engine,
				mode: args.mode,
				request_id: args.runId,
				query: args.query,
				answer: args.answer,
				results,
			}),
		},
		webSearchResults: results.length,
		webSearchExtraResults: 0,
		billableWebSearchRequests: 0,
		charge: args.charge,
	};
}

/**
 * Exa Agent at a fixed effort (https://docs.exa.ai/reference/agent): create a run, then poll it.
 * A run that fails, is cancelled, outlasts RESEARCH_TIMEOUT_MS or loses its client is not
 * charged to the customer.
 */
async function executeExaAgentToolCall(args: {
	call: { id: string; arguments: string };
	query: string;
	mode: "agent-minimal" | "agent-low";
	maxResults: number;
	searchConfig: { apiKey: string; baseUrl: string };
	signal?: AbortSignal;
}): Promise<ResearchToolOutcome> {
	const failed = (content: Record<string, unknown>) => researchFailed(args.call.id, "exa", args.mode, content);
	const deadline = Date.now() + RESEARCH_TIMEOUT_MS;
	const untilDeadline = () => Math.max(1, Math.min(SERVER_TOOL_FETCH_TIMEOUT_MS, deadline - Date.now()));
	const timedOut = (runId?: string) => ({ error: "research_timeout", ...(runId ? { run_id: runId } : {}), message: `Exa research did not finish within ${RESEARCH_TIMEOUT_MS / 1000} seconds.` });
	const headers = { "Content-Type": "application/json", "x-api-key": args.searchConfig.apiKey };
	try {
		const created = await fetchWithTimeout(`${args.searchConfig.baseUrl}/agent/runs`, {
			method: "POST",
			headers,
			body: JSON.stringify({ query: args.query, effort: args.mode.slice("agent-".length) }),
		}, { timeoutMs: untilDeadline(), signal: args.signal });
		if (!created.ok) {
			return failed({ error: "research_request_failed", status: created.status, message: (await created.text()).slice(0, 1000) });
		}
		let run = await created.json() as Record<string, any>;
		const runId = toNonEmptyString(run.id);
		if (!runId) return failed({ error: "research_response_invalid", message: "Exa returned no run id." });
		for (let polls = 0; run.status !== "completed" && run.status !== "failed" && run.status !== "cancelled"; polls += 1) {
			if (args.signal?.aborted) return failed({ error: "research_cancelled", run_id: runId });
			const wait = polls === 0 ? 0 : RESEARCH_POLL_INTERVAL_MS;
			if (Date.now() + wait >= deadline) {
				return failed(timedOut(runId));
			}
			if (wait > 0) await waitForPoll(wait, args.signal);
			if (args.signal?.aborted) return failed({ error: "research_cancelled", run_id: runId });
			const polled = await fetchWithTimeout(`${args.searchConfig.baseUrl}/agent/runs/${encodeURIComponent(runId)}`, {
				method: "GET",
				headers,
			}, { timeoutMs: untilDeadline(), signal: args.signal });
			if (!polled.ok) return failed({ error: "research_request_failed", status: polled.status, run_id: runId });
			run = await polled.json() as Record<string, any>;
		}
		if (run.status !== "completed") {
			return failed({ error: "research_failed", run_id: runId, status: run.status, message: toNonEmptyString(run.error?.message) ?? null });
		}
		if (Date.now() >= deadline) return failed(timedOut(runId));
		return researchResult({
			callId: args.call.id,
			engine: "exa",
			mode: args.mode,
			query: args.query,
			runId,
			answer: toNonEmptyString(run.output?.text) ?? null,
			pages: collectCitedPages(run.output?.grounding),
			maxResults: args.maxResults,
			charge: exaAgentCharge(args.mode, run.costDollars),
		});
	} catch (error) {
		if (args.signal?.aborted) return failed({ error: "research_cancelled" });
		if (Date.now() >= deadline) return failed(timedOut());
		return failed({ error: "research_request_error", message: error instanceof Error ? error.message : String(error) });
	}
}

/**
 * Parallel Task API with a text answer (https://docs.parallel.ai/api-reference/tasks): create a
 * run, then wait on its result endpoint, which blocks until the run ends (408 while it is still
 * active). Parallel bills completed runs only; a run that fails, outlasts RESEARCH_TIMEOUT_MS or
 * loses its client is not charged to the customer.
 */
async function executeParallelTaskToolCall(args: {
	call: { id: string; arguments: string };
	query: string;
	mode: "task-lite" | "task-base";
	maxResults: number;
	searchConfig: { apiKey: string; baseUrl: string };
	signal?: AbortSignal;
}): Promise<ResearchToolOutcome> {
	const failed = (content: Record<string, unknown>) => researchFailed(args.call.id, "parallel", args.mode, content);
	const deadline = Date.now() + RESEARCH_TIMEOUT_MS;
	const timedOut = (runId?: string) => ({ error: "research_timeout", ...(runId ? { run_id: runId } : {}), message: `Parallel research did not finish within ${RESEARCH_TIMEOUT_MS / 1000} seconds.` });
	const headers = { "Content-Type": "application/json", "x-api-key": args.searchConfig.apiKey };
	try {
		const created = await fetchWithTimeout(`${args.searchConfig.baseUrl}/v1/tasks/runs`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				input: args.query,
				processor: args.mode.slice("task-".length),
				task_spec: { output_schema: { type: "text" } },
			}),
		}, { timeoutMs: Math.max(1, Math.min(SERVER_TOOL_FETCH_TIMEOUT_MS, deadline - Date.now())), signal: args.signal });
		if (!created.ok) {
			return failed({ error: "research_request_failed", status: created.status, message: (await created.text()).slice(0, 1000) });
		}
		const runId = toNonEmptyString((await created.json() as Record<string, any>).run_id);
		if (!runId) return failed({ error: "research_response_invalid", message: "Parallel returned no run id." });
		for (;;) {
			const remainingSeconds = Math.floor((deadline - Date.now()) / 1000);
			if (args.signal?.aborted) return failed({ error: "research_cancelled", run_id: runId });
			if (remainingSeconds <= 0) {
				return failed(timedOut(runId));
			}
			const response = await fetchWithTimeout(
				`${args.searchConfig.baseUrl}/v1/tasks/runs/${encodeURIComponent(runId)}/result?timeout=${remainingSeconds}`,
				{ method: "GET", headers },
				{ timeoutMs: Math.max(1, deadline - Date.now()), signal: args.signal },
			);
			if (response.status === 408) continue;
			if (!response.ok) return failed({ error: "research_failed", status: response.status, run_id: runId });
			const json = await response.json() as Record<string, any>;
			if (json.run?.status && json.run.status !== "completed") {
				return failed({ error: "research_failed", run_id: runId, status: json.run.status });
			}
			if (Date.now() >= deadline) return failed(timedOut(runId));
			const content = json.output?.content;
			return researchResult({
				callId: args.call.id,
				engine: "parallel",
				mode: args.mode,
				query: args.query,
				runId,
				answer: typeof content === "string" ? content : content != null ? JSON.stringify(content) : null,
				pages: collectCitedPages(json.output?.basis),
				maxResults: args.maxResults,
				charge: parallelTaskCharge(args.mode),
			});
		}
	} catch (error) {
		if (args.signal?.aborted) return failed({ error: "research_cancelled" });
		if (Date.now() >= deadline) return failed(timedOut());
		return failed({ error: "research_request_error", message: error instanceof Error ? error.message : String(error) });
	}
}

async function executeWebFetchToolCall(
	call: { id: string; arguments: string },
	config: ServerToolConfig,
	paidToolsAllowed = true,
): Promise<{ toolResult: IRToolResult; webFetchRequests: number; billableWebFetchRequests?: number; charge?: SearchCharge }> {
	const args = parseJsonObject(call.arguments);
	const url = parseWebFetchUrl(args);
	if (!url) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "invalid_url",
					message: "url must be a valid HTTP(S) URL for gateway web fetch",
				}),
			},
			webFetchRequests: 0,
		};
	}

	const maxChars = parseWebFetchMaxChars(args, config.webFetchMaxChars);
	const { allowedDomains, blockedDomains } = resolveFetchDomains(args, config);
	if (!isUrlAllowedByDomainPolicy(url, allowedDomains, blockedDomains)) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "url_blocked_by_domain_policy",
					message: "url is not allowed by this gateway web fetch domain policy",
				}),
			},
			webFetchRequests: 0,
		};
	}

	const engine = config.webFetchEngine ?? DEFAULT_WEB_FETCH_ENGINE;
	if (engine === "native") {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "unsupported_fetch_engine",
					engine,
					message: "Native web fetch is provider-specific. Use the Anthropic Messages surface for native web fetch, or engine \"direct\" for gateway-managed fetch.",
				}),
			},
			webFetchRequests: 0,
		};
	}
	if (!paidToolsAllowed && (engine === "exa" || engine === "parallel" || engine === "firecrawl" || engine === "deepseek")) {
		return { toolResult: insufficientCreditsToolResult(call.id, "web fetch", engine), webFetchRequests: 0 };
	}
	if (engine === "deepseek") {
		const searchConfig = resolveDeepSeekToolsConfig();
		if (!searchConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_not_configured",
						engine: "deepseek",
						message: "DeepSeek web fetch is not configured",
					}),
				},
				webFetchRequests: 0,
			};
		}
		const executed = await executeDeepSeekFetchToolCall({ call, url, maxChars, searchConfig });
		return executed.webFetchRequests > 0 ? { ...executed, charge: deepSeekToolCharge("fetch") } : executed;
	}
	if (engine === "exa") {
		const searchConfig = resolveExaSearchConfig();
		if (!searchConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_not_configured",
						engine: "exa",
						message: "Exa web fetch is not configured",
					}),
				},
				webFetchRequests: 0,
			};
		}
		return executeExaFetchToolCall({ call, url, maxChars, searchConfig });
	}
	if (engine === "parallel") {
		const searchConfig = resolveParallelSearchConfig();
		if (!searchConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_not_configured",
						engine: "parallel",
						message: "Parallel web fetch is not configured",
					}),
				},
				webFetchRequests: 0,
			};
		}
		const executed = await executeParallelFetchToolCall({ call, url, maxChars, searchConfig });
		return executed.webFetchRequests > 0 ? { ...executed, charge: parallelExtractCharge(1) } : executed;
	}
	if (engine === "firecrawl") {
		const searchConfig = resolveFirecrawlSearchConfig();
		if (!searchConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_not_configured",
						engine: "firecrawl",
						message: "Firecrawl web fetch is not configured",
					}),
				},
				webFetchRequests: 0,
			};
		}
		return executeFirecrawlFetchToolCall({ call, url, maxChars, searchConfig });
	}

	try {
		let currentUrl = url;
		let response: Response | null = null;
		for (let redirectCount = 0; redirectCount <= SERVER_TOOL_DIRECT_FETCH_MAX_REDIRECTS; redirectCount += 1) {
			const validated = await validateWebhookEndpointUrlForDelivery(currentUrl);
			if (!validated.ok) {
				return {
					toolResult: {
						toolCallId: call.id,
						isError: true,
						content: JSON.stringify({
							error: "url_destination_rejected",
							message: "url destination is not publicly routable",
						}),
					},
					webFetchRequests: 0,
				};
			}
			response = await fetchWithTimeout(validated.url, {
				method: "GET",
				headers: {
					Accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.8",
					"User-Agent": "Phaseo-Gateway/1.0 (+https://phaseo.app)",
				},
				redirect: "manual",
			});
			if (response.status < 300 || response.status >= 400) break;
			const location = response.headers.get("location");
			if (!location) break;
			await response.body?.cancel().catch(() => undefined);
			const nextUrl = new URL(location, currentUrl).toString();
			if (!isUrlAllowedByDomainPolicy(nextUrl, allowedDomains, blockedDomains)) {
				return {
					toolResult: {
						toolCallId: call.id,
						isError: true,
						content: JSON.stringify({
							error: "redirect_blocked_by_domain_policy",
							message: "redirect target is not allowed by this gateway web fetch domain policy",
						}),
					},
					webFetchRequests: 0,
				};
			}
			currentUrl = nextUrl;
		}
		if (!response) {
			throw new Error("web fetch did not return a response");
		}
		if (response.status >= 300 && response.status < 400) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "too_many_redirects",
						message: "gateway web fetch exceeded the redirect limit",
					}),
				},
				webFetchRequests: 0,
			};
		}

		if (!response.ok) {
			const { text: failureText } = await readResponseTextPrefix(response, SERVER_TOOL_DIRECT_FETCH_MAX_ERROR_BYTES);
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "fetch_request_failed",
						status: response.status,
						message: failureText.slice(0, 1000),
					}),
				},
				webFetchRequests: 0,
			};
		}

		const contentType = toNonEmptyString(response.headers.get("content-type"));
		if (!isSupportedFetchedContentType(contentType)) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "unsupported_content_type",
						content_type: contentType,
						message: "gateway web fetch only supports text-like content types",
					}),
				},
				webFetchRequests: 0,
			};
		}

		const { text: rawText, truncated: bodyTruncated } = await readResponseTextPrefix(
			response,
			SERVER_TOOL_DIRECT_FETCH_MAX_BODY_BYTES,
		);
		const normalizedText =
			contentType?.toLowerCase().includes("html")
				? htmlToText(rawText)
				: rawText.trim();
		const title =
			contentType?.toLowerCase().includes("html")
				? extractHtmlTitle(rawText)
				: null;
		const text = normalizedText.slice(0, maxChars);
		const truncated = bodyTruncated || normalizedText.length > text.length;

		return {
			toolResult: {
				toolCallId: call.id,
				content: JSON.stringify({
					provider: "fetch",
					engine: "direct",
					url,
					final_url: toNonEmptyString(response.url) ?? currentUrl,
					status: response.status,
					content_type: contentType,
					title,
					text,
					truncated,
					returned_chars: text.length,
				}),
			},
			webFetchRequests: 1,
			// A direct fetch runs on the Worker and costs Phaseo nothing.
			billableWebFetchRequests: 0,
		};
	} catch (error) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "fetch_request_error",
					message: error instanceof Error ? error.message : String(error),
				}),
			},
			webFetchRequests: 0,
		};
	}
}

async function executeWebSearchToolCall(
	call: { id: string; arguments: string },
	config: ServerToolConfig,
	remainingResults: number,
	paidToolsAllowed = true,
	signal?: AbortSignal,
): Promise<{
	toolResult: IRToolResult;
	webFetchRequests: number;
	webSearchResults: number;
	webSearchExtraResults: number;
	billableWebSearchRequests?: number;
	/** What this call cost Phaseo, for engines priced per call (not Firecrawl, TinyFish). */
	charge?: SearchCharge;
}> {
	const args = parseJsonObject(call.arguments);
	// The location set on the tool applies unless the model's call gives its own.
	if (config.webSearchUserLocation && !(args.user_location && typeof args.user_location === "object")) {
		args.user_location = config.webSearchUserLocation;
	}
	const query = parseWebSearchQuery(args);
	if (!query) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "invalid_query",
					message: "query is required for gateway web search",
				}),
			},
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}

	if (remainingResults <= 0) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "max_total_results_reached",
					message: "gateway web search max_total_results has already been reached for this request",
				}),
			},
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}

	const requestedEngine = toNonEmptyString(args.engine) ? readWebSearchEngine(args.engine) : "auto";
	const engine = requestedEngine === "auto" ? (config.webSearchEngine ?? DEFAULT_WEB_SEARCH_ENGINE) : requestedEngine;
	if (engine === "native") {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "unsupported_search_engine",
					engine,
					message: "Use engine native in the tool declaration so the gateway can route a provider-native web search tool upstream.",
				}),
			},
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}
	// TinyFish Search is free on its published plans; every other engine is paid.
	if (!paidToolsAllowed && engine !== "tinyfish") {
		return {
			toolResult: insufficientCreditsToolResult(call.id, "web search", engine),
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
			billableWebSearchRequests: 0,
		};
	}

	const maxResults = parseWebSearchMaxResults(args, config, remainingResults);
	const includeText = readBooleanWithFallback(
		args.include_text,
		config.webSearchIncludeText,
	);
	const includeHighlights = readBooleanWithFallback(
		args.include_highlights,
		config.webSearchIncludeHighlights,
	);
	const searchContextSize = readWebSearchContextSize(args.search_context_size ?? config.webSearchContextSize ?? "medium");
	const maxCharacters = parseWebSearchMaxCharacters(args, config);
	const { allowedDomains, excludedDomains, noAllowedOverlap } = resolveSearchDomains(args, config);
	// The tool's mode applies to its own engine; an engine the model picks instead runs its default.
	const toolEngine = config.webSearchEngine === "auto" || !config.webSearchEngine ? DEFAULT_WEB_SEARCH_ENGINE : config.webSearchEngine;
	const runEngine = engine === "auto" ? DEFAULT_WEB_SEARCH_ENGINE : engine;
	const mode = (runEngine === toolEngine ? config.webSearchMode : undefined) ?? DEFAULT_WEB_SEARCH_MODE[runEngine] ?? null;
	if (noAllowedOverlap) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "domains_blocked_by_domain_policy",
					message: "allowed_domains must be within this gateway web search tool's allowed_domains",
					allowed_domains: config.webSearchAllowedDomains ?? [],
				}),
			},
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
			billableWebSearchRequests: 0,
		};
	}
	if (mode && isResearchMode(mode) && (allowedDomains.length > 0 || excludedDomains.length > 0)) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({ error: "domains_unsupported_for_research", mode, message: RESEARCH_DOMAINS_UNSUPPORTED }),
			},
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
			billableWebSearchRequests: 0,
		};
	}
	if (engine === "tinyfish") {
		const searchConfig = resolveTinyfishSearchConfig();
		if (!searchConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_not_configured",
						engine,
						message: "TinyFish Search is not configured",
					}),
				},
				webFetchRequests: 0,
				webSearchResults: 0,
				webSearchExtraResults: 0,
				billableWebSearchRequests: 0,
			};
		}

		const userLocation = args.user_location && typeof args.user_location === "object"
			? args.user_location as Record<string, unknown>
			: {};
		const location = toNonEmptyString(userLocation.country ?? userLocation.country_code);
		const language = toNonEmptyString(args.language ?? userLocation.language);
		const page = readTinyfishPage(args.page);
		const searchQuery = buildTinyfishSearchQuery(query, allowedDomains, excludedDomains);
		const requestUrl = new URL(searchConfig.baseUrl);
		requestUrl.searchParams.set("query", searchQuery);
		if (location) requestUrl.searchParams.set("location", location);
		if (language) requestUrl.searchParams.set("language", language);
		requestUrl.searchParams.set("page", String(page));

		try {
			const response = await fetchWithTimeout(requestUrl.toString(), {
				method: "GET",
				headers: {
					Accept: "application/json",
					"X-API-Key": searchConfig.apiKey,
				},
			});
			if (!response.ok) {
				const failureText = await response.text();
				return {
					toolResult: {
						toolCallId: call.id,
						isError: true,
						content: JSON.stringify({
							error: "search_request_failed",
							engine,
							status: response.status,
							message: failureText.slice(0, 1000),
						}),
					},
					webFetchRequests: 0,
					webSearchResults: 0,
					webSearchExtraResults: 0,
					billableWebSearchRequests: 0,
				};
			}

			const json = await response.json() as Record<string, any>;
			const rawResults = Array.isArray(json.results) ? json.results : [];
			const normalizedResults = rawResults.slice(0, maxResults).map((result: any) => {
				const snippet = toNonEmptyString(result?.snippet) ?? null;
				return {
					position: typeof result?.position === "number" ? result.position : null,
					site_name: toNonEmptyString(result?.site_name) ?? null,
					title: toNonEmptyString(result?.title) ?? null,
					url: toNonEmptyString(result?.url) ?? null,
					snippet,
					highlights: includeHighlights && snippet ? [snippet] : [],
					text: null,
				};
			});
			const webSearchResults = normalizedResults.length;
			return {
				toolResult: {
					toolCallId: call.id,
					content: JSON.stringify({
						provider: "tinyfish",
						engine,
						request_id: null,
						query,
						search_query: searchQuery,
						location,
						language,
						page,
						results: normalizedResults,
					}),
				},
				webFetchRequests: 0,
				webSearchResults,
				webSearchExtraResults: 0,
				billableWebSearchRequests: 0,
			};
		} catch (error) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_request_error",
						engine,
						message: error instanceof Error ? error.message : String(error),
					}),
				},
				webFetchRequests: 0,
				webSearchResults: 0,
				webSearchExtraResults: 0,
				billableWebSearchRequests: 0,
			};
		}
	}
	if (engine === "deepseek") {
		const searchConfig = resolveDeepSeekToolsConfig();
		if (!searchConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_not_configured",
						engine,
						message: "DeepSeek web search is not configured",
					}),
				},
				webFetchRequests: 0,
				webSearchResults: 0,
				webSearchExtraResults: 0,
				billableWebSearchRequests: 0,
			};
		}
		const userLocation = args.user_location && typeof args.user_location === "object"
			? args.user_location as Record<string, unknown>
			: {};
		const executed = await executeDeepSeekSearchToolCall({
			call,
			query,
			maxResults,
			includeText,
			includeHighlights,
			maxCharacters,
			allowedDomains,
			excludedDomains,
			language: toNonEmptyString(args.language ?? userLocation.language),
			searchConfig,
		});
		return {
			...executed,
			webFetchRequests: 0,
			...(executed.billableWebSearchRequests > 0 ? { charge: deepSeekToolCharge("search") } : {}),
		};
	}
	if (engine === "perplexity") {
		const searchConfig = resolvePerplexitySearchConfig();
		if (!searchConfig) return { toolResult: { toolCallId: call.id, isError: true, content: JSON.stringify({ error: "search_not_configured", engine }) }, webFetchRequests: 0, webSearchResults: 0, webSearchExtraResults: 0 };
		try {
			const country = args.user_location && typeof args.user_location === "object" ? toNonEmptyString((args.user_location as Record<string, unknown>).country) : null;
			const domainFilter = allowedDomains.length ? allowedDomains : excludedDomains.map((domain) => `-${domain}`);
			const perplexityMode = mode ?? "standard";
			const response = await fetchWithTimeout(`${searchConfig.baseUrl}/search`, { method: "POST", headers: { Authorization: `Bearer ${searchConfig.apiKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ query, max_results: Math.min(20, maxResults), search_context_size: searchContextSize, ...(perplexityMode === "fast" ? { search_type: "fast" } : {}), ...(domainFilter.length ? { search_domain_filter: domainFilter } : {}), ...(country ? { country: country.toUpperCase() } : {}) }) });
			if (!response.ok) return { toolResult: { toolCallId: call.id, isError: true, content: JSON.stringify({ error: "search_request_failed", status: response.status }) }, webFetchRequests: 0, webSearchResults: 0, webSearchExtraResults: 0 };
			const json = await response.json() as Record<string, any>;
			const results = (Array.isArray(json.results) ? json.results : []).slice(0, maxResults).map((result: any) => ({ title: toNonEmptyString(result.title), url: toNonEmptyString(result.url), snippet: toNonEmptyString(result.snippet), published_date: toNonEmptyString(result.date), last_updated: toNonEmptyString(result.last_updated) }));
			// Perplexity bills every successful request, empty results included.
			return { toolResult: { toolCallId: call.id, content: JSON.stringify({ provider: "perplexity", engine, mode: perplexityMode, request_id: toNonEmptyString(json.id), query, results }) }, webFetchRequests: 0, webSearchResults: results.length, webSearchExtraResults: Math.max(0, results.length - 10), charge: perplexitySearchCharge(perplexityMode) };
		} catch (error) {
			return { toolResult: { toolCallId: call.id, isError: true, content: JSON.stringify({ error: "search_request_error", message: error instanceof Error ? error.message : String(error) }) }, webFetchRequests: 0, webSearchResults: 0, webSearchExtraResults: 0 };
		}
	}

	if (engine === "parallel") {
		const parallelConfig = resolveParallelSearchConfig();
		if (!parallelConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_not_configured",
						engine: "parallel",
						message: "Parallel web search is not configured",
					}),
				},
				webFetchRequests: 0,
				webSearchResults: 0,
				webSearchExtraResults: 0,
			};
		}
		if (mode === "task-lite" || mode === "task-base") {
			return {
				...await executeParallelTaskToolCall({ call, query, mode, maxResults, searchConfig: parallelConfig, signal }),
				webFetchRequests: 0,
			};
		}
		const executed = await executeParallelSearchToolCall({
			call,
			query,
			mode: mode ?? "advanced",
			maxResults,
			searchContextSize,
			maxCharacters,
			allowedDomains,
			excludedDomains,
			userLocation: args.user_location,
			searchConfig: parallelConfig,
		});
		return {
			...executed,
			webFetchRequests: 0,
		};
	}

	if (engine === "firecrawl") {
		const firecrawlConfig = resolveFirecrawlSearchConfig();
		if (!firecrawlConfig) {
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_not_configured",
						engine: "firecrawl",
						message: "Firecrawl web search is not configured",
					}),
				},
				webFetchRequests: 0,
				webSearchResults: 0,
				webSearchExtraResults: 0,
			};
		}
		const executed = await executeFirecrawlSearchToolCall({
			call,
			query,
			maxResults,
			includeText,
			maxCharacters,
			allowedDomains,
			excludedDomains,
			userLocation: args.user_location,
			searchConfig: firecrawlConfig,
		});
		return {
			...executed,
			webFetchRequests: 0,
		};
	}

	const searchConfig = resolveExaSearchConfig();
	if (!searchConfig) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "search_not_configured",
					engine: "exa",
					message: "server-managed Exa web search is not configured",
				}),
			},
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}
	if (mode === "agent-minimal" || mode === "agent-low") {
		return {
			...await executeExaAgentToolCall({ call, query, mode, maxResults, searchConfig, signal }),
			webFetchRequests: 0,
		};
	}
	const exaMode = mode ?? "auto";
	const contents = buildExaContentsForSearch({ includeText, includeHighlights, searchContextSize, maxCharacters });
	const exaBody: Record<string, unknown> = {
		query,
		type: exaMode,
		numResults: maxResults,
		contents,
	};
	if (allowedDomains.length > 0) exaBody.includeDomains = allowedDomains;
	if (excludedDomains.length > 0) exaBody.excludeDomains = excludedDomains;
	// Exa localizes by a two-letter ISO country code (https://docs.exa.ai/reference/search).
	const exaCountry = extractCountryFromUserLocation(flattenUserLocationValue(args.user_location));
	if (exaCountry && /^[a-z]{2}$/i.test(exaCountry)) exaBody.userLocation = exaCountry.toUpperCase();

	try {
		const response = await fetchWithTimeout(`${searchConfig.baseUrl}/search`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": searchConfig.apiKey,
			},
			body: JSON.stringify(exaBody),
		}, { timeoutMs: exaMode.startsWith("deep") ? DEEP_SEARCH_TIMEOUT_MS : undefined });

		if (!response.ok) {
			const failureText = await response.text();
			return {
				toolResult: {
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "search_request_failed",
						status: response.status,
						message: failureText.slice(0, 1000),
					}),
				},
				webFetchRequests: 0,
				webSearchResults: 0,
				webSearchExtraResults: 0,
			};
		}

		const json = await response.json() as Record<string, any>;
		const results = Array.isArray(json.results) ? json.results : [];
		const normalizedResults = results.slice(0, maxResults).map((result) => ({
			title: toNonEmptyString(result?.title) ?? null,
			url: toNonEmptyString(result?.url) ?? null,
			published_date: toNonEmptyString(result?.publishedDate) ?? null,
			author: toNonEmptyString(result?.author) ?? null,
			highlights: Array.isArray(result?.highlights)
				? result.highlights.filter((entry: unknown) => typeof entry === "string")
				: [],
			text: includeText ? (toNonEmptyString(result?.text) ?? null) : null,
			summary: toNonEmptyString(result?.summary) ?? null,
		}));
		const webSearchResults = normalizedResults.length;
		// Deep search synthesizes an answer in `output.content`.
		const answer = toNonEmptyString(json.output?.content);

		return {
			toolResult: {
				toolCallId: call.id,
				content: JSON.stringify({
					provider: engine === "auto" ? "exa" : engine,
					engine: "exa",
					mode: exaMode,
					request_id: toNonEmptyString(json.requestId) ?? null,
					search_type: toNonEmptyString(json.searchType) ?? null,
					query,
					search_context_size: searchContextSize,
					allowed_domains: allowedDomains,
					excluded_domains: excludedDomains,
					...(answer ? { answer } : {}),
					results: normalizedResults,
				}),
			},
			webFetchRequests: 0,
			webSearchResults,
			webSearchExtraResults: Math.max(0, webSearchResults - 10),
			charge: exaSearchCharge({
				mode: exaMode,
				results: results.length,
				contentTypes: Object.keys(contents).length,
				costDollars: json.costDollars,
			}),
		};
	} catch (error) {
		return {
			toolResult: {
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "search_request_error",
					message: error instanceof Error ? error.message : String(error),
				}),
			},
			webFetchRequests: 0,
			webSearchResults: 0,
			webSearchExtraResults: 0,
		};
	}
}

export async function buildServerToolContinuation(
	irResponse: IRChatResponse,
	config: ServerToolConfig,
	options?: {
		executeAdvisor?: AdvisorExecutor;
		executeImageGeneration?: ImageGenerationExecutor;
		searchModels?: ModelSearchExecutor;
		remainingToolCalls?: number;
		/** False when the wallet cannot pay for paid managed tools (Exa, Parallel, Firecrawl, Perplexity). */
		paidToolsAllowed?: boolean;
		signal?: AbortSignal;
		onToolStart?: (call: IRToolCall) => void;
		onToolEnd?: (call: IRToolCall, result: IRToolResult | undefined) => void;
	},
) : Promise<ServerToolContinuation | null> {
	if (options?.signal?.aborted) return null;
	if (!config.enabled) return null;
	const firstChoice = Array.isArray(irResponse.choices) ? irResponse.choices[0] : null;
	if (!firstChoice) return null;
	const toolCalls = Array.isArray(firstChoice.message?.toolCalls)
		? firstChoice.message.toolCalls
		: [];
	if (toolCalls.length === 0) return null;

	const isServerToolCall = (call: IRToolCall) =>
		call?.name === DATETIME_SERVER_TOOL_FUNCTION_NAME ||
		call?.name === WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME ||
		call?.name === WEB_FETCH_SERVER_TOOL_FUNCTION_NAME ||
		call?.name === IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME ||
		call?.name === APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME ||
		call?.name === SUBAGENT_SERVER_TOOL_FUNCTION_NAME ||
		call?.name === FUSION_SERVER_TOOL_FUNCTION_NAME ||
		call?.name === SEARCH_MODELS_SERVER_TOOL_FUNCTION_NAME ||
		Boolean(config.advisors?.[call?.name]) ||
		isGatewayMcpToolCall(config.mcp, call?.name);
	const serverToolCalls = toolCalls.filter(isServerToolCall);
	if (serverToolCalls.length === 0) return null;

	const clientToolNames = new Set(config.clientToolFunctionNames ?? []);
	const clientToolCalls = toolCalls.filter(
		(call) => !isServerToolCall(call) && clientToolNames.has(call.name),
	);
	// If mixed with advertised client-managed function calls, skip server execution for this turn.
	if (clientToolCalls.length > 0) return null;
	// An MCP call that needs the caller's approval ends the turn: the response carries the
	// calls, and the next request approves or declines them (runApprovedGatewayMcpCalls).
	if (toolCalls.some((call) => gatewayMcpCallNeedsApproval(config.mcp, call?.name))) return null;
	if (
		typeof options?.remainingToolCalls === "number" &&
		serverToolCalls.length > Math.max(0, options.remainingToolCalls)
	) {
		return {
			assistantMessage: firstChoice.message,
			toolResults: [],
			serverToolCallCount: serverToolCalls.length,
			usage: {
				datetimeRequests: 0, webSearchRequests: 0, webSearchResults: 0,
				webSearchExtraResults: 0, webFetchRequests: 0, advisorRequests: 0,
				imageGenerationRequests: 0, applyPatchRequests: 0, subagentRequests: 0,
				fusionRequests: 0, searchModelsRequests: 0,
			},
			limitExceeded: true,
		};
	}

	const toolResults: IRToolResult[] = [];
	let advisorUsage: IRUsage | undefined;
	const imageGenerationPricing: ServerToolPricing[] = [];
	const searchCharges: SearchCharge[] = [];
	const usage: ServerToolExecutionMetrics = {
		datetimeRequests: 0,
		webSearchRequests: 0,
		webSearchResults: 0,
		webSearchExtraResults: 0,
		webFetchRequests: 0,
		advisorRequests: 0,
		imageGenerationRequests: 0,
		applyPatchRequests: 0,
		subagentRequests: 0,
		fusionRequests: 0,
		searchModelsRequests: 0,
	};
	const usageCounts = config.usageCounts ?? (config.usageCounts = {});
	// max_total_results covers the whole request, so earlier rounds' results count against it.
	let remainingSearchResults = Math.max(
		0,
		(config.webSearchMaxTotalResults ?? DEFAULT_WEB_SEARCH_MAX_TOTAL_RESULTS) - (config.webSearchResultsUsed ?? 0),
	);
	for (const call of toolCalls) {
		// Keep usage from tools that finished before cancellation. The caller still
		// needs to settle those costs, but must not start another tool.
		if (options?.signal?.aborted) break;
		const resultStartIndex = toolResults.length;
		options?.onToolStart?.(call);
		try {
		if (!isServerToolCall(call)) {
			toolResults.push({
				toolCallId: call.id,
				isError: true,
				content: JSON.stringify({
					error: "unsupported_server_tool_call",
					tool_name: call.name,
					message: `Tool "${call.name}" is not available to this request.`,
				}),
			});
			continue;
		}

		if (config.mcp && isGatewayMcpToolCall(config.mcp, call.name)) {
			const executed = await executeGatewayMcpToolCall(config.mcp, call);
			toolResults.push(executed.result);
			if (executed.counted) usage.mcpToolCalls = (usage.mcpToolCalls ?? 0) + 1;
			continue;
		}

		if (call.name === DATETIME_SERVER_TOOL_FUNCTION_NAME) {
			toolResults.push(
				executeDatetimeToolCall(
					{ id: call.id, arguments: call.arguments },
					config.datetimeDefaultTimezones,
				),
			);
			usage.datetimeRequests += 1;
			continue;
		}

		if (call.name === WEB_SEARCH_SERVER_TOOL_FUNCTION_NAME) {
			const used = (usageCounts[call.name] ?? 0) + 1;
			usageCounts[call.name] = used;
			if (config.webSearchMaxUses && used > config.webSearchMaxUses) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "web_search_max_uses_exceeded" }) });
				continue;
			}
			const executed = await executeWebSearchToolCall(
				{ id: call.id, arguments: call.arguments },
				config,
				remainingSearchResults,
				options?.paidToolsAllowed !== false,
				options?.signal,
			);
			toolResults.push(executed.toolResult);
			const webSearchRequestsBefore = usage.webSearchRequests;
			const extraResultsBefore = usage.webSearchExtraResults;
			usage.webSearchRequests += 1;
			// A search priced per call is charged at its provider's cost (searchCharges) and
			// stays off the flat meters.
			const charge = executed.toolResult.isError ? undefined : executed.charge;
			if (charge) searchCharges.push(charge);
			// A search that failed or never reached a provider costs Phaseo nothing.
			const billableSearches = executed.toolResult.isError || charge ? 0 : executed.billableWebSearchRequests;
			if (typeof billableSearches === "number") {
				usage.billableWebSearchRequests =
					(usage.billableWebSearchRequests ?? webSearchRequestsBefore) + Math.max(0, billableSearches);
			} else if (usage.billableWebSearchRequests !== undefined) {
				usage.billableWebSearchRequests += 1;
			}
			usage.webSearchResults += Math.max(0, executed.webSearchResults);
			usage.webSearchExtraResults += Math.max(0, executed.webSearchExtraResults);
			if (charge) {
				usage.billableWebSearchExtraResults = usage.billableWebSearchExtraResults ?? extraResultsBefore;
			} else if (usage.billableWebSearchExtraResults !== undefined) {
				usage.billableWebSearchExtraResults += Math.max(0, executed.webSearchExtraResults);
			}
			usage.webFetchRequests += Math.max(0, executed.webFetchRequests);
			remainingSearchResults = Math.max(0, remainingSearchResults - Math.max(0, executed.webSearchResults));
			config.webSearchResultsUsed = (config.webSearchResultsUsed ?? 0) + Math.max(0, executed.webSearchResults);
			continue;
		}

		if (call.name === WEB_FETCH_SERVER_TOOL_FUNCTION_NAME) {
			const used = (usageCounts[call.name] ?? 0) + 1;
			usageCounts[call.name] = used;
			if (config.webFetchMaxUses && used > config.webFetchMaxUses) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "web_fetch_max_uses_exceeded" }) });
				continue;
			}
			const executed = await executeWebFetchToolCall(
				{ id: call.id, arguments: call.arguments },
				config,
				options?.paidToolsAllowed !== false,
			);
			toolResults.push(executed.toolResult);
			const webFetchRequestsBefore = usage.webFetchRequests;
			usage.webFetchRequests += Math.max(0, executed.webFetchRequests);
			const fetchCharge = executed.toolResult.isError ? undefined : executed.charge;
			if (fetchCharge) searchCharges.push(fetchCharge);
			const billableFetches = fetchCharge ? 0 : executed.billableWebFetchRequests;
			if (typeof billableFetches === "number") {
				usage.billableWebFetchRequests =
					(usage.billableWebFetchRequests ?? webFetchRequestsBefore) + Math.max(0, billableFetches);
			} else if (usage.billableWebFetchRequests !== undefined) {
				usage.billableWebFetchRequests += Math.max(0, executed.webFetchRequests);
			}
			continue;
		}

		if (call.name === IMAGE_GENERATION_SERVER_TOOL_FUNCTION_NAME) {
			const args = parseJsonObject(call.arguments);
			const prompt = toNonEmptyString(args.prompt) ?? toNonEmptyString(args.description);
			const model =
				toNonEmptyString(config.imageGeneration?.model) ??
				toNonEmptyString(args.model) ??
				DEFAULT_IMAGE_GENERATION_MODEL;
			if (!prompt) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "image_generation_invalid_request",
						message: "Image generation requires a prompt.",
					}),
				});
				continue;
			}
			if (!options?.executeImageGeneration) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "image_generation_executor_unavailable",
						message: "Image generation execution is not available in this runtime.",
					}),
				});
				continue;
			}
			const imageResult = await options.executeImageGeneration({
				model,
				prompt,
				quality: toNonEmptyString(args.quality) ?? config.imageGeneration?.quality,
				size: toNonEmptyString(args.size) ?? config.imageGeneration?.size,
				aspectRatio: toNonEmptyString(args.aspect_ratio) ?? config.imageGeneration?.aspectRatio,
				background: toNonEmptyString(args.background) ?? config.imageGeneration?.background,
				// Settings chosen in Chat (the tool definition) win over the model's guesses for the
				// options that change what comes back; the model fills in only what is unset.
				outputFormat: config.imageGeneration?.outputFormat ?? toNonEmptyString(args.output_format) ?? undefined,
				outputCompression:
					typeof args.output_compression === "number" && Number.isFinite(args.output_compression)
						? Math.max(0, Math.min(100, args.output_compression))
						: config.imageGeneration?.outputCompression,
				moderation: toNonEmptyString(args.moderation) ?? config.imageGeneration?.moderation,
				complexity: config.imageGeneration?.complexity ?? toNonEmptyString(args.complexity) ?? undefined,
				frameCount: config.imageGeneration?.frameCount ?? positiveInteger(args.frame_count) ?? undefined,
				frameDurationMs: config.imageGeneration?.frameDurationMs ?? positiveInteger(args.frame_duration_ms) ?? undefined,
				svgModel: config.imageGeneration?.svgModel ?? svgAuthorModel(args) ?? undefined,
			});
			if (imageResult.ok === false) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						status: "error",
						error: "image_generation_failed",
						message: imageResult.message,
					}),
				});
				continue;
			}
			usage.imageGenerationRequests += 1;
			// The model only needs to know the image exists; the image itself (often megabytes of
			// base64) would fill its context and bill it as input. The client gets the full output.
			toolResults.push({
				toolCallId: call.id,
				content: JSON.stringify({
					status: "ok",
					model: imageResult.model,
					...(imageResult.mimeType ? { mime_type: imageResult.mimeType } : {}),
					...(imageResult.imageUrl ? { imageUrl: imageResult.imageUrl } : {}),
					note: "The image was generated and is shown to the user. Do not repeat or describe its data.",
				}),
				clientOutput: JSON.stringify({
					status: "ok",
					model: imageResult.model,
					...(imageResult.imageUrl ? { imageUrl: imageResult.imageUrl } : {}),
					...(imageResult.b64Json ? { b64_json: imageResult.b64Json } : {}),
					...(imageResult.mimeType ? { mime_type: imageResult.mimeType } : {}),
				}),
			});
			if (imageResult.pricing) imageGenerationPricing.push(imageResult.pricing);
			continue;
		}

		if (call.name === APPLY_PATCH_SERVER_TOOL_FUNCTION_NAME) {
			const operation = normalizeApplyPatchOperation(parseJsonObject(call.arguments));
			usage.applyPatchRequests += 1;
			if ("error" in operation) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						status: "error",
						error: "apply_patch_invalid_operation",
						message: operation.error,
					}),
				});
				continue;
			}
			toolResults.push({
				toolCallId: call.id,
				content: JSON.stringify({
					status: "completed",
					operation,
					message: "Patch operation validated. The client must apply or reject this patch and report the result.",
				}),
			});
			continue;
		}

		if (call.name === SEARCH_MODELS_SERVER_TOOL_FUNCTION_NAME) {
			usage.searchModelsRequests += 1;
			if (!options?.searchModels) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "model_search_unavailable" }) });
				continue;
			}
			const result = await options.searchModels({ ...parseJsonObject(call.arguments), maxResults: config.searchModelsMaxResults ?? 5 });
			toolResults.push({ toolCallId: call.id, content: JSON.stringify(result) });
			continue;
		}

		if (call.name === SUBAGENT_SERVER_TOOL_FUNCTION_NAME && config.subagent) {
			const used = (usageCounts[call.name] ?? 0) + 1;
			usageCounts[call.name] = used;
			if (used > config.subagent.maxUses) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "subagent_max_uses_exceeded" }) });
				continue;
			}
			usage.subagentRequests += 1;
			const args = parseJsonObject(call.arguments);
			const prompt = toNonEmptyString(args.task_description) ?? toNonEmptyString(args.task) ?? toNonEmptyString(args.prompt) ?? toNonEmptyString(args.input);
			if (!prompt || !options?.executeAdvisor) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "subagent_invalid_request" }) });
				continue;
			}
			const result = await options.executeAdvisor({
				model: config.subagent.model ?? config.defaultAdvisorModel ?? "openai/gpt-5-nano",
				prompt,
				maxTokens: config.subagent.maxTokens,
				instructions: config.subagent.instructions,
				forwardTranscript: false,
				reasoning: config.subagent.reasoning,
				temperature: config.subagent.temperature,
			});
			if (result.ok) {
				toolResults.push({ toolCallId: call.id, content: JSON.stringify({ status: "ok", model: config.subagent.model, outcome: result.content }) });
				advisorUsage = mergeIRUsageTotals(advisorUsage, result.usage);
			} else {
				const message = "message" in result ? result.message : "Subagent request failed.";
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "subagent_request_failed", message }) });
			}
			continue;
		}

		if (call.name === FUSION_SERVER_TOOL_FUNCTION_NAME && config.fusion) {
			const used = (usageCounts[call.name] ?? 0) + 1;
			usageCounts[call.name] = used;
			if (used > config.fusion.maxUses) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "fusion_max_uses_exceeded" }) });
				continue;
			}
			usage.fusionRequests += 1;
			const prompt = toNonEmptyString(parseJsonObject(call.arguments).prompt);
			if (!prompt || !options?.executeAdvisor) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "fusion_invalid_request" }) });
				continue;
			}
			const panel = await Promise.all(config.fusion.analysisModels.map(async (model) => ({ model, result: await options.executeAdvisor!({ model, prompt, maxTokens: config.fusion!.maxTokens, instructions: config.fusion!.instructions, forwardTranscript: false }) })));
			for (const item of panel) if (item.result.ok) advisorUsage = mergeIRUsageTotals(advisorUsage, item.result.usage);
			const successfulPanel = panel.filter((item): item is {
				model: string;
				result: Extract<AdvisorExecutionResult, { ok: true }>;
			} => item.result.ok);
			if (successfulPanel.length === 0) {
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "fusion_panel_failed", message: "All Fusion analysis models failed." }) });
				continue;
			}
			const findings = successfulPanel.map((item) => `${item.model}: ${item.result.content}`).join("\n\n");
			const analyst = await options.executeAdvisor({ model: config.fusion.analystModel, prompt: `Synthesize these independent findings for the calling model:\n\n${findings}`, maxTokens: config.fusion.maxTokens, instructions: config.fusion.instructions, forwardTranscript: false });
			if (analyst.ok) {
				advisorUsage = mergeIRUsageTotals(advisorUsage, analyst.usage);
				toolResults.push({ toolCallId: call.id, content: JSON.stringify({ status: "ok", analyses: successfulPanel.length, analysis: analyst.content }) });
			} else {
				const message = "message" in analyst ? analyst.message : "Fusion analyst request failed.";
				toolResults.push({ toolCallId: call.id, isError: true, content: JSON.stringify({ error: "fusion_request_failed", message }) });
			}
			continue;
		}

		const advisorConfig = config.advisors?.[call.name];
		if (advisorConfig) {
			const used = (usageCounts[advisorConfig.functionName] ?? 0) + 1;
			usageCounts[advisorConfig.functionName] = used;
			if (used > advisorConfig.maxUses) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "advisor_max_uses_exceeded",
						message: `Advisor max_uses exceeded (${advisorConfig.maxUses}).`,
					}),
				});
				continue;
			}
			const args = parseJsonObject(call.arguments);
			const prompt =
				toNonEmptyString(args.prompt) ??
				(advisorConfig.forwardTranscript
					? "Review the forwarded conversation and provide concise advice for the calling model."
					: null);
			const advisorModel =
				toNonEmptyString(advisorConfig.model) ??
				toNonEmptyString(args.model) ??
				toNonEmptyString(config.defaultAdvisorModel);
			if (!prompt || !advisorModel) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "advisor_invalid_request",
						message: "Advisor requires a prompt and advisor model.",
					}),
				});
				continue;
			}
			if (!options?.executeAdvisor) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "advisor_executor_unavailable",
						message: "Advisor execution is not available in this runtime.",
					}),
				});
				continue;
			}
			usage.advisorRequests += 1;
			const advisorResult = await options.executeAdvisor({
				model: advisorModel,
				prompt,
				maxTokens: advisorConfig.maxTokens,
				instructions: advisorConfig.instructions,
				forwardTranscript: advisorConfig.forwardTranscript,
				reasoning: advisorConfig.reasoning,
				temperature: advisorConfig.temperature,
			});
			if (advisorResult.ok === false) {
				toolResults.push({
					toolCallId: call.id,
					isError: true,
					content: JSON.stringify({
						error: "advisor_request_failed",
						message: advisorResult.message,
					}),
				});
				continue;
			}
			advisorUsage = mergeIRUsageTotals(advisorUsage, advisorResult.usage);
			toolResults.push({
				toolCallId: call.id,
				content: JSON.stringify({
					status: "ok",
					...(advisorConfig.name ? { name: advisorConfig.name } : {}),
					model: advisorModel,
					advice: advisorResult.content,
				}),
			});
		}
		} finally {
			options?.onToolEnd?.(call, toolResults.slice(resultStartIndex).find((result) => result.toolCallId === call.id));
		}
	}

	const searchPricing = searchChargesToPricing(searchCharges);
	return {
		assistantMessage: {
			role: "assistant",
			content: Array.isArray(firstChoice.message.content)
				? firstChoice.message.content
				: [],
			toolCalls: toolCalls.map((call) => ({
				id: call.id,
				name: call.name,
				arguments: call.arguments,
			})),
			...(firstChoice.message.phase !== undefined
				? { phase: firstChoice.message.phase }
				: {}),
			// Keeps the next round on the same effort plan, so its cached prefix holds.
			...(firstChoice.message.effortRecord ? { effortRecord: firstChoice.message.effortRecord } : {}),
		},
		toolResults,
		serverToolCallCount: serverToolCalls.length,
		usage,
		advisorUsage,
		...(imageGenerationPricing.length > 0 ? { imageGenerationPricing } : {}),
		...(searchPricing ? { searchPricing } : {}),
	};
}

function sumMaybe(left?: number, right?: number): number | undefined {
	if (left == null && right == null) return undefined;
	return (left ?? 0) + (right ?? 0);
}

/**
 * Both turns come from the same provider, so a cache-semantics flag set on one turn applies to the
 * other when that turn reported no cache counts. Only a real conflict leaves it unknown.
 */
function mergeSubsetFlag(left?: boolean, right?: boolean): boolean | undefined {
	if (typeof left !== "boolean") return typeof right === "boolean" ? right : undefined;
	if (typeof right !== "boolean") return left;
	return left === right ? left : undefined;
}

export function mergeIRUsageTotals(base?: IRUsage, incoming?: IRUsage): IRUsage | undefined {
	if (!base && !incoming) return undefined;
	if (!base) return incoming ? { ...incoming } : undefined;
	if (!incoming) return { ...base };

	const mergedExt = {
		inputImageTokens: sumMaybe(base._ext?.inputImageTokens, incoming._ext?.inputImageTokens),
		inputAudioTokens: sumMaybe(base._ext?.inputAudioTokens, incoming._ext?.inputAudioTokens),
		inputVideoTokens: sumMaybe(base._ext?.inputVideoTokens, incoming._ext?.inputVideoTokens),
		outputImageTokens: sumMaybe(base._ext?.outputImageTokens, incoming._ext?.outputImageTokens),
		outputAudioTokens: sumMaybe(base._ext?.outputAudioTokens, incoming._ext?.outputAudioTokens),
		outputVideoTokens: sumMaybe(base._ext?.outputVideoTokens, incoming._ext?.outputVideoTokens),
		cachedWriteTokens: sumMaybe(base._ext?.cachedWriteTokens, incoming._ext?.cachedWriteTokens),
		cachedWriteTokens5m: sumMaybe(base._ext?.cachedWriteTokens5m, incoming._ext?.cachedWriteTokens5m),
		cachedWriteTokens1h: sumMaybe(base._ext?.cachedWriteTokens1h, incoming._ext?.cachedWriteTokens1h),
		cachedWriteTokens30m: sumMaybe(base._ext?.cachedWriteTokens30m, incoming._ext?.cachedWriteTokens30m),
		cachedWriteTokens12h: sumMaybe(base._ext?.cachedWriteTokens12h, incoming._ext?.cachedWriteTokens12h),
	};
	const writeSubset = mergeSubsetFlag(base.cachedWriteTokensAreSubsetOfInput, incoming.cachedWriteTokensAreSubsetOfInput);

	return {
		inputTokens: (base.inputTokens ?? 0) + (incoming.inputTokens ?? 0),
		outputTokens: (base.outputTokens ?? 0) + (incoming.outputTokens ?? 0),
		totalTokens: (base.totalTokens ?? 0) + (incoming.totalTokens ?? 0),
		cachedInputTokens: sumMaybe(base.cachedInputTokens, incoming.cachedInputTokens),
		cachedReadTokensAreSubsetOfInput: mergeSubsetFlag(base.cachedReadTokensAreSubsetOfInput, incoming.cachedReadTokensAreSubsetOfInput),
		...(typeof writeSubset === "boolean" ? { cachedWriteTokensAreSubsetOfInput: writeSubset } : {}),
		reasoningTokens: sumMaybe(base.reasoningTokens, incoming.reasoningTokens),
		_ext: Object.values(mergedExt).some((value) => value != null)
			? {
				...mergedExt,
				serverToolUse: {
					datetime_requests:
						(base._ext?.serverToolUse?.datetime_requests ?? 0) +
						(incoming._ext?.serverToolUse?.datetime_requests ?? 0),
					web_search_requests:
						(base._ext?.serverToolUse?.web_search_requests ?? 0) +
						(incoming._ext?.serverToolUse?.web_search_requests ?? 0),
					web_search_results:
						(base._ext?.serverToolUse?.web_search_results ?? 0) +
						(incoming._ext?.serverToolUse?.web_search_results ?? 0),
					web_search_extra_results:
						(base._ext?.serverToolUse?.web_search_extra_results ?? 0) +
						(incoming._ext?.serverToolUse?.web_search_extra_results ?? 0),
					web_fetch_requests:
						(base._ext?.serverToolUse?.web_fetch_requests ?? 0) +
						(incoming._ext?.serverToolUse?.web_fetch_requests ?? 0),
					advisor_requests:
						(base._ext?.serverToolUse?.advisor_requests ?? 0) +
						(incoming._ext?.serverToolUse?.advisor_requests ?? 0),
					image_generation_requests:
						(base._ext?.serverToolUse?.image_generation_requests ?? 0) +
						(incoming._ext?.serverToolUse?.image_generation_requests ?? 0),
					apply_patch_requests:
						(base._ext?.serverToolUse?.apply_patch_requests ?? 0) +
						(incoming._ext?.serverToolUse?.apply_patch_requests ?? 0),
					subagent_requests: (base._ext?.serverToolUse?.subagent_requests ?? 0) + (incoming._ext?.serverToolUse?.subagent_requests ?? 0),
					fusion_requests: (base._ext?.serverToolUse?.fusion_requests ?? 0) + (incoming._ext?.serverToolUse?.fusion_requests ?? 0),
					search_models_requests: (base._ext?.serverToolUse?.search_models_requests ?? 0) + (incoming._ext?.serverToolUse?.search_models_requests ?? 0),
				},
			}
			: {
				serverToolUse: {
					datetime_requests:
						(base._ext?.serverToolUse?.datetime_requests ?? 0) +
						(incoming._ext?.serverToolUse?.datetime_requests ?? 0),
					web_search_requests:
						(base._ext?.serverToolUse?.web_search_requests ?? 0) +
						(incoming._ext?.serverToolUse?.web_search_requests ?? 0),
					web_search_results:
						(base._ext?.serverToolUse?.web_search_results ?? 0) +
						(incoming._ext?.serverToolUse?.web_search_results ?? 0),
					web_search_extra_results:
						(base._ext?.serverToolUse?.web_search_extra_results ?? 0) +
						(incoming._ext?.serverToolUse?.web_search_extra_results ?? 0),
					web_fetch_requests:
						(base._ext?.serverToolUse?.web_fetch_requests ?? 0) +
						(incoming._ext?.serverToolUse?.web_fetch_requests ?? 0),
					advisor_requests:
						(base._ext?.serverToolUse?.advisor_requests ?? 0) +
						(incoming._ext?.serverToolUse?.advisor_requests ?? 0),
					image_generation_requests:
						(base._ext?.serverToolUse?.image_generation_requests ?? 0) +
						(incoming._ext?.serverToolUse?.image_generation_requests ?? 0),
					apply_patch_requests:
						(base._ext?.serverToolUse?.apply_patch_requests ?? 0) +
						(incoming._ext?.serverToolUse?.apply_patch_requests ?? 0),
					subagent_requests: (base._ext?.serverToolUse?.subagent_requests ?? 0) + (incoming._ext?.serverToolUse?.subagent_requests ?? 0),
					fusion_requests: (base._ext?.serverToolUse?.fusion_requests ?? 0) + (incoming._ext?.serverToolUse?.fusion_requests ?? 0),
					search_models_requests: (base._ext?.serverToolUse?.search_models_requests ?? 0) + (incoming._ext?.serverToolUse?.search_models_requests ?? 0),
				},
			},
	};
}

export function attachServerToolUsage(
	usage: IRUsage | undefined,
	args: ServerToolExecutionMetrics,
): IRUsage | undefined {
	if (
		!usage &&
		args.datetimeRequests <= 0 &&
		args.webSearchRequests <= 0 &&
		args.webSearchResults <= 0 &&
		args.webSearchExtraResults <= 0 &&
		args.webFetchRequests <= 0 &&
		args.advisorRequests <= 0 &&
		args.imageGenerationRequests <= 0 &&
		args.applyPatchRequests <= 0 && args.subagentRequests <= 0 && args.fusionRequests <= 0 && args.searchModelsRequests <= 0 &&
		(args.mcpToolCalls ?? 0) <= 0
	) return usage;
	const baseUsage: IRUsage = usage
		? { ...usage, _ext: usage._ext ? { ...usage._ext } : undefined }
		: {
			inputTokens: 0,
			outputTokens: 0,
			totalTokens: 0,
		};
	const existing = baseUsage._ext?.serverToolUse;
	baseUsage._ext = {
		...(baseUsage._ext ?? {}),
		serverToolUse: {
			...(existing ?? {}),
			datetime_requests: (existing?.datetime_requests ?? 0) + Math.max(0, args.datetimeRequests),
			web_search_requests: (existing?.web_search_requests ?? 0) + Math.max(0, args.webSearchRequests),
			web_search_results: (existing?.web_search_results ?? 0) + Math.max(0, args.webSearchResults),
			web_search_extra_results:
				(existing?.web_search_extra_results ?? 0) + Math.max(0, args.webSearchExtraResults),
			web_fetch_requests: (existing?.web_fetch_requests ?? 0) + Math.max(0, args.webFetchRequests),
			advisor_requests: (existing?.advisor_requests ?? 0) + Math.max(0, args.advisorRequests),
			image_generation_requests:
				(existing?.image_generation_requests ?? 0) + Math.max(0, args.imageGenerationRequests),
			apply_patch_requests:
				(existing?.apply_patch_requests ?? 0) + Math.max(0, args.applyPatchRequests),
			subagent_requests: (existing?.subagent_requests ?? 0) + Math.max(0, args.subagentRequests),
			fusion_requests: (existing?.fusion_requests ?? 0) + Math.max(0, args.fusionRequests),
			search_models_requests: (existing?.search_models_requests ?? 0) + Math.max(0, args.searchModelsRequests),
			...((args.mcpToolCalls ?? 0) > 0 || existing?.mcp_tool_calls !== undefined
				? { mcp_tool_calls: (existing?.mcp_tool_calls ?? 0) + Math.max(0, args.mcpToolCalls ?? 0) }
				: {}),
		},
	};
	return baseUsage;
}

export function attachServerToolUsageToRawUsage(
	usage: Record<string, any> | undefined,
	args: ServerToolExecutionMetrics,
): Record<string, any> | undefined {
	if (
		!usage &&
		args.datetimeRequests <= 0 &&
		args.webSearchRequests <= 0 &&
		args.webSearchResults <= 0 &&
		args.webSearchExtraResults <= 0 &&
		args.webFetchRequests <= 0 &&
		args.advisorRequests <= 0 &&
		args.imageGenerationRequests <= 0 &&
		args.applyPatchRequests <= 0 && args.subagentRequests <= 0 && args.fusionRequests <= 0 && args.searchModelsRequests <= 0 &&
		(args.mcpToolCalls ?? 0) <= 0
	) return usage;
	const base = { ...(usage ?? {}) };
	const existing = base?.server_tool_use ?? {};
	base.server_tool_use = {
		...existing,
		datetime_requests:
			(Number(existing?.datetime_requests ?? 0) || 0) + Math.max(0, args.datetimeRequests),
		web_search_requests:
			(Number(existing?.web_search_requests ?? 0) || 0) + Math.max(0, args.webSearchRequests),
		web_search_results:
			(Number(existing?.web_search_results ?? 0) || 0) + Math.max(0, args.webSearchResults),
		web_search_extra_results:
			(Number(existing?.web_search_extra_results ?? 0) || 0) + Math.max(0, args.webSearchExtraResults),
		web_fetch_requests:
			(Number(existing?.web_fetch_requests ?? 0) || 0) + Math.max(0, args.webFetchRequests),
		advisor_requests:
			(Number(existing?.advisor_requests ?? 0) || 0) + Math.max(0, args.advisorRequests),
		image_generation_requests:
			(Number(existing?.image_generation_requests ?? 0) || 0) + Math.max(0, args.imageGenerationRequests),
		apply_patch_requests:
			(Number(existing?.apply_patch_requests ?? 0) || 0) + Math.max(0, args.applyPatchRequests),
		subagent_requests: (Number(existing?.subagent_requests ?? 0) || 0) + Math.max(0, args.subagentRequests),
		fusion_requests: (Number(existing?.fusion_requests ?? 0) || 0) + Math.max(0, args.fusionRequests),
		search_models_requests: (Number(existing?.search_models_requests ?? 0) || 0) + Math.max(0, args.searchModelsRequests),
		// Counted, not priced: MCP tool calls are free for now, so there is no flat meter.
		...((args.mcpToolCalls ?? 0) > 0 || existing?.mcp_tool_calls !== undefined
			? { mcp_tool_calls: (Number(existing?.mcp_tool_calls ?? 0) || 0) + Math.max(0, args.mcpToolCalls ?? 0) }
			: {}),
	};
	base.server_tool_web_search_requests =
		(Number(base.server_tool_web_search_requests ?? 0) || 0) + Math.max(0, args.billableWebSearchRequests ?? args.webSearchRequests);
	base.server_tool_web_search_extra_results =
		(Number(base.server_tool_web_search_extra_results ?? 0) || 0) + Math.max(0, args.billableWebSearchExtraResults ?? args.webSearchExtraResults);
	base.server_tool_web_fetch_requests =
		(Number(base.server_tool_web_fetch_requests ?? 0) || 0) + Math.max(0, args.billableWebFetchRequests ?? args.webFetchRequests);
	base.server_tool_advisor_requests =
		(Number(base.server_tool_advisor_requests ?? 0) || 0) + Math.max(0, args.advisorRequests);
	base.server_tool_image_generation_requests =
		(Number(base.server_tool_image_generation_requests ?? 0) || 0) + Math.max(0, args.imageGenerationRequests);
	base.server_tool_apply_patch_requests =
		(Number(base.server_tool_apply_patch_requests ?? 0) || 0) + Math.max(0, args.applyPatchRequests);
	base.server_tool_subagent_requests = (Number(base.server_tool_subagent_requests ?? 0) || 0) + Math.max(0, args.subagentRequests);
	base.server_tool_fusion_requests = (Number(base.server_tool_fusion_requests ?? 0) || 0) + Math.max(0, args.fusionRequests);
	base.server_tool_search_models_requests = (Number(base.server_tool_search_models_requests ?? 0) || 0) + Math.max(0, args.searchModelsRequests);
	return base;
}

import {
	buildSyntheticServerToolStream,
	consumeTextProtocolStreamToIR,
} from "./server-tools.stream";

export {
	buildSyntheticServerToolStream,
	consumeTextProtocolStreamToIR,
};
