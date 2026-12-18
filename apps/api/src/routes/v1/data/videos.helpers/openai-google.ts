import { getBindings } from "@/runtime/env";
import {
	openAICompatHeaders,
	openAICompatUrl,
	resolveOpenAICompatConfig,
} from "@providers/openai-compatible/config";
import { META_API_KEY_ENVS } from "@providers/meta/config";
import { loadByokKey } from "@providers/byok";
import {
	resolveGoogleCloudStorageMediaUrl,
	resolveVertexAccessToken,
	resolveVertexApiBase,
} from "@providers/google-vertex/auth";
import {
	extractErrorCode,
	extractErrorDescription,
} from "@core/error-handler";
import { decodeGoogleVertexOperationId, normalizeGoogleVideoModelName } from "@providers/google-video/shared";
import { err } from "@pipeline/before/http";
import { classifyProviderFailureDiagnostics } from "@pipeline/execute/guards";

import {
	ATLAS_VIDEO_PREFIX,
	DASHSCOPE_TASK_PREFIX,
	GOOGLE_BASE_URL,
	GOOGLE_OPERATION_PREFIX,
	MINIMAX_VIDEO_PREFIX,
	XAI_VIDEO_PREFIX,
	normalizeText,
	type VideoJobMeta,
	type VideoRouteAuth,
} from "./shared";
import {
	inferGoogleModelFromOperation,
	logGoogleVideoTrace,
	redactSensitiveUrl,
	resolveGoogleVideoAuth,
	resolveOpenAIVideoProxyTimeoutMs,
} from "./status";
import { buildContentHeaders } from "./public";
import { limitReadableStream, readResponsePreview } from "@core/bounded-stream";

const MAX_VIDEO_CONTENT_BYTES = 512 * 1024 * 1024;
const GOOGLE_CONTENT_FETCH_TIMEOUT_MS = 15_000;

function validateGoogleCredentialedContentUrl(value: string): URL | null {
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
	const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
	if (hostname !== "googleapis.com" && !hostname.endsWith(".googleapis.com")) return null;
	return parsed;
}

async function fetchGoogleCredentialedContent(url: URL, headers: Record<string, string>): Promise<Response> {
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), GOOGLE_CONTENT_FETCH_TIMEOUT_MS);
	try {
		return await fetch(url.toString(), {
			method: "GET",
			headers,
			redirect: "manual",
			signal: controller.signal,
		});
	} finally {
		clearTimeout(timeoutId);
	}
}
export async function resolveVideoProviderKey(
	auth: VideoRouteAuth,
	videoMeta: VideoJobMeta | null,
	providerId: string,
	envKey: string,
): Promise<string | null> {
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	let key = bindings[envKey] ?? null;
	if (videoMeta?.keySource === "byok" && videoMeta.byokKeyId) {
		const byok = await loadByokKey({
			workspaceId: auth.workspaceId,
			providerId,
			metaList: [{
				id: videoMeta.byokKeyId,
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

export async function normalizeVideoUpstreamErrorResponse(args: {
	response: Response;
	requestId: string;
	workspaceId: string;
	provider: string;
	reason: string;
	extra?: Record<string, unknown>;
}): Promise<Response> {
	const { response, requestId, workspaceId, provider, reason, extra } = args;
	const contentType = response.headers.get("content-type") ?? "";
	const parsedBody = contentType.includes("application/json")
		? await response.clone().json().catch(() => null)
		: null;
	const upstreamBody = await readResponsePreview(response.clone(), 1200).catch(() => "");
	const upstreamErrorCode =
		parsedBody && typeof parsedBody === "object"
			? extractErrorCode(parsedBody, `http_${response.status}`)
			: null;
	const upstreamErrorMessage =
		parsedBody && typeof parsedBody === "object"
			? extractErrorDescription((parsedBody as any)?.error ?? parsedBody)
			: upstreamBody
				? upstreamBody.slice(0, 200)
				: null;
	const upstreamErrorDescription =
		parsedBody && typeof parsedBody === "object"
			? extractErrorDescription(parsedBody)
			: upstreamBody
				? upstreamBody.slice(0, 200)
				: null;
	const upstreamErrorParam =
		parsedBody && typeof parsedBody === "object" && typeof (parsedBody as any)?.error?.param === "string"
			? (parsedBody as any).error.param
			: null;
	const providerFailureDiagnostics = classifyProviderFailureDiagnostics([{
		provider,
		status: response.status,
		upstream_error_code: upstreamErrorCode,
		upstream_error_message: upstreamErrorMessage,
		upstream_error_description: upstreamErrorDescription,
		upstream_error_param: upstreamErrorParam,
		upstream_payload_preview: upstreamBody ? upstreamBody.slice(0, 1200) : null,
	}]);

	return err("upstream_error", {
		reason,
		request_id: requestId,
		workspace_id: workspaceId,
		provider,
		upstream_status: response.status,
		upstream_status_text: response.statusText || null,
		upstream_body_preview: upstreamBody ? upstreamBody.slice(0, 1200) : null,
		upstream_error: {
			code: upstreamErrorCode,
			message: upstreamErrorMessage,
			description: upstreamErrorDescription,
			param: upstreamErrorParam,
		},
		...(providerFailureDiagnostics
			? { provider_failure_diagnostics: providerFailureDiagnostics }
			: {}),
		...(extra ?? {}),
	});
}

export async function proxyOpenAIVideoRequest(
	req: Request,
	auth: { requestId: string; workspaceId: string },
	providerId: string,
	path: string,
	method: string,
	options?: { videoMeta?: VideoJobMeta | null }
) {
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const config = resolveOpenAICompatConfig(providerId);
	const keyEnvNames = providerId === "meta" ? META_API_KEY_ENVS : [config.apiKeyEnv ?? "OPENAI_API_KEY"];
	let key = keyEnvNames.map((envName) => bindings[envName]).find((value) => typeof value === "string" && value.trim().length > 0);
	const videoMeta = options?.videoMeta;
	if (videoMeta?.keySource === "byok" && videoMeta.byokKeyId) {
		const byok = await loadByokKey({
			workspaceId: auth.workspaceId,
			providerId,
			metaList: [{
				id: videoMeta.byokKeyId,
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
	if (!key) {
		return err("upstream_error", {
			reason: "video_provider_key_missing",
			request_id: auth.requestId,
			workspace_id: auth.workspaceId,
			provider: providerId,
		});
	}

	const requestUrl = new URL(req.url);
	const upstreamUrl = new URL(openAICompatUrl(providerId, path));
	if (path.endsWith("/content")) {
		const variant = requestUrl.searchParams.get("variant");
		if (variant === "video" || variant === "thumbnail" || variant === "spritesheet") {
			upstreamUrl.searchParams.set("variant", variant);
		}
	}
	const url = upstreamUrl.toString();
	const timeoutMs = resolveOpenAIVideoProxyTimeoutMs(bindings);
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
	let res: Response;
	try {
		res = await fetch(url, {
			method,
			headers: {
				...openAICompatHeaders(providerId, key),
				"Accept": req.headers.get("accept") ?? "*/*",
			},
			signal: controller.signal,
		});
	} catch (fetchErr) {
		const name = typeof fetchErr === "object" && fetchErr ? String((fetchErr as any).name ?? "") : "";
		const isTimeout = name === "AbortError";
		return err("upstream_error", {
			reason: isTimeout ? "video_provider_timeout" : "video_provider_request_failed",
			request_id: auth.requestId,
			workspace_id: auth.workspaceId,
			provider: providerId,
			...(isTimeout ? { timeout_ms: timeoutMs } : {}),
			...(isTimeout ? {} : { message: String((fetchErr as any)?.message ?? "unknown_fetch_error") }),
		});
	} finally {
		clearTimeout(timeoutId);
	}

	if (!res.ok) {
		return normalizeVideoUpstreamErrorResponse({
			response: res,
			requestId: auth.requestId,
			workspaceId: auth.workspaceId,
			provider: providerId,
			reason: "video_provider_upstream_error",
		});
	}

	return new Response(res.body, {
		status: res.status,
		statusText: res.statusText,
		headers: res.headers,
	});
}

export async function fetchOpenAIVideoStatus(
	req: Request,
	auth: VideoRouteAuth,
	providerId: string,
	id: string,
	videoMeta: VideoJobMeta | null,
): Promise<Response> {
	return proxyOpenAIVideoRequest(req, auth, providerId, `/videos/${encodeURIComponent(id)}`, "GET", {
		videoMeta,
	});
}

export async function cancelOpenAIVideo(
	req: Request,
	auth: VideoRouteAuth,
	providerId: string,
	id: string,
	videoMeta: VideoJobMeta | null,
): Promise<Response> {
	return proxyOpenAIVideoRequest(req, auth, providerId, `/videos/${encodeURIComponent(id)}/cancel`, "POST", {
		videoMeta,
	});
}

export function decodeGoogleOperationId(videoId: string): string | null {
	if (!videoId.startsWith(GOOGLE_OPERATION_PREFIX)) return null;
	const b64 = videoId.slice(GOOGLE_OPERATION_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "===".slice((b64.length + 3) % 4);
	try {
		return atob(padded);
	} catch {
		return null;
	}
}

export function decodeDashscopeTaskId(videoId: string): string | null {
	if (!videoId.startsWith(DASHSCOPE_TASK_PREFIX)) return null;
	const b64 = videoId.slice(DASHSCOPE_TASK_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "===".slice((b64.length + 3) % 4);
	try {
		return atob(padded);
	} catch {
		return null;
	}
}

export function decodeXAiVideoId(videoId: string): string | null {
	if (!videoId.startsWith(XAI_VIDEO_PREFIX)) return null;
	const b64 = videoId.slice(XAI_VIDEO_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "===".slice((b64.length + 3) % 4);
	try {
		return atob(padded);
	} catch {
		return null;
	}
}

export function decodeMiniMaxVideoId(videoId: string): string | null {
	if (!videoId.startsWith(MINIMAX_VIDEO_PREFIX)) return null;
	const b64 = videoId.slice(MINIMAX_VIDEO_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "===".slice((b64.length + 3) % 4);
	try {
		return atob(padded);
	} catch {
		return null;
	}
}

export function decodeAtlasVideoId(videoId: string): string | null {
	if (!videoId.startsWith(ATLAS_VIDEO_PREFIX)) return null;
	const b64 = videoId.slice(ATLAS_VIDEO_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "===".slice((b64.length + 3) % 4);
	try {
		return atob(padded);
	} catch {
		return null;
	}
}

export function extractGoogleGeneratedVideoPayload(payload: unknown, index = 0): { uri: string | null; mimeType: string | null } {
	const samples = Array.isArray((payload as any)?.response?.generateVideoResponse?.generatedSamples)
		? (payload as any).response.generateVideoResponse.generatedSamples
		: [];
	const sample = samples[Math.max(0, Math.trunc(index))]?.video;
	const uri = typeof sample?.uri === "string" && sample.uri.trim().length > 0 ? sample.uri.trim() : null;
	const mimeType = typeof sample?.mimeType === "string" && sample.mimeType.trim().length > 0 ? sample.mimeType.trim() : null;
	return { uri, mimeType };
}

export function extractGoogleVertexGeneratedVideoPayload(payload: unknown, index = 0): { uri: string | null; mimeType: string | null; b64Json: string | null } {
	const samples = Array.isArray((payload as any)?.response?.videos) ? (payload as any).response.videos : [];
	const sample = samples[Math.max(0, Math.trunc(index))];
	const uri =
		typeof sample?.gcsUri === "string" && sample.gcsUri.trim().length > 0
			? sample.gcsUri.trim()
			: typeof sample?.uri === "string" && sample.uri.trim().length > 0
				? sample.uri.trim()
				: null;
	const mimeType = typeof sample?.mimeType === "string" && sample.mimeType.trim().length > 0 ? sample.mimeType.trim() : null;
	const b64Json =
		typeof sample?.bytesBase64Encoded === "string" && sample.bytesBase64Encoded.trim().length > 0
			? sample.bytesBase64Encoded.trim()
			: null;
	return { uri, mimeType, b64Json };
}

export function decodeBase64ToBuffer(base64: string): ArrayBuffer {
	const binary = atob(base64);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return buffer;
}

export async function persistBufferedVideoResponse(args: {
	workspaceId: string;
	videoId: string;
	index: number;
	buffer: ArrayBuffer;
	mimeType?: string | null;
	sourceUrl?: string | null;
	contentDisposition?: "attachment" | "inline" | null;
	filename?: string | null;
}): Promise<Response> {
	return new Response(args.buffer.slice(0), {
		status: 200,
		headers: buildContentHeaders(undefined, {
			contentType: args.mimeType ?? "video/mp4",
			contentDisposition: args.contentDisposition ?? null,
			filename: args.filename ?? null,
		}),
	});
}

export async function persistFetchedVideoResponse(args: {
	workspaceId: string;
	videoId: string;
	index: number;
	response: Response;
	sourceUrl?: string | null;
	contentDisposition?: "attachment" | "inline" | null;
	filename?: string | null;
}): Promise<Response> {
	const declaredLength = Number(args.response.headers.get("content-length") ?? 0);
	if (Number.isFinite(declaredLength) && declaredLength > MAX_VIDEO_CONTENT_BYTES) {
		return err("upstream_error", { reason: "video_content_too_large" });
	}
	return new Response(limitReadableStream(args.response.body, MAX_VIDEO_CONTENT_BYTES, "video_content_too_large"), {
		status: 200,
		headers: buildContentHeaders(undefined, {
			contentType: args.response.headers.get("content-type") ?? "video/mp4",
			contentDisposition: args.contentDisposition ?? null,
			filename: args.filename ?? null,
		}),
	});
}

export async function resolveGoogleVertexVideoCredential(
	auth: VideoRouteAuth,
	videoMeta: VideoJobMeta | null,
): Promise<string | null> {
	const providerId = String(videoMeta?.provider ?? "google-vertex").trim() || "google-vertex";
	const gatewayOrByok = await resolveVideoProviderKey(
		auth,
		videoMeta,
		providerId,
		"GOOGLE_VERTEX_ACCESS_TOKEN",
	);
	if (gatewayOrByok) return gatewayOrByok;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	return bindings.GOOGLE_VERTEX_API_KEY ?? null;
}

export async function fetchGoogleOperation(
	auth: VideoRouteAuth,
	videoMeta: VideoJobMeta | null,
	operationName: string,
) {
	const key = await resolveVideoProviderKey(
		auth,
		videoMeta,
		videoMeta?.provider ?? "google-ai-studio",
		"GOOGLE_AI_STUDIO_API_KEY",
	);
	if (!key) {
		return err("upstream_error", {
			reason: "google_key_missing",
		});
	}
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const oauthOverride =
		videoMeta?.keySource === "byok"
			? ""
			: String(bindings.GOOGLE_VIDEO_OAUTH_BEARER_TOKEN ?? "").trim();
	const credentialForVideo = oauthOverride || key;
	const googleAuth = resolveGoogleVideoAuth(credentialForVideo);
	const statusUrl = new URL(`${GOOGLE_BASE_URL}/v1beta/${operationName}`);
	const requestHeaders: Record<string, string> = {
		Accept: "application/json",
		...(googleAuth.kind === "api_key"
			? { "x-goog-api-key": googleAuth.value }
			: { Authorization: `Bearer ${googleAuth.value}` }),
	};
	const res = await fetch(statusUrl.toString(), {
		method: "GET",
		headers: requestHeaders,
	});
	if (!res.ok) {
		const upstreamBody = await readResponsePreview(res.clone(), 1200).catch(() => "");
		logGoogleVideoTrace("operation_fetch_failed", {
			requestId: auth.requestId,
			workspaceId: auth.workspaceId,
			operationName,
			provider: videoMeta?.provider ?? "google-ai-studio",
			model: videoMeta?.model ?? null,
			keySource: videoMeta?.keySource ?? "gateway",
			authKind: googleAuth.kind,
			outboundHeaderNames: Object.keys(requestHeaders),
			hasApiKeyHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "x-goog-api-key"),
			hasAuthorizationHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "Authorization"),
			statusUrl: redactSensitiveUrl(statusUrl),
			upstreamStatus: res.status,
			upstreamStatusText: res.statusText || null,
			upstreamBodyPreview: upstreamBody ? upstreamBody.slice(0, 1200) : null,
		});
	}
	return res;
}

export async function fetchGoogleVideoContent(
	auth: VideoRouteAuth,
	videoMeta: VideoJobMeta | null,
	uri: string,
) {
	const key = await resolveVideoProviderKey(
		auth,
		videoMeta,
		videoMeta?.provider ?? "google-ai-studio",
		"GOOGLE_AI_STUDIO_API_KEY",
	);
	if (!key) {
		return err("upstream_error", {
			reason: "google_key_missing",
		});
	}
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const oauthOverride =
		videoMeta?.keySource === "byok"
			? ""
			: String(bindings.GOOGLE_VIDEO_OAUTH_BEARER_TOKEN ?? "").trim();
	const credentialForVideo = oauthOverride || key;
	const googleAuth = resolveGoogleVideoAuth(credentialForVideo);
	const contentUrl = validateGoogleCredentialedContentUrl(uri);
	if (!contentUrl) {
		return err("upstream_error", { reason: "google_video_content_url_rejected" });
	}
	const requestHeaders: Record<string, string> = {
		Accept: "*/*",
		...(googleAuth.kind === "api_key"
			? { "x-goog-api-key": googleAuth.value }
			: { Authorization: `Bearer ${googleAuth.value}` }),
	};
	const res = await fetchGoogleCredentialedContent(contentUrl, requestHeaders);
	if (res.status >= 300 && res.status < 400) {
		return err("upstream_error", { reason: "google_video_content_redirect_rejected" });
	}
	if (!res.ok) {
		const upstreamBody = await readResponsePreview(res.clone(), 1200).catch(() => "");
		logGoogleVideoTrace("content_fetch_failed", {
			requestId: auth.requestId,
			workspaceId: auth.workspaceId,
			contentUri: redactSensitiveUrl(uri),
			contentUrl: redactSensitiveUrl(contentUrl),
			provider: videoMeta?.provider ?? "google-ai-studio",
			model: videoMeta?.model ?? null,
			keySource: videoMeta?.keySource ?? "gateway",
			authKind: googleAuth.kind,
			outboundHeaderNames: Object.keys(requestHeaders),
			hasApiKeyHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "x-goog-api-key"),
			hasAuthorizationHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "Authorization"),
			upstreamStatus: res.status,
			upstreamStatusText: res.statusText || null,
			upstreamBodyPreview: upstreamBody ? upstreamBody.slice(0, 1200) : null,
		});
	}
	return res;
}

export async function fetchGoogleVertexOperation(
	auth: VideoRouteAuth,
	videoMeta: VideoJobMeta | null,
	operationName: string,
) {
	const credential = await resolveGoogleVertexVideoCredential(auth, videoMeta);
	if (!credential) {
		return err("upstream_error", {
			reason: "google_vertex_key_missing",
		});
	}
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const accessToken = await resolveVertexAccessToken(credential);
	const apiBase = resolveVertexApiBase(bindings);
	const model = normalizeGoogleVideoModelName(String(videoMeta?.model ?? inferGoogleModelFromOperation(operationName) ?? "").trim());
	if (!model) {
		return err("upstream_error", {
			reason: "google_vertex_model_missing",
		});
	}
	const statusUrl = `${apiBase}/publishers/google/models/${encodeURIComponent(model)}:fetchPredictOperation`;
	const requestHeaders: Record<string, string> = {
		Accept: "application/json",
		Authorization: `Bearer ${accessToken}`,
		"Content-Type": "application/json",
	};
	const res = await fetch(statusUrl, {
		method: "POST",
		headers: requestHeaders,
		body: JSON.stringify({ operationName }),
	});
	if (!res.ok) {
		const upstreamBody = await readResponsePreview(res.clone(), 1200).catch(() => "");
		logGoogleVideoTrace("vertex_operation_fetch_failed", {
			requestId: auth.requestId,
			workspaceId: auth.workspaceId,
			operationName,
			provider: videoMeta?.provider ?? "google-vertex",
			model,
			keySource: videoMeta?.keySource ?? "gateway",
			outboundHeaderNames: Object.keys(requestHeaders),
			hasAuthorizationHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "Authorization"),
			statusUrl,
			upstreamStatus: res.status,
			upstreamStatusText: res.statusText || null,
			upstreamBodyPreview: upstreamBody ? upstreamBody.slice(0, 1200) : null,
		});
	}
	return res;
}

export async function fetchGoogleVertexVideoContent(
	auth: VideoRouteAuth,
	videoMeta: VideoJobMeta | null,
	uri: string,
) {
	const credential = await resolveGoogleVertexVideoCredential(auth, videoMeta);
	if (!credential) {
		return err("upstream_error", {
			reason: "google_vertex_key_missing",
		});
	}
	const accessToken = await resolveVertexAccessToken(credential);
	const resolvedContentUrl = resolveGoogleCloudStorageMediaUrl(uri) ?? uri;
	const contentUrl = validateGoogleCredentialedContentUrl(resolvedContentUrl);
	if (!contentUrl) {
		return err("upstream_error", { reason: "google_vertex_video_content_url_rejected" });
	}
	const requestHeaders: Record<string, string> = {
		Accept: "*/*",
		Authorization: `Bearer ${accessToken}`,
	};
	const res = await fetchGoogleCredentialedContent(contentUrl, requestHeaders);
	if (res.status >= 300 && res.status < 400) {
		return err("upstream_error", { reason: "google_vertex_video_content_redirect_rejected" });
	}
	if (!res.ok) {
		const upstreamBody = await readResponsePreview(res.clone(), 1200).catch(() => "");
		logGoogleVideoTrace("vertex_content_fetch_failed", {
			requestId: auth.requestId,
			workspaceId: auth.workspaceId,
			contentUri: redactSensitiveUrl(uri),
			contentUrl: redactSensitiveUrl(contentUrl),
			provider: videoMeta?.provider ?? "google-vertex",
			model: videoMeta?.model ?? null,
			keySource: videoMeta?.keySource ?? "gateway",
			outboundHeaderNames: Object.keys(requestHeaders),
			hasAuthorizationHeader: Object.prototype.hasOwnProperty.call(requestHeaders, "Authorization"),
			upstreamStatus: res.status,
			upstreamStatusText: res.statusText || null,
			upstreamBodyPreview: upstreamBody ? upstreamBody.slice(0, 1200) : null,
		});
	}
	return res;
}

