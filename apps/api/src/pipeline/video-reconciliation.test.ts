import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchVideoProviderStatusMock = vi.fn();
const finalizeVideoJobMock = vi.fn();
const listPendingVideoJobsMock = vi.fn();
const updateVideoJobReconciliationMock = vi.fn();
const dispatchVideoWebhookEventInBackgroundMock = vi.fn();

vi.mock("@core/video-reconciliation", () => ({
	fetchVideoProviderStatus: (...args: unknown[]) => fetchVideoProviderStatusMock(...args),
}));

vi.mock("@core/video-finalization", () => ({
	finalizeVideoJob: (...args: unknown[]) => finalizeVideoJobMock(...args),
}));

vi.mock("@core/video-jobs", () => ({
	listPendingVideoJobs: (...args: unknown[]) => listPendingVideoJobsMock(...args),
	updateVideoJobReconciliation: (...args: unknown[]) => updateVideoJobReconciliationMock(...args),
}));

vi.mock("@core/video-user-webhooks", () => ({
	dispatchVideoWebhookEventInBackground: (...args: unknown[]) => dispatchVideoWebhookEventInBackgroundMock(...args),
}));

import { runVideoReconciliationJob } from "./video-reconciliation";

function makeJob(overrides: Record<string, unknown>) {
	return {
		workspaceId: "ws_video_reconcile",
		videoId: "video_123",
		requestId: "req_video_123",
		sessionId: null,
		appId: null,
		nativeId: "native_video_123",
		provider: "runway",
		model: "runway/gen4_turbo",
		status: "in_progress",
		billedAt: null,
		meta: {
			provider: "runway",
			model: "runway/gen4_turbo",
			seconds: 5,
			resolution: "720p",
			quality: "standard",
			reservationId: "video_hold:video_123",
			reservedNanos: 100_000_000,
			reservationStatus: "held",
		},
		updatedAt: null,
		createdAt: null,
		...overrides,
	};
}

describe("runVideoReconciliationJob", () => {
	it.each(["submitting", "unknown"])("retains %s submissions without inventing a provider task id", async (submissionState) => {
		listPendingVideoJobsMock.mockResolvedValue([makeJob({ nativeId: null, meta: { provider: "atlascloud", submissionState } })]);
		const result = await runVideoReconciliationJob();
		expect(result.jobsErrored).toBe(1);
		expect(fetchVideoProviderStatusMock).not.toHaveBeenCalled();
		expect(finalizeVideoJobMock).not.toHaveBeenCalled();
		expect(updateVideoJobReconciliationMock).toHaveBeenCalled();
	});
	beforeEach(() => {
		fetchVideoProviderStatusMock.mockReset();
		finalizeVideoJobMock.mockReset();
		listPendingVideoJobsMock.mockReset();
		updateVideoJobReconciliationMock.mockReset().mockResolvedValue(undefined);
		dispatchVideoWebhookEventInBackgroundMock.mockReset();
	});

	it.each([
		["completed", "pricing_error", 1, 120],
		["in_progress", "pricing_error", 20, 1800],
		["completed", "unexpected_zero_cost", 0, 60],
		["in_progress", "native_cost_missing", 2, 240],
	] as const)("backs off %s jobs with %s so the next due job can run", async (status, reason, reconcileAttempts, delay) => {
		const now = Date.parse("2026-12-24T00:00:00Z");
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		try {
			const stuck = makeJob({ status, reconcileAttempts });
			const due = makeJob({ videoId: "video_due", status: "completed" });
			const retries = new Map<string, number>();
			listPendingVideoJobsMock.mockImplementation(async (limit: number) =>
				[stuck, due].filter(job => (retries.get(job.videoId) ?? 0) <= now).slice(0, limit));
			updateVideoJobReconciliationMock.mockImplementation(async ({ videoId, nextReconcileAt }) => {
				if (nextReconcileAt) retries.set(videoId, Date.parse(nextReconcileAt));
				else retries.delete(videoId);
			});
			fetchVideoProviderStatusMock.mockResolvedValue({ providerId: "runway", status: "completed" });
			finalizeVideoJobMock.mockResolvedValueOnce({ status: "completed", charged: false, reason })
				.mockResolvedValueOnce({ status: "completed", charged: true });

			expect(await runVideoReconciliationJob({ limit: 1 })).toMatchObject({
				jobsErrored: 1, jobsCompleted: 0, jobsCharged: 0, jobsUpdated: 0,
			});
			expect(updateVideoJobReconciliationMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
				workspaceId: stuck.workspaceId, videoId: stuck.videoId,
				nextReconcileAt: new Date(now + delay * 1000).toISOString(), lastError: reason,
			}));
			if (status === "completed") {
				expect(dispatchVideoWebhookEventInBackgroundMock).not.toHaveBeenCalled();
			} else {
				expect(dispatchVideoWebhookEventInBackgroundMock).toHaveBeenCalledExactlyOnceWith({
					workspaceId: stuck.workspaceId, videoId: stuck.videoId,
					eventType: "video.status_changed", previousStatus: status, currentStatus: "completed",
					deliveryKey: "video.status_changed:in_progress:completed",
				});
			}
			expect(await runVideoReconciliationJob({ limit: 1 })).toMatchObject({ jobsCharged: 1, jobsCompleted: 1 });
			expect(finalizeVideoJobMock.mock.calls.map(([job]) => job.videoId)).toEqual([stuck.videoId, due.videoId]);
			expect(fetchVideoProviderStatusMock).toHaveBeenCalledTimes(status === "completed" ? 0 : 1);
		} finally {
			clock.mockRestore();
		}
	});

	it("does not replay completion when a billing retry finds the job already billed", async () => {
		listPendingVideoJobsMock.mockResolvedValue([makeJob({ status: "completed" })]);
		finalizeVideoJobMock.mockResolvedValue({ status: "completed", charged: false, reason: "already_billed" });
		expect(await runVideoReconciliationJob()).toMatchObject({ jobsErrored: 0, jobsCharged: 0 });
		expect(dispatchVideoWebhookEventInBackgroundMock).not.toHaveBeenCalled();
	});

	it("finalizes provider-cancelled jobs with the cancelled lifecycle and webhook event", async () => {
		const operationLog: string[] = [];
		listPendingVideoJobsMock.mockResolvedValue([makeJob({ videoId: "video_cancel_polled" })]);
		fetchVideoProviderStatusMock.mockResolvedValue({
			status: "cancelled",
			providerId: "runway",
			model: "runway/gen4_turbo",
			seconds: 5,
			requestOptions: { resolution: "720p", quality: "standard" },
			metaPatch: { providerTaskId: "native_video_123" },
		});
		finalizeVideoJobMock.mockImplementation(async (args) => {
			operationLog.push(`finalize:${args.videoId}:${args.status}`);
			return { status: "cancelled", charged: false, reason: "released" };
		});
		dispatchVideoWebhookEventInBackgroundMock.mockImplementation((args) => {
			operationLog.push(`webhook:${args.videoId}:${args.eventType}`);
		});

		const summary = await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(fetchVideoProviderStatusMock).toHaveBeenCalledTimes(1);
		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_video_reconcile",
			videoId: "video_cancel_polled",
			providerId: "runway",
			status: "cancelled",
			metaPatch: expect.objectContaining({
				lastPolledAt: expect.any(String),
				polledStatus: "cancelled",
				lastReconciledAt: expect.any(String),
			}),
		}));
		expect(dispatchVideoWebhookEventInBackgroundMock).toHaveBeenCalledWith({
			workspaceId: "ws_video_reconcile",
			videoId: "video_cancel_polled",
			eventType: "video.cancelled",
		});
		expect(operationLog).toEqual([
			"finalize:video_cancel_polled:cancelled",
			"webhook:video_cancel_polled:video.status_changed",
			"webhook:video_cancel_polled:video.cancelled",
		]);
		expect(summary).toMatchObject({
			jobsScanned: 1,
			jobsPolled: 1,
			jobsCancelled: 1,
			jobsExpired: 0,
			jobsCharged: 0,
		});
	});

	it("finalizes already-cancelled unbilled jobs without polling upstream", async () => {
		listPendingVideoJobsMock.mockResolvedValue([makeJob({
			videoId: "video_cancel_stored",
			status: "cancelled",
		})]);
		finalizeVideoJobMock.mockResolvedValue({ status: "cancelled", charged: false, reason: "released" });

		const summary = await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(fetchVideoProviderStatusMock).not.toHaveBeenCalled();
		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_video_reconcile",
			videoId: "video_cancel_stored",
			status: "cancelled",
			metaPatch: expect.objectContaining({
				reconciledFromStatus: "cancelled",
			}),
		}));
		expect(dispatchVideoWebhookEventInBackgroundMock).toHaveBeenCalledWith({
			workspaceId: "ws_video_reconcile",
			videoId: "video_cancel_stored",
			eventType: "video.cancelled",
		});
		expect(summary.jobsCancelled).toBe(1);
	});

	it("uses the finalized status for already-terminal video records", async () => {
		listPendingVideoJobsMock.mockResolvedValue([makeJob({
			videoId: "video_stale_terminal",
			status: "completed",
		})]);
		finalizeVideoJobMock.mockResolvedValue({ status: "failed", charged: false, reason: "stale_terminal_status" });

		const summary = await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(fetchVideoProviderStatusMock).not.toHaveBeenCalled();
		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_video_reconcile",
			videoId: "video_stale_terminal",
			status: "completed",
		}));
		expect(dispatchVideoWebhookEventInBackgroundMock).toHaveBeenCalledWith({
			workspaceId: "ws_video_reconcile",
			videoId: "video_stale_terminal",
			eventType: "video.failed",
		});
		expect(summary).toMatchObject({
			jobsCompleted: 0,
			jobsFailed: 1,
			jobsCancelled: 0,
			jobsExpired: 0,
		});
	});

	it("repairs stale LTX audio billing metadata on terminal retries", async () => {
		listPendingVideoJobsMock.mockResolvedValue([makeJob({
			videoId: "video_ltx_audio_terminal_retry",
			provider: "ltx",
			model: "ltx-2-5-pro",
			status: "completed",
			meta: {
				provider: "ltx",
				model: "ltx-2-5-pro",
				seconds: 2,
				resolution: "1920x1080",
				inputAudioSeconds: 2,
				ltxEndpoint: "audio-to-video",
			},
		})]);
		finalizeVideoJobMock.mockResolvedValue({ status: "completed", charged: true, reason: "charged" });

		await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			videoId: "video_ltx_audio_terminal_retry",
			seconds: 2,
			requestOptions: expect.objectContaining({
				input_audio_seconds: 20,
				mode: "audio-to-video",
			}),
		}));
	});

	it("repairs missing LTX audio duration metadata on terminal retries", async () => {
		listPendingVideoJobsMock.mockResolvedValue([makeJob({
			videoId: "video_ltx_audio_missing_duration",
			provider: "ltx",
			model: "ltx-2-5-pro",
			status: "completed",
			meta: {
				provider: "ltx",
				model: "ltx-2-5-pro",
				seconds: 2,
				resolution: "1920x1080",
				ltxEndpoint: "audio-to-video",
			},
		})]);
		finalizeVideoJobMock.mockResolvedValue({ status: "completed", charged: true, reason: "charged" });

		await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			videoId: "video_ltx_audio_missing_duration",
			requestOptions: expect.objectContaining({
				input_audio_seconds: 20,
				mode: "audio-to-video",
			}),
		}));
	});

	it("dispatches progress webhooks from in-progress provider polling", async () => {
		const operationLog: string[] = [];
		listPendingVideoJobsMock.mockResolvedValue([makeJob({ videoId: "video_progress_polled" })]);
		fetchVideoProviderStatusMock.mockResolvedValue({
			status: "in_progress",
			providerId: "openai",
			model: "openai/sora",
			seconds: 8,
			progress: 42,
			requestOptions: { resolution: "720p", quality: "standard" },
			metaPatch: { providerTaskId: "native_video_progress" },
		});
		finalizeVideoJobMock.mockImplementation(async (args) => {
			operationLog.push(`finalize:${args.videoId}:${args.status}`);
			return { status: "in_progress", charged: false, reason: "not_terminal" };
		});
		dispatchVideoWebhookEventInBackgroundMock.mockImplementation((args) => {
			operationLog.push(`webhook:${args.videoId}:${args.eventType}`);
		});

		const summary = await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(fetchVideoProviderStatusMock).toHaveBeenCalledTimes(1);
		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_video_reconcile",
			videoId: "video_progress_polled",
			providerId: "openai",
			status: "in_progress",
			model: "openai/sora",
			seconds: 8,
			requestOptions: { resolution: "720p", quality: "standard" },
			metaPatch: expect.objectContaining({
				providerTaskId: "native_video_progress",
				progress: 42,
				progressSource: "provider",
				lastPolledAt: expect.any(String),
				polledStatus: "in_progress",
				lastReconciledAt: expect.any(String),
			}),
		}));
		expect(dispatchVideoWebhookEventInBackgroundMock).toHaveBeenCalledTimes(1);
		expect(dispatchVideoWebhookEventInBackgroundMock).toHaveBeenCalledWith({
			workspaceId: "ws_video_reconcile",
			videoId: "video_progress_polled",
			eventType: "video.progress",
			progress: 42,
		});
		expect(operationLog).toEqual([
			"finalize:video_progress_polled:in_progress",
			"webhook:video_progress_polled:video.progress",
		]);
		expect(summary).toMatchObject({
			jobsScanned: 1,
			jobsPolled: 1,
			jobsUpdated: 1,
			jobsCompleted: 0,
			jobsFailed: 0,
			jobsCancelled: 0,
			jobsExpired: 0,
			jobsCharged: 0,
		});
	});

	it("does not dispatch progress webhooks when progress metadata persistence fails", async () => {
		listPendingVideoJobsMock.mockResolvedValue([makeJob({ videoId: "video_progress_store_failed" })]);
		fetchVideoProviderStatusMock.mockResolvedValue({
			status: "in_progress",
			providerId: "openai",
			model: "openai/sora",
			seconds: 8,
			progress: 67,
			requestOptions: { resolution: "720p", quality: "standard" },
			metaPatch: { providerTaskId: "native_video_progress_failed" },
		});
		finalizeVideoJobMock.mockRejectedValue(new Error("async operation store unavailable"));

		const summary = await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(fetchVideoProviderStatusMock).toHaveBeenCalledTimes(1);
		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_video_reconcile",
			videoId: "video_progress_store_failed",
			providerId: "openai",
			status: "in_progress",
			metaPatch: expect.objectContaining({
				providerTaskId: "native_video_progress_failed",
				progress: 67,
				progressSource: "provider",
				lastPolledAt: expect.any(String),
				polledStatus: "in_progress",
				lastReconciledAt: expect.any(String),
			}),
		}));
		expect(dispatchVideoWebhookEventInBackgroundMock).not.toHaveBeenCalled();
		expect(summary).toMatchObject({
			jobsScanned: 1,
			jobsPolled: 1,
			jobsUpdated: 0,
			jobsErrored: 1,
		});
	});

	it("finalizes expired jobs as expired and emits the expired webhook", async () => {
		const operationLog: string[] = [];
		listPendingVideoJobsMock.mockResolvedValue([makeJob({ videoId: "video_expired" })]);
		fetchVideoProviderStatusMock.mockResolvedValue({
			status: "expired",
			providerId: "x-ai",
			model: "x-ai/grok-imagine-video",
			seconds: 6,
			requestOptions: { resolution: "720p" },
		});
		finalizeVideoJobMock.mockImplementation(async (args) => {
			operationLog.push(`finalize:${args.videoId}:${args.status}`);
			return { status: "expired", charged: false, reason: "released" };
		});
		dispatchVideoWebhookEventInBackgroundMock.mockImplementation((args) => {
			operationLog.push(`webhook:${args.videoId}:${args.eventType}`);
		});

		const summary = await runVideoReconciliationJob({ limit: 10, concurrency: 1 });

		expect(finalizeVideoJobMock).toHaveBeenCalledWith(expect.objectContaining({
			videoId: "video_expired",
			providerId: "x-ai",
			status: "expired",
			metaPatch: expect.objectContaining({
				lastPolledAt: expect.any(String),
				polledStatus: "expired",
				lastReconciledAt: expect.any(String),
			}),
		}));
		expect(dispatchVideoWebhookEventInBackgroundMock).toHaveBeenCalledWith({
			workspaceId: "ws_video_reconcile",
			videoId: "video_expired",
			eventType: "video.expired",
		});
		expect(operationLog).toEqual([
			"finalize:video_expired:expired",
			"webhook:video_expired:video.status_changed",
			"webhook:video_expired:video.expired",
		]);
		expect(summary).toMatchObject({
			jobsExpired: 1,
			jobsFailed: 0,
		});
	});
});
