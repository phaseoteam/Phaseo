// Purpose: Background Responses (OpenAI `background: true`) as gateway async operations.
// Why: The provider answers a background request with a queued handle and finishes it later
//      (minutes to hours). The gateway records the handle so the customer can retrieve or cancel
//      it with the gateway ID, holds credit for it, and bills the real usage once it finishes.
// How: Pure estimate helpers, the job record (gateway_async_operations, kind "response"), the
//      wallet hold, and the upstream retrieve/cancel calls with the submission's credential.
//      Billing on terminal status lives in core/response-finalization.

import { getAsyncOperation, upsertAsyncOperation, type AsyncOperationRecord } from "@core/async-operations";
import { estimateInputTokenUpperBound } from "@core/batch-reservations";
import { reserveWalletCredits } from "@core/wallet-reservations";
import { keyIdIsOAuthClientId } from "@core/request-key";
import {
	DISCOUNTED_WINDOW_PRICING_PLAN,
	deriveDiscountedWindowPriceCard,
	isDiscountedCompletionWindow,
	type BackgroundCompletionWindow,
	type DiscountedCompletionWindow,
} from "@core/background-windows";
import { computeBill } from "@pipeline/pricing/engine";
import { applyByokServiceFee } from "@pipeline/pricing/byok-fee";
import { normalizePriceCardPlans } from "@pipeline/pricing/service-tiers";
import type { PriceCard } from "@pipeline/pricing/types";
import { getBindings } from "@/runtime/env";
import { openAICompatHeaders, openAICompatUrl, resolveOpenAICompatConfig } from "@providers/openai-compatible/config";
import { loadByokKey } from "@providers/byok";

export const RESPONSE_ASYNC_KIND = "response" as const;
export const RESPONSE_RESERVATION_PREFIX = "response_hold:";
export const RESPONSE_CAPTURE_REQUEST_ID_PREFIX = "response_capture";
/**
 * Set on a background response's gateway_requests.usage. The spend functions use it to skip the
 * row's cost once the job's async_job_charge debit is recorded (it counts through the debit).
 */
export const BACKGROUND_RESPONSE_USAGE_MARKER = "background_response";
// gateway_wallet_reservations.key_id is a keys row UUID.
const KEY_ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RESPONSE_HOLD_ESTIMATE_STRATEGY = "utf8_plus_media_and_max_output_v2";
const RESPONSE_PROVIDER_TIMEOUT_MS = 30_000;
// Each OpenAI Responses audio recording is limited to 20 minutes and billed
// at 1,200 input tokens per minute, including its audio multiplier.
const OPENAI_AUDIO_MAX_BILLABLE_TOKENS = 20 * 1_200;
// OpenAI's documented example: four 768x432 frames (1,616 tokens) and
// two seconds of audio (40 tokens). Actual hosted reads can cost more.
const OPENAI_VIDEO_EXAMPLE_INPUT_TOKENS = 1_656;

function countHostedVideos(value: unknown): number {
	if (Array.isArray(value)) return value.reduce((sum, item) => sum + countHostedVideos(item), 0);
	if (!value || typeof value !== "object") return 0;
	const item = value as Record<string, unknown>;
	if (item.type === "input_video_reference" && item.execution === "server") return 1;
	if (typeof item.type === "string" && item.type.endsWith("_call_output")) return 0;
	return Object.values(item).reduce<number>((sum, child) => sum + countHostedVideos(child), 0);
}

function countOpenAIInputAudio(value: unknown, inlineHolders: WeakSet<object>): number {
	if (Array.isArray(value)) return value.reduce((sum, item) => sum + countOpenAIInputAudio(item, inlineHolders), 0);
	if (!value || typeof value !== "object") return 0;
	const item = value as Record<string, unknown>;
	if (item.type === "input_audio") {
		inlineHolders.add(item);
		return 1;
	}
	if (item.type === "video_read_call_output") {
		const output = item.output;
		if (!output || typeof output !== "object" || Array.isArray(output)) return 0;
		const audio = (output as Record<string, unknown>).audio;
		if (audio && typeof audio === "object" && typeof (audio as Record<string, unknown>).audio_url === "string") {
			inlineHolders.add(audio);
			return 1;
		}
		return 0;
	}
	if (typeof item.type === "string" && item.type.endsWith("_call_output")) return 0;
	return Object.values(item).reduce<number>((sum, child) => sum + countOpenAIInputAudio(child, inlineHolders), 0);
}

export const RESPONSE_TERMINAL_STATUSES = ["completed", "failed", "incomplete", "cancelled"] as const;
export type ResponseTerminalStatus = (typeof RESPONSE_TERMINAL_STATUSES)[number];
export type ResponseJobStatus = "queued" | "in_progress" | ResponseTerminalStatus;

export function isTerminalResponseStatus(value: unknown): value is ResponseTerminalStatus {
	return typeof value === "string" && (RESPONSE_TERMINAL_STATUSES as readonly string[]).includes(value);
}

export function readResponseJobStatus(value: unknown): ResponseJobStatus | null {
	if (value === "queued" || value === "in_progress") return value;
	if (value === "canceled") return "cancelled";
	return isTerminalResponseStatus(value) ? value : null;
}

export type ResponseHoldEstimate = {
	strategy: typeof RESPONSE_HOLD_ESTIMATE_STRATEGY;
	inputTokenUpperBound: number;
	outputTokenUpperBound: number;
	pricingPlan: string;
};

/** Everything a later GET/cancel needs, recorded at submission (the provider never echoes the window). */
export type ResponseJobMeta = {
	completionWindow: BackgroundCompletionWindow | null;
	continuationId: string | null;
	apiModelId: string | null;
	providerModelSlug: string | null;
	gatewayModel: string;
	capability: string;
	keySource: "gateway" | "byok";
	byokKeyId: string | null;
	keyId: string | null;
	reservationId: string | null;
	reservedNanos: number;
	reservationStatus: string;
	estimate: ResponseHoldEstimate | null;
	createdAt: number;
	/** The request's parsed `webhook` (endpoint ID and events); absent when none was given. */
	webhook?: Record<string, unknown>;
	// Written on finalization.
	finalizedAt?: string;
	upstreamServiceTier?: string | null;
	pricingPlan?: string;
	costNanos?: number;
	charged?: boolean;
	billingReason?: string;
	chargeRequestId?: string | null;
};

function positiveInt(value: unknown): number | null {
	const parsed = typeof value === "number" ? value : Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : null;
}

export function readResponseJobMeta(record: AsyncOperationRecord | null | undefined): ResponseJobMeta | null {
	if (!record) return null;
	return record.meta as unknown as ResponseJobMeta;
}

/**
 * The card and plan a background response is priced on. A discounted window (2h / 8h) is priced on
 * the derived window card only when the provider reports Standard processing (`service_tier:
 * "default"`, the only tier OpenAI discounts); otherwise, or for "soonest", the Standard card.
 * `upstreamServiceTier` undefined means "not known yet" (the hold), which assumes the window applies.
 */
export function resolveResponsePricing(args: {
	card: PriceCard;
	completionWindow: BackgroundCompletionWindow | null | undefined;
	upstreamServiceTier?: string | null;
}): { card: PriceCard; pricingPlan: string; window: DiscountedCompletionWindow | null } {
	const standardCard = normalizePriceCardPlans(args.card);
	const window = isDiscountedCompletionWindow(args.completionWindow) ? args.completionWindow : null;
	const tier = args.upstreamServiceTier === undefined ? "default" : String(args.upstreamServiceTier ?? "").trim().toLowerCase();
	if (window && tier === "default") {
		const derived = deriveDiscountedWindowPriceCard(standardCard, window);
		if (derived) return { card: derived, pricingPlan: DISCOUNTED_WINDOW_PRICING_PLAN[window], window };
	}
	return { card: standardCard, pricingPlan: "standard", window: null };
}

/** Output tokens the job may produce: the request's max_output_tokens, else the route's limit. */
export function resolveOutputTokenUpperBound(body: Record<string, unknown>, routeMaxOutputTokens?: number | null): number | null {
	return positiveInt(body.max_output_tokens) ?? positiveInt(routeMaxOutputTokens);
}

/**
 * Estimated cost for the hold: every UTF-8 byte of the request body counted as an input token
 * (a token is never shorter than a byte) plus the maximum output, priced on the window card for a
 * discounted window or the Standard card otherwise. Inputs priced by other meters (images, files,
 * hosted tools) are not bounded by this; finalization charges the actual usage either way.
 * OpenAI audio is estimated at its maximum billable duration per recording and hosted video
 * at one documented example read per reference. Repeated reads and other tools can exceed this
 * estimate; terminal settlement charges the provider's actual reported usage.
 */
export function estimateResponseHoldNanos(args: {
	body: Record<string, unknown>;
	card: PriceCard;
	completionWindow: BackgroundCompletionWindow | null | undefined;
	routeMaxOutputTokens?: number | null;
}): { nanos: number; estimate: ResponseHoldEstimate } | null {
	const outputTokenUpperBound = resolveOutputTokenUpperBound(args.body, args.routeMaxOutputTokens);
	if (!outputTokenUpperBound) return null;
	const openAI = args.card.provider === "openai" || args.card.provider === "openai-eu";
	const inlineAudioHolders = new WeakSet<object>();
	const audioTokens = openAI ? countOpenAIInputAudio(args.body.input, inlineAudioHolders) * OPENAI_AUDIO_MAX_BILLABLE_TOKENS : 0;
	const videoTokens = openAI ? countHostedVideos(args.body.input) * OPENAI_VIDEO_EXAMPLE_INPUT_TOKENS : 0;
	// Base64 expands encoded media, but its bytes are not text tokens. Count the
	// documented maximum audio duration instead of reserving for the base64 as well.
	const inputTokenUpperBound = estimateInputTokenUpperBound(args.body, audioTokens > 0
		? function (this: object, key, value) { return inlineAudioHolders.has(this) && key === "audio_url" && typeof value === "string" && value.startsWith("data:audio/") ? "" : value; }
		: undefined) + audioTokens + videoTokens;
	const { card, pricingPlan } = resolveResponsePricing({ card: args.card, completionWindow: args.completionWindow });
	const priced = computeBill({
		input_tokens: inputTokenUpperBound,
		output_tokens: outputTokenUpperBound,
		input_text_tokens: inputTokenUpperBound,
		output_text_tokens: outputTokenUpperBound,
		total_tokens: inputTokenUpperBound + outputTokenUpperBound,
	}, card, { pricing_plan: pricingPlan, service_tier: pricingPlan }, pricingPlan);
	const nanos = Math.max(0, Math.ceil(Number((priced as any)?.pricing?.total_nanos ?? 0) || 0));
	return {
		nanos,
		estimate: { strategy: RESPONSE_HOLD_ESTIMATE_STRATEGY, inputTokenUpperBound, outputTokenUpperBound, pricingPlan },
	};
}

export type ResponseHoldDenial = { status: number; code: "insufficient_funds" | "key_limit_exceeded" | "spend_rule_blocked" | "unauthorised"; reason: string };

export function responseHoldDenial(reason: string): ResponseHoldDenial | null {
	const normalized = reason.trim().toLowerCase();
	if (normalized === "insufficient_funds" || normalized === "insufficient_balance" || normalized === "wallet_not_found") {
		return { status: 402, code: "insufficient_funds", reason: normalized };
	}
	if (/^(daily|weekly|monthly)_(cost|request)_limit_reached$/.test(normalized) || normalized === "key_limit_soft_blocked" ||
		/^department_(daily|weekly|monthly)_cost_budget_reached$/.test(normalized)) {
		return { status: 429, code: "key_limit_exceeded", reason: normalized };
	}
	if (/^workspace_(daily|weekly|monthly|lifetime)_cost_budget_reached$/.test(normalized)) {
		return { status: 429, code: "spend_rule_blocked", reason: normalized };
	}
	if (["key_not_found", "key_not_active", "key_wrong_workspace"].includes(normalized)) {
		return { status: 401, code: "unauthorised", reason: normalized };
	}
	return null;
}

export type ResponseHoldResult = {
	reservationId: string | null;
	held: boolean;
	amountNanos: number;
	status: string;
	estimate: ResponseHoldEstimate | null;
	denial: ResponseHoldDenial | null;
};

/**
 * Holds an estimated cost of a background response. Like a video hold, it carries the request
 * key (one request), so the key's spend and request limits and key/department budgets count it
 * until it settles; the wallet RPCs treat `response_hold:` like `video_hold:` and create no batch
 * placeholder rows for it (migration 20261211111100). An OAuth access token has no key row, so
 * its hold is workspace-level.
 */
export async function reserveBackgroundResponseCredits(args: {
	workspaceId: string;
	responseId: string;
	body: Record<string, unknown>;
	card: PriceCard | null;
	completionWindow: BackgroundCompletionWindow | null | undefined;
	routeMaxOutputTokens?: number | null;
	isByok: boolean;
	/** The request key; the hold counts against its spend and request limits (like a video hold). */
	keyId?: string | null;
	/** The request key reference; an OAuth access token (`oauth_…`) has no key row to count against. */
	apiKeyRef?: string | null;
}): Promise<ResponseHoldResult> {
	const skip = (status: string, estimate: ResponseHoldEstimate | null = null): ResponseHoldResult =>
		({ reservationId: null, held: false, amountNanos: 0, status, estimate, denial: null });
	if (!args.card) return skip("skip_missing_pricing");
	let quote: ReturnType<typeof estimateResponseHoldNanos>;
	try {
		quote = estimateResponseHoldNanos(args);
	} catch (error) {
		console.warn("background_response_hold_estimate_failed", {
			workspaceId: args.workspaceId,
			responseId: args.responseId,
			error: error instanceof Error ? error.message : String(error),
		});
		return skip("skip_estimate_failed");
	}
	if (!quote) return skip("skip_unbounded_output");
	const byok = await applyByokServiceFee({
		workspaceId: args.workspaceId,
		isByok: args.isByok,
		countRequest: false,
		baseCostNanos: quote.nanos,
		pricedUsage: { pricing: { total_nanos: quote.nanos } },
		currencyHint: "USD",
	});
	const amountNanos = Math.max(0, Math.ceil(Number(byok.totalNanos ?? 0) || 0));
	if (amountNanos <= 0) return skip("skip_zero_cost", quote.estimate);
	const reservationId = `${RESPONSE_RESERVATION_PREFIX}${args.responseId}`;
	const keyId = !keyIdIsOAuthClientId(args.apiKeyRef) && args.keyId && KEY_ROW_ID.test(args.keyId) ? args.keyId : null;
	const reserved = await reserveWalletCredits({
		workspaceId: args.workspaceId,
		reservationId,
		amountNanos,
		holdRefId: args.responseId,
		...(keyId ? { keyId, requestCount: 1 } : {}),
	});
	const held = reserved.status === "held" && (reserved.applied || reserved.alreadyApplied);
	return {
		reservationId: held ? reservationId : null,
		held,
		amountNanos,
		status: reserved.status,
		estimate: quote.estimate,
		denial: held ? null : (responseHoldDenial(reserved.status) ?? { status: 402, code: "insufficient_funds", reason: reserved.status || "hold_refused" }),
	};
}

export async function getBackgroundResponseJob(workspaceId: string, responseId: string, options?: { fresh?: boolean }) {
	return getAsyncOperation(workspaceId, RESPONSE_ASYNC_KIND, responseId, options);
}

/** Rewrites the job row with a new status and merged meta (upsert replaces every column it names). */
export async function saveBackgroundResponseJob(record: AsyncOperationRecord, patch: {
	status?: string | null;
	meta?: Partial<ResponseJobMeta>;
}): Promise<void> {
	await upsertAsyncOperation({
		workspaceId: record.workspaceId,
		kind: RESPONSE_ASYNC_KIND,
		internalId: record.internalId,
		requestId: record.requestId,
		sessionId: record.sessionId,
		appId: record.appId,
		provider: record.provider,
		nativeId: record.nativeId,
		model: record.model,
		status: patch.status ?? record.status,
		meta: { ...record.meta, ...(patch.meta ?? {}) },
	});
}

export type UpstreamResponseCall =
	| { ok: true; response: Response }
	| { ok: false; reason: "provider_key_missing" | "provider_timeout" | "provider_request_failed"; message?: string };

/**
 * Calls the provider's Responses API for a recorded job with the credential it was submitted
 * with: the workspace's BYOK key, or the gateway's key for the provider.
 */
export type UpstreamResponseCallArgs = {
	workspaceId: string;
	providerId: string;
	nativeId: string;
	meta: Pick<ResponseJobMeta, "keySource" | "byokKeyId"> | null;
	action: "retrieve" | "cancel";
};

export async function callUpstreamResponse(args: UpstreamResponseCallArgs): Promise<UpstreamResponseCall> {
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const config = resolveOpenAICompatConfig(args.providerId);
	let key = args.meta?.keySource === "byok" ? undefined : bindings[config.apiKeyEnv ?? "OPENAI_API_KEY"];
	if (args.meta?.keySource === "byok" && args.meta.byokKeyId) {
		const byok = await loadByokKey({
			workspaceId: args.workspaceId,
			providerId: args.providerId,
			metaList: [{
				id: args.meta.byokKeyId,
				providerId: args.providerId,
				fingerprintSha256: "",
				keyVersion: null,
				alwaysUse: true,
			}],
		});
		key = byok?.key ?? undefined;
	}
	if (!key) return { ok: false, reason: "provider_key_missing" };
	const path = `/responses/${encodeURIComponent(args.nativeId)}${args.action === "cancel" ? "/cancel" : ""}`;
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), RESPONSE_PROVIDER_TIMEOUT_MS);
	try {
		const response = await fetch(openAICompatUrl(args.providerId, path), {
			method: args.action === "cancel" ? "POST" : "GET",
			headers: { ...openAICompatHeaders(args.providerId, key), Accept: "application/json" },
			signal: controller.signal,
		});
		return { ok: true, response };
	} catch (error) {
		const aborted = typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
		return aborted
			? { ok: false, reason: "provider_timeout" }
			: { ok: false, reason: "provider_request_failed", message: error instanceof Error ? error.message : String(error) };
	} finally {
		clearTimeout(timeoutId);
	}
}

/** Best-effort upstream cancel, for a submission the gateway cannot keep (hold refused, record failed). */
export async function cancelUpstreamResponseQuietly(args: Omit<UpstreamResponseCallArgs, "action">): Promise<void> {
	try {
		const result = await callUpstreamResponse({ ...args, action: "cancel" });
		if (result.ok === false || !result.response.ok) {
			console.error("background_response_upstream_cancel_failed", {
				workspaceId: args.workspaceId,
				providerId: args.providerId,
				nativeId: args.nativeId,
				reason: result.ok === false ? result.reason : `http_${result.response.status}`,
			});
		}
	} catch (error) {
		console.error("background_response_upstream_cancel_failed", {
			workspaceId: args.workspaceId,
			nativeId: args.nativeId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}
