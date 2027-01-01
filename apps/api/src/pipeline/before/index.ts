import { admissionSpans } from "../telemetry/request-receipt";
// lib/gateway/before/index.ts
// Purpose: Before-stage helpers for auth, validation, and context building.
// Why: Keeps pre-execution logic centralized and consistent.
// How: Orchestrates auth, validation, and context loading to build PipelineContext.

import * as z from "zod";
import { getBindings } from "@/runtime/env";
import { getAutoRoutingFeatureGateName, isAutoRoutingAccessEnabled, isModelSuccessorRedirectAccessEnabled } from "@core/feature-flags";
import { keyIdIsOAuthClientId } from "@core/request-key";
import { schemaFor } from "@core/schemas";
import type { Endpoint, RequestBetaOptions, RequestMeta } from "@core/types";
import type { PipelineContext, WorkspacePolicy } from "./types";
import { guardAuth, guardJson, guardZod, guardModel, guardContext, makeMeta, normalizeReturnFlag } from "./guards";
import { createSpendLimitSlot, releaseSpend, slotAdmission, type SpendLimitSlot } from "@core/spend-limits";
import { err } from "./http";
import {
    MAX_REQUEST_MODEL_FALLBACKS,
    REQUEST_MODEL_FALLBACKS_FIELD,
    parseRequestModelFallbacks,
    withoutRequestModelFallbacks,
} from "./requestModelFallbacks";
import { reviewedMcpRunMatches } from "./mcp-inference";
import { Timer } from "../telemetry/timer";
import { prefetchAnthropicUserProfile } from "@core/anthropic-user-profiles";
import { resolveCapabilityFromEndpoint } from "@/lib/config/capabilityToEndpoints";
import { validateCapabilities } from "./capabilityValidation";
import { isDebugAllowed } from "../debug";
import { EXECUTORS_BY_PROVIDER, isProviderCapabilityEnabled, normalizeCapability } from "@/executors";
import { adapterFor } from "@/providers/index";
import type { ProviderEnablementDiagnostics } from "./types";
import {
	isPerfGatewayEndpointAllowed,
	isTestingModeRequested,
	resolvePerfGatewayAccess,
	resolveTestingMode,
} from "./testingMode";
import { normalizeGatewayPlugins, resolveGatewayPlugins } from "@/plugins/normalize";
import { findUnknownGatewayPluginIds } from "@/plugins/registry";
import { applyServerToolPlugins } from "@/plugins/server-tool-plugins";
import { resolveHostedTools } from "./hostedTools";
import { filterBackgroundWindowCandidates, isDiscountedCompletionWindow, normalizeFlexWindowRequest } from "@core/background-windows";
import { validateSynchronousTextServiceTierRequest } from "./serviceTierValidation";
import { withoutNullTextParams } from "./textParamPolicy";
import { applyPresetPromptTemplate, capabilityViewOfTemplatedRequest, collectTemplateVariableTargets, extractPromptReference, withoutMessagesPlaceholder, type PromptTemplateApplication } from "./promptTemplate";
import { normalizeLegacySpeedModel } from "./legacySpeedModels";
import {
	applyProviderQualifiedModelConstraint,
	canonicalizeProviderQualifiedModelRequest,
	filterProviderQualifiedModelCandidates,
	filterQuantizationCandidates,
	collectUnsupportedRoutingFields,
	getEffectiveRoutingHints,
	normalizeRequestRoutingBody,
	requestDataLimits,
	validateProviderQualifiedModelProvider,
	withRequestDataLimits,
} from "../requestRouting";
import { fetchWorkspacePolicy, applyWorkspacePolicy, providerPermittedByPolicy } from "./workspacePolicy";
import { normalizeSvgAuthorModel, resolveSvgAuthor } from "@providers/openai/endpoints/images-svg";
import { validateMusicRequestFeatures } from "./musicRequestValidation";
import {
    findModelSuccessor,
    findWorkspaceModelSuccessor,
    loadSuccessorRedirectPolicy,
    successorRedirectEnabled,
    successorRedirectTarget,
    workspaceSuccessorOverride,
    type ModelSubstitution,
} from "./modelSuccessor";
import { getWebhookEndpointSigningConfig } from "@core/webhook-endpoints";
import { parseRequestLabels } from "./request-labels";
import { isClassifierSubrequest } from "../classification/request-classifiers";
import { generatePublicId } from "./genId";
import { applyDeploymentRegionPolicy, validateRegionalTextRequest } from "./deployment-region";
import {
    applyDynamicRouteToBody,
    dynamicRouteMayRequireTrustedExecution,
    evaluateDynamicRoute,
    selectDynamicRouteContextModels,
    suppressDynamicRouteModelOverrides,
    type DynamicRouteEvaluation,
} from "./dynamic-routes";
import {
	AUTO_ROUTER_RESIDENCY_REJECTION,
	autoRouterNeedsZeroDataRetention,
	autoRouterZdrAllowsSafetyRetention,
	autoRouterResidencyRequirement,
	autoRouterUnmetResidency,
	buildAutoRouterCandidateEvidence,
	applyAutoRouterHardRequirements,
	deterministicAutoRouterClassification,
	isAutoRouterModel,
	loadAutoRouterBenchmarks,
	loadManagedAutoRouterCandidates,
	loadWorkspaceAutoRouterConfig,
	providersMeetingResidency,
	selectAutoRouterModel,
	unmetResidencyKeys,
	type AutoRouterResidencyKey,
	type AutoRouterClassification,
	type AutoRouterEvaluation,
} from "./auto-router";

function resolveRequestRoutingModeOverride(
    body: any,
    fallback: string | null,
): string | null {
    const requestedMode = getEffectiveRoutingHints(body).requestedMode;
    if (typeof requestedMode !== "string") return fallback;

    const normalized = requestedMode.trim().toLowerCase();
    if (
        normalized === "price" ||
        normalized === "pricing" ||
        normalized === "cost"
    ) {
        return "price";
    }
    if (normalized === "latency" || normalized === "speed") {
        return "latency";
    }
    if (normalized === "throughput" || normalized === "tps") {
        return "throughput";
    }
    if (normalized === "balanced" || normalized === "default") {
        return "balanced";
    }
    return fallback;
}

/** Captures a promise's outcome so a result that is never awaited cannot become an unhandled rejection. */
function settle<T>(promise: Promise<T>): Promise<{ value: T } | { error: unknown }> {
	return promise.then((value) => ({ value }), (error: unknown) => ({ error }));
}

function objectOrEmpty(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
        ? { ...(value as Record<string, unknown>) }
        : {};
}

function requiredExecutionParams(endpoint: Endpoint): string[] {
	return endpoint === "chat.completions" || endpoint === "completions" || endpoint === "responses" || endpoint === "messages"
		? ["stream"]
		: [];
}

/**
 * Asks routing for zero data retention when the key's policy requires it: the workspace baseline
 * guardrail or one of the key's guardrails (the auto router uses the same rule).
 */
function applyWorkspacePrivacyRoutingDefaults(
    body: any,
    workspacePolicy: Pick<WorkspacePolicy, "privacyZdrOnly" | "privacyZdrAllowSafetyRetention"> | null | undefined,
): any {
    // A workspace that allows safety retention under ZDR is enforced by applyWorkspacePolicy alone,
    // which lets confirmed safety-retention routes through; a request-level ZDR flag would drop them.
    if (!workspacePolicy?.privacyZdrOnly || workspacePolicy.privacyZdrAllowSafetyRetention === true) return body;
    return {
        ...body,
        routing: {
            ...objectOrEmpty(body?.routing),
            require_zero_data_retention: true,
            zdr: true,
        },
    };
}

function hasItems(value: unknown): boolean {
    return Array.isArray(value) && value.length > 0;
}

// Plain-words reasons for routes the workspace privacy settings skipped, in the order shown.
const DATA_HANDLING_SKIP_REASONS: Array<[reasons: string[], label: string]> = [
	[["data_policy_unverified"], "data policy not yet checked by Phaseo"],
	[["data_policy_unknown"], "no data policy on file"],
	[["zdr_required"], "no zero data retention"],
	[["input_output_logging_disabled"], "keeps prompt logs"],
	[["safety_retention_disabled"], "keeps prompts for safety checks"],
	[["paid_training_disabled", "free_training_disabled"], "may train on prompts"],
];

/** Says how many routes were skipped and why, so the user knows which privacy setting to change. */
function describeDataHandlingBlock(dropped: Array<{ reason?: unknown }>): string {
	const parts: string[] = [];
	for (const [reasons, label] of DATA_HANDLING_SKIP_REASONS) {
		const count = dropped.filter((entry) => reasons.includes(String(entry.reason))).length;
		if (count > 0) parts.push(`${label}: ${count}`);
	}
	const total = dropped.length;
	const routes = total === 1 ? "1 route was" : `${total} routes were`;
	return `No provider route meets this workspace's privacy settings. ${routes} skipped${parts.length ? ` (${parts.join(", ")})` : ""}. Review them at https://phaseo.app/settings/privacy.`;
}

function classifyWorkspaceProviderFilterFailure(diagnostics: {
    providerAllowlist: string[];
    providerAllowlistConfigured?: boolean;
    providerBlocklist: string[];
    requestProviderOnly: string[];
    requestProviderIgnore: string[];
    activeGuardrailIds: string[];
    allowedApiModels: string[];
	droppedByPrivacy?: unknown[];
    beforeCount: number;
}): {
	code: "validation_error" | "guardrail_blocked";
    errorType: "user" | "system";
    errorOrigin: "user" | "gateway";
    operationalKind: string;
    reason: string;
	description: string;
	keyword: string;
} {
    const hasRequestProviderFilter =
        hasItems(diagnostics.requestProviderOnly) ||
        hasItems(diagnostics.requestProviderIgnore);
    const hasWorkspaceProviderFilter =
        hasItems(diagnostics.providerAllowlist) ||
        diagnostics.providerAllowlistConfigured === true ||
        hasItems(diagnostics.providerBlocklist) ||
        hasItems(diagnostics.activeGuardrailIds) ||
        hasItems(diagnostics.allowedApiModels);

    if (hasRequestProviderFilter && !hasWorkspaceProviderFilter) {
        return {
			code: "validation_error",
            errorType: "user",
            errorOrigin: "user",
            operationalKind: "request_provider_filter_no_match",
            reason: "request_provider_filter_no_match",
			description: "The request provider filters did not match any available routes",
			keyword: "request_provider_filter_no_match",
        };
    }

	if (hasItems(diagnostics.droppedByPrivacy)) {
		return {
			code: "guardrail_blocked",
			errorType: "user",
			errorOrigin: "user",
			operationalKind: "data_handling_policy_no_routes",
			reason: "data_handling_policy_no_routes",
			description: describeDataHandlingBlock(diagnostics.droppedByPrivacy as Array<{ reason?: unknown }>),
			keyword: "no_routes_after_data_handling_policy",
		};
	}

    if (hasWorkspaceProviderFilter) {
        return {
			code: "guardrail_blocked",
            errorType: "user",
            errorOrigin: "user",
			operationalKind: "provider_restricted_by_policy",
			reason: "provider_restricted_by_policy",
			description: "All provider routes for this model are blocked by a workspace policy or guardrail",
			keyword: "no_providers_after_route_access_policy",
        };
    }

    return {
		code: "validation_error",
        errorType: "system",
        errorOrigin: "gateway",
        operationalKind:
            diagnostics.beforeCount > 0
                ? "gateway_provider_availability_gap"
                : "gateway_provider_candidate_gap",
        reason:
            diagnostics.beforeCount > 0
                ? "gateway_provider_availability_gap"
                : "gateway_provider_candidate_gap",
		description: "No gateway provider routes are currently available for this request",
		keyword: "no_gateway_provider_routes",
    };
}

/**
 * BEFORE STAGE
 * - AuthN + team lookup
 * - Parse & validate body
 * - Credit / key checks via RPC
 * - Build PipelineContext (single source of truth for downstream)
 */
/**
 * Returned with a before-stage failure when the requested model has no
 * provider and the request lists its own fallback models: the caller tries
 * those models in order instead of returning the failure straight away.
 */
export type UnservedModelFallback = {
    model: string;
    requestId: string;
    retryRawBody: unknown;
    models: string[];
};

export type BeforeRequestObservabilitySnapshot = {
    requestPayload: unknown;
    requestedModel: string | null;
    model?: string | null;
    /** The authenticated key, so failures before the context exists still apply its data policy. */
    workspaceId?: string | null;
    apiKeyId?: string | null;
    /**
     * The request's preset requires zero data retention, which the raw payload doesn't show,
     * so failures before the context exists still keep the request's content out.
     */
    zeroDataRetention?: boolean;
};

type BeforeRequestOptions = {
    dynamicRouteModelOverride?: string | null;
	/** Replaces the request `model` for a request-level `models` fallback attempt. */
	requestModelOverride?: string | null;
	/**
	 * Whether an unserved model may be redirected to its approved successor.
	 * Defaults to true unless the request lists fallback models: the
	 * customer's own list is tried first, and the successor only applies to
	 * the last model in it.
	 */
	allowModelSuccessor?: boolean;
	autoRouterModelOverride?: string | null;
	autoRouterClassificationOverride?: AutoRouterClassification | null;
	classifyAutoRouterRequest?: (args: {
		endpoint: Endpoint;
		body: unknown;
	}) => Promise<AutoRouterClassification | null>;
    onObservabilitySnapshot?: (snapshot: BeforeRequestObservabilitySnapshot) => void;
};
type BeforeRequestResult =
    | { ok: true; ctx: PipelineContext }
    | { ok: false; response: Response; unservedModelFallback?: UnservedModelFallback };

export async function beforeRequest(
    req: Request,
    endpoint: Endpoint,
    timer: Timer,
    zodSchema: z.ZodTypeAny | null = schemaFor(endpoint),
    options?: BeforeRequestOptions,
): Promise<BeforeRequestResult> {
    // Enforce mode: the request's spend-limit admission, decided at most once by guardContext.
    // It rides on the context when the request proceeds and is released when it stops here.
    const spendLimit = createSpendLimitSlot();
    let result: BeforeRequestResult;
    try {
        result = await runBeforeRequest(req, endpoint, timer, zodSchema, options, spendLimit);
    } catch (error) {
        releaseSpend(await slotAdmission(spendLimit));
        throw error;
    }
    if (!spendLimit.decision) return result;
    const admission = await slotAdmission(spendLimit);
    if (result.ok) result.ctx.spendAdmission = admission;
    else releaseSpend(admission);
    return result;
}

async function runBeforeRequest(
    req: Request,
    endpoint: Endpoint,
    timer: Timer,
    zodSchema: z.ZodTypeAny | null,
    options: BeforeRequestOptions | undefined,
    spendLimit: SpendLimitSlot,
): Promise<BeforeRequestResult> {
    const requestStartedAtMs = timer.startedAtMs();

    // 1) Auth
    const a = await timer.span("guardAuth", () => guardAuth(req));
    for (const [name, ms] of Object.entries(admissionSpans(req) ?? {})) timer.record(name, ms);
    if (!a.ok) return a as { ok: false; response: Response };
    const { requestId, workspaceId, apiKeyId, apiKeyRef, apiKeyKid, userId, internal } = a.value;
    // Each report adds to the last, so a later model never drops an earlier ZDR flag.
    let observabilitySnapshot: BeforeRequestObservabilitySnapshot = { requestPayload: null, requestedModel: null, workspaceId, apiKeyId };
    const reportObservability = (snapshot: Partial<Omit<BeforeRequestObservabilitySnapshot, "workspaceId" | "apiKeyId">>) => {
        observabilitySnapshot = { ...observabilitySnapshot, ...snapshot };
        options?.onObservabilitySnapshot?.(observabilitySnapshot);
    };
    reportObservability({ requestPayload: null, requestedModel: null });
	const bindings = getBindings();
	const perfGatewayAccess = resolvePerfGatewayAccess({
		environment: bindings.ENV,
		allowedWorkspaceId: bindings.GATEWAY_PERF_WORKSPACE_ID,
		workspaceId,
	});
	if (!perfGatewayAccess.allowed) {
		return {
			ok: false,
			response: err("unauthorised", {
				reason: perfGatewayAccess.reason,
				request_id: requestId,
				workspace_id: workspaceId,
			}),
		};
	}
	if (!isPerfGatewayEndpointAllowed({
		perfEnvironment: perfGatewayAccess.perfEnvironment,
		allowedEndpoints: bindings.GATEWAY_PERF_ALLOWED_ENDPOINTS,
		endpoint,
	})) {
		return {
			ok: false,
			response: err("not_supported", {
				reason: "perf_endpoint_not_allowed",
				endpoint,
				request_id: requestId,
				workspace_id: workspaceId,
			}),
		};
	}

    // 2) JSON (raw body for tracing + schema guard)
    const j = await timer.span("guardJson", () =>
        guardJson(req, workspaceId, requestId, { endpoint }),
    );
    if (!j.ok) return j as { ok: false; response: Response };
    // Optional text parameters sent as null count as unset from here on.
    let rawBody = normalizeFlexWindowRequest(endpoint, withoutNullTextParams(endpoint, j.value));
    const requestLabels = parseRequestLabels(req, { allowClassifierLabel: isClassifierSubrequest(req) });
    if (requestLabels.ok === false) {
        return {
            ok: false,
            response: err("validation_error", {
                reason: "invalid_request_metadata",
                description: requestLabels.message,
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    let requestModelFallbacks: { requested: string[]; models: string[] } | null = null;
    if (options?.requestModelOverride) {
        rawBody = { ...withoutRequestModelFallbacks(rawBody), model: options.requestModelOverride };
    } else {
        const parsedModelFallbacks = parseRequestModelFallbacks(rawBody);
        if (parsedModelFallbacks.ok === false) {
            return {
                ok: false,
                response: err("validation_error", {
                    reason: parsedModelFallbacks.reason,
                    description: parsedModelFallbacks.message,
                    error_type: "user",
                    error_origin: "user",
                    details: [{
                        message: parsedModelFallbacks.message,
                        path: [REQUEST_MODEL_FALLBACKS_FIELD],
                        keyword: parsedModelFallbacks.reason,
                        params: { max_items: MAX_REQUEST_MODEL_FALLBACKS },
                    }],
                    request_id: requestId,
                    workspace_id: workspaceId,
                }),
            };
        }
        if (parsedModelFallbacks.requested) {
            requestModelFallbacks = {
                requested: parsedModelFallbacks.requested,
                models: parsedModelFallbacks.fallbacks,
            };
        }
        rawBody = withoutRequestModelFallbacks(rawBody);
    }
    // A prompt template reference names the preset; it fills `model` when absent.
    const promptReferenceResult = extractPromptReference(rawBody, endpoint);
    if (promptReferenceResult.ok === false) {
        const { issue } = promptReferenceResult;
        return {
            ok: false,
            response: err("validation_error", {
                reason: issue.reason,
                description: issue.message,
                error_type: "user",
                error_origin: "user",
                details: [{ message: issue.message, path: issue.path, keyword: issue.reason }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    rawBody = promptReferenceResult.rawBody;
    const promptReference = promptReferenceResult.reference;
    if (promptReference && requestModelFallbacks) {
        // Fallback attempts replace `model`, which is how the template is found.
        const message = "\"models\" fallbacks cannot be combined with a prompt template yet; list fallback models in the preset instead";
        return {
            ok: false,
            response: err("validation_error", {
                reason: "prompt_model_fallbacks_unsupported",
                description: message,
                error_type: "user",
                error_origin: "user",
                details: [{ message, path: [REQUEST_MODEL_FALLBACKS_FIELD], keyword: "prompt_model_fallbacks_unsupported" }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    // Guardrails replace rawBody with redacted clones; fallbacks re-send this original.
    const retryRawBody = rawBody;
    const requestedModel = typeof rawBody?.model === "string" && rawBody.model.trim()
        ? rawBody.model.trim()
        : null;
    reportObservability({
        requestPayload: rawBody,
        requestedModel,
    });
    const betaCapabilities = normalizeReturnFlag(
        req.headers.get("x-phaseo-beta-capabilities") ??
        req.headers.get("x-aistats-beta-capabilities") ??
        rawBody?.beta_capabilities ??
        rawBody?.provider_capabilities_beta
    );
    const debugHeaderEnabled = normalizeReturnFlag(
        req.headers.get("x-gateway-debug") ??
        req.headers.get("x-phaseo-debug")
    ) && isDebugAllowed();
    const debugBodyRaw = rawBody?.debug ?? null;
    const debugEnabled = debugHeaderEnabled || normalizeReturnFlag(debugBodyRaw?.enabled);
    const testingModeRequested = perfGatewayAccess.perfEnvironment || isTestingModeRequested(req, rawBody);

    // 3) Zod (route schema: shape depends on request path)
    const v = await timer.span("guardZod", () => guardZod(zodSchema, rawBody, workspaceId, requestId));
    if (!v.ok) return v as { ok: false; response: Response };
    let body = promptReference ? withoutMessagesPlaceholder(v.value) : v.value;
    const providerQualifiedModelRequest =
        canonicalizeProviderQualifiedModelRequest(body);
    if (providerQualifiedModelRequest.syntaxError) {
        const syntaxError = providerQualifiedModelRequest.syntaxError;
        return {
            ok: false,
            response: err("validation_error", {
                reason: syntaxError.reason,
                description: syntaxError.message,
                error_type: "user",
                error_origin: "user",
                error_operational_kind: syntaxError.reason,
                details: [{
                    message: syntaxError.message,
                    path: ["model"],
                    keyword: syntaxError.reason,
                    params: {
                        input: syntaxError.input,
                        provider: syntaxError.providerSlug || null,
                    },
                }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    const providerSlugValidation = validateProviderQualifiedModelProvider(
        providerQualifiedModelRequest.selection,
        Object.keys(EXECUTORS_BY_PROVIDER),
    );
    if (providerSlugValidation.ok === false) {
        return {
            ok: false,
            response: err("validation_error", {
                model: providerSlugValidation.model,
                provider: providerSlugValidation.providerId,
                reason: providerSlugValidation.reason,
                description: providerSlugValidation.message,
                error_type: "user",
                error_origin: "user",
                error_operational_kind: providerSlugValidation.reason,
                details: [{
                    message: providerSlugValidation.message,
                    path: ["model"],
                    keyword: providerSlugValidation.reason,
                    params: {
                        provider: providerSlugValidation.providerId,
                        model: providerSlugValidation.model,
                    },
                }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    try {
        body = await normalizeLegacySpeedModel(providerQualifiedModelRequest.body, endpoint);
    } catch {
        return { ok: false, response: err("gateway_error", { reason: "legacy_speed_model_resolution_failed", request_id: requestId, workspace_id: workspaceId }) };
    }

	if ((endpoint === "video.generation" || endpoint === "responses") && body?.webhook?.endpointId) {
		const webhookEndpoint = await timer.span("validateAsyncWebhookEndpoint", () =>
			getWebhookEndpointSigningConfig({
				workspaceId,
				endpointId: body.webhook.endpointId,
			}),
		);
		if (!webhookEndpoint) {
			return {
				ok: false,
				response: err("validation_error", {
					reason: endpoint === "responses"
						? "response_webhook_endpoint_not_found_or_inactive"
						: "video_webhook_endpoint_not_found_or_inactive",
					message: "webhook.endpoint_id must reference an active webhook endpoint in this workspace.",
					request_id: requestId,
					workspace_id: workspaceId,
				}),
			};
		}
	}

    const serviceTierValidation = validateSynchronousTextServiceTierRequest({
        endpoint,
        body,
        requestId,
        workspaceId,
    });
    if (serviceTierValidation.ok === false) {
        return serviceTierValidation;
    }

    // 4) Model + stream (required for provider selection)
    const m = await timer.span("guardModel", () => guardModel(body, workspaceId, requestId));
    if (!m.ok) return m as { ok: false; response: Response };
    const { model, stream } = m.value;
    // Overlaps a cold isolate's Anthropic user profile read with routing (no-op unless enabled).
    prefetchAnthropicUserProfile({ workspaceId, model });
	if (isAutoRouterModel(model) && !(await timer.span("checkAutoRoutingFeatureGate", () => isAutoRoutingAccessEnabled(a.value)))) {
		return {
			ok: false,
			response: err("not_supported", {
				reason: "auto_routing_feature_flag_disabled",
				message: "Auto Routing is currently available to selected Alpha workspaces.",
				feature_gate: getAutoRoutingFeatureGateName(),
				request_id: requestId,
				workspace_id: workspaceId,
			}),
		};
	}
    reportObservability({
        requestPayload: rawBody,
        requestedModel,
        model,
    });

    // 5) RPC + gating + providers (choose viable providers for this model/endpoint)
    const capability = normalizeCapability(resolveCapabilityFromEndpoint(endpoint));
    // Text requests (streamed or not) have no wallet reservation before provider
    // dispatch. Their cache fill may overlap inference, but must finish before
    // final charging invalidates that cache (charge awaits creditCacheWrites).
    // Media/async reservation paths remain ordered.
    const creditCacheWrites: Promise<void>[] = [];
    const onCreditCacheWrite = ["responses", "chat.completions", "completions", "messages"].includes(endpoint)
        ? (write: Promise<void>) => { creditCacheWrites.push(write); }
        : undefined;
	const contextForModel = (candidateModel: string, flags: { testingMode: boolean; internalOnly: boolean }) => guardContext({
		workspaceId,
		apiKeyId,
		endpoint,
		capability,
		model: candidateModel,
		requestId,
		internal,
		shadowSpendLimit: !keyIdIsOAuthClientId(apiKeyRef),
		spendLimit: keyIdIsOAuthClientId(apiKeyRef) ? null : spendLimit,
		testingMode: flags.testingMode,
		internalOnly: flags.internalOnly,
		disableCache: debugEnabled,
		onCreditCacheWrite,
	});

    // Policy and request context depend on the authenticated workspace/key but
    // not on one another. Overlap their cache/source reads, and the testing-mode
    // check, while retaining the same fail-closed enforcement after all complete.
    const workspacePolicyPromise = timer.span("fetchWorkspacePolicy", () =>
        fetchWorkspacePolicy({ workspaceId, apiKeyId })
    ).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
    );
    const testingModePromise = timer.span("resolveTestingMode", () =>
        resolveTestingMode({
            requested: testingModeRequested,
            workspaceId,
            userId,
            internal,
            model,
        })
    );
    // An ordinary request almost never enters testing mode (only an admin's request
    // to an internal route does), so load its context alongside the check and
    // reload only in that rare case. Explicit testing requests wait for the check.
    const speculativeContext = !testingModeRequested && !isAutoRouterModel(model)
        ? settle(timer.span("guardContext", () => contextForModel(model, { testingMode: false, internalOnly: false })))
        : null;
    const testingMode = await testingModePromise;
    if (testingModeRequested && !testingMode.enabled) {
        return {
            ok: false,
            response: err("unauthorised", {
                reason: testingMode.reason,
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    const testingModeEnabled = testingMode.enabled;

    let autoRouterEvaluation: AutoRouterEvaluation | null = null;
    let workspacePolicyLoad: Awaited<typeof workspacePolicyPromise> | null = null;
    const loadWorkspacePolicy = async () => {
		workspacePolicyLoad ??= await workspacePolicyPromise;
		return workspacePolicyLoad;
	};
	const testingContextFlags = { testingMode: testingModeEnabled, internalOnly: testingMode.reason === "admin" };

	let c: Awaited<ReturnType<typeof guardContext>>;
	if (isAutoRouterModel(model)) {
		const regionalAutoRouterBody = applyDeploymentRegionPolicy(
			body,
			bindings.GATEWAY_ROUTING_REGION,
		);
		// Routing limits under `routing` count as under `provider`, as they do once a model is chosen.
		const autoRouterBody = normalizeRequestRoutingBody(regionalAutoRouterBody.ok
			? regionalAutoRouterBody.body
			: body);
		if (body?.routing?.auto != null || body?.provider?.auto != null) {
			return {
				ok: false,
				response: err("validation_error", {
					reason: "auto_router_request_config_not_supported",
					description: "phaseo/auto uses the workspace Auto Routing configuration and does not accept request-level routing constraints",
					details: [{
						message: "Remove the request-level auto-router configuration",
						path: [body?.routing?.auto != null ? "routing" : "provider", "auto"],
						keyword: "auto_router_request_config_not_supported",
					}],
					request_id: requestId,
					workspace_id: workspaceId,
				}),
			};
		}
		const deterministicClassification = deterministicAutoRouterClassification(autoRouterBody);
		// A request with routing limits the gateway can't honour is refused below
		// (collectUnsupportedRoutingFields), so its text never goes to the classifier.
		const classifierPromise = options?.autoRouterClassificationOverride
			? Promise.resolve(options.autoRouterClassificationOverride)
			: options?.classifyAutoRouterRequest && !options?.autoRouterModelOverride && !collectUnsupportedRoutingFields(autoRouterBody).length
				? timer.span("classifyAutoRouterRequest", async () => {
					// The classifier sees the request's text before the dynamic route runs, so a route that
					// can require trusted execution limits the classifier request too (strictest branch).
					const policyForClassifier = await loadWorkspacePolicy();
					const dynamicRoute = "error" in policyForClassifier ? null : policyForClassifier.value.dynamicRoute;
					const classifierBody = dynamicRoute && dynamicRouteMayRequireTrustedExecution(dynamicRoute)
						? withRequestDataLimits(autoRouterBody, { require_trusted_execution: true })
						: autoRouterBody;
					return options.classifyAutoRouterRequest!({ endpoint, body: classifierBody });
				})
					.catch((error) => {
						console.warn("[beforeRequest] auto_router_classifier_failed", {
							workspaceId,
							requestId,
							error: error instanceof Error ? error.message : String(error),
						});
						return null;
					})
				: Promise.resolve(null);
		let config: Awaited<ReturnType<typeof loadWorkspaceAutoRouterConfig>>;
		try {
			config = await timer.span("loadWorkspaceAutoRouterConfig", () => loadWorkspaceAutoRouterConfig(workspaceId));
		} catch (error) {
			console.error("[beforeRequest] auto_router_config_fetch_failed", {
				workspaceId,
				requestId,
				error: error instanceof Error ? error.message : String(error),
			});
			return { ok: false, response: err("gateway_error", { reason: "auto_router_config_fetch_failed", request_id: requestId, workspace_id: workspaceId }) };
		}
		const classification = applyAutoRouterHardRequirements(autoRouterBody, await classifierPromise ?? deterministicClassification);
		const policyLoad = await loadWorkspacePolicy();
		if ("error" in policyLoad) {
			console.error("[beforeRequest] workspace_policy_fetch_failed", {
				workspaceId,
				requestId,
				error: policyLoad.error instanceof Error ? policyLoad.error.message : String(policyLoad.error),
			});
			return { ok: false, response: err("gateway_error", { reason: "workspace_policy_fetch_failed", request_id: requestId, workspace_id: workspaceId }) };
		}
		// A request that needs zero data retention (or a workspace or key that only
		// allows it) picks only among models with a route that offers it.
		const needsZeroDataRetention = autoRouterNeedsZeroDataRetention(autoRouterBody, policyLoad.value);
		const residencyRequirement = autoRouterResidencyRequirement(autoRouterBody);
		// The request's residency requirements, with zero data retention when the workspace or key needs it too.
		const shortlistResidency = { ...residencyRequirement, requireZeroDataRetention: needsZeroDataRetention };
		// Which requirements each candidate's providers left unmet, for the error when none qualifies.
		const unmetByModel = new Map<string, AutoRouterResidencyKey[]>();
		let candidateUniverse: Awaited<ReturnType<typeof loadManagedAutoRouterCandidates>>;
		try {
			candidateUniverse = await timer.span("loadManagedAutoRouterCandidates", () => loadManagedAutoRouterCandidates(
				config,
				autoRouterBody,
				classification,
				{ endpoint, residency: shortlistResidency, providerAllowed: providerPermittedByPolicy(autoRouterBody, policyLoad.value), zdrAllowsSafetyRetention: autoRouterZdrAllowsSafetyRetention(autoRouterBody, policyLoad.value) },
			));
		} catch (error) {
			console.error("[beforeRequest] auto_router_candidates_fetch_failed", {
				workspaceId,
				requestId,
				error: error instanceof Error ? error.message : String(error),
			});
			return { ok: false, response: err("gateway_error", { reason: "auto_router_candidates_fetch_failed", request_id: requestId, workspace_id: workspaceId }) };
		}
		const selectionConfig = {
			...config,
			allowedModels: candidateUniverse.models,
			candidateUniverseSize: candidateUniverse.totalEligible,
		};
		const selection = await timer.span("selectAutoRouterModel", () => selectAutoRouterModel({
			endpoint,
			body: autoRouterBody,
			config: selectionConfig,
			classification,
			modelOverride: options?.autoRouterModelOverride,
			loadBenchmarks: loadAutoRouterBenchmarks,
			loadCandidate: async (candidateModel) => {
				const candidateContext = await contextForModel(candidateModel, testingContextFlags);
				if (!candidateContext.ok) return { ok: false as const, reason: "model_or_endpoint_unavailable" };
				const candidateResolvedModel = candidateContext.value.resolvedModel || candidateModel;
				const policyResult = applyWorkspacePolicy({
					providers: candidateContext.value.providers,
					resolvedModel: candidateResolvedModel,
					body: autoRouterBody,
					workspacePolicy: policyLoad.value,
				});
				if (policyResult.ok === false) {
					return { ok: false as const, reason: policyResult.reason === "model_not_allowed" ? "model_restricted_by_policy" : "no_policy_compliant_providers" };
				}
				const executableProviders = policyResult.providers.filter((provider) =>
					isProviderCapabilityEnabled(provider.providerId, capability) &&
					Boolean(adapterFor(provider.providerId, endpoint)) &&
					Boolean(provider.pricingCard?.rules?.length));
				if (!executableProviders.length) {
					return { ok: false as const, reason: "no_executable_providers" };
				}
				// The request's own zero data retention and regions, which the routing
				// gate would otherwise only apply after this model was chosen.
				const residentProviders = providersMeetingResidency(executableProviders, residencyRequirement);
				if (!residentProviders.length) {
					unmetByModel.set(candidateModel, unmetResidencyKeys(executableProviders, residencyRequirement));
					return { ok: false as const, reason: AUTO_ROUTER_RESIDENCY_REJECTION };
				}
				const capabilityResult = await validateCapabilities({
					endpoint,
					rawBody,
					body: autoRouterBody,
					requestId,
					workspaceId,
					providers: residentProviders,
					model: candidateResolvedModel,
					requiredParams: requiredExecutionParams(endpoint),
				});
				if (!capabilityResult.ok || !capabilityResult.providers.length) {
					return { ok: false as const, reason: "request_capabilities_unsupported" };
				}
				const quantizationResult = filterQuantizationCandidates(
					capabilityResult.providers,
					getEffectiveRoutingHints(autoRouterBody).quantizations,
				);
				if (!quantizationResult.ok || !quantizationResult.providers.length) {
					return { ok: false as const, reason: "request_quantization_unsupported" };
				}
				const contextResult = {
					...candidateContext,
					value: { ...candidateContext.value, providers: quantizationResult.providers },
				};
				return buildAutoRouterCandidateEvidence({
					endpoint,
					requestedModel: candidateModel,
					resolvedModel: candidateResolvedModel,
					providers: quantizationResult.providers,
					contextResult,
					config,
				});
			},
		}));
		if (selection.ok === false) {
			const unmetRequirements = selection.reason === "no_eligible_models"
				? autoRouterUnmetResidency({
					requirement: shortlistResidency,
					rejected: selection.candidates.map((candidate) => ({ reason: candidate.reason, unmet: unmetByModel.get(candidate.model) })),
					droppedForResidency: candidateUniverse.droppedForResidency,
					unmetByDropped: candidateUniverse.unmetByDropped,
				})
				: null;
			if (unmetRequirements) {
				// The same error a chosen model gets from the routing gate, so callers
				// can tell a residency requirement apart from no model at all.
				const onlyTrustedExecution = Object.keys(unmetRequirements.unmet).join() === "trusted_execution";
				return {
					ok: false,
					response: err(onlyTrustedExecution ? "trusted_execution_unavailable" : "model_region_unavailable", {
						model,
						reason: onlyTrustedExecution ? "no_trusted_execution_provider" : "no_provider_meets_residency_requirements",
						description: unmetRequirements.description,
						action: onlyTrustedExecution
							? "Choose a model with a trusted execution route, or remove provider.require_trusted_execution."
							: "Relax the residency requirements, or choose a model that meets them.",
						unmet_requirements: unmetRequirements.unmet,
						routing_diagnostics: { autoRouter: { candidates: selection.candidates } },
						request_id: requestId,
						workspace_id: workspaceId,
					}),
				};
			}
			return {
				ok: false,
				response: err("unsupported_model_or_endpoint", {
					model,
					reason: selection.reason === "invalid_override" ? "auto_router_invalid_fallback" : "auto_router_no_eligible_models",
					description: selection.reason === "invalid_override"
						? "The requested auto-router fallback is outside the current managed candidate shortlist"
						: "No managed auto-router model is currently eligible for this request",
					routing_diagnostics: { autoRouter: { candidates: selection.candidates } },
					request_id: requestId,
					workspace_id: workspaceId,
				}),
			};
		}
		autoRouterEvaluation = selection.evaluation;
		c = selection.selected.contextResult as Awaited<ReturnType<typeof guardContext>>;
		reportObservability({ requestPayload: rawBody, requestedModel, model: selection.selected.resolvedModel });
	} else {
		const speculative = speculativeContext && !testingModeEnabled ? await speculativeContext : null;
		if (speculative && "error" in speculative) throw speculative.error;
		c = speculative && "value" in speculative
			? speculative.value
			: await timer.span("guardContext", () => contextForModel(model, testingContextFlags));
	}
    let modelSubstitution: ModelSubstitution | null = null;
    if (!c.ok) {
        const failure = c as { ok: false; response: Response; unservedModel?: string };
        const unservedModel = failure.unservedModel;
        const successorAllowed = Boolean(unservedModel) &&
            !autoRouterEvaluation &&
            !providerQualifiedModelRequest.selection &&
            (options?.allowModelSuccessor ?? !requestModelFallbacks?.models.length);
        const redirected = successorAllowed && successorRedirectEnabled()
            ? await timer.span("modelSuccessorRedirect", async () => {
                const policy = await loadSuccessorRedirectPolicy(workspaceId);
                if (!policy.enabled) return null;
                // Checked only once the workspace turned redirects on, so other traffic never waits on Statsig.
                if (!(await isModelSuccessorRedirectAccessEnabled({ workspaceId }))) return null;
                const override = workspaceSuccessorOverride(policy, unservedModel!);
                if (override === null) return null;
                const resolution = override
                    ? await findWorkspaceModelSuccessor(unservedModel!, override)
                    : await findModelSuccessor(unservedModel!);
                const substitution = successorRedirectTarget(resolution, policy, body);
                if (!substitution) return null;
                const successorContext = await contextForModel(substitution.to, testingContextFlags);
                return successorContext.ok ? { successorContext, substitution } : null;
            })
            : null;
        if (!redirected) {
            if (unservedModel && requestModelFallbacks?.models.length) {
                return {
                    ok: false,
                    response: failure.response,
                    unservedModelFallback: { model, requestId, retryRawBody, models: requestModelFallbacks.models },
                };
            }
            return { ok: false, response: failure.response };
        }
        c = redirected.successorContext;
        modelSubstitution = redirected.substitution;
        // Downstream decoding reads the model from the body, not the context.
        body = { ...body, model: modelSubstitution.to };
        reportObservability({ requestPayload: rawBody, requestedModel, model: modelSubstitution.to });
    }
    let { context, providers, resolvedModel, candidateDiagnostics } = c.value;
    // A preset's require_zero_data_retention is only in the merged body, so report it now:
    // a failure from here until the context exists (a preset filter leaving no provider,
    // say) must keep the request's content out of telemetry and the I/O log too. The merge
    // decides, as for ctx.zeroDataRetention, since the request's own setting wins.
    if (context.preset?.config?.provider?.requireZeroDataRetention === true) {
        const { mergePresetWithBody } = await import("./presetMerge");
        if (getEffectiveRoutingHints(mergePresetWithBody(body, context.preset, endpoint)).requireZeroDataRetention === true) {
            reportObservability({ zeroDataRetention: true });
        }
    }
    const contextTelemetry = context.contextTelemetry ?? null;
    const contextTimingSpans = {
        context_total: contextTelemetry?.totalMs,
        context_preset_access: contextTelemetry?.presetAccessMs,
        context_private_model: contextTelemetry?.privateModelMs,
        context_byok_hydration: contextTelemetry?.byokHydrationMs,
        context_key_version: contextTelemetry?.keyVersionMs,
        context_api_key_version: contextTelemetry?.apiKeyVersionMs,
        context_workspace_version: contextTelemetry?.workspaceVersionMs,
        context_cache_read: contextTelemetry?.cacheReadMs,
        context_catalog_read: contextTelemetry?.catalogReadMs,
        context_credit_refresh: contextTelemetry?.creditRefreshMs,
        context_rpc: contextTelemetry?.rpcMs,
        context_enrich: contextTelemetry?.enrichMs,
        context_cache_write: contextTelemetry?.cacheWriteMs,
        context_spend_limit: contextTelemetry?.spendLimitMs,
    };
    for (const [name, durationMs] of Object.entries(contextTimingSpans)) {
        if (typeof durationMs === "number") timer.record(name, durationMs);
    }

    workspacePolicyLoad = await loadWorkspacePolicy();
    if ("error" in workspacePolicyLoad) {
        const error = workspacePolicyLoad.error;
        console.error("[beforeRequest] workspace_policy_fetch_failed", {
            workspaceId,
            requestId,
            error: error instanceof Error ? error.message : String(error),
        });
        return {
            ok: false,
            response: err("gateway_error", {
                reason: "workspace_policy_fetch_failed",
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    const workspacePolicy = workspacePolicyLoad.value;
    let pricingInternalOnly = testingMode.reason === "admin";
    let dynamicRouteEvaluation: DynamicRouteEvaluation | null = null;
    if (workspacePolicy.dynamicRoute) {
        dynamicRouteEvaluation = evaluateDynamicRoute({
            policy: workspacePolicy.dynamicRoute,
            endpoint,
            model: resolvedModel || model,
            body,
            headers: req.headers,
            requestId,
            usage: context.keyLimit,
        });
        // A provider-qualified model is an exact provider/model request. Keep
        // non-model route controls, but do not let a route replace that model
        // or introduce model fallbacks.
        if (providerQualifiedModelRequest.selection) {
            dynamicRouteEvaluation = suppressDynamicRouteModelOverrides(
                dynamicRouteEvaluation,
            );
        }
        const routeModels = selectDynamicRouteContextModels(
            dynamicRouteEvaluation.action,
            options?.dynamicRouteModelOverride,
        );
        let routedContextFailure: { ok: false; response: Response } | null = null;
        for (const routedModel of routeModels) {
            if (routedModel === (resolvedModel || model)) {
                dynamicRouteEvaluation = {
                    ...dynamicRouteEvaluation,
                    action: { ...dynamicRouteEvaluation.action, model: routedModel },
                };
                routedContextFailure = null;
                break;
            }
            const routedContext = await timer.span("guardDynamicRouteContext", () =>
                guardContext({
                    workspaceId,
                    apiKeyId,
                    endpoint,
                    capability,
                    model: routedModel,
                    onCreditCacheWrite,
                    requestId,
                    internal,
                    shadowSpendLimit: !keyIdIsOAuthClientId(apiKeyRef),
                    spendLimit: keyIdIsOAuthClientId(apiKeyRef) ? null : spendLimit,
                    testingMode: testingModeEnabled,
                    disableCache: debugEnabled,
                })
            );
            if (!routedContext.ok) {
                routedContextFailure = routedContext as { ok: false; response: Response };
                continue;
            }
            ({ context, providers, resolvedModel, candidateDiagnostics } = routedContext.value);
            pricingInternalOnly = false;
            dynamicRouteEvaluation = {
                ...dynamicRouteEvaluation,
                action: { ...dynamicRouteEvaluation.action, model: resolvedModel || routedModel },
            };
            routedContextFailure = null;
            break;
        }
        if (routedContextFailure) return routedContextFailure;
		if (autoRouterEvaluation && dynamicRouteEvaluation.action.model) {
			autoRouterEvaluation = {
				...autoRouterEvaluation,
				fallbackModels: [],
				overriddenByDynamicRoute: dynamicRouteEvaluation.action.model,
			};
		}
    }

    // 5.3) Apply preset configuration if present
    let mergedBody = body;
    let presetFilteredProviders = providers;
    let resolvedRoutingMode = context.teamSettings?.routingMode ?? null;
    let presetInfo: { id: string; name: string; slug?: string | null; config: any; versionId?: string | null; versionLabel?: string | null; ref?: string | null } | null = null;
    let promptTemplateApplication: PromptTemplateApplication | null = null;

    if (context.preset) {
        const {
            mergePresetWithBody,
            filterProvidersByPreset,
            applyProviderPreferences,
            resolvePresetRoutingMode,
            validatePresetModel,
        } = await import("./presetMerge");

        // Render the preset prompt template, then merge preset config with the request body
        const templateResult = applyPresetPromptTemplate({
            body,
            preset: context.preset,
            reference: promptReference,
            endpoint,
        });
        if (templateResult.ok === false) {
            return {
                ok: false,
                response: err("validation_error", {
                    reason: templateResult.issues[0]?.keyword ?? "template_invalid",
                    description: templateResult.issues.map((issue) => issue.message).join("; "),
                    error_type: "user",
                    error_origin: "user",
                    details: templateResult.issues.map((issue) => ({
                        message: issue.message,
                        path: issue.path,
                        keyword: issue.keyword,
                        ...(issue.params ? { params: issue.params } : {}),
                    })),
                    request_id: requestId,
                    workspace_id: workspaceId,
                }),
            };
        }
        promptTemplateApplication = templateResult.application;
        mergedBody = mergePresetWithBody(templateResult.body, context.preset, endpoint);
        const presetModelValidationError = validatePresetModel(
            resolvedModel || model,
            context.preset.config,
        );
        if (presetModelValidationError) {
            return {
                ok: false,
                response: err("validation_error", {
                    details: [{
                        message: presetModelValidationError,
                        path: ["preset", "config", "models"],
                        keyword: "preset_model_not_allowed",
                        params: {
                            preset: context.preset.name,
                            model: resolvedModel || model,
                        },
                    }],
                    request_id: requestId,
                    workspace_id: workspaceId,
                }),
            };
        }

        // Filter providers by preset constraints
        presetFilteredProviders = filterProvidersByPreset(providers, context.preset.config);

        // Apply provider preferences/weights
        presetFilteredProviders = applyProviderPreferences(presetFilteredProviders, context.preset.config);
        resolvedRoutingMode = resolvePresetRoutingMode(
            context.preset.config,
            resolvedRoutingMode,
        );

        // Save preset info for context
        presetInfo = {
            id: context.preset.id,
            name: context.preset.name,
            slug: context.preset.slug ?? null,
            config: context.preset.config,
            versionId: context.preset.versionId ?? null,
            versionLabel: context.preset.versionLabel ?? null,
            ref: context.preset.ref ?? null,
        };

        if (!presetFilteredProviders.length) {
            return {
                ok: false,
                response: err("validation_error", {
                    details: [{
                        message: `Preset "${context.preset.name}" filters resulted in no available providers`,
                        path: ["preset"],
                        keyword: "no_providers_after_preset_filter",
                        params: { preset: context.preset.name },
                    }],
                    request_id: requestId,
                    workspace_id: workspaceId,
                }),
            };
        }
    }

    const resolvedPlugins = resolveGatewayPlugins({
        workspaceDefaults: context.teamSettings?.defaultPlugins,
        presetDefaults: context.preset?.config?.plugins,
        requestPlugins: mergedBody?.plugins,
    });
    if (resolvedPlugins.length > 0 || mergedBody?.plugins !== undefined) {
        mergedBody = {
            ...mergedBody,
            plugins: resolvedPlugins,
        };
    }
    const unknownPluginIds = findUnknownGatewayPluginIds(resolvedPlugins);
    if (unknownPluginIds.length > 0) {
        return {
            ok: false,
            response: err("validation_error", {
                details: [{
                    message: `Unknown gateway plugin id${unknownPluginIds.length > 1 ? "s" : ""}: ${unknownPluginIds.join(", ")}`,
                    path: ["plugins"],
                    keyword: "unknown_gateway_plugin",
                    params: {
                        pluginIds: unknownPluginIds,
                    },
                }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    // The web and web-fetch plugins become server tools here, so routing and
    // execution treat them as the client's own phaseo:web_search / phaseo:web_fetch.
    const serverToolPlugins = applyServerToolPlugins({
        endpoint,
        body: mergedBody,
        plugins: resolvedPlugins,
    });
    if (serverToolPlugins.ok === false) {
        return {
            ok: false,
            response: err("validation_error", {
                details: [{
                    message: `Invalid ${serverToolPlugins.pluginId} plugin option: ${serverToolPlugins.message}`,
                    path: ["plugins", serverToolPlugins.field],
                    keyword: "invalid_gateway_plugin_config",
                    params: {
                        pluginId: serverToolPlugins.pluginId,
                        field: serverToolPlugins.field,
                    },
                }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    mergedBody = serverToolPlugins.body;
    mergedBody = applyWorkspacePrivacyRoutingDefaults(
        mergedBody,
        workspacePolicy,
    );
    const unsupportedRoutingFields = collectUnsupportedRoutingFields(mergedBody);
    if (unsupportedRoutingFields.length > 0) {
        return {
            ok: false,
            response: err("validation_error", {
                details: unsupportedRoutingFields.map((field) => ({
                    message: field.message,
                    path: field.path,
                    keyword: "unsupported_routing_filter",
                    params: {
                        field: field.field,
                    },
                })),
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    mergedBody = normalizeRequestRoutingBody(mergedBody);

    if (dynamicRouteEvaluation) {
        mergedBody = applyDynamicRouteToBody(mergedBody, dynamicRouteEvaluation);
        if (dynamicRouteEvaluation.action.routingMode) {
            resolvedRoutingMode = dynamicRouteEvaluation.action.routingMode;
        }
    }

    if (
        a.value.authMethod === "oauth" && a.value.oauthResource &&
        req.headers.get("x-phaseo-mcp-resource") &&
        (!reviewedMcpRunMatches(rawBody, mergedBody, dynamicRouteEvaluation?.action.modelFallbacks) ||
            resolvedPlugins.some((plugin) => plugin.enabled !== false))
    ) {
        return {
            ok: false,
            response: err("validation_error", {
                reason: "reviewed_mcp_run_changed_by_policy",
                description: "Workspace policy changed the reviewed run or enabled plugins. Update the policy or review a different run.",
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }

	const regionalRequestViolation = validateRegionalTextRequest(
		endpoint,
		mergedBody,
		bindings.GATEWAY_ROUTING_REGION,
	);
	if (regionalRequestViolation) {
		return {
			ok: false,
			response: err("not_supported", {
				reason: `regional_${regionalRequestViolation.reason}`,
				description:
					"Regional gateways currently support text-only Chat Completions, Responses, and Messages requests.",
				details: [{
					message: "This request uses a feature that is not available on a regional gateway.",
					path: regionalRequestViolation.path,
					keyword: `regional_${regionalRequestViolation.reason}`,
					params: { value: regionalRequestViolation.value ?? null },
				}],
				request_id: requestId,
				workspace_id: workspaceId,
			}),
		};
	}

	const deploymentRegionResult = applyDeploymentRegionPolicy(
		mergedBody,
		bindings.GATEWAY_ROUTING_REGION,
	);
	if (deploymentRegionResult.ok === false) {
		return {
			ok: false,
			response: err("validation_error", {
				reason: "deployment_region_conflict",
				description:
					`This gateway only routes requests whose execution and data regions are ${deploymentRegionResult.region.toUpperCase()}.`,
				error_type: "user",
				error_origin: "user",
				error_operational_kind: "deployment_region_conflict",
				details: [{
					message:
						`Requested region "${deploymentRegionResult.requestedRegion}" conflicts with the ${deploymentRegionResult.region.toUpperCase()} gateway.`,
					path: ["provider", deploymentRegionResult.field],
					keyword: "deployment_region_conflict",
					params: {
						gateway_region: deploymentRegionResult.region,
						requested_region: deploymentRegionResult.requestedRegion,
					},
				}],
				request_id: requestId,
				workspace_id: workspaceId,
			}),
		};
	}
	mergedBody = deploymentRegionResult.body;

    // Read before the pin below, which is a routing choice rather than a limit on where the content may go.
    const contentDataLimits = requestDataLimits(mergedBody);

    // Keep this as the final request-level provider constraint before workspace
    // policy enforcement. A provider-qualified model is an exact pair, not a
    // provider preference that presets or other routing hints may widen.
    const providerQualifiedConstraint =
        applyProviderQualifiedModelConstraint(
            mergedBody,
            providerQualifiedModelRequest.selection,
        );
    if (providerQualifiedConstraint.ok === false) {
        return {
            ok: false,
            response: err("validation_error", {
                details: [{
                    message:
                        `Provider-qualified model "${providerQualifiedConstraint.providerId}:${providerQualifiedConstraint.model}" conflicts with ${providerQualifiedConstraint.field}`,
                    path: providerQualifiedConstraint.field.split("."),
                    keyword: "provider_qualified_model_conflict",
                    params: {
                        provider: providerQualifiedConstraint.providerId,
                        model: providerQualifiedConstraint.model,
                        field: providerQualifiedConstraint.field,
                        values: providerQualifiedConstraint.values,
                    },
                }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    mergedBody = providerQualifiedConstraint.body;

    if (endpoint === "music.generate") {
        const effectiveModel = resolvedModel || mergedBody?.model || model;
        const musicFeatureIssue = validateMusicRequestFeatures(effectiveModel, mergedBody);
        if (musicFeatureIssue) {
            return {
                ok: false,
                response: err("validation_error", {
                    reason: "unsupported_music_request_feature",
                    description: musicFeatureIssue.message,
                    error_type: "user",
                    error_origin: "user",
                    details: [{
                        message: musicFeatureIssue.message,
                        path: [musicFeatureIssue.field],
                        keyword: "unsupported_music_request_feature",
                        params: { model: effectiveModel },
                    }],
                    request_id: requestId,
                    workspace_id: workspaceId,
                }),
            };
        }
    }

    const providerQualifiedCandidates =
        filterProviderQualifiedModelCandidates(
            presetFilteredProviders,
            providerQualifiedModelRequest.selection,
        );
    if (providerQualifiedCandidates.ok === false) {
        const qualifiedModel =
            `${providerQualifiedCandidates.providerId}:${providerQualifiedCandidates.model}`;
        const freeRouteUnavailable =
            providerQualifiedCandidates.reason ===
            "qualified_free_provider_unavailable";
        const description = freeRouteUnavailable
            ? `Provider-qualified free model "${qualifiedModel}" does not have an eligible all-zero free pricing route`
            : `Provider-qualified model "${qualifiedModel}" is not available for this endpoint`;
        return {
            ok: false,
            response: err("validation_error", {
                model: providerQualifiedCandidates.model,
                provider: providerQualifiedCandidates.providerId,
                reason: providerQualifiedCandidates.reason,
                description,
                error_type: "user",
                error_origin: "user",
                error_operational_kind: providerQualifiedCandidates.reason,
                details: [{
                    message: description,
                    path: ["model"],
                    keyword: providerQualifiedCandidates.reason,
                    params: {
                        provider: providerQualifiedCandidates.providerId,
                        model: providerQualifiedCandidates.model,
                    },
                }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    presetFilteredProviders = providerQualifiedCandidates.providers;

    const requestedSvgAuthor = endpoint === "images.generations" && mergedBody?.output_format === "svg" && typeof mergedBody?.svg?.model === "string"
        ? mergedBody.svg.model as string
        : null;
    const svgAuthorModel = requestedSvgAuthor ? normalizeSvgAuthorModel(requestedSvgAuthor) : null;
    // The author must be an OpenAI text model with a Phaseo price, or its tokens could not be billed.
    // Checked here so the caller gets a plain validation error, not a provider failure.
    if (requestedSvgAuthor && (!svgAuthorModel || !(await resolveSvgAuthor(requestedSvgAuthor)))) {
        const description = `svg.model "${requestedSvgAuthor}" is not an OpenAI text model with Phaseo pricing. Use an OpenAI model id such as openai/gpt-5-nano.`;
        return {
            ok: false,
            response: err("validation_error", {
                reason: "invalid_svg_model",
                description,
                error_type: "user",
                error_origin: "user",
                details: [{
                    message: description,
                    path: ["svg", "model"],
                    keyword: "invalid_svg_model",
                    params: { model: requestedSvgAuthor },
                }],
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    const workspacePolicyResult = applyWorkspacePolicy({
        providers: presetFilteredProviders,
        resolvedModel: resolvedModel || model,
        body: mergedBody,
        workspacePolicy,
    });
    if (!workspacePolicyResult.ok) {
        const workspacePolicyFailure = workspacePolicyResult as Extract<
            typeof workspacePolicyResult,
            { ok: false }
        >;
        if (workspacePolicyFailure.reason === "model_not_allowed") {
            return {
                ok: false,
                response: err("guardrail_blocked", {
                    model: resolvedModel || model,
					reason: "model_restricted_by_policy",
					description: modelSubstitution
						? `Model "${modelSubstitution.from}" has no provider, and its replacement "${resolvedModel || model}" is blocked by a workspace policy or guardrail`
						: `Model "${resolvedModel || model}" is blocked by a workspace policy or guardrail`,
					...(modelSubstitution ? { requested_model: modelSubstitution.from, replacement_model: modelSubstitution.to } : {}),
					error_operational_kind: "model_restricted_by_policy",
					guardrail: {
						type: "route_access",
						scope: "workspace",
						active_guardrail_ids: workspacePolicyFailure.diagnostics.activeGuardrailIds,
					},
                    details: [{
						message: `Model "${resolvedModel || model}" is blocked by a workspace policy or guardrail`,
                        path: ["model"],
						keyword: "model_restricted_by_policy",
                        params: workspacePolicyFailure.diagnostics,
                    }],
                    routing_diagnostics: {
                        workspacePolicy: workspacePolicyFailure.diagnostics,
                    },
                    request_id: requestId,
                    workspace_id: workspaceId,
                }),
            };
        }

        const providerFilterClassification =
            classifyWorkspaceProviderFilterFailure(workspacePolicyFailure.diagnostics);
        return {
            ok: false,
			response: err(providerFilterClassification.code, {
                model: resolvedModel || model,
                reason: providerFilterClassification.reason,
				description: providerFilterClassification.description,
                error_type: providerFilterClassification.errorType,
                error_origin: providerFilterClassification.errorOrigin,
                error_operational_kind: providerFilterClassification.operationalKind,
                details: [{
					message: providerFilterClassification.description,
                    path: ["provider"],
					keyword: providerFilterClassification.keyword,
                    params: workspacePolicyFailure.diagnostics,
                }],
				guardrail: providerFilterClassification.code === "guardrail_blocked" ? {
					type: providerFilterClassification.reason === "data_handling_policy_no_routes" ? "data_handling" : "route_access",
					scope: "workspace",
					active_guardrail_ids: workspacePolicyFailure.diagnostics.activeGuardrailIds,
				} : undefined,
                routing_diagnostics: {
                    workspacePolicy: workspacePolicyFailure.diagnostics,
                },
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    presetFilteredProviders = workspacePolicyResult.providers;

    // GPT Image SVG output also runs, and bills, the text model named in svg.model. Hold it to
    // the same workspace and key model rules as the image model, on the OpenAI routes that run it.
    if (svgAuthorModel) {
        const authorPolicy = applyWorkspacePolicy({
            providers: presetFilteredProviders
                .filter((candidate) => candidate.providerId === "openai")
                .map((candidate) => ({ ...candidate, apiModelId: svgAuthorModel })),
            resolvedModel: svgAuthorModel,
            body: { ...mergedBody, model: svgAuthorModel },
            workspacePolicy,
        });
        if (!authorPolicy.ok) {
            const description = `SVG author model "${svgAuthorModel}" is blocked by a workspace policy or guardrail`;
            return {
                ok: false,
                response: err("guardrail_blocked", {
                    model: resolvedModel || model,
                    reason: "model_restricted_by_policy",
                    description,
                    error_operational_kind: "model_restricted_by_policy",
                    guardrail: {
                        type: "route_access",
                        scope: "workspace",
                        active_guardrail_ids: authorPolicy.diagnostics.activeGuardrailIds,
                    },
                    details: [{
                        message: description,
                        path: ["svg", "model"],
                        keyword: "model_restricted_by_policy",
                        params: authorPolicy.diagnostics,
                    }],
                    routing_diagnostics: { workspacePolicy: authorPolicy.diagnostics },
                    request_id: requestId,
                    workspace_id: workspaceId,
                }),
            };
        }
    }

    const { applyPromptInjectionGuardrails } = await import("./promptInjection");
    const promptInjectionResult = applyPromptInjectionGuardrails({
        body: mergedBody,
        rawBody,
        endpoint,
        workspacePolicy,
        requestId,
        workspaceId,
        templateVariables: promptTemplateApplication
            ? collectTemplateVariableTargets(rawBody?.prompt?.variables)
            : undefined,
    });
    if (!promptInjectionResult.ok) {
        return promptInjectionResult as { ok: false; response: Response };
    }
    mergedBody = promptInjectionResult.body;
    rawBody = promptInjectionResult.rawBody;

    const { applySensitiveInfoGuardrails } = await import("./sensitiveInfo");
    const sensitiveInfoResult = applySensitiveInfoGuardrails({
        body: mergedBody,
        rawBody,
        endpoint,
        workspacePolicy,
        requestId,
        workspaceId,
        existingEnforcement: promptInjectionResult.enforcement,
        templateVariables: promptTemplateApplication
            ? collectTemplateVariableTargets(rawBody?.prompt?.variables)
            : undefined,
    });
    if (!sensitiveInfoResult.ok) {
        return sensitiveInfoResult as { ok: false; response: Response };
    }
    mergedBody = sensitiveInfoResult.body;
    rawBody = sensitiveInfoResult.rawBody;
    resolvedRoutingMode = resolveRequestRoutingModeOverride(
        mergedBody,
        resolvedRoutingMode,
    );

    // 5.5) Capability validation - parameter support and token limits
    const capabilityValidation = await timer.span("validateCapabilities", () =>
        validateCapabilities({
            endpoint,
            rawBody: promptReference ? capabilityViewOfTemplatedRequest(rawBody, mergedBody) : rawBody,
            body: mergedBody,
            requestId,
            workspaceId,
            providers: presetFilteredProviders,
            model: resolvedModel || model,
			requiredParams: [
				...requiredExecutionParams(endpoint),
				// Plugin server tools are model function tools: prefer providers that take tools.
				...(serverToolPlugins.addedTools.length > 0 ? ["tools"] : []),
			],
        })
    );
    if (!capabilityValidation.ok) return capabilityValidation as { ok: false; response: Response };
    mergedBody = capabilityValidation.body;
    const filteredProviders = capabilityValidation.providers;
    const normalizedCapability = capability;
    const executorManagedCapabilities = new Set<string>([
        "text.generate",
        "embeddings",
        "moderations",
        "rerank",
        "decisions.make",
        "extraction.extract",
        "systemone",
        "image.generate",
        "image.edit",
        "audio.speech",
        "audio.transcription",
        "audio.translations",
        "video.generate",
        "ocr",
        "3d.generate",
        "music.generate",
    ]);
    const providerEnablementDropped: ProviderEnablementDiagnostics["dropped"] = [];
    let enabledProviders = filteredProviders.filter((provider) => {
        if (executorManagedCapabilities.has(normalizedCapability)) {
            if (testingModeEnabled) {
                const hasAdapter = Boolean(adapterFor(provider.providerId, endpoint));
                if (!hasAdapter) {
                    providerEnablementDropped.push({
                        providerId: provider.providerId,
                        reason: "adapter_missing",
                    });
                }
                return hasAdapter;
            }
            const enabled = isProviderCapabilityEnabled(provider.providerId, normalizedCapability);
            if (!enabled) {
                providerEnablementDropped.push({
                    providerId: provider.providerId,
                    reason: "capability_disabled",
                });
            }
            return enabled;
        }
        const hasAdapter = Boolean(adapterFor(provider.providerId, endpoint));
        if (!hasAdapter) {
            providerEnablementDropped.push({
                providerId: provider.providerId,
                reason: "adapter_missing",
            });
        }
        return hasAdapter;
    });
    const { applyServiceTierRouting } = await import("./serviceTierRouting");
    const serviceTierRoutingResult = await timer.span("applyServiceTierRouting", () =>
        applyServiceTierRouting({
            candidates: enabledProviders,
            body: mergedBody,
            capability: normalizedCapability,
			authorizeRemappedCandidate: (candidate) => applyWorkspacePolicy({
				providers: [candidate],
				resolvedModel: candidate.apiModelId ?? resolvedModel ?? model,
				body: mergedBody,
				workspacePolicy,
			}).ok,
        })
    );
    if (serviceTierRoutingResult.diagnostics.droppedProviders.length) {
        for (const droppedProvider of serviceTierRoutingResult.diagnostics.droppedProviders) {
            providerEnablementDropped.push({
                providerId: droppedProvider.providerId,
                reason: "service_tier_unsupported",
            });
        }
    }
    enabledProviders = serviceTierRoutingResult.candidates;
    const missingPricingProviders = enabledProviders
        .filter((provider) =>
            !provider.pricingCard ||
            !Array.isArray(provider.pricingCard.rules) ||
            provider.pricingCard.rules.length === 0
        )
        .map((provider) => provider.providerId);
    if (missingPricingProviders.length && !testingModeEnabled) {
        for (const providerId of missingPricingProviders) {
            providerEnablementDropped.push({
                providerId,
                reason: "pricing_missing",
            });
        }
        enabledProviders = enabledProviders.filter((provider) =>
            Boolean(
                provider.pricingCard &&
                Array.isArray(provider.pricingCard.rules) &&
                provider.pricingCard.rules.length > 0
            )
        );
    }
	const quantizationCandidates = filterQuantizationCandidates(
		enabledProviders,
		getEffectiveRoutingHints(mergedBody).quantizations,
	);
	if (quantizationCandidates.ok === false) {
		const requested = quantizationCandidates.requested.join(", ");
		const available = quantizationCandidates.diagnostics.available;
		const description = available.length > 0
			? `No eligible provider-model offer matches the requested quantization(s): ${requested}. Available quantizations: ${available.join(", ")}`
			: `No eligible provider-model offer matches the requested quantization(s): ${requested}. The eligible offers have no usable quantization metadata.`;
		return {
			ok: false,
			response: err("unsupported_model_or_endpoint", {
				model: resolvedModel || model,
				reason: quantizationCandidates.reason,
				description,
				error_type: "user",
				error_origin: "user",
				error_operational_kind: quantizationCandidates.reason,
				details: [{
					message: description,
					path: ["provider", "quantizations"],
					keyword: quantizationCandidates.reason,
					params: {
						requested: quantizationCandidates.requested,
						available,
					},
				}],
				routing_diagnostics: {
					quantization: quantizationCandidates.diagnostics,
				},
				request_id: requestId,
				workspace_id: workspaceId,
			}),
		};
	}
	enabledProviders = quantizationCandidates.providers;
	if (enabledProviders.length > 0) {
		const hostedTools = resolveHostedTools({
			endpoint,
			body: mergedBody,
			providers: enabledProviders,
			model: resolvedModel || model,
		});
		if (hostedTools.ok === false) {
			const names = hostedTools.unsupportedTools.map((tool) => tool.type);
			return {
				ok: false,
				response: err("validation_error", {
					reason: "unsupported_hosted_tool",
					description: `Model "${resolvedModel || model}" has no provider that can run the hosted tool${names.length > 1 ? "s" : ""} ${names.join(", ")}. Remove ${names.length > 1 ? "them" : "it"}, or choose a model served on OpenAI's Responses API.`,
					error_type: "user",
					error_origin: "user",
					details: hostedTools.unsupportedTools.map((tool) => ({
						message: `Hosted tool "${tool.type}" cannot run on the providers serving this model.`,
						path: ["tools", tool.index],
						keyword: "unsupported_hosted_tool",
						params: { tool: tool.type, model: resolvedModel || model },
					})),
					request_id: requestId,
					workspace_id: workspaceId,
				}),
			};
		}
		for (const providerId of hostedTools.droppedProviderIds) {
			providerEnablementDropped.push({ providerId, reason: "hosted_tool_unsupported" });
		}
		enabledProviders = hostedTools.providers;
		mergedBody = hostedTools.body;
	}
	if (endpoint === "responses" && enabledProviders.length > 0) {
		const windowRouting = filterBackgroundWindowCandidates(mergedBody, enabledProviders);
		if (windowRouting.window && windowRouting.providers.length === 0) {
			const discounted = isDiscountedCompletionWindow(windowRouting.window);
			return {
				ok: false,
				response: err("validation_error", {
					reason: "background_window_unsupported",
					description: discounted
						? `Model "${resolvedModel || model}" has no provider that runs the ${windowRouting.window} background completion window. It is available on OpenAI for GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna.`
						: `Model "${resolvedModel || model}" has no provider that accepts background_options. Remove it, or choose a model served by OpenAI.`,
					error_type: "user",
					error_origin: "user",
					details: [{
						message: "No provider serving this model supports this background_options value.",
						path: ["background_options", "completion_window"],
						keyword: "background_window_unsupported",
						params: { completion_window: windowRouting.window, model: resolvedModel || model },
					}],
					request_id: requestId,
					workspace_id: workspaceId,
				}),
			};
		}
		for (const providerId of windowRouting.droppedProviderIds) {
			providerEnablementDropped.push({ providerId, reason: "background_window_unsupported" });
		}
		enabledProviders = windowRouting.providers;
	}
    const providerEnablementDiagnostics: ProviderEnablementDiagnostics = {
        capability: normalizedCapability,
        providersBefore: filteredProviders.map((provider) => provider.providerId),
        providersAfter: enabledProviders.map((provider) => provider.providerId),
        dropped: providerEnablementDropped,
    };
    if ((providerEnablementDropped.length > 0 || enabledProviders.length === 0) && (debugEnabled || enabledProviders.length === 0)) {
        console.log("[gateway] provider enablement", {
            requestId,
            model: resolvedModel || model,
            endpoint,
            capability: normalizedCapability,
            beforeCount: providerEnablementDiagnostics.providersBefore.length,
            afterCount: providerEnablementDiagnostics.providersAfter.length,
            dropped: providerEnablementDiagnostics.dropped,
        });
    }
    if (!enabledProviders.length) {
        return {
            ok: false,
            response: err("unsupported_model_or_endpoint", {
                model: resolvedModel || model,
                endpoint,
                request_id: requestId,
                workspace_id: workspaceId,
                provider_enablement: providerEnablementDiagnostics,
                provider_candidate_diagnostics: candidateDiagnostics,
                service_tier_routing: serviceTierRoutingResult.diagnostics,
                reason: missingPricingProviders.length > 0
                    ? "pricing_not_configured"
                    : serviceTierRoutingResult.diagnostics.requestedPlan
                        ? "service_tier_not_supported"
                    : "no_enabled_providers",
                missing_pricing_providers:
                    missingPricingProviders.length > 0
                        ? missingPricingProviders
                        : undefined,
            }),
        };
    }

    // console.log(`[DEBUG] beforeRequest: resolvedModel: ${resolvedModel}, original model: ${model}`);

    // 6) Meta + final ctx
    const returnMeta = normalizeReturnFlag(body?.meta ?? rawBody?.meta);
    const debugBody = (body?.debug ?? rawBody?.debug) ?? null;
    const returnUpstreamRequest = normalizeReturnFlag(
        debugBody?.return_upstream_request ??
        debugBody?.returnUpstreamRequest ??
        body?.echo_upstream_request ??
        rawBody?.echo_upstream_request
    );
    const returnUpstreamResponse = normalizeReturnFlag(
        debugBody?.return_upstream_response ??
        debugBody?.returnUpstreamResponse
    );
    const returnRoutingDiagnostics = getEffectiveRoutingHints(mergedBody).returnDiagnostics;
    const debugTrace = normalizeReturnFlag(debugBody?.trace);
    const traceLevel = (debugBody?.trace_level ?? debugBody?.traceLevel) as "summary" | "full" | undefined;
    const betaBody = ((body as any)?.beta ?? rawBody?.beta) as Record<string, any> | undefined;
    const openAIWebSocketModeRaw =
        betaBody?.openai_websocket_mode ??
        betaBody?.openaiWebsocketMode ??
        betaBody?.openai?.websocket_mode ??
        betaBody?.openai?.websocketMode;
    const beta: RequestBetaOptions | undefined = openAIWebSocketModeRaw === undefined
        ? undefined
        : {
            openai_websocket_mode: normalizeReturnFlag(openAIWebSocketModeRaw),
        };
    const debug = (debugEnabled || returnUpstreamRequest || returnUpstreamResponse || debugTrace)
        ? {
            enabled: debugEnabled,
            return_upstream_request: returnUpstreamRequest,
            return_upstream_response: returnUpstreamResponse,
            trace: debugTrace,
            trace_level: traceLevel ?? (debugTrace ? "full" : undefined),
        }
        : undefined;
    const meta: RequestMeta = makeMeta({
        endpoint,
        apiKeyId,
        apiKeyRef,
        apiKeyKid,
        requestId,
        stream,
        req,
        rawBody: rawBody && typeof rawBody === "object" ? (rawBody as Record<string, unknown>) : null,
        // Delegated OAuth keys authenticate as `kid_…` but belong to an OAuth app, so their
        // requests are attributed to the app and its user like OAuth access tokens are.
        authMethod: a.value.authMethod === "oauth" ? "oauth" : "api_key",
        oauthClientId: a.value.authMethod === "oauth" ? (a.value.oauthClientId ?? null) : null,
        oauthUserId: a.value.authMethod === "oauth" ? (userId ?? null) : null,
        returnMeta,
        returnRoutingDiagnostics,
        debug,
        providerCapabilitiesBeta: betaCapabilities,
        beta,
        contextMissReason: contextTelemetry?.missReason,
        spendPath: contextTelemetry?.spendPath,
        beforeContextMs: contextTelemetry?.totalMs ?? null,
        beforeContextCacheStatus: contextTelemetry?.cacheStatus ?? null,
        beforeContextKeyVersionMs: contextTelemetry?.keyVersionMs ?? null,
        beforeContextCacheReadMs: contextTelemetry?.cacheReadMs ?? null,
        beforeContextCreditRefreshMs: contextTelemetry?.creditRefreshMs ?? null,
        beforeContextRpcMs: contextTelemetry?.rpcMs ?? null,
        beforeContextEnrichMs: contextTelemetry?.enrichMs ?? null,
        beforeContextCacheWriteMs: contextTelemetry?.cacheWriteMs ?? null,
        beforeContextFallbackRemap: contextTelemetry?.fallbackRemap ?? null,
        startedAtMs: requestStartedAtMs,
        labels: requestLabels.labels,
    });
    const requestPath = meta.requestPath ?? null;

    const ctx: PipelineContext = {
		quotaUserId: userId ?? null,
		activeGuardrailIds: workspacePolicy.activeGuardrailIds ?? [],
		neverStoreContent: workspacePolicy.neverStoreContent === true,
		// The workspace setting or one of the key's guardrails, or the request's own (or its
		// preset's) require_zero_data_retention.
		zeroDataRetention:
			workspacePolicyResult.diagnostics.privacyZdrOnly === true ||
			getEffectiveRoutingHints(mergedBody).requireZeroDataRetention === true,
		contentDataLimits,
        endpoint,
        capability,
        requestId,
        billingRequestId: generatePublicId(),
        meta,
        rawBody,
        body: mergedBody,
        requestedModel: model,
        model: resolvedModel || model,
        workspaceId,
        stream,
        requestPath: requestPath ?? undefined,
        requestedParams: capabilityValidation.requestedParams,
        paramRoutingDiagnostics: capabilityValidation.paramRoutingDiagnostics,
        providerCandidateBuildDiagnostics: candidateDiagnostics,
        providerEnablementDiagnostics,
        plugins: normalizeGatewayPlugins(mergedBody?.plugins),
        creditCacheWrites,
        providers: enabledProviders,
        providerCapabilitiesBeta: betaCapabilities,
        pricing: context.pricing,
        gating: {
            key: context.key,
            keyLimit: context.keyLimit,
            credit: context.credit,
        },
        preset: presetInfo,
        promptTemplate: promptTemplateApplication && presetInfo
            ? { presetId: presetInfo.id, presetSlug: presetInfo.slug ?? null, versionLabel: presetInfo.versionLabel ?? null, ref: presetInfo.ref ?? null, ...promptTemplateApplication }
            : null,
        internal,
        // Enrichment data for observability (wide events)
        teamEnrichment: context.teamEnrichment ?? null,
        keyEnrichment: context.keyEnrichment ?? null,
        teamSettings: context.teamSettings ?? null,
        routingMode: resolvedRoutingMode,
        keyId: apiKeyId ?? null,
        testingMode: testingModeEnabled,
        routingDiagnostics: {
            workspacePolicy: workspacePolicyResult.diagnostics,
            dynamicRoute: dynamicRouteEvaluation,
			autoRouter: autoRouterEvaluation,
			...(requestModelFallbacks ? { requestModelFallbacks } : {}),
			...(modelSubstitution ? { modelSubstitution } : {}),
        },
        guardrailEnforcement: sensitiveInfoResult.enforcement,
        // Billing eligibility is server-owned, never a request body flag.
        billableInternalTesting: testingMode.reason === "admin",
        pricingInternalOnly,
    };

    Object.defineProperty(ctx, "retryRawBody", { value: retryRawBody, enumerable: false });

    // console.log(`[DEBUG] beforeRequest: final ctx.model: ${ctx.model}`);

    return { ok: true, ctx };
}
