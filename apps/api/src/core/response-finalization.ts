// Purpose: Bill a background Responses request when the provider reports a terminal status.
// Why: A background submission is answered with a queued handle and charged nothing; the real
//      usage only exists once the job finishes, minutes or hours later.
// How: Modelled on core/video-finalization and core/batch-finalization. Prices the provider's
//      usage on the window card (2h / 8h, only when the provider reports Standard processing) or
//      the Standard card, adds the BYOK fee, settles the hold (or charges directly when there was
//      none), updates the submission's gateway_requests row, and marks the job billed once.
//      Idempotent: the computed cost is kept on the job so a retry settles the same amount, the
//      wallet RPCs are once-only per reservation / charge ID, and billed_at stops later finalizers.
//      Customer webhooks for the job are sent once its status is written (core/response-user-webhooks).

import { isAsyncOperationBilled, markAsyncOperationBilled, type AsyncOperationRecord } from "@core/async-operations";
import { buildResponseJobFact, recordAsyncJobFact } from "@core/async-job-facts";
import {
	BACKGROUND_RESPONSE_USAGE_MARKER,
	RESPONSE_CAPTURE_REQUEST_ID_PREFIX,
	getBackgroundResponseJob,
	isTerminalResponseStatus,
	readResponseJobMeta,
	readResponseJobStatus,
	resolveResponsePricing,
	saveBackgroundResponseJob,
	type ResponseJobMeta,
	type ResponseJobStatus,
} from "@core/background-responses";
import { dispatchBackgroundResponseWebhooks } from "@core/response-user-webhooks";
import { releaseWalletReservation, settleWalletReservation } from "@core/wallet-reservations";
import { syncWorkspaceUsageRollupForRequest } from "@core/workspace-usage-rollups";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { applyByokServiceFee } from "@pipeline/pricing/byok-fee";
import { computeBill } from "@pipeline/pricing/engine";
import { loadPriceCard } from "@pipeline/pricing/loader";
import { recordUsageAndCharge } from "@pipeline/pricing/persist";
import { buildGatewayRequestUsageColumns } from "@pipeline/usage-columns";
import { getSupabaseAdmin } from "@/runtime/env";

const KEY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FinalizeBackgroundResponseResult = {
	status: ResponseJobStatus | null;
	charged: boolean;
	costNanos: number;
	reason: string;
};

type ResponsePricing =
	| { ok: true; costNanos: number; pricingPlan: string; meters: Record<string, any> | null; pricedUsage: Record<string, any> | null }
	| { ok: false; reason: string };

function hasBillableUsage(meters: Record<string, any> | null | undefined): meters is Record<string, any> {
	if (!meters) return false;
	return ["input_tokens", "output_tokens", "total_tokens"].some((key) => Number(meters[key] ?? 0) > 0);
}

async function priceResponseUsage(args: {
	record: AsyncOperationRecord;
	meta: ResponseJobMeta;
	upstream: Record<string, any>;
}): Promise<ResponsePricing> {
	const meters = normalizeTextUsageForPricing(args.upstream.usage) ?? null;
	if (!hasBillableUsage(meters)) {
		return { ok: true, costNanos: 0, pricingPlan: "standard", meters, pricedUsage: null };
	}
	const provider = args.record.provider ?? "";
	const model = args.meta.apiModelId ?? args.record.model ?? "";
	const card = provider && model
		? await loadPriceCard(provider, model, args.meta.capability || "text.generate", args.meta.providerModelSlug)
		: null;
	if (!card) return { ok: false, reason: "price_card_missing" };
	const upstreamTier = typeof args.upstream.service_tier === "string" ? args.upstream.service_tier : null;
	const { card: billedCard, pricingPlan } = resolveResponsePricing({
		card,
		completionWindow: args.meta.completionWindow,
		upstreamServiceTier: upstreamTier,
	});
	let priced: Record<string, any>;
	try {
		// The provider has already charged, so a rule whose condition the request did not meet
		// falls back to its base rate (as for synchronous responses).
		priced = computeBill(meters, billedCard, { pricing_plan: pricingPlan, service_tier: pricingPlan }, pricingPlan, { baseRateFallback: true });
	} catch (error) {
		console.error("background_response_pricing_failed", {
			workspaceId: args.record.workspaceId,
			responseId: args.record.internalId,
			error: error instanceof Error ? error.message : String(error),
		});
		return { ok: false, reason: "pricing_error" };
	}
	const baseNanos = Math.max(0, Math.round(Number(priced?.pricing?.total_nanos ?? 0) || 0));
	const byok = await applyByokServiceFee({
		workspaceId: args.record.workspaceId,
		// One background response is one BYOK request, however many times it is finalized.
		idempotencyKey: `response:${args.record.internalId}`,
		isByok: args.meta.keySource === "byok",
		baseCostNanos: baseNanos,
		pricedUsage: priced,
		currencyHint: "USD",
	});
	return {
		ok: true,
		costNanos: Math.max(0, Math.round(Number(byok.totalNanos ?? 0) || 0)),
		pricingPlan,
		meters,
		pricedUsage: byok.pricedUsage as Record<string, any>,
	};
}

type GatewayRequestSyncResult = "updated" | "skipped_no_request_id" | "not_found" | "error";

/** Writes the final cost and usage onto the submission's gateway_requests row (it was written at $0). */
async function syncGatewayRequest(args: {
	workspaceId: string;
	requestId: string | null;
	costNanos: number;
	meters: Record<string, any> | null;
	pricedUsage: Record<string, any> | null;
	chargeRequestId: string | null;
	status: ResponseJobStatus;
}): Promise<GatewayRequestSyncResult> {
	const requestId = args.requestId?.trim();
	if (!requestId) return "skipped_no_request_id";
	const supabase = getSupabaseAdmin();
	try {
		const { data: rows, error: readError } = await supabase
			.from("gateway_requests")
			.select("id,created_at,usage,pricing_lines")
			.eq("workspace_id", args.workspaceId)
			.eq("request_id", requestId)
			.order("created_at", { ascending: false })
			.limit(1);
		if (readError) throw readError;
		const row = Array.isArray(rows) ? rows[0] : null;
		if (!row) return "not_found";
		const usage: Record<string, unknown> = {
			...(row.usage && typeof row.usage === "object" && !Array.isArray(row.usage) ? row.usage as Record<string, unknown> : {}),
			...(args.meters ?? {}),
			[BACKGROUND_RESPONSE_USAGE_MARKER]: true,
			background_status: args.status,
			cost_usd: args.costNanos / 1e9,
		};
		const pricingLines = Array.isArray(args.pricedUsage?.pricing?.lines) ? args.pricedUsage!.pricing.lines : (Array.isArray(row.pricing_lines) ? row.pricing_lines : []);
		const { data: updated, error: updateError } = await supabase
			.from("gateway_requests")
			.update({
				usage,
				...buildGatewayRequestUsageColumns({ usage, endpoint: "responses" }),
				cost_nanos: args.costNanos,
				pricing_lines: pricingLines,
				// The submission's billing key was never charged; the direct charge (no hold) is.
				billing_request_id: args.chargeRequestId,
			})
			.eq("id", row.id)
			.eq("workspace_id", args.workspaceId)
			.select("id");
		if (updateError) throw updateError;
		if (!Array.isArray(updated) || updated.length === 0) return "not_found";
		await syncWorkspaceUsageRollupForRequest({
			requestRowId: row.id,
			requestCreatedAt: row.created_at,
			workspaceId: args.workspaceId,
			context: "background_response_finalization",
		});
		return "updated";
	} catch (error) {
		console.error("background_response_gateway_request_sync_failed", {
			workspaceId: args.workspaceId,
			requestId,
			error: error instanceof Error ? error.message : String(error),
		});
		return "error";
	}
}

/**
 * Records the provider's latest status for a background response and, on a terminal status,
 * bills it exactly once. `upstream` is the provider's Response object (GET or cancel).
 */
export async function finalizeBackgroundResponse(args: {
	workspaceId: string;
	responseId: string;
	upstream: Record<string, any>;
}): Promise<FinalizeBackgroundResponseResult> {
	const status = readResponseJobStatus(args.upstream?.status);
	const record = await getBackgroundResponseJob(args.workspaceId, args.responseId, { fresh: true });
	const meta = readResponseJobMeta(record);
	if (!record || !meta) return { status, charged: false, costNanos: 0, reason: "job_not_found" };
	if (!status) return { status: null, charged: false, costNanos: 0, reason: "unknown_status" };

	if (!isTerminalResponseStatus(status)) {
		// A stale read never moves a finished job back.
		if (record.status !== status && !isTerminalResponseStatus(record.status)) {
			await saveBackgroundResponseJob(record, { status });
			dispatchBackgroundResponseWebhooks({ record, status });
		}
		return { status, charged: false, costNanos: 0, reason: "not_terminal" };
	}

	const result = await billTerminalBackgroundResponse({ ...args, status, record, meta });
	// After billing, so the event carries the settled cost. Each event is sent once per job.
	dispatchBackgroundResponseWebhooks({ record, status: result.status ?? status });
	return result;
}

async function billTerminalBackgroundResponse(args: {
	workspaceId: string;
	responseId: string;
	upstream: Record<string, any>;
	status: ResponseJobStatus;
	record: AsyncOperationRecord;
	meta: ResponseJobMeta;
}): Promise<FinalizeBackgroundResponseResult> {
	const { status, record, meta } = args;
	if (record.billedAt || await isAsyncOperationBilled(args.workspaceId, "response", args.responseId)) {
		return {
			status: readResponseJobStatus(record.status) ?? status,
			charged: meta.charged === true,
			costNanos: typeof meta.costNanos === "number" ? meta.costNanos : 0,
			reason: "already_billed",
		};
	}

	// A retry settles the amount computed the first time (the wallet refuses a different amount
	// for a captured hold, and the BYOK allowance may have moved since).
	let costNanos: number;
	let pricingPlan = meta.pricingPlan ?? "standard";
	let meters: Record<string, any> | null = null;
	let pricedUsage: Record<string, any> | null = null;
	const finalizedAt = meta.finalizedAt ?? new Date().toISOString();
	// Time to result, once per job: the fact's unique key ignores a retry's second write (and a
	// fact the reconciler already wrote for a job it cancelled or lost). finalizedAt is kept from
	// the first finalization, so a retry observes the same completion time.
	const finalizedAtMs = Date.parse(finalizedAt);
	await recordAsyncJobFact(buildResponseJobFact({
		record,
		meta,
		status,
		upstream: args.upstream,
		observedAtMs: Number.isFinite(finalizedAtMs) ? finalizedAtMs : Date.now(),
	}));
	const upstreamServiceTier = typeof args.upstream.service_tier === "string" ? args.upstream.service_tier : null;
	const priced = await priceResponseUsage({ record, meta, upstream: args.upstream });
	const progress: Partial<ResponseJobMeta> = { finalizedAt, upstreamServiceTier };
	const save = (extra: Partial<ResponseJobMeta>) => {
		Object.assign(progress, extra);
		return saveBackgroundResponseJob(record, { status, meta: progress });
	};
	if (priced.ok === false) {
		await save({ billingReason: priced.reason, charged: false });
		return { status, charged: false, costNanos: 0, reason: priced.reason };
	}
	meters = priced.meters;
	pricedUsage = priced.pricedUsage;
	if (typeof meta.costNanos === "number" && meta.finalizedAt) {
		costNanos = meta.costNanos;
	} else {
		costNanos = priced.costNanos;
		pricingPlan = priced.pricingPlan;
	}
	await save({ pricingPlan, costNanos });

	let chargeRequestId: string | null = null;
	let billingReason: string;
	let charged = false;
	try {
		if (meta.reservationId) {
			if (costNanos <= 0) {
				const released = await releaseWalletReservation({
					workspaceId: args.workspaceId,
					reservationId: meta.reservationId,
					releaseRefId: args.responseId,
				});
				if (!released.applied && !released.alreadyApplied && !["released", "not_found", "reservation_not_found"].includes(released.status)) {
					await save({ billingReason: `release_${released.status}`, charged: false });
					return { status, charged: false, costNanos, reason: `release_${released.status}` };
				}
				billingReason = "released";
			} else {
				const settled = await settleWalletReservation({
					workspaceId: args.workspaceId,
					reservationId: meta.reservationId,
					actualNanos: costNanos,
					settleRefId: args.responseId,
				});
				if (settled.status !== "captured" || (!settled.applied && !settled.alreadyApplied)) {
					await save({ billingReason: settled.status, charged: false });
					return { status, charged: false, costNanos, reason: settled.status };
				}
				charged = true;
				billingReason = settled.alreadyApplied ? "already_captured" : "captured";
			}
		} else if (costNanos > 0) {
			chargeRequestId = `${RESPONSE_CAPTURE_REQUEST_ID_PREFIX}:${args.responseId}`;
			await recordUsageAndCharge({
				requestId: chargeRequestId,
				workspaceId: args.workspaceId,
				cost_nanos: costNanos,
				...(meta.keyId && KEY_UUID.test(meta.keyId) ? { keyId: meta.keyId } : {}),
			});
			charged = true;
			billingReason = "charged_without_reservation";
		} else {
			billingReason = "zero_cost";
		}
	} catch (error) {
		console.error("background_response_settlement_failed", {
			workspaceId: args.workspaceId,
			responseId: args.responseId,
			error: error instanceof Error ? error.message : String(error),
		});
		await save({ billingReason: "settlement_failed", charged: false });
		return { status, charged: false, costNanos, reason: "settlement_failed" };
	}

	const syncResult = await syncGatewayRequest({
		workspaceId: args.workspaceId,
		requestId: record.requestId ?? record.internalId,
		costNanos,
		meters,
		pricedUsage,
		chargeRequestId,
		status,
	});
	await save({ charged, billingReason, chargeRequestId });
	// The money moved once above (once-only RPCs); billed_at waits for the request row so a later
	// read can retry the row update.
	if (syncResult === "updated" || syncResult === "skipped_no_request_id") {
		await markAsyncOperationBilled(args.workspaceId, "response", args.responseId);
	} else {
		console.warn("background_response_mark_billed_deferred", {
			workspaceId: args.workspaceId,
			responseId: args.responseId,
			syncResult,
		});
	}
	return { status, charged, costNanos, reason: billingReason };
}
