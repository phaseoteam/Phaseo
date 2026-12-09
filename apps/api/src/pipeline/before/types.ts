// Purpose: Pipeline module for the gateway request lifecycle.
// Why: Keeps stage-specific logic isolated and testable.
// How: Exposes helpers used by before/execute/after orchestration.

// Types for the "before" stage of the gateway pipeline
// These types represent data structures used for authentication, authorization,
// and context building before processing requests

import type { Timer } from "../telemetry/timer";
import type { Endpoint, RequestMeta } from "@core/types";
import type { PriceCard } from "../pricing";
import type { ProviderAdapter } from "@providers/types";
import type { ClassificationOutcome, ClassifierCall } from "../classification/request-classifiers";
import type {
    GatewayPluginExecutionMetadata,
    NormalizedGatewayPluginConfig,
} from "@/plugins/types";

/**
 * Represents the result of a gate check (authentication/authorization check)
 * Used for key validation, rate limiting, and credit checks
 */
export type GateCheck = {
    ok: boolean;
    reason: string | null;
    resetAt: string | null;
    now?: string | null;
    balanceNanos?: number | null;
    limitWindow?: "daily" | "weekly" | "monthly" | "lifetime" | null;
    limitMetric?: "requests" | "cost" | "soft_blocked" | null;
    currentValue?: number | null;
    limitValue?: number | null;
    /** The department whose budget was reached (`department_*` reasons only). */
    departmentId?: string | null;
    departmentName?: string | null;
    /** The spend guardrail whose limit was reached (`guardrail_*` reasons only). */
    guardrailId?: string | null;
    guardrailName?: string | null;
    /** shared: one counter for everything the assignment covers; each_key: this key's own counter. */
    guardrailCounting?: "shared" | "each_key" | null;
    buckets?: {
        daily?: {
            windowStart: string | null;
            requestsUsed: number;
            requestsLimit: number;
            costUsedNanos: number;
            costLimitNanos: number;
        };
        weekly?: {
            windowStart: string | null;
            requestsUsed: number;
            requestsLimit: number;
            costUsedNanos: number;
            costLimitNanos: number;
        };
        monthly?: {
            windowStart: string | null;
            requestsUsed: number;
            requestsLimit: number;
            costUsedNanos: number;
            costLimitNanos: number;
        };
    } | null;
    budgets?: Array<{
        id: string;
        interval: "daily" | "weekly" | "monthly" | "lifetime";
        limitNanos: number;
        usageNanos: number;
        remainingNanos: number;
        projectedUsageNanos: number;
        exceeded: boolean;
        windowStart: string | null;
        resetAt: string | null;
    }> | null;
    /** Department budgets the key counts toward (gateway_department_budget_status), even below their limit. */
    departmentBudgets?: Array<{
        id: string;
        departmentId: string;
        departmentName: string | null;
        interval: "daily" | "weekly" | "monthly";
        limitNanos: number;
        usageNanos: number;
        exceeded: boolean;
        windowStart: string | null;
        resetAt: string | null;
    }> | null;
};

/**
 * Metadata for Bring Your Own Key (BYOK) keys
 * Contains information about user-provided API keys for specific providers
 */
export type ByokKeyMeta = {
    id: string;
    providerId: string | null;
    fingerprintSha256: string;
    keyVersion: string | null;
    alwaysUse: boolean;
	routingMode?: "priority" | "balanced" | "fallback";
	sortOrder?: number;
	allowedModelSlugs?: string[] | null;
	allowedApiKeyIds?: string[] | null;
    /**
     * When gateway context preloads a decrypted BYOK key, we keep it here to
     * avoid re-fetching from the database inside each adapter.
     */
    key?: string | null;
    // Back-compat alias used by older executors.
    value?: string | null;
};

/**
 * Configuration for a preset (reusable gateway configuration)
 * Presets can include system prompts, model constraints, and default parameters
 */
export type PresetConfig = {
    // System prompt injection
    systemPrompt?: string | null;

    // Model constraints
    allowedModels?: string[] | null;
    defaultModel?: string | null;
    model?: string | null; // Alias for defaultModel

    // Provider routing
    allowedProviders?: string[] | null;
    deniedProviders?: string[] | null;
    provider?: {
        order?: string[] | null;
        only?: string[] | null;
        ignore?: string[] | null;
        requiredExecutionRegion?: string | null;
        requiredDataRegion?: string | null;
        requireZeroDataRetention?: boolean | null;
        requireTrustedExecution?: boolean | null;
        maxPrice?: {
            prompt?: number | string | null;
            completion?: number | string | null;
            image?: number | string | null;
            audio?: number | string | null;
            request?: number | string | null;
        } | null;
        preferredMinThroughput?: number | Record<string, number> | null;
        preferredMaxLatency?: number | Record<string, number> | null;
    } | null;

    // Default parameters (merged with request)
    defaultParams?: Record<string, any> | null;

    // Advanced routing
    providerPreferences?: Record<string, number> | null;
    routingMode?: "balanced" | "price" | "latency" | "throughput" | null;
    plugins?: NormalizedGatewayPluginConfig[] | null;
    responseCaching?: {
        enabled?: boolean | null;
        ttlSeconds?: number | null;
    } | null;
    /** Prompt template (messages with {{variables}}); see core/prompt-templates. */
    prompt?: unknown;
};

/**
 * Preset data returned from database
 */
export type PresetData = {
    id: string;
    name: string;
    slug: string | null;
    description: string | null;
    config: PresetConfig;
    visibility: "private" | "team" | "public";
    /** The published version that served the request (null for presets saved before versions). */
    versionId?: string | null;
    versionLabel?: string | null;
    /** The ref the request pinned ("v3", "production"), or null for the published version. */
    ref?: string | null;
};

export type ProviderRolloutStatus =
    | "active"
    | "beta"
    | "alpha"
    | "external"
    | "not_ready"
    | "gated"
    | "access_limited"
    | "region_limited"
    | "project_limited"
    | "paused"
    | "soft_blocked";

/** `deranked`: routable only as a last resort, after every other healthy provider. */
export type RoutingStatus =
    | "active"
    | "deranked"
    | "disabled";

export type CapabilityRoutingStatus = RoutingStatus | "internal_testing" | "coming_soon";

export type DataPolicyTier = "unknown" | "private" | "logs" | "trains";
export type ZdrEligibility = "unknown" | "eligible" | "ineligible" | "conditional";
export type DataRetentionMode = "unknown" | "none" | "transient" | "fixed" | "until_deleted";

export type EffectiveDataPolicy = {
    tier: DataPolicyTier;
    confidence: "unknown" | "confirmed" | "maybe";
    zdrEligibility: ZdrEligibility;
    retentionMode: DataRetentionMode;
    retentionDays: number | null;
    source: "provider" | "capability" | "capability_default";
    reason: string | null;
    evidenceUrl: string | null;
};

export type RouteAvailabilityPolicy = import("@/lib/config/routeAvailability").RouteAvailabilityPolicy;

/**
 * Snapshot of a provider's configuration and capabilities
 * Returned from the RPC call for gateway context
 */
export type GatewayProviderSnapshot = {
    accessScope?: "public" | "internal";
    providerId: string;
	credentialMode?: "managed_and_byok" | "byok_only";
    providerFamilyId?: string | null;
    offerScope?: "global" | "regional" | "specialized" | null;
    offerLabel?: string | null;
	dataPolicyVariant?: "standard" | "zdr" | null;
    apiModelId?: string | null;
    pricingKey?: string | null;
    providerStatus?: ProviderRolloutStatus | null;
    /** Explicit provider-model route opt-in that permits routing an external provider. */
    externalRoutingOverride?: boolean;
    providerRoutingStatus?: RoutingStatus | null;
    modelRoutingStatus?: RoutingStatus | null;
    capabilityStatus?: CapabilityRoutingStatus | null;
    residencyMode?:
        | "unknown"
        | "provider_managed"
        | "customer_selectable"
        | "account_selected"
        | null;
    executionRegions?: string[] | null;
    dataRegions?: string[] | null;
    zeroDataRetention?: boolean | null;
    /** Runs requests in a hardware-attested trusted execution environment (v2_providers.trusted_execution). */
    trustedExecution?: boolean | null;
    promptTrainingPolicy?:
        | "unknown"
        | "no_train"
        | "may_train"
        | "opt_out_available"
        | "enterprise_no_train"
        | null;
    dataPolicyTier?: "unknown" | "private" | "logs" | "trains" | null;
    dataPolicyConfidence?: "unknown" | "confirmed" | "maybe" | null;
    dataPolicyContractMode?:
        | "none"
        | "customer_agreement"
        | "enterprise_agreement"
        | null;
    streamCancellationSupport?: "supported" | "unsupported" | "unknown" | null;
    streamCancellationStopsProviderBilling?: boolean | null;
    streamCancellationUsageRecovery?: "authoritative" | "unknown" | null;
    streamCancellationEvidenceKind?: "provider" | "aggregator" | "none" | null;
    streamCancellationSourceUrl?: string | null;
    availabilityPolicy?: RouteAvailabilityPolicy | null;
    supportsEndpoint: boolean;
    baseWeight: number;
    byokMeta: ByokKeyMeta[];
    providerModelSlug: string | null;
    privateEndpoint?: {
        baseUrl: string;
        supportsResponses: boolean;
    } | null;
    quantizationScheme?: string | null;
    inputModalities?: string[] | null;
    outputModalities?: string[] | null;
    capabilityParams?: Record<string, any>;
    effectiveDataPolicy?: EffectiveDataPolicy;
    maxInputTokens?: number | null;
    maxOutputTokens?: number | null;
};

/**
 * Team enrichment data for observability (wide event pattern)
 * Following loggingsucks.com: One event should tell you everything about the user
 */
export type TeamEnrichment = {
    tier: string;
    created_at: string;
    account_age_days: number;
    balance_nanos: number;
    balance_usd: number;
    balance_is_low: boolean;
    total_requests: number | null;
    total_spend_nanos: number | null;
    total_spend_usd: number | null;
    spend_24h_nanos: number | null;
    spend_24h_usd: number | null;
    spend_7d_nanos: number | null;
    spend_7d_usd: number | null;
    spend_30d_nanos: number | null;
    spend_30d_usd: number | null;
    requests_1h: number | null;
    requests_24h: number | null;
};

export type TeamSettings = {
    routingMode: string | null;
    byokFallbackEnabled: boolean | null;
    betaChannelEnabled: boolean | null;
    alphaChannelEnabled?: boolean | null;
    cacheAwareRoutingEnabled?: boolean | null;
    /** Explicit consent to persist gateway request/response payloads. */
    ioLoggingEnabled?: boolean;
    ioLoggingIncludeProviderPayloads?: boolean;
    /** Explicit consent to contribute a deterministic prompt/response sample. */
    dataContributionEnabled?: boolean;
    dataContributionPolicyVersion?: string | null;
    dataContributionSampleRateBps?: number;
    dataContributionClassifierSampleRateBps?: number;
    dataContributionDiscountBps?: number;
    defaultPlugins?: NormalizedGatewayPluginConfig[] | null;
    billingMode: "wallet" | "invoice";
};

/**
 * API Key enrichment data for observability
 */
export type KeyEnrichment = {
    name: string | null;
    created_at: string;
    key_age_days: number;
    total_requests: number | null;
    total_spend_nanos: number | null;
    total_spend_usd: number | null;
    requests_today: number | null;
    spend_today_nanos: number | null;
    spend_today_usd: number | null;
    daily_limit_pct: number | null;
};

export type ContextFetchTelemetry = {
    catalogReadMs?: number;
    catalogCacheStatus?: "hit" | "miss" | "bypass";
    presetAccessMs?: number | null;
    privateModelMs?: number | null;
    byokHydrationMs?: number | null;
    /** model_miss: workspace and key data came from cache; only the model's routes and prices were loaded. */
    cacheStatus: "hit" | "miss" | "bypass" | "credit_refresh" | "model_miss";
    totalMs: number;
    keyVersionMs?: number | null;
    cacheReadMs?: number | null;
    creditRefreshMs?: number | null;
    rpcMs?: number | null;
    enrichMs?: number | null;
    cacheWriteMs?: number | null;
    /** Wait for the spend-limit coordinator's decision (enforce mode), set by guardContext. */
    spendLimitMs?: number | null;
    fallbackRemap?: boolean;
};

/**
 * Complete context data returned from the gateway RPC
 * Includes team info, gate checks, providers, and pricing
 */
export type GatewayContextData = {
    /** Absolute public-catalog deadline; never extend it when caching workspace composition. */
    publicCatalogExpiresAt?: number;
    workspaceId: string;
    endpoint?: Endpoint;
    resolvedModel?: string | null;
    preset?: PresetData | null;
    key: GateCheck;
    keyLimit: GateCheck;
    credit: GateCheck;
    providers: GatewayProviderSnapshot[];
    pricing: Record<string, PriceCard>;
    teamEnrichment?: TeamEnrichment | null;
    keyEnrichment?: KeyEnrichment | null;
    teamSettings?: TeamSettings | null;
    testingMode?: boolean;
    contextTelemetry?: ContextFetchTelemetry;
};

/**
 * A candidate provider for handling a request
 * Includes the adapter, weight, BYOK metadata, and pricing info
 */
export type ProviderCandidate = {
    accessScope?: "public" | "internal";
    providerId: string;
	credentialMode?: "managed_and_byok" | "byok_only";
    providerFamilyId?: string | null;
    offerScope?: "global" | "regional" | "specialized" | null;
    offerLabel?: string | null;
	dataPolicyVariant?: "standard" | "zdr" | null;
    apiModelId?: string | null;
    pricingKey?: string | null;
    providerStatus?: ProviderRolloutStatus | null;
    /** Explicit provider-model route opt-in that permits routing an external provider. */
    externalRoutingOverride?: boolean;
    providerRoutingStatus?: RoutingStatus | null;
    modelRoutingStatus?: RoutingStatus | null;
    capabilityStatus?: CapabilityRoutingStatus | null;
    residencyMode?:
        | "unknown"
        | "provider_managed"
        | "customer_selectable"
        | "account_selected"
        | null;
    executionRegions?: string[] | null;
    dataRegions?: string[] | null;
    zeroDataRetention?: boolean | null;
    /** Runs requests in a hardware-attested trusted execution environment (v2_providers.trusted_execution). */
    trustedExecution?: boolean | null;
    promptTrainingPolicy?:
        | "unknown"
        | "no_train"
        | "may_train"
        | "opt_out_available"
        | "enterprise_no_train"
        | null;
    dataPolicyTier?: "unknown" | "private" | "logs" | "trains" | null;
    dataPolicyConfidence?: "unknown" | "confirmed" | "maybe" | null;
    dataPolicyContractMode?:
        | "none"
        | "customer_agreement"
        | "enterprise_agreement"
        | null;
    streamCancellationSupport?: "supported" | "unsupported" | "unknown" | null;
    streamCancellationStopsProviderBilling?: boolean | null;
    streamCancellationUsageRecovery?: "authoritative" | "unknown" | null;
    streamCancellationEvidenceKind?: "provider" | "aggregator" | "none" | null;
    streamCancellationSourceUrl?: string | null;
    availabilityPolicy?: RouteAvailabilityPolicy | null;
    adapter: ProviderAdapter;
    baseWeight: number;
    byokMeta: ByokKeyMeta[];
    pricingCard: PriceCard | null;
    providerModelSlug: string | null;
    privateEndpoint?: {
        baseUrl: string;
        supportsResponses: boolean;
    } | null;
    quantizationScheme?: string | null;
    inputModalities?: string[] | null;
    outputModalities?: string[] | null;
    capabilityParams?: Record<string, any>;
    effectiveDataPolicy?: EffectiveDataPolicy;
    maxInputTokens?: number | null;
    maxOutputTokens?: number | null;
};

export type ParamRoutingDiagnostics = {
    requestedParams: string[];
    unknownParams: string[];
    providerCountBefore: number;
    providerCountAfter: number;
    perParamSupport: Array<{
        param: string;
        supportedProviders: string[];
        unsupportedProviders: string[];
        unknownProviders: string[];
    }>;
    droppedProviders: Array<{
        providerId: string;
        unsupportedParams: string[];
    }>;
    filteringStages: Array<{
        stage:
            | "param_support"
            | "param_preference"
            | "param_values"
            | "provider_docs"
            | "response_format"
            | "structured_outputs"
            | "token_limits";
        beforeCount: number;
        afterCount: number;
        droppedProviders: string[];
    }>;
};

export type ProviderCandidateBuildDiagnostics = {
    totalProviders: number;
    supportsEndpointCount: number;
    droppedUnsupportedEndpoint: string[];
    droppedMissingAdapter: Array<{
        providerId: string;
        endpoint: Endpoint;
    }>;
    candidateCount: number;
};

export type ProviderEnablementDiagnostics = {
    capability: string;
    providersBefore: string[];
    providersAfter: string[];
    dropped: Array<{
        providerId: string;
        reason:
            | "capability_disabled"
            | "adapter_missing"
            | "pricing_missing"
            | "service_tier_unsupported"
            | "hosted_tool_unsupported";
    }>;
};

export type ProviderAttemptLog = {
	lifecycle_span_id?: string;
    attempt_number: number;
    started_at_unix_ms?: number | null;
    provider: string;
    endpoint: Endpoint;
    model: string;
    api_model_id?: string | null;
    provider_model_slug?: string | null;
    outcome:
        | "success"
        | "upstream_non_2xx"
        | "error"
        | "retryable_error"
		| "rate_limited"
        | "blocked"
        | "no_pricing"
        | "unsupported_executor";
    type?: string | null;
    duration_ms: number;
    status?: number | null;
    status_text?: string | null;
    retryable?: boolean | null;
    key_source?: "gateway" | "byok" | null;
    byok_key_id?: string | null;
    credential_phase?: "priority_byok" | "balanced_byok" | "gateway" | "fallback_byok";
    upstream_url?: string | null;
    upstream_error_code?: string | null;
    upstream_error_type?: string | null;
    upstream_error_message?: string | null;
    upstream_error_description?: string | null;
    upstream_error_param?: string | null;
    upstream_payload_preview?: string | null;
    response_kind?: "completed" | "stream" | null;
    was_probe?: boolean;
    fallback_attempted?: boolean;
    request_build_ms?: number | null;
    upstream_headers_ms?: number | null;
	time_to_upstream_request_ms?: number | null;
	upstream_request_count?: number | null;
	upstream_poll_count?: number | null;
	upstream_auth_count?: number | null;
	upstream_preflight_count?: number | null;
	upstream_media_count?: number | null;
    retry_delay_ms?: number | null;
    /**
     * What this attempt says about the provider (see pipeline/execute/attempt-health.ts).
     * Updated before audit when the served stream breaks or the output is empty.
     */
    health_class?: import("@pipeline/execute/attempt-health").AttemptHealthClass;
    /** Why the attempt got its class (null for a plain success); see attempt-health.ts. */
    health_reason?: import("@pipeline/execute/attempt-health").AttemptHealthReason | null;
};

export type WorkspacePolicy = {
    providerAllowlist: string[] | null;
    providerBlocklist: string[] | null;
    allowedApiModels: string[] | null;
    blockedApiModels?: string[] | null;
    promptInjectionAction: PromptInjectionAction | null;
    promptInjectionGuardrailIds: string[];
    sensitiveInfoRules: SensitiveInfoRule[];
    sensitiveInfoGuardrailIds: string[];
	privacyEnablePaidMayTrain?: boolean;
	privacyEnableFreeMayTrain?: boolean;
	privacyEnableInputOutputLogging?: boolean;
	privacyZdrOnly?: boolean;
	/** The key's `never_store_content`: no request or response content is kept or forwarded. */
	neverStoreContent?: boolean;
	/** The key's `connections_enabled`: requests with it may use its creator's connected MCP servers. */
	connectionsEnabled?: boolean;
	accountPolicyApplied?: boolean;
    enforceAllowed: boolean;
    activeGuardrailIds: string[];
    dynamicRoute?: import("./dynamic-routes").DynamicRoutePolicy | null;
};

export type GuardrailAction = "flag" | "redact" | "block";

export type PromptInjectionAction = GuardrailAction;
export type SensitiveInfoAction = GuardrailAction;

export type SensitiveInfoBuiltinRuleId =
    | "email_address"
    | "phone_number"
    | "ssn"
    | "credit_card_number"
    | "ip_address"
    | "person_name"
    | "physical_address";

export type SensitiveInfoBuiltinRule = {
    id: SensitiveInfoBuiltinRuleId;
    kind: "builtin";
    action: SensitiveInfoAction;
};

export type SensitiveInfoCustomRule = {
    id: string;
    kind: "custom";
    action: SensitiveInfoAction;
    name: string;
    pattern: string;
    flags?: string | null;
};

export type SensitiveInfoRule = SensitiveInfoBuiltinRule | SensitiveInfoCustomRule;

export type GuardrailEnforcementDetection = {
    detectorId: string;
    category: string;
    variant: "regex" | "typoglycemia" | "base64" | "hex" | "spaced" | "entity_heuristic";
};

export type GuardrailEnforcement = {
    source: "prompt_injection" | "sensitive_info" | "multiple";
    action: GuardrailAction;
    detectionCount: number;
    redactionCount: number;
    guardrailIds: string[];
    detections: GuardrailEnforcementDetection[];
};

export type GuardrailEnforcementPayload = GuardrailEnforcement & {
    actions: GuardrailAction[];
    blocked: boolean;
    flagged: boolean;
    redacted: boolean;
    detection_count: number;
    redaction_count: number;
    guardrail_ids: string[];
    detectors: Array<{
        detector_id: string;
        category: string;
        variant: GuardrailEnforcementDetection["variant"];
    }>;
};

export type ResponseCacheDiagnostics = {
    enabled: boolean;
    status: "bypass" | "miss" | "hit";
    reason: string | null;
    key: string | null;
    fingerprint: string | null;
    ttlSeconds: number | null;
    ttlSource: string | null;
    createdAt?: string | null;
    ageMs?: number | null;
    providerId?: string | null;
};

export type SearchObservabilityResultItem = {
    type: string | null;
    title: string | null;
    url: string | null;
    snippet: string | null;
};

export type SearchObservabilityCitation = {
    type: string | null;
    title: string | null;
    url: string | null;
    text: string | null;
};

export type ManagedSearchObservabilityEntry = {
    provider: string | null;
    query: string | null;
    requestId: string | null;
    searchType: string | null;
    resultCount: number;
};

export type NativeSearchObservabilityEntry = {
    type: string | null;
    query: string | null;
    status: string | null;
};

export type SearchObservability = {
    usedNativeWebSearch: boolean;
    usedManagedWebSearch: boolean;
    resultCount: number;
    citationCount: number;
    results: SearchObservabilityResultItem[];
    citations: SearchObservabilityCitation[];
    nativeSearches: NativeSearchObservabilityEntry[];
    managedSearches: ManagedSearchObservabilityEntry[];
};

export type ManagedWebFetchObservabilityEntry = {
    provider: string | null;
    url: string | null;
    finalUrl: string | null;
    title: string | null;
    status: number | null;
    contentType: string | null;
    returnedChars: number;
    truncated: boolean;
};

export type WebFetchObservability = {
    requestCount: number;
    fetches: ManagedWebFetchObservabilityEntry[];
};

/**
 * A model call a server tool made for the request (advisor, subagent, fusion panel), priced on the
 * called model's own route rather than the main model's card. Image generation is priced by
 * meta.serverToolPricing.
 */
export type ServerToolSubCallCharge = {
    kind: "advisor";
    model: string;
    provider: string;
    keySource: "gateway" | "byok";
    totalNanos: number;
    currency: string;
    inputTokens?: number;
    outputTokens?: number;
};

/**
 * The main context object passed through the entire pipeline
 * Contains all information needed for request processing
 */
export type PipelineContext = {
	/** Charges for model calls server tools made during this request, added to its bill. */
	serverToolSubCallCharges?: ServerToolSubCallCharge[];
	/**
	 * Why uncollectedChargeNanos was not collected: the wallet refused the debit (a definite, known unpaid amount), or the debit's outcome
	 * is unknown after every retry (a transport error or lost response).
	 */
	uncollectedChargeReason?: "wallet_refused" | "wallet_not_found" | "persistence_failed";
	/** The round-by-round bill of a successful multi-round server-tool response, charged instead of the aggregate. */
	serverToolRoundsBill?: import("../after/server-tool-charges").ServerToolRoundsBill | null;
	/**
	 * What a server-tool request that then failed was charged for its completed rounds. The
	 * failure row carries it and counts it against spend limits instead of releasing them.
	 */
	serverToolPartialCharge?: {
		costNanos: number;
		currency: string;
		usage: Record<string, unknown>;
		pricingLines: unknown[];
		/** Completed rounds that could not be priced, recorded for reconciliation. */
		unpricedRounds?: unknown[];
		/** What should have been charged when the wallet charge did not go through (costNanos is 0). */
		expectedNanos?: number;
		/** Set by the writer that persists the failure row; only it settles spend limits. */
		persistedBy?: "failure_audit" | "error_handler";
	} | null;
	/** Authenticated key owner or OAuth user; never use caller attribution for quotas. */
	quotaUserId?: string | null;
	/** Who may use connected MCP servers on this request, and how their results are guarded (mcp-gateway-tools.ts). */
	mcpAccess?: {
		userId: string | null;
		connectionsAllowed: boolean;
		/** Why connections are refused: an OAuth token without connections:use, or a key without the setting. */
		connectionsDenial?: "oauth_scope" | "key_setting" | null;
		promptInjectionAction: GuardrailAction | null;
	};
	/** Guardrails active for this key or OAuth user; selects guardrail rate limit policies. */
	activeGuardrailIds?: string[];
	/**
	 * Admission ID for rate limit policies when it differs from `billingRequestId`:
	 * model fallbacks of one HTTP request reuse the primary attempt's admission.
	 */
	rateLimitAdmissionId?: string;
	/**
	 * Spend-limit coordinator admission (GATEWAY_SPEND_LIMIT_DO_MODE = "enforce" only). Recorded on
	 * success, released on failure; one never settled stops holding allowance on its own.
	 */
	spendAdmission?: import("@core/spend-limits").SpendAdmission | null;
	/** Concurrency slots this HTTP request holds; shared by its fallback attempts and released by the entrypoint. */
	rateLimitConcurrency?: import("@core/customer-rate-limits").ConcurrencyLeases;
    /** Request-owned diagnostics; never cache or serialize. Not enabled by public headers. */
    gatewayTimingTrace?: import("../telemetry/gateway-trace").GatewayTimingTrace;
    /** Request-owned persistence barrier; never cache or serialize this field. */
    creditCacheWrites?: Promise<void>[];
    endpoint: Endpoint;
    capability: string;
    /** Server-owned idempotency key for this billable pipeline execution. */
    billingRequestId: string;
    /**
     * The bill a delivered request meant to charge when every charge attempt failed (one-off or a
     * stepped request's final total). Its failure row records it as expected_cost_nanos; spend limits
     * count it as if it had been charged.
     */
    uncollectedChargeNanos?: number;
    /**
     * What the database holds as charged for this request after those attempts failed (read back
     * from gateway_request_charges: a debit can commit while every response is lost). The failure
     * row records it as cost_nanos. Null when it could not be read.
     */
    confirmedChargeNanos?: number | null;
    /** Where confirmedChargeNanos came from: the charge row, or the last checkpoint sent. */
    confirmedChargeSource?: "database" | "last_checkpoint";
    /**
     * The HTTP request's position in the workspace's monthly BYOK allowance, shared by its model
     * fallbacks (each has its own billingRequestId), so the request counts once and is free or
     * pays the fee as one request.
     */
    byokAllowanceId?: string;
    requestId: string;
    protocol?: string;
    providerCapabilitiesBeta?: boolean;
    meta: RequestMeta;
    rawBody: any;
    /**
     * Request body before guardrail redaction, kept non-enumerable so it is never
     * serialized. Model fallbacks re-send it so guardrails rerun per attempt.
     */
    readonly retryRawBody?: unknown;
    body: any;
    requestedModel: string;
    model: string;
    workspaceId: string;
    stream: boolean;
    strictness?: "off" | "warn" | "error";
    requestPath?: string;
    requestedParams?: string[];
    paramRoutingDiagnostics?: ParamRoutingDiagnostics;
    providerCandidateBuildDiagnostics?: ProviderCandidateBuildDiagnostics;
    providerEnablementDiagnostics?: ProviderEnablementDiagnostics;
    plugins?: NormalizedGatewayPluginConfig[];
    pluginExecutions?: GatewayPluginExecutionMetadata[];
    providers: ProviderCandidate[];
    pricing: Record<string, PriceCard>;
    gating: {
        key: GateCheck;
        keyLimit: GateCheck;
        credit: GateCheck;
    };
    preset?: {
        id: string;
        name: string;
        slug?: string | null;
        config: PresetConfig;
        versionId?: string | null;
        versionLabel?: string | null;
        ref?: string | null;
    } | null;
    /** Set when the preset rendered a prompt template; variable values are not kept. */
    promptTemplate?: ({ presetId: string; presetSlug: string | null; versionLabel: string | null; ref: string | null } & import("./promptTemplate").PromptTemplateApplication) | null;
    internal?: boolean;
    /** The calling key never has its content stored: no I/O log, cached response, detailed telemetry or broadcast content. */
    neverStoreContent?: boolean;
    /**
     * Zero data retention applies (the workspace setting, one of the key's guardrails, or the
     * request's own `require_zero_data_retention`): no I/O log, cached response, data
     * contribution sample or detailed telemetry content.
     */
    zeroDataRetention?: boolean;
    /**
     * The request's own limits on where its content may go (requestDataLimits),
     * read before a provider-qualified model pins its provider, for other gateway
     * requests that send the same content (request classifiers).
     */
    contentDataLimits?: Record<string, unknown> | null;
    /** Classifies this request with the caller's credentials during the success audit. */
    requestClassifierCall?: ClassifierCall;
    /** Set on the in-process classifier call itself: never classified, not rate limited. */
    classifierSubrequest?: boolean;
    /** Per-classifier outcomes, kept in detail_metadata.classifications. */
    requestClassifications?: ClassificationOutcome[] | null;
    timing?: Record<string, number>;
    timer?: Timer;
    routingDiagnostics?: Record<string, any> | null;
    guardrailEnforcement?: GuardrailEnforcementPayload | null;
    searchObservability?: SearchObservability | null;
    webFetchObservability?: WebFetchObservability | null;
    /** Executions of gateway-managed tools; persisted only in the opt-in R2 I/O log. */
    serverToolTrace?: Array<{
        round: number;
        durationMs: number;
        calls: Array<{
			spanId?: string;
            id: string;
            name: string;
            arguments?: string;
            output?: unknown;
            isError?: boolean;
        }>;
    }>;
	/** Bounded ordered metadata; persisted only with opt-in retained I/O. */
	lifecycle?: import("../lifecycle").RequestLifecycle;
	lifecycleParentSpanId?: string;
	lifecycleProviderSpanId?: string;
    responseCache?: ResponseCacheDiagnostics | null;
    attemptErrors?: Array<Record<string, unknown>>;
    providerAttempts?: ProviderAttemptLog[];
    credentialPlan?: Array<{
        attempt_number: number;
        provider: string;
        credential_phase: "priority_byok" | "balanced_byok" | "gateway" | "fallback_byok";
        key_source: "gateway" | "byok";
        byok_key_id: string | null;
    }>;
    // Enrichment data for observability (wide events)
    teamEnrichment?: TeamEnrichment | null;
    keyEnrichment?: KeyEnrichment | null;
    teamSettings?: TeamSettings | null;
    routingMode?: string | null;
    keyId?: string | null;
    testingMode?: boolean;
    billableInternalTesting?: boolean;
    /** Scope used to load the selected route's pricing context. */
    pricingInternalOnly?: boolean;
    internalPricingAvailable?: boolean;
};
