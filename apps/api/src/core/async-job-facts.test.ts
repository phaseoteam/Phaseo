import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AsyncOperationRecord } from "@core/async-operations";
import type { BatchJobRecord } from "@core/batch-jobs";
import type { ResponseJobMeta } from "@core/background-responses";

const upsertMock = vi.fn();
const routeRows: Record<string, Array<{ model_slug: string }>> = {};
const fromMock = vi.fn((table: string) => {
	if (table === "v2_async_job_facts") return { upsert: (...args: unknown[]) => upsertMock(...args) };
	const filters: Record<string, string> = {};
	const chain: any = {
		select: () => chain,
		eq: (column: string, value: string) => { filters[column] = value; return chain; },
		limit: async () => {
			const column = "provider_model_slug" in filters ? "provider_model_slug" : "model_slug";
			return { data: routeRows[`${filters.provider_slug}|${column}|${filters[column]}`] ?? [], error: null };
		},
	};
	return chain;
});
vi.mock("@/runtime/env", () => ({ getSupabaseAdmin: () => ({ from: (table: string) => fromMock(table) }) }));

import {
	buildAsyncJobFact,
	buildBatchJobFact,
	buildResponseJobFact,
	readUpstreamJobTimes,
	recordAsyncJobFact,
	resolveAsyncJobModelSlug,
} from "./async-job-facts";

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse("2026-11-19T10:00:00Z");

beforeEach(() => {
	vi.clearAllMocks();
	for (const key of Object.keys(routeRows)) delete routeRows[key];
	upsertMock.mockResolvedValue({ error: null });
});

describe("readUpstreamJobTimes", () => {
	it("reads OpenAI responses and batches (unix seconds), starting at created_at", () => {
		expect(readUpstreamJobTimes("openai", { created_at: 1_763_546_400, completed_at: 1_763_550_000 }))
			.toEqual({ startedAtMs: 1_763_546_400_000, completedAtMs: 1_763_550_000_000 });
		expect(readUpstreamJobTimes("openai", { created_at: 100, in_progress_at: 200, failed_at: 300, completed_at: null }))
			.toEqual({ startedAtMs: 100_000, completedAtMs: 300_000 });
		expect(readUpstreamJobTimes("openai", { created_at: 100, expired_at: 500 }).completedAtMs).toBe(500_000);
		expect(readUpstreamJobTimes("openai", { created_at: 100, cancelled_at: 400 }).completedAtMs).toBe(400_000);
		expect(readUpstreamJobTimes("openai", { status: "queued", created_at: 100, completed_at: null }))
			.toEqual({ startedAtMs: 100_000, completedAtMs: null });
	});
	it("reads Anthropic (ISO created_at / ended_at)", () => {
		expect(readUpstreamJobTimes("anthropic", { created_at: "2026-11-19T10:00:00Z", ended_at: "2026-11-19T11:30:00Z" }))
			.toEqual({ startedAtMs: T0, completedAtMs: T0 + 1.5 * HOUR });
	});
	it("reads Google (createTime / endTime at the top level or in metadata)", () => {
		expect(readUpstreamJobTimes("google-vertex", { createTime: "2026-11-19T10:00:00Z", endTime: "2026-11-19T12:00:00.500Z" }))
			.toEqual({ startedAtMs: T0, completedAtMs: T0 + 2 * HOUR + 500 });
		expect(readUpstreamJobTimes("google-ai-studio", { metadata: { createTime: "2026-11-19T10:00:00Z", endTime: "2026-11-19T10:05:00Z" } }))
			.toEqual({ startedAtMs: T0, completedAtMs: T0 + 5 * 60 * 1000 });
	});
	it("ignores missing, empty and invalid values", () => {
		expect(readUpstreamJobTimes("openai", null)).toEqual({ startedAtMs: null, completedAtMs: null });
		expect(readUpstreamJobTimes("openai", { created_at: "not a date", completed_at: 0 })).toEqual({ startedAtMs: null, completedAtMs: null });
	});
});

describe("buildAsyncJobFact", () => {
	const base = {
		workspaceId: "ws", kind: "response" as const, internalId: "req_1", providerSlug: "openai",
		modelSlug: "openai/gpt-6.2-sol", apiModelId: "gpt-6.2-sol", completionWindow: "2h",
		asyncTier: "background_2h" as const, submittedAtMs: T0,
	};
	it("prefers upstream timestamps and measures the window", () => {
		const fact = buildAsyncJobFact({
			...base, outcome: "completed",
			upstream: { startedAtMs: T0 + 500, completedAtMs: T0 + 500 + 90 * 60 * 1000 },
			observedAtMs: T0 + 3 * HOUR,
		});
		expect(fact).toMatchObject({ turnaround_ms: 90 * 60 * 1000, timing_source: "upstream", window_ms: 2 * HOUR, within_window: true });
		expect(fact.upstream_started_at).toBe(new Date(T0 + 500).toISOString());
	});
	it("falls back to observed time and marks a late job outside its window", () => {
		const fact = buildAsyncJobFact({ ...base, outcome: "completed", upstream: { startedAtMs: T0, completedAtMs: null }, observedAtMs: T0 + 3 * HOUR });
		expect(fact).toMatchObject({ turnaround_ms: 3 * HOUR, timing_source: "observed", within_window: false, upstream_completed_at: null });
	});
	it("nulls a negative turnaround and leaves soonest without a window", () => {
		const fact = buildAsyncJobFact({
			...base, asyncTier: "background_soonest", completionWindow: "soonest", outcome: "completed",
			upstream: { startedAtMs: T0 + 1000, completedAtMs: T0 }, observedAtMs: T0 + 5000,
		});
		expect(fact).toMatchObject({ turnaround_ms: null, timing_source: null, window_ms: null, within_window: null });
	});
	it("counts a job that never finished as outside its window", () => {
		const fact = buildAsyncJobFact({ ...base, outcome: "expired", upstream: { startedAtMs: null, completedAtMs: null }, observedAtMs: T0 + HOUR });
		expect(fact).toMatchObject({ outcome: "expired", within_window: false, timing_source: "observed" });
	});
});

function responseRecord(meta: Partial<ResponseJobMeta> = {}, extra: Partial<AsyncOperationRecord> = {}) {
	const record: AsyncOperationRecord = {
		workspaceId: "ws", kind: "response", internalId: "req_1", requestId: "req_1", sessionId: null, appId: null,
		provider: "openai", nativeId: "resp_1", model: "openai/gpt-6.2-sol", status: "in_progress",
		meta: { completionWindow: "8h", apiModelId: "openai/gpt-6.2-sol", providerModelSlug: "gpt-6.2-sol", gatewayModel: "openai/gpt-6.2-sol", createdAt: T0, ...meta },
		billedAt: null, nextReconcileAt: null, reconcileAttempts: 0, reconcileLockedAt: null, reconcileLockedBy: null,
		lastReconcileError: null, createdAt: null, updatedAt: null, ...extra,
	};
	return { record, meta: record.meta as unknown as ResponseJobMeta };
}

describe("buildResponseJobFact", () => {
	it("builds the row for a finished background response", () => {
		const { record, meta } = responseRecord();
		const fact = buildResponseJobFact({
			record, meta, status: "completed",
			upstream: { status: "completed", created_at: T0 / 1000 + 1, completed_at: T0 / 1000 + 1 + 4 * 3600 },
			observedAtMs: T0 + 5 * HOUR,
		});
		expect(fact).toEqual({
			workspace_id: "ws", kind: "response", internal_id: "req_1", provider_slug: "openai",
			model_slug: "openai/gpt-6.2-sol", api_model_id: "openai/gpt-6.2-sol",
			async_tier: "background_8h", completion_window: "8h", outcome: "completed", request_count: 1,
			submitted_at: new Date(T0).toISOString(),
			upstream_started_at: new Date(T0 + 1000).toISOString(),
			upstream_completed_at: new Date(T0 + 1000 + 4 * HOUR).toISOString(),
			observed_completed_at: new Date(T0 + 5 * HOUR).toISOString(),
			turnaround_ms: 4 * HOUR, timing_source: "upstream", window_ms: 8 * HOUR, within_window: true,
		});
	});
	it("maps statuses and a null window to soonest", () => {
		const { record, meta } = responseRecord({ completionWindow: null });
		const build = (status: string) => buildResponseJobFact({ record, meta, status, upstream: {}, observedAtMs: T0 + 60_000 });
		expect(build("canceled")).toMatchObject({ outcome: "cancelled", async_tier: "background_soonest", completion_window: "soonest", window_ms: null });
		expect(build("incomplete")?.outcome).toBe("incomplete");
		expect(build("failed")?.outcome).toBe("failed");
		expect(build("in_progress")).toBeNull();
	});
	it("takes the reconciler's outcome over the status", () => {
		const { record, meta } = responseRecord();
		expect(buildResponseJobFact({ record, meta, status: "cancelled", upstream: null, observedAtMs: T0 + 49 * HOUR, outcome: "expired" }))
			.toMatchObject({ outcome: "expired", timing_source: "observed", turnaround_ms: 49 * HOUR, within_window: false });
	});
});

function batchRecord(meta: Record<string, unknown> = {}, extra: Partial<BatchJobRecord> = {}): BatchJobRecord {
	return {
		workspaceId: "ws", batchId: "batch_1", requestId: "req_b", sessionId: null, appId: null, nativeId: "batch_native",
		provider: "openai", model: "gpt-6.2-sol", status: "completed", billedAt: null,
		meta: { provider: "openai", model: "gpt-6.2-sol", completionWindow: "24h", createdAt: T0, providerDispatchedAtMs: T0 + 2000, requestCounts: { total: 40, completed: 39, failed: 1 }, ...meta } as any,
		nextReconcileAt: null, reconcileAttempts: 0, updatedAt: null, createdAt: null, ...extra,
	};
}

describe("buildBatchJobFact", () => {
	it("uses the provider's created/completed times", () => {
		const fact = buildBatchJobFact({
			record: batchRecord({ providerCreatedAtMs: T0 + 3000, providerCompletedAtMs: T0 + 3000 + 6 * HOUR }),
			status: "completed", observedAtMs: T0 + 7 * HOUR, modelSlug: "openai/gpt-6.2-sol",
		});
		expect(fact).toMatchObject({
			kind: "batch", internal_id: "batch_1", provider_slug: "openai", model_slug: "openai/gpt-6.2-sol", api_model_id: "gpt-6.2-sol",
			async_tier: "batch", completion_window: "24h", outcome: "completed", request_count: 40,
			turnaround_ms: 6 * HOUR, timing_source: "upstream", window_ms: 24 * HOUR, within_window: true,
		});
	});
	it("falls back to the dispatch time and observed completion", () => {
		const fact = buildBatchJobFact({ record: batchRecord(), status: "expired", observedAtMs: T0 + 2000 + 25 * HOUR, modelSlug: null });
		expect(fact).toMatchObject({ outcome: "expired", turnaround_ms: 25 * HOUR, timing_source: "observed", within_window: false, model_slug: null });
	});
	it("skips batch file rows and non-terminal statuses", () => {
		expect(buildBatchJobFact({ record: batchRecord({}, { batchId: "__file__:file_1" }), status: "completed", observedAtMs: T0, modelSlug: null })).toBeNull();
		expect(buildBatchJobFact({ record: batchRecord(), status: "in_progress", observedAtMs: T0, modelSlug: null })).toBeNull();
	});
});

describe("resolveAsyncJobModelSlug", () => {
	it("maps a provider model id to the one Phaseo model it serves", async () => {
		routeRows["openai|provider_model_slug|gpt-6.2-sol"] = [{ model_slug: "openai/gpt-6.2-sol" }, { model_slug: "openai/gpt-6.2-sol" }];
		await expect(resolveAsyncJobModelSlug("openai", "gpt-6.2-sol")).resolves.toBe("openai/gpt-6.2-sol");
	});
	it("accepts a Phaseo slug and refuses an ambiguous id", async () => {
		routeRows["openai|model_slug|openai/gpt-6.2-sol"] = [{ model_slug: "openai/gpt-6.2-sol" }];
		await expect(resolveAsyncJobModelSlug("openai", "openai/gpt-6.2-sol")).resolves.toBe("openai/gpt-6.2-sol");
		routeRows["together|provider_model_slug|shared"] = [{ model_slug: "a/x" }, { model_slug: "b/y" }];
		await expect(resolveAsyncJobModelSlug("together", "shared")).resolves.toBeNull();
	});
});

describe("recordAsyncJobFact", () => {
	it("writes once, ignoring a duplicate", async () => {
		const row = buildBatchJobFact({ record: batchRecord(), status: "completed", observedAtMs: T0 + HOUR, modelSlug: null })!;
		await expect(recordAsyncJobFact(row)).resolves.toBe(true);
		expect(upsertMock).toHaveBeenCalledWith(row, { onConflict: "workspace_id,kind,internal_id", ignoreDuplicates: true });
	});
	it("never throws", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		upsertMock.mockResolvedValue({ error: { message: "boom" } });
		const row = buildBatchJobFact({ record: batchRecord(), status: "completed", observedAtMs: T0 + HOUR, modelSlug: null });
		await expect(recordAsyncJobFact(row)).resolves.toBe(false);
		upsertMock.mockRejectedValue(new Error("network"));
		await expect(recordAsyncJobFact(row)).resolves.toBe(false);
		expect(errorSpy).toHaveBeenCalledWith("async_job_fact_record_failed", expect.objectContaining({ kind: "batch", internalId: "batch_1" }));
		await expect(recordAsyncJobFact(null)).resolves.toBe(false);
		errorSpy.mockRestore();
	});
});
