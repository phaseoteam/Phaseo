// lib/gateway/execute/guards.ts
// Purpose: Execute-stage logic for routing, attempts, and provider health.
// Why: Centralizes execution/failover behavior.
// How: Provides routing, health, and attempt helpers used by the execute stage.

import type { PipelineContext } from "../before/types";
import { buildSafeStealthUpstreamError, isStealthRequest } from "../stealth";
import { applyDownstreamRateLimitHeaders } from "../upstream-rate-limit-headers";
import type { PipelineTiming } from "./index";
import type { ProviderCandidate } from "../before/types";
import { err, json } from "./http";
import { everyAttemptRateLimited, sharedRequestRejectionStatus } from "./attempt-outcomes";
import { captureTimingSnapshot } from "./utils";
import { withoutStackFrames } from "@/lib/safe-json";

export type ExecuteGuardOk<T> = { ok: true; value: T };
export type ExecuteGuardErr = { ok: false; response: Response };
export type ExecuteGuardResult<T> = ExecuteGuardOk<T> | ExecuteGuardErr;

export type ProviderFailureDiagnostics = {
    category:
        | "credentials_not_configured"
        | "credentials_invalid_or_forbidden"
        | "provider_access_missing"
        | "region_or_project_restriction"
        | "model_unavailable_for_endpoint"
        | "rate_limited"
        | "server_error";
    hint: string;
    provider: string | null;
};

const ATTEMPT_TEXT_FIELDS = ["upstream_error_message", "upstream_error_description", "message"] as const;

function withoutAttemptStackFrames(entry: Record<string, unknown>): Record<string, unknown> {
    if (!entry || typeof entry !== "object") return entry;
    let cleaned: Record<string, unknown> | null = null;
    for (const field of ATTEMPT_TEXT_FIELDS) {
        const value = entry[field];
        if (typeof value !== "string") continue;
        const kept = withoutStackFrames(value);
        if (kept === value) continue;
        cleaned ??= { ...entry };
        cleaned[field] = kept || null;
    }
    return cleaned ?? entry;
}

function normalizeText(value: unknown, max = 180): string | null {
    if (typeof value !== "string") return null;
    const compact = value.trim().replace(/\s+/g, " ");
    if (!compact) return null;
    if (compact.length <= max) return compact;
    return `${compact.slice(0, max - 1)}...`;
}

function normalizeStatus(value: unknown): number | null {
    const status = Number(value ?? NaN);
    return Number.isFinite(status) ? status : null;
}

function failureHintFromStatuses(statuses: number[]): string | null {
    if (statuses.some((status) => status === 401 || status === 403)) {
        return "Verify provider credentials/BYOK keys and account permissions.";
    }
    if (statuses.includes(404)) {
        return "The provider may not expose this model on this endpoint yet.";
    }
    if (statuses.includes(429)) {
        return "The provider is rate limiting requests; retry with backoff.";
    }
    if (statuses.some((status) => status === 408 || status === 504)) {
        return "The provider timed out; retrying may succeed.";
    }
    if (statuses.some((status) => status >= 500)) {
        return "The provider returned a server error; retrying may succeed.";
    }
    if (statuses.some((status) => status === 400 || status === 422)) {
        return "The upstream provider rejected request parameters.";
    }
    return null;
}

export function classifyProviderFailureDiagnostics(
    attemptErrors: Array<Record<string, unknown>>
): ProviderFailureDiagnostics | null {
    const primary = attemptErrors[0] ?? null;
    if (!primary) return null;

    const provider = normalizeText(primary?.provider, 60);
    const status = normalizeStatus(primary?.status);
    const upstreamCode = normalizeText(primary?.upstream_error_code, 160)?.toLowerCase() ?? null;
    const haystack = [
        upstreamCode,
        normalizeText(primary?.upstream_error_message, 240),
        normalizeText(primary?.upstream_error_description, 320),
        normalizeText(primary?.upstream_error_param, 240),
        normalizeText(primary?.message, 240),
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

    if (
        upstreamCode === "google-vertex_project_missing" ||
        upstreamCode === "google-vertex_access_token_missing" ||
        upstreamCode === "google-vertex_oauth_access_token_missing"
    ) {
        return {
            category: "credentials_not_configured",
            hint: "Provider credentials are not configured for this route. Verify gateway keys or the selected BYOK configuration before retrying.",
            provider,
        };
    }

    if (upstreamCode?.endsWith("_key_missing")) {
        return {
            category: "credentials_not_configured",
            hint: "Provider credentials are not configured for this route. Verify gateway keys or the selected BYOK configuration before retrying.",
            provider,
        };
    }

    if (upstreamCode?.endsWith("_base_url_missing")) {
        return {
            category: "credentials_not_configured",
            hint: "Provider configuration is incomplete for this route. Verify the provider base URL and related gateway settings before retrying.",
            provider,
        };
    }

    if (
        upstreamCode === "invalidsignatureexception" ||
        upstreamCode === "incompletesignatureexception" ||
        upstreamCode === "unrecognizedclientexception" ||
        upstreamCode === "expiredtokenexception"
    ) {
        return {
            category: "credentials_invalid_or_forbidden",
            hint: "The provider rejected the supplied credentials or permissions. Verify the gateway key or BYOK secret and retry.",
            provider,
        };
    }

    if (upstreamCode === "accessdeniedexception") {
        return {
            category: "provider_access_missing",
            hint: "The provider account appears not to have access to this model or feature yet. Verify account entitlements and provider-side access.",
            provider,
        };
    }

    if (upstreamCode === "throttlingexception") {
        return {
            category: "rate_limited",
            hint: "The provider is rate limiting this request. Retry with backoff or another provider.",
            provider,
        };
    }

    if (upstreamCode === "unauthenticated") {
        return {
            category: "credentials_invalid_or_forbidden",
            hint: "The provider rejected the supplied credentials or permissions. Verify the gateway key or BYOK secret and retry.",
            provider,
        };
    }

    if (upstreamCode === "permission_denied") {
        return {
            category: "provider_access_missing",
            hint: "The provider account appears not to have access to this model or feature yet. Verify account entitlements and provider-side access.",
            provider,
        };
    }

    if (upstreamCode === "resource_exhausted") {
        return {
            category: "rate_limited",
            hint: "The provider is rate limiting this request. Retry with backoff or another provider.",
            provider,
        };
    }

    if (upstreamCode?.startsWith("google-vertex_oauth_error_")) {
        return {
            category: "credentials_invalid_or_forbidden",
            hint: "The provider rejected the supplied credentials or permissions. Verify the gateway key or BYOK secret and retry.",
            provider,
        };
    }

    if (
        haystack.includes("missing byok key") ||
        haystack.includes("missing credentials") ||
        haystack.includes("api key not configured") ||
        haystack.includes("google-vertex_project_missing") ||
        haystack.includes("no api key") ||
        haystack.includes("no credentials") ||
        haystack.includes("requires access key")
    ) {
        return {
            category: "credentials_not_configured",
            hint: "Provider credentials are not configured for this route. Verify gateway keys or the selected BYOK configuration before retrying.",
            provider,
        };
    }

    if (
        haystack.includes("not available in your region") ||
        haystack.includes("unsupported region") ||
        haystack.includes("region") ||
        haystack.includes("location") ||
        haystack.includes("project") ||
        haystack.includes("publisher")
    ) {
        return {
            category: "region_or_project_restriction",
            hint: "The provider appears to be restricted by region, location, or project configuration. Verify the provider region and project access for this model.",
            provider,
        };
    }

    if (
        haystack.includes("permission denied") ||
        haystack.includes("access denied") ||
        haystack.includes("not enabled") ||
        haystack.includes("allowlist") ||
        haystack.includes("allow list") ||
        haystack.includes("not available to your account") ||
        haystack.includes("account does not have access")
    ) {
        return {
            category: "provider_access_missing",
            hint: "The provider account appears not to have access to this model or feature yet. Verify account entitlements and provider-side access.",
            provider,
        };
    }

    if (
        status === 401 ||
        (status === 403 &&
            (haystack.includes("api key") ||
                haystack.includes("unauthorized") ||
                haystack.includes("forbidden") ||
                haystack.includes("credential") ||
                haystack.includes("auth")))
    ) {
        return {
            category: "credentials_invalid_or_forbidden",
            hint: "The provider rejected the supplied credentials or permissions. Verify the gateway key or BYOK secret and retry.",
            provider,
        };
    }

    if (status === 404 || haystack.includes("not available for endpoint")) {
        return {
            category: "model_unavailable_for_endpoint",
            hint: "The provider does not appear to expose this model on the requested endpoint yet.",
            provider,
        };
    }

    if (status === 429) {
        return {
            category: "rate_limited",
            hint: "The provider is rate limiting this request. Retry with backoff or another provider.",
            provider,
        };
    }

    if (status != null && status >= 500) {
        return {
            category: "server_error",
            hint: "The provider returned a server-side failure. Retrying later may succeed.",
            provider,
        };
    }

    return null;
}

function summarizeProviderStatuses(attemptErrors: Array<Record<string, unknown>>): string | null {
    const byProvider = new Map<string, Set<number>>();
    for (const entry of attemptErrors) {
        const provider = normalizeText(entry?.provider, 60) ?? "unknown";
        const status = normalizeStatus(entry?.status);
        const current = byProvider.get(provider) ?? new Set<number>();
        if (status != null) current.add(status);
        byProvider.set(provider, current);
    }

    if (!byProvider.size) return null;

    const entries = Array.from(byProvider.entries());
    const visible = entries.slice(0, 3).map(([provider, statuses]) => {
        const statusList = Array.from(statuses).sort((a, b) => a - b);
        if (!statusList.length) return provider;
        return `${provider}:${statusList.join("/")}`;
    });
    if (entries.length > visible.length) {
        visible.push(`+${entries.length - visible.length} more`);
    }
    return visible.join(", ");
}

function buildAllCandidatesFailedDescription(args: {
    attemptErrors: Array<Record<string, unknown>>;
    failedProviders: string[];
    failedStatuses: number[];
    model: string;
    endpoint: string;
}): string {
    const { attemptErrors, failedProviders, failedStatuses, model, endpoint } = args;
    const primary = attemptErrors[0] ?? null;
    const primaryProvider = normalizeText(primary?.provider, 60) ?? failedProviders[0] ?? "unknown";
    const primaryStatus = normalizeStatus(primary?.status);
    const primaryCode = normalizeText(primary?.upstream_error_code, 80);
    const primaryMessage =
        normalizeText(primary?.upstream_error_message) ??
        normalizeText(primary?.message);
    const primaryDetail = normalizeText(primary?.upstream_error_description);
    const primaryParam = normalizeText(primary?.upstream_error_param, 240);
    const providerSummary = summarizeProviderStatuses(attemptErrors);
    const hint = failureHintFromStatuses(failedStatuses);

    const lines: string[] = [];
    if (failedProviders.length <= 1) {
        if (primaryStatus != null) {
            lines.push(
                `Provider "${primaryProvider}" failed with HTTP ${primaryStatus} for endpoint "${endpoint}" on model "${model}".`,
            );
        } else {
            lines.push(
                `Provider "${primaryProvider}" failed for endpoint "${endpoint}" on model "${model}".`,
            );
        }
    } else {
        lines.push(
            `All ${attemptErrors.length || failedProviders.length} provider attempts failed for endpoint "${endpoint}" on model "${model}".`,
        );
        if (providerSummary) {
            lines.push(`Provider/status summary: ${providerSummary}.`);
        }
    }

    if (primaryCode) {
        lines.push(`Upstream code: ${primaryCode}.`);
    }
    if (primaryMessage) {
        lines.push(`Upstream message: ${primaryMessage}.`);
    }
    if (primaryDetail && primaryDetail !== primaryMessage) {
        lines.push(`Upstream detail: ${primaryDetail}.`);
    }
    if (
        primaryParam &&
        primaryParam !== primaryMessage &&
        primaryParam !== primaryDetail
    ) {
        lines.push(`Upstream param: ${primaryParam}.`);
    }
    if (hint) {
        lines.push(`Hint: ${hint}`);
    }
    if (attemptErrors.length > 0) {
        lines.push("Inspect failure_sample for per-attempt diagnostics.");
    } else {
        lines.push("No per-attempt diagnostics were captured.");
    }
    return lines.join(" ");
}

// Leads with the provider's own message so the client reads why its request was
// rejected first, then keeps the per-attempt summary.
function buildRejectedRequestDescription(
    attemptErrors: Array<Record<string, unknown>>,
    status: number,
    diagnostics: string,
): string {
    const primary = attemptErrors.find((entry) => entry?.type === "upstream_non_2xx") ?? null;
    const message =
        normalizeText(primary?.upstream_error_message, 500) ??
        normalizeText(primary?.upstream_error_description, 500) ??
        normalizeText(primary?.message, 500);
    const lead = message
        ? `The provider rejected the request (HTTP ${status}): ${message}${/[.!?]$/.test(message) ? "" : "."}`
        : `The provider rejected the request (HTTP ${status}).`;
    return `${lead} ${diagnostics}`;
}

export async function guardCandidates(
    ctx: PipelineContext,
    timing: PipelineTiming
): Promise<ExecuteGuardResult<ProviderCandidate[]>> {
    const candidates = ctx.providers ?? [];

    if (!candidates.length) {
        captureTimingSnapshot(ctx, timing);
        const res = err("unsupported_model_or_endpoint", {
            model: ctx.model,
            endpoint: ctx.endpoint,
            request_id: ctx.requestId,
        });

        return { ok: false, response: res };
    }

    return { ok: true, value: candidates };
}

export async function guardPricingFound(
    anyPricingFound: boolean,
    ctx: PipelineContext,
    timing: PipelineTiming
): Promise<ExecuteGuardResult<void>> {
    if (!anyPricingFound) {
        if (timing.internal.adapterMarked && timing.timer.snapshot().adapter_roundtrip_ms === undefined) {
            timing.timer.between("adapter_roundtrip_ms", "adapter_start");
        }

        captureTimingSnapshot(ctx, timing);
        const res = err("pricing_not_configured", {
            reason: "no_provider_pricing",
            model: ctx.model,
            endpoint: ctx.endpoint,
            request_id: ctx.requestId,
        });

        return { ok: false, response: res };
    }

    return { ok: true, value: undefined };
}

export async function guardAllFailed(
    ctx: PipelineContext,
    timing: PipelineTiming,
    options: { redactUpstreamPayloadPreview?: boolean } = {},
): Promise<ExecuteGuardErr> {
    if (timing.internal.adapterMarked && timing.timer.snapshot().adapter_roundtrip_ms === undefined) {
        timing.timer.between("adapter_roundtrip_ms", "adapter_start");
    }

    // Everything below reaches the client (description, failure_sample) and async job
    // webhooks, so error text loses any JavaScript stack frames first.
    const attemptErrors: Array<Record<string, unknown>> = Array.isArray((ctx as any)?.attemptErrors)
        ? ((ctx as any).attemptErrors as Array<Record<string, unknown>>).map(withoutAttemptStackFrames)
        : [];
    const failedProviders = Array.from(
        new Set(
            attemptErrors
                .map((entry) => (typeof entry?.provider === "string" ? entry.provider : null))
                .filter((value): value is string => Boolean(value)),
        ),
    );
    const failedStatuses = Array.from(
        new Set(
            attemptErrors
                .map((entry) => {
                    const status = Number(entry?.status ?? NaN);
                    return Number.isFinite(status) ? status : null;
                })
                .filter((value): value is number => value != null),
        ),
    );
    const failureSample = attemptErrors.slice(0, 3).map((entry) => ({
        provider: typeof entry?.provider === "string" ? entry.provider : null,
        type: typeof entry?.type === "string" ? entry.type : null,
        status: Number.isFinite(Number(entry?.status)) ? Number(entry?.status) : null,
        upstream_error_code:
            typeof entry?.upstream_error_code === "string" ? entry.upstream_error_code : null,
        upstream_error_message:
            typeof entry?.upstream_error_message === "string"
                ? entry.upstream_error_message
                : (typeof entry?.message === "string" ? entry.message : null),
        upstream_error_description:
            typeof entry?.upstream_error_description === "string"
                ? entry.upstream_error_description
                : null,
        upstream_error_param:
            typeof entry?.upstream_error_param === "string" ? entry.upstream_error_param : null,
        upstream_payload_preview:
            !options.redactUpstreamPayloadPreview && typeof entry?.upstream_payload_preview === "string"
                ? entry.upstream_payload_preview
                : null,
        retryable:
            typeof entry?.retryable === "boolean"
                ? entry.retryable
                : null,
    }));
    const routingDiagnostics = (ctx as any)?.routingDiagnostics ?? null;
    const providerEnablement = (ctx as any)?.providerEnablementDiagnostics ?? null;
    const candidateBuild = (ctx as any)?.providerCandidateBuildDiagnostics ?? null;
    const providerFailureDiagnostics = classifyProviderFailureDiagnostics(attemptErrors);
    const geographicAvailabilityStage = Array.isArray(routingDiagnostics?.filterStages)
        ? routingDiagnostics.filterStages.find((stage: any) =>
            stage?.stage === "geographic_availability_gate" &&
            Number(stage?.beforeCount ?? 0) > 0 &&
            Number(stage?.afterCount ?? 0) === 0
        )
        : null;
    // Regional gateways (eu./us.api) and residency hints only allow providers that process
    // data in the required region. When none remains, nothing was attempted: this is a
    // property of the model and region, not a provider failure.
    const residencyStage = attemptErrors.length === 0 && Array.isArray(routingDiagnostics?.filterStages)
        ? routingDiagnostics.filterStages.find((stage: any) =>
            stage?.stage === "residency_gate" &&
            Number(stage?.beforeCount ?? 0) > 0 &&
            Number(stage?.afterCount ?? 0) === 0
        )
        : null;
	const allProviderCapacityLimited = attemptErrors.length > 0 && attemptErrors.every(
		(entry) => entry?.type === "provider_rate_limited",
	);
	if (allProviderCapacityLimited) {
		captureTimingSnapshot(ctx, timing);
		const retryAfter = attemptErrors
			.map((entry) => Number(entry?.upstream_rate_limit_headers?.["Retry-After"] ?? NaN))
			.filter((value) => Number.isFinite(value) && value > 0)
			.sort((a, b) => a - b)[0] ?? null;
		const response = err("provider_capacity_exhausted", {
			reason: "all_candidates_rate_limited",
			description: "All eligible providers are temporarily at capacity.",
			model: ctx.model,
			endpoint: ctx.endpoint,
			request_id: ctx.requestId,
			failed_providers: !isStealthRequest(ctx) && failedProviders.length ? failedProviders : null,
		});
		if (retryAfter != null) response.headers.set("Retry-After", String(retryAfter));
		return { ok: false, response };
	}
    if (attemptErrors.length === 0 && (ctx.endpoint === "audio.transcription" || ctx.endpoint === "ocr") &&
        routingDiagnostics?.filterStages?.some((stage: any) =>
            stage.stage === "capability_status_gate" && stage.afterCount === 0 &&
            stage.droppedProviders?.some((entry: any) => entry.reason === "file_id_not_supported"))) {
        captureTimingSnapshot(ctx, timing);
        return {
            ok: false,
            response: json({
                error: "unsupported_parameter",
                param: ctx.endpoint === "ocr" ? "document.file_id" : "file_id",
                message: ctx.endpoint === "ocr"
                    ? "No eligible OCR route accepts this file ID. Send a document URL or image."
                    : "No eligible transcription route accepts this file ID. Send an audio upload or file_url.",
                request_id: ctx.requestId,
            }, 400),
        };
    }
    if (geographicAvailabilityStage) {
        captureTimingSnapshot(ctx, timing);
        if (isStealthRequest(ctx)) {
            return {
                ok: false,
                response: json({
                    error: "model_region_unavailable",
                    status_code: 403,
                    error_origin: "gateway",
                    responsibility: "user",
                    retryable: false,
                    description: "This model is not available from the request's geographic location.",
                    action: "Use the model from a supported location or select another model.",
                    request_id: ctx.requestId,
                    model: ctx.model,
                    endpoint: ctx.endpoint,
                    request_country: ctx.meta?.edgeCountry ?? null,
                    request_subdivision: ctx.meta?.edgeRegionCode ?? null,
                }, 403),
            };
        }
        return {
            ok: false,
            response: err("model_region_unavailable", {
                reason: "all_routes_unavailable_in_request_country",
                description: "This model is not available from the request's geographic location.",
                model: ctx.model,
                endpoint: ctx.endpoint,
                request_id: ctx.requestId,
                request_country: ctx.meta?.edgeCountry ?? null,
                request_subdivision: ctx.meta?.edgeRegionCode ?? null,
                routing_diagnostics: routingDiagnostics,
            }),
        };
    }
    if (residencyStage) {
        captureTimingSnapshot(ctx, timing);
        // Report the constraints that actually removed routes, not every requested one.
        const requested = routingDiagnostics?.requestedRouting ?? {};
        const dropReasons = new Set<string>(
            (Array.isArray(residencyStage.droppedProviders) ? residencyStage.droppedProviders : [])
                .map((entry: any) => String(entry?.reason ?? "")),
        );
        const executionRegion = dropReasons.has("execution_region_mismatch") && typeof requested.requiredExecutionRegion === "string"
            ? requested.requiredExecutionRegion : null;
        const dataRegion = dropReasons.has("data_region_mismatch") && typeof requested.requiredDataRegion === "string"
            ? requested.requiredDataRegion : null;
        const zeroDataRetention = dropReasons.has("zero_data_retention_unsupported");
        const trustedExecution = dropReasons.has("trusted_execution_unsupported");
        const unmet = [
            executionRegion ? `processes requests in the ${executionRegion.toUpperCase()} region` : null,
            dataRegion ? `stores data in the ${dataRegion.toUpperCase()} region` : null,
            zeroDataRetention ? "offers zero data retention" : null,
            trustedExecution ? "runs requests in a trusted execution environment" : null,
        ].filter((part): part is string => part !== null);
        const onlyExecutionRegion = executionRegion !== null && unmet.length === 1;
        const onlyTrustedExecution = trustedExecution && unmet.length === 1;
        const description = unmet.length === 1
            ? `This model has no provider that ${unmet[0]}.`
            : unmet.length > 1
                ? `No provider for this model meets this request's residency requirements: one that ${unmet.join(", one that ")}.`
                : "This model has no provider that meets the request's data residency requirements.";
        const action = onlyExecutionRegion
            ? "Choose a model available in this region, or use https://api.phaseo.app for global routing."
            : onlyTrustedExecution
                ? "Choose a model with a trusted execution route (each route shows trusted_execution in /v1/models/{author}/{slug}/endpoints), or remove provider.require_trusted_execution."
                : "Relax the residency requirements or choose another model.";
        const unmetRequirements = {
            ...(executionRegion ? { execution_region: executionRegion } : {}),
            ...(dataRegion ? { data_region: dataRegion } : {}),
            ...(zeroDataRetention ? { zero_data_retention: true } : {}),
            ...(trustedExecution ? { trusted_execution: true } : {}),
        };
        // Trusted execution alone is not a residency problem, so it has its own code.
        // With other unmet requirements the residency error lists it beside them.
        const errorCode = onlyTrustedExecution ? "trusted_execution_unavailable" : "model_region_unavailable";
        if (isStealthRequest(ctx)) {
            return {
                ok: false,
                response: json({
                    error: errorCode,
                    status_code: 403,
                    error_origin: "gateway",
                    responsibility: "user",
                    retryable: false,
                    description,
                    action,
                    request_id: ctx.requestId,
                    model: ctx.model,
                    endpoint: ctx.endpoint,
                    unmet_requirements: unmetRequirements,
                }, 403),
            };
        }
        return {
            ok: false,
            response: err(errorCode, {
                reason: onlyExecutionRegion
                    ? "no_provider_in_required_region"
                    : onlyTrustedExecution
                        ? "no_trusted_execution_provider"
                        : "no_provider_meets_residency_requirements",
                description,
                action,
                model: ctx.model,
                endpoint: ctx.endpoint,
                request_id: ctx.requestId,
                unmet_requirements: unmetRequirements,
                routing_diagnostics: routingDiagnostics,
            }),
        };
    }
    const hasUpstreamPaymentRequired = failedStatuses.includes(402);
    const paymentRequiredProvider = hasUpstreamPaymentRequired
        ? (attemptErrors.find((entry) => Number(entry?.status ?? NaN) === 402)?.provider ?? null)
        : null;
    const paymentRequiredDescription = hasUpstreamPaymentRequired
        ? `Oops, we forgot to pay our provider bills${typeof paymentRequiredProvider === "string" ? ` (${paymentRequiredProvider})` : ""}. Please let us know on GitHub or Discord if you see this error.`
        : buildAllCandidatesFailedDescription({
            attemptErrors,
            failedProviders,
            failedStatuses,
            model: ctx.model,
            endpoint: ctx.endpoint,
        });

    captureTimingSnapshot(ctx, timing);
    if (isStealthRequest(ctx)) {
        const publicStatus = failedStatuses.length === 1 ? failedStatuses[0] : 502;
        const retryAfter = [...attemptErrors]
            .reverse()
            .map((entry) => entry?.upstream_rate_limit_headers?.["Retry-After"])
            .find((value): value is string => typeof value === "string") ?? null;
        const keySource = attemptErrors.some((entry) => entry?.key_source === "byok") ? "byok" : "gateway";
        const response = json(buildSafeStealthUpstreamError({
            status: publicStatus,
            failedStatuses,
            model: ctx.model,
            endpoint: ctx.endpoint,
            requestId: ctx.requestId,
            keySource,
            retryAfter,
        }), publicStatus);
        applyDownstreamRateLimitHeaders(response.headers, retryAfter ? { "Retry-After": retryAfter } : null);
        return {
            ok: false,
            response,
        };
    }
    // When every provider throttled the request the client gets the throttling
    // status (with the provider's Retry-After below), not a generic 502, so
    // SDKs back off instead of treating it as a gateway failure.
    const allRateLimited = !hasUpstreamPaymentRequired && everyAttemptRateLimited(attemptErrors);
    // When every provider rejected the request itself with the same 400, 413 or
    // 422 (malformed input, oversized payload), the client gets that status and
    // the provider's message, not a 502 that SDKs would retry. Mixed or 5xx
    // failures stay 502. 404 is left out: there it usually means the provider
    // does not serve the model, which is a routing problem, not the caller's.
    const rejectedStatus = hasUpstreamPaymentRequired ? null : sharedRequestRejectionStatus(attemptErrors);
    const res = err(hasUpstreamPaymentRequired ? "provider_payment_required" : "upstream_error", {
        reason: hasUpstreamPaymentRequired
            ? "upstream_provider_payment_required"
            : rejectedStatus != null
                ? "upstream_rejected_request"
                : "all_candidates_failed",
        description: rejectedStatus != null
            ? buildRejectedRequestDescription(attemptErrors, rejectedStatus, paymentRequiredDescription)
            : paymentRequiredDescription,
        model: ctx.model,
        endpoint: ctx.endpoint,
        request_id: ctx.requestId,
        attempt_count: attemptErrors.length || null,
        failed_providers: failedProviders.length ? failedProviders : null,
        failed_statuses: failedStatuses.length ? failedStatuses : null,
        failure_sample: failureSample.length ? failureSample : null,
        provider_payment_required_provider:
            typeof paymentRequiredProvider === "string" ? paymentRequiredProvider : null,
        provider_payment_required_support_notice: hasUpstreamPaymentRequired
            ? "Please let us know on GitHub or Discord if you see this error."
            : null,
        routing_diagnostics: routingDiagnostics,
        provider_enablement: providerEnablement,
        provider_candidate_diagnostics: candidateBuild,
        provider_failure_diagnostics: providerFailureDiagnostics,
    }, allRateLimited ? 429 : rejectedStatus ?? undefined);
	const finalRateLimitHeaders = [...attemptErrors]
		.reverse()
		.map((entry) => entry?.upstream_rate_limit_headers)
		.find((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object");
	applyDownstreamRateLimitHeaders(res.headers, finalRateLimitHeaders);

    return { ok: false, response: res };
}
