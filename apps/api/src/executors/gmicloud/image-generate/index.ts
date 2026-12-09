import type { IRImageGenerationRequest, IRImageGenerationResponse } from "@core/ir";
import type {
	ExecutorCompletedResult,
	ExecutorExecuteArgs,
	ExecutorResult,
	ImageJobExecutor,
	ImageJobPollResult,
	ProviderExecutor,
} from "@executors/types";
import { imageInputUrl, unsupportedImageOption } from "@executors/_shared/image-results";
import {
	executeGmiQueueRequest,
	fetchGmiQueueRequest,
	gmiGatewayKey,
	gmiQueueState,
	queueKeyMeta,
	submitGmiQueueRequest,
} from "../request-queue";

const MODEL = "hy-image-v3.5-preview";

function errorResult(args: ExecutorExecuteArgs, upstream: Response, mappedRequest?: string): ExecutorCompletedResult {
	const key = queueKeyMeta(args);
	return { kind: "completed", ir: undefined, upstream, bill: { cost_cents: 0, currency: "USD" }, keySource: key.source, byokKeyId: key.byokId, mappedRequest };
}

function validationError(args: ExecutorExecuteArgs, reason: string): ExecutorResult {
	return {
		...errorResult(args, new Response(JSON.stringify({ error: "validation_error", reason }), { status: 400, headers: { "Content-Type": "application/json" } })),
		terminal: true,
		localClientError: true,
	};
}

type PreparedRequest = { payload: Record<string, unknown>; size: string; mappedRequest?: string };

/** Validates the request and builds GMI's queue payload. Shared by the synchronous call and jobs. */
async function prepareRequest(args: ExecutorExecuteArgs): Promise<PreparedRequest | ExecutorResult> {
	const ir = args.ir as IRImageGenerationRequest;
	if (args.providerModelSlug !== MODEL) return validationError(args, "unsupported_gmicloud_image_model");
	if (!ir.prompt?.trim()) return validationError(args, "prompt_required");
	if (ir.n != null && ir.n !== 1) return validationError(args, "gmicloud_image_requires_n_1");
	if (unsupportedImageOption(ir) || ir.responseFormat === "b64_json") return validationError(args, "unsupported_gmicloud_image_option");
	const images = ir.image == null ? [] : Array.isArray(ir.image) ? ir.image : [ir.image];
	if (images.length > 5 || images.some((image) => typeof image !== "string" && !(image instanceof Blob))) {
		return validationError(args, "gmicloud_image_requires_up_to_five_images");
	}
	if (images.some((image) => image instanceof Blob && image.size > 10 * 1024 * 1024)) return validationError(args, "gmicloud_image_upload_exceeds_10mb");
	if (images.reduce((total, image) => total + (image instanceof Blob ? image.size : 0), 0) > 20 * 1024 * 1024) return validationError(args, "gmicloud_image_uploads_exceed_20mb");
	if (args.capability === "image.edit" && images.length === 0) return validationError(args, "image_required_for_edit");
	const imageInputs = await Promise.all(images.map((image) => imageInputUrl(image)));
	if (imageInputs.some((image) => !/^https:\/\//i.test(image) && !/^data:image\/(?:png|jpeg|webp);base64,/i.test(image))) {
		return validationError(args, "gmicloud_image_requires_https_or_image_upload");
	}
	const size = ir.size ?? "1024x1024";
	const dimensions = /^(\d+)x(\d+)$/i.exec(size);
	if (!dimensions || Number(dimensions[1]) < 256 || Number(dimensions[2]) < 256 || Number(dimensions[1]) > 2048 || Number(dimensions[2]) > 2048 || Number(dimensions[1]) * Number(dimensions[2]) > 4194304) {
		return validationError(args, "gmicloud_image_size_exceeds_2k");
	}
	const pixels = Number(dimensions[1]) * Number(dimensions[2]);
	const generateMaxPixels = pixels <= 1048576 ? 1048576 : pixels <= 2359296 ? 2359296 : 4194304;
	const payload = { prompt: ir.prompt, size, generate_max_pixels: generateMaxPixels, ...(imageInputs.length ? { image: imageInputs } : {}) };
	const mappedRequest = args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest
		? JSON.stringify({ model: MODEL, payload })
		: undefined;
	return { payload, size, mappedRequest };
}

function isPrepared(value: PreparedRequest | ExecutorResult): value is PreparedRequest {
	return "payload" in value;
}

function outputUrl(json: any): string | undefined {
	const outcome = json?.outcome ?? json?.result ?? json?.data ?? {};
	const candidate = outcome.image_url ?? outcome.imageUrl ?? outcome.image_urls?.[0] ?? outcome.url ?? outcome.media_urls?.[0]?.url ?? outcome.media_urls?.[0] ?? outcome.images?.[0]?.url;
	return typeof candidate === "string" && /^https:\/\//i.test(candidate) ? candidate : undefined;
}

const IMAGE_USAGE = { inputTokens: 0, outputTokens: 0, totalTokens: 0, requests: 1, output_image: 1 };

export async function execute(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	const ir = args.ir as IRImageGenerationRequest;
	const prepared = await prepareRequest(args);
	if (!isPrepared(prepared)) return prepared;
	const { payload, size, mappedRequest } = prepared;
	const result = await executeGmiQueueRequest(args, MODEL, payload);
	if (!result.response.ok) return { ...errorResult(args, result.response, mappedRequest), terminal: result.accepted };
	const candidate = outputUrl(result.json);
	if (!candidate) {
		return { ...errorResult(args, new Response(JSON.stringify({ error: "gmicloud_image_output_missing", request_id: result.requestId }), { status: 502, headers: { "Content-Type": "application/json" } }), mappedRequest), terminal: true };
	}
	const usage = { ...IMAGE_USAGE };
	const response: IRImageGenerationResponse = {
		id: args.requestId, nativeId: result.requestId, created: Math.floor(Date.now() / 1000),
		model: ir.model, provider: args.providerId, size, data: [{ url: candidate, b64Json: null, revisedPrompt: null }], usage, rawResponse: result.json,
	};
	const key = queueKeyMeta(args);
	return { kind: "completed", ir: response, upstream: result.response, bill: { cost_cents: 0, currency: "USD", usage, upstream_id: result.requestId }, keySource: key.source, byokKeyId: key.byokId, mappedRequest, rawResponse: result.json };
}

/** Image jobs: submits to GMI's request queue and returns its request id without waiting. */
export async function submitImageJob(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	const ir = args.ir as IRImageGenerationRequest;
	const prepared = await prepareRequest(args);
	if (!isPrepared(prepared)) return prepared;
	const { payload, size, mappedRequest } = prepared;
	const submitted = await submitGmiQueueRequest(args, MODEL, payload);
	// Not accepted: safe to try another route. Accepted without an id: the outcome is unknown.
	if (!submitted.response.ok || !submitted.requestId) {
		return { ...errorResult(args, submitted.response, mappedRequest), terminal: submitted.accepted };
	}
	const response: IRImageGenerationResponse = {
		id: args.requestId, nativeId: submitted.requestId, created: Math.floor(Date.now() / 1000),
		model: ir.model, provider: args.providerId, size, data: [],
	};
	const key = queueKeyMeta(args);
	return {
		kind: "completed", ir: response, upstream: submitted.response,
		bill: { cost_cents: 0, currency: "USD", upstream_id: submitted.requestId },
		keySource: key.source, byokKeyId: key.byokId, mappedRequest,
	};
}

/** Image jobs: one status read of a GMI queue request. */
export async function pollImageJob(args: { nativeId: string; key: string; fetchImpl?: typeof fetch }): Promise<ImageJobPollResult> {
	const { response, json } = await fetchGmiQueueRequest(args.key, args.nativeId, args.fetchImpl);
	if (!response.ok) {
		// The job is unknown to GMI (expired or never existed): nothing more will happen.
		if (response.status === 404) return { status: "failed", error: { code: "provider_job_not_found", message: "The provider no longer has this job." } };
		throw new Error(`gmicloud_image_job_status_${response.status}`);
	}
	const status = gmiQueueState(json);
	if (status === "failed") return { status, error: { code: "provider_job_failed", message: "The provider could not generate the image." } };
	if (status !== "completed") return { status };
	const url = outputUrl(json);
	if (!url) return { status: "failed", error: { code: "provider_output_missing", message: "The provider finished the job without an image." } };
	return { status, data: [{ url, b64Json: null, revisedPrompt: null }], usage: { ...IMAGE_USAGE } };
}

export const executor: ProviderExecutor = execute;

export const imageJobExecutor: ImageJobExecutor = {
	models: [MODEL],
	submit: submitImageJob,
	poll: pollImageJob,
	gatewayKey: gmiGatewayKey,
};
