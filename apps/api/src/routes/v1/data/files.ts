// Purpose: Route handler module.
// Why: Keeps HTTP wiring separate from pipeline logic.
// How: Maps requests to pipeline entrypoints and responses.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { withRuntime } from "../../utils";
import { authenticate } from "@pipeline/before/auth";
import type { AuthFailure, AuthSuccess } from "@pipeline/before/auth";
import { err } from "@pipeline/before/http";
import { withGatewayErrorObject } from "@core/error-object";
import { generatePublicId } from "@pipeline/before/genId";
import { getBindings, getSupabaseAdmin } from "@/runtime/env";
import { getBatchFileMeta, saveBatchFileMeta } from "@core/batch-jobs";
import { getBatchApiFeatureGateName, isBatchApiAccessEnabled } from "@core/feature-flags";
import {
	buildUnsupportedBatchModePayload,
	resolveBatchPreviewProviderIds,
	resolveBatchProvidersForMode,
	resolveBatchProvidersFromModel,
	resolveRequestedBatchProviders,
} from "@core/batch-capabilities";
import {
	batchText,
	buildProviderFileDeletePath,
	buildProviderFileMetadataPath,
	fetchProviderBatchApi,
	fetchProviderFileContent,
	OPENAI_BATCH_PROVIDER_ID,
	parseUpstreamJson,
	XIAOMI_BATCH_FILE_MAX_BYTES,
	XIAOMI_BATCH_PROVIDER_ID,
} from "@core/batch-provider-adapters";
import { resolveBatchSubmissionCredential } from "@core/batch-credentials";

// OpenAI accepts Batch input JSONL files up to 200 MB (distinct from the
// general Files API's larger per-file ceiling).
const MAX_BATCH_FILE_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_MOONSHOT_BATCH_FILE_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_PARASAIL_BATCH_FILE_UPLOAD_BYTES = 100 * 1024 * 1024;
// gateway_claim_batch_file_upload applies this limit to every workspace upload.
const MAX_WORKSPACE_UPLOAD_BYTES = 20 * 1024 * 1024;

class BatchFileTooLargeError extends Error {
	constructor() {
		super("batch_file_too_large");
		this.name = "BatchFileTooLargeError";
	}
}

export async function readRequestBodyWithLimit(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<ArrayBuffer> {
	if (!body) return new ArrayBuffer(0);
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value || value.byteLength === 0) continue;
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				await reader.cancel("batch_file_too_large").catch(() => undefined);
				throw new BatchFileTooLargeError();
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const output = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		output.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return output.buffer;
}

function toText(value: unknown): string | null {
	return batchText(value);
}

// Batch input and output files are JSONL; anything else is served as opaque bytes.
const FILE_CONTENT_TYPES = new Set([
	"application/jsonl",
	"application/x-ndjson",
	"application/json",
	"text/plain",
	"text/csv",
	"application/octet-stream",
]);

function attachmentFilename(disposition: string | null): string | null {
	const match = disposition?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
	const name = match?.[1] ? decodeURIComponentSafe(match[1]).split(/[\\/]/).pop() ?? "" : "";
	return /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(name) ? name : null;
}

function decodeURIComponentSafe(value: string): string {
	try { return decodeURIComponent(value); } catch { return value; }
}

/**
 * The provider's response with only the headers a client needs. Provider headers such as
 * openai-organization, openai-project, Set-Cookie or request ids never pass through.
 * File content is always a download with a safe type, so a provider-chosen type such as
 * text/html is never rendered.
 */
function proxyResponse(upstream: Response, kind: "metadata" | "content" = "metadata"): Response {
	const headers = new Headers({
		"Cache-Control": "private, no-store",
		"X-Content-Type-Options": "nosniff",
	});
	// fetch already decoded a compressed body, so its length no longer applies.
	const length = upstream.headers.get("content-length");
	if (length && /^\d+$/.test(length) && !upstream.headers.get("content-encoding")) headers.set("Content-Length", length);
	const type = (upstream.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
	if (kind === "content" && upstream.ok) {
		headers.set("Content-Type", FILE_CONTENT_TYPES.has(type) ? type : "application/octet-stream");
		const filename = attachmentFilename(upstream.headers.get("content-disposition"));
		headers.set("Content-Disposition", filename ? `attachment; filename="${filename}"` : "attachment");
	} else {
		headers.set("Content-Type", type.includes("json") ? "application/json" : "text/plain; charset=utf-8");
	}
	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers,
	});
}

function jsonPayload(payload: unknown, status = 200): Response {
	const body = status >= 400 && payload && typeof payload === "object" && !Array.isArray(payload)
		? withGatewayErrorObject(payload as Record<string, unknown>, status)
		: payload;
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
}

async function requireBatchApiAccess(auth: AuthSuccess, requestId: string): Promise<Response | null> {
	if (await isBatchApiAccessEnabled(auth)) return null;
	return jsonPayload({
		error: "forbidden",
		reason: "batch_api_feature_flag_disabled",
		message: "The Batch API is currently limited to the enabled Statsig admin segment.",
		feature_gate: getBatchApiFeatureGateName(),
		request_id: requestId,
		workspace_id: auth.workspaceId,
		status_code: 403,
		error_type: "user",
		error_origin: "gateway",
		generation_id: requestId,
	}, 403);
}

function isInferenceFile(file: Awaited<ReturnType<typeof getBatchFileMeta>>) {
	return file?.purpose === "user_data" ||
		(file?.provider === "moonshotai" && (file.purpose === "image" || file.purpose === "video"));
}

function resolveUploadProvider(req: Request): { ok: true; providerId: string } | { ok: false; response: Response } {
	const url = new URL(req.url);
	const requested =
		toText(url.searchParams.get("provider")) ??
		toText(req.headers.get("x-phaseo-provider")) ??
		toText(req.headers.get("x-ai-stats-provider"));
	const model =
		toText(url.searchParams.get("model")) ??
		toText(req.headers.get("x-phaseo-model")) ??
		toText(req.headers.get("x-ai-stats-model"));
	const requestedProviders = requested
		? resolveRequestedBatchProviders(requested)
		: resolveBatchProvidersFromModel(model);
	const effectiveProviders = requestedProviders.length > 0 ? requestedProviders : [OPENAI_BATCH_PROVIDER_ID];
	const activeFileProviders = resolveBatchProvidersForMode({
		mode: "file",
		requestedProviders: effectiveProviders,
		activeOnly: true,
	});
	if (activeFileProviders.length === 0) {
		return {
			ok: false,
			response: jsonPayload(buildUnsupportedBatchModePayload({
				mode: "file",
				requestedProviders: effectiveProviders,
			}), 400),
		};
	}
	const previewProviderIds = resolveBatchPreviewProviderIds(getBindings().BATCH_API_PREVIEW_PROVIDERS);
	const previewProvider = activeFileProviders.find((provider) => previewProviderIds.includes(provider.providerId));
	if (!previewProvider) {
		return {
			ok: false,
			response: jsonPayload({
				error: {
					type: "forbidden",
					reason: "batch_provider_preview_disabled",
					message: "The selected provider is not enabled for the current Batch API preview.",
					requested_providers: effectiveProviders,
					enabled_providers: previewProviderIds,
				},
			}, 403),
		};
	}
	return { ok: true, providerId: previewProvider.providerId };
}

async function finishUploadClaim(args: {
	workspaceId: string;
	uploadId: string;
	status: "completed" | "failed";
	providerFileId?: string | null;
}): Promise<void> {
	try {
		const { error } = await getSupabaseAdmin().rpc("gateway_finish_batch_file_upload", {
			p_workspace_id: args.workspaceId,
			p_upload_id: args.uploadId,
			p_status: args.status,
			p_provider_file_id: args.providerFileId ?? null,
		});
		if (error) throw error;
	} catch (error) {
		console.error("batch_file_upload_claim_finalize_failed", {
			error,
			workspaceId: args.workspaceId,
			uploadId: args.uploadId,
			status: args.status,
		});
		const fallback = await getSupabaseAdmin()
			.from("gateway_batch_file_uploads")
			.update({
				status: args.status,
				provider_file_id: args.providerFileId ?? null,
				updated_at: new Date().toISOString(),
			})
			.eq("workspace_id", args.workspaceId)
			.eq("upload_id", args.uploadId);
		if (fallback.error) throw new AggregateError([error, fallback.error], "batch_file_upload_claim_finalize_failed");
	}
}

async function handleUpload(req: Request) {
	const requestId = generatePublicId();
	const auth = await authenticate(req);
	if (!auth.ok) {
		const reason = (auth as AuthFailure).reason;
		return err("unauthorised", { reason, request_id: requestId });
	}
	const accessDenied = await requireBatchApiAccess(auth, requestId);
	let isUserData = false;
	let mediaPurpose: "image" | "video" | undefined;
	const contentType = req.headers.get("content-type") ?? "";
	// Read once: cloning a streaming request tees and buffers the unread branch, and
	// cancelling one branch can wait indefinitely for the other to be consumed.
	const inspectionLimit = MAX_WORKSPACE_UPLOAD_BYTES;
	const declaredLength = Number(req.headers.get("content-length") ?? 0);
	if (Number.isFinite(declaredLength) && declaredLength > inspectionLimit) {
		return jsonPayload({ error: { type: "validation_error", reason: "file_too_large", message: `The upload exceeds the ${inspectionLimit}-byte workspace limit.` } }, 413);
	}
	let uploadBody: ArrayBuffer;
	try {
		uploadBody = await readRequestBodyWithLimit(req.body, inspectionLimit);
	} catch (error) {
		if (error instanceof BatchFileTooLargeError) return jsonPayload({ error: { type: "validation_error", reason: "file_too_large", message: `The upload exceeds the ${inspectionLimit}-byte limit.` } }, 413);
		throw error;
	}
	if (contentType.toLowerCase().startsWith("multipart/form-data")) {
		try {
			const form = await new Response(uploadBody, { headers: { "Content-Type": contentType } }).formData();
			const purposes = form.getAll("purpose");
			if (purposes.length > 1) return jsonPayload({ error: { type: "validation_error", reason: "ambiguous_file_purpose", message: "Specify exactly one file purpose." } }, 400);
			isUserData = purposes[0] === "user_data";
			if (purposes[0] === "image" || purposes[0] === "video") {
				const files = form.getAll("file");
				const file = files[0];
				if (files.length !== 1 || !file || typeof file === "string" || !file.size ||
					file.type === "image/svg+xml" || /\.svgz?$/i.test(file.name) ||
					(file.type && file.type !== "application/octet-stream" && !file.type.startsWith(purposes[0] + "/"))) {
					return jsonPayload({ error: { type: "validation_error", reason: "invalid_media_file", message: "Upload one non-empty file matching the media purpose." } }, 400);
				}
				mediaPurpose = purposes[0];
			}
		} catch {
			if (accessDenied) return accessDenied;
		}
	}
	if (accessDenied && !isUserData && !mediaPurpose) return accessDenied;
	const requestedProvider = toText(new URL(req.url).searchParams.get("provider")) ?? toText(req.headers.get("x-phaseo-provider")) ?? toText(req.headers.get("x-ai-stats-provider"));
	const requestedModel = toText(new URL(req.url).searchParams.get("model")) ?? toText(req.headers.get("x-phaseo-model")) ?? toText(req.headers.get("x-ai-stats-model"));
	const modelProviders = requestedModel ? resolveBatchProvidersFromModel(requestedModel) : [];
	if (isUserData && ((requestedProvider && requestedProvider !== "openai") || (!requestedProvider && modelProviders.length > 0 && !modelProviders.includes("openai")))) {
		return jsonPayload({ error: { type: "validation_error", reason: "unsupported_user_data_provider", message: "User data uploads currently support OpenAI only." } }, 400);
	}
	if (mediaPurpose && (requestedProvider ? requestedProvider !== "moonshotai" : !requestedModel?.startsWith("moonshotai/"))) {
		return jsonPayload({ error: { type: "validation_error", reason: "unsupported_media_provider", message: "Specify provider=moonshotai for image and video uploads." } }, 400);
	}
	const providerResolution = mediaPurpose ? { ok: true as const, providerId: "moonshotai" } : isUserData ? { ok: true as const, providerId: "openai" } : resolveUploadProvider(req);
	if (providerResolution.ok === false) return providerResolution.response;
	const providerId = providerResolution.providerId;
	const uploadModel =
		toText(new URL(req.url).searchParams.get("model")) ??
		toText(req.headers.get("x-phaseo-model")) ??
		toText(req.headers.get("x-ai-stats-model")) ??
		(mediaPurpose ? "moonshotai/kimi-k3.2-flash" : isUserData ? "openai/gpt-6.3-astra" : "batch");
	let credential;
	try {
		credential = (await resolveBatchSubmissionCredential({
			workspaceId: auth.workspaceId,
			providerId,
			apiKeyId: auth.apiKeyId,
			model: uploadModel,
		})).credential;
	} catch (error) {
		const reason = error instanceof Error ? error.message : "batch_provider_credentials_unavailable";
		return err(reason === "byok_credentials_required" ? "validation_error" : "gateway_error", {
			reason,
			request_id: requestId,
			workspace_id: auth.workspaceId,
			provider: providerId,
		});
	}
	const maxUploadBytes = providerId === "moonshotai"
		? MAX_MOONSHOT_BATCH_FILE_UPLOAD_BYTES
		: providerId === "parasail"
			? MAX_PARASAIL_BATCH_FILE_UPLOAD_BYTES
			: providerId === XIAOMI_BATCH_PROVIDER_ID
				? XIAOMI_BATCH_FILE_MAX_BYTES
				: MAX_BATCH_FILE_UPLOAD_BYTES;
	if (Number.isFinite(declaredLength) && declaredLength > maxUploadBytes) {
		return jsonPayload({ error: { type: "validation_error", reason: "batch_file_too_large", message: `The batch file exceeds the ${maxUploadBytes}-byte upload limit for this provider.` } }, 413);
	}
	if (uploadBody.byteLength > maxUploadBytes) return jsonPayload({ error: { type: "validation_error", reason: "batch_file_too_large", message: `The batch file exceeds the ${maxUploadBytes}-byte upload limit for this provider.` } }, 413);
	if (uploadBody.byteLength <= 0) {
		return jsonPayload({ error: { type: "validation_error", reason: "batch_file_empty", message: "The batch file is empty." } }, 400);
	}
	if (providerId === "moonshotai" && !mediaPurpose) {
		try {
			const contentType = req.headers.get("content-type") ?? "";
			if (!contentType.toLowerCase().startsWith("multipart/form-data")) throw new Error("multipart_required");
			const form = await new Response(uploadBody, { headers: { "Content-Type": contentType } }).formData();
			const file = form.get("file") as { name?: unknown; size?: unknown } | null;
			if (!file || typeof file.name !== "string" || !file.name.toLowerCase().endsWith(".jsonl")) throw new Error("jsonl_required");
			if (file.size === 0) throw new Error("empty_file");
			if (form.get("purpose") !== "batch") throw new Error("batch_purpose_required");
		} catch {
			return jsonPayload({ error: { type: "validation_error", reason: "moonshot_batch_file_invalid", message: "Kimi batch files must be a multipart upload of one non-empty .jsonl file with purpose \"batch\"." } }, 400);
		}
	}
	const claim = await getSupabaseAdmin().rpc("gateway_claim_batch_file_upload", {
		p_workspace_id: auth.workspaceId,
		p_upload_id: requestId,
		p_bytes: uploadBody.byteLength,
	});
	if (claim.error) throw claim.error;
	const claimRow = Array.isArray(claim.data) ? claim.data[0] : claim.data;
	if (!claimRow?.ok) {
		const reason = toText(claimRow?.reason) ?? "batch_file_quota_exceeded";
		const status = reason === "batch_file_too_large" ? 413 : reason === "insufficient_funds" ? 402 : 429;
		return jsonPayload({ error: { type: status === 402 ? "insufficient_funds" : "rate_limit_error", reason } }, status);
	}
	let upstream: Response;
	try {
		upstream = await fetchProviderBatchApi(providerId, {
			endpointPath: providerId === "together" ? "/files/upload" : "/files",
			method: "POST",
			body: uploadBody,
			contentType: req.headers.get("content-type"),
			credential,
		});
	} catch (error) {
		await finishUploadClaim({ workspaceId: auth.workspaceId, uploadId: requestId, status: "failed" });
		throw error;
	}
	const payload = await parseUpstreamJson(upstream);
	if (!upstream.ok) {
		await finishUploadClaim({ workspaceId: auth.workspaceId, uploadId: requestId, status: "failed" });
		return proxyResponse(upstream);
	}
	if (!payload) {
		await finishUploadClaim({ workspaceId: auth.workspaceId, uploadId: requestId, status: "failed" });
		return jsonPayload({ error: { type: "upstream_error", reason: "batch_file_upload_invalid_response", message: "The provider returned an unreadable response to the batch file upload." } }, 502);
	}
	if (upstream.ok && payload) {
		const fileId = toText(payload?.id);
		if (!fileId) {
			await finishUploadClaim({ workspaceId: auth.workspaceId, uploadId: requestId, status: "failed" });
			return jsonPayload({ error: { type: "upstream_error", reason: "batch_file_upload_missing_id", message: "The provider did not return an ID for the uploaded batch file." } }, 502);
		}
		try {
			await saveBatchFileMeta(auth.workspaceId, fileId, {
				provider: providerId,
				status: toText(payload?.status) ?? "uploaded",
				purpose: mediaPurpose ?? toText(payload?.purpose),
				filename: toText(payload?.filename),
				bytes: typeof payload?.bytes === "number" ? payload.bytes : uploadBody.byteLength,
				keySource: credential.source,
				byokKeyId: credential.byokKeyId,
			});
			await finishUploadClaim({
				workspaceId: auth.workspaceId,
				uploadId: requestId,
				status: "completed",
				providerFileId: fileId,
			});
		} catch (storeErr) {
			await fetchProviderBatchApi(providerId, {
				endpointPath: buildProviderFileDeletePath(providerId, fileId),
				method: "DELETE",
				credential,
			}).catch(() => null);
			await finishUploadClaim({
				workspaceId: auth.workspaceId,
				uploadId: requestId,
				status: "failed",
				providerFileId: fileId,
			}).catch((finalizeErr) => {
				console.error("batch_file_upload_claim_finalize_failed_after_store_error", {
					error: finalizeErr,
					workspaceId: auth.workspaceId,
					uploadId: requestId,
					fileId,
				});
			});
			console.error("file_job_meta_store_failed", {
				error: storeErr,
				workspaceId: auth.workspaceId,
				fileId,
			});
			return err("gateway_error", {
				reason: "batch_file_persistence_failed",
				request_id: requestId,
				workspace_id: auth.workspaceId,
			});
		}
	}
	return proxyResponse(upstream);
}

async function handleList(req: Request) {
	const requestId = generatePublicId();
	const auth = await authenticate(req);
	if (!auth.ok) {
		const reason = (auth as AuthFailure).reason;
		return err("unauthorised", { reason, request_id: requestId });
	}
	const accessDenied = await requireBatchApiAccess(auth, requestId);
	if (accessDenied) return accessDenied;
	return err("not_supported", {
		reason: "file_list_not_supported_with_shared_gateway_key",
		request_id: requestId,
		workspace_id: auth.workspaceId,
	});
}

async function handleRetrieve(req: Request, id: string) {
	const requestId = generatePublicId();
	const auth = await authenticate(req);
	if (!auth.ok) {
		const reason = (auth as AuthFailure).reason;
		return err("unauthorised", { reason, request_id: requestId });
	}
	const accessDenied = await requireBatchApiAccess(auth, requestId);
	const fileId = String(id ?? "").trim();
	if (!fileId) {
		return err("validation_error", {
			reason: "missing_file_id",
			request_id: requestId,
			workspace_id: auth.workspaceId,
		});
	}
	const owned = await getBatchFileMeta(auth.workspaceId, fileId);
	if (accessDenied && !isInferenceFile(owned)) return accessDenied;
	if (!owned) {
		return err("not_found", {
			reason: "file_not_found_or_not_owned",
			request_id: requestId,
			workspace_id: auth.workspaceId,
			file_id: fileId,
		});
	}

	const providerId = owned.provider || OPENAI_BATCH_PROVIDER_ID;
	const credentialContext = {
		workspaceId: auth.workspaceId,
		keySource: owned.keySource,
		byokKeyId: owned.byokKeyId,
	};
	const upstream = await fetchProviderBatchApi(providerId, {
		endpointPath: buildProviderFileMetadataPath(providerId, fileId),
		method: "GET",
		credentialContext,
	});
	const payload = await parseUpstreamJson(upstream);
	if (upstream.ok && payload) {
		await saveBatchFileMeta(auth.workspaceId, fileId, {
			provider: providerId,
			status: toText(payload?.status) ?? owned.status ?? "available",
			purpose: toText(payload?.purpose) ?? owned.purpose ?? null,
			filename: toText(payload?.filename) ?? owned.filename ?? null,
			bytes: typeof payload?.bytes === "number" ? payload.bytes : owned.bytes ?? null,
			keySource: owned.keySource ?? "gateway",
			byokKeyId: owned.byokKeyId ?? null,
		}).catch((storeErr) => {
			console.error("file_job_meta_refresh_failed", {
				error: storeErr,
				workspaceId: auth.workspaceId,
				fileId,
			});
		});
	}
	return proxyResponse(upstream);
}

async function handleRetrieveContent(req: Request, id: string) {
	const requestId = generatePublicId();
	const auth = await authenticate(req);
	if (!auth.ok) {
		const reason = (auth as AuthFailure).reason;
		return err("unauthorised", { reason, request_id: requestId });
	}
	const accessDenied = await requireBatchApiAccess(auth, requestId);
	const fileId = String(id ?? "").trim();
	if (!fileId) {
		return err("validation_error", {
			reason: "missing_file_id",
			request_id: requestId,
			workspace_id: auth.workspaceId,
		});
	}
	const owned = await getBatchFileMeta(auth.workspaceId, fileId);
	if (accessDenied && !isInferenceFile(owned)) return accessDenied;
	if (!owned) {
		return err("not_found", {
			reason: "file_not_found_or_not_owned",
			request_id: requestId,
			workspace_id: auth.workspaceId,
			file_id: fileId,
		});
	}

	const providerId = owned.provider || OPENAI_BATCH_PROVIDER_ID;
	const upstream = await fetchProviderFileContent(providerId, fileId, {
		workspaceId: auth.workspaceId,
		keySource: owned.keySource,
		byokKeyId: owned.byokKeyId,
	});
	return proxyResponse(upstream, "content");
}

async function handleDelete(req: Request, id: string) {
	const requestId = generatePublicId();
	const auth = await authenticate(req);
	if (!auth.ok) return err("unauthorised", { reason: (auth as AuthFailure).reason, request_id: requestId });
	const fileId = String(id ?? "").trim();
	if (!fileId) return err("validation_error", { reason: "missing_file_id", request_id: requestId, workspace_id: auth.workspaceId });
	const owned = await getBatchFileMeta(auth.workspaceId, fileId);
	if (!owned || !isInferenceFile(owned) || owned.status === "deleted") return err("not_found", { reason: "file_not_found_or_not_owned", request_id: requestId, workspace_id: auth.workspaceId });
	const providerId = owned.provider || OPENAI_BATCH_PROVIDER_ID;
	const upstream = await fetchProviderBatchApi(providerId, { endpointPath: buildProviderFileDeletePath(providerId, fileId), method: "DELETE", credentialContext: { workspaceId: auth.workspaceId, keySource: owned.keySource, byokKeyId: owned.byokKeyId } });
	if (upstream.ok) await saveBatchFileMeta(auth.workspaceId, fileId, { ...owned, status: "deleted" });
	return proxyResponse(upstream);
}

export const filesRoutes = new Hono<Env>();

filesRoutes.post("/", withRuntime(handleUpload));
filesRoutes.get("/", withRuntime(handleList));
filesRoutes.get("/:id", withRuntime((req) => handleRetrieve(req, (req as any).param?.("id") ?? req.url.split("/").pop() ?? "")));
filesRoutes.get("/:id/content", withRuntime((req) => handleRetrieveContent(req, (req as any).param?.("id") ?? new URL(req.url).pathname.split("/").slice(-2, -1)[0] ?? "")));
filesRoutes.delete("/:id", withRuntime((req) => handleDelete(req, (req as any).param?.("id") ?? req.url.split("/").pop() ?? "")));
