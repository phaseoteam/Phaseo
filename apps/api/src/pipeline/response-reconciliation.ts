// Purpose: Reconcile background Responses (OpenAI `background: true`) nobody has fetched.
// Why: A background response is billed the first time a read sees it finished. Without this job a
//      response the customer never polls keeps its credit hold open and is never charged, while the
//      provider has already billed the gateway.
// How: Claims unbilled `response` jobs that are due, reads each one from the provider with the
//      credential it was submitted with, and hands the result to finalizeBackgroundResponse (which
//      bills exactly once). Jobs far past their window are cancelled; jobs the provider no longer
//      has are closed and their hold released.

import {
	claimAsyncOperationsForReconciliation,
	markAsyncOperationBilled,
	updateAsyncOperationReconciliation,
	type AsyncOperationRecord,
} from "@core/async-operations";
import {
	RESPONSE_ASYNC_KIND,
	callUpstreamResponse,
	getBackgroundResponseJob,
	isTerminalResponseStatus,
	readResponseJobMeta,
	readResponseJobStatus,
	saveBackgroundResponseJob,
	type ResponseJobMeta,
} from "@core/background-responses";
import { buildResponseJobFact, recordAsyncJobFact } from "@core/async-job-facts";
import { finalizeBackgroundResponse, syncBackgroundResponseRequest } from "@core/response-finalization";
import { dispatchBackgroundResponseWebhooks } from "@core/response-user-webhooks";
import { releaseWalletReservation } from "@core/wallet-reservations";

export type ResponseReconciliationSummary = {
	startedAt: string;
	finishedAt: string;
	jobsScanned: number;
	jobsPolled: number;
	jobsFinalized: number;
	jobsCharged: number;
	jobsCancelledOverdue: number;
	jobsClosedMissing: number;
	jobsErrored: number;
};

const SECOND_MS = 1_000;
const HOUR_MS = 60 * 60 * SECOND_MS;

/** How often a pending job is read, by window: the provider aims to finish within it. */
const POLL_INTERVAL_SECONDS: Record<string, number> = {
	soonest: 30,
	"2h": 120,
	"8h": 300,
};

/**
 * After this long a job is cancelled. The window is a target, not a guarantee, so the limit is
 * generous; it exists so a stuck job cannot hold credit forever.
 */
const MAX_AGE_MS: Record<string, number> = {
	soonest: 6 * HOUR_MS,
	"2h": 24 * HOUR_MS,
	"8h": 48 * HOUR_MS,
};

function windowOf(meta: ResponseJobMeta | null): string {
	const window = meta?.completionWindow;
	return window === "2h" || window === "8h" ? window : "soonest";
}

function isoFromNow(seconds: number): string {
	return new Date(Date.now() + Math.max(0, Math.trunc(seconds)) * SECOND_MS).toISOString();
}

function errorRetryAt(record: AsyncOperationRecord): string {
	const attempts = Math.max(0, Math.min(7, Math.trunc(record.reconcileAttempts ?? 0)));
	return isoFromNow(Math.min(30 * 60, 60 * 2 ** attempts));
}

function submittedAtMs(record: AsyncOperationRecord, meta: ResponseJobMeta | null): number | null {
	if (typeof meta?.createdAt === "number" && Number.isFinite(meta.createdAt)) return meta.createdAt;
	const created = record.createdAt ? Date.parse(record.createdAt) : Number.NaN;
	return Number.isFinite(created) ? created : null;
}

export function isOverdueResponseJob(record: AsyncOperationRecord, nowMs = Date.now()): boolean {
	const meta = readResponseJobMeta(record);
	const submitted = submittedAtMs(record, meta);
	if (submitted == null) return false;
	return nowMs - submitted > MAX_AGE_MS[windowOf(meta)]!;
}

export function nextResponsePollAt(record: AsyncOperationRecord): string {
	return isoFromNow(POLL_INTERVAL_SECONDS[windowOf(readResponseJobMeta(record))]!);
}

async function closeMissingResponseJob(record: AsyncOperationRecord, httpStatus: number, meta: ResponseJobMeta): Promise<void> {
	if (meta.reservationId) {
		const release = await releaseWalletReservation({
			workspaceId: record.workspaceId,
			reservationId: meta.reservationId,
			releaseRefId: record.internalId,
		});
		if (release.status !== "released" && release.status !== "not_found") throw new Error("release_" + release.status);
	}
	const status = isTerminalResponseStatus(record.status) ? record.status : "failed";
	await saveBackgroundResponseJob(record, {
		status,
		meta: { billingReason: `upstream_missing_${httpStatus}`, charged: false, finalizedAt: new Date().toISOString() },
	});
	if (!await markAsyncOperationBilled(record.workspaceId, RESPONSE_ASYNC_KIND, record.internalId)) throw new Error("mark_billed_failed");
	// Time to result: the job never produced one (a fact already written for it is kept).
	await recordAsyncJobFact(buildResponseJobFact({
		record, meta, status, upstream: null, observedAtMs: Date.now(), outcome: "failed",
	}));
	// A job the provider lost sends response.failed (it never reached a result).
	dispatchBackgroundResponseWebhooks({ record, status });
	console.error("background_response_upstream_missing", {
		workspaceId: record.workspaceId,
		responseId: record.internalId,
		nativeId: record.nativeId,
		httpStatus,
	});
}

type JobOutcome = {
	polled: boolean;
	finalized: boolean;
	charged: boolean;
	cancelledOverdue: boolean;
	closedMissing: boolean;
	errored: boolean;
};

export async function reconcileBackgroundResponseJob(record: AsyncOperationRecord): Promise<JobOutcome> {
	const outcome: JobOutcome = { polled: false, finalized: false, charged: false, cancelledOverdue: false, closedMissing: false, errored: false };
	const meta = readResponseJobMeta(record);
	if (!record.nativeId || !record.provider || !meta) {
		throw new Error("background_response_job_incomplete");
	}
	// A terminal job is only here because billing did not finish; re-read it to bill from usage.
	const overdue = !isTerminalResponseStatus(record.status) && isOverdueResponseJob(record);
	const call = await callUpstreamResponse({
		workspaceId: record.workspaceId,
		providerId: record.provider,
		nativeId: record.nativeId,
		meta,
		action: overdue ? "cancel" : "retrieve",
	});
	if (call.ok === false) throw new Error(`background_response_${call.reason}`);
	outcome.polled = true;
	if (call.response.status === 404 || call.response.status === 410) {
		// A concurrent GET may have settled the job during the provider poll.
		const fresh = await getBackgroundResponseJob(record.workspaceId, record.internalId, { fresh: true });
		if (!fresh || fresh.billedAt || fresh.reconcileLockedBy !== record.reconcileLockedBy ||
			fresh.reconcileAttempts !== record.reconcileAttempts) return outcome;
		const current = readResponseJobMeta(fresh);
		if (!current) throw new Error("background_response_job_incomplete");
		// Cost alone is saved before settlement. Only a confirmed charge can resume request sync.
		if (current.charged === true) {
			const { costNanos } = current;
			if (!isTerminalResponseStatus(fresh.status) || typeof costNanos !== "number" || !Number.isSafeInteger(costNanos) || costNanos <= 0) {
				throw new Error("background_response_charge_incomplete");
			}
			const result = await syncBackgroundResponseRequest({
				workspaceId: fresh.workspaceId,
				requestId: fresh.requestId ?? fresh.internalId,
				status: fresh.status,
				costNanos,
				chargeRequestId: current.chargeRequestId ?? null,
				meters: null,
				pricedUsage: null,
			});
			if (result !== "updated") throw new Error("request_sync_" + result);
			outcome.finalized = await markAsyncOperationBilled(fresh.workspaceId, RESPONSE_ASYNC_KIND, fresh.internalId);
			if (!outcome.finalized) throw new Error("mark_billed_failed");
			return outcome;
		}
		await closeMissingResponseJob(fresh, call.response.status, current);
		outcome.closedMissing = true;
		return outcome;
	}
	if (!call.response.ok) throw new Error(`background_response_upstream_http_${call.response.status}`);
	const upstream = await call.response.json() as Record<string, any>;
	outcome.cancelledOverdue = overdue;
	if (overdue && readResponseJobStatus(upstream?.status) === "cancelled") {
		// The gateway cancelled it for running far past its window: an expiry, not a customer cancel.
		// Written before finalization so its "cancelled" fact is ignored. A job that finished just
		// before the cancel comes back completed and is recorded as such by finalization.
		await recordAsyncJobFact(buildResponseJobFact({
			record, meta, status: "cancelled", upstream: null, observedAtMs: Date.now(), outcome: "expired",
		}));
	}

	const finalized = await finalizeBackgroundResponse({
		workspaceId: record.workspaceId,
		responseId: record.internalId,
		upstream,
	});
	outcome.charged = finalized.charged;
	if (finalized.status && isTerminalResponseStatus(finalized.status)) {
		const fresh = await getBackgroundResponseJob(record.workspaceId, record.internalId, { fresh: true });
		outcome.finalized = Boolean(fresh?.billedAt);
		// Billed jobs drop out of the claim query; an unbilled terminal job retries with backoff.
		await updateAsyncOperationReconciliation({
			claim: record,
			workspaceId: record.workspaceId,
			kind: RESPONSE_ASYNC_KIND,
			internalId: record.internalId,
			nextReconcileAt: outcome.finalized ? null : errorRetryAt(record),
			lastError: outcome.finalized ? null : `finalize_${finalized.reason ?? "unknown"}`,
		});
		return outcome;
	}
	await updateAsyncOperationReconciliation({
		claim: record,
		workspaceId: record.workspaceId,
		kind: RESPONSE_ASYNC_KIND,
		internalId: record.internalId,
		nextReconcileAt: nextResponsePollAt(record),
		lastError: null,
	});
	return outcome;
}

export async function runResponseReconciliationJob(args?: {
	limit?: number;
	concurrency?: number;
	workerId?: string;
	leaseSeconds?: number;
	shardCount?: number;
	shardIndex?: number;
}): Promise<ResponseReconciliationSummary> {
	const startedAt = new Date().toISOString();
	const jobs = await claimAsyncOperationsForReconciliation({
		kind: RESPONSE_ASYNC_KIND,
		limit: args?.limit ?? 200,
		workerId: args?.workerId ?? `response-reconciler:${startedAt}`,
		leaseSeconds: args?.leaseSeconds,
		shardCount: args?.shardCount,
		shardIndex: args?.shardIndex,
	});
	const summary: ResponseReconciliationSummary = {
		startedAt,
		finishedAt: startedAt,
		jobsScanned: jobs.length,
		jobsPolled: 0,
		jobsFinalized: 0,
		jobsCharged: 0,
		jobsCancelledOverdue: 0,
		jobsClosedMissing: 0,
		jobsErrored: 0,
	};
	let index = 0;
	const workerCount = Math.min(Math.max(1, Math.min(64, Math.trunc(args?.concurrency ?? 8))), jobs.length);
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (index < jobs.length) {
			const record = jobs[index++]!;
			try {
				const outcome = await reconcileBackgroundResponseJob(record);
				if (outcome.polled) summary.jobsPolled += 1;
				if (outcome.finalized) summary.jobsFinalized += 1;
				if (outcome.charged) summary.jobsCharged += 1;
				if (outcome.cancelledOverdue) summary.jobsCancelledOverdue += 1;
				if (outcome.closedMissing) summary.jobsClosedMissing += 1;
			} catch (error) {
				summary.jobsErrored += 1;
				const message = error instanceof Error ? error.message : String(error);
				console.error("background_response_reconcile_failed", {
					workspaceId: record.workspaceId,
					responseId: record.internalId,
					error: message,
				});
				await updateAsyncOperationReconciliation({
					claim: record,
					workspaceId: record.workspaceId,
					kind: RESPONSE_ASYNC_KIND,
					internalId: record.internalId,
					nextReconcileAt: errorRetryAt(record),
					lastError: message,
				}).catch(() => undefined);
			}
		}
	}));
	summary.finishedAt = new Date().toISOString();
	return summary;
}
