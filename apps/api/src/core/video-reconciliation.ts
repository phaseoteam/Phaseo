// Purpose: Poll provider status for pending async video jobs.
// Why: Webhooks are not guaranteed for every provider/state transition.
// How: Reads pending jobs and checks provider-native status APIs.

import { normalizeGoogleInteractionVideoPayload } from "@providers/google-video/interactions";
import { getBindings } from "@/runtime/env";
import {
	isOpenAICompatProvider,
	openAICompatHeaders,
	openAICompatUrl,
	resolveOpenAICompatConfig,
} from "@providers/openai-compatible/config";
import { loadByokKey } from "@providers/byok";
import { META_API_KEY_ENVS } from "@providers/meta/config";
import {
	decodeGoogleAiStudioOperationId,
	decodeGoogleVertexOperationId,
	extractGoogleOperationError,
	inferGoogleModelFromOperation,
	isGoogleOperationsGetAuthFailure,
	mapGoogleOperationErrorToVideoStatus,
	normalizeGoogleVideoModelName,
	redactSensitiveUrl,
	resolveGoogleVideoAuth,
} from "@providers/google-video/shared";
import { resolveVertexAccessToken, resolveVertexApiBase } from "@providers/google-vertex/auth";
import type { VideoJobMeta, VideoJobRecord } from "@core/video-jobs";
import { buildVideoPricingRequestOptions } from "@core/video-request-options";
import { bflVideoPricingOptions, trustedBflPollingUrl } from "@providers/black-forest-labs/video";

const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_BYTEDANCE_BASE_URL = "https://ark.ap-southeast.bytepluses.com";
const DEFAULT_RUNWAY_BASE_URL = "https://api.dev.runwayml.com";
const DEFAULT_LTX_BASE_URL = "https://api.ltx.io";
const DASHSCOPE_TASK_PREFIX = "dscope_";
const XAI_VIDEO_PREFIX = "xaivid_";
const MINIMAX_VIDEO_PREFIX = "mmxvid_";
const BYTEDANCE_VIDEO_PREFIX = "bdvid_";
const RUNWAY_VIDEO_PREFIX = "rwyvid_";
const ATLAS_VIDEO_PREFIX = "atlsvid_";
const FAL_VIDEO_PREFIX = "falvid_";
const DEFAULT_FAL_QUEUE_BASE_URL = "https://queue.fal.run";

type FalVideoIdentity = { endpoint: string; requestId: string };

function decodeFalVideoIdentity(value: string | null | undefined): FalVideoIdentity | null {
	if (!value?.startsWith(FAL_VIDEO_PREFIX)) return null;
	try {
		const encoded = value.slice(FAL_VIDEO_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
		const parsed = JSON.parse(atob(encoded + "===".slice((encoded.length + 3) % 4)));
		if (!toNonEmptyString(parsed?.endpoint) || !toNonEmptyString(parsed?.requestId)) return null;
		return parsed as FalVideoIdentity;
	} catch {
		return null;
	}
}

function toNonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function toPositiveNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		return value;
	}
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Number(value.trim());
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	return undefined;
}

function toNonNegativeNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
		return value;
	}
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Number(value.trim());
		if (Number.isFinite(parsed) && parsed >= 0) return parsed;
	}
	return undefined;
}

type VideoProviderLifecycleStatus = "queued" | "in_progress" | "completed" | "failed" | "cancelled" | "expired";

function mapOpenAiVideoStatus(value: unknown): VideoProviderLifecycleStatus {
	const status = String(value ?? "").toLowerCase();
	if (status === "completed" || status === "succeeded") return "completed";
	if (status === "cancelled" || status === "canceled") return "cancelled";
	if (status === "expired") return "expired";
	if (status === "failed" || status === "error") return "failed";
	if (status === "processing" || status === "in_progress" || status === "running") return "in_progress";
	return "queued";
}

function mapXAiVideoStatus(value: unknown): VideoProviderLifecycleStatus {
	const status = String(value ?? "").toLowerCase();
	if (
		status === "done" ||
		status === "success" ||
		status === "succeeded" ||
		status === "completed" ||
		status === "finished"
	) {
		return "completed";
	}
	if (status === "cancelled" || status === "canceled") return "cancelled";
	if (status === "expired") return "expired";
	if (status === "failed" || status === "error") return "failed";
	if (status === "pending" || status === "running" || status === "processing" || status === "in_progress") {
		return "in_progress";
	}
	return "queued";
}

function mapMiniMaxVideoStatus(value: unknown): VideoProviderLifecycleStatus {
	const status = String(value ?? "").toLowerCase();
	if (status === "success" || status === "succeeded" || status === "completed" || status === "finished") {
		return "completed";
	}
	if (status === "cancelled" || status === "canceled") return "cancelled";
	if (status === "expired") return "expired";
	if (status === "fail" || status === "failed" || status === "error") return "failed";
	if (status === "running" || status === "processing" || status === "in_progress") return "in_progress";
	return "queued";
}

function mapBytedanceVideoStatus(value: unknown): VideoProviderLifecycleStatus {
	const status = String(value ?? "").toLowerCase();
	if (status === "succeeded" || status === "success" || status === "completed" || status === "done") {
		return "completed";
	}
	if (status === "cancelled" || status === "canceled") return "cancelled";
	if (status === "expired") return "expired";
	if (status === "failed" || status === "error") return "failed";
	if (status === "running" || status === "processing" || status === "in_progress") return "in_progress";
	return "queued";
}

function mapRunwayVideoStatus(value: unknown): VideoProviderLifecycleStatus {
	const status = String(value ?? "").toLowerCase();
	if (status === "success" || status === "succeeded" || status === "completed" || status === "finished") {
		return "completed";
	}
	if (status === "cancelled" || status === "canceled") return "cancelled";
	if (status === "expired") return "expired";
	if (status === "failed" || status === "error") return "failed";
	if (status === "running" || status === "processing" || status === "in_progress") return "in_progress";
	if (status === "throttled") return "queued";
	return "queued";
}

function mapAtlasCloudVideoStatus(value: unknown): VideoProviderLifecycleStatus {
	const status = String(value ?? "").toLowerCase();
	if (status === "success" || status === "succeeded" || status === "completed" || status === "finished") {
		return "completed";
	}
	if (status === "cancelled" || status === "canceled") return "cancelled";
	if (status === "expired") return "expired";
	if (status === "failed" || status === "error") return "failed";
	if (status === "running" || status === "processing" || status === "in_progress" || status === "pending") {
		return "in_progress";
	}
	return "queued";
}

function decodePrefixedBase64Id(value: string, prefix: string): string | null {
	if (!value.startsWith(prefix)) return null;
	const b64 = value.slice(prefix.length).replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "===".slice((b64.length + 3) % 4);
	try {
		return atob(padded);
	} catch {
		return null;
	}
}

function resolveStoredProviderTaskId(
	job: VideoJobRecord,
	decodeLegacy: (value: string) => string | null,
): string | null {
	return (
		toNonEmptyString(job.nativeId) ??
		toNonEmptyString(job.meta?.providerTaskId) ??
		decodeLegacy(job.videoId)
	);
}

function resolveRunwayApiVersion(job: VideoJobRecord, bindings: Record<string, string | undefined>): string | undefined {
	const configured = String(bindings.RUNWAY_API_VERSION ?? "").trim();
	return configured.length > 0 ? configured : "2024-11-06";
}

type VideoProviderStatusResult = {
	status: VideoProviderLifecycleStatus;
	providerId: string;
	model?: string;
	seconds?: number;
	progress?: number;
	requestOptions?: Record<string, unknown>;
	metaPatch?: Record<string, unknown>;
	raw?: unknown;
};

function normalizeProgressPercent(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) {
		return Math.max(0, Math.min(100, Math.round(value)));
	}
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Number(value.trim());
		if (Number.isFinite(parsed)) {
			return Math.max(0, Math.min(100, Math.round(parsed)));
		}
	}
	return undefined;
}

async function resolveProviderPollingKey(args: {
	job: VideoJobRecord;
	providerId: string;
	defaultEnvKey: string;
	additionalEnvKeys?: readonly string[];
}): Promise<string | null> {
	const { job, providerId, defaultEnvKey, additionalEnvKeys = [] } = args;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	let key: string | null = null;
	for (const envKey of [defaultEnvKey, ...additionalEnvKeys]) {
		const candidate = bindings[envKey];
		if (typeof candidate === "string" && candidate.trim().length > 0) {
			key = candidate;
			break;
		}
	}
	if (job.meta?.keySource === "byok" && job.meta.byokKeyId) {
		const byok = await loadByokKey({
			workspaceId: job.workspaceId,
			providerId,
			metaList: [{
				id: job.meta.byokKeyId,
				providerId,
				fingerprintSha256: "",
				keyVersion: null,
				alwaysUse: true,
			}],
		});
		if (byok?.key) {
			key = byok.key;
		}
	}
	return key;
}

async function resolveGoogleVertexPollingCredential(job: VideoJobRecord): Promise<string | null> {
	const gatewayOrByok = await resolveProviderPollingKey({
		job,
		providerId: "google-vertex",
		defaultEnvKey: "GOOGLE_VERTEX_ACCESS_TOKEN",
	});
	if (gatewayOrByok) return gatewayOrByok;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	return bindings.GOOGLE_VERTEX_API_KEY ?? null;
}

async function fetchOpenAiVideoStatus(
	job: VideoJobRecord,
	providerId: string,
): Promise<VideoProviderStatusResult | null> {
	const config = resolveOpenAICompatConfig(providerId);
	const key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: config.apiKeyEnv ?? "OPENAI_API_KEY",
		additionalEnvKeys: providerId === "meta" ? META_API_KEY_ENVS.filter((envKey) => envKey !== config.apiKeyEnv) : [],
	});
	if (!key) return null;
	const nativeId =
		typeof job.nativeId === "string" && job.nativeId.trim().length > 0
			? job.nativeId.trim()
			: job.videoId;
	const res = await fetch(openAICompatUrl(providerId, `/videos/${encodeURIComponent(nativeId)}`), {
		method: "GET",
		headers: {
			...openAICompatHeaders(providerId, key),
			"Accept": "application/json",
		},
	});
	if (!res.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;
	const status = mapOpenAiVideoStatus((json as any).status);
	return {
		status,
		providerId,
		model: String((json as any).model ?? job.model ?? "").trim() || undefined,
		seconds: toPositiveNumber((json as any).seconds ?? (json as any).duration_seconds ?? (json as any).result?.seconds),
		progress:
			normalizeProgressPercent((json as any).progress) ??
			normalizeProgressPercent((json as any).status_details?.progress) ??
			normalizeProgressPercent((json as any).result?.progress),
		requestOptions: buildVideoPricingRequestOptions({
			resolution: (json as any).resolution ?? (json as any).size ?? job.meta?.resolution,
			quality: (json as any).quality ?? job.meta?.quality,
		}),
		raw: json,
	};
}

function extractAtlasCloudPayload(json: unknown): Record<string, unknown> | null {
	if (!json || typeof json !== "object" || Array.isArray(json)) return null;
	const top = json as Record<string, unknown>;
	const nestedData = top.data;
	if (nestedData && typeof nestedData === "object" && !Array.isArray(nestedData)) {
		return nestedData as Record<string, unknown>;
	}
	return top;
}

function extractAtlasCloudOutputUrl(payload: Record<string, unknown>): string | undefined {
	const directOutputs = Array.isArray(payload.outputs) ? payload.outputs : [];
	for (const item of directOutputs) {
		if (typeof item === "string" && item.trim().length > 0) return item.trim();
		if (item && typeof item === "object" && !Array.isArray(item)) {
			const record = item as Record<string, unknown>;
			const uri =
				toNonEmptyString(record.url) ??
				toNonEmptyString(record.uri) ??
				toNonEmptyString(record.video_url) ??
				toNonEmptyString(record.videoUrl);
			if (uri) return uri;
		}
	}
	const outputArray = Array.isArray(payload.output) ? payload.output : [];
	for (const item of outputArray) {
		if (item && typeof item === "object" && !Array.isArray(item)) {
			const record = item as Record<string, unknown>;
			const uri =
				toNonEmptyString(record.url) ??
				toNonEmptyString(record.uri) ??
				toNonEmptyString(record.video_url) ??
				toNonEmptyString(record.videoUrl);
			if (uri) return uri;
		}
	}
	const urls = payload.urls;
	if (urls && typeof urls === "object" && !Array.isArray(urls)) {
		for (const value of Object.values(urls as Record<string, unknown>)) {
			const uri = toNonEmptyString(value);
			if (uri) return uri;
		}
	}
	return (
		toNonEmptyString((payload as any).video_url) ??
		toNonEmptyString((payload as any).videoUrl)
	);
}

async function fetchAtlasCloudVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const taskId = resolveStoredProviderTaskId(job, (value) => decodePrefixedBase64Id(value, ATLAS_VIDEO_PREFIX));
	if (!taskId) return null;
	const providerId = String(job.provider ?? "atlascloud").trim().toLowerCase() || "atlascloud";
	const key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: "ATLAS_CLOUD_API_KEY",
	});
	if (!key) return null;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const baseUrl = String(bindings.ATLAS_CLOUD_BASE_URL || "https://api.atlascloud.ai").replace(/\/+$/, "");
	const headers: Record<string, string> = {
		Authorization: `Bearer ${key}`,
		"Content-Type": "application/json",
		Accept: "application/json",
	};

	const predictionRes = await fetch(`${baseUrl}/api/v1/model/prediction/${encodeURIComponent(taskId)}`, {
		method: "GET",
		headers,
	});
	let finalRes = predictionRes;
	if (!predictionRes.ok) {
		const resultRes = await fetch(`${baseUrl}/api/v1/model/result/${encodeURIComponent(taskId)}`, {
			method: "GET",
			headers,
		});
		if (resultRes.ok) {
			finalRes = resultRes;
		}
	}
	if (!finalRes.ok) return null;
	const json = await finalRes.json().catch(() => null);
	const payload = extractAtlasCloudPayload(json);
	if (!payload) return null;
	const status = mapAtlasCloudVideoStatus(payload.status);
	const outputUrl = extractAtlasCloudOutputUrl(payload);
	return {
		status,
		providerId,
		model: String(payload.model ?? job.model ?? "").trim() || undefined,
		seconds: toPositiveNumber(
			payload.seconds ??
			payload.duration_seconds ??
			payload.duration ??
			payload.video_duration ??
			job.meta?.seconds,
		),
		requestOptions: buildVideoPricingRequestOptions({
			resolution: payload.resolution ?? payload.size ?? job.meta?.resolution,
			quality: payload.quality ?? job.meta?.quality,
		}),
		metaPatch: {
			providerTaskId: taskId,
			...(outputUrl ? { atlasOutputUrl: outputUrl } : {}),
		},
		raw: json,
	};
}

async function fetchGoogleAiStudioVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const operationName =
		toNonEmptyString(job.nativeId) ??
		toNonEmptyString(job.meta?.googleOperationName) ??
		toNonEmptyString(job.meta?.providerTaskId) ??
		decodeGoogleAiStudioOperationId(job.videoId);
	if (!operationName) return null;
	const providerId = String(job.provider ?? "google-ai-studio").trim() || "google-ai-studio";
	const key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: "GOOGLE_AI_STUDIO_API_KEY",
	});
	if (!key) return null;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const oauthOverride =
		job.meta?.keySource === "byok"
			? ""
			: String(bindings.GOOGLE_VIDEO_OAUTH_BEARER_TOKEN ?? "").trim();
	const credentialForVideo = oauthOverride || key;
	const googleAuth = resolveGoogleVideoAuth(credentialForVideo);
	const statusUrlObj = new URL(`${GOOGLE_BASE_URL}/v1beta/${operationName}`);
	const statusUrl = statusUrlObj.toString();
	const requestHeaders: Record<string, string> = {
		"Content-Type": "application/json",
		...(googleAuth.kind === "api_key"
			? { "x-goog-api-key": googleAuth.value }
			: { Authorization: `Bearer ${googleAuth.value}` }),
	};
	console.info("video_reconcile_google_poll_start", {
		workspaceId: job.workspaceId,
		videoId: job.videoId,
		providerId,
		operationName,
		authKind: googleAuth.kind,
		outboundHeaderNames: Object.keys(requestHeaders),
		hasApiKeyHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "x-goog-api-key"),
		hasAuthorizationHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "Authorization"),
		statusUrl: redactSensitiveUrl(statusUrl),
		keySource: job.meta?.keySource ?? "gateway",
	});
	const res = await fetch(statusUrl, {
		method: "GET",
		headers: requestHeaders,
	});
	if (!res.ok) {
		const bodyJson = await res.clone().json().catch(() => null);
		const bodyPreview = await res
			.clone()
			.text()
			.then((text) => text.slice(0, 1200))
			.catch(() => "");
		console.error("video_reconcile_google_poll_failed", {
			workspaceId: job.workspaceId,
			videoId: job.videoId,
			providerId,
			operationName,
			authKind: googleAuth.kind,
			outboundHeaderNames: Object.keys(requestHeaders),
			hasApiKeyHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "x-goog-api-key"),
			hasAuthorizationHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "Authorization"),
			statusUrl: redactSensitiveUrl(statusUrl),
			upstreamStatus: res.status,
			upstreamStatusText: res.statusText || null,
			bodyPreview,
		});
		if (isGoogleOperationsGetAuthFailure(res.status, bodyJson)) {
			return {
				status: "in_progress",
				providerId,
				model: String(job.model ?? job.meta?.model ?? "").trim() || undefined,
				seconds: toPositiveNumber(job.meta?.seconds),
				requestOptions: buildVideoPricingRequestOptions({
					resolution: job.meta?.resolution,
					quality: job.meta?.quality,
				}),
				metaPatch: {
					googleOperationName: operationName,
					googlePollingAuthUnsupported: true,
					googlePollingAuthFailureAt: new Date().toISOString(),
				},
				raw: bodyJson ?? bodyPreview,
			};
		}
		return null;
	}
	// Gemini Omni jobs are Interactions; read them as operations.
	const json = normalizeGoogleInteractionVideoPayload(await res.json().catch(() => null));
	if (!json || typeof json !== "object") return null;

	const done = Boolean((json as any).done);
	const operationError = done ? extractGoogleOperationError(json) : undefined;
	const failed = done && operationError !== undefined;
	const status: VideoProviderStatusResult["status"] = operationError !== undefined
		? mapGoogleOperationErrorToVideoStatus(operationError)
		: done
			? "completed"
			: "in_progress";
	const generatedVideo = (json as any)?.response?.generateVideoResponse?.generatedSamples?.[0]?.video;
	const generatedVideoUri =
		typeof generatedVideo?.uri === "string" && generatedVideo.uri.trim().length > 0
			? generatedVideo.uri.trim()
			: null;
	const generatedVideoMimeType =
		typeof generatedVideo?.mimeType === "string" && generatedVideo.mimeType.trim().length > 0
			? generatedVideo.mimeType.trim()
			: null;
	console.info("video_reconcile_google_poll_success", {
		workspaceId: job.workspaceId,
		videoId: job.videoId,
		providerId,
		operationName,
		done,
		failed,
		status,
		hasGeneratedVideoUri: Boolean(generatedVideoUri),
	});

	return {
		status,
		providerId,
		model: String(
			(json as any)?.response?.model ??
			(json as any)?.metadata?.model ??
			inferGoogleModelFromOperation(operationName) ??
			job.model ??
			"",
		).trim() || undefined,
		seconds: toPositiveNumber(
			(json as any)?.response?.videoMetadata?.durationSeconds ??
			(json as any)?.videoMetadata?.durationSeconds ??
			(json as any)?.metadata?.durationSeconds ??
			job.meta?.seconds,
		),
		requestOptions: buildVideoPricingRequestOptions({
			resolution:
				(json as any)?.response?.videoMetadata?.resolution ??
				(json as any)?.metadata?.resolution ??
				job.meta?.resolution,
			quality: (json as any)?.metadata?.quality ?? job.meta?.quality,
		}),
		metaPatch: {
			googleOperationName: operationName,
			...(generatedVideoUri ? { googleVideoUri: generatedVideoUri } : {}),
			...(generatedVideoMimeType ? { googleVideoMimeType: generatedVideoMimeType } : {}),
			...((json as any)?.usageMeters ? { googleUsageMeters: (json as any).usageMeters } : {}),
		},
		raw: json,
	};
}

async function fetchGoogleVertexVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const operationName =
		toNonEmptyString(job.nativeId) ??
		toNonEmptyString(job.meta?.googleOperationName) ??
		toNonEmptyString(job.meta?.providerTaskId) ??
		decodeGoogleVertexOperationId(job.videoId);
	if (!operationName) return null;
	const credential = await resolveGoogleVertexPollingCredential(job);
	if (!credential) return null;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const accessToken = await resolveVertexAccessToken(credential);
	const apiBase = resolveVertexApiBase(bindings);
	const providerId = String(job.provider ?? "google-vertex").trim() || "google-vertex";
	const model = normalizeGoogleVideoModelName(String(
		job.model ??
		job.meta?.model ??
		inferGoogleModelFromOperation(operationName) ??
		"",
	).trim());
	if (!model) return null;

	const endpoint = `${apiBase}/publishers/google/models/${encodeURIComponent(model)}:fetchPredictOperation`;
	const requestBody = JSON.stringify({ operationName });
	const res = await fetch(endpoint, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		},
		body: requestBody,
	});
	if (!res.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;

	const done = Boolean((json as any).done);
	const operationError = done ? extractGoogleOperationError(json) : undefined;
	const failed = done && operationError !== undefined;
	const status: VideoProviderStatusResult["status"] = operationError !== undefined
		? mapGoogleOperationErrorToVideoStatus(operationError)
		: done
			? "completed"
			: "in_progress";
	const generatedVideo = (json as any)?.response?.videos?.[0];
	const generatedVideoUri =
		typeof generatedVideo?.gcsUri === "string" && generatedVideo.gcsUri.trim().length > 0
			? generatedVideo.gcsUri.trim()
			: typeof generatedVideo?.uri === "string" && generatedVideo.uri.trim().length > 0
				? generatedVideo.uri.trim()
				: null;
	const generatedVideoMimeType =
		typeof generatedVideo?.mimeType === "string" && generatedVideo.mimeType.trim().length > 0
			? generatedVideo.mimeType.trim()
			: null;

	return {
		status,
		providerId,
		model,
		seconds: toPositiveNumber(
			(json as any)?.response?.videoMetadata?.durationSeconds ??
			(json as any)?.videoMetadata?.durationSeconds ??
			(json as any)?.metadata?.durationSeconds ??
			job.meta?.seconds,
		),
		requestOptions: buildVideoPricingRequestOptions({
			resolution:
				(json as any)?.response?.videoMetadata?.resolution ??
				(json as any)?.metadata?.resolution ??
				job.meta?.resolution,
			quality: (json as any)?.metadata?.quality ?? job.meta?.quality,
		}),
		metaPatch: {
			googleOperationName: operationName,
			...(generatedVideoUri ? { googleVideoUri: generatedVideoUri } : {}),
			...(generatedVideoMimeType ? { googleVideoMimeType: generatedVideoMimeType } : {}),
		},
		raw: json,
	};
}

/**
 * Billed output seconds for a DashScope job whose length the model picked (Wan 3.0 smart
 * duration, meta.autoDuration). DashScope reports it in usage.output_video_duration;
 * usage.duration is not used because it also counts reference-video input. The value is
 * capped at the seconds we reserved. Returns undefined for other jobs, or before the length
 * is reported, so callers fall back to the stored (reserved maximum) seconds, never zero.
 */
export function resolveDashscopeAutoDurationSeconds(
	json: unknown,
	meta: Pick<VideoJobMeta, "autoDuration" | "seconds"> | null | undefined,
): number | undefined {
	if (!meta?.autoDuration) return undefined;
	const reported = toPositiveNumber((json as any)?.usage?.output_video_duration);
	if (reported == null) return undefined;
	const reserved = toPositiveNumber(meta.seconds);
	return reserved != null ? Math.min(reported, reserved) : reported;
}

async function fetchAlibabaVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const taskId = resolveStoredProviderTaskId(job, (value) => decodePrefixedBase64Id(value, DASHSCOPE_TASK_PREFIX));
	if (!taskId) return null;
	const providerId = String(job.provider ?? "alibaba").trim() || "alibaba";
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: bindings.ALIBABA_CLOUD_API_KEY ? "ALIBABA_CLOUD_API_KEY" : "DASHSCOPE_API_KEY",
	});
	if (!key) return null;
	const baseUrl = (bindings.ALIBABA_BASE_URL || "https://dashscope-intl.aliyuncs.com").replace(/\/+$/, "");
	const res = await fetch(`${baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${key}`,
			"Content-Type": "application/json",
		},
	});
	if (!res.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;

	const taskStatus = String((json as any)?.output?.task_status ?? (json as any)?.status ?? "").toUpperCase();
	const completed = taskStatus === "SUCCEEDED";
	const cancelled = taskStatus === "CANCELED" || taskStatus === "CANCELLED";
	const failed = taskStatus === "FAILED";
	const status: VideoProviderStatusResult["status"] = completed
		? "completed"
		: cancelled
			? "cancelled"
			: failed
				? "failed"
				: "in_progress";

	const seconds = resolveDashscopeAutoDurationSeconds(json, job.meta) ?? toPositiveNumber(
		(json as any)?.output?.duration ??
		(json as any)?.output?.video_duration ??
		(json as any)?.usage?.output_video_seconds ??
		job.meta?.seconds,
	);

	return {
		status,
		providerId,
		model: String((json as any)?.output?.model ?? (json as any)?.model ?? job.model ?? "").trim() || undefined,
		seconds,
		requestOptions: buildVideoPricingRequestOptions({
			resolution: (json as any)?.output?.resolution ?? (json as any)?.output?.size ?? job.meta?.resolution,
			quality: (json as any)?.output?.quality ?? job.meta?.quality,
			input_video_seconds: job.meta?.inputVideoSeconds,
		}),
		raw: json,
	};
}

async function fetchXAiVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const nativeId = resolveStoredProviderTaskId(job, (value) => decodePrefixedBase64Id(value, XAI_VIDEO_PREFIX));
	if (!nativeId) return null;
	const providerId = String(job.provider ?? "x-ai").trim().toLowerCase() || "x-ai";
	const key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: "X_AI_API_KEY",
	});
	if (!key) return null;

	const res = await fetch(openAICompatUrl(providerId, `/videos/${encodeURIComponent(nativeId)}`), {
		method: "GET",
		headers: {
			...openAICompatHeaders(providerId, key),
			Accept: "application/json",
		},
	});
	if (!res.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;
	return {
		status: mapXAiVideoStatus((json as any).status),
		providerId,
		model: String((json as any).model ?? (json as any).data?.model ?? job.model ?? "").trim() || undefined,
		seconds: toPositiveNumber(
			(json as any).seconds ??
			(json as any).duration_seconds ??
			(json as any).duration ??
			(json as any).video?.duration ??
			job.meta?.seconds,
		),
		requestOptions: buildVideoPricingRequestOptions({
			resolution: (json as any).resolution ?? (json as any).size ?? job.meta?.resolution,
			quality: (json as any).quality ?? job.meta?.quality,
		}),
		raw: json,
	};
}

async function fetchMiniMaxVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const taskId = resolveStoredProviderTaskId(job, (value) => decodePrefixedBase64Id(value, MINIMAX_VIDEO_PREFIX));
	if (!taskId) return null;
	const providerId = String(job.provider ?? "minimax").trim().toLowerCase() || "minimax";
	const key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: "MINIMAX_API_KEY",
	});
	if (!key) return null;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const baseUrl = String(bindings.MINIMAX_BASE_URL || "https://api.minimax.io").replace(/\/+$/, "");
	const normalizedModel = String(job.model ?? job.meta?.model ?? "").trim().toLowerCase();
	const isV2 = normalizedModel === "minimax-h3" || normalizedModel.endsWith("/h3") || normalizedModel === "minimax-h3-max" || normalizedModel.endsWith("/h3-max");
	const taskUrl = isV2
		? `${baseUrl}/v2/query/video_generation/${encodeURIComponent(taskId)}`
		: `${baseUrl}/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`;
	const res = await fetch(taskUrl, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${key}`,
			"Content-Type": "application/json",
		},
	});
	if (!res.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;
	const task = (json as any).task ?? json;
	return {
		status: mapMiniMaxVideoStatus(task.status ?? task.task_status ?? task.data?.status),
		providerId,
		model: String(task.model ?? task.data?.model ?? job.model ?? "").trim() || undefined,
		seconds: toPositiveNumber(
			task.duration ??
			task.usage?.output_seconds ??
			task.data?.duration ??
			job.meta?.seconds,
		),
		requestOptions: buildVideoPricingRequestOptions({
			resolution: task.resolution ?? task.size ?? job.meta?.resolution,
			quality: task.quality ?? job.meta?.quality,
			input_image_count: task.usage?.input_image_count ?? job.meta?.inputImageCount,
			input_video_seconds: task.usage?.input_seconds ?? job.meta?.inputVideoSeconds,
			input_audio_seconds: task.usage?.input_audio_seconds ?? job.meta?.inputAudioSeconds,
		}),
		metaPatch: {
			inputImageCount: task.usage?.input_image_count ?? job.meta?.inputImageCount,
			inputVideoSeconds: task.usage?.input_seconds ?? job.meta?.inputVideoSeconds,
			inputAudioSeconds: task.usage?.input_audio_seconds ?? job.meta?.inputAudioSeconds,
		},
		raw: json,
	};
}

async function fetchBytedanceVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const taskId = resolveStoredProviderTaskId(job, (value) => decodePrefixedBase64Id(value, BYTEDANCE_VIDEO_PREFIX));
	if (!taskId) return null;
	const providerId = String(job.provider ?? "bytedance-seed").trim() || "bytedance-seed";
	const bytePlus = providerId.toLowerCase() === "byteplus";
	let key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: bytePlus ? "BYTEPLUS_API_KEY" : "BYTEDANCE_SEED_API_KEY",
	});
	if (!key) {
		key = await resolveProviderPollingKey({
			job,
			providerId,
			defaultEnvKey: bytePlus ? "BYTEDANCE_SEED_API_KEY" : "BYTEPLUS_API_KEY",
		});
	}
	if (!key) return null;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const baseUrl = String(
		(bytePlus
			? bindings.BYTEPLUS_BASE_URL || bindings.BYTEDANCE_SEED_BASE_URL
			: bindings.BYTEDANCE_SEED_BASE_URL || bindings.BYTEPLUS_BASE_URL) || DEFAULT_BYTEDANCE_BASE_URL,
	).replace(/\/+$/, "");
	const res = await fetch(`${baseUrl}/api/v3/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${key}`,
			"Content-Type": "application/json",
		},
	});
	if (!res.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;
	const inputVideoSeconds =
		toNonNegativeNumber((json as any).input_video_seconds) ??
		toNonNegativeNumber((json as any).parameters?.input_video_seconds) ??
		toNonNegativeNumber((json as any).data?.input_video_seconds) ??
		toNonNegativeNumber((json as any).data?.parameters?.input_video_seconds) ??
		toNonNegativeNumber(job.meta?.inputVideoSeconds);
	const inputVideoCount =
		toNonNegativeNumber((json as any).input_video_count) ??
		toNonNegativeNumber((json as any).parameters?.input_video_count) ??
		toNonNegativeNumber((json as any).data?.input_video_count) ??
		toNonNegativeNumber((json as any).data?.parameters?.input_video_count) ??
		toNonNegativeNumber(job.meta?.inputVideoCount);
	const frameRate =
		toPositiveNumber((json as any).frame_rate) ??
		toPositiveNumber((json as any).parameters?.frame_rate) ??
		toPositiveNumber((json as any).data?.frame_rate) ??
		toPositiveNumber((json as any).data?.parameters?.frame_rate) ??
		toPositiveNumber(job.meta?.frameRate);
	const aspectRatio =
		String(
			(json as any).ratio ??
			(json as any).aspect_ratio ??
			(json as any).parameters?.ratio ??
			(json as any).parameters?.aspect_ratio ??
			(json as any).data?.ratio ??
			(json as any).data?.aspect_ratio ??
			(json as any).data?.parameters?.ratio ??
			(json as any).data?.parameters?.aspect_ratio ??
			job.meta?.aspectRatio ??
			"",
		).trim() || undefined;
	const totalTokens =
		toPositiveNumber((json as any).usage?.completion_tokens) ??
		toPositiveNumber((json as any).usage?.completionTokens) ??
		toPositiveNumber((json as any).data?.usage?.completion_tokens) ??
		toPositiveNumber((json as any).data?.usage?.completionTokens) ??
		toPositiveNumber((json as any).usage?.total_tokens) ??
		toPositiveNumber((json as any).usage?.totalTokens) ??
		toPositiveNumber((json as any).data?.usage?.total_tokens) ??
		toPositiveNumber((json as any).data?.usage?.totalTokens);
	return {
		status: mapBytedanceVideoStatus((json as any).status ?? (json as any).task_status ?? (json as any).data?.status),
		providerId,
		model: String((json as any).model ?? (json as any).data?.model ?? job.model ?? "").trim() || undefined,
		seconds: toPositiveNumber(
			(json as any).duration ??
			(json as any).data?.duration ??
			(json as any).parameters?.duration ??
			(json as any).data?.parameters?.duration ??
			job.meta?.seconds,
		),
		requestOptions: buildVideoPricingRequestOptions({
			resolution:
				(json as any).size ??
				(json as any).resolution ??
				(json as any).parameters?.size ??
				(json as any).parameters?.resolution ??
				(json as any).data?.size ??
				(json as any).data?.resolution ??
				(json as any).data?.parameters?.size ??
				(json as any).data?.parameters?.resolution ??
				job.meta?.resolution,
			quality:
				(json as any).quality ??
				(json as any).parameters?.quality ??
				(json as any).data?.quality ??
				(json as any).data?.parameters?.quality ??
				job.meta?.quality,
			aspect_ratio: aspectRatio,
			input_video_seconds: inputVideoSeconds,
			input_video_count: inputVideoCount,
			frame_rate: frameRate,
			total_tokens: totalTokens,
		}),
		raw: json,
	};
}

async function fetchRunwayVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const taskId = resolveStoredProviderTaskId(job, (value) => decodePrefixedBase64Id(value, RUNWAY_VIDEO_PREFIX));
	if (!taskId) return null;
	const providerId = String(job.provider ?? "runway").trim() || "runway";
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const key = await resolveProviderPollingKey({
		job,
		providerId,
		defaultEnvKey: bindings.RUNWAY_API_KEY ? "RUNWAY_API_KEY" : "RUNWAYML_API_SECRET",
	});
	if (!key) return null;
	const baseUrl = String(bindings.RUNWAY_BASE_URL || DEFAULT_RUNWAY_BASE_URL).replace(/\/+$/, "");
	const apiVersion = resolveRunwayApiVersion(job, bindings);
	const headers: Record<string, string> = {
		Authorization: `Bearer ${key}`,
		"Content-Type": "application/json",
	};
	if (apiVersion) headers["X-Runway-Version"] = apiVersion;
	const res = await fetch(`${baseUrl}/v1/tasks/${encodeURIComponent(taskId)}`, {
		method: "GET",
		headers,
	});
	if (!res.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;
	return {
		status: mapRunwayVideoStatus((json as any).status ?? (json as any).task_status ?? (json as any).data?.status),
		providerId,
		model: String((json as any).model ?? (json as any).data?.model ?? job.model ?? "").trim() || undefined,
		seconds: toPositiveNumber(
			(json as any).duration ??
			(json as any).data?.duration ??
			(json as any).task?.duration ??
			job.meta?.seconds,
		),
		requestOptions: buildVideoPricingRequestOptions({
			resolution:
				(json as any).resolution ??
				(json as any).size ??
				(json as any).task?.resolution ??
				(json as any).task?.size ??
				job.meta?.resolution,
			quality: (json as any).quality ?? (json as any).task?.quality ?? job.meta?.quality,
		}),
		raw: json,
	};
}

async function fetchFalVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const identity = decodeFalVideoIdentity(job.nativeId ?? job.meta?.providerTaskId);
	if (!identity) return null;
	const key = await resolveProviderPollingKey({ job, providerId: "fal", defaultEnvKey: "FAL_KEY" });
	if (!key) return null;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const baseUrl = String(bindings.FAL_QUEUE_BASE_URL || DEFAULT_FAL_QUEUE_BASE_URL).replace(/\/+$/, "");
	const requestBase = `${baseUrl}/${identity.endpoint}/requests/${encodeURIComponent(identity.requestId)}`;
	const headers = { Authorization: `Key ${key}`, Accept: "application/json" };
	let statusRes: Response;
	try {
		statusRes = await fetch(`${requestBase}/status`, { headers, signal: AbortSignal.timeout(15_000) });
	} catch {
		return null;
	}
	if (!statusRes.ok) return null;
	const statusJson = await statusRes.json().catch(() => null);
	if (!statusJson || typeof statusJson !== "object") return null;
	const nativeStatus = String((statusJson as any).status ?? "").toUpperCase();
	if (nativeStatus === "IN_QUEUE") {
		return { status: "queued", providerId: "fal", model: job.model ?? undefined, raw: statusJson };
	}
	if (nativeStatus === "FAILED" || nativeStatus === "ERROR") {
		return { status: "failed", providerId: "fal", model: job.model ?? undefined, raw: statusJson };
	}
	if (nativeStatus === "CANCELLED" || nativeStatus === "CANCELED") {
		return { status: "cancelled", providerId: "fal", model: job.model ?? undefined, raw: statusJson };
	}
	if (nativeStatus !== "COMPLETED") {
		return { status: "in_progress", providerId: "fal", model: job.model ?? undefined, raw: statusJson };
	}
	let resultRes: Response;
	try {
		resultRes = await fetch(`${requestBase}/response`, { headers, signal: AbortSignal.timeout(15_000) });
	} catch {
		return null;
	}
	if (!resultRes.ok) return null;
	const resultJson = await resultRes.json().catch(() => null);
	const payload = (resultJson as any)?.data ?? (resultJson as any)?.payload ?? resultJson;
	const downloadUrl = toNonEmptyString(payload?.video?.url ?? payload?.video_url ?? payload?.url);
	return {
		status: downloadUrl ? "completed" : "failed",
		providerId: "fal",
		model: job.model ?? undefined,
		seconds: toPositiveNumber(job.meta?.seconds),
		requestOptions: buildVideoPricingRequestOptions({
			resolution: job.meta?.resolution,
			quality: job.meta?.quality,
			aspectRatio: job.meta?.aspectRatio,
		}),
		metaPatch: downloadUrl ? { downloadUrl, falEndpoint: identity.endpoint, falRequestId: identity.requestId } : undefined,
		raw: resultJson,
	};
}

async function fetchLtxVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const taskId = resolveStoredProviderTaskId(job, (value) => value);
	if (!taskId) return null;
	const key = await resolveProviderPollingKey({ job, providerId: "ltx", defaultEnvKey: "LTX_API_KEY" });
	if (!key) return null;
	const endpoint = toNonEmptyString((job.meta as any)?.ltxEndpoint) ?? (toNonNegativeNumber(job.meta?.inputImageCount) ? "image-to-video" : "text-to-video");
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const baseUrl = String(bindings.LTX_BASE_URL || DEFAULT_LTX_BASE_URL).replace(/\/+$/, "");
	const res = await fetch(`${baseUrl}/v2/${endpoint}/${encodeURIComponent(taskId)}`, {
		headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
		signal: AbortSignal.timeout(15_000),
	}).catch(() => null);
	if (!res?.ok) return null;
	const json = await res.json().catch(() => null);
	if (!json || typeof json !== "object") return null;
	const status = mapOpenAiVideoStatus((json as any).status);
	const downloadUrl = toNonEmptyString((json as any).result?.video_url);
	return {
		status,
		providerId: "ltx",
		model: job.model ?? undefined,
		seconds: toPositiveNumber(job.meta?.seconds),
		requestOptions: buildVideoPricingRequestOptions({ resolution: job.meta?.resolution, frame_rate: job.meta?.frameRate, input_image_count: job.meta?.inputImageCount, input_audio_seconds: job.meta?.inputAudioSeconds, mode: endpoint }),
		metaPatch: downloadUrl ? { downloadUrl } : undefined,
		raw: json,
	};
}

async function fetchNovitaVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const taskId = toNonEmptyString(job.nativeId ?? job.meta?.providerTaskId);
	if (!taskId) return null;
	const key = await resolveProviderPollingKey({ job, providerId: "novita", defaultEnvKey: "NOVITA_API_KEY" });
	if (!key) return null;
	const response = await fetch(`https://api.novita.ai/v3/async/task-result?task_id=${encodeURIComponent(taskId)}`, {
		headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000),
	});
	if (!response.ok) return null;
	const json = await response.json() as any;
	const nativeStatus = json?.task?.status;
	const status = nativeStatus === "TASK_STATUS_SUCCEED" ? "completed" : nativeStatus === "TASK_STATUS_FAILED" ? "failed" : "in_progress";
	const downloadUrl = toNonEmptyString(json?.videos?.[0]?.video_url);
	return { status, providerId: "novita", model: job.model ?? undefined, seconds: toPositiveNumber(job.meta?.seconds),
		progress: toNonNegativeNumber(json?.task?.progress_percent),
		requestOptions: buildVideoPricingRequestOptions({ size: job.meta?.resolution, audio: job.meta?.audio, aspect_ratio: job.meta?.aspectRatio }),
		metaPatch: downloadUrl ? { downloadUrl } : undefined, raw: json };
}

async function fetchBflVideoStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	const pollingUrl = trustedBflPollingUrl(job.meta?.bflPollingUrl);
	if (!pollingUrl) return null;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const key = await resolveProviderPollingKey({ job, providerId: "black-forest-labs", defaultEnvKey: bindings.BLACK_FOREST_LABS_API_KEY ? "BLACK_FOREST_LABS_API_KEY" : "BFL_API_KEY" });
	if (!key) return null;
	const response = await fetch(pollingUrl, { headers: { "x-key": key }, redirect: "error", signal: AbortSignal.timeout(15_000) });
	if (!response.ok) return null;
	const json = await response.json() as any;
	const nativeStatus = String(json?.status ?? "").toLowerCase();
	const status = nativeStatus === "ready" ? "completed" : ["error", "request moderated", "content moderated"].includes(nativeStatus) ? "failed" : "in_progress";
	const downloadUrl = toNonEmptyString(json?.result?.sample);
	if (job.meta?.bflMode === "upscale" && status === "completed") {
		const credits = toPositiveNumber(json?.cost);
		if (!credits || !downloadUrl) return null;
		return { status, providerId: "black-forest-labs", model: job.model ?? undefined,
			seconds: toPositiveNumber(json?.result?.duration),
			metaPatch: { downloadUrl, bflCredits: credits }, raw: json };
	}
	return { status, providerId: "black-forest-labs", model: job.model ?? undefined,
		seconds: toPositiveNumber(json?.result?.duration) ?? toPositiveNumber(job.meta?.seconds),
		requestOptions: bflVideoPricingOptions(job.meta?.resolution ?? "hd", job.meta?.bflMode ?? "t2v", job.meta?.bflDraft ?? false),
		metaPatch: downloadUrl ? { downloadUrl } : undefined, raw: json };
}

export async function fetchVideoProviderStatus(job: VideoJobRecord): Promise<VideoProviderStatusResult | null> {
	if (job.provider === "deepinfra") {
		// The native API delivers output by callback; pending jobs must retain their hold.
		return { status: job.status === "completed" ? "completed" : job.status === "failed" ? "failed" : job.status === "cancelled" ? "cancelled" : "in_progress", providerId: "deepinfra", model: job.model ?? undefined, seconds: job.meta?.seconds ?? undefined,
			metaPatch: { ...(job.meta?.downloadUrl ? { downloadUrl: job.meta.downloadUrl } : {}) } };
	}
	const provider = String(job.provider ?? job.meta?.provider ?? "").trim().toLowerCase();
	if (provider === "black-forest-labs") return fetchBflVideoStatus(job);
	if (provider === "novita" || provider === "novitaai") return fetchNovitaVideoStatus(job);
	if (provider === "google-ai-studio") return fetchGoogleAiStudioVideoStatus(job);
	if (provider === "google-vertex") return fetchGoogleVertexVideoStatus(job);
	if (provider === "alibaba" || provider === "alibaba-cloud" || provider === "qwen") return fetchAlibabaVideoStatus(job);
	if (provider === "atlascloud" || provider === "atlas-cloud") return fetchAtlasCloudVideoStatus(job);
	if (provider === "spacex-ai" || provider === "x-ai" || provider === "xai") return fetchXAiVideoStatus(job);
	if (provider === "minimax" || provider === "minimax-lightning") return fetchMiniMaxVideoStatus(job);
	if (provider === "bytedance-seed" || provider === "byteplus") return fetchBytedanceVideoStatus(job);
	if (provider === "runway" || provider === "runwayml") return fetchRunwayVideoStatus(job);
	if (provider === "fal") return fetchFalVideoStatus(job);
	if (provider === "ltx") return fetchLtxVideoStatus(job);
	if (provider === "openai" || isOpenAICompatProvider(provider)) return fetchOpenAiVideoStatus(job, provider || "openai");
	return null;
}
