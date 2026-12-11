// Purpose: After-stage handling of a background Responses submission (OpenAI `background: true`).
// Why: The provider answers with a queued handle, not an answer. Treated as an ordinary response
//      it would be returned as completed and empty, billed ~$0, cached, and the customer could
//      never fetch the result.
// How: Holds credit for the job's upper-bound cost, records it as a "response" async operation
//      (looked up by GET /v1/responses/{id} and its cancel route), and returns the queued response
//      with usage null. Nothing is charged or cached here; core/response-finalization bills the
//      job when it finishes. A refused hold cancels the job upstream and returns the refusal.

import type { PipelineContext } from "../before/types";
import type { RequestResult } from "../execute";
import type { IRAsyncResponseStatus, IRChatResponse } from "@core/ir";
import { upsertAsyncOperation } from "@core/async-operations";
import { readBackgroundOptions } from "@core/background-windows";
import {
	BACKGROUND_RESPONSE_USAGE_MARKER,
	RESPONSE_ASYNC_KIND,
	cancelUpstreamResponseQuietly,
	reserveBackgroundResponseCredits,
	type ResponseHoldResult,
	type ResponseJobMeta,
} from "@core/background-responses";
import { releaseWalletReservation } from "@core/wallet-reservations";
import { recordManagedProviderTokensOnce } from "@core/provider-rate-limits";
import { dispatchBackground, ensureRuntimeForBackground } from "@/runtime/env";
import { err } from "../before/http";
import { handleFailureAudit, handleSuccessAudit } from "./audit";
import { makeHeaders, createResponse } from "./http";
import { enrichSuccessPayload, formatClientPayload } from "./payload";
import { loadProviderPricing } from "./pricing";
import { withServedModel } from "./served-model";

function isWebhookConfig(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function backgroundResponseStatus(ctx: PipelineContext, result: RequestResult): IRAsyncResponseStatus | undefined {
	if (ctx.endpoint !== "responses" || ctx.stream) return undefined;
	return (result.ir as IRChatResponse | undefined)?.asyncStatus;
}

function routeMaxOutputTokens(ctx: PipelineContext, result: RequestResult): number | null {
	const route = ctx.providers?.find((candidate) =>
		candidate.providerId === result.provider &&
		(!result.apiModelId || (candidate as { apiModelId?: string | null }).apiModelId === result.apiModelId));
	const value = (route as { maxOutputTokens?: number | null } | undefined)?.maxOutputTokens;
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

async function refuse(args: {
	ctx: PipelineContext;
	result: RequestResult;
	nativeId: string | null;
	keySource: "gateway" | "byok";
	status: number;
	code: Parameters<typeof err>[0];
	reason: string;
	message: string;
	attribution: "user" | "gateway";
}): Promise<Response> {
	const { ctx, result } = args;
	if (args.nativeId) {
		await cancelUpstreamResponseQuietly({
			workspaceId: ctx.workspaceId,
			providerId: result.provider,
			nativeId: args.nativeId,
			meta: { keySource: args.keySource, byokKeyId: result.byokKeyId ?? null },
		});
	}
	await handleFailureAudit(ctx, result, args.status, args.attribution, args.code, args.message, { reason: args.reason }, {
		generation_id: ctx.requestId,
		status_code: args.status,
		error: args.code,
		reason: args.reason,
		description: args.message,
	});
	return err(args.code, {
		reason: args.reason,
		description: args.message,
		request_id: ctx.requestId,
		workspace_id: ctx.workspaceId,
	});
}

export async function handleBackgroundResponseSubmit(
	ctx: PipelineContext,
	result: RequestResult,
	asyncStatus: IRAsyncResponseStatus,
	timingHeader?: string,
): Promise<Response> {
	const ir = result.ir as IRChatResponse;
	const nativeId = (typeof ir?.nativeId === "string" && ir.nativeId) ||
		(typeof result.rawResponse?.id === "string" && result.rawResponse.id) || null;
	const keySource: "gateway" | "byok" = (result.keySource ?? ctx.meta.keySource) === "byok" ? "byok" : "gateway";
	const responseId = ctx.requestId;
	const body = (ctx.body && typeof ctx.body === "object" ? ctx.body : {}) as Record<string, unknown>;
	const options = readBackgroundOptions(body);

	if (!nativeId) {
		return refuse({
			ctx, result, nativeId, keySource, status: 502, code: "upstream_error", attribution: "gateway",
			reason: "background_response_missing_id",
			message: "The provider accepted the background request without a response ID, so it cannot be retrieved.",
		});
	}

	let card: Awaited<ReturnType<typeof loadProviderPricing>> = null;
	try {
		card = await loadProviderPricing(ctx, result);
	} catch (error) {
		// No card: the hold is skipped (as for video) and finalization records price_card_missing.
		console.error("background_response_pricing_lookup_failed", {
			requestId: ctx.requestId,
			provider: result.provider,
			error: error instanceof Error ? error.message : String(error),
		});
	}

	let hold: ResponseHoldResult;
	try {
		hold = await reserveBackgroundResponseCredits({
			workspaceId: ctx.workspaceId,
			responseId,
			body,
			card,
			completionWindow: options?.completionWindow ?? null,
			routeMaxOutputTokens: routeMaxOutputTokens(ctx, result),
			isByok: keySource === "byok",
			keyId: ctx.meta.apiKeyId ?? ctx.keyId ?? null,
			apiKeyRef: ctx.meta.apiKeyRef ?? null,
		});
	} catch (error) {
		console.error("background_response_hold_failed", {
			requestId: ctx.requestId,
			error: error instanceof Error ? error.message : String(error),
		});
		return refuse({
			ctx, result, nativeId, keySource, status: 500, code: "gateway_error", attribution: "gateway",
			reason: "background_response_hold_failed",
			message: "Credit could not be held for the background response, so it was cancelled.",
		});
	}
	if (hold.denial) {
		return refuse({
			ctx, result, nativeId, keySource, status: hold.denial.status, code: hold.denial.code, attribution: "user",
			reason: hold.denial.reason,
			message: "The background response was cancelled: its estimated cost is more than your credit or spending limits allow.",
		});
	}

	const meta: ResponseJobMeta = {
		completionWindow: options?.completionWindow ?? null,
		continuationId: options?.continuationId ?? null,
		apiModelId: result.apiModelId ?? null,
		providerModelSlug: result.providerModelSlug ?? null,
		gatewayModel: ctx.model,
		capability: ctx.capability,
		keySource,
		byokKeyId: result.byokKeyId ?? null,
		keyId: ctx.meta.apiKeyId ?? ctx.keyId ?? null,
		reservationId: hold.reservationId,
		reservedNanos: hold.held ? hold.amountNanos : 0,
		reservationStatus: hold.status,
		estimate: hold.estimate,
		createdAt: Date.now(),
		// The parsed request webhook ({ endpointId, events }), stored as video stores it; the
		// gateway_async_operations outbox and core/response-user-webhooks read it from here.
		...(isWebhookConfig(body.webhook) ? { webhook: body.webhook } : {}),
	};
	try {
		await upsertAsyncOperation({
			workspaceId: ctx.workspaceId,
			kind: RESPONSE_ASYNC_KIND,
			internalId: responseId,
			requestId: ctx.requestId,
			sessionId: ctx.meta.sessionId ?? null,
			appId: ctx.meta.appId ?? null,
			provider: result.provider,
			nativeId,
			model: ctx.model,
			status: asyncStatus,
			meta: meta as unknown as Record<string, unknown>,
		});
	} catch (error) {
		console.error("background_response_record_failed", {
			requestId: ctx.requestId,
			error: error instanceof Error ? error.message : String(error),
		});
		if (hold.reservationId) {
			await releaseWalletReservation({ workspaceId: ctx.workspaceId, reservationId: hold.reservationId, releaseRefId: responseId })
				.catch((releaseError) => console.error("background_response_hold_release_failed", { requestId: ctx.requestId, error: releaseError }));
		}
		return refuse({
			ctx, result, nativeId, keySource, status: 500, code: "gateway_error", attribution: "gateway",
			reason: "background_response_record_failed",
			message: "The background response could not be recorded for retrieval, so it was cancelled.",
		});
	}

	const payload = await enrichSuccessPayload(ctx, result);
	Object.assign(payload, { status: asyncStatus, background: true, output: [], usage: null, completed_at: null });
	result.normalized = payload;
	const includeMeta = ctx.meta.returnMeta ?? false;
	const responseBody = formatClientPayload({ ctx, result, payload, includeMeta });
	if (responseBody && typeof responseBody === "object" && !Array.isArray(responseBody)) {
		withServedModel(responseBody, ctx);
		Object.assign(responseBody, { status: asyncStatus, background: true, output: [], usage: null });
	}
	ctx.meta.completedAtMs = Date.now();

	// The request row is written at $0 now; finalization writes the job's cost onto it.
	// Never cached, never charged here.
	let releaseRuntime: () => void = () => { };
	try {
		releaseRuntime = ensureRuntimeForBackground();
	} catch {
		// Background side effects still run where the runtime allows.
	}
	dispatchBackground((async () => {
		try {
			await recordManagedProviderTokensOnce({
				ctx,
				providerId: result.provider,
				keySource: result.keySource,
				usage: {},
				reservation: result.providerRateLimitReservation,
			}).catch((error) => console.warn("background_response_provider_tokens_failed", { requestId: ctx.requestId, error }));
			await handleSuccessAudit(ctx, result, false, { [BACKGROUND_RESPONSE_USAGE_MARKER]: true }, 0, 0, "USD", null, result.upstream.status, nativeId, payload);
		} catch (error) {
			console.error("background_response_audit_failed", {
				requestId: ctx.requestId,
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			releaseRuntime();
		}
	})());

	return createResponse(responseBody, 200, makeHeaders(timingHeader));
}
