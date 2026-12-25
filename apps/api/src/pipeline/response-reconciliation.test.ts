import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AsyncOperationRecord } from "@core/async-operations";

const syncMock = vi.fn();
const webhookMock = vi.fn();
vi.mock("@core/response-user-webhooks", () => ({ dispatchBackgroundResponseWebhooks: (...args: unknown[]) => webhookMock(...args) }));
const claimMock = vi.fn();
const markBilledMock = vi.fn();
const updateReconciliationMock = vi.fn();
const callUpstreamMock = vi.fn();
const getJobMock = vi.fn();
const saveJobMock = vi.fn();
const finalizeMock = vi.fn();
const releaseMock = vi.fn();
const recordFactMock = vi.fn();

vi.mock("@core/async-operations", () => ({
	claimAsyncOperationsForReconciliation: (...args: unknown[]) => claimMock(...args),
	markAsyncOperationBilled: (...args: unknown[]) => markBilledMock(...args),
	updateAsyncOperationReconciliation: (...args: unknown[]) => updateReconciliationMock(...args),
}));
vi.mock("@core/background-responses", async (importOriginal) => ({
	...(await importOriginal<typeof import("@core/background-responses")>()),
	callUpstreamResponse: (...args: unknown[]) => callUpstreamMock(...args),
	getBackgroundResponseJob: (...args: unknown[]) => getJobMock(...args),
	saveBackgroundResponseJob: (...args: unknown[]) => saveJobMock(...args),
}));
vi.mock("@core/async-job-facts", async (importOriginal) => ({
	...(await importOriginal<typeof import("@core/async-job-facts")>()),
	recordAsyncJobFact: (...args: unknown[]) => recordFactMock(...args),
}));
vi.mock("@core/response-finalization", () => ({ syncBackgroundResponseRequest: (...args: unknown[]) => syncMock(...args), finalizeBackgroundResponse: (...args: unknown[]) => finalizeMock(...args) }));
vi.mock("@core/wallet-reservations", () => ({ releaseWalletReservation: (...args: unknown[]) => releaseMock(...args) }));

import { isOverdueResponseJob, reconcileBackgroundResponseJob, runResponseReconciliationJob } from "./response-reconciliation";

const HOUR = 60 * 60 * 1000;

function job(overrides: Partial<AsyncOperationRecord> = {}, meta: Record<string, unknown> = {}): AsyncOperationRecord {
	return {
		workspaceId: "ws_1",
		kind: "response",
		internalId: "req_abc",
		requestId: "req_abc",
		sessionId: null,
		appId: null,
		provider: "openai",
		nativeId: "resp_123",
		model: "openai/gpt-6.2-sol",
		status: "queued",
		meta: {
			completionWindow: "8h",
			keySource: "gateway",
			byokKeyId: null,
			reservationId: "response_hold:req_abc",
			createdAt: Date.now() - HOUR,
			...meta,
		},
		billedAt: null,
		nextReconcileAt: null,
		reconcileAttempts: 0,
		reconcileLockedAt: null,
		reconcileLockedBy: null,
		lastReconcileError: null,
		createdAt: null,
		updatedAt: null,
		...overrides,
	};
}

function upstream(status: number, body: Record<string, unknown> = {}) {
	return { ok: true, response: new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }) };
}

beforeEach(() => {
	vi.clearAllMocks();
	getJobMock.mockResolvedValue(job());
	syncMock.mockResolvedValue("updated");
	updateReconciliationMock.mockResolvedValue(undefined);
	saveJobMock.mockResolvedValue(undefined);
	markBilledMock.mockResolvedValue(true);
	recordFactMock.mockResolvedValue(true);
	releaseMock.mockResolvedValue({ applied: true, alreadyApplied: false, status: "released" });
});

describe("response reconciliation", () => {
	it("bills a finished job nobody fetched and stops reconciling it", async () => {
		callUpstreamMock.mockResolvedValue(upstream(200, { id: "resp_123", status: "completed", usage: { input_tokens: 10, output_tokens: 5 } }));
		finalizeMock.mockResolvedValue({ status: "completed", charged: true, costNanos: 1234, reason: "captured" });
		getJobMock.mockResolvedValue(job({ status: "completed", billedAt: "2026-11-19T10:00:00Z" }));

		const outcome = await reconcileBackgroundResponseJob(job());

		expect(callUpstreamMock).toHaveBeenCalledWith(expect.objectContaining({ action: "retrieve", nativeId: "resp_123", providerId: "openai" }));
		expect(finalizeMock).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "ws_1", responseId: "req_abc" }));
		expect(outcome).toMatchObject({ polled: true, finalized: true, charged: true });
		expect(updateReconciliationMock).toHaveBeenCalledWith(expect.objectContaining({ nextReconcileAt: null, lastError: null }));
	});

	it("polls a pending job again on the window's interval", async () => {
		callUpstreamMock.mockResolvedValue(upstream(200, { id: "resp_123", status: "in_progress" }));
		finalizeMock.mockResolvedValue({ status: "in_progress", charged: false, costNanos: 0, reason: "not_terminal" });
		const before = Date.now();

		await reconcileBackgroundResponseJob(job());

		const next = Date.parse(updateReconciliationMock.mock.calls[0]![0].nextReconcileAt);
		expect(next - before).toBeGreaterThanOrEqual(299_000);
		expect(next - before).toBeLessThan(310_000);
	});

	it("retries billing with backoff when a terminal job could not be billed", async () => {
		callUpstreamMock.mockResolvedValue(upstream(200, { id: "resp_123", status: "completed" }));
		finalizeMock.mockResolvedValue({ status: "completed", charged: false, costNanos: 0, reason: "settlement_failed" });
		getJobMock.mockResolvedValue(job({ status: "completed" }));

		const outcome = await reconcileBackgroundResponseJob(job());

		expect(outcome.finalized).toBe(false);
		expect(updateReconciliationMock).toHaveBeenCalledWith(expect.objectContaining({ lastError: "finalize_settlement_failed" }));
		expect(updateReconciliationMock.mock.calls[0]![0].nextReconcileAt).not.toBeNull();
	});

	it("cancels a job far past its window and bills what it used", async () => {
		const stale = job({}, { completionWindow: "2h", createdAt: Date.now() - 25 * HOUR });
		expect(isOverdueResponseJob(stale)).toBe(true);
		expect(isOverdueResponseJob(job({}, { completionWindow: "8h", createdAt: Date.now() - 25 * HOUR }))).toBe(false);
		callUpstreamMock.mockResolvedValue(upstream(200, { id: "resp_123", status: "cancelled" }));
		finalizeMock.mockResolvedValue({ status: "cancelled", charged: false, costNanos: 0, reason: "released" });
		getJobMock.mockResolvedValue(job({ status: "cancelled", billedAt: "2026-11-19T10:00:00Z" }));

		const outcome = await reconcileBackgroundResponseJob(stale);

		expect(callUpstreamMock).toHaveBeenCalledWith(expect.objectContaining({ action: "cancel" }));
		expect(outcome).toMatchObject({ cancelledOverdue: true, finalized: true });
		// Recorded as an expiry (not a customer cancel) before finalization writes its own fact.
		expect(recordFactMock).toHaveBeenCalledTimes(1);
		expect(recordFactMock.mock.calls[0][0]).toMatchObject({
			kind: "response", internal_id: "req_abc", async_tier: "background_2h", outcome: "expired", timing_source: "observed", within_window: false,
		});
		expect(recordFactMock.mock.invocationCallOrder[0]).toBeLessThan(finalizeMock.mock.invocationCallOrder[0]!);
	});

	it("records nothing itself when an overdue job finished before the cancel", async () => {
		callUpstreamMock.mockResolvedValue(upstream(200, { id: "resp_123", status: "completed" }));
		finalizeMock.mockResolvedValue({ status: "completed", charged: true, costNanos: 1, reason: "captured" });
		getJobMock.mockResolvedValue(job({ status: "completed", billedAt: "2026-11-19T10:00:00Z" }));

		await reconcileBackgroundResponseJob(job({}, { completionWindow: "2h", createdAt: Date.now() - 25 * HOUR }));

		expect(recordFactMock).not.toHaveBeenCalled();
	});

	describe.each([404, 410])("missing upstream %i", (httpStatus) => {
		beforeEach(() => {
			callUpstreamMock.mockResolvedValue(upstream(httpStatus));
			claimMock.mockResolvedValue([job()]);
		});

		it.each(["reserved_balance_mismatch", "unknown", "held", "captured"])("retries unresolved release %s", async (status) => {
			releaseMock.mockResolvedValue({ status, applied: false, alreadyApplied: status === "captured" });
			expect(await runResponseReconciliationJob()).toMatchObject({ jobsErrored: 1, jobsClosedMissing: 0 });
			expect(updateReconciliationMock).toHaveBeenCalledWith(expect.objectContaining({
				lastError: "release_" + status, nextReconcileAt: expect.any(String),
			}));
			expect(saveJobMock).not.toHaveBeenCalled();
			expect(markBilledMock).not.toHaveBeenCalled();
			expect(webhookMock).not.toHaveBeenCalled();
			expect(recordFactMock).not.toHaveBeenCalled();
		});

		it("does not infer a charge from a price saved before capture", async () => {
			getJobMock.mockResolvedValue(job({ status: "completed" }, { costNanos: 123 }));
			releaseMock.mockResolvedValue({ status: "unknown", applied: false, alreadyApplied: false });
			expect((await runResponseReconciliationJob()).jobsErrored).toBe(1);
			expect(releaseMock).toHaveBeenCalledOnce();
			expect(syncMock).not.toHaveBeenCalled();
			expect(markBilledMock).not.toHaveBeenCalled();
		});

		it.each(["released", "not_found"])("closes after wallet confirms %s", async (status) => {
			releaseMock.mockResolvedValue({ status, applied: false, alreadyApplied: status === "released" });
			expect((await reconcileBackgroundResponseJob(job())).closedMissing).toBe(true);
			expect(webhookMock).toHaveBeenCalledOnce();
		});

		it.each(["response_hold:req_abc", null])("resumes request sync with reservation %s", async (reservationId) => {
			const chargeRequestId = reservationId ? null : "charge:req_abc";
			getJobMock.mockResolvedValue(job({ status: "completed" }, { charged: true, costNanos: 123, reservationId, chargeRequestId }));
			syncMock.mockResolvedValueOnce("not_found");
			expect((await runResponseReconciliationJob()).jobsErrored).toBe(1);
			expect(markBilledMock).not.toHaveBeenCalled();
			expect((await reconcileBackgroundResponseJob(job())).finalized).toBe(true);
			expect(syncMock).toHaveBeenCalledWith(expect.objectContaining({ costNanos: 123, chargeRequestId, status: "completed" }));
			expect(markBilledMock).toHaveBeenCalledOnce();
			expect(releaseMock).not.toHaveBeenCalled();
			expect(saveJobMock).not.toHaveBeenCalled();
			expect(webhookMock).not.toHaveBeenCalled();
		});

		it.each([{ billedAt: "2026-12-24T00:00:00Z" }, { reconcileLockedBy: "other" }, { reconcileAttempts: 2 }])("skips a job changed during polling %o", async (change) => {
			let finish!: (value: ReturnType<typeof upstream>) => void;
			callUpstreamMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
			const pending = reconcileBackgroundResponseJob(job());
			getJobMock.mockResolvedValue(job(change));
			finish(upstream(httpStatus));
			expect((await pending).closedMissing).toBe(false);
			expect(releaseMock).not.toHaveBeenCalled();
			expect(saveJobMock).not.toHaveBeenCalled();
			expect(webhookMock).not.toHaveBeenCalled();
		});
	});

	it("closes a job the provider no longer has and releases its hold", async () => {
		callUpstreamMock.mockResolvedValue(upstream(404, { error: { message: "not found" } }));

		const outcome = await reconcileBackgroundResponseJob(job());

		expect(outcome.closedMissing).toBe(true);
		expect(releaseMock).toHaveBeenCalledWith(expect.objectContaining({ reservationId: "response_hold:req_abc" }));
		expect(saveJobMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: "failed" }));
		expect(markBilledMock).toHaveBeenCalledWith("ws_1", "response", "req_abc");
		expect(finalizeMock).not.toHaveBeenCalled();
		expect(recordFactMock).toHaveBeenCalledWith(expect.objectContaining({
			kind: "response", internal_id: "req_abc", async_tier: "background_8h", outcome: "failed", timing_source: "observed", within_window: false,
		}));
	});

	it("keeps going when one job fails and schedules a retry for it", async () => {
		claimMock.mockResolvedValue([job({ internalId: "req_bad" }), job()]);
		callUpstreamMock
			.mockResolvedValueOnce({ ok: false, reason: "provider_timeout" })
			.mockResolvedValueOnce(upstream(200, { id: "resp_123", status: "queued" }));
		finalizeMock.mockResolvedValue({ status: "queued", charged: false, costNanos: 0, reason: "not_terminal" });

		const summary = await runResponseReconciliationJob({ concurrency: 1 });

		expect(claimMock).toHaveBeenCalledWith(expect.objectContaining({ kind: "response" }));
		expect(summary).toMatchObject({ jobsScanned: 2, jobsPolled: 1, jobsErrored: 1 });
		expect(updateReconciliationMock).toHaveBeenCalledWith(expect.objectContaining({ internalId: "req_bad", lastError: "background_response_provider_timeout" }));
	});
});
