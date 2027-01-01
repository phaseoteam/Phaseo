// src/routes/v1/generation/videos.ts
// Purpose: Data-plane route handler for videos requests.
// Why: Keeps endpoint wiring separate from pipeline logic.
// How: Wires HTTP routes to pipeline entrypoints and response helpers.

import { normalizeParameterSpecs } from "@core/model-parameters";
import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { makeEndpointHandler } from "@pipeline/index";
import { VideoGenerationSchema } from "@core/schemas";
import { guardAuth } from "@pipeline/before/guards";
import { err } from "@pipeline/before/http";
import { generatePublicId } from "@pipeline/before/genId";
import {
	getVideoJobRecord,
	listTeamVideoJobs,
	setVideoJobStatus,
	type VideoJobMeta,
	type VideoJobRecord,
} from "@core/video-jobs";
import { dispatchVideoWebhookEventInBackground } from "@core/video-user-webhooks";
import { fetchCatalogue } from "../control/models.catalogue";
import { withRuntime } from "../../utils";
import { getVideoByIdHandler } from "./videos.get-by-id";
import { getVideoContentHandler } from "./videos.get-content";
import { getVideoApiFeatureGateName, isVideoApiAccessEnabled } from "@core/feature-flags";

import * as videoHelpers from "./videos.helpers";

type VideoRouteAuth = videoHelpers.VideoRouteAuth;

function mapVideoParamDetailProviders(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(mapVideoParamDetailProviders);
	}
	if (!value || typeof value !== "object") return value;
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (key === "providers" && Array.isArray(entry)) {
			out[key] = Array.from(new Set(entry
				.map((provider) => toPublicVideoProviderId(typeof provider === "string" ? provider : null))
				.filter((provider): provider is string => Boolean(provider))));
			continue;
		}
		out[key] = mapVideoParamDetailProviders(entry);
	}
	return out;
}

const {
	normalizeText,
	toPublicVideoProviderId,
	toPublicVideoStatus,
	buildVideoPollingUrl,
	buildVideoContentUrl,
	base64UrlEncodeText,
	base64UrlDecodeText,
	hmacSha256Hex,
	resolveVideoDownloadSigningSecret,
	issueSignedVideoDownloadUrl,
	verifySignedVideoDownloadRequest,
	inferOutputBytes,
	buildContentHeaders,
	toPublicVideoOutputs,
	buildVideoBilling,
	resolveVideoOutputAccess,
	toPublicVideoResponse,
	logGoogleVideoTrace,
	resolveGoogleVideoAuth,
	redactSensitiveUrl,
	inferGoogleModelFromOperation,
	extractGoogleOperationError,
	isGoogleOperationsGetAuthFailure,
	resolveOpenAIVideoProxyTimeoutMs,
	mapOpenAiVideoStatus,
	mapBytedanceVideoStatus,
	mapRunwayVideoStatus,
	mapAtlasVideoStatus,
	normalizeVideoStatus,
	normalizeVideoStatusFilter,
	parseVideoListStatuses,
	parseVideoListLimit,
	requireOwnedVideoJob,
	refreshOwnedVideoJob,
	toFiniteNumber,
	normalizeProgressPercent,
	resolveStatusDetailsProgress,
	resolveMetaCostNanos,
	resolveMetaCostUsd,
	resolveMetaDurationMs,
	enrichVideoPayloadWithJobMetrics,
	finalizeVideoStatusIfTerminal,
	normalizeVideoUpstreamErrorResponse,
	resolveVideoProviderKey,
	proxyOpenAIVideoRequest,
	fetchOpenAIVideoStatus,
	cancelOpenAIVideo,
	decodeGoogleOperationId,
	decodeDashscopeTaskId,
	decodeXAiVideoId,
	decodeMiniMaxVideoId,
	decodeAtlasVideoId,
	extractGoogleGeneratedVideoPayload,
	extractGoogleVertexGeneratedVideoPayload,
	decodeBase64ToBuffer,
	persistBufferedVideoResponse,
	persistFetchedVideoResponse,
	resolveGoogleVertexVideoCredential,
	fetchGoogleOperation,
	fetchGoogleVideoContent,
	fetchGoogleVertexOperation,
	fetchGoogleVertexVideoContent,
	decodeBytedanceVideoId,
	decodeRunwayVideoId,
	resolveGoogleVertexOperationName,
	resolveGoogleAiStudioOperationName,
	resolveDashscopeTaskId,
	resolveXAiNativeId,
	resolveMiniMaxTaskId,
	resolveByteplusTaskId,
	resolveRunwayTaskId,
	resolveAtlasTaskId,
	resolveOpenAiCompatVideoProviderForFallback,
	fetchDashscopeTask,
	cancelDashscopeTask,
	fetchXAiVideoStatus,
	fetchXAiVideoContent,
	fetchMiniMaxVideoTask,
	fetchMiniMaxFile,
	resolveRunwayApiVersion,
	fetchBytedanceTask,
	fetchRunwayTask,
	cancelRunwayTask,
	cancelFalTask,
	extractAtlasPredictionPayload,
	fetchAtlasPrediction,
	mapMiniMaxVideoStatus,
	mapXAiVideoStatus,
	extractVideoOutputFromPayload,
} = videoHelpers;

const videoHandler = makeEndpointHandler({ endpoint: "video.generation", schema: VideoGenerationSchema });

export const videosRoutes = new Hono<Env>();

const OPENAI_PROVIDER_ID = "openai";
const XAI_PROVIDER_ID = "x-ai";
const MINIMAX_PROVIDER_ID = "minimax";
const BYTEDANCE_PROVIDER_ID = "bytedance-seed";
const RUNWAY_PROVIDER_ID = "runway";
const ATLAS_PROVIDER_ID = "atlascloud";
const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_BYTEDANCE_BASE_URL = "https://ark.ap-southeast.bytepluses.com";
const DEFAULT_RUNWAY_BASE_URL = "https://api.dev.runwayml.com";
const DEFAULT_ATLASCLOUD_BASE_URL = "https://api.atlascloud.ai";
const GOOGLE_OPERATION_PREFIX = "gaiop_";
const DASHSCOPE_TASK_PREFIX = "dscope_";
const XAI_VIDEO_PREFIX = "xaivid_";
const MINIMAX_VIDEO_PREFIX = "mmxvid_";
const BYTEDANCE_VIDEO_PREFIX = "bdvid_";
const RUNWAY_VIDEO_PREFIX = "rwyvid_";
const ATLAS_VIDEO_PREFIX = "atlsvid_";
const DEFAULT_OPENAI_VIDEO_PROXY_TIMEOUT_MS = 30000;
const DEFAULT_VIDEO_POLL_SECONDS = 20;
const DEFAULT_VIDEO_DOWNLOAD_TTL_SECONDS = 900;
const MAX_VIDEO_DOWNLOAD_TTL_SECONDS = 3600;
const MAX_VIDEO_LIST_OFFSET = 10_000;

export function isVideoApiEnabled(raw: unknown): boolean {
	const normalized = String(raw ?? "").trim().toLowerCase();
	return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

type VideoDownloadUrlRequest = {
	ttlSeconds: number | null;
	disposition: "attachment" | "inline";
	index: number;
};

function toOptionalInteger(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		return Math.trunc(value);
	}
	if (typeof value === "string" && value.trim()) {
		const parsed = Number(value.trim());
		if (Number.isFinite(parsed)) return Math.trunc(parsed);
	}
	return null;
}

export function parseVideoDownloadUrlRequestBody(
	value: unknown,
): VideoDownloadUrlRequest | null {
	if (value == null) {
		return {
			ttlSeconds: null,
			disposition: "attachment",
			index: 0,
		};
	}
	if (typeof value !== "object" || Array.isArray(value)) return null;
	const body = value as Record<string, unknown>;
	const ttlSeconds = toOptionalInteger(body.ttl_seconds ?? body.ttlSeconds);
	if (ttlSeconds != null && ttlSeconds <= 0) return null;
	const rawDisposition = String(
		body.disposition ?? body.content_disposition ?? body.contentDisposition ?? "",
	)
		.trim()
		.toLowerCase();
	if (
		rawDisposition &&
		rawDisposition !== "attachment" &&
		rawDisposition !== "inline"
	) {
		return null;
	}
	const index = toOptionalInteger(body.index);
	if (index != null && index < 0) return null;
	return {
		ttlSeconds,
		disposition: rawDisposition === "inline" ? "inline" : "attachment",
		index: index != null ? index : 0,
	};
}

function parseModelQueryValues(url: URL, name: string): string[] {
	return Array.from(new Set(url.searchParams.getAll(name).flatMap((value) =>
		String(value)
			.split(",")
			.map((part) => part.trim())
			.filter((part) => part.length > 0),
	)));
}

function notImplementedYetResponse(): Response {
	return err("not_implemented_yet", {
		reason: "video_api_temporarily_disabled",
		message: "Video endpoints are temporarily disabled while the public contract is finalized.",
	});
}

function featureDisabledResponse(): Response {
	return err("not_implemented_yet", {
		reason: "video_api_feature_disabled",
		message: "Video API access is not enabled for this workspace.",
		feature_gate: getVideoApiFeatureGateName(),
	});
}

function isVideoCancellationEnabled(): boolean {
	return false;
}

async function requireVideoFeature(req: Request): Promise<Response | null> {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	return await isVideoApiAccessEnabled(auth.value) ? null : featureDisabledResponse();
}

videosRoutes.use("*", async (c, next) => {
	if (c.env && !isVideoApiEnabled(c.env.VIDEO_API_ENABLED)) {
		return notImplementedYetResponse();
	}
	await next();
});

videosRoutes.post("/", withRuntime(async (req) => {
	const denied = await requireVideoFeature(req);
	return denied ?? videoHandler(req);
}));

videosRoutes.get("/", withRuntime(async (req) => {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	const authValue = auth.value as VideoRouteAuth;
	if (!await isVideoApiAccessEnabled(auth.value)) return featureDisabledResponse();
	const url = new URL(req.url);
	const limit = parseVideoListLimit(url);
	const offsetRaw = Number(url.searchParams.get("offset") ?? "");
	if (Number.isFinite(offsetRaw) && Math.trunc(offsetRaw) > MAX_VIDEO_LIST_OFFSET) {
		return err("validation_error", {
			reason: "offset_too_large",
			parameter: "offset",
			max_offset: MAX_VIDEO_LIST_OFFSET,
			message: `Offset cannot exceed ${MAX_VIDEO_LIST_OFFSET}.`,
		});
	}
	const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.trunc(offsetRaw)) : 0;
	const statuses = parseVideoListStatuses(url);
	const order = url.searchParams.get("order") === "asc" ? "asc" : "desc";
	const after = normalizeText(url.searchParams.get("after"));
	const cursor = after ? await getVideoJobRecord(authValue.workspaceId, after) : null;
	if (after && (!cursor || !cursor.createdAt)) {
		return err("validation_error", {
			reason: "invalid_after_cursor",
			parameter: "after",
			message: "The after cursor does not identify a video in this workspace.",
		});
	}
	const pageCandidates = await listTeamVideoJobs({
		workspaceId: authValue.workspaceId,
		limit: limit + 1,
		offset,
		order,
		statuses: statuses.length > 0 ? statuses : undefined,
		...(cursor ? { after: { createdAt: cursor.createdAt, videoId: cursor.videoId } } : {}),
	});
	const pageRecords = pageCandidates.slice(0, limit);
	const data = await Promise.all(pageRecords.map((record) =>
		toPublicVideoResponse({
			requestUrl: req.url,
			id: record.videoId,
			payload: enrichVideoPayloadWithJobMetrics(
				{
					id: record.videoId,
					status: normalizeVideoStatus(record.status),
					provider: record.provider ?? record.meta?.provider ?? null,
					model: record.model ?? record.meta?.model ?? null,
					createdAt: record.createdAt,
					updatedAt: record.updatedAt,
				},
				record,
				record.meta,
			),
			record,
			meta: record.meta,
		}),
	));

	return new Response(JSON.stringify({
		object: "list",
		data,
		first_id: typeof data[0]?.id === "string" ? data[0].id : null,
		last_id: typeof data[data.length - 1]?.id === "string" ? data[data.length - 1].id : null,
		has_more: pageCandidates.length > pageRecords.length,
	}), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
}));

videosRoutes.get("/models", withRuntime(async (req) => {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	if (!await isVideoApiAccessEnabled(auth.value)) return featureDisabledResponse();
	const url = new URL(req.url);
	const catalogue = await fetchCatalogue({
		endpoints: ["video.generation"],
		params: parseModelQueryValues(url, "params"),
		statuses: ["active"],
	});
	return new Response(JSON.stringify({
		object: "list",
		data: catalogue.map((model) => ({
			model: model.model_id,
			name: model.name,
			status: model.status,
			input_types: model.input_types,
			output_types: model.output_types,
			input_modalities: model.input_types,
			output_modalities: model.output_types,
			supported_params: model.supported_params,
			supported_parameters: model.supported_params,
			supported_params_detail: mapVideoParamDetailProviders(model.supported_params_detail),
			supported_parameters_detail: mapVideoParamDetailProviders(model.supported_params_detail),
			parameter_specs: normalizeParameterSpecs(model.supported_params_detail ?? {}),
			providers: model.providers.map((provider) => ({
				id: toPublicVideoProviderId(provider.api_provider_id),
				input_modalities: provider.input_modalities?.length ? provider.input_modalities : model.input_types,
				output_modalities: provider.output_modalities?.length ? provider.output_modalities : model.output_types,
				supported_params: provider.params,
				supported_parameters: provider.params,
				supported_params_detail: mapVideoParamDetailProviders(provider.params_detail),
				supported_parameters_detail: mapVideoParamDetailProviders(provider.params_detail),
				parameter_specs: normalizeParameterSpecs(provider.params_detail ?? {}),
			})),
			pricing: model.pricing,
		})),
	}), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
}));

videosRoutes.get("/:videoId", withRuntime(getVideoByIdHandler));

videosRoutes.get("/:videoId/content", withRuntime(getVideoContentHandler));

videosRoutes.post("/:videoId/download_url", withRuntime(async (req) => {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	const authValue = auth.value as VideoRouteAuth;
	const id = decodeURIComponent(new URL(req.url).pathname.split("/").slice(-2, -1)[0] ?? "");
	if (!id) {
		return err("validation_error", {
			reason: "missing_video_id",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
		});
	}

	const rawBody = await req.text();
	let parsedBody: unknown = null;
	if (rawBody.trim()) {
		try {
			parsedBody = JSON.parse(rawBody);
		} catch {
			return err("invalid_json", {
				reason: "invalid_video_download_request_body",
				request_id: authValue.requestId,
				workspace_id: authValue.workspaceId,
				video_id: id,
			});
		}
	}
	const params = parseVideoDownloadUrlRequestBody(parsedBody);
	if (!params) {
		return err("validation_error", {
			reason: "invalid_video_download_request",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
			video_id: id,
		});
	}

	const ownedVideo = await requireOwnedVideoJob(authValue, id);
	if (ownedVideo instanceof Response) return ownedVideo;
	const publicStatus = toPublicVideoStatus(ownedVideo.record.status);
	if (publicStatus !== "completed") {
		return err("validation_error", {
			reason: "video_download_requires_completed_status",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
			video_id: id,
			status: publicStatus,
		});
	}

	const signed = await issueSignedVideoDownloadUrl({
		requestUrl: req.url,
		workspaceId: ownedVideo.record.workspaceId,
		videoId: id,
		index: params.index,
		ttlSeconds: params.ttlSeconds,
		disposition: params.disposition,
	});
	if (!signed) {
		return err("gateway_error", {
			reason: "video_download_signing_not_configured",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
			video_id: id,
		});
	}

	return new Response(JSON.stringify(signed), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
}));

videosRoutes.post("/:videoId/cancel", withRuntime(async (req) => {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	const authValue = auth.value as VideoRouteAuth;
	const id = decodeURIComponent(new URL(req.url).pathname.split("/").slice(-2, -1)[0] ?? "");
	if (!id) {
		return err("validation_error", {
			reason: "missing_video_id",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
		});
	}
	if (!isVideoCancellationEnabled()) return err("not_implemented_yet", {
		reason: "video_cancellation_disabled",
		message: "Video cancellation is not supported by the Phaseo video API.",
		request_id: authValue.requestId,
		workspace_id: authValue.workspaceId,
		video_id: id,
	});
	/* c8 ignore start -- retained temporarily while provider cancellation is disabled */
	const ownedVideo = await requireOwnedVideoJob(authValue, id);
	if (ownedVideo instanceof Response) return ownedVideo;
	const publicStatus = toPublicVideoStatus(ownedVideo.record.status);
	if (publicStatus === "cancelled") {
		return new Response(JSON.stringify(await toPublicVideoResponse({
			requestUrl: req.url,
			id,
			payload: enrichVideoPayloadWithJobMetrics({
				id,
				status: "cancelled",
				provider: normalizeText(ownedVideo.record.provider) ?? ownedVideo.meta?.provider ?? null,
				model: normalizeText(ownedVideo.record.model) ?? ownedVideo.meta?.model ?? null,
				createdAt: ownedVideo.record.createdAt,
				updatedAt: ownedVideo.record.updatedAt,
			}, ownedVideo.record as VideoJobRecord, ownedVideo.meta),
			record: ownedVideo.record as VideoJobRecord,
			meta: ownedVideo.meta,
		})), {
			status: 200,
			headers: {
				"Content-Type": "application/json",
				"Cache-Control": "no-store",
			},
		});
	}
	if (publicStatus === "completed" || publicStatus === "failed" || publicStatus === "expired") {
		return err("validation_error", {
			reason: "video_cancel_requires_non_terminal_status",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
			video_id: id,
			status: publicStatus,
		});
	}

	const providerId =
		resolveOpenAiCompatVideoProviderForFallback(ownedVideo.record, ownedVideo.meta) ??
		normalizeText(ownedVideo.record.provider) ??
		normalizeText(ownedVideo.meta?.provider);
	if (!providerId) {
		return err("not_implemented_yet", {
			reason: "video_cancel_provider_not_supported",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
			video_id: id,
			provider: null,
			native_video_id: normalizeText(ownedVideo.record.nativeId) ?? normalizeText(ownedVideo.meta?.providerTaskId) ?? null,
		});
	}
	const normalizedProvider = providerId.trim().toLowerCase();
	let upstream: Response;
	let cancellationTargetId: string | null = null;
	let upstreamFailureReason = "video_cancel_provider_upstream_error";
	if (normalizedProvider === OPENAI_PROVIDER_ID) {
		cancellationTargetId = normalizeText(ownedVideo.record.nativeId) ?? id;
		upstream = await cancelOpenAIVideo(req, authValue, normalizedProvider, cancellationTargetId, ownedVideo.meta);
	} else if (normalizedProvider === "alibaba" || normalizedProvider === "alibaba-cloud" || normalizedProvider === "qwen") {
		cancellationTargetId = resolveDashscopeTaskId(ownedVideo.record, ownedVideo.meta, id);
		if (!cancellationTargetId) {
			return err("validation_error", {
				reason: "video_cancel_missing_provider_task_id",
				request_id: authValue.requestId,
				workspace_id: authValue.workspaceId,
				video_id: id,
				provider: normalizedProvider,
			});
		}
		upstreamFailureReason = "dashscope_task_cancel_failed";
		upstream = await cancelDashscopeTask(authValue, ownedVideo.meta, cancellationTargetId);
	} else if (normalizedProvider === RUNWAY_PROVIDER_ID || normalizedProvider === "runwayml") {
		cancellationTargetId = resolveRunwayTaskId(ownedVideo.record, ownedVideo.meta, id);
		if (!cancellationTargetId) {
			return err("validation_error", {
				reason: "video_cancel_missing_provider_task_id",
				request_id: authValue.requestId,
				workspace_id: authValue.workspaceId,
				video_id: id,
				provider: normalizedProvider,
			});
		}
		upstreamFailureReason = "runway_task_cancel_failed";
		upstream = await cancelRunwayTask(authValue, ownedVideo.meta, cancellationTargetId);
	} else if (normalizedProvider === "fal") {
		cancellationTargetId = normalizeText(ownedVideo.record.nativeId) ?? normalizeText(ownedVideo.meta?.providerTaskId) ?? id;
		upstreamFailureReason = "fal_queue_cancel_failed";
		upstream = await cancelFalTask(authValue, ownedVideo.meta, cancellationTargetId);
	} else {
		return err("not_implemented_yet", {
			reason: "video_cancel_provider_not_supported",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
			video_id: id,
			provider: normalizedProvider,
			native_video_id: normalizeText(ownedVideo.record.nativeId) ?? null,
		});
	}

	if (!upstream.ok) {
		if (normalizedProvider === OPENAI_PROVIDER_ID) return upstream;
		return normalizeVideoUpstreamErrorResponse({
			response: upstream,
			requestId: authValue.requestId,
			workspaceId: authValue.workspaceId,
			provider: normalizedProvider,
			reason: upstreamFailureReason,
			extra: {
				video_id: id,
				provider_task_id: cancellationTargetId,
			},
		});
	}
	const payload = await upstream.clone().json().catch(() => ({
		id: cancellationTargetId,
		status: "cancelled",
	}));
	const normalizedStatus = normalizeVideoStatus((payload as any)?.status);
	type VideoTerminalCancelStatus = "completed" | "failed" | "cancelled" | "expired";
	const terminalCancelStatuses = new Set<string>(["completed", "failed", "cancelled", "expired"]);
	const cancelStatus = normalizedStatus && terminalCancelStatuses.has(normalizedStatus) ? normalizedStatus : "cancelled";
	await finalizeVideoStatusIfTerminal({
		auth: authValue,
		videoId: id,
		videoMeta: ownedVideo.meta,
		providerId: normalizedProvider,
		status: cancelStatus as VideoTerminalCancelStatus,
		model: normalizeText((payload as any)?.model) ?? ownedVideo.record.model ?? ownedVideo.meta?.model ?? null,
		seconds: toFiniteNumber((payload as any)?.seconds) ?? ownedVideo.meta?.seconds ?? null,
		resolution: normalizeText((payload as any)?.size) ?? ownedVideo.meta?.resolution ?? null,
		quality: normalizeText((payload as any)?.quality) ?? ownedVideo.meta?.quality ?? null,
		metaPatch: {
			cancelledAt: new Date().toISOString(),
			cancelledByRequestId: authValue.requestId,
			cancelProviderStatus: normalizeText((payload as any)?.status) ?? null,
			cancelProviderTaskId: cancellationTargetId,
		},
		rawPayload: payload,
	});
	const refreshed = await refreshOwnedVideoJob(authValue, id);
	const record = refreshed?.record ?? {
		...ownedVideo.record,
		status: cancelStatus,
		meta: {
			...(ownedVideo.meta ?? {}),
			cancelledAt: new Date().toISOString(),
		},
	};
	const meta = refreshed?.meta ?? (record.meta as VideoJobMeta | null) ?? ownedVideo.meta;
	return new Response(JSON.stringify(await toPublicVideoResponse({
		requestUrl: req.url,
		id,
		payload: enrichVideoPayloadWithJobMetrics({
			...(payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {}),
			id,
			status: cancelStatus,
			provider: normalizedProvider,
			model: normalizeText((payload as any)?.model) ?? ownedVideo.record.model ?? ownedVideo.meta?.model ?? null,
		}, record as VideoJobRecord, meta),
		record: record as VideoJobRecord,
		meta,
	})), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
	/* c8 ignore stop */
}));

videosRoutes.delete("/:videoId", withRuntime(async (req) => {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	const authValue = auth.value as VideoRouteAuth;
	const id = decodeURIComponent(new URL(req.url).pathname.split("/").pop() ?? "");
	if (!id) {
		return err("validation_error", {
			reason: "missing_video_id",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
		});
	}
	const ownedVideo = await requireOwnedVideoJob(authValue, id);
	if (ownedVideo instanceof Response) return ownedVideo;
	const publicStatus = toPublicVideoStatus(ownedVideo.record.status);
	if (publicStatus !== "completed" && publicStatus !== "failed") {
		return err("validation_error", {
			reason: "video_delete_requires_terminal_status",
			request_id: authValue.requestId,
			workspace_id: authValue.workspaceId,
			video_id: id,
			status: publicStatus,
		});
	}
	const openAiCompatProviderId = resolveOpenAiCompatVideoProviderForFallback(ownedVideo.record, ownedVideo.meta);
	if (openAiCompatProviderId === OPENAI_PROVIDER_ID) {
		const nativeId = normalizeText(ownedVideo.record.nativeId) ?? normalizeText(ownedVideo.meta?.providerTaskId) ?? id;
		const upstream = await proxyOpenAIVideoRequest(
			req,
			authValue,
			openAiCompatProviderId,
			`/videos/${encodeURIComponent(nativeId)}`,
			"DELETE",
			{ videoMeta: ownedVideo.meta },
		);
		if (!(upstream instanceof Response) || !upstream.ok) return upstream;
	}
	await setVideoJobStatus(authValue.workspaceId, id, ownedVideo.record.status === "cancelled" ? "cancelled" : (ownedVideo.record.status === "completed" ? "completed" : (ownedVideo.record.status === "expired" ? "expired" : "failed")), {
		tombstoned: true,
		tombstonedAt: new Date().toISOString(),
	});
	return new Response(JSON.stringify({
		id,
		object: "video.deleted",
		deleted: true,
	}), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}));
