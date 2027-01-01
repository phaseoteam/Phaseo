// Purpose: Record how long async jobs (background Responses, provider Batch jobs) take to finish.
// Why: Live latency (v2_request_facts) only sees the submit round-trip of an async job. The
//      provider table needs time to result (submit -> completed) per model x provider x async
//      tier, and the share of jobs that finished inside their completion window.
// How: One public.v2_async_job_facts row per job, written once when the job reaches a terminal
//      status (unique on workspace_id, kind, internal_id; later writes are ignored). Turnaround
//      uses the provider's own created/completed timestamps when both are present, otherwise the
//      gateway's submit and observe times. get_v2_model_provider_async_turnaround aggregates.
//      Recording never throws: a lost fact must not block billing.

import type { AsyncOperationRecord } from "@core/async-operations";
import type { ResponseJobMeta } from "@core/background-responses";
import type { BatchJobRecord } from "@core/batch-jobs";
import { getSupabaseAdmin } from "@/runtime/env";

export type AsyncJobKind = "response" | "batch";
export type AsyncJobTier = "background_soonest" | "background_2h" | "background_8h" | "batch";
export type AsyncJobOutcome = "completed" | "failed" | "expired" | "cancelled" | "incomplete";

export type AsyncJobFactRow = {
	workspace_id: string;
	kind: AsyncJobKind;
	internal_id: string;
	provider_slug: string;
	model_slug: string | null;
	api_model_id: string | null;
	async_tier: AsyncJobTier;
	completion_window: string | null;
	outcome: AsyncJobOutcome;
	request_count: number | null;
	submitted_at: string;
	upstream_started_at: string | null;
	upstream_completed_at: string | null;
	observed_completed_at: string;
	turnaround_ms: number | null;
	timing_source: "upstream" | "observed" | null;
	window_ms: number | null;
	within_window: boolean | null;
};

export type UpstreamJobTimes = { startedAtMs: number | null; completedAtMs: number | null };

const HOUR_MS = 60 * 60 * 1000;
// core/batch-jobs stores uploaded batch files as kind "batch" rows under this prefix; they are not jobs.
const BATCH_FILE_INTERNAL_PREFIX = "__file__:";
const DEFAULT_BATCH_WINDOW_MS = 24 * HOUR_MS;
// Unix seconds below this are seconds; at or above it, milliseconds (1e11 s is year 5138).
const SECONDS_CUTOFF = 1e11;

function finiteMs(value: unknown): number | null {
	if (typeof value === "number") {
		if (!Number.isFinite(value) || value <= 0) return null;
		return value < SECONDS_CUTOFF ? Math.round(value * 1000) : Math.round(value);
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return null;
		if (/^\d+(\.\d+)?$/.test(trimmed)) return finiteMs(Number(trimmed));
		const parsed = Date.parse(trimmed);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	}
	return null;
}

function firstMs(...values: unknown[]): number | null {
	for (const value of values) {
		const ms = finiteMs(value);
		if (ms !== null) return ms;
	}
	return null;
}

/**
 * The provider's own submit and finish times for a job, in epoch ms. Start is when the provider
 * accepted the job (`created_at`), not when it began running (`in_progress_at`), so queueing
 * counts toward time to result. Handles OpenAI-shaped Responses and Batches (unix seconds:
 * `completed_at`, else `failed_at` / `expired_at` / `cancelled_at`), Anthropic message batches
 * (ISO `created_at` / `ended_at`) and Google batches (ISO `createTime` / `endTime`, top level or
 * under `metadata`). `providerId` is accepted for provider-specific shapes; none needs it yet.
 */
export function readUpstreamJobTimes(_providerId: string | null | undefined, payload: unknown): UpstreamJobTimes {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return { startedAtMs: null, completedAtMs: null };
	}
	const source = payload as Record<string, any>;
	const metadata = source.metadata && typeof source.metadata === "object" && !Array.isArray(source.metadata)
		? source.metadata as Record<string, unknown>
		: {};
	return {
		startedAtMs: firstMs(source.created_at, source.createTime, source.create_time, metadata.createTime, metadata.create_time),
		completedAtMs: firstMs(
			source.completed_at,
			source.ended_at,
			source.endTime,
			source.end_time,
			metadata.endTime,
			metadata.end_time,
			source.failed_at,
			source.expired_at,
			source.cancelled_at,
			source.canceled_at,
		),
	};
}

export function asyncOutcomeFromStatus(status: unknown): AsyncJobOutcome | null {
	switch (String(status ?? "").trim().toLowerCase()) {
		case "completed":
		case "succeeded":
			return "completed";
		case "incomplete":
			return "incomplete";
		case "failed":
		case "errored":
			return "failed";
		case "expired":
			return "expired";
		case "cancelled":
		case "canceled":
			return "cancelled";
		default:
			return null;
	}
}

export function responseAsyncTier(completionWindow: unknown): AsyncJobTier {
	if (completionWindow === "2h") return "background_2h";
	if (completionWindow === "8h") return "background_8h";
	return "background_soonest";
}

/** The window a job aims to finish in: 2h / 8h for discounted responses, the batch window (24h default). */
export function asyncWindowMs(tier: AsyncJobTier, completionWindow?: string | null): number | null {
	if (tier === "background_2h") return 2 * HOUR_MS;
	if (tier === "background_8h") return 8 * HOUR_MS;
	if (tier === "batch") {
		const match = /^(\d+)\s*h$/i.exec(String(completionWindow ?? "").trim());
		const hours = match ? Number(match[1]) : 0;
		return hours > 0 ? hours * HOUR_MS : DEFAULT_BATCH_WINDOW_MS;
	}
	return null;
}

function iso(ms: number | null): string | null {
	return ms === null ? null : new Date(ms).toISOString();
}

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Builds the fact row. Turnaround is upstream completion - upstream start when the provider
 * reported both; otherwise observed completion - fallback start (the two clocks are never mixed).
 * A negative or uncomputable turnaround is null. within_window is null without a window; a job
 * that did not finish (failed, expired, cancelled) is outside it.
 */
export function buildAsyncJobFact(input: {
	workspaceId: string;
	kind: AsyncJobKind;
	internalId: string;
	providerSlug: string;
	modelSlug: string | null;
	apiModelId: string | null;
	asyncTier: AsyncJobTier;
	completionWindow: string | null;
	outcome: AsyncJobOutcome;
	requestCount?: number | null;
	submittedAtMs: number;
	fallbackStartMs?: number | null;
	upstream: UpstreamJobTimes;
	observedAtMs: number;
}): AsyncJobFactRow {
	const { startedAtMs, completedAtMs } = input.upstream;
	let turnaround: number | null;
	let timingSource: AsyncJobFactRow["timing_source"];
	if (startedAtMs !== null && completedAtMs !== null) {
		turnaround = completedAtMs - startedAtMs;
		timingSource = "upstream";
	} else {
		turnaround = input.observedAtMs - (input.fallbackStartMs ?? input.submittedAtMs);
		timingSource = "observed";
	}
	if (!Number.isFinite(turnaround) || turnaround < 0) {
		turnaround = null;
		timingSource = null;
	} else {
		turnaround = Math.round(turnaround);
	}
	const windowMs = asyncWindowMs(input.asyncTier, input.completionWindow);
	const finished = input.outcome === "completed" || input.outcome === "incomplete";
	const withinWindow = windowMs === null
		? null
		: !finished
			? false
			: turnaround === null ? null : turnaround <= windowMs;
	const requestCount = typeof input.requestCount === "number" && Number.isFinite(input.requestCount) && input.requestCount >= 0
		? Math.trunc(input.requestCount)
		: null;
	return {
		workspace_id: input.workspaceId,
		kind: input.kind,
		internal_id: input.internalId,
		provider_slug: input.providerSlug,
		model_slug: input.modelSlug ? input.modelSlug.trim().toLowerCase() : null,
		api_model_id: input.apiModelId,
		async_tier: input.asyncTier,
		completion_window: input.completionWindow,
		outcome: input.outcome,
		request_count: requestCount,
		submitted_at: new Date(input.submittedAtMs).toISOString(),
		upstream_started_at: iso(startedAtMs),
		upstream_completed_at: iso(completedAtMs),
		observed_completed_at: new Date(input.observedAtMs).toISOString(),
		turnaround_ms: turnaround,
		timing_source: timingSource,
		window_ms: windowMs,
		within_window: withinWindow,
	};
}

/**
 * The fact for a background response reaching a terminal status. `model_slug` is the gateway
 * model (ctx.model, the same slug v2_request_facts.routed_model_slug carries); `api_model_id` is
 * the route's API model id. `outcome` overrides the status (the reconciler's overdue cancel is an
 * expiry, a job the provider lost is a failure).
 */
export function buildResponseJobFact(args: {
	record: AsyncOperationRecord;
	meta: ResponseJobMeta;
	status: unknown;
	upstream: unknown;
	observedAtMs: number;
	outcome?: AsyncJobOutcome;
}): AsyncJobFactRow | null {
	const outcome = args.outcome ?? asyncOutcomeFromStatus(args.status);
	const provider = text(args.record.provider);
	if (!outcome || !provider) return null;
	const createdAt = args.record.createdAt ? Date.parse(args.record.createdAt) : Number.NaN;
	const submittedAtMs = typeof args.meta.createdAt === "number" && Number.isFinite(args.meta.createdAt)
		? args.meta.createdAt
		: Number.isFinite(createdAt) ? createdAt : args.observedAtMs;
	const completionWindow = text(args.meta.completionWindow) ?? "soonest";
	return buildAsyncJobFact({
		workspaceId: args.record.workspaceId,
		kind: "response",
		internalId: args.record.internalId,
		providerSlug: provider,
		modelSlug: text(args.meta.gatewayModel) ?? text(args.record.model),
		apiModelId: text(args.meta.apiModelId) ?? text(args.meta.providerModelSlug),
		asyncTier: responseAsyncTier(args.meta.completionWindow),
		completionWindow,
		outcome,
		requestCount: 1,
		submittedAtMs,
		upstream: readUpstreamJobTimes(provider, args.upstream),
		observedAtMs: args.observedAtMs,
	});
}

/** The fact for a batch job reaching a terminal status. `modelSlug` comes from resolveAsyncJobModelSlug. */
export function buildBatchJobFact(args: {
	record: BatchJobRecord;
	status: unknown;
	observedAtMs: number;
	modelSlug: string | null;
}): AsyncJobFactRow | null {
	const meta = args.record.meta;
	const outcome = asyncOutcomeFromStatus(args.status);
	const provider = text(meta?.provider) ?? text(args.record.provider);
	const batchId = text(args.record.batchId);
	if (!meta || !outcome || !provider || !batchId || batchId.startsWith(BATCH_FILE_INTERNAL_PREFIX)) return null;
	const createdAt = args.record.createdAt ? Date.parse(args.record.createdAt) : Number.NaN;
	const dispatchedAtMs = typeof meta.providerDispatchedAtMs === "number" && Number.isFinite(meta.providerDispatchedAtMs)
		? meta.providerDispatchedAtMs
		: null;
	const submittedAtMs = typeof meta.createdAt === "number" && Number.isFinite(meta.createdAt)
		? meta.createdAt
		: Number.isFinite(createdAt) ? createdAt : dispatchedAtMs ?? args.observedAtMs;
	const completionWindow = text(meta.completionWindow);
	return buildAsyncJobFact({
		workspaceId: args.record.workspaceId,
		kind: "batch",
		internalId: batchId,
		providerSlug: provider,
		modelSlug: args.modelSlug,
		apiModelId: text(meta.model) ?? text(args.record.model),
		asyncTier: "batch",
		completionWindow,
		outcome,
		requestCount: meta.requestCounts?.total ?? null,
		submittedAtMs,
		fallbackStartMs: dispatchedAtMs ?? submittedAtMs,
		upstream: {
			startedAtMs: typeof meta.providerCreatedAtMs === "number" ? meta.providerCreatedAtMs : null,
			completedAtMs: typeof meta.providerCompletedAtMs === "number" ? meta.providerCompletedAtMs : null,
		},
		observedAtMs: args.observedAtMs,
	});
}

/**
 * The Phaseo model slug for a provider's model id, from v2_model_provider_routes. A batch job
 * records the provider's model id (or, for some providers, the Phaseo slug itself). Returns null
 * unless exactly one model matches.
 */
export async function resolveAsyncJobModelSlug(providerSlug: string, model: string | null | undefined): Promise<string | null> {
	const value = text(model);
	if (!value || !providerSlug) return null;
	try {
		const supabase = getSupabaseAdmin();
		for (const column of ["provider_model_slug", "model_slug"] as const) {
			const { data, error } = await supabase
				.from("v2_model_provider_routes")
				.select("model_slug")
				.eq("provider_slug", providerSlug)
				.eq(column, value)
				.limit(10);
			if (error) throw error;
			const slugs = new Set((Array.isArray(data) ? data : [])
				.map((row: { model_slug?: unknown }) => text(row.model_slug))
				.filter((slug): slug is string => slug !== null));
			if (slugs.size === 1) return [...slugs][0]!;
			if (slugs.size > 1) return null;
		}
		return null;
	} catch (error) {
		console.warn("async_job_fact_model_lookup_failed", {
			providerSlug,
			model: value,
			error: error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}

/** Writes the fact once (a second write for the same job is ignored). Never throws. */
export async function recordAsyncJobFact(row: AsyncJobFactRow | null): Promise<boolean> {
	if (!row) return false;
	try {
		const { error } = await getSupabaseAdmin()
			.from("v2_async_job_facts")
			.upsert(row, { onConflict: "workspace_id,kind,internal_id", ignoreDuplicates: true });
		if (error) throw error;
		return true;
	} catch (error) {
		console.error("async_job_fact_record_failed", {
			workspaceId: row.workspace_id,
			kind: row.kind,
			internalId: row.internal_id,
			error: error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error),
		});
		return false;
	}
}
