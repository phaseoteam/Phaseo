// lib/gateway/after/audit.ts
// Purpose: After-stage logic for payload shaping, pricing, auditing, and streaming.
// Why: Keeps post-execution side-effects consistent.
// How: Emits audit events for success/failure requests.

import { settleProviderReceipt } from "@executors/empiriolabs/receipts";
import {
	isErrorFinishReason,
	markServedAttemptHealth,
	reclassifyAttemptsAcceptedElsewhere,
	servedAttemptHealthForFailure,
} from "@pipeline/execute/attempt-health";
import { auditSuccess, auditFailure } from "../audit";
import { protectStealthAuditArgs } from "../audit/stealth-identity";
import { pricingLinesForCharge, pricingLinesTotalNanos } from "./billing-policy";
import { claimFailureSpendSettlement, failureBudgetNanos, failureSpendSettled, recordsServerToolAccounting, serverToolReconciliation } from "./server-tool-charges";
import { isStealthRequest } from "../stealth";
import { applyRequestClassifiers } from "../classification/request-classifiers";
import { keyIdIsOAuthClientId } from "@core/request-key";
import { recordShadowSpend, releaseSpend, settleChargedFailureSpend, settleEnforcedSpend } from "@core/spend-limits";
import { hasConfiguredKeyLimits } from "../before/context.shared";
import type { PipelineContext } from "../before/types";
import { finishStreamingProvider, recordLifecycleEvent, retainedLifecycle } from "../lifecycle";
import type { RequestResult } from "../execute";
import { sanitizeForAxiom } from "@observability/privacy";
import { dispatchBackground, ensureRuntimeForBackground } from "@/runtime/env";
import { emitGatewayRequestEvent } from "@observability/events";
import { emitGatewayOperationalFailure, emitGatewayTelemetryDeliveryFailure } from "@observability/axiom";
import { runGatewayTelemetryPipelines } from "@observability/gateway-telemetry";
import { enqueueGatewayOtlpExport } from "@observability/otlp-export";
import { attachToolUsageMetrics, summarizeToolUsage } from "./tool-usage";
import { extractSearchObservability } from "./search-observability";
import { mergeWebFetchObservability } from "./fetch-observability";
import {
	buildResponseTimeline,
	resolveBeforeLatencyMs,
	resolveFailoverMs,
	resolveExecuteTotalLatencyMs,
	resolveGatewayTtftMs,
	resolveNonStreamLatencyMs,
	resolveOutputSpeedWindow,
} from "./timing";
import { calculateOutputPerformanceMetrics, getUsageReasoningTokens } from "./performance-metrics";
import {
	normalizeDataContributionPolicy,
	persistDataContribution,
} from "../classification/data-contribution";
import { currentDataContributionDiscountNanos } from "../pricing/data-contribution-discount";
import { searchObservabilityWithoutContent, webFetchObservabilityWithoutContent } from "@/core/request-content-details";

/**
 * Search and fetch details for the request log. A key that never stores content
 * keeps the counts and statuses, not the queries, results, citations, titles or
 * URLs, which all come from what was asked.
 */
function searchObservabilityForLog(ctx: PipelineContext, value: unknown): unknown {
	return ctx.neverStoreContent === true ? searchObservabilityWithoutContent(value) : value;
}

function webFetchObservabilityForLog(ctx: PipelineContext, value: unknown): unknown {
	return ctx.neverStoreContent === true ? webFetchObservabilityWithoutContent(value) : value;
}

/** Which preset version served the request, and the ref it pinned, if any. */
function presetMetadata(ctx: PipelineContext) {
    const preset = ctx.preset;
    if (!preset) return null;
    return {
        id: preset.id,
        slug: preset.slug ?? null,
        version_id: preset.versionId ?? null,
        version_label: preset.versionLabel ?? null,
        ref: preset.ref ?? null,
    };
}

function promptTemplateMetadata(ctx: PipelineContext) {
    const template = ctx.promptTemplate;
    if (!template) return null;
    return {
        preset_id: template.presetId,
        preset_slug: template.presetSlug,
        version_label: template.versionLabel ?? null,
        ref: template.ref ?? null,
        variable_names: template.variableNames,
        message_count: template.messageCount,
    };
}

function getProviderAttempts(ctx: PipelineContext): Array<Record<string, unknown>> {
    return Array.isArray(ctx.providerAttempts) ? ctx.providerAttempts : [];
}

// ============================================================================
// REQUEST & ROUTING ENRICHMENT (Wide Event Context)
// ============================================================================

/**
 * Extract request enrichment from pipeline context
 * Following loggingsucks.com: capture business context for this request
 */
function extractRequestEnrichment(ctx: PipelineContext): any {
    try {
        const body: any = ctx.body ?? {};

        // Extract tools
        const tools = Array.isArray(body.tools) ? body.tools : [];
        const has_tools = tools.length > 0;
        const tool_count = tools.length;

        // Extract messages
        const messages: any[] = Array.isArray(body.messages) ? body.messages :
                                 Array.isArray(body.input) ? body.input :
                                 Array.isArray(body.input_items) ? body.input_items : [];
        const message_count = messages.length;

        // Count multimodal content
        let has_images = false;
        let has_audio = false;
        let has_video = false;
        let system_prompt_length = 0;

        for (const msg of messages) {
            if (!msg) continue;

            // System prompt
            if (msg.role === "system" && typeof msg.content === "string") {
                system_prompt_length += msg.content.length;
            }

            // Check multimodal content
            const content = msg.content;
            if (Array.isArray(content)) {
                for (const part of content) {
                    if (!part) continue;
                    if (part.type === "image_url" || part.type === "input_image") has_images = true;
                    if (part.type === "input_audio") has_audio = true;
                    if (part.type === "input_video") has_video = true;
                }
            }
        }

        return {
            has_tools,
            tool_count,
            has_images,
            has_audio,
            has_video,
            message_count,
            system_prompt_length: system_prompt_length > 0 ? system_prompt_length : null,
            max_tokens_requested: body.max_tokens ?? body.max_output_tokens ?? null,
            temperature: body.temperature ?? null,
            top_p: body.top_p ?? null,
            presence_penalty: body.presence_penalty ?? null,
            frequency_penalty: body.frequency_penalty ?? null,
        };
    } catch (err) {
        console.error("extractRequestEnrichment error", err);
        return null;
    }
}

/**
 * Extract routing context from pipeline context
 * Flattens routing decisions for queryability
 */
function extractRoutingContext(ctx: PipelineContext, result?: RequestResult): any {
    try {
        const candidates = ctx.providers ?? [];
        const paramDiagnostics = ctx.paramRoutingDiagnostics ?? null;
        const requestedParams = Array.isArray(ctx.requestedParams) ? ctx.requestedParams : [];
        const providerAttempts = getProviderAttempts(ctx);
        const attemptErrors: any[] = Array.isArray((ctx as any).attemptErrors)
            ? (ctx as any).attemptErrors
            : [];
        const routingSnapshot: any[] = Array.isArray((ctx as any).routingSnapshot)
            ? (ctx as any).routingSnapshot
            : [];
        const now = Date.now();
        const attempts = providerAttempts.length || attemptErrors.length || null;
        const failedAttempts = providerAttempts.filter(
            (entry: any) => entry?.outcome !== "success",
        );
        const failed_providers = (failedAttempts.length > 0 ? failedAttempts : attemptErrors)
            .map((e: any) => e?.provider)
            .filter((value: unknown) => typeof value === "string");
        const failure_reasons = (failedAttempts.length > 0 ? failedAttempts : attemptErrors)
            .map((e: any) => e?.outcome ?? e?.reason ?? e?.type ?? null)
            .filter((value: unknown) => typeof value === "string");
        const circuitBreakerOpenFromSnapshot = routingSnapshot.some((entry: any) => {
            if (!entry || typeof entry !== "object") return false;
            if (entry.breaker !== "open") return false;
            return Number(entry.breaker_until_ms ?? 0) > now;
        });
        const circuitBreakerBlocked = (providerAttempts.length > 0 ? providerAttempts : attemptErrors).some(
            (e: any) => (e?.outcome ?? e?.type ?? e?.reason) === "blocked",
        );
        const healthContext = (result as any)?.healthContext;

        return {
            candidates_count: candidates.length,
            first_provider: result?.provider ?? candidates[0]?.providerId ?? null,
            attempts,
            failed_providers: failed_providers.length > 0 ? failed_providers : null,
            failure_reasons: failure_reasons.length > 0 ? failure_reasons : null,
            circuit_breaker_open: circuitBreakerOpenFromSnapshot || circuitBreakerBlocked,
            was_probe: Boolean(healthContext?.isProbe),
            requested_params_count: requestedParams.length || null,
            requested_params: requestedParams.length ? requestedParams : null,
            param_provider_count_before: paramDiagnostics?.providerCountBefore ?? null,
            param_provider_count_after: paramDiagnostics?.providerCountAfter ?? null,
            param_dropped_provider_count: paramDiagnostics?.droppedProviders?.length ?? null,
            response_cache_status: ctx.responseCache?.status ?? null,
            response_cache_key: ctx.responseCache?.key ?? null,
            response_cache_ttl_seconds: ctx.responseCache?.ttlSeconds ?? null,
            response_cache_provider: ctx.responseCache?.providerId ?? null,
        };
    } catch (err) {
        console.error("extractRoutingContext error", err);
        return null;
    }
}

function resolveExecuteAdapterMs(ctx: PipelineContext): number | null {
    const nested = (ctx as any)?.timing?.execute?.adapter_ms;
    if (typeof nested === "number" && Number.isFinite(nested)) return nested;
    const flat = (() => {
        const timing = (ctx as any)?.timing;
        if (!timing || typeof timing !== "object") return 0;
        const value = timing["adapter_roundtrip_ms"];
        return typeof value === "number" && Number.isFinite(value) ? value : 0;
    })();
    return flat > 0 ? flat : null;
}

export function shouldPersistGatewayAudit(ctx: Pick<PipelineContext, "testingMode" | "billableInternalTesting">): boolean {
	return !ctx.testingMode || ctx.billableInternalTesting === true;
}

/**
 * The pending-reconciliation fields of a failure row (shared by every failure writer): cost_nanos
 * is the charge the database confirmed after the request's charge attempts failed, and
 * expected_cost_nanos the bill it meant to charge. An intended bill of 0 (a stepped request's
 * refund to zero that did not go through) is still a bill: the row keeps the checkpoint charge the
 * database holds.
 *
 * A row pending reconciliation always gets expected_cost_nanos (readers tell pending rows by it),
 * also when no charge failed: an error before the charge, after it, or before anything could be
 * priced. It is then the priced bill, or a stepped request's charged total (what it settles at),
 * or 0 when nothing was priced or charged (the raw usage stays on the row for repricing).
 */
export function pendingChargeFields(
	ctx: PipelineContext,
	pendingReconciliation = false,
): { costNanos?: number; expectedCostNanos?: number } {
	const expected = ctx.uncollectedChargeNanos;
	if (typeof expected === "number" && Number.isFinite(expected) && expected >= 0) {
		const confirmed = ctx.confirmedChargeNanos;
		return {
			expectedCostNanos: Math.round(expected),
			...(typeof confirmed === "number" && confirmed >= 0 ? { costNanos: Math.round(confirmed) } : {}),
		};
	}
	if (!pendingReconciliation) return {};
	const meta = ctx.meta as Record<string, unknown>;
	const intended = nanosOrNull(meta.__intendedChargeNanos);
	const recorded = meta.__usageChargeRecorded === true;
	// The charge the wallet confirmed, when it went through; the intended bill for older contexts.
	const confirmed = recorded ? nanosOrNull(meta.__chargedNanos) ?? intended ?? 0 : null;
	if (meta.__chargedInSteps === true) {
		const charged = confirmed ?? nanosOrNull(ctx.confirmedChargeNanos) ?? nanosOrNull(meta.__checkpointTotalNanos) ?? 0;
		return { expectedCostNanos: intended ?? charged, costNanos: charged };
	}
	return { expectedCostNanos: intended ?? 0, costNanos: confirmed ?? 0 };
}

function isPendingReconciliation(errorDetails: unknown): boolean {
	return Boolean(errorDetails && typeof errorDetails === "object" &&
		(errorDetails as Record<string, unknown>).billing_status === "pending_reconciliation");
}

function nanosOrNull(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/** What the wallet confirmed for this request's charge, once its debit went through. */
function confirmedChargeNanos(ctx: PipelineContext): number | null {
	const meta = ctx.meta as Record<string, unknown>;
	return meta.__usageChargeRecorded === true ? nanosOrNull(meta.__chargedNanos) : null;
}

/**
 * A delivered request whose charge did not go through after its retries
 * (recordUsageAndChargeOnce without throwOnFailure): what the database holds (null when it could
 * not be read) and the bill it meant to charge, for reconciliation.
 */
function uncollectedCharge(ctx: PipelineContext): { costNanos: number | null; expectedCostNanos: number } | null {
	if ((ctx.meta as Record<string, unknown>).__usageChargeRecorded === true) return null;
	const expected = nanosOrNull(ctx.uncollectedChargeNanos);
	if (expected == null) return null;
	return { costNanos: nanosOrNull(ctx.confirmedChargeNanos), expectedCostNanos: expected };
}

/**
 * The pricing lines a failure row records: the bill's own lines, or, for a charge kept without
 * them (a stream charged at drain checkpoints whose final settlement failed), the lines of the
 * highest checkpoint estimate, lowered to the charge. The row's lines become its
 * v2_request_pricing_lines, so per-SKU totals such as promotion budgets count every charge.
 */
function chargedFailurePricingLines(ctx: PipelineContext, result: RequestResult, chargedNanos: number): unknown[] {
	const billLines: unknown = (result.bill?.usage as any)?.pricing?.lines;
	const lines = Array.isArray(billLines) ? billLines : [];
	if (chargedNanos <= 0 || pricingLinesTotalNanos(lines) > 0) return lines;
	return pricingLinesForCharge((ctx.meta as Record<string, unknown>).__checkpointPricingLines, chargedNanos);
}

/** An accounting error that does not change the request's record: logged and reported, never billed. */
function reportAccountingError(ctx: PipelineContext, reason: string, error?: unknown): void {
	console.error("[gateway] request accounting error", {
		requestId: ctx.requestId,
		workspaceId: ctx.workspaceId,
		reason,
		error: error instanceof Error ? error.message : error == null ? null : String(error),
	});
	try {
		dispatchBackground(emitGatewayOperationalFailure({
			workflow: "request_accounting",
			workspaceId: ctx.workspaceId,
			resourceId: ctx.requestId,
			reason,
			error,
		}));
	} catch {
		// Reporting never fails the request.
	}
}

/**
 * The request's one spend-limit settlement. The coordinator keeps the first record of a billing
 * id, so whether it counts as a success or a charged failure is decided once, here, and later
 * calls do nothing. A confirmed debit is always recorded, whether or not its audit row was
 * delivered; an admission is released only when nothing was charged.
 */
export function settleRequestSpend(
	ctx: PipelineContext,
	settlement: { kind: "success" | "charged_failure"; rowWritten: boolean; costNanos: number } | { kind: "release" },
): void {
	const meta = ctx.meta as Record<string, unknown>;
	if (meta.__spendSettled === true) return;
	meta.__spendSettled = true;
	const oauthClient = keyIdIsOAuthClientId(ctx.meta.apiKeyRef);
	const confirmed = confirmedChargeNanos(ctx) ?? 0;
	if (settlement.kind === "release" && (confirmed === 0 || oauthClient)) {
		releaseSpend(ctx.spendAdmission);
		return;
	}
	if (oauthClient) return;
	const settle = settlement.kind === "success" ? settleEnforcedSpend : settleChargedFailureSpend;
	settle({
		admission: ctx.spendAdmission,
		rowWritten: settlement.kind === "release" || settlement.rowWritten || confirmed > 0,
		workspaceId: ctx.workspaceId,
		keyId: ctx.meta.apiKeyId ?? ctx.keyId ?? null,
		billingRequestId: ctx.billingRequestId,
		requestId: ctx.requestId,
		costNanos: Math.max(settlement.kind === "release" ? 0 : settlement.costNanos, confirmed),
		internal: ctx.internal,
	});
}

/**
 * Whether this request's gateway_requests success row has committed (set by auditSuccess's
 * onPrimaryRowWritten as soon as the insert commits, before its secondary writes). From then on the
 * row is the request's record: later errors report, but write no second billed row and settle nothing.
 */
export function primaryRowWritten(ctx: Pick<PipelineContext, "meta">): boolean {
	return (ctx.meta as Record<string, unknown>).__successRowWritten === true;
}

export async function handleFailureAudit(
    ctx: PipelineContext,
    result: RequestResult,
    upstreamStatus: number,
    attribution: string,
    errorCode: string,
    errorMessage: string,
    errorDetails?: unknown,
    gatewayErrorPayload?: Record<string, unknown> | null,
    accountingContext?: {
        gatewayResponse: unknown;
        rawUsage: unknown;
        pricingCard?: unknown;
    },
    /** What the failed request was charged (a stream the client left, charged at drain checkpoints). */
    billing?: { costNanos: number },
) {
	// The success row is this request's record: its status, cost and spend are already settled. An
	// error after it (a later accounting step) must not write a second, billed row, which the spend
	// readers would add to the first.
	if (primaryRowWritten(ctx)) {
		const cause = errorDetails && typeof errorDetails === "object" ? (errorDetails as Record<string, unknown>).cause : undefined;
		reportAccountingError(ctx, errorCode, cause ?? errorMessage);
		return;
	}
	finishStreamingProvider(ctx, "error");
	// The served attempt was marked successful when headers arrived. A stream that
	// broke afterwards, or empty/invalid output, is that provider's call error; a
	// client cancellation is the customer's. Set before anything reads attempts.
	const servedHealth = servedAttemptHealthForFailure(attribution, errorCode);
	if (servedHealth) markServedAttemptHealth(ctx.providerAttempts, servedHealth);
	// A provider accepted the request, even if the response then failed: earlier
	// 4xx rejections on other routes were Phaseo's routing or mapping problem.
	reclassifyAttemptsAcceptedElsewhere(ctx.providerAttempts);
	// Enforce mode: a failed request frees its spend-limit admission (no-op without one). A failed
	// request that was still charged counts its charge instead, once its row is written.
	// A delivered request whose charge did not go through: the row owns what the database holds
	// (ctx.confirmedChargeNanos) and the bill it meant to charge (expected_cost_nanos).
	// Completed server-tool rounds: the row carries their charge and usage. Rounds held for
	// reconciliation are recorded on the row even when nothing was charged.
	const partialCharge = ctx.serverToolPartialCharge && !ctx.serverToolPartialCharge.persistedBy &&
		recordsServerToolAccounting(ctx.serverToolPartialCharge)
		? ctx.serverToolPartialCharge
		: null;
	const reconciliation = partialCharge ? serverToolReconciliation(partialCharge, ctx.billingRequestId, ctx.uncollectedChargeReason) : null;
	// This writes the failure row, so handleError (always called after this) writes none.
	if (partialCharge) partialCharge.persistedBy = "failure_audit";
	// Every row pending reconciliation records expected_cost_nanos (pendingChargeFields), including
	// rounds held for reconciliation with nothing charged.
	const pending = pendingChargeFields(ctx, isPendingReconciliation(errorDetails) || reconciliation != null);
	// A charge the wallet confirmed before this failure (the request failed after its debit): the
	// row records it and spend limits count it, whatever the billing status says.
	const meta = ctx.meta as Record<string, unknown>;
	const confirmedCharge = confirmedChargeNanos(ctx);
	// The row's cost: a stream's drain-checkpoint charge, else what the database confirmed after a
	// failed charge (absent when unreadable), else the charged server-tool rounds, else a confirmed debit.
	const rowCostNanos = billing != null ? billing.costNanos
		: pending.expectedCostNanos != null ? pending.costNanos
		: partialCharge && partialCharge.costNanos > 0 ? partialCharge.costNanos
		: confirmedCharge ?? undefined;
	const billedNanos = Math.max(0, Math.round(Number(rowCostNanos) || 0));
	const writeCost = rowCostNanos != null;
	// Spend limits count the bill even when the wallet did not take it: charged rounds, or the
	// bill of a delivered response the wallet did not take.
	const spendNanos = Math.max(billedNanos, pending.expectedCostNanos ?? 0, failureBudgetNanos(ctx));
	// A stream charged at drain checkpoints already holds its charge: settle it to the final
	// amount, 0 included (a refund), instead of releasing.
	const chargedInSteps = meta.__chargedInSteps === true;
	const owesSpend = (spendNanos > 0 || (writeCost && chargedInSteps)) && !keyIdIsOAuthClientId(ctx.meta.apiKeyRef);
	// This writer settles once its row write is done (settleRequestSpend, once per request);
	// handleError, called after it, sees the claim and neither settles nor releases.
	const settleBilledSpend = owesSpend && claimFailureSpendSettlement(ctx);
	if (!owesSpend && !failureSpendSettled(ctx)) settleRequestSpend(ctx, { kind: "release" });
	// A charge that did not go through (recordUsageAndChargeOnce gave a reason): the standard
	// pending-accounting record, for every caller.
	const uncollected = ctx.uncollectedChargeReason && pending.expectedCostNanos != null ? {
		billing_status: "pending_reconciliation",
		billing_request_id: ctx.billingRequestId ?? null,
		charged_nanos: pending.costNanos ?? null,
		expected_nanos: pending.expectedCostNanos,
		reason: ctx.uncollectedChargeReason,
	} : null;
    const protectedOtlp = protectStealthAuditArgs({
        model: ctx.model,
        requestedModel: ctx.requestedModel ?? ctx.model,
        provider: result.provider ?? null,
        providerModelSlug: result.providerModelSlug ?? null,
        providerAttempts: Array.isArray(ctx.providerAttempts) ? ctx.providerAttempts : null,
        gatewayResponse: gatewayErrorPayload ?? null,
    });
    const beforeMs = resolveBeforeLatencyMs(ctx);
    const execMs = resolveExecuteTotalLatencyMs(ctx) ?? 0;
    const genMs = resolveExecuteAdapterMs(ctx);
    const internalLatencyMs = (ctx as any)?.timing?.internal_latency_ms ?? null;

    // Use meta values if available, otherwise fall back to timing calculations
	const generationMs = ctx.meta.generation_ms ?? null;
    const latencyMs = resolveNonStreamLatencyMs(ctx, generationMs);
    const gatewayFailurePayload = {
        generation_id: ctx.requestId,
        status_code: upstreamStatus,
        error: errorCode,
        description: errorMessage,
    };

    // Callers return the error response right after this; persist in the
    // background so clients are not held for database writes and retries.
    let releaseRuntime: (() => void) | null = null;
    try {
        releaseRuntime = ensureRuntimeForBackground();
    } catch {
        // Unit fixtures may run without a configured runtime.
    }
    const telemetry = runGatewayTelemetryPipelines({
        requestId: ctx.requestId,
        workspaceId: ctx.workspaceId,
        writeSupabase: shouldPersistGatewayAudit(ctx) ? () => auditFailure({
            stage: "execute",
            requestId: ctx.requestId,
            workspaceId: ctx.workspaceId,
            billingRequestId: ctx.billingRequestId ?? null,
            zeroDataRetention: ctx.zeroDataRetention === true,
            endpoint: ctx.endpoint,
            model: ctx.model,
            requestedModel: ctx.requestedModel ?? ctx.model,
            provider: result.provider ?? null,
            providerApiModelId: result.apiModelId ?? null,
            providerModelSlug: result.providerModelSlug ?? null,
            stream: ctx.stream,
            nativeResponseId: result.bill?.upstream_id ?? null,
            statusCode: upstreamStatus,
            errorCode: `${attribution}:${errorCode}`,
            errorMessage,
            latencyMs,
            generationMs,
            internalLatencyMs,
            byok: (result?.keySource ?? ctx.meta.keySource) === "byok",
            keyId: ctx.meta.apiKeyId,
            appTitle: ctx.meta.appTitle ?? null,
            referer: ctx.meta.referer ?? null,
            appId: ctx.meta.appId ?? null,
            appName: ctx.meta.appName ?? null,
            appCategories: ctx.meta.appCategories ?? null,
            labels: ctx.meta.labels ?? null,
            authMethod: ctx.meta.authMethod ?? "api_key",
            oauthClientId: ctx.meta.oauthClientId ?? null,
            oauthUserId: ctx.meta.oauthUserId ?? null,
            requestUserId: ctx.meta.requestUserId ?? null,
            sessionId: ctx.meta.sessionId ?? null,
            traceData: ctx.meta.trace ?? null,
            providerAttempts: Array.isArray(ctx.providerAttempts) ? ctx.providerAttempts : null,
            requestMethod: ctx.meta.requestMethod ?? null,
            requestPath: ctx.meta.requestPath ?? ctx.requestPath ?? null,
            requestUrl: ctx.meta.requestUrl ?? null,
            userAgent: ctx.meta.userAgent ?? null,
            clientSource: ctx.meta.clientSource ?? null,
            clientIp: ctx.meta.clientIp ?? null,
            cfRay: ctx.meta.cfRay ?? null,
            edgeColo: ctx.meta.edgeColo ?? null,
            edgeCity: ctx.meta.edgeCity ?? null,
            edgeCountry: ctx.meta.edgeCountry ?? null,
            edgeContinent: ctx.meta.edgeContinent ?? null,
            edgeAsn: ctx.meta.edgeAsn ?? null,
            errorPayload:
                sanitizeForAxiom(gatewayErrorPayload ?? gatewayFailurePayload) as
                    | Record<string, unknown>
                    | null,
            requestPayload: ctx.rawBody ?? ctx.body ?? null,
            gatewayResponse: accountingContext?.gatewayResponse ?? gatewayErrorPayload ?? gatewayFailurePayload,
            providerRequest: result.mappedRequest ?? null,
            providerResponse: accountingContext ? result.rawResponse ?? null : errorDetails ?? result.rawResponse ?? null,
            serverToolTrace: ctx.serverToolTrace,
			lifecycleEvents: retainedLifecycle(ctx),
            detailMetadata: {
                stage: "execute",
                testing_mode: ctx.testingMode === true,
                response_timeline: buildResponseTimeline(ctx),
                ...(accountingContext ? {
                    accounting_finalization: sanitizeForAxiom({
                        ...(errorDetails && typeof errorDetails === "object" ? errorDetails : {}),
                        billing_request_id: ctx.billingRequestId ?? null,
                        native_response_id: result.bill?.upstream_id ?? null,
                        finish_reason: result.bill?.finish_reason ?? null,
                        raw_usage: accountingContext.rawUsage,
                        pricing_card: accountingContext.pricingCard ?? null,
                        ...(reconciliation ?? {}),
                        ...(uncollected ?? {}),
                    }),
                } : reconciliation || uncollected ? {
                    accounting_finalization: sanitizeForAxiom({ ...(reconciliation ?? {}), ...(uncollected ?? {}) }),
                } : {}),
                labels: ctx.meta.labels ?? [],
                client_source: ctx.meta.clientSource ?? null,
                preset: presetMetadata(ctx),
                prompt_template: promptTemplateMetadata(ctx),
                routing_snapshot: sanitizeForAxiom((ctx as any).routingSnapshot ?? null),
                routing_diagnostics: sanitizeForAxiom((ctx as any).routingDiagnostics ?? null),
                provider_enablement_diagnostics: sanitizeForAxiom(
                    ctx.providerEnablementDiagnostics ?? null,
                ),
                provider_candidate_diagnostics: sanitizeForAxiom(
                    ctx.providerCandidateBuildDiagnostics ?? null,
                ),
                web_fetch_observability: webFetchObservabilityForLog(ctx, sanitizeForAxiom(
                    mergeWebFetchObservability(ctx.webFetchObservability ?? null),
                )),
                replay_supported: true,
            },
            ...(pending.expectedCostNanos != null ? { expectedCostNanos: pending.expectedCostNanos } : {}),
            ...(partialCharge
                ? {
                    usage: partialCharge.usage,
                    currency: partialCharge.currency,
                    pricingLines: partialCharge.pricingLines,
                }
                : {
                    usage: (result.bill?.usage && typeof result.bill.usage === "object")
                        ? result.bill.usage as Record<string, unknown>
                        : {},
                    currency: result.bill?.currency ?? null,
                    pricingLines: chargedFailurePricingLines(ctx, result, writeCost ? billedNanos : 0),
                }),
            ...(writeCost ? { costNanos: billedNanos } : {}),
        }) : null,
        writeOtlp: () => enqueueGatewayOtlpExport({
            requestId: ctx.requestId,
            workspaceId: ctx.workspaceId,
            zeroDataRetention: ctx.zeroDataRetention === true,
            keyId: ctx.meta.apiKeyId,
			keyName: ctx.keyEnrichment?.name ?? null,
			userId: ctx.meta.requestUserId ?? null,
			appId: ctx.meta.appId ?? null,
			appName: ctx.meta.appName ?? ctx.meta.appTitle ?? null,
			clientSource: ctx.meta.clientSource?.name ?? null,
            endpoint: ctx.endpoint,
            requestedModel: protectedOtlp.requestedModel,
            provider: protectedOtlp.provider,
            providerModel: protectedOtlp.providerModelSlug ?? null,
            requestPayload: ctx.rawBody ?? ctx.body ?? null,
            responsePayload: protectedOtlp.gatewayResponse ?? gatewayFailurePayload,
            usage: (result.bill?.usage && typeof result.bill.usage === "object")
                ? result.bill.usage as Record<string, unknown>
                : {},
            providerAttempts: protectedOtlp.providerAttempts,
            stream: ctx.stream,
            statusCode: upstreamStatus,
            success: false,
            errorType: isStealthRequest(ctx) ? "upstream_error" : `${attribution}:${errorCode}`,
            currency: result.bill?.currency ?? null,
            generationMs,
            timeToFirstChunkMs: latencyMs,
            startedAtMs: ctx.meta.startedAtMs ?? Date.now(),
            completedAtMs: ctx.meta.completedAtMs ?? Date.now(),
            traceContext: ctx.meta.otelTraceContext ?? null,
            requestMethod: ctx.meta.requestMethod ?? "POST",
            requestPath: ctx.meta.requestPath ?? ctx.requestPath ?? null,
            sessionId: ctx.meta.sessionId ?? null,
            edgeColo: ctx.meta.edgeColo ?? null,
            labels: ctx.meta.labels ?? null,
            metadata: ctx.meta.requestMetadata ?? null,
        }),
        writeAxiom: () => emitGatewayRequestEvent({
            ctx,
            result,
            statusCode: upstreamStatus,
            success: false,
            errorCode: `${attribution}:${errorCode}`,
            errorMessage,
            errorStage: "execute",
            internalReason: errorCode,
            mappedRequest: result.mappedRequest ?? null,
            errorDetails,
            providerResponse: errorDetails ?? result.rawResponse ?? null,
            gatewayResponse: gatewayErrorPayload ?? gatewayFailurePayload,
        }),
        onDeliveryFailure: emitGatewayTelemetryDeliveryFailure,
    }).then((deliveries) => {
        if (!settleBilledSpend) return;
        // A stream charged at drain checkpoints, a charge pending reconciliation, or charged
        // server-tool rounds hold a debit whether or not this row was written: record it rather
        // than release the admission (settleRequestSpend also records any confirmed debit).
        const settleAsFinal = chargedInSteps || pending.expectedCostNanos != null ||
            (partialCharge?.costNanos ?? 0) > 0 || failureBudgetNanos(ctx) > 0;
        // One record per billing id, at the final total, with 0 successful requests.
        settleRequestSpend(ctx, {
            kind: "charged_failure",
            rowWritten: settleAsFinal || deliveries.some((delivery) => delivery.sink === "supabase" && delivery.delivered),
            costNanos: spendNanos,
        });
    }).finally(() => releaseRuntime?.());
    dispatchBackground(telemetry);
}

export async function handleSuccessAudit(
    ctx: PipelineContext,
    result: RequestResult,
    isStream: boolean,
    usagePriced: any,
    totalCents: number,
    totalNanos: number,
    currency: string,
    finishReason: string | null,
    statusCode: number,
    nativeResponseId?: string | null,
    gatewayResponse?: unknown,
) {
	finishStreamingProvider(ctx);
	if (isErrorFinishReason(finishReason)) markServedAttemptHealth(ctx.providerAttempts, { healthClass: "call_error", reason: "error_finish" });
	reclassifyAttemptsAcceptedElsewhere(ctx.providerAttempts);
	if (ctx.lifecycle && !ctx.lifecycle.events.some((event) => event.type === "response.ready")) {
		recordLifecycleEvent(ctx, { type: "response.ready", status: statusCode });
	}
	// Runs before anything is written so classifier labels land in the first insert.
	await applyRequestClassifiers(ctx, gatewayResponse ?? null);
	// Provider-signed receipt (EmpirioLabs), checked against the exact bytes on the wire.
	const providerReceipt = await settleProviderReceipt(result.providerReceipt);
	// The response was delivered but its charge did not go through: the row stays a success with its
	// real status, pending reconciliation (expected_cost_nanos), and the error is reported apart.
	const pendingCharge = uncollectedCharge(ctx);
	if (pendingCharge) reportAccountingError(ctx, "charge_pending_reconciliation");
    const protectedOtlp = protectStealthAuditArgs({
        model: ctx.model,
        requestedModel: ctx.requestedModel ?? ctx.model,
        provider: result.provider,
        providerModelSlug: result.providerModelSlug ?? null,
        providerAttempts: Array.isArray(ctx.providerAttempts) ? ctx.providerAttempts : null,
        gatewayResponse: gatewayResponse ?? result.rawResponse ?? null,
    });
    const byok = (result?.keySource ?? ctx.meta.keySource) === "byok";
    const execTiming = (ctx as any)?.timing?.execute ?? {};
    const beforeMs = resolveBeforeLatencyMs(ctx);
    const execTotalMs = resolveExecuteTotalLatencyMs(ctx) ?? 0;
    const execAdapterMs = resolveExecuteAdapterMs(ctx);
    const internalLatencyMs = (ctx as any)?.timing?.internal_latency_ms ?? null;
    const endToEndMs = typeof ctx.meta.end_to_end_ms === "number"
        ? ctx.meta.end_to_end_ms
        : null;

    // Use meta values if available, otherwise fall back to timing calculations
    const generationMs = ctx.meta.generation_ms ?? null;
    const latencyMs = isStream
        ? (ctx.meta.latency_ms ?? null)
        : resolveNonStreamLatencyMs(ctx, generationMs);

    // Enrich usage with multimodal signals visible at the gateway layer (e.g., image/audio/video inputs).
    const usageWithMultimodal = enrichUsageWithMultimodal(ctx, result, usagePriced);

    const outputTokens = Number(
        usageWithMultimodal?.output_tokens ??
        usageWithMultimodal?.output_text_tokens ??
        usageWithMultimodal?.completion_tokens ??
        0
    );
    // Text generation always streams from the provider, and buffered clients are
    // materialized from that stream, so first output is observed for them too.
    // Buffered responses count only an observed first output, not an executor's
    // first-frame estimate (embeddings, images and other one-shot calls).
    const providerTtftMs = typeof ctx.meta.provider_ttft_ms === "number" &&
        (isStream || typeof ctx.meta.firstProviderOutputAtMs === "number")
        ? ctx.meta.provider_ttft_ms
        : null;
    const gatewayTtftMs = resolveGatewayTtftMs(ctx, isStream);
    const outputPerformance = calculateOutputPerformanceMetrics({
        outputTokens,
        reasoningTokens: ctx.meta.reasoningStreamed ? null : getUsageReasoningTokens(usageWithMultimodal),
        providerDurationMs: generationMs,
        providerTtftMs,
        gatewayE2eMs: endToEndMs,
        failoverMs: resolveFailoverMs(ctx),
        outputArrivals: ctx.meta.outputArrivals ?? null,
        // A buffered client's speed comes from the materialized provider round, whose
        // arrival count keeps one read plus a late terminal frame from looking like a stream.
        speedWindow: isStream ? resolveOutputSpeedWindow(ctx) : (ctx.meta.lastProviderRoundSpeedWindow ?? null),
    });
    // Throughput is API-owned: output tokens divided by the full provider duration in seconds.
    ctx.meta.throughput_tps = outputPerformance.effectiveThroughputTps ?? undefined;
    ctx.meta.output_speed_tps ??= outputPerformance.outputSpeedTps ?? undefined;
    ctx.meta.tpot_ms ??= outputPerformance.tpotMs ?? undefined;
    ctx.meta.itl_ms ??= outputPerformance.itlMs ?? undefined;
    ctx.meta.phaseo_overhead_ms ??= outputPerformance.phaseoOverheadMs ?? undefined;

    // console.log("[DEBUG handleSuccessAudit] Calling auditSuccess with:", {
    //     usagePriced: usageWithMultimodal,
    //     totalCents,
    //     totalNanos,
    //     currency,
    //     throughput: ctx.meta.throughput_tps,
    //     keyId: ctx.meta.apiKeyId,
    //     nativeResponseId: nativeResponseId ?? null,
    // });

    // Extract enrichment data for wide event logging
    const requestEnrichment = extractRequestEnrichment(ctx);
    const routingContext = extractRoutingContext(ctx, result);
    const guardrailEnforcementPayload = ctx.guardrailEnforcement
        ? sanitizeForAxiom({
            guardrail_enforcement: ctx.guardrailEnforcement,
        })
        : null;
    const searchObservability = searchObservabilityForLog(ctx, sanitizeForAxiom(
        extractSearchObservability({
            body: ctx.body,
            gatewayResponse: gatewayResponse ?? null,
            providerResponse: result.rawResponse ?? null,
            managedSearch: ctx.searchObservability ?? null,
        }),
    ));
    const webFetchObservability = webFetchObservabilityForLog(ctx, sanitizeForAxiom(
        mergeWebFetchObservability(ctx.webFetchObservability ?? null),
    ));

    const deliveries = await runGatewayTelemetryPipelines({
        requestId: ctx.requestId,
        workspaceId: ctx.workspaceId,
        writeSupabase: shouldPersistGatewayAudit(ctx) ? () => auditSuccess({
            requestId: ctx.requestId,
            workspaceId: ctx.workspaceId,
            billingRequestId: ctx.billingRequestId ?? null,
            zeroDataRetention: ctx.zeroDataRetention === true,
            provider: result.provider,
            providerApiModelId: result.apiModelId ?? null,
            providerModelSlug: result.providerModelSlug ?? null,
            model: ctx.model,
            requestedModel: ctx.requestedModel ?? ctx.model,
            endpoint: ctx.endpoint,
            stream: isStream,
            byok,
            nativeResponseId: nativeResponseId ?? null,
            appTitle: ctx.meta.appTitle ?? null,
            referer: ctx.meta.referer ?? null,
            appId: ctx.meta.appId ?? null,
            appName: ctx.meta.appName ?? null,
            appCategories: ctx.meta.appCategories ?? null,
            labels: ctx.meta.labels ?? null,
            authMethod: ctx.meta.authMethod ?? "api_key",
            oauthClientId: ctx.meta.oauthClientId ?? null,
            oauthUserId: ctx.meta.oauthUserId ?? null,
            requestUserId: ctx.meta.requestUserId ?? null,
            sessionId: ctx.meta.sessionId ?? null,
            traceData: ctx.meta.trace ?? null,
            providerAttempts: Array.isArray(ctx.providerAttempts) ? ctx.providerAttempts : null,
            requestMethod: ctx.meta.requestMethod ?? null,
            requestPath: ctx.meta.requestPath ?? ctx.requestPath ?? null,
            requestUrl: ctx.meta.requestUrl ?? null,
            userAgent: ctx.meta.userAgent ?? null,
            clientSource: ctx.meta.clientSource ?? null,
            clientIp: ctx.meta.clientIp ?? null,
            cfRay: ctx.meta.cfRay ?? null,
            edgeColo: ctx.meta.edgeColo ?? null,
            edgeCity: ctx.meta.edgeCity ?? null,
            edgeCountry: ctx.meta.edgeCountry ?? null,
            edgeContinent: ctx.meta.edgeContinent ?? null,
            edgeAsn: ctx.meta.edgeAsn ?? null,
            generationMs,
            latencyMs,
            providerTtftMs,
            gatewayTtftMs,
            outputSpeedTps: ctx.meta.output_speed_tps ?? null,
            tpotMs: ctx.meta.tpot_ms ?? null,
            itlMs: ctx.meta.itl_ms ?? null,
            phaseoOverheadMs: ctx.meta.phaseo_overhead_ms ?? null,
            internalLatencyMs,
            endToEndMs,
            usagePriced: usageWithMultimodal,
            totalCents,
            totalNanos,
            // Rounds that could not be priced make the row pending reconciliation: it records the
            // priced bill as expected_cost_nanos (the unpriced rounds stay on it for repricing).
            ...(Array.isArray(ctx.serverToolRoundsBill?.pricing?.unpriced_rounds) ? { expectedCostNanos: totalNanos } : {}),
            currency,
            finishReason,
            statusCode,
            throughput: ctx.meta.throughput_tps ?? null,
            downstreamDisconnected: ctx.meta.downstreamDisconnected === true,
            streamCancellationSupport: ctx.meta.streamCancellationSupport ?? "unknown",
            streamProviderBillingOnCancel: ctx.meta.streamProviderBillingOnCancel ?? "unknown",
            streamDisconnectAction: ctx.meta.streamDisconnectAction ?? "drain_upstream",
            keyId: ctx.meta.apiKeyId ?? ctx.keyId ?? null,
            errorPayload: guardrailEnforcementPayload as Record<string, unknown> | null,
            requestPayload: ctx.rawBody ?? ctx.body ?? null,
            gatewayResponse: gatewayResponse ?? null,
            providerRequest: result.mappedRequest ?? null,
            providerResponse: result.rawResponse ?? null,
            serverToolTrace: ctx.serverToolTrace,
			lifecycleEvents: retainedLifecycle(ctx),
            ...(pendingCharge ? { pendingCharge } : {}),
            // The row is the request's record as soon as it is committed: a later secondary write
            // failure fails the sink, but must not send the request to a billed failure row.
            onPrimaryRowWritten: () => { (ctx.meta as Record<string, unknown>).__successRowWritten = true; },
            detailMetadata: {
                stage: "execute",
                testing_mode: ctx.testingMode === true,
                // One reconciliation record: a charge that did not go through (with why), and the
                // rounds of a server-tool request that could not be priced, as an unpriceable single
                // request records them.
                ...(pendingCharge || Array.isArray(ctx.serverToolRoundsBill?.pricing?.unpriced_rounds) ? {
                    accounting_finalization: sanitizeForAxiom({
                        billing_status: "pending_reconciliation",
                        billing_request_id: ctx.billingRequestId ?? null,
                        ...(pendingCharge ? {
                            response_delivered: true,
                            charged_total_nanos: pendingCharge.costNanos,
                            expected_cost_nanos: pendingCharge.expectedCostNanos,
                            reason: ctx.uncollectedChargeReason ?? "persistence_failed",
                        } : { charged_nanos: totalNanos }),
                        ...(Array.isArray(ctx.serverToolRoundsBill?.pricing?.unpriced_rounds)
                            ? { unpriced_rounds: ctx.serverToolRoundsBill.pricing.unpriced_rounds }
                            : {}),
                    }),
                } : {}),
                response_timeline: buildResponseTimeline(ctx),
                labels: ctx.meta.labels ?? [],
                classifications: ctx.requestClassifications ?? null,
                ...(providerReceipt ? { provider_receipt: providerReceipt } : {}),
                client_source: ctx.meta.clientSource ?? null,
                preset: presetMetadata(ctx),
                prompt_template: promptTemplateMetadata(ctx),
                finish_reason: finishReason ?? null,
                plugin_executions: sanitizeForAxiom(ctx.pluginExecutions ?? null),
                routing_snapshot: sanitizeForAxiom((ctx as any).routingSnapshot ?? null),
                routing_diagnostics: sanitizeForAxiom((ctx as any).routingDiagnostics ?? null),
                response_cache: sanitizeForAxiom(ctx.responseCache ?? null),
                provider_enablement_diagnostics: sanitizeForAxiom(
                    ctx.providerEnablementDiagnostics ?? null,
                ),
                provider_candidate_diagnostics: sanitizeForAxiom(
                    ctx.providerCandidateBuildDiagnostics ?? null,
                ),
                search_observability: searchObservability,
                web_fetch_observability: webFetchObservability,
                replay_supported: true,
                guardrail_enforcement_present: Boolean(ctx.guardrailEnforcement),
            },
            // Wide event enrichment
            teamEnrichment: ctx.teamEnrichment ?? null,
            keyEnrichment: ctx.keyEnrichment ?? null,
            requestEnrichment,
            routingContext,
        }) : null,
        writeOtlp: () => enqueueGatewayOtlpExport({
            requestId: ctx.requestId,
            workspaceId: ctx.workspaceId,
            zeroDataRetention: ctx.zeroDataRetention === true,
            keyId: ctx.meta.apiKeyId ?? ctx.keyId ?? null,
			keyName: ctx.keyEnrichment?.name ?? null,
			userId: ctx.meta.requestUserId ?? null,
			appId: ctx.meta.appId ?? null,
			appName: ctx.meta.appName ?? ctx.meta.appTitle ?? null,
			clientSource: ctx.meta.clientSource?.name ?? null,
            endpoint: ctx.endpoint,
            requestedModel: protectedOtlp.requestedModel,
            provider: protectedOtlp.provider,
            providerModel: protectedOtlp.providerModelSlug ?? null,
            responseModel: isStealthRequest(ctx)
                ? protectedOtlp.model
                : (result.rawResponse && typeof result.rawResponse === "object")
                ? String((result.rawResponse as any).model ?? "") || null
                : null,
            responseId: nativeResponseId ?? null,
            requestPayload: ctx.rawBody ?? ctx.body ?? null,
            responsePayload: protectedOtlp.gatewayResponse,
            usage: usageWithMultimodal ?? {},
            providerAttempts: protectedOtlp.providerAttempts,
            stream: isStream,
            finishReason,
            statusCode,
            success: true,
            totalNanos,
            currency,
            generationMs,
            timeToFirstChunkMs: latencyMs,
            startedAtMs: ctx.meta.startedAtMs ?? Date.now(),
            completedAtMs: ctx.meta.completedAtMs ?? Date.now(),
            traceContext: ctx.meta.otelTraceContext ?? null,
            requestMethod: ctx.meta.requestMethod ?? "POST",
            requestPath: ctx.meta.requestPath ?? ctx.requestPath ?? null,
            sessionId: ctx.meta.sessionId ?? null,
            edgeColo: ctx.meta.edgeColo ?? null,
            labels: ctx.meta.labels ?? null,
            metadata: ctx.meta.requestMetadata ?? null,
        }),
        writeAxiom: () => emitGatewayRequestEvent({
            ctx,
            result,
            statusCode,
            success: true,
            finishReason,
            usage: usageWithMultimodal ?? null,
            pricing: {
                total_cents: totalCents,
                total_nanos: totalNanos,
                currency,
            },
            mappedRequest: result.mappedRequest ?? null,
            providerResponse: result.rawResponse ?? null,
            gatewayResponse: gatewayResponse ?? null,
        }),
        onDeliveryFailure: emitGatewayTelemetryDeliveryFailure,
    });

	// Shadow mode only: once the success row is written, the spend-limit coordinator can count it.
	// Written when the sink delivered, or when its primary insert committed and a secondary write
	// (V2 request fact, I/O log) failed after it; the runner reports that failure.
	const rowWritten = deliveries.some((delivery) => delivery.sink === "supabase" && delivery.delivered) ||
		(ctx.meta as Record<string, unknown>).__successRowWritten === true;
	if (rowWritten) (ctx.meta as Record<string, unknown>).__successRowWritten = true;
	if (rowWritten && !keyIdIsOAuthClientId(ctx.meta.apiKeyRef) && hasConfiguredKeyLimits(ctx.gating?.keyLimit)) {
		recordShadowSpend({
			workspaceId: ctx.workspaceId,
			keyId: ctx.meta.apiKeyId ?? ctx.keyId ?? null,
			billingRequestId: ctx.billingRequestId,
			requestId: ctx.requestId,
			costNanos: totalNanos,
			internal: ctx.internal,
		});
	}
	// Enforce mode only: count the charge with the coordinator, as a success. A confirmed debit, or a
	// bill pending reconciliation, is counted even when its row was not delivered; with no row and
	// nothing charged the admission is released. Independent of the legacy key-limit state.
	settleRequestSpend(ctx, {
		kind: "success",
		rowWritten: rowWritten || pendingCharge != null,
		costNanos: Math.max(totalNanos, pendingCharge?.expectedCostNanos ?? 0),
	});

	// A key that never stores content, or a request under zero data retention, is never
	// sampled for data contribution either.
	if (
		!isStealthRequest(ctx) &&
		!byok &&
		ctx.teamSettings?.dataContributionEnabled === true &&
		ctx.neverStoreContent !== true &&
		ctx.zeroDataRetention !== true
	) {
		const pricing = (usageWithMultimodal as any)?.pricing;
		const currentDiscountNanos = currentDataContributionDiscountNanos(pricing, totalNanos);
		const capture = await persistDataContribution({
			requestId: ctx.requestId,
			workspaceId: ctx.workspaceId,
			endpoint: ctx.endpoint,
			model: ctx.model,
			provider: result.provider,
			requestPayload: ctx.rawBody ?? ctx.body ?? null,
			gatewayResponse: gatewayResponse ?? null,
			usage: usageWithMultimodal,
			discountNanos: currentDiscountNanos,
			policy: normalizeDataContributionPolicy(ctx.teamSettings),
		});
		if (capture.status === "error") {
			console.error("data_contribution_capture_unavailable", {
				requestId: ctx.requestId,
				workspaceId: ctx.workspaceId,
				status: capture.status,
			});
		}
	}
}

function enrichUsageWithMultimodal(ctx: PipelineContext, result: RequestResult, usagePriced: any): any {
    try {
        let base = usagePriced && typeof usagePriced === "object" ? { ...usagePriced } : {};
        const inputDetails = base.input_tokens_details && typeof base.input_tokens_details === "object"
            ? { ...base.input_tokens_details }
            : {};
        base = attachToolUsageMetrics(
            base,
            summarizeToolUsage({
                body: ctx.body,
                ir: result.ir,
                payload: result.rawResponse,
            }),
        );

        if (ctx.endpoint === "chat.completions" || ctx.endpoint === "completions") {
            const body: any = ctx.body ?? {};
            const messages: any[] = Array.isArray(body.messages) ? body.messages : [];

            let inputImages = 0;
            let inputAudio = 0;
            let inputVideo = 0;

            for (const msg of messages) {
                const content = (msg && msg.content) as any;
                if (!content) continue;

                if (Array.isArray(content)) {
                    for (const part of content) {
                        if (!part) continue;
                        switch (part.type) {
                            case "image_url":
                                inputImages += 1;
                                break;
                            case "input_audio":
                                inputAudio += 1;
                                break;
                            case "input_video":
                                inputVideo += 1;
                                break;
                            default:
                                break;
                        }
                    }
                }
            }

            if (inputImages > 0 && inputDetails.input_images == null) inputDetails.input_images = inputImages;
            if (inputAudio > 0 && inputDetails.input_audio == null) inputDetails.input_audio = inputAudio;
            if (inputVideo > 0 && inputDetails.input_videos == null) inputDetails.input_videos = inputVideo;
        }

        if (ctx.endpoint === "responses") {
            const body: any = ctx.body ?? {};
            const items: any[] = Array.isArray(body.input) ? body.input : (Array.isArray(body.input_items) ? body.input_items : []);
            let inputImages = 0;
            let inputAudio = 0;
            let inputVideo = 0;

            const inspectContent = (content: any) => {
                if (!content) return;
                if (Array.isArray(content)) {
                    for (const part of content) inspectContent(part);
                    return;
                }
                switch (content.type) {
                    case "input_image":
                    case "image_url":
                        inputImages += 1;
                        break;
                    case "input_audio":
                        inputAudio += 1;
                        break;
                    case "input_video":
                        inputVideo += 1;
                        break;
                    case "message":
                        inspectContent((content as any).content);
                        break;
                    default:
                        break;
                }
            };

            for (const item of items) {
                inspectContent(item);
                if (item && Array.isArray((item as any).content)) {
                    inspectContent((item as any).content);
                }
            }

            if (inputImages > 0 && inputDetails.input_images == null) inputDetails.input_images = inputImages;
            if (inputAudio > 0 && inputDetails.input_audio == null) inputDetails.input_audio = inputAudio;
            if (inputVideo > 0 && inputDetails.input_videos == null) inputDetails.input_videos = inputVideo;
        }

        if (Object.keys(inputDetails).length > 0) {
            base.input_tokens_details = inputDetails;
        }

        return base;
    } catch (err) {
        console.error("enrichUsageWithMultimodal error", err);
        return usagePriced;
    }
}
