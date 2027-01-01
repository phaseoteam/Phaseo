// Purpose: Core gateway primitives.
// Why: Shared types/schemas/utilities used across modules.
// How: Exposes reusable building blocks for the gateway.

export type Endpoint =
    | "chat.completions"
    | "completions"
    | "responses"
    | "messages"
    | "images.generations"
    | "images.edits"
    | "audio.speech"
    | "audio.transcription"
    | "audio.translations"
    | "audio.realtime"
    | "moderations"
    | "rerank"
    | "decisions"
    | "extractions"
    | "video.generation"
    | "embeddings"
    | "batch"
    | "ocr"
    | "parse"
    | "3d.generate"
    | "music.generate"
    | "files.upload"
    | "files.list"
    | "files.retrieve";

export type RequestLabel = {
    key: string;
    value: string;
};

export type RequestBetaOptions = {
    openai_websocket_mode?: boolean;
    openaiWebsocketMode?: boolean;
    openai?: {
        websocket_mode?: boolean;
        websocketMode?: boolean;
    };
    [key: string]: unknown;
};

/** A charge for a model a server tool ran inside a request, priced on that model's own card. */
export type ServerToolPricing = {
    component: string;
    model: string;
    provider: string;
    total_nanos: number;
    lines: Record<string, unknown>[];
    /** The credential the tool's model ran on: a BYOK run is charged the BYOK fee, not its cost. */
    key_source?: "byok" | "gateway";
};

export type RequestMeta = {
    /** Server-tool charges in this request (such as Chat's image tool); calculatePricing adds them to the total. */
    serverToolPricing?: ServerToolPricing[];
    apiKeyId: string;             // Internal UUID for the gateway key
    apiKeyRef: string;            // Human-readable reference, e.g. kid_xxx
    apiKeyKid: string;            // Raw kid from token
    authMethod?: "api_key" | "oauth";
    oauthClientId?: string | null;
    oauthUserId?: string | null;
    referer?: string | null;
    appTitle?: string | null;
    appId?: string | null;
    appName?: string | null;
    appCategories?: string | null;
    requestUserId?: string | null;
    sessionId?: string | null;
    trace?: Record<string, unknown> | null;
    /** The body's `metadata` as string pairs, for Broadcast. */
    requestMetadata?: Record<string, string> | null;
    otelTraceContext?: {
        traceId: string;
        parentSpanId: string;
        traceFlags: number;
        traceState?: string | null;
    } | null;
    moonshotNonce?: string | null;
    testId?: string | null;
    requestMethod?: string | null;
    accept?: string | null;
    requestUrl?: string | null;
    requestPath?: string | null;
    userAgent?: string | null;
    clientSource?: {
        id: string;
        name: string;
        kind: "sdk" | "agent_sdk" | "coding_agent" | "http_client" | "api" | "unknown";
        version: string | null;
        detection: "declared" | "user_agent" | "unknown";
    };
    clientIp?: string | null;
    cfRay?: string | null;
    edgeColo?: string | null;
    edgeCity?: string | null;
    edgeCountry?: string | null;
    edgeRegionCode?: string | null;
    edgeContinent?: string | null;
    edgeAsn?: number | null;
    requestId: string;
    stream?: boolean;
    debug?: DebugOptions;
    echoUpstreamRequest?: boolean;
    returnUpstreamRequest?: boolean;
    returnUpstreamResponse?: boolean;
    startedAtMs?: number;
    upstreamStartMs?: number;
    upstreamFetchStartMs?: number;
	selectedUpstreamFetchStartMs?: number;
    adapterRequestBuildMs?: number;
    timeToUpstreamRequestMs?: number;
	/**
	 * The request timer's spans at the first upstream dispatch, taken once. The response
	 * timeline's routing steps read it, so later rounds (server-tool continuations reuse the
	 * timer and restart attempt numbering) cannot overwrite what routing_ms describes.
	 */
	routingTiming?: Record<string, number>;
	contextMissReason?: string;
	spendPath?: string;
	firstStreamWriteMs?: number;
	lastStreamWriteMs?: number;
	disconnectedMs?: number;
	responseEncodedMs?: number;
	chargeFinishedMs?: number;
	timeToLatestUpstreamRequestMs?: number;
    upstreamHeadersMs?: number;
	provider_duration_ms?: number;
	upstreamRequestCount?: number;
	upstreamPollCount?: number;
	upstreamAuthCount?: number;
	upstreamPreflightCount?: number;
	upstreamMediaCount?: number;
    completedAtMs?: number;
    beta?: RequestBetaOptions;
    keySource?: "gateway" | "byok";
    byokKeyId?: string | null;
    // Performance metrics
    throughput_tps?: number;      // Output tokens/sec over the full provider duration
    output_speed_tps?: number;    // Output tokens/sec after the first generated token
    generation_ms?: number;       // Selected upstream dispatch to terminal frame/body when available
    latency_ms?: number;          // Legacy alias for provider_ttft_ms on streamed text responses
    provider_ttft_ms?: number;    // Selected upstream dispatch to first generated output
    gateway_ttft_ms?: number;     // Gateway request start to first generated output (user-visible TTFT)
    tpot_ms?: number;             // Average time per output token after the first token
    itl_ms?: number;              // Average inter-token latency
    phaseo_overhead_ms?: number;  // Gateway E2E minus selected provider duration and failover
    failover_ms?: number;         // First upstream dispatch to the selected one (failed attempts)
    end_to_end_ms?: number;       // Request start to completion when available
    preserve_stream_timing?: boolean; // Internal: stream is synthetic and already has authoritative timing
    providerRoundsMs?: number;    // Internal: provider time of the rounds read to the end so far (recordProviderRound)
    providerRoundsFailoverMs?: number; // Internal: failover time of those rounds
    firstProviderOutputAtMs?: number; // Internal: epoch ms of the first generated output read from a provider
    outputArrivals?: number;      // Internal: separate network reads that carried output (1 = the answer arrived at once)
    reasoningStreamed?: boolean;  // Internal: the first generated output was streamed reasoning, so reasoning tokens are inside the output-speed window
    // Internal: the latest round read to the end, from its first output to its end; null when it had no output.
    lastProviderRoundSpeedWindow?: { durationMs: number | null; outputTokens: number; reasoningTokens?: number | null; arrivals?: number | null } | null;
    downstreamDisconnected?: boolean; // Client closed the response while the gateway continued draining upstream
    upstreamStreamBroken?: boolean; // The upstream body errored (connection reset) before the stream ended
    streamCancellationSupport?: "supported" | "unsupported" | "unknown";
    streamProviderBillingOnCancel?: "stops" | "unknown";
    streamDisconnectAction?: "cancel_upstream" | "drain_upstream";
    before_ms?: number;           // Gateway preflight ("before" stage) latency
    beforeContextMs?: number;     // Context fetch + enrichment latency inside before
    beforeContextCacheStatus?: "hit" | "miss" | "bypass" | "credit_refresh" | "model_miss";
    beforeContextKeyVersionMs?: number;
    beforeContextCacheReadMs?: number;
    beforeContextCreditRefreshMs?: number;
    beforeContextRpcMs?: number;
    beforeContextEnrichMs?: number;
    beforeContextCacheWriteMs?: number;
    beforeContextFallbackRemap?: boolean;
    returnMeta?: boolean;         // Should meta block be returned to caller
    returnRoutingDiagnostics?: boolean;
    providerCapabilitiesBeta?: boolean;
    labels?: RequestLabel[];
};

export type DebugOptions = {
    enabled?: boolean;
    return_upstream_request?: boolean;
    return_upstream_response?: boolean;
    trace?: boolean;
    trace_level?: "summary" | "full";
};

export type ModelId = string;
export type ProviderName = "openai" | "anthropic" | "google-ai-studio" | "google-vertex" | "groq" | "stability" | "elevenlabs" | "together" | "fireworks" | string;

export interface ProviderCapability {
    provider: ProviderName;
    endpoints: Endpoint[];
    models: ModelId[];
}

export interface ProviderHealth {
    provider: ProviderName;
    latencyMs: number;     // p50 or recent EWMA
    throughput: number;    // req/sec capacity estimate (the higher the better)
    uptimePct: number;     // 0..100
    currentLoad: number;   // 0..1 (used for load-balancing)
    lastUpdated: number;   // epoch ms
}

export interface ProviderAdapter {
    name: ProviderName;
    supports(model: ModelId, endpoint: Endpoint): boolean;
    // Map your gateway-normalised body to provider-native request & return a Response
    execute(args: {
        endpoint: Endpoint;
        model: ModelId;
        body: any;
        meta: RequestMeta;
        byokApiKey?: string;           // if user supplies their own key later
    }): Promise<Response>;
}

// GATEWAY TYPES
export type GatewayChatMessage =
    | { role: "system" | "user" | "assistant"; content: string }
    | { role: "tool"; content: string; name?: string }

export type GatewayCompletionsRequest = {
    model: string;
    messages: GatewayChatMessage[];
    max_output_tokens?: number;
    temperature?: number;
    top_p?: number;
    stream?: boolean;
    tools?: any[];
    response_format?: { type: 'json_object' };
    modalities?: Array<"text" | "image" | "audio">;
};

export type GatewayCompletionsResponse = {
    id?: string; // Gateway request ID
    nativeResponseId?: string; // e.g. OpenAI's "id" from their response
    created: number;
    model: string;
    provider: string;
    choices: GatewayCompletionsChoice[];
    usage?: GatewayUsage;
    // NOTE: reasoning_details removed from top level - it belongs on the message object (see GatewayCompletionsChoice)
}

export type GatewayResponsePayload = GatewayCompletionsResponse | Record<string, any>;

export type GatewayCompletionsChoice = {
    index: number;
    message: {
        role: "assistant";
        content: string;
        images?: Array<{
            type: "image_url";
            image_url: {
                url: string;
            };
            mime_type?: string;
        }>;
        audios?: Array<{
            type: "audio_url";
            audio_url: {
                url: string;
            };
            mime_type?: string;
            format?: "wav" | "mp3" | "flac" | "m4a" | "ogg" | "pcm16" | "pcm24";
        }>;
        tool_calls?: Array<{
            id: string;
            type: "function";
            function: {
                name: string;
                arguments: string;
            };
        }>;
        // Per-message reasoning fields (MiniMax/Aion format)
        reasoning_content?: string; // Simple format: single string with all reasoning
        reasoning?: string; // The same text under the name other Chat clients read
        reasoning_details?: GatewayReasoningDetail[]; // Structured format: array of reasoning blocks
    };
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | "error" | null;
    reasoning?: boolean;
    logprobs?: Array<{
        token: string;
        logprob: number;
        top_logprobs?: Array<{ token?: string; logprob?: number }>;
    }>;
}

export type GatewayUsage = {
    // New, OpenAI-aligned meters
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    input_tokens_details?: {
        cached_tokens?: number;
        input_images?: number;
        input_audio?: number;
        input_videos?: number;
    };
    // Legacy alias retained for compatibility while callers migrate.
    input_details?: {
        cached_tokens?: number;
        input_images?: number;
        input_audio?: number;
        input_videos?: number;
    };
    output_tokens_details?: {
        reasoning_tokens?: number;
        cached_tokens?: number;
        output_images?: number;
        output_audio?: number;
        output_videos?: number;
    };

    // Legacy meters kept for pricing + internal analytics

    input_text_tokens?: number;
    output_text_tokens?: number;

    cached_read_text_tokens?: number;
    // Provider-specific billing semantic: cached_read_text_tokens are included inside input_tokens/input_text_tokens.
    cached_read_tokens_are_subset_of_input?: boolean;
    reasoning_tokens?: number;

    cached_write_text_tokens?: number;
    cached_write_text_tokens_5m?: number;
    cached_write_text_tokens_1h?: number;

    server_tool_use?: {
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
    server_tool_web_search_requests?: number;
    server_tool_web_search_extra_results?: number;
    server_tool_web_fetch_requests?: number;
    server_tool_advisor_requests?: number;
    server_tool_subagent_requests?: number;
    server_tool_fusion_requests?: number;
    server_tool_search_models_requests?: number;
    server_tool_image_generation_requests?: number;
    server_tool_apply_patch_requests?: number;

}

// Follows the `reasoning_details` convention OpenRouter uses. `signature` and
// `data` are sealed gateway values; send them back unchanged.
export type GatewayReasoningDetail = {
    id: string;
    index: number;
    type: "reasoning.text" | "reasoning.summary" | "reasoning.encrypted";
    text?: string; // For type "reasoning.text"
    summary?: string; // For type "reasoning.summary"
    signature?: string; // Thinking or thought signature for "reasoning.text"
    data?: string; // For type "reasoning.encrypted"
    format?: string; // Provider format, for example "anthropic-claude-v1", or "unknown"
};
