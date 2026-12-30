// src/lib/gateway/after.ts
// Purpose: After-stage logic for payload shaping, pricing, auditing, and streaming.
// Why: Keeps post-execution side-effects consistent.
// How: Shapes payloads, computes pricing, emits audits, and returns the final response.

import type { PipelineContext } from "../before/types";
import type { RequestResult } from "../execute";
import type { Endpoint } from "@core/types";

import { guardUpstreamStatus } from "./guards";
import { loadProviderPricing, calculatePricing } from "./pricing";
import { enrichSuccessPayload, extractFinishReason, formatClientPayload } from "./payload";
import { handleStreamResponse, handlePassthroughFallback } from "./stream";
import { handleSpeechStreamResponse } from "./speech-stream";
import { backgroundResponseStatus, handleBackgroundResponseSubmit } from "./background-response";
import { alertUnexpectedZeroCostMedia } from "./media-zero-cost";
import { handleSuccessAudit, handleFailureAudit } from "./audit";
import { makeHeaders, createResponse } from "./http";
import { withServedModel } from "./served-model";
import { recordUsageAndChargeOnce } from "./charge";
import { noteIntendedCharge } from "./intended-charge";
import { serverToolRoundsBilled } from "./server-tool-charges";
import { keepStreamServerToolMeters, mergeBillAndPayloadUsage, shapeUsageForClient } from "../usage";
import { logDebugEvent, previewValue } from "../debug";
import { normalizeFinishReason } from "../audit/normalize-finish-reason";
import { attachToolUsageMetrics, summarizeToolUsage } from "./tool-usage";
import { applyByokServiceFeeWithToolCharges } from "../pricing/byok-tool-charges";
import { applyDataContributionDiscount } from "../pricing/data-contribution-discount";
import { getBaseModel } from "../execute/utils";
import { cachedDroppedParams, droppedParamsForClient, twelveHourCacheDroppedFor } from "../execute/unsupportedParams";
import { dispatchBackground, ensureRuntimeForBackground, getResponseCache } from "@/runtime/env";
import { resolveFailoverMs, resolveNonStreamLatencyMs } from "./timing";
import { calculateOutputPerformanceMetrics } from "./performance-metrics";
import {
    maybeWriteStickyRoutingFromUsage,
    resolveCacheAwareRoutingPreference,
} from "../execute/sticky-routing";
import { buildCachedResponseRecord } from "@/core/response-cache";
import { applyResponsePlugins } from "@/plugins/registry";
import { applySuccessfulResponseBillingPolicy, suppressFailedResponseBilling } from "./billing-policy";
import { recordManagedProviderTokensOnce } from "@core/provider-rate-limits";
import { chargeRateLimitPolicyTokens } from "@core/rate-limit-policies";

function shouldAttachRoutingDiagnostics(ctx: PipelineContext): boolean {
	return Boolean(ctx.meta?.debug?.enabled || ctx.meta?.returnRoutingDiagnostics);
}

function decodeBase64ToBytes(value: string): Uint8Array {
	const binary = atob(value);
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function shouldReturnBinaryAudio(ctx: PipelineContext): boolean {
	if (ctx.endpoint !== "audio.speech") return false;
	const streamFormat = String((ctx.body as any)?.stream_format ?? "")
		.trim()
		.toLowerCase();
	if (streamFormat === "sse" || streamFormat === "json") return false;
	if (streamFormat === "audio") return true;
	const accept = String(ctx.meta?.accept ?? "")
		.trim()
		.toLowerCase();
	if (accept.includes("application/json") && !accept.includes("audio/") && !accept.includes("application/octet-stream")) {
		return false;
	}
	return true;
}

const PLAIN_TRANSCRIPT_FORMATS = new Set(["text", "srt", "vtt"]);

// OpenAI returns `response_format` text, srt and vtt transcripts and translations
// as the bare body rather than JSON. Usage is priced before this point, so only
// the client body changes.
export function resolvePlainTranscriptBody(
	ctx: PipelineContext,
	upstream: Response | undefined,
	payload: any,
): { body: string; contentType: string } | null {
	if (ctx.endpoint !== "audio.transcription" && ctx.endpoint !== "audio.translations") return null;
	const format = String((ctx.body as any)?.response_format ?? "").trim().toLowerCase();
	if (!PLAIN_TRANSCRIPT_FORMATS.has(format)) return null;
	if (typeof payload?.text !== "string") return null;
	const upstreamType = String(upstream?.headers.get("content-type") ?? "").trim();
	const upstreamIsJson = upstreamType.toLowerCase().includes("json");
	// A provider that answered a subtitle request with JSON gave us no subtitle
	// body to return, so keep the JSON rather than mislabel plain text as srt/vtt.
	if (upstreamIsJson && format !== "text") return null;
	return {
		body: payload.text,
		contentType: !upstreamIsJson && upstreamType ? upstreamType : "text/plain; charset=utf-8",
	};
}

export async function settleNonBillableFailure(
    ctx: PipelineContext,
    result: RequestResult,
): Promise<void> {
	suppressFailedResponseBilling({ ctx, result, reason: "empty_response" });
}

function normalizeWavChunkSizesIfNeeded(bytes: Uint8Array): Uint8Array {
	if (bytes.length < 44) return bytes;
	const isRiff =
		bytes[0] === 0x52 && // R
		bytes[1] === 0x49 && // I
		bytes[2] === 0x46 && // F
		bytes[3] === 0x46; // F
	const isWave =
		bytes[8] === 0x57 && // W
		bytes[9] === 0x41 && // A
		bytes[10] === 0x56 && // V
		bytes[11] === 0x45; // E
	if (!isRiff || !isWave) return bytes;

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const riffSize = view.getUint32(4, true);
	const needsRiffPatch = riffSize === 0xffffffff;
	let needsPatch = needsRiffPatch;

	let dataChunkOffset = -1;
	let offset = 12;
	while (offset + 8 <= bytes.length) {
		const chunkId =
			String.fromCharCode(bytes[offset]) +
			String.fromCharCode(bytes[offset + 1]) +
			String.fromCharCode(bytes[offset + 2]) +
			String.fromCharCode(bytes[offset + 3]);
		const chunkSize = view.getUint32(offset + 4, true);
		if (chunkId === "data") {
			dataChunkOffset = offset;
			if (chunkSize === 0xffffffff) needsPatch = true;
			break;
		}
		const next = offset + 8 + chunkSize + (chunkSize % 2);
		if (next <= offset || next > bytes.length) break;
		offset = next;
	}

	if (dataChunkOffset < 0 && bytes.length >= 44) {
		const hasCanonicalDataChunk =
			bytes[36] === 0x64 && // d
			bytes[37] === 0x61 && // a
			bytes[38] === 0x74 && // t
			bytes[39] === 0x61; // a
		if (hasCanonicalDataChunk) {
			dataChunkOffset = 36;
			const dataSize = view.getUint32(40, true);
			if (dataSize === 0xffffffff) needsPatch = true;
		}
	}

	if (!needsPatch || dataChunkOffset < 0) return bytes;

	const patched = bytes.slice();
	const patchedView = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
	patchedView.setUint32(4, Math.max(0, patched.length - 8), true);
	const dataSizeOffset = dataChunkOffset + 4;
	const dataPayloadStart = dataChunkOffset + 8;
	patchedView.setUint32(dataSizeOffset, Math.max(0, patched.length - dataPayloadStart), true);
	return patched;
}

function dispatchNonStreamSuccessSideEffects(args: {
    ctx: PipelineContext;
    result: RequestResult;
    usageForBilling: any;
    usageForSticky: any;
    totalCents: number;
    totalNanos: number;
    currency: string;
    finishReason: string | null;
    nativeResponseId: string | null;
    gatewayPayload: any;
    cacheAwareRoutingEnabled: boolean;
    clientResponseBody: any;
    responseStatus: number;
}) {
    const {
        ctx,
        result,
        usageForBilling,
        usageForSticky,
        totalCents,
        totalNanos,
        currency,
        finishReason,
        nativeResponseId,
        gatewayPayload,
        cacheAwareRoutingEnabled,
        clientResponseBody,
        responseStatus,
    } = args;

    let releaseRuntime: () => void = () => { };
    try {
        releaseRuntime = ensureRuntimeForBackground();
    } catch (error) {
        console.error("[gateway] failed to initialize runtime for non-stream side-effects", {
            requestId: ctx.requestId,
            endpoint: ctx.endpoint,
            error: error instanceof Error ? error.message : String(error),
        });
    }
    dispatchBackground((async () => {
        try {
            try {
                const cacheState = ctx.responseCache;
                const responseCache = cacheState?.enabled && cacheState.status === "miss" ? getResponseCache() : null;
                if (
                    responseCache &&
                    cacheState?.key &&
                    cacheState.fingerprint &&
                    typeof cacheState.ttlSeconds === "number" &&
                    cacheState.ttlSeconds > 0
                ) {
                    const cacheRecord = buildCachedResponseRecord({
                        key: cacheState.key,
                        fingerprint: cacheState.fingerprint,
                        endpoint: ctx.endpoint,
                        model: ctx.model,
                        statusCode: responseStatus,
                        responseBody: clientResponseBody,
                        providerId: result.provider,
                        usage: usageForBilling,
                        currency,
                        finishReason,
                        nativeResponseId,
                        routingMode: ctx.routingMode ?? null,
                        presetId: ctx.preset?.id ?? null,
                        presetSlug: ctx.preset?.slug ?? null,
                        // Cache hits report the same X-Phaseo-Dropped-Params as this response.
                        droppedParams: cachedDroppedParams(ctx),
                        ttlSeconds: cacheState.ttlSeconds,
                    });
                    await responseCache.set(
                        cacheState.key,
                        cacheRecord,
                        cacheState.ttlSeconds,
                    );
                }
            } catch (error) {
                console.warn("[gateway] response cache write failed", {
                    endpoint: ctx.endpoint,
                    model: ctx.model,
                    provider: result.provider,
                    error: error instanceof Error ? error.message : String(error),
                });
            }

            try {
                if (cacheAwareRoutingEnabled !== false) await maybeWriteStickyRoutingFromUsage({
                    workspaceId: ctx.workspaceId,
                    endpoint: ctx.endpoint,
                    model: getBaseModel(ctx.model),
                    body: ctx.body,
                    providerId: result.provider,
                    apiModelId: result.apiModelId ?? null,
                    providerModelSlug: result.providerModelSlug ?? null,
                    keySource: result.keySource ?? null,
                    byokKeyId: result.byokKeyId ?? null,
                    usage: usageForSticky,
                    enabled: cacheAwareRoutingEnabled,
                    twelveHourCacheDropped: twelveHourCacheDroppedFor(ctx, result.provider),
                });
            } catch (error) {
                console.warn("[gateway] sticky routing write failed", {
                    endpoint: ctx.endpoint,
                    model: ctx.model,
                    provider: result.provider,
                    error: error instanceof Error ? error.message : String(error),
                });
            }

            try {
                // The response was delivered: a charge that does not go through after its retries
                // leaves the request a success, pending reconciliation (handleSuccessAudit).
                await recordUsageAndChargeOnce({
                    ctx,
                    costNanos: totalNanos,
                    endpoint: ctx.endpoint,
                });
                await recordManagedProviderTokensOnce({
                    ctx,
                    providerId: result.provider,
                    keySource: result.keySource,
                    usage: usageForBilling,
                    reservation: result.providerRateLimitReservation,
                });
                chargeRateLimitPolicyTokens(ctx, usageForBilling);

                await handleSuccessAudit(
                    ctx,
                    result,
                    false,
                    usageForBilling,
                    totalCents,
                    totalNanos,
                    currency,
                    finishReason,
                    result.upstream.status,
                    nativeResponseId,
                    gatewayPayload,
                );
            } catch (error) {
                // The response was already sent. Before the success row is written, the failure row
                // keeps a confirmed charge (or the bill it meant to charge, pending reconciliation);
                // after it, handleFailureAudit only reports the error.
                await handleFailureAudit(ctx, result, 500, "gateway", "nonstream_finalization_failed",
                    "The response was delivered but accounting finalization failed.", {
                        upstream_status: responseStatus,
                        response_delivered: true,
                        billing_status: (ctx.meta as Record<string, unknown>).__usageChargeRecorded === true ? "recorded" : "pending_reconciliation",
                        cause: error instanceof Error ? error.message : String(error),
                    }, null, {
                        gatewayResponse: clientResponseBody,
                        rawUsage: usageForBilling,
                    });
            }
        } finally {
            releaseRuntime();
        }
    })());
}

export function attachGatewaySuccessMeta(args: {
    ctx: PipelineContext;
    result: RequestResult;
    payload: Record<string, any>;
    includeMeta: boolean;
}) {
    const { ctx, result, payload, includeMeta } = args;
    if (!(ctx.meta?.debug?.enabled || includeMeta)) {
        return payload;
    }

    payload.meta = {
        ...payload.meta,
        routing: {
            selected_provider: result.provider,
            requested_params: ctx.requestedParams ?? [],
            param_provider_count_before:
                ctx.paramRoutingDiagnostics?.providerCountBefore ?? null,
            param_provider_count_after:
                ctx.paramRoutingDiagnostics?.providerCountAfter ?? null,
            param_dropped_providers:
                ctx.paramRoutingDiagnostics?.droppedProviders?.map((entry) => ({
                    provider: entry.providerId,
                    unsupported_params: entry.unsupportedParams,
                })) ?? [],
            // Parameters the serving provider does not support, removed before the call.
            dropped_params: droppedParamsForClient(ctx).map(({ param, reason }) => ({ param, reason })),
        },
        ...(ctx.responseCache ? { response_cache: ctx.responseCache } : {}),
        ...(ctx.guardrailEnforcement
            ? { guardrail_enforcement: ctx.guardrailEnforcement }
            : {}),
        ...(ctx.pluginExecutions?.length
            ? { plugin_executions: ctx.pluginExecutions }
            : {}),
    };
    return payload;
}

export function attachRoutingDiagnosticsToPayload(args: {
	ctx: PipelineContext;
	payload: Record<string, any>;
}) {
	if (!shouldAttachRoutingDiagnostics(args.ctx)) {
		return args.payload;
	}
	if ((args.ctx as any).routingDiagnostics) {
		args.payload.routing_diagnostics = (args.ctx as any).routingDiagnostics;
	}
	return args.payload;
}

export function markNonStreamResponseReady(
	ctx: PipelineContext,
	responseReadyAtMs = Date.now(),
): number | null {
	ctx.meta.completedAtMs = responseReadyAtMs;
	const endToEndMs = typeof ctx.meta.startedAtMs === "number"
		? Math.max(0, responseReadyAtMs - ctx.meta.startedAtMs)
		: typeof ctx.meta.end_to_end_ms === "number"
			? ctx.meta.end_to_end_ms
			: null;
	if (endToEndMs !== null) {
		ctx.meta.end_to_end_ms = endToEndMs;
	}
	return endToEndMs;
}

/**
 * The final route's price card. A multi-round server-tool response is charged its round bill
 * (ctx.serverToolRoundsBill), which already holds the final round, priced or recorded among its
 * unpriced_rounds; a missing final card then must not fail finalization and charge nothing.
 */
async function loadFinalRoutePricing(ctx: PipelineContext, result: RequestResult) {
    try {
        return await loadProviderPricing(ctx, result);
    } catch (error) {
        if (ctx.serverToolRoundsBill) return null;
        throw error;
    }
}

export async function finalizeRequest(args: {
    pre: { ok: true; ctx: PipelineContext };
    exec: { ok: true; result: RequestResult };
    endpoint: Endpoint;
    timingHeader?: string;
}): Promise<Response> {
    const ctx = args.pre.ctx;
    const result = args.exec.result;

    // 1) Guard: Check upstream status
    const statusGuard = await guardUpstreamStatus(ctx, result, args.timingHeader);
    if (!statusGuard.ok) return (statusGuard as { ok: false; response: Response }).response;

    // A 3D submission has a hold. Only terminal reconciliation captures it.
    if (ctx.endpoint === "3d.generate" && result.normalized) {
        ctx.meta.completedAtMs = Date.now();
        await recordManagedProviderTokensOnce({
            ctx, providerId: result.provider, keySource: result.keySource,
            usage: {}, reservation: result.providerRateLimitReservation,
        }).catch(() => console.warn("3d_provider_tokens_failed", { requestId: ctx.requestId }));
        await handleSuccessAudit(ctx, result, false, { job_status: "queued" }, 0, 0, "USD", null,
            202, result.bill.upstream_id, result.normalized);
        return createResponse(result.normalized, 202, makeHeaders(args.timingHeader));
    }

    // 2) Handle streaming response
    if (ctx.stream) {
        ctx.gatewayTimingTrace?.mark("stream_pricing_start");
        let card: Awaited<ReturnType<typeof loadProviderPricing>>;
        try { card = await loadFinalRoutePricing(ctx, result); }
        catch (error) {
            await handleFailureAudit(ctx, result, 500, "gateway", "stream_finalization_failed",
                "Pricing could not be loaded.", {
                    upstream_status: result.upstream.status,
                    response_delivered: false,
                    billing_status: "pending_reconciliation",
                    cause: error instanceof Error ? error.message : String(error),
                }, null, { gatewayResponse: result.normalized, rawUsage: result.bill.usage });
            return createResponse({ requestId: ctx.requestId, error: "stream_finalization_failed", message: "Pricing could not be loaded." }, 500, makeHeaders(args.timingHeader));
        }
        finally { ctx.gatewayTimingTrace?.mark("stream_pricing_end"); }
        return await handleStreamResponse(ctx, result, card, args.timingHeader);
    }

    // 3) A background Responses submission is a queued handle, not an answer: hold credit,
    // record it for GET /v1/responses/{id}, and return it unpriced and uncached.
    const asyncStatus = backgroundResponseStatus(ctx, result);
    if (asyncStatus) {
        return await handleBackgroundResponseSubmit(ctx, result, asyncStatus, args.timingHeader);
    }

    // 3b) Handle non-streaming response
    if (result.normalized && !ctx.stream) {
        return await handleNonStreamResponse(ctx, result, args.timingHeader);
    }

    // 4) Speech audio streamed straight from the provider: forward the bytes, then price,
    // charge and audit once the body has ended (or the client has gone).
    if (ctx.endpoint === "audio.speech" && result.kind === "stream" && result.stream) {
        return await handleSpeechStreamResponse(ctx, result, args.timingHeader);
    }

    // 5) Passthrough fallback for endpoints where binary/media passthrough is expected
    const passthroughOk = ["audio.speech", "audio.transcription", "audio.translations", "video.generation", "images.edits"].includes(ctx.endpoint);
    if (passthroughOk) {
        return handlePassthroughFallback(result.upstream);
    }

    // 6) If we reach this state without a normalized payload, treat as failure.
    const status = 502;
    const errorCode = "normalization_failed";
    const errorMessage = "Gateway could not normalize upstream response.";
    const gatewayErrorPayload = {
        generation_id: ctx.requestId,
        status_code: status,
        error: errorCode,
        description: errorMessage,
        upstream_status: result.upstream.status ?? null,
    };

    await handleFailureAudit(
        ctx,
        result,
        status,
        "gateway",
        errorCode,
        errorMessage,
        undefined,
        gatewayErrorPayload,
    );

    const headers = makeHeaders(args.timingHeader);
    return createResponse(
        {
            requestId: ctx.requestId,
            error: errorCode,
            message: errorMessage,
            upstreamStatus: result.upstream.status ?? null,
        },
        status,
        headers
    );
}

async function handleNonStreamResponse(
    ctx: PipelineContext,
    result: RequestResult,
    timingHeader?: string
): Promise<Response> {
    let card: Awaited<ReturnType<typeof loadProviderPricing>> = null;
    try {
    // Enrich payload
    let payload = await ctx.timer.span("after_enrich_payload", () => enrichSuccessPayload(ctx, result));
    const finishReason = await ctx.timer.span("after_extract_finish_reason", () => {
        const rawFinishReason = extractFinishReason(payload);
        return normalizeFinishReason(rawFinishReason, result.provider);
    });
    const pluginOutcome = await ctx.timer.span("after_response_plugins", async () =>
        applyResponsePlugins({
            ctx,
            result,
            payload,
            finishReason,
        })
    );
    payload = pluginOutcome.payload;
    result.normalized = payload;
    ctx.pluginExecutions = pluginOutcome.executions;
    // Keep payload usage authoritative for overlapping fields, but preserve
    // bill-only meters (for providers that meter requests/non-token dimensions).
    // Cache hints follow the payload's input_tokens (Anthropic semantics on Messages).
    const usageNormalized = keepStreamServerToolMeters(
        mergeBillAndPayloadUsage(result.bill?.usage, payload?.usage),
        result.bill?.usage,
        result.usageFinalizerAuthoritative === true,
    );
    result.bill.usage = usageNormalized;
    result.bill.finish_reason = finishReason;
    const toolUsage = summarizeToolUsage({
        body: ctx.body,
        ir: result.ir,
        payload: payload,
    });

    // console.log("[DEBUG handleNonStreamResponse] usageNormalized:", usageNormalized);

    // Load pricing
    card = await ctx.timer.span("after_load_pricing", () => loadFinalRoutePricing(ctx, result));

    // Calculate pricing (with tier-based markup)
    const rawUsageForPricing = {
        ...(usageNormalized && typeof usageNormalized === "object" ? usageNormalized : {}),
        _provider_id: result.provider,
    };
    const shapedUsageForPricing = shapeUsageForClient(
        rawUsageForPricing,
        { endpoint: ctx.endpoint, body: ctx.body, includeInternalHints: true }
    );
    const shapedUsage = attachToolUsageMetrics(
        {
            ...rawUsageForPricing,
            ...(shapedUsageForPricing && typeof shapedUsageForPricing === "object" ? shapedUsageForPricing : {}),
        },
        toolUsage
    );
    const roundsBilled = serverToolRoundsBilled(ctx, shapedUsage);
    // A multi-round request is charged its round bill: the aggregate usage is not priced, so a
    // final card that cannot price it cannot lose the bill.
    const pricedWithByok = roundsBilled ?? await (async () => {
        const tier = ctx.teamEnrichment?.tier ?? 'basic';
        const { pricedUsage, totalCents, totalNanos, currency } = await ctx.timer.span("after_calculate_pricing", () => calculatePricing(
            shapedUsage,
            card,
            ctx.body,
            tier,
            ctx.meta
        ));
        alertUnexpectedZeroCostMedia({ ctx, result, card, totalNanos });
        const isByok = (result?.keySource ?? ctx.meta.keySource) === "byok";
        const pricedWithByokSubtotal = await ctx.timer.span("after_apply_byok_fee", () => applyByokServiceFeeWithToolCharges({
            toolCharges: ctx.meta.serverToolPricing,
            workspaceId: ctx.workspaceId,
            idempotencyKey: ctx.byokAllowanceId ?? ctx.billingRequestId,
            isByok,
            baseCostNanos: totalNanos,
            pricedUsage,
            currencyHint: currency,
        }));
        const successfulBilling = applySuccessfulResponseBillingPolicy({
			endpoint: ctx.endpoint,
			ir: result.ir,
			subCallCharges: ctx.serverToolSubCallCharges,
			pricedUsage: pricedWithByokSubtotal.pricedUsage,
			totalNanos: pricedWithByokSubtotal.totalNanos,
			totalCents: pricedWithByokSubtotal.totalCents,
		});
        const contributionDiscount = applyDataContributionDiscount({
			pricedUsage: successfulBilling.pricedUsage,
			totalNanos: successfulBilling.totalNanos,
			enabled: ctx.teamSettings?.dataContributionEnabled === true,
			isByok,
			discountBps: ctx.teamSettings?.dataContributionDiscountBps,
		});
        return {
			...pricedWithByokSubtotal,
			...successfulBilling,
			...contributionDiscount,
        };
    })();
    const pricedUsageFinalRaw = pricedWithByok.pricedUsage;
    const totalCentsFinal = pricedWithByok.totalCents;
    const totalNanosFinal = pricedWithByok.totalNanos;
    noteIntendedCharge(ctx, totalNanosFinal);
    const currencyFinal = pricedWithByok.currency;
    if (ctx.meta?.debug?.enabled) {
        console.log("[gateway][pricing] non-stream priced usage", {
            requestId: ctx.requestId,
            endpoint: ctx.endpoint,
            provider: result.provider,
            pricing: (pricedUsageFinalRaw as any)?.pricing ?? null,
            totalCents: totalCentsFinal,
            totalNanos: totalNanosFinal,
            currency: currencyFinal,
        });
    }

    // console.log("[DEBUG handleNonStreamResponse] pricedUsage:", pricedUsage, "totalCents:", totalCents, "totalNanos:", totalNanos, "currency:", currency);

    const shapedUsageFinal = shapeUsageForClient(pricedUsageFinalRaw, { endpoint: ctx.endpoint, body: ctx.body });
    if (shapedUsageFinal && typeof shapedUsageFinal === "object") {
        delete (shapedUsageFinal as any)._provider_id;
    }

    // Update payload with normalized usage
    payload.usage = shapedUsageFinal;
    const generationMs = ctx.meta.generation_ms ?? null;
    const latencyMs = resolveNonStreamLatencyMs(ctx, generationMs);
	const endToEndMs = markNonStreamResponseReady(ctx);
    const outputTokens = shapedUsageFinal?.output_tokens ?? shapedUsageFinal?.output_text_tokens ?? 0;
    const outputPerformance = calculateOutputPerformanceMetrics({
        outputTokens,
        providerDurationMs: generationMs,
		// Non-stream providers do not expose observed TTFT, so post-first-token
		// output speed is unavailable; full-response throughput remains available.
        providerTtftMs: null,
        gatewayE2eMs: endToEndMs,
        failoverMs: resolveFailoverMs(ctx),
    });
    payload.meta = {
        ...payload.meta,
        throughput_tps: outputPerformance.effectiveThroughputTps,
        output_speed_tps: outputPerformance.outputSpeedTps,
        generation_ms: generationMs,
        latency_ms: latencyMs,
        provider_ttft_ms: null,
        gateway_ttft_ms: null,
        tpot_ms: null,
        itl_ms: null,
        phaseo_overhead_ms: outputPerformance.phaseoOverheadMs,
        end_to_end_ms: endToEndMs,
    };
    // Update result billing
    result.bill.cost_cents = totalCentsFinal;
    result.bill.currency = currencyFinal;
    result.bill.usage = shapedUsageFinal;

    const cacheAwareRoutingEnabled = resolveCacheAwareRoutingPreference(
        ctx.body,
        typeof ctx.teamSettings?.cacheAwareRoutingEnabled === "boolean"
            ? ctx.teamSettings.cacheAwareRoutingEnabled
            : true
    );
    const nativeResponseId = payload.nativeResponseId ?? null;
    const includeMeta = ctx.meta.returnMeta ?? false;
    attachGatewaySuccessMeta({
        ctx,
        result,
        payload,
        includeMeta,
    });
    const responseBody = formatClientPayload({
        ctx,
        result,
        payload,
        includeMeta,
    });
    if (responseBody && typeof responseBody === "object" && !Array.isArray(responseBody)) {
        withServedModel(responseBody, ctx);
        attachRoutingDiagnosticsToPayload({
            ctx,
            payload: responseBody,
        });
    }

    dispatchNonStreamSuccessSideEffects({
        ctx,
        result,
        usageForBilling: payload.usage,
        usageForSticky: shapedUsageFinal,
        totalCents: totalCentsFinal,
        totalNanos: totalNanosFinal,
        currency: currencyFinal,
        finishReason,
        nativeResponseId,
        gatewayPayload: payload,
        cacheAwareRoutingEnabled,
        clientResponseBody: responseBody,
        responseStatus: result.upstream.status,
    });

    if (ctx.endpoint === "audio.speech" && shouldReturnBinaryAudio(ctx)) {
        const audioBase64 = typeof payload?.audio_base64 === "string"
            ? payload.audio_base64
            : (typeof payload?.audio?.data === "string" ? payload.audio.data : null);
        if (audioBase64) {
            const mimeType = payload?.mime_type ?? payload?.audio?.mime_type ?? payload?.audio?.mimeType ?? "audio/mpeg";
            const headers = makeHeaders(timingHeader);
            headers.set("Content-Type", mimeType);
            let bytes = decodeBase64ToBytes(audioBase64);
            if (mimeType.toLowerCase().includes("wav") || mimeType.toLowerCase().includes("wave")) {
                bytes = normalizeWavChunkSizesIfNeeded(bytes);
            }
            const responseBytes = Uint8Array.from(bytes);
            return new Response(responseBytes, {
                status: result.upstream.status,
                headers,
            });
        }
    }

    const plainTranscript = resolvePlainTranscriptBody(ctx, result.upstream, payload);
    if (plainTranscript) {
        const headers = makeHeaders(timingHeader);
        headers.set("Content-Type", plainTranscript.contentType);
        return new Response(plainTranscript.body, {
            status: result.upstream.status,
            headers,
        });
    }

    if (ctx.meta?.debug?.enabled) {
        void logDebugEvent("response.pipeline", {
            requestId: ctx.requestId,
            endpoint: ctx.endpoint,
            provider: result.provider,
            upstreamStatus: result.upstream.status,
            rawResponse: previewValue(result.rawResponse),
            ir: previewValue(result.ir),
            normalizedPayload: previewValue(payload),
            clientResponse: previewValue(responseBody),
        });
    }

    const headers = makeHeaders(timingHeader);
    if (ctx.responseCache?.status === "miss") {
        headers.set("X-Phaseo-Response-Cache", "miss");
    }
    const responseStatus = result.upstream.status;
    const response = await ctx.timer.span("after_create_response", () => createResponse(responseBody, responseStatus, headers));
    if (typeof ctx.meta.startedAtMs === "number") {
        ctx.meta.responseEncodedMs = Math.max(0, Date.now() - ctx.meta.startedAtMs);
    }
    return response;
    } catch (error) {
        await handleFailureAudit(ctx, result, 500, "gateway", "nonstream_finalization_failed",
            "Accounting finalization failed.", {
                upstream_status: result.upstream.status,
                response_delivered: false,
                billing_status: "pending_reconciliation",
                cause: error instanceof Error ? error.message : String(error),
            }, null, {
                gatewayResponse: result.normalized,
                rawUsage: result.rawResponse?.usage ?? result.bill.usage,
                pricingCard: card,
            });
        return createResponse({ requestId: ctx.requestId, error: "nonstream_finalization_failed", message: "Accounting finalization failed." }, 500, makeHeaders(timingHeader));
    }
}
