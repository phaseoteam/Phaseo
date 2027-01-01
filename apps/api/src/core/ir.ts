// Purpose: Core gateway primitives.
// Why: Shared types/schemas/utilities used across modules.
// How: Exposes reusable building blocks for the gateway.

// Intermediate Representation (IR) types for the Phaseo Gateway
// This IR provides a protocol-agnostic format for chat completions that can:
// 1. Represent OpenAI Chat Completions, OpenAI Responses API, and Anthropic Messages
// 2. Handle tool calling across all three protocols
// 3. Support multimodal content (text, images, audio, video)
// 4. Support reasoning/thinking (MiniMax-style interleaved thinking)

import type { BackgroundOptions } from "./background-windows";

// ============================================================================
// CONTENT PRIMITIVES
// ============================================================================

/**
 * Content parts represent different types of media in messages
 *
 * Image parts can be used for both:
 * - Input images (user messages) - typically from URLs or base64
 * - Output images (assistant messages) - from models like Google Nano Banana (gemini-2.5-flash-image)
 *   that generate images alongside text in text.generate responses
 */
export type IRContentPart =
	| { type: "text"; text: string; cacheControl?: IRCacheControl; annotations?: any[] }
	| {
		type: "reasoning_text";
		text: string;
		thoughtSignature?: string; // Encrypted state for multi-turn conversations
		summary?: string; // Abbreviated thought (Gemini 2.5+)
		// Provider reasoning state for round trips (see core/reasoning-state.ts).
		// `reasoningFormat` names the family that issued `thoughtSignature`,
		// `redactedData` or `encryptedContent`; state without it is never replayed.
		reasoningFormat?: string;
		reasoningModel?: string;
		reasoningProvider?: string;
		redactedData?: string; // Anthropic redacted_thinking `data`
		encryptedContent?: string; // OpenAI, Azure or xAI `encrypted_content`
		reasoningId?: string; // Upstream reasoning item id (OpenAI `rs_...`)
		beforeToolCallId?: string; // Generated after an earlier tool call, immediately before this one
		// A Gemini signature that came on the text part just before this one (a final
		// answer carries it there); it goes back on that text part, not as a thought.
		signsText?: boolean;
	}
	| {
		type: "image";
		// "id" is an uploaded file: an OpenAI Responses `input_image` `file_id`
		// or an Anthropic Files API `file_id`. Only the provider that issued it
		// can resolve it.
		source: "url" | "data" | "id";
		data: string; // URL, base64 or file id
		mimeType?: string;
		detail?: "auto" | "low" | "high" | "original"; // OpenAI detail level
		cacheControl?: IRCacheControl;
		// Optional signature for preserving reasoning context across turns (Google Nano Banana)
		thoughtSignature?: string;
	}
	| {
		type: "audio";
		source: "url" | "data";
		data: string; // URL or base64
		format?: "wav" | "mp3" | "flac" | "m4a" | "ogg" | "pcm16" | "pcm24";
		cacheControl?: IRCacheControl;
		// OpenAI Chat audio output (`message.audio`): the id a later turn can reference,
		// when it expires, and the spoken words.
		audioId?: string;
		expiresAt?: number;
		transcript?: string;
		// Preserve Responses-specific audio fields when routing back to OpenAI.
		responsesBlock?: Record<string, any>;
	}
	| {
		type: "video";
		source: "url";
		url: string;
	}
	| {
		// OpenAI Responses audio and video references have provider-specific
		// fields that cannot be represented by the generic media parts.
		type: "responses_media";
		modality: "audio" | "video";
		block: Record<string, any>;
	}
	| {
		// A document or other file input: an OpenAI Chat `file` part or a
		// Responses `input_file` part, or an Anthropic `document` block.
		// Executors map it to the provider's own file block.
		type: "file";
		source: "data" | "url" | "id";
		data: string; // base64 (no data: prefix), URL, or provider file id
		mimeType?: string;
		filename?: string;
		cacheControl?: IRCacheControl;
		// The Anthropic `document` block the file was decoded from. Claude
		// routes send it unchanged so its citations, context and title
		// survive; other providers get the file in their own shape.
		nativeBlock?: Record<string, any>;
	}
	| {
		type: "provider_block";
		block: Record<string, any>;
	}
	| {
		// An OpenAI Responses input item the IR has no shape for (shell_call,
		// computer_call_output, mcp_*, compaction, item_reference, hosted
		// *_call items, ...), kept verbatim. The decoder gives each one its own
		// message so its position in the conversation survives. Only OpenAI's
		// Responses executor sends it; the execute stage removes it for every
		// other provider and reports the removal (pipeline/execute/responsesItems.ts).
		type: "responses_item";
		item: Record<string, any>;
	};

// ============================================================================
// TOOL CALLING
// ============================================================================

/**
 * Tool definition (function schema)
 * Compatible with OpenAI tools[] and Anthropic tools[]
 */
export type IRTool = {
	name: string;
	type?: string; // Provider-native tool type (for example web_search_preview)
	description?: string;
	parameters: Record<string, any>; // JSON Schema
	strict?: boolean; // OpenAI/xAI function-schema strictness
	async?: boolean; // OpenAI Responses async function/custom tool execution
	cacheControl?: IRCacheControl;
	raw?: Record<string, any>; // Original provider-native tool payload for passthrough
};

/**
 * Tool call from assistant (request to execute a tool)
 * Maps from:
 * - OpenAI: message.tool_calls[]
 * - OpenAI Responses: function_call output item
 * - Anthropic: content block with type="tool_use"
 */
export type IRToolCall = {
	id: string; // Unique identifier for this tool call
	name: string; // Function name
	arguments: string; // JSON string of arguments
	type?: "function" | "custom";
	thoughtSignature?: string; // Gemini signature returned on a functionCall part
	thoughtSignatureModel?: string; // Gemini model that issued thoughtSignature, when known
};

/**
 * Tool result from user (response after executing a tool)
 * Maps from:
 * - OpenAI: message with role="tool"
 * - OpenAI Responses: function_call_output input item
 * - Anthropic: content block with type="tool_result"
 */
export type IRToolResult = {
	toolCallId: string; // References IRToolCall.id
	content: string; // Result text (text parts joined when the client sent content parts)
	// The client's content parts, when it sent an array. Encoders send these
	// where the upstream accepts structured tool results, and `content` elsewhere.
	parts?: IRContentPart[];
	isError?: boolean; // Optional error flag
	cacheControl?: IRCacheControl;
	type?: "function" | "custom";
	// A server tool's full output for the client when the model gets a shorter `content`
	// (an image tool's image goes to the client, not back into the model's context).
	clientOutput?: string;
};

// ============================================================================
// MESSAGES
// ============================================================================

/**
 * Unified message format that can represent messages from all protocols
 */
/** Claude `output_config.effort` levels. */
export type IRClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * The effort a Claude assistant turn ran at, and the top-level effort the gateway
 * sent for the conversation (`default` when it sent none). Clients carry it back
 * in a sealed reasoning entry, so the gateway can rebuild per-message effort
 * changes without storing anything (see core/claudePerMessageEffort.ts).
 */
export type IREffortRecord = {
	effort: IRClaudeEffort;
	base: IRClaudeEffort | "default";
};

export type IRMessage =
	| {
		role: "system";
		content: IRContentPart[];
		name?: string; // OpenAI Chat participant name
		/**
		 * Anthropic per-message effort: a Messages `system` message with empty
		 * content and `output_config.effort` sets the effort for later turns.
		 * https://platform.claude.com/docs/en/build-with-claude/effort-per-message
		 */
		effort?: IRClaudeEffort;
	}
	| {
		role: "developer";
		content: IRContentPart[];
		name?: string;
	}
	| {
		role: "user";
		content: IRContentPart[];
		name?: string;
	}
	| {
		role: "assistant";
		content: IRContentPart[]; // Regular assistant content
		toolCalls?: IRToolCall[]; // Optional tool calls
		name?: string;
		phase?: "commentary" | "final_answer" | null; // OpenAI Responses assistant phase
		responsesOutput?: Record<string, any>[];
		responsesOutputOrigin?: { provider: string; model: string };
		// OpenAI Chat: an earlier audio response, sent back by id (`audio: { id }`).
		audio?: { id: string };
		// The effort a Claude turn ran at, from the sealed entry the client sent back.
		effortRecord?: IREffortRecord;
	}
	| {
		role: "tool";
		toolResults: IRToolResult[]; // Results from tool executions
	};

// ============================================================================
// REQUEST
// ============================================================================

/**
 * Tool choice configuration
 * Maps from:
 * - OpenAI: tool_choice (string | {type, function})
 * - Anthropic: tool_choice (object with type)
 */
export type IRToolChoice =
	| "auto" // Let model decide
	| "none" // Never call tools
	| "required" // Must call at least one tool
	| { name: string }; // Specific tool to call

/**
 * Reasoning configuration (for o1-style and MiniMax-style reasoning)
 */
export type IRReasoning = {
	/** OpenAI's persistent reasoning deadline, supported on GPT-6.3 Astra. */
	persistentDeadline?: "24h";
	effort?: "none" | "instant" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
	mode?: "standard" | "pro";
	summary?: "auto" | "concise" | "detailed";
	context?: "auto" | "current_turn" | "all_turns";
	enabled?: boolean;
	maxTokens?: number;
	includeThoughts?: boolean;
};

export type IRCacheControl = {
	type?: string;
	ttl?: string;
	[key: string]: any;
};

export type IRGeoPreferences = {
	requiredExecutionRegion?: string;
	requiredDataRegion?: string;
	requireZeroDataRetention?: boolean;
	inferenceGeo?: "global" | "us" | string;
};

/**
 * Response format configuration
 */
export type IRResponseFormat =
	| { type: "text" }
	| { type: "json_object"; schema?: Record<string, any> }
	| { type: "json_schema"; schema: Record<string, any>; name?: string; strict?: boolean };

/**
 * Image generation configuration for multimodal text.generate requests
 * Enables models to generate images alongside text in text.generate responses.
 */
export type IRImageConfig = {
	/**
	 * Aspect ratio for generated images (for example: "1:1", "16:9")
	 */
	aspectRatio?: string;
	/**
	 * Output image resolution tiers used by some models.
	 */
	imageSize?: "0.5K" | "1K" | "2K" | "4K";
	/**
	 * Include model safety/RAI explanation in the response when supported.
	 */
	includeRaiReason?: boolean;
	/**
	 * Provider-native reference image payloads (for example Gemini imageConfig.referenceImages).
	 */
	referenceImages?: Array<Record<string, any>>;
	/**
	 * Custom font rendering inputs (provider-specific)
	 */
	fontInputs?: Array<{
		fontUrl: string;
		text: string;
	}>;
	/**
	 * Super-resolution reference images (provider-specific)
	 */
	superResolutionReferences?: string[];
};

/**
 * Complete chat request in IR format
 * This can be decoded from any protocol and encoded to any provider protocol
 */
export type IRChatRequest = {
	// Core fields
	messages: IRMessage[];
	model: string; // Internal model ID

	// Generation parameters
	maxTokens?: number;
	temperature?: number;
	topP?: number;
	topK?: number;
	minP?: number;
	seed?: number;
	stream: boolean;

	// Tool calling
	tools?: IRTool[];
	toolChoice?: IRToolChoice;
	// Set from an `allowed_tools` tool choice: the names of the tools the model may
	// call. Providers other than OpenAI are sent only these tools.
	allowedToolNames?: string[];
	webSearchOptions?: Record<string, any>;
	parallelToolCalls?: boolean;
	maxToolCalls?: number;

	// Reasoning (o1, MiniMax, etc.)
	reasoning?: IRReasoning;

	// Response format
	responseFormat?: IRResponseFormat;
	// Output modalities (text, image, audio)
	modalities?: Array<"text" | "image" | "audio">;
	// Optional image configuration for multimodal text generation
	imageConfig?: IRImageConfig;

	// Advanced parameters
	frequencyPenalty?: number;
	presencePenalty?: number;
	repetitionPenalty?: number;
	logitBias?: Record<string, number>;
	stop?: string | string[];
	logprobs?: boolean;
	topLogprobs?: number;
	streamOptions?: Record<string, any>;
	store?: boolean;
	truncation?: string;
	include?: string[];
	conversation?: string | Record<string, any>;
	previousResponseId?: string;
	prompt?: {
		id: string;
		variables?: Record<string, any>;
		version?: string;
	};
	background?: boolean;
	/** OpenAI Responses `background_options` (completion window, continuation ID). */
	backgroundOptions?: BackgroundOptions;
	serviceTier?: string;
	geo?: IRGeoPreferences;
	promptCacheKey?: string;
	promptCacheRetention?: string;
	promptCacheOptions?: {
		mode?: "implicit" | "explicit";
		ttl?: string;
	};
	textVerbosity?: "low" | "medium" | "high";
	audioConfig?: {
		format: "wav" | "aac" | "mp3" | "flac" | "opus" | "pcm16";
		voice: string | { id: string };
	};
	contextManagement?: Array<{
		type: "compaction";
		compact_threshold?: number;
	}>;
	anthropicMcpServers?: Array<{ type: "url"; name: string; url: string; authorization_token?: string }>;
	anthropicTaskBudget?: { type: "tokens"; total: number; remaining?: number };
	anthropicBlockBinding?: { prefix_mismatch_behavior: "error" | "drop_block" };
	anthropicThinkingDisplay?: "omitted" | "summarized" | "titles";
	/** Anthropic Messages context edits, sent unchanged to Anthropic. */
	anthropicContextManagement?: Record<string, any>;
	anthropicCacheControl?: IRCacheControl & {
		scope?: "all_text" | "last_user_message" | "agent" | "conversation" | "none" | string;
	};
	googleCachedContent?: string;
	xaiConversationId?: string;
	safetyIdentifier?: string;

	// Metadata
	userId?: string;
	metadata?: Record<string, string>;

	// Vendor-specific extensions (for features that don't map cleanly)
	vendor?: Record<string, any>;

	/** OpenAI legacy `/v1/completions` request carried through the chat IR. */
	legacyCompletions?: {
		prompt: string | number[] | Array<string | number[]>;
		echo?: boolean;
		ignoreEos?: boolean;
		logprobs?: number;
	};

	// Debug-only fields (never logged)
	rawRequest?: any;
};

// ============================================================================
// EMBEDDINGS
// ============================================================================

export type IREmbeddingsRequest = {
	model: string;
	input: IREmbeddingsInput;
	encodingFormat?: string;
	dimensions?: number;
	serviceTier?: "auto" | "default" | "over-limit" | "flex" | "no-limit";
	providerOptions?: {
		morpheus?: {
			sessionId?: string;
		};
		google?: {
			taskType?: string;
			title?: string;
		};
		mistral?: {
			outputDtype?: "float" | "int8" | "uint8" | "binary" | "ubinary";
		};
		voyage?: {
			inputType?: "query" | "document";
			truncation?: boolean;
			outputDtype?: "float" | "int8" | "uint8" | "binary" | "ubinary";
			outputDimension?: number;
		};
		fireworks?: {
			promptTemplate?: string;
			returnLogits?: number[];
			normalize?: boolean;
		};
	};
	userId?: string;
	metadata?: Record<string, unknown>;
	// Debug-only fields (never logged)
	rawRequest?: any;
};

export type IREmbeddingsContentPart = Extract<
	IRContentPart,
	{ type: "text" | "image" | "audio" | "video" }
>;

export type IREmbeddingsInputItem =
	| string
	| number[]
	| Record<string, unknown>
	| IREmbeddingsContentPart[];

export type IREmbeddingsInput =
	| IREmbeddingsInputItem
	| IREmbeddingsInputItem[];

export type IREmbedding = {
	index: number;
	// OpenAI returns a base64-encoded float vector when encoding_format is base64.
	embedding: number[] | string;
};

export type IREmbeddingsUsage = {
	inputTokens?: number;
	totalTokens?: number;
	embeddingTokens?: number;
	_ext?: {
		providerCost?: Record<string, number | string>;
		inputImageTokens?: number;
		inputAudioTokens?: number;
		inputVideoTokens?: number;
		imagePixels?: number;
		videoPixels?: number;
	};
};

export type IREmbeddingsResponse = {
	object: "list";
	model: string;
	data: IREmbedding[];
	usage?: IREmbeddingsUsage;
	serviceTier?: "auto" | "default" | "over-limit" | "flex" | "no-limit";
	// Debug-only fields (never logged)
	rawResponse?: any;
};

// ============================================================================
// MODERATIONS
// ============================================================================

export type IRModerationsRequest = {
	model: string;
	input: any;
	userId?: string;
	metadata?: Record<string, any>;
	// Debug-only fields (never logged)
	rawRequest?: any;
};

export type IRModerationsResult = {
	flagged: boolean;
	// OpenAI's legacy text moderation models may return null for categories
	// introduced after those models were released (for example `illicit`).
	categories?: Record<string, boolean | null>;
	categoryScores?: Record<string, number>;
	categoryAppliedInputTypes?: Record<string, string[]>;
};

export type IRModerationsResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	results: IRModerationsResult[];
	usage?: {
		inputTokens?: number;
		outputTokens?: number;
		totalTokens?: number;
	};
	// Debug-only fields (never logged)
	rawResponse?: any;
};

// ============================================================================
// RERANK
// ============================================================================

export type IRRerankRequest = {
	model: string;
	query: string;
	documents: Array<string | Record<string, any>>;
	topN?: number;
	returnDocuments?: boolean;
	maxChunksPerDoc?: number;
	maxTokensPerDoc?: number;
	priority?: number;
	rankFields?: string[];
	userId?: string;
	serviceTier?: "auto" | "default" | "over-limit" | "flex" | "no-limit";
	metadata?: Record<string, string>;
	vendor?: Record<string, any>;
	rawRequest?: any;
};

export type IRRerankResult = {
	index: number;
	relevanceScore: number;
	document?: string | Record<string, any>;
};

export type IRRerankResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	results: IRRerankResult[];
	usage?: {
		inputTokens?: number;
		outputTokens?: number;
		totalTokens?: number;
		searchUnits?: number;
	};
	rawResponse?: any;
};

// ============================================================================
// DECISIONS
// ============================================================================

export type IRExtractionRequest = {
  model: string;
  sourceText: string;
  fields: Record<string, import("./extraction").ExtractionField>;
  images?: Array<{ contentType: "image/png" | "image/jpeg" | "image/webp"; base64: string }>;
  documents?: Array<{ contentType: "application/pdf"; base64: string }>;
  referenceDate?: string;
  rawRequest?: unknown;
};
export type IRExtractionResponse = {
  model: string;
  answers: Record<string, import("./extraction").ExtractionAnswer>;
  truncated: boolean;
  usage: IRUsage;
};

export type IRDecisionQuestion = {
	// text, number, date, spans and boxes (and choice with `multiple`) are typed
	// answers only some routes serve; see decisionQuestionFeatures.
	// ranking is answered on every route as a choice question (see rankingQuestionAsChoice).
	type: "noul" | "choice" | "score" | "box" | "locate" | "text" | "number" | "date" | "spans" | "boxes" | "ranking";
	instructions: string | Record<string, any> | any[];
	criteria?: Record<string, string | null> | string[] | { true?: string; false?: string };
	[key: string]: any;
};

export type IRDecisionsRequest = {
	providerOptions?: import("./decisions").DecisionProviderOptions;
	model: string;
	state: string | Record<string, any> | any[];
	questions: Record<string, IRDecisionQuestion>;
	images?: Array<string | { content_type: "image/png" | "image/jpeg" | "image/webp"; base64: string }>;
	audio?: Array<Extract<IRContentPart, { type: "audio" }>>;
	// Audio from the state/map format's `audio` field, which older gateways ignored:
	// when no route hears audio the request is sent without it rather than refused.
	optionalAudio?: boolean;
	videos?: string[];
	// Canonical ordered questions and multimodal evidence are retained losslessly
	// while System One providers consume the normalized state/question map.
	decisionContext?: import("./decisions").NativeDecisionRequest;
	rawRequest?: any;
};

export type IRDecisionsResponse = {
	model: string;
	answers: Record<string, any>;
	usage?: IRUsage;
	rawResponse?: any;
	nativeAnswers?: Array<Record<string, any>>;
	nativeUsage?: Record<string, any>;
};

// ============================================================================
// IMAGE GENERATION (BASELINE)
// ============================================================================

export type IRImageGenerationRequest = {
	model: string;
	prompt: string;
	image?: string | Blob | Array<string | Blob>;
	mask?: string | Blob;
	size?: string;
	n?: number;
	quality?: string;
	stream?: boolean;
	partialImages?: number;
	responseFormat?: string;
	outputFormat?: "png" | "jpeg" | "webp" | "gif" | "svg";
	outputCompression?: number;
	background?: "transparent" | "opaque" | "auto";
	moderation?: "auto" | "low";
	inputFidelity?: "high" | "low";
	style?: string;
	userId?: string;
	rawRequest?: any;
};

export type IRImageGenerationResponse = {
	id?: string;
	nativeId?: string;
	created: number;
	model: string;
	provider: string;
	background?: "transparent" | "opaque";
	outputFormat?: "png" | "jpeg" | "webp" | "gif" | "svg";
	size?: string;
	quality?: string;
	data: Array<{
		url?: string | null;
		b64Json?: string | null;
		revisedPrompt?: string | null;
	}>;
	usage?: IRUsage;
	/** GPT Image SVG output: token usage of the model that wrote the SVG, as OpenAI reports it. */
	svgUsage?: Record<string, unknown>;
	/** Images that failed while others in the same request succeeded (MiniMax H3-Image partial results). */
	errors?: Array<{ index: number; code: string | null; message: string | null }>;
	rawResponse?: any;
};

// ============================================================================
// AUDIO (BASELINE)
// ============================================================================

export type IRAudioSpeechRequest = {
	model: string;
	input: string;
	voice?: string | { id?: string; name?: string; voiceName?: string;[key: string]: any };
	format?: "mp3" | "wav" | "ogg" | "aac";
	responseFormat?: "mp3" | "wav" | "aac" | "flac" | "opus" | "pcm";
	streamFormat?: "audio" | "sse";
	speed?: number;
	instructions?: string;
	sessionId?: string;
	vendor?: {
		elevenlabs?: Record<string, any>;
		minimax?: Record<string, any>;
	};
	userId?: string;
	rawRequest?: any;
};

export type IRAudioSpeechResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	provider: string;
	audio?: {
		data?: string;
		url?: string;
		mimeType?: string;
	};
	usage?: IRUsage;
	rawResponse?: any;
};

export type IRAudioTranscriptionRequest = {
	model: string;
	file?: File | Blob;
	fileUrl?: string | null;
	s3PresignedUrl?: string | null;
	fileId?: string | null;
	language?: string;
	languages?: string[];
	keywords?: string[];
	prompt?: string;
	temperature?: number;
	responseFormat?: string;
	stream?: boolean | null;
	timestampGranularities?: Array<"word" | "segment">;
	diarize?: boolean;
	enableDiarization?: boolean;
	outputContent?: string;
	/** Cohere Transcribe 2: `verbatim` (default) or `clean` (https://docs.cohere.com/v2/docs/transcribe). */
	transcriptMode?: "verbatim" | "clean";
	sessionId?: string;
	contextBias?: string[];
	include?: string[];
	chunkingStrategy?: "auto" | {
		type: "server_vad";
		prefix_padding_ms?: number;
		silence_duration_ms?: number;
		threshold?: number;
	};
	knownSpeakerNames?: string[];
	knownSpeakerReferences?: string[];
	rawRequest?: any;
};

export type IRAudioTranscriptionResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	provider: string;
	text: string;
	task?: string;
	language?: string;
	languages?: Array<{ code: string }>;
	duration?: number;
	words?: any[];
	segments?: any[];
	diarization?: any[];
	logprobs?: any[];
	usage?: IRUsage;
	rawResponse?: any;
};

export type IRAudioTranslationRequest = {
	model: string;
	file: File | Blob;
	language?: string;
	prompt?: string;
	temperature?: number;
	responseFormat?: string;
	rawRequest?: any;
};

export type IRAudioTranslationResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	provider: string;
	text: string;
	duration?: number;
	language?: string;
	segments?: any[];
	usage?: IRUsage;
	rawResponse?: any;
};

// ============================================================================
// VIDEO (BASELINE)
// ============================================================================

export type IRVideoGenerationRequest = {
	model: string;
	prompt: string;
	inputReferences?: Array<{
		type: "image" | "video" | "audio" | "mask";
		role?: "first_frame" | "last_frame" | "reference" | "source" | "mask";
		referenceType?: string;
		url?: string;
		data?: string;
		mimeType?: string;
		assetId?: string;
		raw?: Record<string, any>;
	}>;
	providerParams?: Record<string, any>;
	providerOptions?: Record<string, Record<string, any>>;
	outputAccess?: "bytes" | "signed_url" | "both";
	webhook?: {
		endpointId?: string | null;
		url?: string;
		secret?: string;
		events?: string[];
	};
	seconds?: number | string;
	// Canonical size key used across video pricing and executors.
	// Example values: "768p", "1080p", "1280x720".
	size?: string;
	// Legacy alias retained while callers migrate to size.
	resolution?: string;
	quality?: string;
	inputReference?: string | Blob | Record<string, any>;
	inputReferenceMimeType?: string;
	input?: {
		image?: string | Record<string, any>;
		video?: string | Record<string, any>;
		lastFrame?: string | Record<string, any>;
		referenceImages?: Array<Record<string, any>>;
	};
	inputImage?: string | Record<string, any>;
	inputVideo?: string | Record<string, any>;
	inputVideoDurationSeconds?: number;
	inputAudioDurationSeconds?: number;
	lastFrame?: string | Record<string, any>;
	referenceImages?: Array<Record<string, any>>;
	duration?: number;
	durationSeconds?: number;
	ratio?: string;
	aspectRatio?: string;
	// Veo: "optimized" or "lossless". Numbers are legacy input for compatible providers.
	compressionQuality?: number | "optimized" | "lossless";
	negativePrompt?: string;
	sampleCount?: number;
	numberOfVideos?: number;
	seed?: number;
	frameRate?: number;
	fps?: number;
	cameraFixed?: boolean;
	personGeneration?: string;
	generateAudio?: boolean;
	enhancePrompt?: boolean;
	resizeMode?: string;
	callbackUrl?: string;
	outputStorageUri?: string;
	rawRequest?: any;
};

export type IRVideoGenerationResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	provider: string;
	status?: "queued" | "pending" | "in_progress" | "completed" | "failed" | "cancelled" | "expired";
	progress?: number;
	createdAt?: number;
	completedAt?: number | null;
	expiresAt?: number | null;
	error?: { code: string; message: string } | null;
	prompt?: string | null;
	remixedFromVideoId?: string | null;
	seconds?: string;
	size?: string;
	quality?: string;
	outputAccess?: "bytes" | "signed_url" | "both";
	output?: any[];
	result?: any;
	usage?: IRUsage;
	rawResponse?: any;
};

// ============================================================================
// OCR + MUSIC (BASELINE)
// ============================================================================

export type IROcrRequest = {
	model: string;
	image?: string;
	document?:
		| { type: "file"; file_id: string }
		| { type: "document_url"; document_url: string; document_name?: string | null }
		| { type: "image_url"; image_url: string | { url: string; detail?: "auto" | "low" | "high" | null } };
	pages?: string | number[] | null;
	includeImageBase64?: boolean | null;
	imageLimit?: number | null;
	imageMinSize?: number | null;
	bboxAnnotationFormat?: Record<string, any> | null;
	documentAnnotationFormat?: Record<string, any> | null;
	documentAnnotationPrompt?: string | null;
	tableFormat?: "markdown" | "html" | null;
	extractHeader?: boolean;
	extractFooter?: boolean;
	includeBlocks?: boolean;
	confidenceScoresGranularity?: "word" | "page" | null;
	rawRequest?: any;
};

export type IROcrResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	provider: string;
	text: string;
	pages?: any[];
	documentAnnotation?: string | null;
	usage?: IRUsage;
	rawResponse?: any;
};

export type IRParseRequest = {
	model: string;
	document: {
		type: "image_url";
		imageUrl: string;
	};
	outputFormat?: "markdown" | "blocks";
	rawRequest?: any;
};

export type IRParseResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	provider: string;
	pages: any[];
	meta?: Record<string, any>;
	usage?: IRUsage;
	rawResponse?: any;
};

export type IRMusicGenerateRequest = {
	model: string;
	prompt?: string;
	duration?: number;
	format?: "mp3" | "wav" | "ogg" | "aac";
	inputAudio?: { data?: string; url?: string; format?: "wav" | "mp3" | "flac" | "m4a" | "ogg" };
	vendor?: Record<string, any>;
	rawRequest?: any;
};

export type IRMusicGenerateResponse = {
	id?: string;
	nativeId?: string;
	model: string;
	provider: string;
	status?: string;
	audioUrl?: string;
	audioBase64?: string;
	audioMimeType?: string;
	output?: Array<{
		index?: number;
		id?: string | null;
		audioUrl?: string | null;
		audioBase64?: string | null;
		streamAudioUrl?: string | null;
		imageUrl?: string | null;
		title?: string | null;
		tags?: string | null;
		duration?: number | null;
	}>;
	result?: any;
	usage?: IRUsage;
	rawResponse?: any;
};

// ============================================================================
// RESPONSE
// ============================================================================

/**
 * Logprobs information (token-level probabilities)
 */
export type IRLogprobs = {
	token: string;
	logprob: number;
	bytes?: number[];
	topLogprobs?: Array<{
		token: string;
		logprob: number;
		bytes?: number[];
	}>;
};

/**
 * A single completion choice
 * For reasoning models, content array may contain both reasoning_text and text parts
 * For multimodal output models (e.g., Google Nano Banana), content may include image parts
 */
export type IRChoice = {
	index: number;
	message: {
		role: "assistant";
		content: IRContentPart[]; // Array of content parts (can include reasoning_text, image, etc.)
		toolCalls?: IRToolCall[];
		refusal?: string; // Refusal to answer (content filter)
		phase?: "commentary" | "final_answer" | null; // OpenAI Responses assistant phase
		responsesOutput?: Record<string, any>[];
		responsesOutputOrigin?: { provider: string; model: string };
		// The effort this Claude turn ran at; Chat and Responses clients get it as a sealed reasoning entry.
		effortRecord?: IREffortRecord;
	};
	finishReason: "stop" | "length" | "tool_calls" | "content_filter" | "error" | null;

	// A finer provider reason that only some surfaces can express: Anthropic's
	// stop_sequence and pause_turn (finishReason "stop"), and a refusal (finishReason
	// "content_filter", or "stop" for OpenAI-style refusal text). Messages clients get
	// it as stop_reason; Chat and Responses clients get the closest documented value.
	// See core/finish-reason.ts.
	finishDetail?: "model_context_window_exceeded" | "schema_enforcement_failed" | "stop_sequence" | "pause_turn" | "refusal" | "reasoning_deadline_exceeded";

	// Which stop sequence triggered (if finishReason is "stop")
	// Useful for debugging and understanding model behavior
	stopSequence?: string;

	// Token-level logprobs
	logprobs?: IRLogprobs[];
};

/**
 * Usage statistics (token counts)
 * Normalized across all providers
 */
export type IRUsage = {
	// Core counts (always present if usage is available)
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	// Tier actually reported by the provider, which can differ from the request.
	serviceTier?: string;

	// Optional detailed counts
	cachedInputTokens?: number; // Prompt caching
	cachedReadTokensAreSubsetOfInput?: boolean; // Cached reads are already included in inputTokens
	// Cache writes (_ext.cachedWriteTokens) are already included in inputTokens. True for
	// OpenAI-style details (GPT-5.6+, Kimi, Alibaba); false for Anthropic, which reports
	// cache_creation_input_tokens on top of input_tokens.
	cachedWriteTokensAreSubsetOfInput?: boolean;
	reasoningTokens?: number; // Reasoning/thinking tokens (o1, MiniMax)

	// Modality-specific counts (extended meters)
	// These are stored in _ext for pricing but may be promoted to top-level later
	_ext?: {
		citationTokens?: number;
		numSearchQueries?: number;
		searchContextSize?: string;
		providerCost?: Record<string, number>;
		inputImageTokens?: number;
		inputAudioTokens?: number;
		inputVideoTokens?: number;
		outputImageTokens?: number;
		outputAudioTokens?: number;
		outputVideoTokens?: number;
		cachedWriteTokens?: number;
		cachedWriteTokens5m?: number;
		cachedWriteTokens1h?: number;
		// OpenAI GPT-5.6+ cache writes by lifetime (Responses `cache_write_tokens_details`).
		cachedWriteTokens30m?: number;
		cachedWriteTokens12h?: number;
		spentCredits?: number;
		// Claude `usage.inference_geo`: where inference ran ("global" or "us"). Pricing only.
		inferenceGeo?: string;
		serverToolUse?: {
			datetime_requests?: number;
			web_search_requests?: number;
			web_search_results?: number;
			web_search_extra_results?: number;
			web_fetch_requests?: number;
			advisor_requests?: number;
			subagent_requests?: number;
			fusion_requests?: number;
			search_models_requests?: number;
			image_generation_requests?: number;
			apply_patch_requests?: number;
		};
	};
};

/**
 * Complete chat response in IR format
 * Can be encoded to any protocol
 */
/** Non-terminal states of a background Responses request (OpenAI `background: true`). */
export type IRAsyncResponseStatus = "queued" | "in_progress";

export function readAsyncResponseStatus(json: unknown): IRAsyncResponseStatus | undefined {
	if (!json || typeof json !== "object") return undefined;
	const record = json as Record<string, unknown>;
	if (record.background !== true) return undefined;
	return record.status === "queued" || record.status === "in_progress" ? record.status : undefined;
}

export type IRChatResponse = {
	anthropicInputTransformations?: Record<string, unknown>[];
	anthropicStopDetails?: Record<string, unknown>;
	// Identifiers
	id: string; // Gateway request ID
	nativeId?: string; // Provider's response ID

	// Metadata
	created: number; // Unix timestamp
	model: string; // Model used
	provider: string; // Provider name

	// Content
	choices: IRChoice[];
	usage?: IRUsage;

	// Service metadata
	serviceTier?: string; // e.g., "default", "priority"
	systemFingerprint?: string; // Provider fingerprint
	/**
	 * Set when the provider accepted a background (async) Responses request and has not finished
	 * it yet. The response has no output or usage: it is a handle the client polls with
	 * GET /v1/responses/{id}, never an empty completed answer.
	 */
	asyncStatus?: IRAsyncResponseStatus;
	// Search-native provider metadata. Kept separate from generated content so
	// Chat clients can receive the native fields while Responses clients can
	// also consume citation annotations on text parts.
	citations?: string[];
	searchResults?: Array<Record<string, any>>;
	images?: Array<Record<string, any>>;
	relatedQuestions?: string[];
	reasoningSteps?: Array<Record<string, any>>;
	/**
	 * Anthropic's response `context_management` ({ applied_edits: [...] }), returned
	 * only to Messages clients.
	 */
	anthropicContextManagement?: Record<string, any>;

	// Debug-only fields (never logged)
	rawResponse?: any;
};

// ============================================================================
// STREAMING
// ============================================================================

/**
 * Delta for streaming responses
 * Represents incremental updates to the response
 */
export type IRStreamDelta = {
	role?: "assistant";
	content?: string; // Incremental text (legacy - will be deprecated)
	contentParts?: IRContentPart[]; // Incremental content parts (supports reasoning_text)
	toolCalls?: Array<{
		index: number; // Index in the tool_calls array
		id?: string; // Only in first chunk
		name?: string; // Only in first chunk
		arguments?: string; // Incremental arguments JSON
	}>;
	refusal?: string;
};

/**
 * Streaming chunk (SSE event)
 * Sent incrementally during streaming
 */
export type IRStreamChunk = {
	id: string; // Gateway request ID
	created: number;
	model: string;
	provider: string;
	choices: Array<{
		index: number;
		delta: IRStreamDelta;
		finishReason?: IRChoice["finishReason"];
		logprobs?: IRLogprobs;
	}>;

	// Usage may be included in final chunk or omitted during streaming
	usage?: IRUsage;
};

/**
 * Stream completion marker (final event)
 * Sent as the last event in a stream to indicate completion
 */
export type IRStreamComplete = {
	type: "complete";
	response: IRChatResponse;
};

// ============================================================================
// TYPE GUARDS
// ============================================================================

export function isToolMessage(message: IRMessage): message is Extract<IRMessage, { role: "tool" }> {
	return message.role === "tool";
}

export function isAssistantMessage(
	message: IRMessage,
): message is Extract<IRMessage, { role: "assistant" }> {
	return message.role === "assistant";
}

export function isTextContent(part: IRContentPart): part is Extract<IRContentPart, { type: "text" }> {
	return part.type === "text";
}

export function isReasoningContent(
	part: IRContentPart,
): part is Extract<IRContentPart, { type: "reasoning_text" }> {
	return part.type === "reasoning_text";
}

export function isImageContent(
	part: IRContentPart,
): part is Extract<IRContentPart, { type: "image" }> {
	return part.type === "image";
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Extract all text content from a message (excludes reasoning_text)
 */
export function extractText(message: IRMessage): string {
	if (message.role === "tool") {
		return message.toolResults.map((r) => r.content).join("\n");
	}
	return message.content.filter(isTextContent).map((p) => p.text).join("");
}

/**
 * Extract all reasoning content from a message
 */
export function extractReasoning(message: IRMessage): string {
	if (message.role === "tool") {
		return "";
	}
	return message.content.filter(isReasoningContent).map((p) => p.text).join("");
}

/**
 * Extract all text and reasoning content from content parts
 */
export function extractAllText(parts: IRContentPart[]): string {
	return parts
		.filter((p) => p.type === "text" || p.type === "reasoning_text")
		.map((p) => p.text)
		.join("");
}

/**
 * Create a simple text message
 */
export function createTextMessage(
	role: "system" | "user" | "assistant",
	text: string,
): IRMessage {
	return {
		role,
		content: [{ type: "text", text }],
	} as IRMessage;
}

/**
 * Check if a message has tool calls
 */
export function hasToolCalls(message: IRMessage): boolean {
	return isAssistantMessage(message) && (message.toolCalls?.length ?? 0) > 0;
}

/**
 * Count total tokens in usage
 */
export function countTotalTokens(usage?: IRUsage): number {
	return usage?.totalTokens ?? 0;
}
