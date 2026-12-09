// Purpose: Asynchronous image generation jobs (Beta).
// Why: Some image providers run generation as their own job. Callers submit and poll
//      instead of holding a request open.
// How: POST runs the same before stage as POST /v1/images/generations (auth, validation,
//      guardrails, pricing, balance), then routes only to providers with a native image job
//      executor and submits the job there. GET reads the provider job once (reconcile on
//      poll) and, when it completes, returns the provider's images and bills the job once.
//      Generations only (JSON body). Streaming and zero data retention are not supported.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { requestIdFor, inheritRequestId } from "@/runtime/request-id";
import { beforeRequest } from "@pipeline/before";
import { guardAuth } from "@pipeline/before/guards";
import { err } from "@pipeline/before/http";
import { doRequestWithIR, type PipelineTiming } from "@pipeline/execute";
import { decodeNonTextRequest } from "@pipeline/surfaces/non-text";
import { Timer } from "@pipeline/telemetry/timer";
import { auditFailure } from "@pipeline/audit";
import { handleError } from "@core/error-handler";
import { releaseSpend } from "@core/spend-limits";
import { createConcurrencyLeases, releaseConcurrencyLeases } from "@core/customer-rate-limits";
import { ImagesGenerationSchema } from "@core/schemas";
import type { IRImageGenerationResponse } from "@core/ir";
import {
	createImageJob,
	getImageJob,
	imageJobBody,
	imageJobPollingUrl,
	isImageJobId,
	newImageJobId,
	pricingRequestFrom,
	reconcileImageJob,
	type ImageJobMeta,
} from "@core/image-jobs";
import { withRuntime, json } from "../../utils";

function rejectBody(requestId: string, reason: string, message: string): Response {
	return err("validation_error", { reason, message, request_id: requestId });
}

export async function submitImageJob(req: Request): Promise<Response> {
	const requestId = requestIdFor(req);
	const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
	if (contentType && !contentType.includes("application/json")) {
		return rejectBody(requestId, "image_jobs_json_only",
			"Image jobs take a JSON body with the same fields as POST /v1/images/generations. Image edits with file uploads are not supported as jobs.");
	}
	const text = await req.text();
	let body: Record<string, unknown>;
	try {
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not_object");
		body = parsed as Record<string, unknown>;
	} catch {
		return err("invalid_json", { reason: "invalid_json_body", request_id: requestId });
	}
	if (body.stream === true || (typeof body.partial_images === "number" && body.partial_images > 0)) {
		return rejectBody(requestId, "image_jobs_stream_unsupported",
			"Image jobs do not stream. Remove `stream` and `partial_images`, or use POST /v1/images/generations.");
	}

	// The same admission as the synchronous route.
	const admissionReq = new Request(req.url.replace(/\/v1\/images\/jobs\/?$/, "/v1/images/generations"), {
		method: "POST",
		headers: req.headers,
		body: text,
	});
	inheritRequestId(req, admissionReq);
	const timer = new Timer();
	const timing: PipelineTiming = { timer, internal: { adapterMarked: false } };
	timer.mark("before_start");
	const pre = await beforeRequest(admissionReq, "images.generations", timer, ImagesGenerationSchema);
	timer.end("before_start");
	if (!pre.ok) {
		return handleError({
			stage: "before",
			res: (pre as { ok: false; response: Response }).response,
			endpoint: "images.generations",
			timingHeader: timer.serverTiming(),
			auditFailure,
			req: admissionReq,
		});
	}
	const ctx = pre.ctx;
	// A job settles when the provider finishes, not in this request: it holds no spend or concurrency.
	const concurrency = createConcurrencyLeases();
	ctx.rateLimitConcurrency = concurrency;
	try {
		if (ctx.zeroDataRetention === true || ctx.neverStoreContent === true) {
			return rejectBody(ctx.requestId, "image_jobs_zero_data_retention_unsupported",
				"Image jobs are in Beta and are not available with zero data retention, because the job's result is kept until it is read. Use POST /v1/images/generations.");
		}
		ctx.imageJob = true;
		const ir = decodeNonTextRequest("images.generations", ctx.body);
		(ir as { rawRequest?: unknown }).rawRequest = ctx.rawBody;
		const exec = await doRequestWithIR(ctx, ir, timing);
		if (exec instanceof Response) {
			ctx.timing = timer.snapshot();
			return await handleError({
				stage: "execute",
				res: exec,
				endpoint: "images.generations",
				ctx,
				timingHeader: timer.header() || undefined,
				auditFailure,
				req: admissionReq,
			});
		}
		const result = exec.result;
		const nativeId = (result.ir as IRImageGenerationResponse | undefined)?.nativeId;
		if (!nativeId) {
			return err("upstream_error", { reason: "image_job_submit_failed", request_id: ctx.requestId });
		}
		const candidate = ctx.providers.find((entry) => entry.providerId === result.provider);
		const jobId = newImageJobId();
		const createdAt = Date.now();
		const meta: ImageJobMeta = {
			status: "queued",
			model: ctx.model ?? null,
			provider: result.provider,
			providerModelSlug: result.providerModelSlug ?? candidate?.providerModelSlug ?? null,
			apiModelId: result.apiModelId ?? candidate?.apiModelId ?? null,
			capability: ctx.capability,
			internalRoute: candidate?.accessScope === "internal",
			keySource: result.keySource === "byok" ? "byok" : "gateway",
			byokKeyId: result.byokKeyId ?? null,
			apiKeyId: ctx.keyId ?? null,
			pricingRequest: pricingRequestFrom(ctx.body),
			createdAt,
		};
		await createImageJob({
			workspaceId: ctx.workspaceId,
			jobId,
			requestId: ctx.requestId,
			appId: ctx.meta.appId ?? null,
			nativeId,
			meta,
		});
		const origin = new URL(req.url).origin;
		return json({
			id: jobId,
			object: "image.job",
			status: "queued",
			model: meta.model,
			created_at: Math.floor(createdAt / 1000),
			polling_url: imageJobPollingUrl(origin, jobId),
		}, 202, { "Cache-Control": "no-store", Location: imageJobPollingUrl(origin, jobId) });
	} finally {
		releaseSpend(ctx.spendAdmission);
		releaseConcurrencyLeases(concurrency);
	}
}

export async function getImageJobStatus(req: Request, jobIdRaw: string): Promise<Response> {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	const { requestId, workspaceId } = auth.value;
	const jobId = decodeURIComponent(jobIdRaw);
	const record = isImageJobId(jobId) ? await getImageJob(workspaceId, jobId, { fresh: true }) : null;
	if (!record) {
		return err("not_found", { reason: "image_job_not_found", request_id: requestId });
	}
	const meta = await reconcileImageJob(record);
	return json(imageJobBody(new URL(req.url).origin, jobId, meta), 200, { "Cache-Control": "no-store" });
}

export const imagesJobsRoutes = new Hono<Env>();

imagesJobsRoutes.post("/", withRuntime((req) => submitImageJob(req)));
imagesJobsRoutes.get("/:id", withRuntime((req, c) => getImageJobStatus(req, c?.req.param("id") ?? "")));
