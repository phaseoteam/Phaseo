// file: lib/gateway/execute/index.ts
// Purpose: Execute-stage logic for routing, attempts, and provider health.
// Why: Centralizes execution/failover behavior.
// How: Ranks candidates, attempts providers with failover, and records timing/usage.

import type { GatewayResponsePayload } from "@core/types";
import type { ByokKeyMeta, PipelineContext, ProviderAttemptLog, ProviderCandidate } from "../before/types";
import { recordLifecycleEvent, recordProviderResult } from "../lifecycle";
import { Timer } from "../telemetry/timer";
import { dispatchBackground, ensureRuntimeForBackground, getSupabaseAdmin } from "@/runtime/env";
import { BYOK_KEYS_PER_PROVIDER_LIMIT } from "@/core/byok";
import { getProviderPricingKey } from "../before/context.shared";
import { selectVideoProviderOptions } from "@core/video-provider-options";
import { readProviderCatalogTier } from "@core/serviceTiers";

export type PipelineTiming = {
	timer: Timer;
	internal: {
		adapterMarked: boolean;
	};
};

function dispatchProviderHealthBackground(task: () => Promise<unknown>): void {
	let releaseRuntime: () => void = () => {};
	try {
		releaseRuntime = ensureRuntimeForBackground();
	} catch (error) {
		console.error("[gateway] failed to preserve runtime for provider health", {
			error: error instanceof Error ? error.message : String(error),
		});
	}
	dispatchBackground((async () => {
		try {
			await task();
		} finally {
			releaseRuntime();
		}
	})());
}

import { guardCandidates, guardPricingFound, guardAllFailed } from "./guards";
import { err, json } from "./http";
import {
	canUseManagedCredential,
	filterCandidatesByCredential,
	managedCredentialUnavailableResponse,
	recordManagedPaymentRequired,
} from "./managedCredentials";
import { getBaseModel, calculateMaxTries, googleFlexMinimumHeadersTimeoutMs, longThinkingMinimumHeadersTimeoutMs } from "./utils";
import { rankProviders } from "./providers";
import { resolveProviderExecutor } from "../../executors";
import { applyAttemptHealth, classifyAttemptHealthDetail } from "./attempt-health";
import {
	admitThroughBreaker,
	classifyProviderHealthImpact,
	onCallEnd,
	onCallStart,
	maybeOpenOnRecentErrors,
	reportProbeResult,
} from "./health";
import { promptTokensFromUsage } from "./routing-cost";
import { logDebugEvent, previewValue, parseJsonLoose } from "../debug";

export type Bill = {
	cost_cents: number;
	currency: string;
	usage?: Record<string, any>;
	upstream_id?: string | null;
	finish_reason?: string | null;
};

// NOTE: Legacy RequestResult removed. Use IRRequestResult everywhere.

// ============================================================================
// IR-AWARE EXECUTION (NEW)
// ============================================================================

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
	IRModerationsRequest,
	IRModerationsResponse,
	IRRerankRequest,
	IRRerankResponse,
	IRDecisionsRequest,
	IRDecisionsResponse,
	IRExtractionRequest,
	IRExtractionResponse,
	IROcrRequest,
	IROcrResponse,
	IRParseRequest,
	IRParseResponse,
	IRMusicGenerateRequest,
	IRMusicGenerateResponse,
	IRVideoGenerationRequest,
	IRVideoGenerationResponse,
} from "@core/ir";
import type { ExecutorExecuteArgs, ProviderReceiptCheck } from "@executors/types";
import { createUpstreamTimingTracker } from "@executors/_shared/timing/upstream";
import { getReasoningEffortAllowlist, normalizeIRForProvider } from "./normalize";
import { clearDroppedParams, recordDroppedParams } from "./unsupportedParams";
import { preferTwelveHourCacheRoutes } from "./prompt-cache-ttl";
import { normalizeCapability } from "@/executors";
import { isSynchronousMediaCapability } from "@core/synchronous-media";
import {
	decisionIrForRoute, decisionQuestionLimit, filterCandidatesByModalities, filterEmbeddingCandidatesByModalities, filterDecisionCandidatesByModalities,
	requiredTypedDecisionFeatures, routeDecisionCandidates, routeGivesChoiceProbabilities, routeServesTypedDecisionFeatures,
	routeUploadedFileIds,
} from "./modalities";
import { loadPriceCard } from "../pricing";
import { stripUsagePricing } from "../usage";
import { getEffectiveRoutingHints } from "../requestRouting";
import { sanitizeUrlForLogging } from "@/lib/security/sanitizeUrl";
import { withoutStackFrames } from "@/lib/safe-json";
import { extractDownstreamRateLimitHeaders } from "../upstream-rate-limit-headers";
import { guardFreeRouteQuota, type FreeQuotaTiming } from "@core/customer-rate-limits";
import { chargeRateLimitPolicyTokens, guardRateLimitPolicies, prepareRateLimitPlan } from "@core/rate-limit-policies";
import { applySpendRuleBlocks } from "@core/spend-blocks";
import { shouldRecordLastUsed } from "@core/last-used-throttle";
import { applyUpstreamPromptCacheKey, resolveUpstreamPromptCacheKey } from "./prompt-cache-key";
import { assignDeployment, type Exposure } from "./provider-experiment";
import { resolveSessionAffinityPreference } from "./sticky-routing";
import {
	chargeManagedProvider,
	estimateProviderTokenReservation,
	providerLimitModel,
	providerQuotaPressure,
	releaseManagedProviderReservation,
	settleFailedManagedProviderReservation,
	type ProviderQuotaCharge,
} from "@core/provider-rate-limits";

const ATTEMPT_PREVIEW_LIMIT = 320;
const MAX_UPSTREAM_ERROR_BODY_BYTES = 32 * 1024;
const MAX_RETRYABLE_EXECUTOR_RETRIES = 0;
const SINGLE_PROVIDER_FAILURE_RETRIES = 0;
// Synchronous media operations bill per call and have no cross-provider idempotency. Once a
// provider has answered 2xx (and so charged), the request must not move to another provider,
// even if mapping or pricing the answer then fails.
export function stopsFallbackAfterProviderCharge(capability: string, providerSuccessCount: number): boolean {
	return isSynchronousMediaCapability(normalizeCapability(capability)) && providerSuccessCount > 0;
}
// Matches the database's per-workspace/provider storage limit. A configured
// credential must not be silently retained while being impossible to attempt.
export const MAX_BYOK_CREDENTIAL_ATTEMPTS = BYOK_KEYS_PER_PROVIDER_LIMIT;

function unsupportedReasoningEffortResponse(
	ctx: PipelineContext,
	model: string,
	supportedValues: string[],
): Response {
	const supported = Array.from(new Set(supportedValues));
	const message = `Reasoning effort "instant" is not supported for model "${model}".`;
	return json({
		error: "validation_error",
		reason: "unsupported_param",
		description: `${message} Supported values: ${supported.join(", ") || "none"}.`,
		error_type: "user",
		error_origin: "user",
		error_operational_kind: "unsupported_param",
		details: [{
			message,
			path: ["reasoning", "effort"],
			keyword: "unsupported_param",
			params: {
				param: "reasoning.effort",
				value: "instant",
				supported_values: supported,
			},
		}],
		request_id: ctx.requestId,
	}, 400);
}

export type CredentialAttemptPhase = "priority_byok" | "balanced_byok" | "gateway" | "fallback_byok";

export function buildCredentialAttemptPlan(
	rankedProviders: any[],
	options: {
		includeFallbackByok?: boolean;
		allowManagedFallback?: boolean;
		/** False for a candidate whose managed key is missing or whose account is out of credit. */
		canUseManagedCredential?: (candidate: ProviderCandidate) => boolean;
	} = {},
): Array<{
	routed: any;
	phase: CredentialAttemptPhase;
	credential: { kind: "gateway" } | { kind: "byok"; key: ByokKeyMeta };
}> {
	const modeForKey = (key: ByokKeyMeta): "priority" | "balanced" | "fallback" =>
		key.routingMode ?? (key.alwaysUse ? "priority" : "fallback");
	const keysForMode = (routed: any, mode: "priority" | "balanced" | "fallback") =>
		(routed.candidate.byokMeta ?? [])
			.filter((key: ByokKeyMeta) => modeForKey(key) === mode)
			.sort((a: ByokKeyMeta, b: ByokKeyMeta) =>
				(a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id),
			)
			.map((key: ByokKeyMeta) => ({
				routed,
				phase: mode === "priority"
					? "priority_byok" as const
					: mode === "balanced" ? "balanced_byok" as const : "fallback_byok" as const,
				credential: { kind: "byok" as const, key },
			}));

	const priorityAttempts = rankedProviders.flatMap((routed) => keysForMode(routed, "priority"));
	const limitedPriorityAttempts = priorityAttempts.slice(0, MAX_BYOK_CREDENTIAL_ATTEMPTS);
	const remainingByokAttempts = MAX_BYOK_CREDENTIAL_ATTEMPTS - limitedPriorityAttempts.length;
	const fallbackAttempts = options.includeFallbackByok === false
		? []
		: rankedProviders
			.flatMap((routed) => keysForMode(routed, "fallback"))
			.slice(0, remainingByokAttempts);

	const balancedAttempts = rankedProviders.flatMap((routed) => {
		const keys = keysForMode(routed, "balanced");
		if (keys.length) return keys;
		if (routed.candidate.credentialMode === "byok_only") return [];
		if (options.canUseManagedCredential && !options.canUseManagedCredential(routed.candidate)) return [];
		return [{
			routed,
			phase: "gateway" as const,
			credential: { kind: "gateway" as const },
		}];
	});
	// Routing exempts candidates tried first with the customer's own key from quota deranking,
	// so their managed attempts are reordered here: saturated ones after every other one, least
	// over their limit first.
	const pressure = new Map(balancedAttempts.map((attempt) => [attempt, attempt.credential.kind === "gateway"
		? providerQuotaPressure(attempt.routed.candidate.providerId, providerLimitModel(attempt.routed.candidate))
		: 0]));
	const gatewayAttempts = limitedPriorityAttempts.length === 0 || options.allowManagedFallback === true
		? [...balancedAttempts].sort((a, b) => {
			const left = pressure.get(a)!, right = pressure.get(b)!;
			return Math.sign(left) - Math.sign(right) || left - right;
		})
		: [];

	return [
		...limitedPriorityAttempts,
		...gatewayAttempts,
		...fallbackAttempts,
	];
}

type CredentialAttempt = ReturnType<typeof buildCredentialAttemptPlan>[number];

/**
 * A provider cache belongs to one account. When a pin names the credential that served
 * the cached turn, try that credential first for the pinned route; the others stay as
 * failover in their usual order.
 */
export function preferPinnedCredential(
	plan: CredentialAttempt[],
	sticky: {
		hintedProvider?: string | null;
		hintedProviderModelSlug?: string | null;
		hintedKeySource?: "gateway" | "byok" | null;
		hintedByokKeyId?: string | null;
	} | null | undefined,
): CredentialAttempt[] {
	if (!sticky?.hintedProvider || !sticky.hintedKeySource) return plan;
	const routeMatches = (attempt: CredentialAttempt) =>
		attempt.routed.candidate.providerId === sticky.hintedProvider
		&& (!sticky.hintedProviderModelSlug
			|| String(attempt.routed.candidate.providerModelSlug ?? "").trim() === sticky.hintedProviderModelSlug);
	const firstForRoute = plan.findIndex(routeMatches);
	if (firstForRoute < 0) return plan;
	const routed = plan[firstForRoute].routed;
	const pinnedIndex = plan.findIndex((attempt) => attempt.routed === routed && (
		sticky.hintedKeySource === "byok"
			? attempt.credential.kind === "byok" && attempt.credential.key.id === sticky.hintedByokKeyId
			: attempt.credential.kind === "gateway"
	));
	if (pinnedIndex <= firstForRoute) return plan;
	const reordered = [...plan];
	const [pinned] = reordered.splice(pinnedIndex, 1);
	reordered.splice(firstForRoute, 0, pinned);
	return reordered;
}

function shouldRetrySingleProviderStatus(status: number | null | undefined): boolean {
	const code = Number(status ?? 0);
	if (!Number.isFinite(code)) return false;
	if (code === 408 || code === 429) return true;
	return code >= 500;
}

/**
 * A fixed description for an executor that threw instead of returning an upstream
 * response: the error class only, never its stack or internal detail.
 */
export function thrownExecutorErrorDescription(err: unknown): string {
	const name = err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(err.name) ? err.name : "Error";
	return `executor_exception:${name}`;
}

function truncateAttemptText(value: unknown, limit = ATTEMPT_PREVIEW_LIMIT): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (trimmed.length <= limit) return trimmed;
	return `${trimmed.slice(0, limit)}...[truncated ${trimmed.length - limit} chars]`;
}

function normalizeUpstreamErrorCode(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	const withoutNamespace = trimmed.includes("#") ? trimmed.slice(trimmed.lastIndexOf("#") + 1) : trimmed;
	const withoutSuffix = withoutNamespace.includes(":")
		? withoutNamespace.slice(0, withoutNamespace.indexOf(":"))
		: withoutNamespace;
	return truncateAttemptText(withoutSuffix, 120);
}

function extractUpstreamErrorSummary(
	payload: unknown,
	upstreamHeaders?: Headers | null,
): {
	upstream_error_code: string | null;
	upstream_error_type: string | null;
	upstream_error_message: string | null;
	upstream_error_description: string | null;
	upstream_error_param: string | null;
} {
	if (!payload || typeof payload !== "object") {
		return {
			upstream_error_code: null,
			upstream_error_type: null,
			upstream_error_message: null,
			upstream_error_description: null,
			upstream_error_param: null,
		};
	}

	const obj = payload as Record<string, unknown>;
	const innerError =
		obj.error && typeof obj.error === "object" ? (obj.error as Record<string, unknown>) : null;
	const awsHeaderErrorType = normalizeUpstreamErrorCode(
		upstreamHeaders?.get("x-amzn-errortype"),
	);
	const namedExceptionEntry = Object.entries(obj).find(([key, value]) =>
		/exception$/i.test(key) && Boolean(value) && typeof value === "object",
	);
	const namedExceptionBody =
		namedExceptionEntry && typeof namedExceptionEntry[1] === "object"
			? (namedExceptionEntry[1] as Record<string, unknown>)
			: null;
	const fallbackCode =
		awsHeaderErrorType ??
		normalizeUpstreamErrorCode(obj.__type) ??
		(namedExceptionEntry ? normalizeUpstreamErrorCode(namedExceptionEntry[0]) : null) ??
		normalizeUpstreamErrorCode(obj.status) ??
		(typeof obj.error === "string"
			? obj.error
			: typeof obj.code === "string"
				? obj.code
				: typeof obj.error_code === "string"
					? obj.error_code
					: null);
	const fallbackType =
		awsHeaderErrorType ??
		normalizeUpstreamErrorCode(obj.__type) ??
		typeof obj.error_type === "string"
			? obj.error_type
			: typeof obj.type === "string"
				? obj.type
				: null;
	const fallbackMessage = truncateAttemptText(
		typeof namedExceptionBody?.message === "string"
			? namedExceptionBody.message
			: (typeof obj.message === "string" ? obj.message : null),
	);
	const fallbackDescription = truncateAttemptText(
		typeof namedExceptionBody?.description === "string"
			? namedExceptionBody.description
			: (typeof obj.description === "string" ? obj.description : null),
	);
	const rawParam = truncateAttemptText(
		typeof innerError?.param === "string"
			? innerError.param
			: (typeof obj.param === "string" ? obj.param : null),
	);
	const message =
		truncateAttemptText(
			typeof innerError?.message === "string" ? innerError.message : null,
		) ?? fallbackMessage;
	const normalizedMessage =
		rawParam && message && /^param\s+incorrect$/i.test(message)
			? `${message}: ${rawParam}`
			: message;

	return {
		upstream_error_code:
			normalizeUpstreamErrorCode(innerError?.code) ??
			normalizeUpstreamErrorCode(innerError?.status) ??
			normalizeUpstreamErrorCode(innerError?.type) ??
			normalizeUpstreamErrorCode(fallbackCode),
		upstream_error_type:
			normalizeUpstreamErrorCode(innerError?.status) ??
			normalizeUpstreamErrorCode(innerError?.type) ??
			normalizeUpstreamErrorCode(fallbackType),
		upstream_error_message: normalizedMessage,
		upstream_error_description:
			truncateAttemptText(
				typeof innerError?.description === "string" ? innerError.description : null,
			) ?? rawParam ?? fallbackDescription,
		upstream_error_param: rawParam,
	};
}

async function readUpstreamFailurePayload(result: {
	upstream: Response;
	rawResponse?: unknown;
}): Promise<{ payload: unknown; payload_preview: string | null }> {
	if (result.rawResponse !== undefined) {
		const rawPreview = truncateAttemptText(
			typeof result.rawResponse === "string"
				? result.rawResponse
				: JSON.stringify(result.rawResponse),
		);
		return { payload: result.rawResponse, payload_preview: rawPreview };
	}

	try {
		const clone = result.upstream.clone();
		if (!clone.body) {
			return { payload: null, payload_preview: null };
		}
		const reader = clone.body.getReader();
		const chunks: Uint8Array[] = [];
		let totalBytes = 0;
		let truncated = false;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				const remaining = MAX_UPSTREAM_ERROR_BODY_BYTES - totalBytes;
				if (remaining <= 0) {
					truncated = true;
					await reader.cancel("upstream_error_body_limit");
					break;
				}
				chunks.push(value.byteLength <= remaining ? value : value.slice(0, remaining));
				totalBytes += Math.min(value.byteLength, remaining);
				if (value.byteLength > remaining) {
					truncated = true;
					await reader.cancel("upstream_error_body_limit");
					break;
				}
			}
		} finally {
			reader.releaseLock();
		}
		const bytes = new Uint8Array(totalBytes);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		const text = new TextDecoder().decode(bytes);
		if (!text) {
			return { payload: null, payload_preview: null };
		}
		const previewSuffix = truncated ? "...[upstream error body truncated]" : "";
		try {
			const parsed = JSON.parse(text);
			return {
				payload: parsed,
				payload_preview: `${truncateAttemptText(JSON.stringify(parsed)) ?? ""}${previewSuffix}` || null,
			};
		} catch {
			return {
				payload: text,
				payload_preview: `${truncateAttemptText(text) ?? ""}${previewSuffix}` || null,
			};
		}
	} catch {
		return { payload: null, payload_preview: null };
	}
}

function getProviderAttempts(ctx: PipelineContext): ProviderAttemptLog[] {
	return (ctx.providerAttempts ??= []);
}

function recordProviderAttempt(
	ctx: PipelineContext,
	entry: ProviderAttemptLog,
): void {
	applyAttemptHealth(entry);
	getProviderAttempts(ctx).push(entry);
	recordProviderResult(ctx, entry);
}

/**
 * IR-aware request result
 * Similar to RequestResult but works with IR
 */
export type IRRequestResult = {
	// Hand a single exposure to the existing stream finalizer. null denotes caller cancellation.
	finishExperimentStream?: (ok: boolean | null, tokens: number, ttft: number | null) => void;
	healthContext?: { observationId: string; startedAt: number; probe: boolean; isProbe: boolean; provider: string; model: string };
	kind: "completed" | "stream";
	allowEmptySuccess?: boolean;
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
		| import("@core/three-d-schema").ThreeDJob
		| IRMusicGenerateResponse; // IR response (for completed requests)
	normalized?: GatewayResponsePayload;
	upstream: Response;
	stream?: ReadableStream<Uint8Array> | null;
	usageFinalizer?: (() => Promise<Bill | null>) | null;
	// The finalizer reads usage straight from the upstream stream; prefer it over usage in
	// transformed client frames, which may omit meters such as Anthropic cache writes.
	usageFinalizerAuthoritative?: boolean;
	// The finalizer's usage so far, read synchronously; usage frames price from it.
	usageSnapshot?: (() => Bill["usage"] | null) | null;
	provider: string;
	apiModelId?: string | null;
	pricingKey?: string | null;
	providerModelSlug?: string | null;
	generationTimeMs: number;
	bill: Bill;
	keySource?: "gateway" | "byok";
	byokKeyId?: string | null;
	providerRateLimitReservation?: ProviderQuotaCharge | null;
	mappedRequest?: string;
	rawResponse?: any;
	/** Provider-signed receipt check; settles once the upstream body has been read. */
	providerReceipt?: Promise<ProviderReceiptCheck>;
};

export type RequestResult = IRRequestResult;

/**
 * Execute request using IR pipeline
 * @param ctx - Pipeline context
 * @param ir - IR chat request
 * @param timing - Timing tracker
 * @returns IR request result or error response
 */
export async function doRequestWithIR(
	ctx: PipelineContext,
	ir:
		| IRChatRequest
		| IREmbeddingsRequest
		| IRModerationsRequest
		| IRRerankRequest
		| IRDecisionsRequest
		| IRExtractionRequest
		| IRImageGenerationRequest
		| IRAudioSpeechRequest
		| IRAudioTranscriptionRequest
		| IRAudioTranslationRequest
		| IRVideoGenerationRequest
		| IROcrRequest
		| IRParseRequest
		| IRMusicGenerateRequest,
	timing: PipelineTiming,
): Promise<Response | { ok: true; result: IRRequestResult }> {
	const baseModel = getBaseModel(ctx.model);

	// 1) Guard: Check candidates exist
	const candidatesGuard = await timing.timer.span("execute_guard_candidates", () =>
		guardCandidates(ctx, timing),
	);
	if (!candidatesGuard.ok) return (candidatesGuard as { ok: false; response: Response }).response;
	let candidates = candidatesGuard.value;
	const normalizedCapability = normalizeCapability(ctx.capability);

	// 1.1) Drop providers this request cannot authenticate to: no managed key in the
	// Worker (or a managed account out of credit) and no BYOK key of the customer's.
	const credentialFilter = filterCandidatesByCredential(candidates, normalizedCapability);
	if (credentialFilter.skipped.length > 0) {
		(ctx as any).routingDiagnostics = {
			...((ctx as any).routingDiagnostics ?? {}),
			managedCredentialSkipped: credentialFilter.skipped,
		};
		if (!credentialFilter.candidates.length) {
			return managedCredentialUnavailableResponse(ctx, credentialFilter.skipped);
		}
		candidates = credentialFilter.candidates;
	}

	// 1.5) Filter providers by requested input/output modalities
	if (normalizedCapability === "extraction.extract" && (ir as IRExtractionRequest).images?.length) {
		candidates = candidates.filter(candidate => candidate.inputModalities?.includes("image") && candidate.capabilityParams?.images === true);
		if (!candidates.length) return Response.json({ error: "unsupported_parameter", message: "No extraction route supports image input.", request_id: ctx.requestId }, { status: 400 });
	}
	if (normalizedCapability === "extraction.extract" && (ir as IRExtractionRequest).documents?.length) {
		candidates = candidates.filter(candidate => candidate.inputModalities?.includes("file") && candidate.capabilityParams?.documents === true);
		if (!candidates.length) return Response.json({ error: "unsupported_parameter", message: "No extraction route supports document input.", request_id: ctx.requestId }, { status: 400 });
	}
	if (normalizedCapability === "decisions.make" && (ir as IRDecisionsRequest).decisionContext) {
		const native = (ir as IRDecisionsRequest).decisionContext!;
		const requestsImageDetail = typeof native.input !== "string" && native.input.some(message =>
			typeof message.content !== "string" && message.content.some(part =>
				part.type === "input_image" && part.detail != null && part.detail !== "auto"));
		if (native.safety_identifier != null || requestsImageDetail) {
			candidates = candidates.filter(candidate => candidate.providerId === "openai");
			if (!candidates.length) return Response.json({
				error: "unsupported_parameter",
				model: ctx.model, endpoint: ctx.endpoint, request_id: ctx.requestId,
				message: "safety_identifier and explicit image detail are supported only on OpenAI Decisions routes.",
			}, { status: 400 });
		}
	}
	if (normalizedCapability === "decisions.make") {
		const decisionRoutes = candidates;
		const routed = routeDecisionCandidates(candidates, ir as IRDecisionsRequest);
		candidates = routed.candidates;
		if (routed.dropAudio) delete (ir as IRDecisionsRequest).audio;
		if (!candidates.length) {
			const decisions = ir as IRDecisionsRequest;
			const questionCount = Object.keys(decisions.questions ?? {}).length;
			// `decisionRoutes` is already narrowed by provider selection and
			// credentials; routes that fail for another reason (no Box, no media)
			// must not set the limit the caller is told about.
			const eligibleRoutes = filterDecisionCandidatesByModalities(decisionRoutes, decisions, { ignoreQuestionLimit: true });
			const questionLimit = Math.max(0, ...eligibleRoutes.map(decisionQuestionLimit));
			if (eligibleRoutes.length && questionCount > questionLimit) {
				return Response.json({ error: "unsupported_parameter", model: ctx.model, endpoint: ctx.endpoint,
					request_id: ctx.requestId,
					message: `This request has ${questionCount} questions, and none of the routes available for this request accepts more than ${questionLimit}.`,
				}, { status: 400 });
			}
			if (Object.values(decisions.questions ?? {}).some(question => question.type === "locate") &&
				!decisionRoutes.some(route => route.capabilityParams?.locate === true)) {
				return Response.json({ error: "unsupported_parameter", model: ctx.model, endpoint: ctx.endpoint,
					request_id: ctx.requestId,
					message: "No route for this model supports locate questions. Use a model that lists locate support, such as perplexity/pplx-decider-v1.3 or perplexity/pplx-decider-flash-v1.3.",
				}, { status: 400 });
			}
			const typedFeatures = requiredTypedDecisionFeatures(decisions);
			if (typedFeatures.length && !decisionRoutes.some(route => routeServesTypedDecisionFeatures(route, typedFeatures))) {
				return Response.json({ error: "unsupported_parameter", model: ctx.model, endpoint: ctx.endpoint,
					request_id: ctx.requestId,
					message: `No route for this model answers ${typedFeatures.join(", ")} questions. Use a model that lists them, such as liquid-ai/d1.2 or liquid-ai/d1.2-ultra.`,
				}, { status: 400 });
			}
			if (Object.values(decisions.questions ?? {}).some(question => question.type === "ranking") &&
				!decisionRoutes.some(routeGivesChoiceProbabilities)) {
				return Response.json({ error: "unsupported_parameter", model: ctx.model, endpoint: ctx.endpoint,
					request_id: ctx.requestId,
					message: "No route for this model returns choice probabilities, which ranking questions need. Use a model that answers choice questions with probabilities, such as liquid-ai/d1.2.",
				}, { status: 400 });
			}
			if (Object.values(decisions.questions ?? {}).some(question => question.type === "box") ||
				decisions.providerOptions?.typesafe?.long_context === true) {
				return Response.json({ error: "unsupported_parameter", model: ctx.model, endpoint: ctx.endpoint,
					request_id: ctx.requestId,
					message: "No route supports the requested decision inputs and Box or TypeSafe long-context capabilities.",
				}, { status: 400 });
			}
			return err("unsupported_modalities", { model: ctx.model, endpoint: ctx.endpoint,
				request_id: ctx.requestId, reason: "unsupported_modalities" });
		}
	}
	if (normalizedCapability === "text.generate") {
		const filtered = await timing.timer.span("execute_filter_modalities", () =>
			filterCandidatesByModalities(candidates, ir as IRChatRequest, { protocol: ctx.protocol }),
		);
		if (!filtered.length) {
			return err("unsupported_modalities", {
				model: ctx.model,
				endpoint: ctx.endpoint,
				request_id: ctx.requestId,
				reason: "unsupported_modalities",
			});
		}
		const fileIdRouting = routeUploadedFileIds(filtered, ir as IRChatRequest);
		if (fileIdRouting.ok === false) {
			return err("unsupported_modalities", {
				model: ctx.model,
				endpoint: ctx.endpoint,
				request_id: ctx.requestId,
				reason: "file_id_provider_required",
				description: `An uploaded file_id can be read only by the provider account that issued it, and this request could go to ${fileIdRouting.providers.join(", ")}. Pin the provider that holds the file with provider.only, or send the file as data or a URL.`,
				providers: fileIdRouting.providers,
			});
		}
		candidates = fileIdRouting.candidates;

		// `instant` is a valid public Responses value, but only providers whose
		// capability metadata (or explicit provider profile) advertises it may
		// receive the request. Filter unsupported routes before ranking or any
		// executor work so normalization cannot silently downgrade the value.
		if (
			ctx.protocol === "openai.responses" &&
			(ir as IRChatRequest).reasoning?.effort === "instant"
		) {
			const supportedCandidates = candidates.filter((candidate) => {
				const providerModelSlug = typeof candidate.providerModelSlug === "string"
					? candidate.providerModelSlug.trim()
					: "";
				const modelForReasoning = providerModelSlug || baseModel;
				return getReasoningEffortAllowlist(
					candidate.capabilityParams,
					candidate.providerId,
					modelForReasoning,
				).includes("instant");
			});
			if (!supportedCandidates.length) {
				const supportedValues = candidates.flatMap((candidate) => {
					const providerModelSlug = typeof candidate.providerModelSlug === "string"
						? candidate.providerModelSlug.trim()
						: "";
					return getReasoningEffortAllowlist(
						candidate.capabilityParams,
						candidate.providerId,
						providerModelSlug || baseModel,
					);
				});
				return unsupportedReasoningEffortResponse(ctx, baseModel, supportedValues);
			}
			candidates = supportedCandidates;
		}
	}
	if (normalizedCapability === "embeddings") {
		const filtered = await timing.timer.span("execute_filter_modalities", () =>
			filterEmbeddingCandidatesByModalities(candidates, ir as IREmbeddingsRequest),
		);
		if (!filtered.length) {
			return err("unsupported_modalities", {
				model: ctx.model,
				endpoint: ctx.endpoint,
				request_id: ctx.requestId,
				reason: "unsupported_modalities",
			});
		}
		candidates = filtered;
	}

	// 1.55) Spend rule blocks: drop the routes an active block covers (free routes stay unless
	// the rule blocks free models), or refuse the request with a 429 when none is left. Read from
	// the isolate cache or KV once per request, never from Postgres; fails open.
	const spendGate = await timing.timer.span("execute_spend_rule_blocks", () =>
		applySpendRuleBlocks(ctx, candidates, baseModel),
	);
	if (spendGate.response) return spendGate.response;
	candidates = spendGate.candidates;

	// 1.6) Guard: Ensure at least one provider has pricing configured
	const anyPricingAvailable = candidates.some((entry) => Boolean(entry.pricingCard));
	if (!anyPricingAvailable && !ctx.testingMode) {
		const pricingGuard = await timing.timer.span("execute_guard_pricing", () =>
			guardPricingFound(false, ctx, timing),
		);
		if (!pricingGuard.ok) return (pricingGuard as { ok: false; response: Response }).response;
	}

	// 2) Rank providers (health-aware)
	const routingHints = getEffectiveRoutingHints(ctx.body);
	const rankedByHealth = await timing.timer.span("execute_rank_providers", () =>
		rankProviders(candidates, ctx),
	);
	// A request for OpenAI's 12-hour cache tries the routes that can take it first.
	const ranked = normalizedCapability === "text.generate"
		? preferTwelveHourCacheRoutes(rankedByHealth, ir as IRChatRequest, baseModel, {
			explicitOrder: Array.isArray((routingHints.merged as any)?.order) && (routingHints.merged as any).order.length > 0,
		})
		: rankedByHealth;

	// 3) Try providers in order (failover up to 5)
	const allowFallbacks = routingHints.allowFallbacks;
	const maxTries = calculateMaxTries(ranked.length, allowFallbacks);
	const rankedProviders = ranked.slice(0, maxTries);
	const credentialPlan = preferPinnedCredential(buildCredentialAttemptPlan(rankedProviders, {
		includeFallbackByok: true,
		allowManagedFallback: ctx.teamSettings?.byokFallbackEnabled === true,
		canUseManagedCredential: (candidate) => canUseManagedCredential(candidate, normalizedCapability),
	}), (ctx as any).routingDiagnostics?.stickyRouting);
	if (credentialPlan.length === 0 && rankedProviders.some((entry) => entry.candidate.credentialMode === "byok_only")) {
		return err("byok_credentials_required", {
			reason: "byok_credentials_required",
			message: "The selected route requires your own provider credential. Add an eligible BYOK key and retry.",
			model: ctx.model,
			endpoint: ctx.endpoint,
			request_id: ctx.requestId,
		});
	}
	ctx.credentialPlan = credentialPlan.map((entry, index) => ({
		attempt_number: index + 1,
		provider: entry.routed.candidate.providerId,
		credential_phase: entry.phase,
		key_source: entry.credential.kind === "byok" ? "byok" : "gateway",
		byok_key_id: entry.credential.kind === "byok" ? entry.credential.key.id : null,
	}));
	let anyPricingFound = anyPricingAvailable;
	recordLifecycleEvent(ctx, { type: "routing.completed", model: baseModel });

	for (let attempt = 0; attempt < credentialPlan.length; attempt++) {
		const choice = credentialPlan[attempt];
		// An earlier attempt in this request may have found the managed account unpaid.
		if (choice.credential.kind === "gateway" && !canUseManagedCredential(choice.routed.candidate, normalizedCapability)) {
			continue;
		}

		// Use IR-aware attempt function
		const result = await attemptProviderWithIR(
			choice.routed,
			ctx,
			ir,
			timing,
			baseModel,
			rankedProviders.length === 1,
			attempt + 1,
			choice.credential,
			choice.phase,
			attempt < credentialPlan.length - 1,
		);

		if (result.ok) {
			if (choice.credential.kind === "byok" && shouldRecordLastUsed("byok_keys", choice.credential.key.id)) {
				const usedKeyId = choice.credential.key.id;
				dispatchProviderHealthBackground(async () => {
					const { error } = await getSupabaseAdmin()
						.from("byok_keys")
						.update({ last_used_at: new Date().toISOString() })
						.eq("id", usedKeyId)
						.eq("workspace_id", ctx.workspaceId);
					if (error) {
						console.error("[gateway] Failed to mark BYOK key as used", {
							workspaceId: ctx.workspaceId,
							keyId: usedKeyId,
							error: error.message,
						});
					}
				});
			}
			return result;
		}
		if ("response" in result && result.response) return result.response;
		if ("stopFallback" in result && result.stopFallback) {
			anyPricingFound = true;
			break;
		}

		if ("skip" in result && result.skip === "no_pricing") {
			continue;
		}

		if ("skip" in result && result.skip === "blocked") {
			continue;
		}

		anyPricingFound = true;
	}

	// 4) Guard: Check if any pricing was found
	const pricingGuard = await timing.timer.span("execute_guard_pricing", () =>
		guardPricingFound(anyPricingFound, ctx, timing),
	);
	if (!pricingGuard.ok) return (pricingGuard as { ok: false; response: Response }).response;

	// 5) All providers failed
	const failureGuard = await timing.timer.span("execute_guard_all_failed", () =>
		guardAllFailed(ctx, timing),
	);
	return (failureGuard as { ok: false; response: Response }).response;
}

/**
 * Attempt to execute IR request with a specific provider
 * Execute a single provider attempt for IR requests
 */
async function attemptProviderWithIR(
	routed: any, // RoutedCandidate type
	ctx: PipelineContext,
	ir:
		| IRChatRequest
		| IREmbeddingsRequest
		| IRModerationsRequest
		| IRRerankRequest
		| IRDecisionsRequest
		| IRExtractionRequest
		| IRImageGenerationRequest
		| IRAudioSpeechRequest
		| IRAudioTranscriptionRequest
		| IRAudioTranslationRequest
		| IRVideoGenerationRequest
		| IROcrRequest
		| IRParseRequest
		| IRMusicGenerateRequest,
	timing: PipelineTiming,
	baseModel: string,
	allowSingleProviderRetry: boolean,
	attemptNumber: number,
	credential: { kind: "gateway" } | { kind: "byok"; key: ByokKeyMeta },
	credentialPhase: CredentialAttemptPhase,
	hasAlternateCandidates = false,
): Promise<{ ok: true; result: IRRequestResult } | { ok: false; skip?: string; stopFallback?: boolean; response?: Response }> {
	const attemptErrors: Array<Record<string, unknown>> = (ctx.attemptErrors ??= []);
	const attemptPrefix = `attempt_${attemptNumber}`;
	const attemptStartedAtEpochMs = Date.now();
	const attemptStartedAt = performance.now();
	// Candidate guards, modality and spend-rule filters, ranking and the credential plan.
	if (attemptNumber === 1) timing.timer.between("execute_to_attempt", "execute_start");

	// Extract candidate from RoutedCandidate
	const candidate = routed.candidate;
	const callKind = ctx.lifecycleParentSpanId ? "nested" : attemptNumber > 1 ? "retry" : ctx.lifecycle?.events.some((event) => event.type === "provider.started" && !event.parent_span_id) ? "continuation" : "initial";
	const lifecycleSpanId = recordLifecycleEvent(ctx, { type: "provider.admission", provider: candidate.providerId, model: baseModel, attempt_number: attemptNumber, call_kind: callKind });
	ctx.lifecycleProviderSpanId = lifecycleSpanId;
    const healthProvider = candidate.privateEndpoint ? routed.health.provider : candidate.providerId;
	const credentialLog = {
		lifecycle_span_id: lifecycleSpanId,
		started_at_unix_ms: attemptStartedAtEpochMs,
		credential_phase: credentialPhase,
		key_source: credential.kind === "byok" ? "byok" as const : "gateway" as const,
		byok_key_id: credential.kind === "byok" ? credential.key.id : null,
	};
	const candidateApiModelId =
		typeof candidate.apiModelId === "string" && candidate.apiModelId.trim().length > 0
			? candidate.apiModelId.trim()
			: null;

	const providerModelSlug = typeof candidate.providerModelSlug === "string"
		? candidate.providerModelSlug.trim()
		: candidate.providerModelSlug;
	// Resolve pricing and enforce customer admission before acquiring a health probe.
	let pricingCard = candidate.pricingCard ?? null;
	if (!pricingCard) {
		// Overlap independent reads. The guard below still owns all quota mutations.
		prepareRateLimitPlan(ctx);
		pricingCard = await timing.timer.span(`${attemptPrefix}_load_pricecard`, () =>
			loadPriceCard(candidate.providerId, candidateApiModelId ?? baseModel, ctx.capability, providerModelSlug, candidate.accessScope === "internal"),
		);
		if (pricingCard) candidate.pricingCard = pricingCard;
	}
	// Workspace rate limit policies: counted once per request (the plan is read
	// once and admissions are memoized), and never for response-cache hits.
	const policyResponse = await timing.timer.span(`${attemptPrefix}_rate_limit_policies`, () => guardRateLimitPolicies(ctx));
	if (policyResponse) {
		recordLifecycleEvent(ctx, { type: "provider.rejected", span_id: lifecycleSpanId, provider: candidate.providerId, model: baseModel, outcome: "quota_rejected", status: policyResponse.status });
		return { ok: false, response: policyResponse };
	}
	if (pricingCard && (!pricingCard.currency || pricingCard.currency.toUpperCase() === "USD") &&
		!pricingCard.rules.some((rule) => rule.currency && rule.currency.toUpperCase() !== "USD")) {
		const freeQuotaTiming: FreeQuotaTiming = {};
		const freeQuotaResponse = await timing.timer.span(`${attemptPrefix}_free_customer_quota`, () =>
			guardFreeRouteQuota({
				workspaceId: ctx.workspaceId,
				userId: ctx.quotaUserId,
				requestId: ctx.requestId,
				admissionId: ctx.billingRequestId,
				pricingCard,
				internal: ctx.internal,
				testingMode: ctx.testingMode,
				timing: freeQuotaTiming,
			}),
		);
		// Free-model admission parts: customer limits read, then the counter Durable Object.
		if (freeQuotaTiming.limitsMs !== undefined) timing.timer.record(`${attemptPrefix}_free_quota_limits`, freeQuotaTiming.limitsMs);
		if (freeQuotaTiming.counterMs !== undefined) timing.timer.record(`${attemptPrefix}_free_quota_counter`, freeQuotaTiming.counterMs);
		if (freeQuotaResponse) {
			recordLifecycleEvent(ctx, { type: "provider.rejected", span_id: lifecycleSpanId, provider: candidate.providerId, model: baseModel, outcome: "quota_rejected", status: freeQuotaResponse.status });
			return { ok: false, response: freeQuotaResponse };
		}
	}
	const admission = await timing.timer.span(`${attemptPrefix}_breaker`, () =>
		admitThroughBreaker(
			ctx.endpoint,
			healthProvider,
			baseModel,
			ctx.workspaceId,
			ctx.requestId,
			routed.health,
		),
	);
	if (admission === "blocked") {
		attemptErrors.push({
			...credentialLog,
			provider: candidate.providerId,
			endpoint: ctx.endpoint,
			attempt_number: attemptNumber,
			type: "blocked",
		});
		recordProviderAttempt(ctx, {
			...credentialLog,
			attempt_number: attemptNumber,
			provider: candidate.providerId,
			endpoint: ctx.endpoint,
			model: baseModel,
			api_model_id: candidateApiModelId,
			provider_model_slug: null,
			outcome: "blocked",
			type: "blocked",
			duration_ms: Math.round(performance.now() - attemptStartedAt),
			was_probe: false,
		});
		return { ok: false, skip: "blocked" };
	}
	const isProbe = admission === "probe";
	const healthObservation = { observationId: crypto.randomUUID(), startedAt: attemptStartedAtEpochMs, probe: isProbe };
	if (!pricingCard || (pricingCard.currency && pricingCard.currency.toUpperCase() !== "USD") ||
		pricingCard.rules.some((rule) => rule.currency && rule.currency.toUpperCase() !== "USD")) {
		attemptErrors.push({
			...credentialLog,
			provider: candidate.providerId,
			endpoint: ctx.endpoint,
			attempt_number: attemptNumber,
			type: "no_pricing",
			duration_ms: Math.round(performance.now() - attemptStartedAt),
			was_probe: isProbe,
		});
		recordProviderAttempt(ctx, {
			...credentialLog,
			attempt_number: attemptNumber,
			provider: candidate.providerId,
			endpoint: ctx.endpoint,
			model: baseModel,
			api_model_id: candidateApiModelId,
			provider_model_slug: providerModelSlug ?? null,
			outcome: "no_pricing",
			type: "no_pricing",
			duration_ms: Math.round(performance.now() - attemptStartedAt),
			was_probe: isProbe,
		});
		return { ok: false, skip: "no_pricing" };
	}

	// Execute using provider-capability executor
	let t0 = performance.now();
	// The headers deadline is only safe when the provider streams (see the tracker).
	// Google Flex queues work before returning headers; give it the documented
	// ten-minute wait while retaining caller cancellation and a bounded deadline.
	// Long-thinking models get the longer wait their provider documents.
	const upstreamTracker = createUpstreamTimingTracker(ctx.gatewayTimingTrace, {
		applyHeadersDeadline: ctx.stream === true,
		minimumHeadersTimeoutMs: Math.max(
			googleFlexMinimumHeadersTimeoutMs(candidate.providerId, candidate.capabilityParams, ctx.body) ?? 0,
			longThinkingMinimumHeadersTimeoutMs(candidate.providerId, providerModelSlug || baseModel) ?? 0,
		) || undefined,
	});
	let providerRateLimitReservation: ProviderQuotaCharge | null = null;
	let exposure: Exposure | null = null;
	function finishExperiment(ok: boolean | null, status: number, tokens: number, ttft?: number | null) {
		const assigned = exposure;
		if (!assigned) return;
		exposure = null;
		const duration = performance.now() - experimentStart;
		assigned.finish(ok, status, duration, tokens, ttft);
	}
	let experimentStart = 0;
	try {
		timing.timer.mark("adapter_start");
		if (!timing.internal.adapterMarked) {
			timing.timer.between("internal_latency_ms", "request_start", "adapter_start");
			timing.internal.adapterMarked = true;
		}
		// Health accounting is advisory and must not delay the upstream request.
		dispatchProviderHealthBackground(() =>
			onCallStart(ctx.endpoint, healthProvider, baseModel),
		);
		t0 = performance.now();

		// Never let a failed provider attempt's timestamp leak into billing for
		// the next candidate. The upstream tracker below records the selected
		// response's actual dispatch time for every executor.
		delete (ctx.meta as Record<string, unknown>).upstreamStartMs;
		delete (ctx.meta as Record<string, unknown>).selectedUpstreamFetchStartMs;
		delete (ctx.meta as Record<string, unknown>).latency_ms;
		delete (ctx.meta as Record<string, unknown>).generation_ms;
		const executorResolveStart = performance.now();
		const executor = resolveProviderExecutor(candidate.providerId, ctx.capability);
		timing.timer.record(
			`${attemptPrefix}_resolve_executor`,
			performance.now() - executorResolveStart,
		);
		if (!executor) {
			attemptErrors.push({
				...credentialLog,
				provider: candidate.providerId,
				endpoint: ctx.endpoint,
				attempt_number: attemptNumber,
				type: "unsupported_executor",
			});
			recordProviderAttempt(ctx, {
				...credentialLog,
				attempt_number: attemptNumber,
				provider: candidate.providerId,
				endpoint: ctx.endpoint,
				model: baseModel,
				api_model_id: candidateApiModelId,
				provider_model_slug: providerModelSlug ?? null,
				outcome: "unsupported_executor",
				type: "unsupported_executor",
				duration_ms: Math.round(performance.now() - attemptStartedAt),
				was_probe: isProbe,
			});
			return { ok: false, skip: "unsupported_executor" };
		}

		const normalizedCapability = normalizeCapability(ctx.capability);
		const isTextGenerate = normalizedCapability === "text.generate";
		const modelForReasoning = providerModelSlug?.trim() || baseModel;
		const captureProviderPayloads =
			ctx.teamSettings?.ioLoggingEnabled === true &&
			ctx.teamSettings?.ioLoggingIncludeProviderPayloads === true;

		if (isTextGenerate) clearDroppedParams(ctx);
		const normalizedIr = await timing.timer.span(`${attemptPrefix}_normalize_ir`, () =>
			isTextGenerate
				? normalizeIRForProvider(
					ir as IRChatRequest,
					candidate.providerId,
					ctx.protocol as any,
					{
						capabilityParams: candidate.capabilityParams,
						providerMaxOutputTokens: candidate.maxOutputTokens,
						modelForReasoning,
						onDroppedParams: (dropped) => recordDroppedParams(ctx, candidate.providerId, dropped),
						pricingCard: candidate.pricingCard,
					},
				)
				: normalizedCapability === "video.generate"
					? selectVideoProviderOptions(ir as IRVideoGenerationRequest, candidate.providerId)
					: ir,
		);
		if (credential.kind === "gateway" && !ctx.testingMode) {
			// Estimated only when the provider has a token limit.
			const reservationTokens = () => estimateProviderTokenReservation({
				providerId: candidate.providerId,
				capability: normalizedCapability,
				body: ctx.rawBody,
				requestedMaxOutputTokens: isTextGenerate
					? (normalizedIr as IRChatRequest).maxTokens
					: null,
				providerMaxInputTokens: candidate.maxInputTokens,
				providerMaxOutputTokens: candidate.maxOutputTokens,
			});
			// Counted globally in the background; never awaited. A provider and model that
			// reached a limit is deranked by routing, not skipped here.
			providerRateLimitReservation = chargeManagedProvider({
				providerId: candidate.providerId,
				model: providerLimitModel({ providerModelSlug, apiModelId: candidateApiModelId }),
				reservationTokens,
				reservationRequests: candidate.providerId === "together" && normalizedCapability === "decisions.make"
					? Object.keys((ir as any).questions ?? {}).length : 1,
			});
		}
		let reservationDenial: import("@core/video-reservations").VideoReservationDenial | undefined;
		const catalogTier = readProviderCatalogTier(candidate.capabilityParams);
		// Upstream prompt cache keys are namespaced per workspace. ctx.body keeps the
		// client key for sticky routing inside Phaseo. A session_id only becomes an
		// upstream key while session affinity is on (routing.session_affinity: false opts out).
		const upstreamPromptCacheKey = isTextGenerate
			? await timing.timer.span(`${attemptPrefix}_prompt_cache_key`, () => resolveUpstreamPromptCacheKey({
				workspaceId: ctx.workspaceId,
				promptCacheKey: (ir as IRChatRequest).promptCacheKey,
				sessionId: resolveSessionAffinityPreference(ctx.rawBody) ? ctx.meta.sessionId : undefined,
			}))
			: null;
		const tieredIr = isTextGenerate && catalogTier
			? { ...normalizedIr, serviceTier: catalogTier.upstream ?? undefined }
			: normalizedIr;
		const executorIr = isTextGenerate
			? applyUpstreamPromptCacheKey(tieredIr as IRChatRequest, candidate.providerId, upstreamPromptCacheKey)
			: normalizedCapability === "decisions.make"
				? decisionIrForRoute(tieredIr as IRDecisionsRequest, candidate)
				: tieredIr;
		if (callKind === "initial" && credential.kind !== "byok" && !isProbe && isTextGenerate) {
			exposure = await assignDeployment(ctx, candidate, candidateApiModelId ?? baseModel, catalogTier?.name ?? "standard", pricingCard);
			if (exposure) experimentStart = performance.now();
		}
		const deployment = exposure?.upstream ?? providerModelSlug;
		const buildExecutorArgs = () =>
			({
				ir: executorIr,
				requestId: ctx.requestId,
				workspaceId: ctx.workspaceId,
				providerId: candidate.providerId,
				apiKeyId: ctx.keyId,
				onReservationDenied: (denial) => { reservationDenial = denial; },
				endpoint: ctx.endpoint,
				protocol: ctx.protocol as any,
				capability: ctx.capability,
				providerModelSlug: deployment,
				privateEndpoint: candidate.privateEndpoint ?? null,
				capabilityParams: candidate.capabilityParams,
				maxInputTokens: candidate.maxInputTokens,
				maxOutputTokens: candidate.maxOutputTokens,
				byokMeta: credential.kind === "byok" ? [credential.key] : [],
				pricingCard,
				upstreamTiming: upstreamTracker.timing,
				hasAlternateCandidates,
				meta: {
					debug: ctx.meta.debug,
					returnMeta: ctx.meta.returnMeta,
					echoUpstreamRequest: Boolean(ctx.meta.debug?.return_upstream_request),
					// Provider payload capture is an explicit workspace opt-in.
					returnUpstreamRequest: captureProviderPayloads,
					returnUpstreamResponse: captureProviderPayloads,
					upstreamStartMs: ctx.meta.upstreamStartMs, // Pass timing to executor
					requestedModel:
						typeof (ctx.rawBody as any)?.model === "string"
							? ((ctx.rawBody as any).model as string)
							: undefined,
					appId: ctx.meta.appId ?? null,
					sessionId: ctx.meta.sessionId ?? null,
					cacheAffinityKey: upstreamPromptCacheKey?.key ?? null,
					requestUserId: ctx.meta.requestUserId ?? null,
					trace: ctx.meta.trace ?? null,
					moonshotNonce: ctx.meta.moonshotNonce,
					testId: ctx.meta.testId ?? null,
					apiKeyRef: ctx.meta.apiKeyRef ?? null,
					authMethod: ctx.meta.authMethod ?? "api_key",
					oauthClientId: ctx.meta.oauthClientId ?? null,
					oauthUserId: ctx.meta.oauthUserId ?? null,
					forceGatewayKey: credential.kind === "gateway",
				},
			}) as ExecutorExecuteArgs;

		const executeWithRetry = async () => {
			let lastErr: unknown = null;
			// Async creates have no cross-provider idempotency guarantee. A lost
			// response can still represent a running, billable provider job.
			const maxRetries = normalizedCapability === "video.generate" ? 0 : allowSingleProviderRetry
				? SINGLE_PROVIDER_FAILURE_RETRIES
				: MAX_RETRYABLE_EXECUTOR_RETRIES;
			for (let retryAttempt = 0; retryAttempt <= maxRetries; retryAttempt += 1) {
				try {
					const executorArgs = buildExecutorArgs();
					recordLifecycleEvent(ctx, { type: "provider.started", span_id: lifecycleSpanId, provider: candidate.providerId, model: baseModel, attempt_number: attemptNumber, call_kind: callKind });
					const nextResult = await executor(executorArgs);
					const shouldRetryStatus =
						!("terminal" in nextResult && nextResult.terminal) &&
						allowSingleProviderRetry &&
						!nextResult.upstream.ok &&
						shouldRetrySingleProviderStatus(nextResult.upstream.status);
					const hasRetryLeft = retryAttempt < maxRetries;
					if (shouldRetryStatus && hasRetryLeft) {
						await new Promise((resolve) => setTimeout(resolve, 120));
						continue;
					}
					return nextResult;
				} catch (err) {
					lastErr = err;
					const retryable = (err as any)?.retryable === true;
					const hasRetryLeft = retryAttempt < maxRetries;
					if (!retryable || !hasRetryLeft) {
						throw err;
					}
					// Short jitter-free backoff for transient transport faults.
					await new Promise((resolve) => setTimeout(resolve, 120));
				}
			}
			throw (lastErr instanceof Error ? lastErr : new Error("executor_retry_exhausted"));
		};

		// Admission (price card, rate-limit policies, free quota, breaker) and request preparation.
		timing.timer.record(`${attemptPrefix}_to_executor`, performance.now() - attemptStartedAt);
		const executorStartedAtEpochMs = Date.now();
		// Whether this attempt made the request's first dispatch (and so took ctx.meta.routingTiming).
		let firstDispatchHere = false;
		const executorResult = await timing.timer.span(`${attemptPrefix}_executor_total`, () =>
			executeWithRetry(),
		).finally(() => {
			// Retain the first dispatch even when a transport error throws or a
			// later provider succeeds. Retry waiting is not Phaseo routing time.
			const firstDispatch = upstreamTracker.snapshot().upstreamFetchStartMs;
			const receivedAt = ctx.meta.startedAtMs;
			if (typeof firstDispatch === "number" && Number.isFinite(firstDispatch)) {
				// The executor's own work before its first fetch (request build, credentials, signing).
				timing.timer.record(`${attemptPrefix}_executor_to_dispatch`, Math.max(0, firstDispatch - executorStartedAtEpochMs));
				// Failover time is measured from here, including attempts that threw.
				ctx.meta.upstreamFetchStartMs ??= firstDispatch;
				if (typeof receivedAt === "number" && Number.isFinite(receivedAt)) {
					ctx.meta.timeToUpstreamRequestMs ??= Math.max(0, firstDispatch - receivedAt);
				}
				// The routing steps describe this first dispatch only; later rounds never replace them.
				if (!ctx.meta.routingTiming) {
					ctx.meta.routingTiming = timing.timer.snapshot();
					firstDispatchHere = true;
				}
			}
		});
		const upstreamTiming = upstreamTracker.snapshot();
		if (reservationDenial && upstreamTiming.upstreamRequestCount === 0) {
			await releaseManagedProviderReservation(providerRateLimitReservation);
			dispatchProviderHealthBackground(() => onCallEnd(ctx.endpoint, {
				provider: healthProvider, model: baseModel, ok: false,
				healthImpact: "neutral", latency_ms: Math.round(performance.now() - attemptStartedAt),
			}));
			return { ok: false, response: new Response(JSON.stringify({
				error: reservationDenial.code, reason: reservationDenial.reason,
				error_type: "user", error_origin: "user",
				description: "The video request was rejected by your credit or spending limits before provider submission.",
				request_id: ctx.requestId,
			}), { status: reservationDenial.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }) };
		}
		const selectedUpstreamTiming = upstreamTracker.timing.timingFor(executorResult.upstream);
		executorResult.timing = {
			...(executorResult.timing ?? {}),
			...(upstreamTiming.requestBuildMs === undefined
				? {}
				: { requestBuildMs: upstreamTiming.requestBuildMs }),
			...(upstreamTiming.upstreamFetchStartMs === undefined
				? {}
				: { upstreamFetchStartMs: upstreamTiming.upstreamFetchStartMs }),
			...(selectedUpstreamTiming?.dispatchAtMs === undefined
				? {}
				: { selectedUpstreamFetchStartMs: selectedUpstreamTiming.dispatchAtMs }),
			...(selectedUpstreamTiming?.headersMs === undefined
				? {}
				: { upstreamHeadersMs: selectedUpstreamTiming.headersMs }),
			upstreamRequestCount: upstreamTiming.upstreamRequestCount,
			upstreamPollCount: upstreamTiming.upstreamPollCount,
			upstreamAuthCount: upstreamTiming.upstreamAuthCount,
			upstreamPreflightCount: upstreamTiming.upstreamPreflightCount,
			upstreamMediaCount: upstreamTiming.upstreamMediaCount,
		};

		if (executorResult.timing) {
			if (typeof executorResult.timing.latencyMs === "number") {
				ctx.meta.latency_ms = executorResult.timing.latencyMs;
			}
			if (typeof executorResult.timing.generationMs === "number") {
				ctx.meta.generation_ms = executorResult.timing.generationMs;
			}
			if (typeof executorResult.timing.requestBuildMs === "number") {
				timing.timer.record(`${attemptPrefix}_request_build`, executorResult.timing.requestBuildMs);
				ctx.meta.adapterRequestBuildMs = executorResult.timing.requestBuildMs;
				// Reported after the fetch: add it to the first-dispatch snapshot this attempt took.
				if (firstDispatchHere && ctx.meta.routingTiming) {
					ctx.meta.routingTiming[`${attemptPrefix}_request_build`] = Math.max(0, executorResult.timing.requestBuildMs);
				}
			}
			if (typeof executorResult.timing.userProfileMs === "number") {
				timing.timer.record(`${attemptPrefix}_user_profile`, executorResult.timing.userProfileMs);
				if (firstDispatchHere && ctx.meta.routingTiming) {
					ctx.meta.routingTiming[`${attemptPrefix}_user_profile`] = Math.max(0, executorResult.timing.userProfileMs);
				}
			}
			if (typeof executorResult.timing.upstreamFetchStartMs === "number") {
				// An executor that reports its own dispatch clock: same first-dispatch snapshot.
				ctx.meta.routingTiming ??= timing.timer.snapshot();
				ctx.meta.upstreamFetchStartMs ??= executorResult.timing.upstreamFetchStartMs;
				if (typeof ctx.meta.startedAtMs === "number") {
					const timeToThisUpstreamRequestMs = Math.max(
						0,
						executorResult.timing.upstreamFetchStartMs - ctx.meta.startedAtMs,
					);
					ctx.meta.timeToUpstreamRequestMs ??= timeToThisUpstreamRequestMs;
					ctx.meta.timeToLatestUpstreamRequestMs = timeToThisUpstreamRequestMs;
				}
			}
			if (typeof executorResult.timing.selectedUpstreamFetchStartMs === "number") {
				ctx.meta.selectedUpstreamFetchStartMs =
					executorResult.timing.selectedUpstreamFetchStartMs;
				// Backwards-compatible field: this is now the selected upstream attempt,
				// never gateway receipt or the first failed/fallback attempt.
				ctx.meta.upstreamStartMs = executorResult.timing.selectedUpstreamFetchStartMs;
			}
			if (typeof executorResult.timing.upstreamHeadersMs === "number") {
				timing.timer.record(`${attemptPrefix}_upstream_headers`, executorResult.timing.upstreamHeadersMs);
				ctx.meta.upstreamHeadersMs = executorResult.timing.upstreamHeadersMs;
			}
			ctx.meta.upstreamRequestCount = executorResult.timing.upstreamRequestCount;
			ctx.meta.upstreamPollCount = executorResult.timing.upstreamPollCount;
			ctx.meta.upstreamAuthCount = executorResult.timing.upstreamAuthCount;
			ctx.meta.upstreamPreflightCount = executorResult.timing.upstreamPreflightCount;
			ctx.meta.upstreamMediaCount = executorResult.timing.upstreamMediaCount;
			if (typeof executorResult.timing.transientRetryDelayMs === "number") {
				timing.timer.record(`${attemptPrefix}_retry_delay`, executorResult.timing.transientRetryDelayMs);
			}
		}
		timing.timer.end("adapter_start");
		const generationTimeMs = Math.round(performance.now() - t0);
		const selectedProviderDurationMs = selectedUpstreamTiming
			? Math.max(0, Date.now() - selectedUpstreamTiming.dispatchAtMs)
			: generationTimeMs;
		ctx.meta.provider_duration_ms = selectedProviderDurationMs;
		if ((normalizedCapability === "decisions.make" || normalizedCapability === "extraction.extract") && executorResult.upstream.ok) {
			// Decisions are non-streaming, so generation ends once the selected
			// provider response has been fully received and parsed.
			ctx.meta.generation_ms = Math.max(
				selectedProviderDurationMs,
				typeof ctx.meta.latency_ms === "number" ? ctx.meta.latency_ms : 0,
			);
		}
		const attemptDurationMs = Math.round(performance.now() - attemptStartedAt);

		const usageForMetrics = executorResult.kind === "completed"
			? (executorResult.ir as any)?.usage
			: null;
		const tokensIn = usageForMetrics
			? Number(
				usageForMetrics.inputTokens ??
					usageForMetrics.input_tokens ??
					usageForMetrics.promptTokens ??
					usageForMetrics.prompt_tokens ??
					usageForMetrics.embeddingTokens ??
					0
			)
			: 0;
		const tokensOut = usageForMetrics
			? Number(
				usageForMetrics.outputTokens ??
					usageForMetrics.output_tokens ??
					usageForMetrics.completionTokens ??
					usageForMetrics.completion_tokens ??
					0
			)
			: 0;

		if (executorResult.kind === "completed") {
			const recordsSynchronousGeneration =
				normalizedCapability === "image.generate" ||
				normalizedCapability === "audio.speech";
			const preservesStructuredProviderTiming =
				(normalizedCapability === "moderations" || normalizedCapability === "decisions.make" || normalizedCapability === "extraction.extract") &&
				executorResult.upstream.ok;
			if (!isTextGenerate && !preservesStructuredProviderTiming) {
				delete (ctx.meta as Record<string, unknown>).latency_ms;
				if (recordsSynchronousGeneration && executorResult.upstream.ok) {
					ctx.meta.generation_ms ??= selectedProviderDurationMs;
				} else {
					delete (ctx.meta as Record<string, unknown>).generation_ms;
				}
			}
			const completedLatencyMs = ctx.meta.latency_ms ?? selectedProviderDurationMs;
			const completedGenerationMs = ctx.meta.generation_ms ?? 0;
			// A buffered text response ends when the selected provider's body has been read,
			// so its provider duration is the generation time. Set after the health inputs
			// above: routing throughput stays based on streamed generation only.
			if (isTextGenerate && executorResult.upstream.ok && selectedUpstreamTiming) {
				ctx.meta.generation_ms ??= selectedProviderDurationMs;
			}
			const healthImpact = classifyProviderHealthImpact({
				upstreamStatus: executorResult.upstream.status,
				credentialSource: executorResult.keySource ?? credentialLog.key_source,
				finishReason: (executorResult.ir as any)?.choices?.[0]?.finishReason ?? executorResult.bill?.finish_reason ?? null,
			});
			if (!ctx.stream) finishExperiment(executorResult.upstream.ok && healthImpact === "success", executorResult.upstream.status, tokensOut);
			dispatchProviderHealthBackground(async () => {
				const healthUpdate = await onCallEnd(ctx.endpoint, {
					...healthObservation,
					provider: healthProvider,
					model: baseModel,
					ok: executorResult.upstream.ok,
					upstreamStatus: executorResult.upstream.status,
					healthImpact,
					latency_ms: completedLatencyMs,
					generation_ms: completedGenerationMs,
					tokens_in: tokensIn,
					tokens_out: tokensOut,
					...promptTokensFromUsage(usageForMetrics),
				});
				if (isProbe && healthImpact !== "neutral" && !healthUpdate?.rateLimited) {
					await reportProbeResult(ctx.endpoint, healthProvider, baseModel, healthImpact === "success");
				} else if (healthImpact === "failure" && !healthUpdate?.rateLimited) {
					await maybeOpenOnRecentErrors(ctx.endpoint, healthProvider, baseModel);
				}
			});
		}
		if (!executorResult.upstream.ok) {
			finishExperiment(false, executorResult.upstream.status, 0);
			const terminalFailure = "terminal" in executorResult && executorResult.terminal === true;
			const upstreamFailure = await readUpstreamFailurePayload(executorResult);
			const payloadUsage = upstreamFailure.payload && typeof upstreamFailure.payload === "object"
				? (upstreamFailure.payload as Record<string, unknown>).usage
				: null;
			const reservationHandled = await settleFailedManagedProviderReservation({
				reservation: providerRateLimitReservation,
				status: executorResult.upstream.status,
				usageCandidates: [executorResult.bill?.usage, payloadUsage, upstreamFailure.payload],
				upstreamRequestCount: upstreamTiming.upstreamRequestCount,
			});
			// A failed attempt that reports usage still consumed the policy's tokens.
			chargeRateLimitPolicyTokens(ctx, [executorResult.bill?.usage, payloadUsage, upstreamFailure.payload], `attempt:${attemptNumber}:${candidate.providerId}`);
			if (terminalFailure && upstreamTiming.upstreamRequestCount === 0 && !reservationHandled) {
				await releaseManagedProviderReservation(providerRateLimitReservation);
			}
			const upstreamSummary = extractUpstreamErrorSummary(
				upstreamFailure.payload,
				executorResult.upstream.headers,
			);
			const effectiveKeySource = executorResult.keySource ?? credentialLog.key_source;
			// 402 on the gateway's own key: the provider account is out of credit, so later
			// managed requests skip the provider for a while. A BYOK 402 is the customer's own.
			if (executorResult.upstream.status === 402 && effectiveKeySource === "gateway" && !candidate.privateEndpoint) {
				recordManagedPaymentRequired(candidate.providerId);
			}
			const upstreamRateLimitHeaders = extractDownstreamRateLimitHeaders(
				executorResult.upstream.headers,
				{
					includeQuotaDetails: effectiveKeySource === "byok",
				},
			);
			const durationMs = Math.round(performance.now() - attemptStartedAt);
			attemptErrors.push({
				...credentialLog,
				provider: candidate.providerId,
				endpoint: ctx.endpoint,
				model: baseModel,
				provider_model_slug: providerModelSlug ?? null,
				attempt_number: attemptNumber,
				type: "upstream_non_2xx",
				status: executorResult.upstream.status,
				status_text: executorResult.upstream.statusText || null,
				upstream_url: sanitizeUrlForLogging(executorResult.upstream.url || null),
				key_source: effectiveKeySource,
				byok_key_id: executorResult.byokKeyId ?? credentialLog.byok_key_id,
				upstream_payload_preview: upstreamFailure.payload_preview,
				upstream_rate_limit_headers: Object.keys(upstreamRateLimitHeaders).length
					? upstreamRateLimitHeaders
					: null,
				...upstreamSummary,
			});
			recordProviderAttempt(ctx, {
				...credentialLog,
				attempt_number: attemptNumber,
				provider: candidate.providerId,
				endpoint: ctx.endpoint,
				model: baseModel,
				api_model_id: candidateApiModelId,
				provider_model_slug: providerModelSlug ?? null,
				outcome: "upstream_non_2xx",
				type: "upstream_non_2xx",
				duration_ms: durationMs,
				status: executorResult.upstream.status,
				status_text: executorResult.upstream.statusText || null,
				key_source: executorResult.keySource ?? credentialLog.key_source,
				byok_key_id: executorResult.byokKeyId ?? credentialLog.byok_key_id,
				upstream_url: sanitizeUrlForLogging(executorResult.upstream.url || null),
				upstream_error_code: upstreamSummary.upstream_error_code,
				upstream_error_type: upstreamSummary.upstream_error_type,
				upstream_error_message: upstreamSummary.upstream_error_message,
				upstream_error_description: upstreamSummary.upstream_error_description,
				upstream_error_param: upstreamSummary.upstream_error_param,
				upstream_payload_preview: upstreamFailure.payload_preview,
				response_kind: executorResult.kind,
				was_probe: isProbe,
				fallback_attempted: (executorResult as any).fallbackAttempted === true,
				request_build_ms: executorResult.timing?.requestBuildMs ?? null,
				upstream_headers_ms: executorResult.timing?.upstreamHeadersMs ?? null,
				time_to_upstream_request_ms:
					typeof executorResult.timing?.upstreamFetchStartMs === "number" && typeof ctx.meta.startedAtMs === "number"
						? Math.max(0, executorResult.timing.upstreamFetchStartMs - ctx.meta.startedAtMs)
						: null,
				upstream_request_count: executorResult.timing?.upstreamRequestCount ?? null,
				upstream_poll_count: executorResult.timing?.upstreamPollCount ?? null,
				upstream_auth_count: executorResult.timing?.upstreamAuthCount ?? null,
				upstream_preflight_count: executorResult.timing?.upstreamPreflightCount ?? null,
				upstream_media_count: executorResult.timing?.upstreamMediaCount ?? null,
				retry_delay_ms: executorResult.timing?.transientRetryDelayMs ?? null,
			});
			if (terminalFailure) {
				if ("localClientError" in executorResult && executorResult.localClientError) {
					return { ok: false, response: executorResult.upstream };
				}
				return guardAllFailed(ctx, timing, { redactUpstreamPayloadPreview: true });
			}
			return {
				ok: false,
				stopFallback: (normalizedCapability === "video.generate" && (
					// A dispatched create owns a durable job and reservation lifecycle.
					// Do not reuse that job for a second provider after rejection either.
					upstreamTracker.snapshot().upstreamRequestCount > 0 ||
					executorResult.upstream.status >= 500 || executorResult.upstream.status === 408
				)) || stopsFallbackAfterProviderCharge(normalizedCapability, upstreamTracker.providerSuccessCount()),
			};
		}

		// Build result
		const result: IRRequestResult = {
			kind: executorResult.kind,
			allowEmptySuccess: executorResult.allowEmptySuccess,
			ir: executorResult.kind === "completed" ? executorResult.ir : undefined,
			upstream: executorResult.upstream,
			stream: executorResult.kind === "stream" ? executorResult.stream : undefined,
			usageFinalizer: executorResult.kind === "stream" ? executorResult.usageFinalizer : undefined,
			usageFinalizerAuthoritative: executorResult.kind === "stream" ? executorResult.usageFinalizerAuthoritative === true : undefined,
			usageSnapshot: executorResult.kind === "stream" ? executorResult.usageSnapshot : undefined,
			provider: candidate.providerId,
			apiModelId: candidateApiModelId,
			pricingKey:
				candidate.pricingKey ??
				getProviderPricingKey(candidate.providerId, candidateApiModelId, providerModelSlug),
			providerModelSlug: providerModelSlug ?? null,
			generationTimeMs,
			bill: {
				...executorResult.bill,
				usage: stripUsagePricing(executorResult.bill?.usage),
			},
			keySource: executorResult.keySource ?? credentialLog.key_source,
			byokKeyId: executorResult.byokKeyId ?? credentialLog.byok_key_id,
			providerRateLimitReservation,
			mappedRequest: executorResult.mappedRequest,
			rawResponse: executorResult.rawResponse,
			providerReceipt: executorResult.providerReceipt,
		};
		if (ctx.stream && exposure) {
			result.finishExperimentStream = (ok, tokens, ttft) => finishExperiment(ok, executorResult.upstream.status, tokens, ttft);
		}
		result.healthContext = {
			...healthObservation,
			provider: healthProvider,
			model: baseModel,
			isProbe,
		};

		if (ctx.meta.debug?.enabled) {
			const mappedRequestValue = parseJsonLoose(executorResult.mappedRequest);
			void logDebugEvent("executor.result", {
				requestId: ctx.requestId,
				endpoint: ctx.endpoint,
				provider: candidate.providerId,
				upstreamStatus: executorResult.upstream.status,
				upstreamUrl: sanitizeUrlForLogging(executorResult.upstream.url),
				mappedRequest: typeof mappedRequestValue === "string"
					? previewValue(mappedRequestValue)
					: mappedRequestValue,
				rawResponse: previewValue(executorResult.rawResponse),
				ir: previewValue(executorResult.kind === "completed" ? executorResult.ir : null),
			});
		}

		recordProviderAttempt(ctx, {
			...credentialLog,
			attempt_number: attemptNumber,
			provider: candidate.providerId,
			endpoint: ctx.endpoint,
			model: baseModel,
			api_model_id: candidateApiModelId,
			provider_model_slug: providerModelSlug ?? null,
			outcome: "success",
			type: "success",
			duration_ms: attemptDurationMs,
			status: executorResult.upstream.status,
			status_text: executorResult.upstream.statusText || null,
			key_source: executorResult.keySource ?? credentialLog.key_source,
			byok_key_id: executorResult.byokKeyId ?? credentialLog.byok_key_id,
			upstream_url: sanitizeUrlForLogging(executorResult.upstream.url || null),
			response_kind: executorResult.kind,
			was_probe: isProbe,
			fallback_attempted: (executorResult as any).fallbackAttempted === true,
			request_build_ms: executorResult.timing?.requestBuildMs ?? null,
			upstream_headers_ms: executorResult.timing?.upstreamHeadersMs ?? null,
			time_to_upstream_request_ms:
				typeof executorResult.timing?.upstreamFetchStartMs === "number" && typeof ctx.meta.startedAtMs === "number"
					? Math.max(0, executorResult.timing.upstreamFetchStartMs - ctx.meta.startedAtMs)
					: null,
			upstream_request_count: executorResult.timing?.upstreamRequestCount ?? null,
			upstream_poll_count: executorResult.timing?.upstreamPollCount ?? null,
			upstream_auth_count: executorResult.timing?.upstreamAuthCount ?? null,
			upstream_preflight_count: executorResult.timing?.upstreamPreflightCount ?? null,
			upstream_media_count: executorResult.timing?.upstreamMediaCount ?? null,
			retry_delay_ms: executorResult.timing?.transientRetryDelayMs ?? null,
		});

		return { ok: true, result };
	} catch (err) {
		finishExperiment(false, 0, 0);
		// Only release when the shared tracker proves no upstream request was dispatched.
		// Dispatched failures can still consume provider tokens even when no usage is returned.
		if (providerRateLimitReservation && upstreamTracker.snapshot().upstreamRequestCount === 0) {
			await releaseManagedProviderReservation(providerRateLimitReservation);
		}
		// The stack stays in the worker log: attempts reach the database, failure_sample
		// in client error bodies and async job webhooks.
		console.error(`Executor execution failed for ${candidate.providerId}:`, err);
		const message = err instanceof Error ? err.message : String(err);
		const storedMessage = withoutStackFrames(message);
		const thrownDescription = thrownExecutorErrorDescription(err);
		const thrownErrorCode = typeof (err as any)?.code === "string" ? (err as any).code : null;
		// A provider fetch that failed (transport error, headers timeout) is
		// reachability; caller cancellation is the customer's; any other
		// exception is treated as Phaseo's own until proven otherwise.
		const thrownFailureOrigin = upstreamTracker?.isProviderTransportFailure?.(err) ? "provider" as const : undefined;
		const thrownHealth = classifyAttemptHealthDetail({
			credentialSource: credentialLog.key_source,
			failureOrigin: thrownFailureOrigin,
			aborted: err instanceof Error && err.name === "AbortError",
			errorCode: thrownErrorCode,
			errorMessage: message,
		});
		attemptErrors.push({
			...credentialLog,
			provider: candidate.providerId,
			endpoint: ctx.endpoint,
			model: baseModel,
			provider_model_slug: providerModelSlug ?? null,
			attempt_number: attemptNumber,
			type: (err as any)?.retryable === true ? "retryable_error" : "error",
			retryable: (err as any)?.retryable === true,
			upstream_error_code: typeof (err as any)?.code === "string" ? (err as any).code : null,
			upstream_error_message: storedMessage,
			upstream_error_description: thrownDescription,
			message: storedMessage,
		});
		recordProviderAttempt(ctx, {
			...credentialLog,
			attempt_number: attemptNumber,
			provider: candidate.providerId,
			endpoint: ctx.endpoint,
			model: baseModel,
			api_model_id: candidateApiModelId,
			provider_model_slug: providerModelSlug ?? null,
			outcome: (err as any)?.retryable === true ? "retryable_error" : "error",
			type: (err as any)?.retryable === true ? "retryable_error" : "error",
			duration_ms: Math.round(performance.now() - attemptStartedAt),
			retryable: (err as any)?.retryable === true,
			upstream_error_code: typeof (err as any)?.code === "string" ? (err as any).code : null,
			upstream_error_message: storedMessage,
			upstream_error_description: thrownDescription,
			was_probe: isProbe,
			health_class: thrownHealth.healthClass,
			health_reason: thrownHealth.reason,
		});
		const errorHealthImpact = classifyProviderHealthImpact({
			credentialSource: credentialLog.key_source,
			failureOrigin: thrownFailureOrigin,
			errorCode: thrownErrorCode,
			errorMessage: message,
		});
		dispatchProviderHealthBackground(async () => {
			const healthUpdate = await onCallEnd(ctx.endpoint, {
				...healthObservation,
				provider: healthProvider,
				model: baseModel,
				ok: false,
				healthImpact: errorHealthImpact,
				errorCode: typeof (err as any)?.code === "string" ? (err as any).code : null,
				errorMessage: message,
				latency_ms: Math.round(performance.now() - attemptStartedAt),
				generation_ms: ctx.meta.generation_ms ?? Math.round(performance.now() - t0),
			});
			if (isProbe && errorHealthImpact !== "neutral" && !healthUpdate?.rateLimited) {
				await reportProbeResult(ctx.endpoint, healthProvider, baseModel, errorHealthImpact === "success");
			} else if (errorHealthImpact === "failure" && !healthUpdate?.rateLimited) {
				await maybeOpenOnRecentErrors(ctx.endpoint, healthProvider, baseModel);
			}
		});
		const chargedMediaFailure = stopsFallbackAfterProviderCharge(ctx.capability, upstreamTracker.providerSuccessCount());
		if (chargedMediaFailure) {
			console.error("[gateway] media request failed after the provider answered; not retrying elsewhere", {
				requestId: ctx.requestId,
				provider: candidate.providerId,
				capability: ctx.capability,
				message,
			});
		}
		return { ok: false, stopFallback: ctx.capability === "3d.generate" || ctx.capability === "video.generate" || chargedMediaFailure };
	}
}
