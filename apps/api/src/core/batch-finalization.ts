// Purpose: Finalize async batch jobs once they reach terminal states.
// Why: Batch routes currently persist status changes but never settle wallet billing.
// How: Reads output JSONL, prices successful responses, applies one idempotent charge, and marks billed.

import { getBindings, getSupabaseAdmin } from "@/runtime/env";
import { emitGatewayOperationalFailure } from "@/observability/axiom";
import { enqueueAsyncGenAiOtlpExport } from "@/observability/otlp-export";
import type { Endpoint } from "@core/types";
import { resolveCapabilityFromEndpoint } from "@/lib/config/capabilityToEndpoints";
import { pickFirstFiniteNumber, resolveCanonicalTokenUsage } from "@core/usage-normalization";
import { CACHED_WRITE_12H_TOKEN_PATHS, CACHED_WRITE_30M_TOKEN_PATHS } from "@core/cache-usage";
import {
	getBatchJobRecord,
	isBatchJobBilled,
	markBatchJobBilled,
	setBatchJobStatus,
	type BatchJobMeta,
	type BatchJobRecord,
} from "@core/batch-jobs";
import { buildBatchJobFact, recordAsyncJobFact, resolveAsyncJobModelSlug } from "@core/async-job-facts";
import {
	resolveBatchPricingModelCandidates,
	resolveBatchPricingProviderCandidates,
} from "@core/batch-model-aliases";
import { listBatchRequestRows, saveBatchRequestRows, type BatchRequestRowInput } from "@core/batch-requests";
import {
	batchText,
	fetchProviderBatchOutputEntries,
	fetchProviderFileText,
	OPENAI_BATCH_PROVIDER_ID,
} from "@core/batch-provider-adapters";
import { computeBill } from "@pipeline/pricing/engine";
import { applyByokServiceFee } from "@pipeline/pricing/byok-fee";
import { loadPriceCard } from "@pipeline/pricing/loader";
import { recordUsageAndCharge } from "@pipeline/pricing/persist";
import { resolveProviderKey } from "@providers/keys";
import { releaseWalletReservation, settleWalletReservation } from "@core/wallet-reservations";
import { BATCH_RESERVATION_PREFIX } from "@core/batch-reservations";
import { buildImagePricingRequestOptions } from "@core/image-request-options";
import { computeVideoPricedUsage } from "@core/video-pricing";
import { buildVideoPricingRequestOptions, resolveVideoSeconds } from "@core/video-request-options";
import { setKeyVersion } from "@core/kv";

const BATCH_CAPTURE_REQUEST_ID_PREFIX = "batch_capture";

type BatchUsageAggregate = {
	requests: number;
	input_tokens: number;
	output_tokens: number;
	total_tokens: number;
	input_text_tokens: number;
	output_text_tokens: number;
	embedding_tokens: number;
	output_image: number;
	output_video_seconds: number;
	cached_read_text_tokens: number;
	cached_write_text_tokens: number;
	cached_write_text_tokens_5m: number;
	cached_write_text_tokens_1h: number;
	cached_write_text_tokens_30m: number;
	cached_write_text_tokens_12h: number;
};

type BatchPricingLineAggregate = {
	dimension: string;
	quantity: number;
	billable_units: number;
	unit_size: unknown;
	unit_price_usd: unknown;
	line_nanos: number;
};

type BatchSettlementComputation =
	| {
			ok: true;
			costNanos: number;
			costUsd: number;
			charged: boolean;
			reason: string;
			pricedUsage: Record<string, unknown>;
			pricingBreakdown: Record<string, unknown>;
			outputEntries: any[];
			rowCostsByIndex: Array<number | null>;
	  }
	| {
			ok: false;
			reason: string;
	  };

type BatchChargeSettlement = {
	status: string;
	charged: boolean;
	applied: boolean;
};

export type FinalizeBatchJobArgs = {
	workspaceId: string;
	batchId: string;
	status?: string | null;
};

export type FinalizeBatchJobResult = {
	status: string;
	charged: boolean;
	billed: boolean;
	reason: string;
};

function normalizeText(value: unknown): string | null {
	return batchText(value);
}

function toFiniteNumber(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Number(value.trim());
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

function extractPricedTotalNanos(pricedUsage: Record<string, unknown>): number {
	const pricing =
		pricedUsage.pricing && typeof pricedUsage.pricing === "object" && !Array.isArray(pricedUsage.pricing)
			? (pricedUsage.pricing as Record<string, unknown>)
			: null;
	return Math.max(0, Math.round(toFiniteNumber(pricing?.total_nanos ?? pricedUsage.total_nanos) ?? 0));
}

function hasExplicitEmptyPricingLines(pricedUsage: Record<string, unknown>): boolean {
	const pricing =
		pricedUsage.pricing && typeof pricedUsage.pricing === "object" && !Array.isArray(pricedUsage.pricing)
			? (pricedUsage.pricing as Record<string, unknown>)
			: null;
	return Array.isArray(pricing?.lines) && pricing.lines.length === 0;
}

function hasPositivePricingRule(card: Awaited<ReturnType<typeof loadPriceCard>>): boolean {
	const rules = Array.isArray((card as any)?.rules) ? (card as any).rules : [];
	return rules.some((rule: any) => (toFiniteNumber(rule?.price_per_unit) ?? 0) > 0);
}

function normalizeBatchEndpointPath(endpoint: unknown): string | null {
	const text = normalizeText(endpoint);
	if (!text) return null;
	try {
		const url = new URL(text, "https://gateway.local");
		const path = url.pathname.replace(/\/+$/, "") || "/";
		return path.replace(/^\/v1(?=\/|$)/i, "") || "/";
	} catch {
		return text.replace(/^https?:\/\/[^/]+/i, "").replace(/\/+$/, "").replace(/^\/v1(?=\/|$)/i, "") || "/";
	}
}

function resolvePricingCapabilityCandidates(endpoint: unknown): string[] {
	const normalizedPath = normalizeBatchEndpointPath(endpoint);
	const candidates: string[] = [];
	if (normalizedPath) {
		candidates.push(resolveCapabilityFromEndpoint(normalizedPath));
		if (normalizedPath === "/videos" || normalizedPath === "/video/generations") {
			candidates.push("video.generate", "video.generation");
		}
		if (normalizedPath === "/images/generations") {
			candidates.push("image.generate", "image.generations", "images.generations", "images.generate");
		}
		if (normalizedPath === "/images/edits") {
			candidates.push("image.edit", "images.edits");
		}
		if (normalizedPath === "/moderations") {
			candidates.push("text.moderate", "moderations.create", "moderation");
		}
	}
	if (
		!normalizedPath ||
		normalizedPath === "/responses" ||
		normalizedPath === "/chat/completions" ||
		normalizedPath === "/messages" ||
		normalizedPath === "/generateContent" ||
		normalizedPath === "/completions"
	) {
		candidates.push("batch");
		candidates.push("text.generate");
	}
	return [...new Set(candidates.map((value) => value.trim()).filter(Boolean))];
}

function batchGenAiEndpoint(endpoint: unknown): Endpoint {
	const path = normalizeBatchEndpointPath(endpoint);
	if (path === "/chat/completions") return "chat.completions";
	if (path === "/messages") return "messages";
	if (path === "/embeddings") return "embeddings";
	if (path === "/images/generations") return "images.generations";
	if (path === "/images/edits") return "images.edits";
	if (path === "/moderations") return "moderations";
	if (path === "/audio/speech") return "audio.speech";
	if (path === "/audio/transcriptions") return "audio.transcription";
	if (path === "/audio/translations") return "audio.translations";
	if (path === "/videos" || path === "/video/generations") return "video.generation";
	return path === "/responses" ? "responses" : "batch";
}

async function emitBatchFinalizationTelemetry(args: {
	workspaceId: string;
	batchId: string;
	meta: BatchJobMeta;
	status: string;
	finalizedAtMs: number;
	costNanos: number;
	usage?: Record<string, unknown> | null;
}) {
	await enqueueAsyncGenAiOtlpExport({
		requestId: `batch:${args.batchId}`,
		workspaceId: args.workspaceId,
		keyId: args.meta.apiKeyId,
		operation: "batch",
		phase: "finalize",
		endpoint: batchGenAiEndpoint(args.meta.endpoint),
		model: args.meta.model ?? "batch",
		provider: args.meta.provider,
		providerModel: args.meta.model,
		batchId: args.batchId,
		requestCount: args.meta.requestCounts?.total,
		completedCount: args.meta.requestCounts?.completed,
		failedCount: args.meta.requestCounts?.failed,
		startedAtMs: args.meta.providerDispatchedAtMs ?? args.meta.createdAt ?? args.finalizedAtMs,
		completedAtMs: args.finalizedAtMs,
		success: args.status === "completed",
		errorType: args.status === "completed" ? null : args.status,
		usage: args.usage ?? args.meta.pricedUsage,
		costNanos: args.costNanos,
		currency: "USD",
		linkContext: args.meta.otelSubmissionContext ?? null,
		metadata: args.meta.otelMetadata ?? null,
	}).catch((error) => console.error("batch_otel_finalize_failed", {
		batchId: args.batchId,
		error: error instanceof Error ? error.message : String(error),
	}));
}

function parseJsonLines(text: string): any[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function createUsageAggregate(): BatchUsageAggregate {
	return {
		requests: 0,
		input_tokens: 0,
		output_tokens: 0,
		total_tokens: 0,
		input_text_tokens: 0,
		output_text_tokens: 0,
		embedding_tokens: 0,
		output_image: 0,
		output_video_seconds: 0,
		cached_read_text_tokens: 0,
		cached_write_text_tokens: 0,
		cached_write_text_tokens_5m: 0,
		cached_write_text_tokens_1h: 0,
		cached_write_text_tokens_30m: 0,
		cached_write_text_tokens_12h: 0,
	};
}

function addUsageSample(target: BatchUsageAggregate, usageRaw: any): void {
	const canonical = resolveCanonicalTokenUsage(usageRaw);
	target.requests += 1;
	target.input_tokens += canonical.inputTokens;
	target.output_tokens += canonical.outputTokens;
	target.total_tokens += canonical.totalTokens;
	target.input_text_tokens += pickFirstFiniteNumber(usageRaw, ["input_text_tokens", "input_tokens", "prompt_tokens"]) ?? canonical.inputTokens;
	target.output_text_tokens += pickFirstFiniteNumber(usageRaw, ["output_text_tokens", "output_tokens", "completion_tokens"]) ?? canonical.outputTokens;
	target.embedding_tokens += pickFirstFiniteNumber(usageRaw, ["embedding_tokens"]) ?? 0;
	target.output_image += pickFirstFiniteNumber(usageRaw, ["output_image", "output_images", "images"]) ?? 0;
	target.output_video_seconds += pickFirstFiniteNumber(usageRaw, [
		"output_video_seconds",
		"video_seconds",
		"duration_seconds",
		"seconds",
	]) ?? 0;
	target.cached_read_text_tokens += pickFirstFiniteNumber(usageRaw, [
		"cached_read_text_tokens",
		"cache_read_input_tokens",
		"cached_tokens",
		"prompt_cache_hit_tokens",
		"input_tokens_details.cached_tokens",
		"input_details.cached_tokens",
		"prompt_tokens_details.cached_tokens",
	]) ?? 0;
	const cachedWriteTokens = pickFirstFiniteNumber(usageRaw, [
		"cached_write_text_tokens",
		"cache_creation_input_tokens",
		"input_tokens_details.cache_creation_input_tokens",
		"prompt_tokens_details.cache_creation_input_tokens",
		"input_tokens_details.cache_creation_tokens",
		"prompt_tokens_details.cache_creation_tokens",
		"output_tokens_details.cached_tokens",
		"completion_tokens_details.cached_tokens",
	]);
	const cachedWriteTokens5m = pickFirstFiniteNumber(usageRaw, [
		"cached_write_text_tokens_5m",
		"_ext.cachedWriteTokens5m",
		"cache_creation.ephemeral_5m_input_tokens",
		"cache_creation_5m_input_tokens",
		"cache_creation_ephemeral_5m_input_tokens",
	]);
	const cachedWriteTokens1h = pickFirstFiniteNumber(usageRaw, [
		"cached_write_text_tokens_1h",
		"_ext.cachedWriteTokens1h",
		"cache_creation.ephemeral_1h_input_tokens",
		"cache_creation_1h_input_tokens",
		"cache_creation_ephemeral_1h_input_tokens",
	]);
	// OpenAI GPT-5.6+ writes by lifetime (Responses cache_write_tokens_details).
	const cachedWriteTokens30m = pickFirstFiniteNumber(usageRaw, [...CACHED_WRITE_30M_TOKEN_PATHS]);
	const cachedWriteTokens12h = pickFirstFiniteNumber(usageRaw, [...CACHED_WRITE_12H_TOKEN_PATHS]);
	target.cached_write_text_tokens += cachedWriteTokens ??
		(cachedWriteTokens5m ?? 0) + (cachedWriteTokens1h ?? 0) + (cachedWriteTokens30m ?? 0) + (cachedWriteTokens12h ?? 0);
	target.cached_write_text_tokens_5m += cachedWriteTokens5m ?? 0;
	target.cached_write_text_tokens_1h += cachedWriteTokens1h ?? 0;
	target.cached_write_text_tokens_30m += cachedWriteTokens30m ?? 0;
	target.cached_write_text_tokens_12h += cachedWriteTokens12h ?? 0;
}

function buildAggregatePricedUsage(args: {
	usage: BatchUsageAggregate;
	costNanos: number;
	pricingLines?: Record<string, unknown>[];
}): Record<string, unknown> {
	const costNanos = Math.max(0, Math.round(args.costNanos));
	return {
		requests: args.usage.requests,
		input_tokens: args.usage.input_tokens,
		output_tokens: args.usage.output_tokens,
		total_tokens: args.usage.total_tokens,
		input_text_tokens: args.usage.input_text_tokens,
		output_text_tokens: args.usage.output_text_tokens,
		embedding_tokens: args.usage.embedding_tokens,
		output_image: args.usage.output_image,
		output_video_seconds: args.usage.output_video_seconds,
		cached_read_text_tokens: args.usage.cached_read_text_tokens,
		cached_write_text_tokens: args.usage.cached_write_text_tokens,
		cached_write_text_tokens_5m: args.usage.cached_write_text_tokens_5m,
		cached_write_text_tokens_1h: args.usage.cached_write_text_tokens_1h,
		...(args.usage.cached_write_text_tokens_30m > 0 ? { cached_write_text_tokens_30m: args.usage.cached_write_text_tokens_30m } : {}),
		...(args.usage.cached_write_text_tokens_12h > 0 ? { cached_write_text_tokens_12h: args.usage.cached_write_text_tokens_12h } : {}),
		pricing: {
			total_nanos: costNanos,
			total_usd_str: (costNanos / 1e9).toFixed(9),
			total_cents: Math.trunc(costNanos / 10_000_000),
			currency: "USD",
			lines: args.pricingLines ?? [],
		},
	};
}

function addPricedLines(
	target: Map<string, BatchPricingLineAggregate>,
	priced: Record<string, unknown>,
): void {
	const pricing = priced.pricing && typeof priced.pricing === "object" && !Array.isArray(priced.pricing)
		? priced.pricing as Record<string, unknown>
		: null;
	const lines = Array.isArray(pricing?.lines) ? pricing.lines : [];
	for (const lineRaw of lines) {
		if (!lineRaw || typeof lineRaw !== "object" || Array.isArray(lineRaw)) continue;
		const line = lineRaw as Record<string, unknown>;
		const dimension = normalizeText(line.dimension);
		if (!dimension) continue;
		const key = [
			dimension,
			String(line.unit_size ?? ""),
			String(line.unit_price_usd ?? ""),
		].join("|");
		const current = target.get(key) ?? {
			dimension,
			quantity: 0,
			billable_units: 0,
			unit_size: line.unit_size ?? null,
			unit_price_usd: line.unit_price_usd ?? null,
			line_nanos: 0,
		};
		const quantity = Number(line.quantity ?? 0);
		if (Number.isFinite(quantity)) current.quantity += quantity;
		const billableUnits = Number(line.billable_units ?? 0);
		if (Number.isFinite(billableUnits)) current.billable_units += billableUnits;
		const lineNanos = Number(line.line_nanos ?? 0);
		if (Number.isFinite(lineNanos)) current.line_nanos += lineNanos;
		target.set(key, current);
	}
}

function serializePricingLineAggregates(
	lines: Map<string, BatchPricingLineAggregate>,
): Record<string, unknown>[] {
	return [...lines.values()].map((line) => ({
		dimension: line.dimension,
		quantity: line.quantity,
		billable_units: line.billable_units,
		unit_size: line.unit_size,
		unit_price_usd: line.unit_price_usd,
		line_cost_usd: (line.line_nanos / 1e9).toFixed(9),
		line_nanos: Math.round(line.line_nanos),
		pricing_plan: "batch",
		service_tier: "batch",
	}));
}

function isTerminalBatchStatus(status: string): boolean {
	return status === "completed" || status === "failed" || status === "expired" || status === "cancelled" || status === "canceled";
}

function normalizeBatchStatus(status: unknown): string {
	const normalized = String(status ?? "").trim().toLowerCase();
	return normalized === "canceled" ? "cancelled" : normalized;
}

function isVoidedBatchStatus(status: string): boolean {
	return status === "failed" || status === "expired" || status === "cancelled" || status === "canceled";
}

function isPartialSuccess(meta: BatchJobMeta | null | undefined): boolean {
	const counts = meta?.requestCounts;
	if (typeof counts?.completed !== "number" || counts.completed <= 0) return false;
	if (typeof counts.failed === "number" && counts.failed > 0) return true;
	return typeof counts.total === "number" && counts.total > counts.completed;
}

function shouldInspectTerminalOutput(meta: BatchJobMeta | null | undefined): boolean {
	if (meta?.submissionOutcome === "rejected" && !normalizeText(meta.outputFileId)) return false;
	if (
		meta?.requestCounts?.completed === 0 &&
		!normalizeText(meta.outputFileId)
	) {
		return false;
	}
	if (
		meta?.reservationStatus === "released" &&
		!normalizeText(meta.nativeBatchId) &&
		!normalizeText(meta.outputFileId) &&
		(meta.requestCounts?.completed ?? 0) <= 0
	) {
		return false;
	}
	if ((meta?.requestCounts?.completed ?? 0) > 0) return true;
	if (normalizeText(meta?.outputFileId)) return true;
	const providerId = normalizeText(meta?.provider);
	return providerId === "anthropic" || providerId === "google-ai-studio" || providerId === "google-vertex" || providerId === "x-ai";
}

async function resolveBatchPriceCard(args: {
	providerId: string;
	model: string;
	endpoint: unknown;
}): Promise<{ capability: string; pricingPlan: "batch" | "free"; card: Awaited<ReturnType<typeof loadPriceCard>> } | null> {
	const models = resolveBatchPricingModelCandidates(args.providerId, args.model);
	for (const capability of resolvePricingCapabilityCandidates(args.endpoint)) {
		for (const pricingProvider of resolveBatchPricingProviderCandidates(args.providerId)) {
			for (const model of models) {
				const card = await loadPriceCard(pricingProvider, model, capability);
				if (
					card &&
					Array.isArray((card as any)?.rules) &&
					(card as any).rules.some((rule: any) => {
						const plan = String(rule?.pricing_plan ?? "").trim().toLowerCase();
						return plan === "batch" || plan === "free";
					})
				) {
					const hasBatch = (card as any).rules.some((rule: any) =>
						String(rule?.pricing_plan ?? "").trim().toLowerCase() === "batch"
					);
					return { capability, pricingPlan: hasBatch ? "batch" : "free", card };
				}
				if (card && args.providerId === OPENAI_BATCH_PROVIDER_ID && isImageBatchEndpoint(args.endpoint)) {
					const derived = deriveOpenAiImageBatchPriceCard(card);
					if (derived && Array.isArray((derived as any).rules)) {
						return { capability, pricingPlan: "batch", card: derived };
					}
				}
				if (card && args.providerId === "ovhcloud" && Array.isArray((card as any)?.rules)) {
					return {
						capability,
						pricingPlan: "batch",
						card: {
							...(card as any),
							rules: (card as any).rules.map((rule: any) => {
								if (String(rule?.pricing_plan ?? "standard").toLowerCase() !== "standard") return rule;
								const price = Number(rule?.price_per_unit ?? 0);
								return {
									...rule,
									pricing_plan: "batch",
									price_per_unit: Number.isFinite(price) ? price / 2 : rule?.price_per_unit,
									note: rule?.note ?? "OVHcloud Batch API 50% discount",
								};
							}),
						},
					};
				}
			}
		}
	}
	return null;
}

function deriveOpenAiImageBatchPriceCard(card: Awaited<ReturnType<typeof loadPriceCard>>): Awaited<ReturnType<typeof loadPriceCard>> {
	if (!card || !Array.isArray((card as any).rules)) return card;
	return {
		...(card as any),
		rules: (card as any).rules.map((rule: any) => {
			const plan = String(rule?.pricing_plan ?? "standard").trim().toLowerCase();
			if (plan !== "standard") return rule;
			const price = Number(rule?.price_per_unit ?? 0);
			return {
				...rule,
				id: rule?.id ? `${rule.id}:batch` : undefined,
				pricing_plan: "batch",
				price_per_unit: Number.isFinite(price) ? String(price / 2) : rule?.price_per_unit,
				note: rule?.note ?? "Derived from OpenAI Batch API 50% discount",
			};
		}),
	};
}

function extractResponseBody(entry: any): any | null {
	if (!entry || typeof entry !== "object") return null;
	const statusCode = Number((entry as any)?.response?.status_code ?? (entry as any)?.status_code ?? 0);
	if (!Number.isFinite(statusCode) || statusCode < 200 || statusCode >= 300) return null;
	const body = (entry as any)?.response?.body;
	return body && typeof body === "object" ? body : null;
}

function extractCustomId(entry: any): string | null {
	return normalizeText(entry?.custom_id ?? entry?.id ?? entry?.request?.custom_id);
}

function extractOutputCustomId(entry: any, fallbackIndex: number): string {
	return extractCustomId(entry) ?? `response-${fallbackIndex + 1}`;
}

function extractErrorBody(entry: any): Record<string, unknown> | null {
	const candidate = entry?.error ?? entry?.response?.body?.error ?? entry?.response?.error;
	return candidate && typeof candidate === "object" && !Array.isArray(candidate)
		? candidate as Record<string, unknown>
		: null;
}

function extractRequestBody(entry: any): Record<string, unknown> | null {
	const body = entry?.body ?? entry?.request?.body;
	return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}

function extractRequestEndpoint(entry: any, fallback: unknown): unknown {
	return entry?.url ?? entry?.request?.url ?? fallback;
}

function isVideoBatchEndpoint(endpoint: unknown): boolean {
	return resolvePricingCapabilityCandidates(endpoint).some((capability) =>
		capability === "video.generate" || capability === "video.generation" || capability === "video.generations"
	);
}

function isImageBatchEndpoint(endpoint: unknown): boolean {
	return resolvePricingCapabilityCandidates(endpoint).some((capability) =>
		capability === "image.generate" ||
		capability === "image.generations" ||
		capability === "images.generations" ||
		capability === "images.generate" ||
		capability === "image.edit" ||
		capability === "images.edits"
	);
}

function isModerationBatchEndpoint(endpoint: unknown): boolean {
	return resolvePricingCapabilityCandidates(endpoint).some((capability) =>
		capability === "text.moderate" || capability === "moderations.create" || capability === "moderation"
	);
}

function responseImageCount(body: any, requestBody?: Record<string, unknown> | null): number {
	const fromData = Array.isArray(body?.data) ? body.data.length : 0;
	if (fromData > 0) return fromData;
	const requested = Number(requestBody?.n ?? body?.n);
	return Number.isFinite(requested) && requested > 0 ? Math.trunc(requested) : 1;
}

function responseVideoSeconds(body: any, requestBody?: Record<string, unknown> | null): number | undefined {
	return (
		resolveVideoSeconds(body ?? {}) ??
		resolveVideoSeconds((body as any)?.metadata ?? {}) ??
		resolveVideoSeconds((body as any)?.video_metadata ?? {}) ??
		resolveVideoSeconds((body as any)?.response?.videoMetadata ?? {}) ??
		resolveVideoSeconds(requestBody as any ?? {})
	);
}

function responseVideoSize(body: any, requestBody?: Record<string, unknown> | null): string | undefined {
	const sources = [
		body,
		(body as any)?.metadata,
		(body as any)?.video_metadata,
		(body as any)?.response?.videoMetadata,
		requestBody,
	];
	for (const source of sources) {
		if (!source || typeof source !== "object") continue;
		const value =
			(source as any).size ??
			(source as any).resolution ??
			(source as any).input_resolution ??
			(source as any).video_params?.size ??
			(source as any).video_params?.resolution ??
			(source as any).video_params?.input_resolution;
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

function resolveReservationId(batchId: string, meta: BatchJobMeta | null | undefined): string {
	const explicit = normalizeText(meta?.reservationId);
	return explicit ?? `${BATCH_RESERVATION_PREFIX}${batchId}`;
}

function hasReservation(meta: BatchJobMeta | null | undefined): boolean {
	return Boolean(normalizeText(meta?.reservationId) || (typeof meta?.reservedNanos === "number" && meta.reservedNanos > 0));
}

async function releaseBatchReservation(args: {
	workspaceId: string;
	batchId: string;
	meta: BatchJobMeta | null | undefined;
}): Promise<string> {
	if (!hasReservation(args.meta)) return "not_found";
	const released = await releaseWalletReservation({
		workspaceId: args.workspaceId,
		reservationId: resolveReservationId(args.batchId, args.meta),
		releaseRefId: args.batchId,
		...(normalizeText(args.meta?.apiKeyId) ? { keyId: normalizeText(args.meta?.apiKeyId) } : {}),
	});
	return released.status;
}

async function settleBatchCharge(args: {
	workspaceId: string;
	batchId: string;
	meta: BatchJobMeta | null | undefined;
	costNanos: number;
}): Promise<BatchChargeSettlement> {
	const costNanos = Math.max(0, Math.round(args.costNanos));
	if (costNanos <= 0) {
		if (!hasReservation(args.meta)) return { status: "zero_cost", charged: false, applied: true };
		const releaseStatus = await releaseBatchReservation(args);
		return {
			status: releaseStatus === "not_found" ? "zero_cost" : `released_${releaseStatus}`,
			charged: false,
			applied: releaseStatus === "released" || releaseStatus === "not_found",
		};
	}
	if (!hasReservation(args.meta)) {
		await recordUsageAndCharge({
			requestId: `${BATCH_CAPTURE_REQUEST_ID_PREFIX}:${args.batchId}`,
			workspaceId: args.workspaceId,
			cost_nanos: costNanos,
			...(normalizeText(args.meta?.apiKeyId) ? { keyId: normalizeText(args.meta?.apiKeyId) } : {}),
		});
		return { status: "charged_without_reservation", charged: true, applied: true };
	}

	const settled = await settleWalletReservation({
		workspaceId: args.workspaceId,
		reservationId: resolveReservationId(args.batchId, args.meta),
		actualNanos: costNanos,
		settleRefId: args.batchId,
		...(normalizeText(args.meta?.apiKeyId) ? { keyId: normalizeText(args.meta?.apiKeyId) } : {}),
	});
	if (settled.status === "captured" && (settled.applied || settled.alreadyApplied)) {
		return { status: settled.alreadyApplied ? "already_captured" : "captured", charged: true, applied: true };
	}
	return { status: settled.status, charged: false, applied: false };
}

async function recordBatchKeyUsage(args: {
	workspaceId: string;
	batchId: string;
	apiKeyId?: string | null;
	providerId: string;
	endpoint?: string | null;
	entries: any[];
	rowCostsByIndex: Array<number | null>;
}): Promise<void> {
	const apiKeyId = normalizeText(args.apiKeyId);
	if (!apiKeyId || args.entries.length === 0) return;
	const rows = args.entries.flatMap((entry, index) => {
		const body = extractResponseBody(entry);
		if (!body) return [];
		return [{
			custom_id: extractOutputCustomId(entry, index),
			model: normalizeText(body.model) ?? "batch/unknown",
			endpoint: normalizeBatchEndpointPath(extractRequestEndpoint(entry, args.endpoint)),
			cost_nanos: Math.max(0, Math.round(args.rowCostsByIndex[index] ?? 0)),
			usage: body.usage && typeof body.usage === "object" ? body.usage : {},
		}];
	});
	if (rows.length === 0) return;
	const { error } = await getSupabaseAdmin().rpc("gateway_record_batch_key_usage", {
		p_workspace_id: args.workspaceId,
		p_key_id: apiKeyId,
		p_batch_id: args.batchId,
		p_provider: args.providerId,
		p_rows: rows,
	});
	if (error) throw error;
	await setKeyVersion("id", apiKeyId, Date.now());
}

async function computeBatchSettlement(meta: BatchJobMeta, status: string, workspaceId: string, batchId: string): Promise<BatchSettlementComputation> {
	const completedCount = meta.requestCounts?.completed ?? null;
	const outputFileId = normalizeText(meta.outputFileId);
	const providerId = normalizeText(meta.provider) ?? OPENAI_BATCH_PROVIDER_ID;
	const supportsNativeResults =
		providerId === "anthropic" ||
		providerId === "google-ai-studio" ||
		providerId === "google-vertex" ||
		providerId === "mistral" ||
		providerId === "x-ai";
	if (!outputFileId && !supportsNativeResults) {
		if (status === "completed") return { ok: false, reason: "missing_output_file" };
		if ((completedCount ?? 0) > 0) return { ok: false, reason: "missing_output_file" };
		return {
			ok: true,
			costNanos: 0,
			costUsd: 0,
			charged: false,
			reason: status === "completed" ? "zero_cost" : status,
			pricedUsage: buildAggregatePricedUsage({ usage: createUsageAggregate(), costNanos: 0 }),
			pricingBreakdown: {
				total_nanos: 0,
				total_usd_str: "0.000000000",
				total_cents: 0,
			},
			outputEntries: [],
			rowCostsByIndex: [],
		};
	}

	const entries = await fetchProviderBatchOutputEntries(meta, workspaceId);
	const downloadedSuccessfulResponses = entries.reduce(
		(total, entry) => total + (extractResponseBody(entry) ? 1 : 0),
		0,
	);
	if (completedCount != null && downloadedSuccessfulResponses !== completedCount) {
		return { ok: false, reason: "successful_output_count_mismatch" };
	}
	const inputEntriesByCustomId = new Map<string, any>();
	const canonicalModelsByCustomId = new Map<string, string>();
	const submittedCustomIds = new Set<string>();
	for (let offset = 0; ; offset += 1000) {
		const rows = await listBatchRequestRows({ workspaceId, batchId, limit: 1000, offset });
		for (const row of rows) {
			submittedCustomIds.add(row.customId);
			const canonicalModel = normalizeText(row.meta?.canonical_model);
			if (canonicalModel) canonicalModelsByCustomId.set(row.customId, canonicalModel);
		}
		if (rows.length < 1000) break;
	}
	if (providerId === "google-vertex" && entries.some((entry) => !submittedCustomIds.has(extractCustomId(entry) ?? ""))) {
		return { ok: false, reason: "unknown_output_custom_id" };
	}
	if (
		providerId === OPENAI_BATCH_PROVIDER_ID &&
		(isVideoBatchEndpoint(meta.endpoint) || isImageBatchEndpoint(meta.endpoint)) &&
		normalizeText(meta.inputFileId)
	) {
		const inputText = await fetchProviderFileText(providerId, String(meta.inputFileId), 20 * 1024 * 1024, {
			workspaceId,
			keySource: meta.keySource,
			byokKeyId: meta.byokKeyId,
		});
		for (const inputEntry of parseJsonLines(inputText)) {
			const customId = extractCustomId(inputEntry);
			if (customId) inputEntriesByCustomId.set(customId, inputEntry);
		}
	}
	const usageAggregate = createUsageAggregate();
	let totalNanos = 0;
	let successfulResponses = 0;
	let pricedResponses = 0;
	let missingUsageResponses = 0;
	const pricingLines = new Map<string, BatchPricingLineAggregate>();
	const rowCostsByIndex: Array<number | null> = [];

	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		const body = extractResponseBody(entry);
		if (!body) continue;
		successfulResponses += 1;
		const requestEntry = inputEntriesByCustomId.get(extractCustomId(entry) ?? "");
		const requestBody = extractRequestBody(requestEntry);
		const endpoint = extractRequestEndpoint(requestEntry, meta.endpoint);
		const usage = body.usage;
		const videoEndpoint = isVideoBatchEndpoint(endpoint);
		if (videoEndpoint) {
			const videoStatus = String(body.status ?? "").toLowerCase();
			if (["failed", "cancelled", "canceled", "expired"].includes(videoStatus)) {
				rowCostsByIndex[index] = 0;
				pricedResponses += 1;
				continue;
			}
			if (videoStatus !== "completed") return { ok: false, reason: "video_output_not_terminal" };
		}
		const imageEndpoint = isImageBatchEndpoint(endpoint);
		const moderationEndpoint = isModerationBatchEndpoint(endpoint);
		if ((!usage || typeof usage !== "object") && !videoEndpoint && !imageEndpoint && !moderationEndpoint) {
			missingUsageResponses += 1;
			continue;
		}
		const model = canonicalModelsByCustomId.get(extractCustomId(entry) ?? "") ?? normalizeText(body.model) ?? normalizeText(requestBody?.model) ?? normalizeText(meta.model);
		if (!model) return { ok: false, reason: "missing_model" };
		const priceCard = await resolveBatchPriceCard({
			providerId,
			model,
			endpoint,
		});
		if (!priceCard?.card) return { ok: false, reason: "price_card_missing" };
		let priced: Record<string, unknown>;
		let usageSample: Record<string, unknown>;
		if (videoEndpoint) {
			const seconds =
				pickFirstFiniteNumber(usage, ["output_video_seconds", "video_seconds", "duration_seconds", "seconds"]) ??
				responseVideoSeconds(body, requestBody);
			if (!seconds || seconds <= 0) {
				missingUsageResponses += 1;
				continue;
			}
			const size = responseVideoSize(body, requestBody);
			const requestOptions = {
				...(requestBody ?? {}),
				...body,
				...buildVideoPricingRequestOptions({
					...(requestBody ?? {}),
					...body,
					size,
					resolution: size,
					seconds,
				} as any),
				pricing_plan: "batch",
				service_tier: "batch",
			};
			priced = computeVideoPricedUsage({
				seconds,
				card: priceCard.card as any,
				model,
				requestOptions,
			}) as Record<string, unknown>;
			usageSample = {
				...(usage && typeof usage === "object" ? usage : {}),
				output_video_seconds: seconds,
				seconds,
			};
		} else {
			const billableUsage = moderationEndpoint && (!usage || typeof usage !== "object")
				? { requests: 1 }
				: imageEndpoint
					? {
						...(usage && typeof usage === "object" ? usage as Record<string, unknown> : {}),
						requests: pickFirstFiniteNumber(usage, ["requests"]) ?? 1,
						output_image: pickFirstFiniteNumber(usage, ["output_image", "output_images", "images"]) ?? responseImageCount(body, requestBody),
					}
					: usage as Record<string, unknown>;
			priced = computeBill(
				billableUsage,
				priceCard.card,
				{
					pricing_plan: priceCard.pricingPlan,
					service_tier: "batch",
					batch_endpoint: normalizeBatchEndpointPath(endpoint),
					batch_capability: priceCard.capability,
					...(imageEndpoint ? buildImagePricingRequestOptions(requestBody ?? body, {
						...body,
						...billableUsage,
					}) : {}),
				},
				priceCard.pricingPlan,
			) as Record<string, unknown>;
			usageSample = billableUsage;
		}
		const rowNanos = extractPricedTotalNanos(priced);
		if (rowNanos <= 0 && hasExplicitEmptyPricingLines(priced) && hasPositivePricingRule(priceCard.card)) {
			return { ok: false, reason: "price_card_missing" };
		}
		totalNanos += rowNanos;
		rowCostsByIndex[index] = rowNanos;
		addPricedLines(pricingLines, priced);
		addUsageSample(usageAggregate, usageSample);
		pricedResponses += 1;
	}

	if (successfulResponses > 0 && pricedResponses !== successfulResponses) {
		return {
			ok: false,
			reason: missingUsageResponses > 0 ? "missing_usage" : "unpriced_successful_responses",
		};
	}
	if (completedCount != null && successfulResponses !== completedCount) {
		return { ok: false, reason: "successful_output_count_mismatch" };
	}

	if ((completedCount ?? 0) > 0 && successfulResponses === 0) {
		return { ok: false, reason: "missing_successful_output_rows" };
	}
	if (status === "completed" && successfulResponses === 0) {
		return { ok: false, reason: "missing_successful_output_rows" };
	}

	const providerReferenceNanos = Math.max(0, Math.round(totalNanos));
	let costNanos = providerReferenceNanos;
	let pricedUsage = buildAggregatePricedUsage({
		usage: usageAggregate,
		costNanos: providerReferenceNanos,
		pricingLines: serializePricingLineAggregates(pricingLines),
	});
	if (meta.keySource === "byok" && successfulResponses > 0) {
		const pricedIndexes = rowCostsByIndex
			.map((cost, index) => cost == null ? null : { cost, index })
			.filter((entry): entry is { cost: number; index: number } => entry !== null);
		const byok = await applyByokServiceFee({
			workspaceId,
			idempotencyKey: `batch:${batchId}`,
			isByok: true,
			requestCount: successfulResponses,
			baseCostNanos: providerReferenceNanos,
			baseCostsNanos: pricedIndexes.map((entry) => entry.cost),
			pricedUsage,
		});
		costNanos = byok.totalNanos;
		pricedUsage = byok.pricedUsage;
		byok.chargedCostsNanos?.forEach((cost, index) => {
			const outputIndex = pricedIndexes[index]?.index;
			if (outputIndex != null) rowCostsByIndex[outputIndex] = cost;
		});
	}
	const partialSuccess = isPartialSuccess(meta);
	const reason =
		costNanos > 0
			? partialSuccess
				? "charged_partial_success"
				: "charged"
			: status === "completed"
				? partialSuccess
					? "partial_success_zero_cost"
					: "zero_cost"
				: partialSuccess
					? `partial_success_${status}`
					: status;
	return {
		ok: true,
		costNanos,
		costUsd: costNanos / 1e9,
		charged: costNanos > 0,
		reason,
		pricedUsage,
		pricingBreakdown: {
			total_nanos: costNanos,
			total_usd_str: (costNanos / 1e9).toFixed(9),
			total_cents: Math.trunc(costNanos / 10_000_000),
			completed_requests: successfulResponses,
			failed_requests: meta.requestCounts?.failed ?? null,
			total_requests: meta.requestCounts?.total ?? null,
			...(meta.keySource === "byok" ? { byok_reference_total_nanos: providerReferenceNanos } : {}),
		},
		outputEntries: entries,
		rowCostsByIndex,
	};
}

async function recordBatchJobFact(record: BatchJobRecord, status: string, observedAtMs: number): Promise<void> {
	if (!record.meta) return;
	try {
		const provider = normalizeText(record.meta.provider) ?? normalizeText(record.provider);
		const modelSlug = provider ? await resolveAsyncJobModelSlug(provider, record.meta.model ?? record.model) : null;
		await recordAsyncJobFact(buildBatchJobFact({
			record,
			status,
			observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : Date.now(),
			modelSlug,
		}));
	} catch (error) {
		console.error("async_job_fact_record_failed", {
			workspaceId: record.workspaceId,
			kind: "batch",
			internalId: record.batchId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

export async function finalizeBatchJob(args: FinalizeBatchJobArgs): Promise<FinalizeBatchJobResult> {
	const record = await getBatchJobRecord(args.workspaceId, args.batchId);
	const currentStatus = normalizeBatchStatus(record?.status);
	let status = normalizeBatchStatus(args.status ?? record?.status);
	if (!record?.meta || !isTerminalBatchStatus(status)) {
		return {
			status,
			charged: false,
			billed: false,
			reason: "non_terminal_status",
		};
	}
	if (isTerminalBatchStatus(currentStatus) && currentStatus !== status) {
		console.warn("batch_finalize_stale_terminal_status_ignored", {
			workspaceId: args.workspaceId,
			batchId: args.batchId,
			currentStatus,
			incomingStatus: status,
		});
		return {
			status: currentStatus,
			charged: false,
			billed: await isBatchJobBilled(args.workspaceId, args.batchId),
			reason: "stale_terminal_status",
		};
	}
	status = status === "canceled" ? "cancelled" : status;

	const previousFinalizedAt = record.meta.finalizedAt;
	const finalizedAt = isTerminalBatchStatus(currentStatus) &&
		typeof previousFinalizedAt === "string" && Number.isFinite(Date.parse(previousFinalizedAt))
		? previousFinalizedAt
		: new Date().toISOString();
	const finalizedAtMs = Date.parse(finalizedAt);
	const providerDispatchedAtMs = Number(record.meta.providerDispatchedAtMs);
	const generationMs = Number.isFinite(providerDispatchedAtMs)
		? Math.max(0, Math.round(finalizedAtMs - providerDispatchedAtMs))
		: null;
	const completionTimingPatch = generationMs === null
		? {}
		: { durationMs: generationMs, generationMs };
	const alreadyBilled = await isBatchJobBilled(args.workspaceId, args.batchId);
	if (!alreadyBilled) {
		// Time to result, once per job: the fact's unique key ignores a billing retry's second write,
		// and finalizedAt (the observed completion) is kept from the first finalization.
		await recordBatchJobFact(record, status, finalizedAtMs);
	}
	if (alreadyBilled) {
		await setBatchJobStatus(args.workspaceId, args.batchId, status, {
			...completionTimingPatch,
			finalizedAt,
			billingReason: "already_billed",
		});
		await emitBatchFinalizationTelemetry({
			workspaceId: args.workspaceId,
			batchId: args.batchId,
			meta: record.meta,
			status,
			finalizedAtMs,
			costNanos: Math.max(0, Number(record.meta.costNanos ?? 0) || 0),
			usage: record.meta.pricedUsage,
		});
		return {
			status,
			charged: false,
			billed: true,
			reason: "already_billed",
		};
	}

	if (isVoidedBatchStatus(status) && !shouldInspectTerminalOutput(record.meta)) {
		let releaseReason = status;
		let releaseApplied = !hasReservation(record.meta);
		try {
			const releaseStatus = await releaseBatchReservation({
				workspaceId: args.workspaceId,
				batchId: args.batchId,
				meta: record.meta,
			});
			releaseApplied = releaseStatus === "released" || releaseStatus === "not_found";
			releaseReason = releaseStatus === "not_found" ? status : `released_${releaseStatus}`;
		} catch (error) {
			console.error("batch_reservation_release_failed", {
				error,
				workspaceId: args.workspaceId,
				batchId: args.batchId,
				status,
			});
			await setBatchJobStatus(args.workspaceId, args.batchId, status, {
				...completionTimingPatch,
				finalizedAt,
				charged: false,
				costNanos: 0,
				costUsd: 0,
				billingReason: "release_failed",
				reservationStatus: "release_failed",
			});
			return {
				status,
				charged: false,
				billed: false,
				reason: "release_failed",
			};
		}
		if (!releaseApplied) {
			await setBatchJobStatus(args.workspaceId, args.batchId, status, {
				finalizedAt,
				charged: false,
				billingReason: `settlement_not_applied:${releaseReason}`,
				reservationStatus: releaseReason,
			});
			return {
				status,
				charged: false,
				billed: false,
				reason: `settlement_not_applied:${releaseReason}`,
			};
		}
		await setBatchJobStatus(args.workspaceId, args.batchId, status, {
			...completionTimingPatch,
			finalizedAt,
			charged: false,
			costNanos: 0,
			costUsd: 0,
			billingReason: releaseReason,
			reservationStatus: releaseReason,
		});
		await markBatchJobBilled(args.workspaceId, args.batchId);
		await emitBatchFinalizationTelemetry({
			workspaceId: args.workspaceId,
			batchId: args.batchId,
			meta: record.meta,
			status,
			finalizedAtMs,
			costNanos: 0,
		});
		return {
			status,
			charged: false,
			billed: true,
			reason: releaseReason,
		};
	}

	const settlement = await computeBatchSettlement(record.meta, status, args.workspaceId, args.batchId);
	if (!settlement.ok) {
		await setBatchJobStatus(args.workspaceId, args.batchId, status, {
			...completionTimingPatch,
			finalizedAt,
			charged: false,
			billingReason: settlement.reason,
		});
		return {
			status,
			charged: false,
			billed: false,
			reason: settlement.reason,
		};
	}

	if (settlement.costNanos === 0 && Number(record.meta.reservedNanos) > 0 && record.meta.keySource !== "byok" && Number(settlement.pricedUsage.requests) > 0) {
		await setBatchJobStatus(args.workspaceId, args.batchId, status, {
			...completionTimingPatch, finalizedAt, charged: false, billingReason: "unexpected_zero_cost",
			pricedUsage: settlement.pricedUsage, pricingBreakdown: settlement.pricingBreakdown,
		});
		if (record.meta.billingReason !== "unexpected_zero_cost") await emitGatewayOperationalFailure({
			workflow: "batch_finalization", workspaceId: args.workspaceId, resourceId: args.batchId,
			reason: "unexpected_zero_cost", error: new Error("Successful batch rows priced at zero despite a paid reservation; hold retained"),
		});
		return { status, charged: false, billed: false, reason: "unexpected_zero_cost" };
	}
	let settlementReason = settlement.reason;
	let reservationStatus: string | null = null;
	let chargeApplied = settlement.costNanos <= 0;
	try {
		const chargeSettlement = await settleBatchCharge({
			workspaceId: args.workspaceId,
			batchId: args.batchId,
			meta: record.meta,
			costNanos: settlement.costNanos,
		});
		reservationStatus = chargeSettlement.status;
		chargeApplied = chargeSettlement.applied;
		if (hasReservation(record.meta) && reservationStatus && reservationStatus !== "not_found") {
			settlementReason = `${settlement.reason}:${reservationStatus}`;
		}
	} catch (error) {
		await setBatchJobStatus(args.workspaceId, args.batchId, status, {
			...completionTimingPatch,
			finalizedAt,
			charged: false,
			billingReason: "settlement_failed",
		});
		console.error("batch_job_settlement_failed", {
			error,
			workspaceId: args.workspaceId,
			batchId: args.batchId,
			status,
		});
		await emitGatewayOperationalFailure({
			workflow: "batch_finalization",
			workspaceId: args.workspaceId,
			resourceId: args.batchId,
			reason: "batch_job_settlement_failed",
			error,
		});
		return {
			status,
			charged: false,
			billed: false,
			reason: "settlement_failed",
		};
	}
	if (!chargeApplied) {
		const reason = `settlement_not_applied:${reservationStatus ?? "unknown"}`;
		await setBatchJobStatus(args.workspaceId, args.batchId, status, {
			finalizedAt,
			charged: false,
			billingReason: reason,
			...(reservationStatus ? { reservationStatus } : {}),
		});
		return {
			status,
			charged: false,
			billed: false,
			reason,
		};
	}

	await setBatchJobStatus(args.workspaceId, args.batchId, status, {
		...completionTimingPatch,
		finalizedAt,
		charged: settlement.charged && chargeApplied,
		costNanos: settlement.costNanos,
		costUsd: settlement.costUsd,
		billingReason: settlementReason,
		...(reservationStatus ? { reservationStatus } : {}),
		pricedUsage: settlement.pricedUsage,
		pricingBreakdown: settlement.pricingBreakdown,
	});
	if (settlement.outputEntries.length > 0) {
		const completedAt = new Date().toISOString();
		const providerId = normalizeText(record.meta.provider) ?? OPENAI_BATCH_PROVIDER_ID;
		const rows = settlement.outputEntries.map((entry, index): BatchRequestRowInput => {
			const body = extractResponseBody(entry);
			const responseStatus = Number(entry?.response?.status_code ?? entry?.status_code ?? 0);
			const errorBody = extractErrorBody(entry);
			return {
				provider: providerId,
				nativeBatchId: record.meta?.nativeBatchId ?? args.batchId,
				customId: extractOutputCustomId(entry, index),
				requestIndex: index,
				model: normalizeText(body?.model) ?? normalizeText(record.meta?.model),
				status: body ? "completed" : errorBody ? "failed" : status,
				responseStatus: Number.isFinite(responseStatus) && responseStatus > 0 ? responseStatus : null,
				responseBody: null,
				errorBody,
				usage: body?.usage && typeof body.usage === "object" ? body.usage as Record<string, unknown> : null,
				costNanos: settlement.rowCostsByIndex[index] ?? null,
				costUsd:
					typeof settlement.rowCostsByIndex[index] === "number"
						? (settlement.rowCostsByIndex[index] as number) / 1_000_000_000
						: null,
				meta: { finalized_from_output_file: true, response_body_omitted: true },
				completedAt,
			};
		});
		await saveBatchRequestRows({
			workspaceId: args.workspaceId,
			batchId: args.batchId,
			rows,
		}).catch((error) => {
			console.error("batch_request_rows_finalize_failed", {
				error,
				workspaceId: args.workspaceId,
				batchId: args.batchId,
			});
		});
	}
	if (chargeApplied) {
		try {
			await recordBatchKeyUsage({
				workspaceId: args.workspaceId,
				batchId: args.batchId,
				apiKeyId: record.meta.apiKeyId,
				providerId: normalizeText(record.meta.provider) ?? OPENAI_BATCH_PROVIDER_ID,
				endpoint: normalizeText(record.meta.endpoint),
				entries: settlement.outputEntries,
				rowCostsByIndex: settlement.rowCostsByIndex,
			});
		} catch (error) {
			await setBatchJobStatus(args.workspaceId, args.batchId, status, {
				finalizedAt,
				billingReason: "key_usage_persistence_failed",
			});
			await emitGatewayOperationalFailure({
				workflow: "batch_finalization",
				workspaceId: args.workspaceId,
				resourceId: args.batchId,
				reason: "batch_key_usage_persistence_failed",
				error,
			});
			return {
				status,
				charged: settlement.charged,
				billed: false,
				reason: "key_usage_persistence_failed",
			};
		}
	}
	if (chargeApplied) {
		await markBatchJobBilled(args.workspaceId, args.batchId);
	}
	if (chargeApplied) {
		await emitBatchFinalizationTelemetry({
			workspaceId: args.workspaceId,
			batchId: args.batchId,
			meta: record.meta,
			status,
			finalizedAtMs,
			costNanos: settlement.costNanos,
			usage: settlement.pricedUsage,
		});
	}
	return {
		status,
		charged: settlement.charged && chargeApplied,
		billed: chargeApplied,
		reason: settlementReason,
	};
}
