// Purpose: Track asynchronous image generation jobs (POST /v1/images/jobs, Beta).
// Why: Some image providers run generation as their own job. The gateway passes that job
//      through instead of holding a request open, and bills it once when it completes.
// How: The job lives in gateway_async_operations (kind=image) with the provider's job id as
//      native_id. Each poll reads the provider job once (reconcile on poll). On completion
//      the job is priced from its route's price card and charged under a stable request id,
//      so a repeat or concurrent poll cannot charge it twice; billed_at then marks it settled.

import {
	getAsyncOperation,
	markAsyncOperationBilled,
	setAsyncOperationStatus,
	upsertAsyncOperation,
	type AsyncOperationRecord,
} from "@core/async-operations";
import { resolveImageJobExecutor } from "@executors/index";
import type { ImageJobPollResult, ImageJobState } from "@executors/types";
import { loadByokKey } from "@providers/byok";
import { loadPriceCard } from "@pipeline/pricing/loader";
import { calculatePricing } from "@pipeline/after/pricing";
import { applyByokServiceFee } from "@pipeline/pricing/byok-fee";
import { recordUsageAndCharge } from "@pipeline/pricing/persist";
import { generatePublicId } from "@pipeline/before/genId";

export const IMAGE_JOB_KIND = "image" as const;
/** Charges for image jobs use this request id prefix, one id per job. */
export const IMAGE_JOB_CHARGE_PREFIX = "image_job";
/** Seconds until a running job should next be read. */
const NEXT_RECONCILE_SECONDS = 5;

export type ImageJobData = { url?: string | null; b64_json?: string | null; revised_prompt?: string | null };
export type ImageJobError = { code: string; message: string };
export type ImageJobCost = { total_nanos: number; currency: string };

export type ImageJobMeta = {
	status: ImageJobState;
	model: string | null;
	provider: string;
	providerModelSlug: string | null;
	apiModelId: string | null;
	capability: string;
	internalRoute: boolean;
	keySource: "gateway" | "byok";
	byokKeyId: string | null;
	apiKeyId: string | null;
	/** Request fields that affect the price (never the prompt or input images). */
	pricingRequest: Record<string, unknown>;
	createdAt: number;
	completedAt?: number | null;
	data?: ImageJobData[] | null;
	usage?: Record<string, number> | null;
	cost?: ImageJobCost | null;
	error?: ImageJobError | null;
	/** Set when charging failed; the next poll retries it. */
	billingError?: string | null;
};

const PRICING_FIELDS = ["size", "quality", "n", "output_format", "background", "style", "moderation"] as const;

export function pricingRequestFrom(body: Record<string, unknown> | null | undefined): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const field of PRICING_FIELDS) {
		if (body && body[field] !== undefined) out[field] = body[field];
	}
	return out;
}

export function newImageJobId(): string {
	return `imgjob_${generatePublicId().replace(/^G-/, "").toLowerCase()}`;
}

export function isImageJobId(value: string): boolean {
	return /^imgjob_[0-9a-z]{10,64}$/.test(value);
}

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function finiteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeStatus(value: unknown): ImageJobState {
	return value === "in_progress" || value === "completed" || value === "failed" ? value : "queued";
}

export function isTerminalImageJobStatus(status: ImageJobState): boolean {
	return status === "completed" || status === "failed";
}

export function readImageJobMeta(record: AsyncOperationRecord): ImageJobMeta {
	const meta = asRecord(record.meta);
	const error = asRecord(meta.error);
	const cost = asRecord(meta.cost);
	return {
		status: normalizeStatus(record.status ?? meta.status),
		model: typeof meta.model === "string" ? meta.model : record.model,
		provider: typeof meta.provider === "string" ? meta.provider : record.provider ?? "",
		providerModelSlug: typeof meta.providerModelSlug === "string" ? meta.providerModelSlug : null,
		apiModelId: typeof meta.apiModelId === "string" ? meta.apiModelId : null,
		capability: typeof meta.capability === "string" ? meta.capability : "image.generate",
		internalRoute: meta.internalRoute === true,
		keySource: meta.keySource === "byok" ? "byok" : "gateway",
		byokKeyId: typeof meta.byokKeyId === "string" ? meta.byokKeyId : null,
		apiKeyId: typeof meta.apiKeyId === "string" ? meta.apiKeyId : null,
		pricingRequest: asRecord(meta.pricingRequest),
		createdAt: finiteNumber(meta.createdAt) ?? (record.createdAt ? Date.parse(record.createdAt) : Date.now()),
		completedAt: finiteNumber(meta.completedAt),
		data: Array.isArray(meta.data) ? (meta.data as ImageJobData[]) : null,
		usage: meta.usage && typeof meta.usage === "object" ? (meta.usage as Record<string, number>) : null,
		cost: typeof cost.total_nanos === "number"
			? { total_nanos: cost.total_nanos, currency: typeof cost.currency === "string" ? cost.currency : "USD" }
			: null,
		error: typeof error.code === "string"
			? { code: error.code, message: typeof error.message === "string" ? error.message : "" }
			: null,
		billingError: typeof meta.billingError === "string" ? meta.billingError : null,
	};
}

export async function createImageJob(args: {
	workspaceId: string;
	jobId: string;
	requestId: string;
	appId?: string | null;
	nativeId: string;
	meta: ImageJobMeta;
}): Promise<void> {
	await upsertAsyncOperation({
		workspaceId: args.workspaceId,
		kind: IMAGE_JOB_KIND,
		internalId: args.jobId,
		requestId: args.requestId,
		appId: args.appId ?? null,
		provider: args.meta.provider,
		nativeId: args.nativeId,
		model: args.meta.model,
		status: args.meta.status,
		meta: args.meta as unknown as Record<string, unknown>,
		nextReconcileAt: new Date(Date.now() + NEXT_RECONCILE_SECONDS * 1000).toISOString(),
	});
}

export function getImageJob(workspaceId: string, jobId: string, options?: { fresh?: boolean }) {
	return getAsyncOperation(workspaceId, IMAGE_JOB_KIND, jobId, options);
}

export function imageJobChargeRequestId(jobId: string): string {
	return `${IMAGE_JOB_CHARGE_PREFIX}:${jobId}`;
}

async function resolvePollingKey(record: AsyncOperationRecord, meta: ImageJobMeta, gatewayKey: () => string | undefined): Promise<string | null> {
	if (meta.keySource === "byok" && meta.byokKeyId) {
		const byok = await loadByokKey({
			workspaceId: record.workspaceId,
			providerId: meta.provider,
			metaList: [{ id: meta.byokKeyId, providerId: meta.provider, fingerprintSha256: "", keyVersion: null, alwaysUse: true }],
		});
		return byok?.key ?? null;
	}
	return gatewayKey() ?? null;
}

/** Prices a completed job and charges it once. Returns the cost. */
export async function chargeImageJob(args: {
	workspaceId: string;
	jobId: string;
	meta: ImageJobMeta;
	usage: Record<string, number>;
}): Promise<ImageJobCost> {
	const { meta } = args;
	const card = await loadPriceCard(
		meta.provider,
		meta.apiModelId ?? meta.model ?? "",
		meta.capability,
		meta.providerModelSlug,
		meta.internalRoute,
	);
	if (!card) throw new Error("image_job_price_card_missing");
	const priced = calculatePricing(args.usage, card, meta.pricingRequest);
	const fee = await applyByokServiceFee({
		workspaceId: args.workspaceId,
		isByok: meta.keySource === "byok",
		baseCostNanos: priced.totalNanos,
		pricedUsage: priced.pricedUsage,
		currencyHint: priced.currency,
	});
	const totalNanos = fee.totalNanos;
	if (totalNanos > 0) {
		// The charge is idempotent per request id: a repeat or concurrent poll charges nothing more.
		await recordUsageAndCharge({
			requestId: imageJobChargeRequestId(args.jobId),
			workspaceId: args.workspaceId,
			cost_nanos: totalNanos,
			keyId: meta.apiKeyId,
		});
	}
	return { total_nanos: totalNanos, currency: priced.currency || "USD" };
}

export type ImageJobReconcileDeps = {
	poll?: (args: { record: AsyncOperationRecord; meta: ImageJobMeta }) => Promise<ImageJobPollResult>;
	charge?: typeof chargeImageJob;
};

async function pollProvider(record: AsyncOperationRecord, meta: ImageJobMeta): Promise<ImageJobPollResult> {
	const executor = resolveImageJobExecutor(meta.provider);
	if (!executor || !record.nativeId) {
		return { status: "failed", error: { code: "provider_job_unavailable", message: "This job can no longer be read from its provider." } };
	}
	const key = await resolvePollingKey(record, meta, executor.gatewayKey);
	if (!key) throw new Error("image_job_polling_key_missing");
	return executor.poll({ nativeId: record.nativeId, providerModelSlug: meta.providerModelSlug, key });
}

/**
 * Reads the provider job once, records its state and, on completion, bills it once.
 * Returns the job's current meta. A provider read that fails leaves the job as it was.
 */
export async function reconcileImageJob(record: AsyncOperationRecord, deps: ImageJobReconcileDeps = {}): Promise<ImageJobMeta> {
	let meta = readImageJobMeta(record);
	const charge = deps.charge ?? chargeImageJob;
	const jobId = record.internalId;
	const workspaceId = record.workspaceId;

	if (meta.status === "failed") return meta;
	if (meta.status === "completed") {
		if (record.billedAt || !meta.usage) return meta;
		// Completed but its charge failed earlier: retry the charge only.
		return settleCompleted(record, meta, meta.usage, charge);
	}

	let result: ImageJobPollResult;
	try {
		result = deps.poll ? await deps.poll({ record, meta }) : await pollProvider(record, meta);
	} catch (error) {
		console.error("image_job_poll_failed", { workspaceId, jobId, provider: meta.provider, error: String(error) });
		return meta;
	}

	if (result.status === "queued" || result.status === "in_progress") {
		if (result.status !== meta.status) {
			await setAsyncOperationStatus({
				workspaceId, kind: IMAGE_JOB_KIND, internalId: jobId, status: result.status,
				metaPatch: { status: result.status },
				nextReconcileAt: new Date(Date.now() + NEXT_RECONCILE_SECONDS * 1000).toISOString(),
			});
			meta = { ...meta, status: result.status };
		}
		return meta;
	}

	if (result.status === "failed") {
		const error = result.error ?? { code: "provider_job_failed", message: "The image job failed." };
		const completedAt = Date.now();
		await setAsyncOperationStatus({
			workspaceId, kind: IMAGE_JOB_KIND, internalId: jobId, status: "failed",
			metaPatch: { status: "failed", completedAt, error },
			nextReconcileAt: null,
		});
		// Nothing is charged for a failed job; mark it settled so it is never billed later.
		await markAsyncOperationBilled(workspaceId, IMAGE_JOB_KIND, jobId);
		return { ...meta, status: "failed", completedAt, error };
	}

	const data = (result.data ?? []).map((item) => ({
		...(item.url != null ? { url: item.url } : {}),
		...(item.b64Json != null ? { b64_json: item.b64Json } : {}),
		...(item.revisedPrompt != null ? { revised_prompt: item.revisedPrompt } : {}),
	}));
	const usage = result.usage ?? { requests: 1 };
	const completedAt = Date.now();
	await setAsyncOperationStatus({
		workspaceId, kind: IMAGE_JOB_KIND, internalId: jobId, status: "completed",
		metaPatch: { status: "completed", completedAt, data, usage },
		nextReconcileAt: null,
	});
	meta = { ...meta, status: "completed", completedAt, data, usage };
	if (record.billedAt) return meta;
	return settleCompleted(record, meta, usage, charge);
}

async function settleCompleted(
	record: AsyncOperationRecord,
	meta: ImageJobMeta,
	usage: Record<string, number>,
	charge: typeof chargeImageJob,
): Promise<ImageJobMeta> {
	const workspaceId = record.workspaceId;
	const jobId = record.internalId;
	try {
		const cost = await charge({ workspaceId, jobId, meta, usage });
		await setAsyncOperationStatus({
			workspaceId, kind: IMAGE_JOB_KIND, internalId: jobId, status: "completed",
			metaPatch: { cost, billingError: null },
		});
		await markAsyncOperationBilled(workspaceId, IMAGE_JOB_KIND, jobId);
		return { ...meta, cost, billingError: null };
	} catch (error) {
		const billingError = error instanceof Error ? error.message : String(error);
		console.error("image_job_charge_failed", { workspaceId, jobId, provider: meta.provider, error: billingError });
		await setAsyncOperationStatus({
			workspaceId, kind: IMAGE_JOB_KIND, internalId: jobId, status: "completed",
			metaPatch: { billingError },
		}).catch(() => undefined);
		return { ...meta, billingError };
	}
}

/* -------------------- responses -------------------- */

export function imageJobPollingUrl(origin: string, jobId: string): string {
	return new URL(`/v1/images/jobs/${encodeURIComponent(jobId)}`, origin).toString();
}

function toUnixSeconds(ms: number | null | undefined): number | null {
	return typeof ms === "number" && Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function imageJobBody(origin: string, jobId: string, meta: ImageJobMeta): Record<string, unknown> {
	const body: Record<string, unknown> = {
		id: jobId,
		object: "image.job",
		status: meta.status,
		model: meta.model,
		created_at: toUnixSeconds(meta.createdAt),
		polling_url: imageJobPollingUrl(origin, jobId),
	};
	if (meta.status === "failed") {
		body.completed_at = toUnixSeconds(meta.completedAt);
		body.error = meta.error ?? { code: "job_failed", message: "The image job failed." };
		return body;
	}
	if (meta.status !== "completed") return body;
	body.completed_at = toUnixSeconds(meta.completedAt);
	body.data = meta.data ?? [];
	body.usage = meta.usage ?? null;
	body.cost = meta.cost
		? { total_nanos: meta.cost.total_nanos, total_usd: (meta.cost.total_nanos / 1e9).toString(), currency: meta.cost.currency }
		: null;
	return body;
}
