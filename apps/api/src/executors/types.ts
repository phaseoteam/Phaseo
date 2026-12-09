// Executor type contracts
// Purpose: Shared type definitions for executor inputs/outputs and billing metadata.
// Why: Keeps executor interfaces consistent across providers and capabilities.
// How: Exposes typed shapes consumed by the execute pipeline and provider adapters.

import type {
	IRChatRequest,
	IRChatResponse,
	IREmbeddingsRequest,
	IREmbeddingsResponse,
	IRImageGenerationRequest,
	IRImageGenerationResponse,
	IRAudioSpeechRequest,
	IRAudioSpeechResponse,
	IRAudioTranscriptionRequest,
	IRAudioTranscriptionResponse,
	IRAudioTranslationRequest,
	IRAudioTranslationResponse,
	IRVideoGenerationRequest,
	IRVideoGenerationResponse,
	IROcrRequest,
	IROcrResponse,
	IRParseResponse,
	IRMusicGenerateRequest,
	IRMusicGenerateResponse,
	IRModerationsRequest,
	IRModerationsResponse,
	IRRerankResponse,
	IRDecisionsResponse,
	IRExtractionResponse,
} from "@core/ir";
import type { ByokKeyMeta } from "@pipeline/before/types";
import type { ProviderReceiptCheck } from "./empiriolabs/receipts";
import type { Endpoint } from "@core/types";
import type { DebugOptions, RequestBetaOptions } from "@core/types";
import type { Protocol } from "@protocols/detect";

export type UpstreamFetchPhase = "provider" | "auth" | "preflight" | "media" | "poll";

export type UpstreamResponseTiming = {
	phase: UpstreamFetchPhase;
	sequence: number;
	dispatchAtMs: number;
	headersAtMs: number;
	headersMs: number;
};

export type ExecutorUpstreamTiming = {
	fetch: (
		input: RequestInfo | URL,
		init?: RequestInit,
		phase?: UpstreamFetchPhase,
	) => Promise<Response>;
	timingFor: (response: Response) => UpstreamResponseTiming | undefined;
};

export type ExecutorExecuteArgs = {
	// Keep executor boundary permissive; each executor narrows to its capability-specific IR.
	ir: any;

	requestId: string;
	workspaceId: string;
	apiKeyId?: string | null;
	onReservationDenied?: (denial: import("@core/video-reservations").VideoReservationDenial) => void;
	providerId: string;
	endpoint: Endpoint;
	protocol?: Protocol;
	capability?: string;

	providerModelSlug?: string | null;
	privateEndpoint?: {
		baseUrl: string;
		supportsResponses: boolean;
	} | null;
	capabilityParams?: Record<string, any> | null;
	maxInputTokens?: number | null;
	maxOutputTokens?: number | null;

	byokMeta: ByokKeyMeta[];
	pricingCard: any;
	upstreamTiming?: ExecutorUpstreamTiming;
	/**
	 * True when the attempt loop has further ranked candidates after this one.
	 * Executors should then return a transient failure promptly (so routing
	 * fails over) instead of sleeping and retrying the same provider.
	 */
	hasAlternateCandidates?: boolean;

	meta: {
		debug?: DebugOptions;
		returnMeta?: boolean;
		echoUpstreamRequest?: boolean;
		returnUpstreamRequest?: boolean;
		returnUpstreamResponse?: boolean;
		upstreamStartMs?: number; // Timestamp when upstream request started
		requestedModel?: string;
		forceGatewayKey?: boolean;
		beta?: RequestBetaOptions;
		appId?: string | null;
		sessionId?: string | null;
		/** Workspace-namespaced prompt cache key for provider affinity headers (never the raw client key). */
		cacheAffinityKey?: string | null;
		requestUserId?: string | null;
		trace?: Record<string, unknown> | null;
		testId?: string | null;
		/** The request's key reference; `oauth_…` means `apiKeyId` is an OAuth client ID, not a key. */
		apiKeyRef?: string | null;
		authMethod?: "api_key" | "oauth";
		oauthClientId?: string | null;
		oauthUserId?: string | null;
	};
};

export type Bill = {
	cost_cents: number;
	currency: string;
	usage?: Record<string, any>;
	upstream_id?: string | null;
	finish_reason?: string | null;
};

export type ExecutorCompletedResult = {
	kind: "completed";
	allowEmptySuccess?: boolean;
	// Stop retries and fallback when the executor cannot safely replay the request.
	terminal?: boolean;
	// Return a locally generated client error directly instead of treating it as an upstream failure.
	localClientError?: boolean;
	ir?:
		| IRChatResponse
		| IREmbeddingsResponse
		| IRModerationsResponse
		| IRRerankResponse
		| IRDecisionsResponse
		| IRExtractionResponse
		| IRImageGenerationResponse
		| IRAudioSpeechResponse
		| IRAudioTranscriptionResponse
		| IRAudioTranslationResponse
		| IRVideoGenerationResponse
		| IROcrResponse
		| IRParseResponse
		| IRMusicGenerateResponse;
	bill: Bill;
	upstream: Response;
	keySource?: "gateway" | "byok";
	byokKeyId?: string | null;
	mappedRequest?: string;
	/** Provider-signed receipt check for this response; settles once the body has been read. */
	providerReceipt?: Promise<ProviderReceiptCheck>;
	rawResponse?: any;
	timing?: {
		latencyMs?: number;
		generationMs?: number;
		upstreamStartMs?: number;
		requestBuildMs?: number;
		/** Wait for the workspace's Anthropic user profile before dispatch; set only when it was looked up. */
		userProfileMs?: number;
		upstreamFetchStartMs?: number;
		selectedUpstreamFetchStartMs?: number;
		upstreamHeadersMs?: number;
		transientRetryDelayMs?: number;
		upstreamRequestCount?: number;
		upstreamPollCount?: number;
		upstreamAuthCount?: number;
		upstreamPreflightCount?: number;
		upstreamMediaCount?: number;
	};
};

export type ExecutorStreamingResult = {
	kind: "stream";
	allowEmptySuccess?: boolean;
	stream: ReadableStream<Uint8Array>;
	streamAlreadyTransformed?: boolean;
	usageFinalizer: () => Promise<Bill | null>;
	// True when the finalizer reads usage from the upstream stream itself (Anthropic,
	// Bedrock Messages, Vertex Claude). The after-stage then bills from it, not from frames.
	usageFinalizerAuthoritative?: boolean;
	// The authoritative usage observed so far, read without ending the stream. Its usage
	// frames price from it so their cost matches what the finalizer will bill.
	usageSnapshot?: () => Bill["usage"] | null;
	bill: Bill;
	upstream: Response;
	keySource?: "gateway" | "byok";
	byokKeyId?: string | null;
	mappedRequest?: string;
	/** Provider-signed receipt check for this response; settles once the body has been read. */
	providerReceipt?: Promise<ProviderReceiptCheck>;
	rawResponse?: any;
	timing?: {
		latencyMs?: number;
		generationMs?: number;
		upstreamStartMs?: number;
		requestBuildMs?: number;
		/** Wait for the workspace's Anthropic user profile before dispatch; set only when it was looked up. */
		userProfileMs?: number;
		upstreamFetchStartMs?: number;
		selectedUpstreamFetchStartMs?: number;
		upstreamHeadersMs?: number;
		transientRetryDelayMs?: number;
		upstreamRequestCount?: number;
		upstreamPollCount?: number;
		upstreamAuthCount?: number;
		upstreamPreflightCount?: number;
		upstreamMediaCount?: number;
	};
};

export type ExecutorResult = ExecutorCompletedResult | ExecutorStreamingResult;

export type { ProviderReceiptCheck };

export type ProviderExecutor = (args: ExecutorExecuteArgs) => Promise<ExecutorResult>;

/** State of a provider's own image job. */
export type ImageJobState = "queued" | "in_progress" | "completed" | "failed";

export type ImageJobPollResult = {
	status: ImageJobState;
	/** Completed jobs: the provider's images, passed through as returned. */
	data?: Array<{ url?: string | null; b64Json?: string | null; revisedPrompt?: string | null }>;
	/** Completed jobs: billing meters, as the synchronous executor reports them. */
	usage?: Record<string, number>;
	/** Failed jobs: a safe error for the caller. */
	error?: { code: string; message: string };
};

/**
 * Optional capability: a provider that runs image generation as its own asynchronous job.
 * `submit` is a ProviderExecutor that only submits. On success it returns a completed
 * result whose `ir.nativeId` is the provider's job id and whose bill is zero; the job
 * is billed when it completes. `poll` reads the job once.
 */
export type ImageJobExecutor = {
	/** Provider model slugs that can run as jobs. */
	models: readonly string[];
	submit: ProviderExecutor;
	poll: (args: {
		nativeId: string;
		providerModelSlug: string | null;
		/** The credential the job was submitted with. */
		key: string;
		fetchImpl?: typeof fetch;
	}) => Promise<ImageJobPollResult>;
	/** The gateway's managed key for this provider. */
	gatewayKey: () => string | undefined;
};
