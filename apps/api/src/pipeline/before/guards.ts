import { DatabaseUnavailable } from "./databaseAvailability";
// lib/gateway/before/guards.ts
// Purpose: Before-stage helpers for auth, validation, and context building.
// Why: Keeps pre-execution logic centralized and consistent.
// How: Implements guard functions that return ok/response tuples.

import * as z from "zod";
import type { Endpoint, RequestBetaOptions, RequestLabel, RequestMeta } from "@core/types";
import { getEdgeMeta } from "@core/edge";
import { getBindings, getSupabaseAdmin } from "@/runtime/env";
import {
    isBodyOnlyTextSessionEndpoint,
    normalizeTextBodySessionId,
} from "@core/session-id";
import { err } from "./http";
import { withErrorObject } from "@core/error-object";
import { extractModel, formatZodErrors, buildProviderCandidatesWithDiagnostics } from "./utils";
import { fetchGatewayContext } from "./context";
import { describeRetiredModel, findRetiredModelNotice } from "./retiredModels";
import { generatePublicId } from "./genId";
import { requestIdFor } from "@/runtime/request-id";
import { isDebugAllowed } from "../debug";
import type { DebugOptions } from "@core/types";
import { authenticate, authenticateManagement, type AuthFailure } from "./auth";
import { readAttributionHeaders } from "../after/attribution";
import type { GateCheck, ProviderCandidateBuildDiagnostics } from "./types";
import { isFreePriceCard } from "../pricing/free";
import type { PriceCard } from "../pricing";
import { metadataTraceContext, parseW3cTraceContext, requestMetadata as readRequestMetadata } from "@observability/trace-context";
import { detectClientAttribution } from "./clientAttribution";
import { noteSpendLimitReached } from "../notifications/spend-limit-alerts";
import { hasConfiguredKeyLimits } from "./context.shared";
import { parsePresetReference } from "./presetReference";
import { enforcedSpendLimit, shadowSpendLimitOnce, startSpendLimitFootprint, type SpendLimitSlot } from "@core/spend-limits";
export { parseW3cTraceContext } from "@observability/trace-context";

const MIN_CREDIT_AMOUNT = 1.0;
const TRUTHY_VALUES = new Set(["1", "true", "yes"]);
const FORM_JSON_FIELDS = new Set(["provider", "config", "debug", "include", "timestamp_granularities", "chunking_strategy", "languages", "keywords", "context_bias", "input_reference", "models", "routing", "beta"]);
const FORM_BOOLEAN_FIELDS = new Set(["echo_upstream_request"]);
const FORM_FORCE_ARRAY_FIELDS = new Set(["include", "timestamp_granularities", "languages", "keywords", "context_bias", "known_speaker_names", "known_speaker_references", "models"]);
const DEFAULT_REQUEST_BODY_LIMIT_BYTES = 16 * 1024 * 1024;
const MULTIPART_REQUEST_BODY_LIMIT_BYTES = 32 * 1024 * 1024;
// Embedded Omni evidence can contain 24 MiB of decoded images/audio/video.
const DECISIONS_REQUEST_BODY_LIMIT_BYTES = 37 * 1024 * 1024;

class RequestBodyTooLargeError extends Error {}

function allowsNoCreditForFreeRequest(args: { model: string; context: any; providers: any[] }): boolean {
    const routableProviders = Array.isArray(args.providers)
        ? args.providers
            .filter((provider: any) => typeof provider?.providerId === "string")
        : [];
    if (!routableProviders.length) return false;

    const pricedCards = routableProviders
        .map((provider: any) => provider?.pricingCard as PriceCard | undefined)
        .filter((card): card is PriceCard => Boolean(card));
    if (pricedCards.length !== routableProviders.length) return false;
    if (!pricedCards.length) return false;

    return pricedCards.every((card) => isFreePriceCard(card));
}

/**
 * The wallet credit check every paid request passes: internal callers and invoice-billed
 * workspaces skip it, a request whose every route is free needs no credit, and anything else
 * needs the context's credit gate to pass. Server tools apply it to each model they call, so
 * a free main model cannot unlock paid model calls from an empty wallet.
 */
export function passesWalletCreditCheck(args: { model: string; context: any; providers: any[]; internal?: boolean }): boolean {
    return walletCanPay(args) || allowsNoCreditForFreeRequest(args);
}

/**
 * Whether the workspace can pay for paid work at all: internal callers, invoice billing, or a
 * passing credit gate. Paid managed tools (web search and fetch on Phaseo's keys) need this
 * even when the model is free.
 */
export function walletCanPay(args: { context: { credit?: { ok?: boolean } | null; teamSettings?: { billingMode?: unknown } | null } | null | undefined; internal?: boolean }): boolean {
    if (args.internal) return true;
    if (args.context?.credit?.ok) return true;
    const billingMode = String(args.context?.teamSettings?.billingMode ?? "wallet")
        .trim()
        .toLowerCase();
    return billingMode === "invoice";
}

function classifyProviderCandidateFailure(diagnostics: ProviderCandidateBuildDiagnostics): {
    errorType: "user" | "system";
    errorOrigin: "user" | "gateway";
    operationalKind: string;
    reason: string;
} {
    if (diagnostics.totalProviders <= 0) {
        return {
            errorType: "user",
            errorOrigin: "user",
            operationalKind: "invalid_model_slug",
            reason: "model_not_found_or_inactive",
        };
    }

    if (diagnostics.supportsEndpointCount <= 0) {
        return {
            errorType: "user",
            errorOrigin: "user",
            operationalKind: "unsupported_endpoint_for_model",
            reason: "unsupported_endpoint_for_model",
        };
    }

    return {
        errorType: "system",
        errorOrigin: "gateway",
        operationalKind: "gateway_provider_availability_gap",
        reason:
            diagnostics.candidateCount <= 0
                ? "provider_candidates_unavailable"
                : "provider_candidate_selection_failed",
    };
}

const NANOS_PER_USD = 1_000_000_000;

/**
 * Cost limits and usage are stored in nanos (1e-9 USD). Formats them as US
 * dollars: two decimals from $1 up, and below $1 up to three significant
 * digits so tiny amounts stay readable (11,660,720 nanos is "$0.0117").
 */
export function formatUsdFromNanos(nanos: number): string {
	const dollars = nanos / NANOS_PER_USD;
	const magnitude = Math.abs(dollars);
	const maximumFractionDigits = magnitude >= 1 || magnitude === 0
		? 2
		: Math.min(9, Math.max(2, Math.ceil(-Math.log10(magnitude)) + 2));
	return dollars.toLocaleString("en-US", {
		style: "currency",
		currency: "USD",
		minimumFractionDigits: 2,
		maximumFractionDigits,
	});
}

function describeKeyLimitExceeded(args: {
	reason: string | null;
	limitWindow?: "daily" | "weekly" | "monthly" | "lifetime" | null;
	limitMetric?: "requests" | "cost" | "soft_blocked" | null;
	currentValue?: number | null;
	limitValue?: number | null;
	departmentName?: string | null;
	guardrailName?: string | null;
	guardrailCounting?: "shared" | "each_key" | null;
}): string {
	if (args.limitMetric === "soft_blocked") {
		return "This API key is currently soft-blocked and cannot send requests.";
	}

	const windowLabel =
		args.limitWindow === "daily"
			? "daily"
			: args.limitWindow === "weekly"
				? "weekly"
				: args.limitWindow === "monthly"
					? "monthly"
					: args.limitWindow === "lifetime"
						? "lifetime"
					: "configured";
	const department = args.reason?.startsWith("department_");
	const departmentName = args.departmentName?.trim();
	if (args.reason?.startsWith("guardrail_")) {
		// "The Contractors guardrail's daily spend limit has been reached ($11.00 of $10.00)."
		const name = args.guardrailName?.trim();
		const owner = name ? `the ${name} guardrail` : "a spend guardrail";
		const usage = typeof args.currentValue === "number" && Number.isFinite(args.currentValue) &&
			typeof args.limitValue === "number" && Number.isFinite(args.limitValue) && args.limitValue > 0
			? ` (${formatUsdFromNanos(args.currentValue)} of ${formatUsdFromNanos(args.limitValue)})`
			: "";
		return args.guardrailCounting === "each_key"
			? `This API key has reached its ${windowLabel} spend limit from ${owner}${usage}.`
			: `${owner.charAt(0).toUpperCase()}${owner.slice(1)}'s ${windowLabel} spend limit has been reached${usage}.`;
	}
	// "The Engineering department has reached its daily budget ($11.00 of $10.00)."
	const subject = department
		? departmentName ? `The ${departmentName} department` : "This API key's department"
		: `This ${args.reason?.startsWith("workspace_") ? "workspace" : "API key"}`;
	const metricLabel = department
		? "budget"
		: args.limitMetric === "cost"
			? "spend limit"
			: args.limitMetric === "requests"
				? "request limit"
				: "limit";

	if (
		typeof args.currentValue === "number" &&
		Number.isFinite(args.currentValue) &&
		typeof args.limitValue === "number" &&
		Number.isFinite(args.limitValue) &&
		args.limitValue > 0
	) {
		const usage = args.limitMetric === "cost"
			? `${formatUsdFromNanos(args.currentValue)} of ${formatUsdFromNanos(args.limitValue)}`
			: `${args.currentValue}/${args.limitValue}`;
		return `${subject} has reached its ${windowLabel} ${metricLabel} (${usage}).`;
	}

	return `${subject} has reached its ${windowLabel} ${metricLabel}.`;
}

/**
 * The 429 for a used-up key limit, department budget or workspace budget, from the legacy
 * request-context check or the spend-limit coordinator (same shape). Alerts the workspace in the
 * background; never waits or throws for that.
 */
function keyLimitExceededResponse(gate: GateCheck, args: { workspaceId: string; apiKeyId: string; requestId: string }): Response {
	noteSpendLimitReached({ workspaceId: args.workspaceId, keyId: args.apiKeyId, reason: gate.reason });
	const response = err("key_limit_exceeded", {
		reason: gate.reason ?? "key_limit_exceeded",
		reset_at: gate.resetAt,
		now: gate.now ?? null,
		limit_window: gate.limitWindow ?? null,
		limit_metric: gate.limitMetric ?? null,
		current_value: gate.currentValue ?? null,
		limit_value: gate.limitValue ?? null,
		...(gate.departmentId ? { department_id: gate.departmentId, department_name: gate.departmentName ?? null } : {}),
		...(gate.guardrailId ? { guardrail_id: gate.guardrailId, guardrail_name: gate.guardrailName ?? null } : {}),
		buckets: gate.buckets ?? null,
		budgets: gate.budgets ?? null,
		description: describeKeyLimitExceeded({
			reason: gate.reason ?? null,
			limitWindow: gate.limitWindow ?? null,
			limitMetric: gate.limitMetric ?? null,
			currentValue: gate.currentValue ?? null,
			limitValue: gate.limitValue ?? null,
			departmentName: gate.departmentName ?? null,
			guardrailName: gate.guardrailName ?? null,
			guardrailCounting: gate.guardrailCounting ?? null,
		}),
		request_id: args.requestId,
		workspace_id: args.workspaceId,
	});
	const retryAfter = keyLimitRetryAfterSeconds(gate.resetAt, gate.now);
	if (retryAfter != null) response.headers.set("Retry-After", String(retryAfter));
	return response;
}

export const WORKSPACE_RESTRICTED_REASON = "workspace_restricted";

const CONTEXT_UNAVAILABLE_RETRY_AFTER_SECONDS = 2;

// Postgres and PostgREST messages for a database that is busy rather than broken:
// statement or lock timeouts (57014, 55P03) and exhausted connections (53300).
const TRANSIENT_DATABASE_ERROR = /statement timeout|lock timeout|\b(?:57014|55P03|53300)\b|too many (?:connections|clients)|remaining connection slots/i;

/** True when a context-loading failure is a busy database, which a retry can fix. */
export function isTransientDatabaseError(error: unknown): boolean {
    for (let current = error, depth = 0; current != null && depth < 4; depth += 1) {
        if (current instanceof DatabaseUnavailable) return true;
        if (typeof current === "string") return TRANSIENT_DATABASE_ERROR.test(current);
        if (typeof current !== "object") return false;
        const { message, code, cause } = current as { message?: unknown; code?: unknown; cause?: unknown };
        if (typeof message === "string" && TRANSIENT_DATABASE_ERROR.test(message)) return true;
        if (typeof code === "string" && TRANSIENT_DATABASE_ERROR.test(code)) return true;
        current = cause;
    }
    return false;
}

/** The 403 every request from a restricted workspace gets, whichever endpoint or model it asks for. */
export function workspaceRestrictedResponse(args: { workspaceId: string; requestId: string }): Response {
	return err("workspace_restricted", {
		reason: WORKSPACE_RESTRICTED_REASON,
		request_id: args.requestId,
		workspace_id: args.workspaceId,
	});
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isMutatingMethod(method: string): boolean {
	return MUTATING_METHODS.has(method.toUpperCase());
}

/**
 * Restricted mode is a denylist: a restricted workspace keeps every control-plane read and write
 * (keys, management keys, BYOK, settings, presets, deletions, ...) except the ones below, which
 * either bring money in or make Phaseo send requests or email somewhere the account chooses.
 * Inference is refused separately, by the gateway context (guardContext). Matched on method plus
 * the path under /v1 (the control routes mount at the root of /v1). A named `workspace` group
 * names a workspace in the path, which is checked as well as the caller's own.
 */
const RESTRICTED_BLOCKED_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
	// Money in: agent and CLI top-ups.
	{ method: "POST", path: /^\/credits\/topups$/ },
	// Growing the team: invites email whoever the account picks, approving a join request adds them.
	{ method: "POST", path: /^\/workspaces\/(?<workspace>[^/]+)\/invites$/ },
	{ method: "POST", path: /^\/workspaces\/(?<workspace>[^/]+)\/join-requests\/[^/]+\/approve$/ },
	// Bulk member add approves pending join requests too (management_decide_workspace_join_request).
	{ method: "POST", path: /^\/workspaces\/(?<workspace>[^/]+)\/members\/add$/ },
	// OAuth clients put the account's name and redirect URLs on Phaseo's consent screen.
	{ method: "POST", path: /^\/oauth-clients$/ },
	{ method: "PATCH", path: /^\/oauth-clients\/[^/]+$/ },
	// Webhook endpoints, observability (broadcast) destinations and notification destinations send
	// requests or email to a target the account chooses; so do their test and sample sends.
	{ method: "POST", path: /^\/webhook-endpoints$/ },
	{ method: "PATCH", path: /^\/webhook-endpoints\/[^/]+$/ },
	{ method: "POST", path: /^\/webhook-endpoints\/[^/]+\/test$/ },
	{ method: "POST", path: /^\/observability\/destinations(?:\/test|\/[^/]+\/(?:test|sample))?$/ },
	{ method: "PATCH", path: /^\/observability\/destinations\/[^/]+$/ },
	{ method: "POST", path: /^\/notifications\/destinations(?:\/test|\/[^/]+\/test)?$/ },
	{ method: "POST", path: /^\/spend-rules\/[^/]+\/test$/ },
];

/**
 * The workspaces to check when a request is one restricted mode refuses (the caller's own plus any
 * named in the path); null for everything a restricted workspace may still do.
 */
export function restrictedBlockedRequestWorkspaces(method: string, url: string): { pathWorkspaceId: string | null } | null {
	if (!isMutatingMethod(method)) return null;
	let pathname: string;
	try {
		pathname = new URL(url).pathname;
	} catch {
		return null;
	}
	const path = pathname.replace(/\/+$/, "").replace(/^\/v1(?=\/)/, "").replace(/^\/control(?=\/)/, "");
	const upper = method.toUpperCase();
	for (const route of RESTRICTED_BLOCKED_ROUTES) {
		if (route.method !== upper) continue;
		const match = route.path.exec(path);
		if (match) return { pathWorkspaceId: match.groups?.workspace ? decodeURIComponent(match.groups.workspace) : null };
	}
	return null;
}

/** A failed restriction lookup on a refused action: temporary, so the caller retries rather than giving up. */
export function workspaceRestrictionUnavailableResponse(args: { workspaceId: string; requestId: string }): Response {
	const status = 503;
	const body = withErrorObject({
		error: "workspace_status_unavailable",
		message: "Could not confirm this workspace's status, so the change was not made. Retry shortly.",
		retryable: true,
		request_id: args.requestId,
		workspace_id: args.workspaceId,
	}, status, { retryAfter: "1" });
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "1" },
	});
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 403 workspace_restricted when any of the workspaces is restricted, a retryable 503 when the lookup
 * fails (fail closed: only actions restricted mode refuses call this), else null.
 */
export async function refuseRestrictedWorkspaces(args: { workspaceIds: string[]; requestId: string }): Promise<Response | null> {
	const workspaceIds = [...new Set(args.workspaceIds.filter(Boolean))];
	if (!workspaceIds.length) return null;
	const primary = workspaceIds[0]!;
	// Path identifiers may be slugs (the workspace routes accept either); workspaces.id is a uuid column,
	// so slugs are looked up by slug rather than breaking the id filter.
	const ids = workspaceIds.filter((value) => UUID_PATTERN.test(value));
	const slugs = workspaceIds.filter((value) => !UUID_PATTERN.test(value)).map((value) => value.trim().toLowerCase());
	try {
		const admin = getSupabaseAdmin();
		const lookups = await Promise.all([
			ids.length ? admin.from("workspaces").select("id,restricted_at").in("id", ids) : Promise.resolve({ data: [], error: null }),
			slugs.length ? admin.from("workspaces").select("id,restricted_at").in("slug", slugs) : Promise.resolve({ data: [], error: null }),
		]);
		const failed = lookups.find((lookup) => lookup.error);
		if (failed?.error) {
			console.warn("workspace_restriction_lookup_failed", { workspaceIds, error: failed.error.message });
			return workspaceRestrictionUnavailableResponse({ workspaceId: primary, requestId: args.requestId });
		}
		const data = lookups.flatMap((lookup) => (lookup.data ?? []) as Array<{ id?: string; restricted_at?: string | null }>);
		const restricted = data.find((row) => row.restricted_at);
		return restricted ? workspaceRestrictedResponse({ workspaceId: String(restricted.id ?? primary), requestId: args.requestId }) : null;
	} catch (error) {
		console.warn("workspace_restriction_lookup_failed", { workspaceIds, error: String(error) });
		return workspaceRestrictionUnavailableResponse({ workspaceId: primary, requestId: args.requestId });
	}
}

/**
 * Control-plane requests restricted mode refuses (RESTRICTED_BLOCKED_ROUTES) get the same 403
 * workspace_restricted as the workspace's gateway requests. Everything else returns null without
 * a lookup, so allowed actions never depend on it.
 */
export async function guardWorkspaceNotRestricted(args: { method: string; url?: string; workspaceId: string; requestId: string }): Promise<Response | null> {
	if (!args.url) return null;
	const blocked = restrictedBlockedRequestWorkspaces(args.method, args.url);
	if (!blocked) return null;
	return refuseRestrictedWorkspaces({ workspaceIds: [args.workspaceId, blocked.pathWorkspaceId ?? ""], requestId: args.requestId });
}

/** Seconds until a key cap or workspace budget window resets, for Retry-After; null when it never resets. */
export function keyLimitRetryAfterSeconds(resetAt: string | null | undefined, now?: string | null): number | null {
	const resetMs = resetAt ? Date.parse(resetAt) : NaN;
	if (!Number.isFinite(resetMs)) return null;
	const parsedNow = now ? Date.parse(now) : NaN;
	const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
	return Math.max(1, Math.ceil((resetMs - nowMs) / 1000));
}

function normalizeFormKey(key: string): { key: string; array: boolean } {
    if (/\[\]$/.test(key)) {
        return { key: key.slice(0, -2), array: true };
    }
    const indexed = key.match(/^(.*)\[(\d+)\]$/);
    if (indexed) {
        return { key: indexed[1], array: true };
    }
    return { key, array: false };
}

function toTrimmedString(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeBoundedString(value: unknown, maxLength: number): string | null {
    const trimmed = toTrimmedString(value);
    if (!trimmed) return null;
    return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function normalizeTraceObject(value: unknown, maxBytes = 16_384): Record<string, unknown> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const obj = value as Record<string, unknown>;
    const entries = Object.entries(obj).filter(([key]) => key.trim().length > 0);
    if (entries.length === 0) return null;

    const out: Record<string, unknown> = {};
    for (const [rawKey, rawValue] of entries) {
        const key = rawKey.trim().slice(0, 128);
        if (!key) continue;
        out[key] = rawValue;
    }
    if (Object.keys(out).length === 0) return null;

    try {
        const encoded = JSON.stringify(out);
        if (!encoded) return null;
        if (encoded.length <= maxBytes) return out;
        return {
            _truncated: true,
            _original_size_bytes: encoded.length,
        };
    } catch {
        return {
            _invalid_trace_payload: true,
        };
    }
}

function maybeParseJsonFormValue(key: string, value: string): unknown {
    if (!FORM_JSON_FIELDS.has(key)) return value;
    const trimmed = value.trim();
    if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return value;
    try {
        return JSON.parse(trimmed);
    } catch {
        return value;
    }
}

function maybeParseBooleanFormValue(key: string, value: unknown): unknown {
    if (!FORM_BOOLEAN_FIELDS.has(key) || typeof value !== "string") return value;
    const trimmed = value.trim();
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    return value;
}

function appendFormField(output: Record<string, unknown>, key: string, value: FormDataEntryValue): void {
    const { key: normalizedKey, array } = normalizeFormKey(key);
    const forceArray = array || FORM_FORCE_ARRAY_FIELDS.has(normalizedKey);
    const parsedValue = typeof value === "string"
        ? maybeParseBooleanFormValue(normalizedKey, maybeParseJsonFormValue(normalizedKey, value))
        : value;
    if (!forceArray && !(normalizedKey in output)) {
        output[normalizedKey] = parsedValue;
        return;
    }
    const current = output[normalizedKey];
    if (forceArray && current === undefined) {
        output[normalizedKey] = Array.isArray(parsedValue) ? [...parsedValue] : [parsedValue];
        return;
    }
    if (Array.isArray(current)) {
        if (Array.isArray(parsedValue)) {
            current.push(...parsedValue);
        } else {
            current.push(parsedValue);
        }
        return;
    }
    output[normalizedKey] = current === undefined ? [parsedValue] : [current, parsedValue];
}

async function readBoundedRequestBody(req: Request, maxBytes: number): Promise<Uint8Array> {
    const contentLength = Number(req.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new RequestBodyTooLargeError("request_body_too_large");
    }

    if (!req.body) return new Uint8Array();
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                try {
                    await reader.cancel("request_body_too_large");
                } catch {
                    // The stream may already be closed. The size guard still applies.
                }
                throw new RequestBodyTooLargeError("request_body_too_large");
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const body = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return body;
}

async function parseFormBody(req: Request, bodyBytes: Uint8Array): Promise<Record<string, unknown>> {
    const form = await new Response(bodyBytes.slice().buffer as ArrayBuffer, {
        headers: { "content-type": req.headers.get("content-type") ?? "" },
    }).formData();
    const output: Record<string, unknown> = {};
    for (const [key, value] of form.entries()) {
        appendFormField(output, key, value);
    }
    return output;
}

export function normalizeReturnFlag(value: unknown): boolean {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
        return TRUTHY_VALUES.has(value.toLowerCase());
    }
    return false;
}

export type GuardOk<T> = { ok: true; value: T };
/** `unservedModel` is set when no provider serves the requested model at all. */
export type GuardErr = { ok: false; response: Response; unservedModel?: string };
export type GuardResult<T> = GuardOk<T> | GuardErr;

type GuardAuthOptions = {
    useKvCache?: boolean;
    allowOAuthJwt?: boolean;
};

export async function guardAuth(req: Request, options: GuardAuthOptions = {}): Promise<GuardResult<{
    requestId: string;
    workspaceId: string;
    apiKeyId: string;
    apiKeyRef: string | null;
    apiKeyKid: string | null;
    userId?: string | null;
    internal?: boolean;
    authMethod?: "api_key" | "oauth";
    oauthClientId?: string | null;
    oauthAccessToken?: boolean;
    oauthScopes?: string[];
    oauthResource?: string | null;
    scopes?: string[];
}>> {
    const requestId = requestIdFor(req);
    const auth = await authenticate(req, {
        useKvCache: options.useKvCache,
        allowOAuthJwt: options.allowOAuthJwt,
    });
    if (!auth.ok) {
        const { reason, message } = auth as AuthFailure;
        if (reason === "db_unavailable") {
            const response = err("service_unavailable", { reason: "authentication_unavailable", retryable: true, request_id: requestId });
            response.headers.set("Retry-After", String(CONTEXT_UNAVAILABLE_RETRY_AFTER_SECONDS));
            return { ok: false, response };
        }
        return { ok: false, response: err("unauthorised", { reason, ...(message ? { message } : {}), request_id: requestId }) };
    }
    return {
        ok: true,
        value: {
            requestId,
            workspaceId: auth.workspaceId,
            apiKeyId: auth.apiKeyId,
            apiKeyRef: auth.apiKeyRef,
            apiKeyKid: auth.apiKeyKid,
            userId: auth.userId ?? null,
            internal: auth.internal,
            authMethod: auth.authMethod ?? "api_key",
            oauthClientId: auth.oauthClientId ?? null,
            oauthAccessToken: auth.oauthAccessToken === true,
            oauthScopes: auth.oauthScopes ?? [],
            oauthResource: auth.oauthResource ?? null,
            scopes: auth.scopes ?? [],
        },
    };
}

export async function guardManagementAuth(req: Request, options: GuardAuthOptions = {}): Promise<GuardResult<{
    requestId: string;
    workspaceId: string;
    apiKeyId: string;
    apiKeyRef: string | null;
    apiKeyKid: string | null;
    userId?: string | null;
    internal?: boolean;
    authMethod?: "api_key" | "oauth";
    oauthClientId?: string | null;
    oauthScopes?: string[];
    oauthResource?: string | null;
    scopes?: string[];
}>> {
    const requestId = requestIdFor(req);
    const auth = await authenticateManagement(req, { useKvCache: options.useKvCache });
    if (!auth.ok) {
        const { reason, message } = auth as AuthFailure;
        return { ok: false, response: err("unauthorised", { reason, ...(message ? { message } : {}), request_id: requestId }) };
    }
    // Restricted mode: the control routes that bring money in or send requests or email somewhere
    // the account chooses refuse a restricted workspace; everything else goes ahead.
    if (!auth.internal) {
        const restricted = await guardWorkspaceNotRestricted({ method: req.method, url: req.url, workspaceId: auth.workspaceId, requestId });
        if (restricted) return { ok: false, response: restricted };
    }
    return {
        ok: true,
        value: {
            requestId,
            workspaceId: auth.workspaceId,
            apiKeyId: auth.apiKeyId,
            apiKeyRef: auth.apiKeyRef,
            apiKeyKid: auth.apiKeyKid,
            userId: auth.userId ?? null,
            internal: auth.internal,
            authMethod: auth.authMethod ?? "api_key",
            oauthClientId: auth.oauthClientId ?? null,
            oauthScopes: auth.oauthScopes ?? [],
            oauthResource: auth.oauthResource ?? null,
            scopes: auth.scopes ?? [],
        },
    };
}

export async function guardJson(
    req: Request,
    workspaceId: string,
    requestId: string,
    options: { endpoint?: Endpoint; maxBytes?: number } = {},
): Promise<GuardResult<any>> {
    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    const maxBytes = options.maxBytes ?? (
        contentType.includes("multipart/form-data")
            ? MULTIPART_REQUEST_BODY_LIMIT_BYTES
            : options.endpoint === "extractions" ? 16 * 1024 * 1024
            : options.endpoint === "decisions"
                ? DECISIONS_REQUEST_BODY_LIMIT_BYTES
                : DEFAULT_REQUEST_BODY_LIMIT_BYTES
    );
    try {
        const bodyBytes = await readBoundedRequestBody(req, maxBytes);
        if (contentType.includes("multipart/form-data") || contentType.includes("application/x-www-form-urlencoded")) {
            const body = await parseFormBody(req, bodyBytes);
            return { ok: true, value: body };
        }
        const body = JSON.parse(new TextDecoder().decode(bodyBytes));
        return { ok: true, value: body };
    } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
            return {
                ok: false,
                response: err("payload_too_large", {
                    request_id: requestId,
                    workspace_id: workspaceId,
                    max_bytes: maxBytes,
                    endpoint: options.endpoint ?? null,
                }),
            };
        }
        return { ok: false, response: err("invalid_json", { request_id: requestId, workspace_id: workspaceId }) };
    }
}

export function guardZod(schema: z.ZodTypeAny | null, rawBody: any, workspaceId: string, requestId: string): GuardResult<any> {
    if (!schema) return { ok: true, value: rawBody };
    const result = schema.safeParse(rawBody);
    if (!result.success) {
        return {
            ok: false,
            response: err("validation_error", {
                details: formatZodErrors(result.error),
                request_id: requestId,
                workspace_id: workspaceId,
            }),
        };
    }
    return { ok: true, value: result.data };
}

export function guardModel(body: any, workspaceId: string, requestId: string): GuardResult<{ body: any; model: string; stream: boolean }> {
    const model = extractModel(body);
    if (!model) {
        return { ok: false, response: err("model_required", { request_id: requestId, workspace_id: workspaceId }) };
    }
    const stream = Boolean((body as any)?.stream);
    return { ok: true, value: { body, model, stream } };
}

export async function guardContext(args: {
    workspaceId: string;
    apiKeyId: string;
    endpoint: Endpoint;
    capability: string;
    model: string;
    requestId: string;
    internal?: boolean;
    /**
     * Compare the key-limit decision with the spend-limit coordinator (shadow mode). Only callers
     * whose successes reach handleSuccessAudit, which records their spend, opt in; batch and
     * realtime do not. OAuth requests carry a client ID in apiKeyId and must not opt in.
     */
    shadowSpendLimit?: boolean;
    /**
     * The request's spend-limit slot (enforce mode). Given under the same conditions as
     * shadowSpendLimit; without it the legacy key-limit check decides alone.
     */
    spendLimit?: SpendLimitSlot | null;
    testingMode?: boolean;
    internalOnly?: boolean;
    disableCache?: boolean;
    onCreditCacheWrite?: (write: Promise<void>) => void;
}): Promise<GuardResult<{ context: any; providers: any[]; resolvedModel?: string | null; candidateDiagnostics: ProviderCandidateBuildDiagnostics }>> {
    try {
        // Enforce mode: read whether any spend limit can apply to this key while the context loads.
        const spendLimitFootprint = startSpendLimitFootprint({
            workspaceId: args.workspaceId,
            keyId: args.apiKeyId,
            internal: args.internal,
            slot: args.spendLimit,
        });
        const context = await fetchGatewayContext({
            workspaceId: args.workspaceId,
            model: args.model,
            endpoint: args.capability,
            apiKeyId: args.apiKeyId,
            includeTestingMode: args.testingMode,
            internalOnly: args.internalOnly,
            disableCache: args.disableCache,
            onCreditCacheWrite: args.onCreditCacheWrite,
        });

        // A restricted workspace (public.workspaces.restricted_at) is refused before any limit,
        // credit or routing check, free models included.
        if (!context.key.ok && context.key.reason === WORKSPACE_RESTRICTED_REASON) {
            return { ok: false, response: workspaceRestrictedResponse(args) };
        }
        if (!context.key.ok) {
            return {
                ok: false,
                response: err("unauthorised", {
                    reason: context.key.reason ?? "key_invalid",
                    request_id: args.requestId,
                    workspace_id: args.workspaceId,
                }),
            };
        }

        if (args.shadowSpendLimit && !args.internal && (!context.keyLimit.ok || hasConfiguredKeyLimits(context.keyLimit))) {
            // Shadow mode only: compares the spend-limit coordinator with this check, in the background.
            shadowSpendLimitOnce({ workspaceId: args.workspaceId, keyId: args.apiKeyId, requestId: args.requestId }, context.keyLimit);
        }

        // Enforce mode only: the spend-limit coordinator (key caps, department and workspace
        // budgets), decided once per request however many candidate models are checked. Skipped
        // when this context and the footprint both show nothing it could enforce.
        const enforced = enforcedSpendLimit({
            workspaceId: args.workspaceId,
            keyId: args.apiKeyId,
            requestId: args.requestId,
            internal: args.internal,
            slot: args.spendLimit,
            footprint: spendLimitFootprint,
            keyLimit: context.keyLimit,
        });
        const spendLimitStartedAt = performance.now();
        const decision = enforced ? await enforced : null;
        if (enforced && context.contextTelemetry) {
            context.contextTelemetry.spendPath = decision?.outcome === "unavailable"
                ? (decision.error === "spend_limit_timeout" ? "timeout" : "unavailable")
                : decision?.source;
            context.contextTelemetry.spendLimitMs = Math.round((performance.now() - spendLimitStartedAt) * 1000) / 1000;
        }
        if (decision?.outcome === "denied") {
            return { ok: false, response: keyLimitExceededResponse(decision.keyLimit, args) };
        }

        // An allowed coordinator decision is authoritative; an unavailable one falls back to this check.
        if (!args.internal && !context.keyLimit.ok && decision?.outcome !== "allowed") {
            return { ok: false, response: keyLimitExceededResponse(context.keyLimit, args) };
        }

        const { candidates: providers, diagnostics: candidateDiagnostics } = buildProviderCandidatesWithDiagnostics(context);
        if (!providers.length) {
            const classification = classifyProviderCandidateFailure(candidateDiagnostics);
            const unservedModel = candidateDiagnostics.totalProviders <= 0
                ? context.resolvedModel ?? args.model
                : undefined;
            const retired = unservedModel ? await findRetiredModelNotice(unservedModel) : null;
            if (retired) {
                return {
                    ok: false,
                    unservedModel,
                    response: err("model_retired", {
                        reason: "model_retired_without_providers",
                        error_operational_kind: "retired_model",
                        description: describeRetiredModel(retired),
                        model: args.model,
                        retired_at: retired.retiredAt,
                        replacement_model: retired.replacementModel,
                        endpoint: args.endpoint,
                        request_id: args.requestId,
                        workspace_id: args.workspaceId,
                    }),
                };
            }
            return {
                ok: false,
                unservedModel,
                response: err("unsupported_model_or_endpoint", {
                    reason: classification.reason,
                    error_type: classification.errorType,
                    error_origin: classification.errorOrigin,
                    error_operational_kind: classification.operationalKind,
                    model: args.model,
                    endpoint: args.endpoint,
                    request_id: args.requestId,
                    workspace_id: args.workspaceId,
                    provider_candidate_diagnostics: candidateDiagnostics,
                }),
            };
        }

        if (!passesWalletCreditCheck({ model: args.model, context, providers, internal: args.internal })) {
            return {
                ok: false,
                response: err("insufficient_funds", {
                    reason: context.credit.reason ?? "credit_check_failed",
                    min_usd: MIN_CREDIT_AMOUNT,
                    request_id: args.requestId,
                    workspace_id: args.workspaceId,
                }),
            };
        }

        return {
            ok: true,
            value: {
                context,
                providers,
                resolvedModel: context.resolvedModel,
                candidateDiagnostics,
            },
        };
    } catch (e) {
        // A missing or unusable preset is the caller's mistake (often a typo in
        // the @reference), not a gateway failure.
        const message = e instanceof Error ? e.message : String(e);
        const presetReference = parsePresetReference(args.model);
        if (presetReference?.ref != null && message.includes("preset_version_not_found")) {
            return {
                ok: false,
                response: err("not_found", {
                    reason: "preset_version_not_found",
                    description: `Preset "${presetReference.base}" has no published version or label "${presetReference.ref}", or this key cannot use it`,
                    request_id: args.requestId,
                    workspace_id: args.workspaceId,
                }),
            };
        }
        if (presetReference && message.includes("preset_ambiguous")) {
            return {
                ok: false,
                response: err("validation_error", {
                    reason: "preset_ambiguous",
                    description: `Preset "${args.model}" matches more than one preset whose slugs differ only in case. Rename one of them in the dashboard so their slugs differ.`,
                    request_id: args.requestId,
                    workspace_id: args.workspaceId,
                }),
            };
        }
        if (presetReference && (message.includes("preset_not_found") || message.includes("preset_no_model"))) {
            const missing = message.includes("preset_not_found");
            return {
                ok: false,
                response: err(missing ? "not_found" : "validation_error", {
                    reason: missing ? "preset_not_found" : "preset_no_model",
                    description: missing
                        ? `Preset "${args.model}" was not found, or this key cannot use it`
                        : `Preset "${args.model}" has no model configured`,
                    request_id: args.requestId,
                    workspace_id: args.workspaceId,
                }),
            };
        }
        if (isTransientDatabaseError(e)) {
            // A database timeout under load is temporary and nothing has run yet, so tell the
            // client to retry rather than report a gateway fault.
            console.warn("[guardContext] gateway_context_unavailable", message);
            const response = err("service_unavailable", {
                reason: "gateway_context_unavailable",
                retryable: true,
                request_id: args.requestId,
                workspace_id: args.workspaceId,
            });
            response.headers.set("Retry-After", String(CONTEXT_UNAVAILABLE_RETRY_AFTER_SECONDS));
            return { ok: false, response };
        }
        console.error("[guardContext] gateway_context_failed", e);
        return {
            ok: false,
            response: err("gateway_error", {
                reason: "gateway_context_failed",
                request_id: args.requestId,
                workspace_id: args.workspaceId,
            }),
        };
    }
}

export function makeMeta(input: {
    endpoint: Endpoint;
    apiKeyId: string;
    apiKeyRef: string | null;
    apiKeyKid: string | null;
    requestId: string;
    stream: boolean;
    req: Request;
    rawBody?: Record<string, unknown> | null;
    authMethod?: "api_key" | "oauth";
    oauthClientId?: string | null;
    oauthUserId?: string | null;
    returnMeta?: boolean;
    returnRoutingDiagnostics?: boolean;
    debug?: DebugOptions;
    providerCapabilitiesBeta?: boolean;
    beta?: RequestBetaOptions;
    contextMissReason?: string;
    spendPath?: string;
    beforeContextMs?: number | null;
    beforeContextCacheStatus?: "hit" | "miss" | "bypass" | "credit_refresh" | "model_miss" | null;
    beforeContextKeyVersionMs?: number | null;
    beforeContextCacheReadMs?: number | null;
    beforeContextCreditRefreshMs?: number | null;
    beforeContextRpcMs?: number | null;
    beforeContextEnrichMs?: number | null;
    beforeContextCacheWriteMs?: number | null;
    beforeContextFallbackRemap?: boolean | null;
    startedAtMs?: number;
    labels?: RequestLabel[];
}): RequestMeta {
    const { referer, appTitle, appId, appName, appCategories, sessionId: sessionIdHeader, userId: userIdHeader } = readAttributionHeaders(input.req);
    const rawBody = (input.rawBody && typeof input.rawBody === "object")
        ? input.rawBody
        : {};
    const requestUserId = normalizeBoundedString(
        rawBody?.user ??
        rawBody?.user_id ??
        userIdHeader,
        128,
    );
    const sessionId = isBodyOnlyTextSessionEndpoint(input.endpoint)
        ? normalizeTextBodySessionId(rawBody?.session_id)
        : normalizeBoundedString(
            rawBody?.session_id ??
            rawBody?.sessionId ??
            sessionIdHeader,
            128,
        );
    const trace = normalizeTraceObject(rawBody?.trace);
    const requestMetadata = readRequestMetadata(rawBody?.metadata);
    const otelTraceContext = parseW3cTraceContext(
        input.req.headers.get("traceparent"),
        input.req.headers.get("tracestate"),
    ) ?? metadataTraceContext(requestMetadata);
    const nodeEnv = String(getBindings().NODE_ENV ?? "").trim().toLowerCase();
    const testId = nodeEnv === "test"
        ? normalizeBoundedString(input.req.headers.get("x-test-id"), 128)
        : null;
    const debugHeader = input.req.headers.get("x-gateway-debug") ?? input.req.headers.get("x-phaseo-debug");
    const debugEnabled = (normalizeReturnFlag(debugHeader) || Boolean(input.debug?.enabled)) && isDebugAllowed();
    const userAgent = input.req.headers.get("user-agent");
    const clientSource = detectClientAttribution(input.req.headers);
    const accept = input.req.headers.get("accept");
    const cfRay = input.req.headers.get("cf-ray");
    const edge = getEdgeMeta(input.req);
    const forwardedFor = input.req.headers.get("x-forwarded-for");
    const clientIp =
        input.req.headers.get("cf-connecting-ip") ??
        (forwardedFor ? forwardedFor.split(",")[0]?.trim() : null);
    const requestUrl = input.req.url ?? null;
    const requestPath = (() => {
        try {
            return new URL(input.req.url).pathname;
        } catch {
            return null;
        }
    })();
    try {
        (globalThis as any).__pricingDebug = debugEnabled;
    } catch {
        // ignore global debug flag errors
    }
    const debug: DebugOptions | undefined = input.debug || debugEnabled
        ? { ...input.debug, enabled: debugEnabled }
        : undefined;
    return {
        apiKeyId: input.apiKeyId,
        apiKeyRef: input.apiKeyRef,
        apiKeyKid: input.apiKeyKid,
        authMethod: input.authMethod ?? "api_key",
        oauthClientId: input.oauthClientId ?? null,
        oauthUserId: input.oauthUserId ?? null,
        requestId: input.requestId,
        labels: input.labels ?? [],
        stream: input.stream,
        debug,
        echoUpstreamRequest: Boolean(debug?.return_upstream_request),
        returnUpstreamRequest: Boolean(debug?.return_upstream_request),
        returnUpstreamResponse: Boolean(debug?.return_upstream_response),
        startedAtMs: input.startedAtMs ?? Date.now(),
        keySource: "gateway",
        byokKeyId: null,
        contextMissReason: input.contextMissReason,
        spendPath: input.spendPath,
        beforeContextMs: input.beforeContextMs ?? undefined,
        beforeContextCacheStatus: input.beforeContextCacheStatus ?? undefined,
        beforeContextKeyVersionMs: input.beforeContextKeyVersionMs ?? undefined,
        beforeContextCacheReadMs: input.beforeContextCacheReadMs ?? undefined,
        beforeContextCreditRefreshMs: input.beforeContextCreditRefreshMs ?? undefined,
        beforeContextRpcMs: input.beforeContextRpcMs ?? undefined,
        beforeContextEnrichMs: input.beforeContextEnrichMs ?? undefined,
        beforeContextCacheWriteMs: input.beforeContextCacheWriteMs ?? undefined,
        beforeContextFallbackRemap: input.beforeContextFallbackRemap ?? undefined,
        referer,
        appTitle,
        appId,
        appName,
        appCategories,
        requestUserId,
        sessionId,
        trace,
        requestMetadata,
        otelTraceContext,
        moonshotNonce: input.req.headers.get("x-msh-request-nonce"),
        testId,
        requestMethod: input.req.method ?? null,
        accept,
        requestUrl,
        requestPath,
        userAgent,
        clientSource,
        clientIp,
        cfRay,
        edgeColo: edge.colo ?? null,
        edgeCity: edge.city ?? null,
        edgeCountry: edge.country ?? null,
        edgeRegionCode: edge.regionCode ?? null,
        edgeContinent: edge.continent ?? null,
        edgeAsn: edge.asn ?? null,
        returnMeta: input.returnMeta ?? false,
        returnRoutingDiagnostics: input.returnRoutingDiagnostics ?? false,
        providerCapabilitiesBeta: input.providerCapabilitiesBeta ?? false,
        beta: input.beta,
    };
}
