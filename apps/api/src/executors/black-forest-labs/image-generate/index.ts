// Purpose: Executor for black-forest-labs / image-generate.
// Why: Maps OpenAI-style image generation requests onto Black Forest Labs async image APIs.
// How: Submits generation jobs, polls for completion, and normalizes results to IR.

import type { IRImageGenerationRequest, IRImageGenerationResponse } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import type { ExecutorUpstreamTiming } from "@executors/types";
import type { ProviderExecutor } from "../../types";
import { getBindings } from "@/runtime/env";
import { resolveProviderKey } from "@providers/keys";
import { trustedBflPollingUrl } from "@providers/black-forest-labs/video";

const DEFAULT_BASE_URL = "https://api.bfl.ai";
const DEFAULT_POLL_INTERVAL_MS = 1200;
const DEFAULT_POLL_TIMEOUT_MS = 120000;
const TERMINAL_FAILURE_STATUSES = new Set([
	"request moderated",
	"content moderated",
	"error",
	"failed",
	"task not found",
]);

function normalizeModelSlug(value?: string | null): string {
	const raw = String(value ?? "").trim();
	if (!raw) return "";
	let slug = raw;
	if (slug.includes(":")) slug = slug.split(":").pop() ?? slug;
	if (slug.includes("/")) slug = slug.split("/").pop() ?? slug;
	return slug.replace(/-\d{4}-\d{2}-\d{2}$/i, "");
}

function normalizeBaseUrl(baseUrl?: string): string {
	const base = String(baseUrl ?? "").trim().replace(/\/+$/, "");
	return base || DEFAULT_BASE_URL;
}

function buildSubmitUrl(baseUrl: string, modelSlug: string): string {
	const base = normalizeBaseUrl(baseUrl);
	const slug = modelSlug.replace(/^\/+/, "");
	try {
		const parsed = new URL(base);
		const basePath = parsed.pathname.replace(/\/+$/, "");
		if (basePath === "/v1" || basePath.endsWith("/v1")) {
			return `${base}/${slug}`;
		}
	} catch {
		// Fallback to best-effort string concatenation.
	}
	return `${base}/v1/${slug}`;
}

function parseSizeToWidthHeight(size?: string | null): { width: number; height: number } | null {
	const value = String(size ?? "").trim();
	if (!value) return null;
	const match = value.match(/^(\d{2,5})x(\d{2,5})$/i);
	if (!match) return null;
	const width = Number(match[1]);
	const height = Number(match[2]);
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
	return { width, height };
}

function createGatewayErrorResponse(status: number, code: string, message: string, extra?: Record<string, unknown>): Response {
	return new Response(
		JSON.stringify({
			error: code,
			message,
			...(extra ?? {}),
		}),
		{
			status,
			headers: { "Content-Type": "application/json" },
		},
	);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const chunk = bytes.subarray(i, i + chunkSize);
		binary += String.fromCharCode(...chunk);
	}
	return btoa(binary);
}

function normalizeStatus(value: unknown): string {
	return String(value ?? "").trim().toLowerCase();
}

function extractCreditsCost(value: any): number | undefined {
	const candidates = [
		value?.cost,
		value?.credits,
		value?.result?.cost,
		value?.result?.credits,
		value?.usage?.cost,
		value?.usage?.credits,
	];
	for (const candidate of candidates) {
		if (candidate == null) continue;
		const num = Number(candidate);
		if (Number.isFinite(num) && num >= 0) return num;
	}
	return undefined;
}

function buildBflPayload(ir: IRImageGenerationRequest, modelSlug: string): Record<string, unknown> {
	const raw = (ir.rawRequest ?? {}) as Record<string, unknown>;
	const payload: Record<string, unknown> = {
		prompt: ir.prompt,
	};

	const fromSize = parseSizeToWidthHeight(ir.size);
	if (fromSize) {
		if (modelSlug.includes("kontext") || modelSlug.includes("ultra")) {
			payload.aspect_ratio = `${fromSize.width}:${fromSize.height}`;
		} else {
			payload.width = fromSize.width;
			payload.height = fromSize.height;
		}
	}

	// Keep room for BFL-native parameters when callers include them.
	const passthroughKeys = [
		"width",
		"height",
		"seed",
		"safety_tolerance",
		"prompt_upsampling",
		"output_format",
		"aspect_ratio",
		"steps",
		"guidance",
		"raw",
	];
	for (const key of passthroughKeys) {
		if (raw[key] !== undefined && raw[key] !== null) payload[key] = raw[key];
	}
	if (ir.outputFormat) payload.output_format = ir.outputFormat;

	const inputImages = Array.isArray(ir.image)
		? ir.image.filter((entry) => typeof entry === "string" && entry.trim().length > 0)
		: (typeof ir.image === "string" && ir.image.trim().length > 0 ? [ir.image] : []);

	if (modelSlug === "flux-3.1-image") {
		payload.mode = ir.quality === "fast" || ir.quality === "low" ? "fast" : "quality";
		if (raw.resolution != null) payload.resolution = raw.resolution;
		if (inputImages.length) payload.images = inputImages;
		if (ir.mask) payload.mask = ir.mask;
		return payload;
	}

	for (const [index, image] of inputImages.slice(0, 8).entries()) {
		payload[index === 0 ? "input_image" : `input_image_${index + 1}`] = image;
	}

	return payload;
}

async function submitBflJob(args: {
	submitUrl: string;
	payload: Record<string, unknown>;
	key: string;
	upstreamTiming?: ExecutorUpstreamTiming;
}): Promise<{ response: Response; json: any | null }> {
	const response = await (args.upstreamTiming?.fetch ?? fetch)(args.submitUrl, {
		method: "POST",
		headers: {
			accept: "application/json",
			"Content-Type": "application/json",
			"x-key": args.key,
		},
		body: JSON.stringify(args.payload),
	});
	const json = await response.clone().json().catch(() => null);
	return { response, json };
}

async function pollBflJob(args: {
	pollingUrl: string;
	key: string;
	timeoutMs: number;
	intervalMs: number;
	upstreamTiming?: ExecutorUpstreamTiming;
}): Promise<
	| { response: Response; json: any | null }
	| { pending: true; status: string; response?: Response; json?: any | null }
	| { terminal: true; status: string; json: any | null }
> {
	const deadline = Date.now() + args.timeoutMs;
	let lastStatus = "unknown";

	while (Date.now() <= deadline) {
		const pollInit: RequestInit = {
			method: "GET",
			redirect: "error",
			headers: {
				accept: "application/json",
				"x-key": args.key,
			},
		};
		const response = await (args.upstreamTiming
			? args.upstreamTiming.fetch(args.pollingUrl, pollInit, "poll")
			: fetch(args.pollingUrl, pollInit));
		const json = await response.clone().json().catch(() => null);
		if (!response.ok) {
			return { pending: true, status: normalizeStatus(json?.status) || lastStatus, response, json };
		}

		const status = normalizeStatus(json?.status);
		lastStatus = status || lastStatus;
		if (status === "ready") {
			return { response, json };
		}
		if (TERMINAL_FAILURE_STATUSES.has(status)) {
			return { terminal: true, status, json };
		}
		await sleep(args.intervalMs);
	}

	return { pending: true, status: lastStatus };
}

async function imageUrlToBase64(url: string, upstreamTiming?: ExecutorUpstreamTiming): Promise<{ base64: string; mimeType: string | null } | null> {
	if (!url || typeof url !== "string") return null;
	const response = await (upstreamTiming
		? upstreamTiming.fetch(url, undefined, "media")
		: fetch(url));
	if (!response.ok) return null;
	const mimeType = response.headers.get("content-type");
	const bytes = new Uint8Array(await response.arrayBuffer());
	return {
		base64: bytesToBase64(bytes),
		mimeType,
	};
}

export async function execute(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	let ir = args.ir as IRImageGenerationRequest;
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const keyInfo = resolveProviderKey(
		{ providerId: args.providerId, byokMeta: args.byokMeta, forceGatewayKey: args.meta.forceGatewayKey },
		() => bindings.BLACK_FOREST_LABS_API_KEY || bindings.BFL_API_KEY,
	);

	const requestedCount = Number.isFinite(ir.n) && (ir.n ?? 0) > 0 ? Math.min(Number(ir.n), 10) : 1;
	const modelSlug = normalizeModelSlug(args.providerModelSlug || ir.model);
	const flux31 = modelSlug === "flux-3.1-image";
	// Multipart edits retain the original string fields alongside the parsed request.
	if (flux31 && ir.rawRequest) {
		const raw = { ...ir.rawRequest };
		for (const key of ["width", "height"] as const) {
			const value = raw[key];
			if (typeof value === "string") raw[key] = value.trim() ? Number(value) : undefined;
		}
		ir = { ...ir, rawRequest: raw };
	}
	const inputLimit = flux31 ? (ir.mask ? 9 : 10) : modelSlug.includes("klein") ? 4 : modelSlug.includes("kontext") ? 1 : 8;
	const invalid = (message: string): ExecutorResult => ({ kind: "completed", ir: undefined,
		upstream: createGatewayErrorResponse(400, "invalid_request", message), bill: { cost_cents: 0, currency: "USD" }, keySource: keyInfo.source, byokKeyId: keyInfo.byokId });
	if (ir.n != null && ir.n !== 1) return invalid("Black Forest Labs supports one image per gateway request.");
	if (ir.stream || ir.partialImages != null || (!flux31 && ir.quality != null) || ir.style != null || ir.background != null || ir.moderation != null || ir.inputFidelity != null || ir.outputCompression != null) return invalid("Unsupported Black Forest Labs image control.");
	if (ir.size && !parseSizeToWidthHeight(ir.size)) return invalid("Black Forest Labs size must use WIDTHxHEIGHT.");
	if (ir.responseFormat && !["url", "b64_json"].includes(ir.responseFormat)) return invalid("Unsupported image response format.");
	if (ir.image instanceof Blob || (Array.isArray(ir.image) && ir.image.some((image) => typeof image !== "string"))) return invalid("Black Forest Labs requires image URLs or base64 strings.");
	const isImageEdit = args.capability === "image.edit" || args.endpoint === "images.edits";
	const hasInputImage = Array.isArray(ir.image)
		? ir.image.some((entry) => typeof entry === "string" && entry.trim().length > 0)
		: (typeof ir.image === "string" && ir.image.trim().length > 0);
	const inputImageCount = Array.isArray(ir.image) ? ir.image.length : (hasInputImage ? 1 : 0);
	if (hasInputImage && modelSlug.startsWith("flux-pro-1.1")) return invalid("FLUX1.1 image prompting is not enabled; use a Kontext or FLUX.2 model for image input.");

	if (isImageEdit && !hasInputImage) {
		return {
			kind: "completed",
			ir: undefined,
			upstream: createGatewayErrorResponse(
				400,
				"bfl_image_required",
				"Black Forest Labs images.edits requires at least one input image.",
			),
			bill: { cost_cents: 0, currency: "USD" },
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
		};
	}
	if (flux31) {
		const raw = ir.rawRequest ?? {};
		if (raw.resolution && !["1MP", "2MP", "4MP", "8MP", "12MP", "16MP", "1k", "2k", "4k", "hd", "fhd", "qhd", "uhd", "auto", "match_first_image"].includes(raw.resolution)) return invalid("Unsupported FLUX 3.1 image resolution.");
		if (raw.aspect_ratio && !["21:9", "2:1", "16:9", "3:2", "7:5", "4:3", "5:4", "1:1", "4:5", "3:4", "5:7", "2:3", "9:16", "1:2", "9:21", "auto", "match_first_image"].includes(raw.aspect_ratio)) return invalid("Unsupported FLUX 3.1 image aspect ratio.");
		if (!hasInputImage && [raw.resolution, raw.aspect_ratio].includes("match_first_image")) return invalid("Matching the first image requires an input image.");
		if (ir.quality && !["fast", "quality", "low", "high", "standard", "auto"].includes(ir.quality)) return invalid("Unsupported FLUX 3.1 quality.");
		if (ir.outputFormat && !["jpeg", "png"].includes(ir.outputFormat)) return invalid("FLUX 3.1 supports jpeg or png.");
		if (ir.mask && (!hasInputImage || typeof ir.mask !== "string")) return invalid("FLUX 3.1 masks require an image and a URL or base64 mask.");
		if (["seed", "steps", "guidance", "raw", "prompt_upsampling"].some(key => raw[key] != null)) return invalid("Unsupported FLUX 3.1 image control.");
		if (raw.safety_tolerance != null && (!Number.isInteger(raw.safety_tolerance) || raw.safety_tolerance < 0 || raw.safety_tolerance > 6)) return invalid("Invalid FLUX 3.1 safety tolerance.");
		const size = parseSizeToWidthHeight(ir.size);
		const width = raw.width ?? size?.width;
		const height = raw.height ?? size?.height;
		if (width != null || height != null) {
			if (raw.resolution || raw.aspect_ratio) return invalid("Use explicit dimensions or resolution and aspect ratio for FLUX 3.1.");
			if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height < 250000 || width * height > 16822272 || Math.max(width, height) > 8 * Math.min(width, height)) return invalid("Invalid FLUX 3.1 image dimensions.");
		}
	}
	if (!flux31 && isImageEdit && typeof ir.mask === "string" && ir.mask.trim().length > 0) {
		return {
			kind: "completed",
			ir: undefined,
			upstream: createGatewayErrorResponse(
				400,
				"bfl_mask_not_supported",
				"Black Forest Labs does not currently support OpenAI-style mask-based images.edits in this gateway.",
			),
			bill: { cost_cents: 0, currency: "USD" },
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
		};
	}
	if (inputImageCount > inputLimit) {
		return {
			kind: "completed",
			ir: undefined,
			upstream: createGatewayErrorResponse(400, "bfl_too_many_input_images", `This Black Forest Labs model accepts at most ${inputLimit} input images.`),
			bill: { cost_cents: 0, currency: "USD" },
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
		};
	}
	if (!modelSlug) {
		return {
			kind: "completed",
			ir: undefined,
			upstream: createGatewayErrorResponse(400, "invalid_model", "Black Forest Labs model slug is required."),
			bill: { cost_cents: 0, currency: "USD" },
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
		};
	}

	const baseUrl = normalizeBaseUrl(bindings.BLACK_FOREST_LABS_BASE_URL || bindings.BFL_BASE_URL);
	const submitUrl = buildSubmitUrl(baseUrl, modelSlug);
	const pollIntervalMs = Math.max(
		250,
		Number(bindings.BLACK_FOREST_LABS_POLL_INTERVAL_MS || bindings.BFL_POLL_INTERVAL_MS || DEFAULT_POLL_INTERVAL_MS),
	);
	const pollTimeoutMs = Math.max(
		5000,
		Number(bindings.BLACK_FOREST_LABS_POLL_TIMEOUT_MS || bindings.BFL_POLL_TIMEOUT_MS || DEFAULT_POLL_TIMEOUT_MS),
	);

	const payload = buildBflPayload(ir, modelSlug);
	const wantsB64 = String(ir.responseFormat ?? "url").toLowerCase() === "b64_json";
	const data: IRImageGenerationResponse["data"] = [];
	const taskIds: string[] = [];
	let lastUpstream: Response | null = null;
	const rawResponses: any[] = [];
	let totalCredits = 0;

	for (let index = 0; index < requestedCount; index++) {
		const submitted = await submitBflJob({
			submitUrl,
			payload,
			key: keyInfo.key,
			upstreamTiming: args.upstreamTiming,
		});
		lastUpstream = submitted.response;
		rawResponses.push({ submit: submitted.json });
		const submitCredits = extractCreditsCost(submitted.json);
		if (!submitted.response.ok) {
			return {
				kind: "completed",
				ir: undefined,
				upstream: submitted.response,
				bill: { cost_cents: 0, currency: "USD" },
				keySource: keyInfo.source,
				byokKeyId: keyInfo.byokId,
				mappedRequest: args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest
					? JSON.stringify(payload)
					: undefined,
				rawResponse: submitted.json,
			};
		}

		const taskId = String(submitted.json?.id ?? "").trim();
		if (taskId) taskIds.push(taskId);
		if (submitCredits === undefined) {
			return {
				kind: "completed",
				ir: undefined,
				upstream: createGatewayErrorResponse(502, "bfl_missing_cost", "Black Forest Labs omitted the submit-time credit usage required for settlement."),
				bill: { cost_cents: 0, currency: "USD" },
				keySource: keyInfo.source,
				byokKeyId: keyInfo.byokId,
			};
		}
		const acceptedResult = (status: string, poll?: unknown, currentCredits = submitCredits): ExecutorResult => {
			const billedCredits = totalCredits + currentCredits;
			const usage = {
				inputTokens: 0,
				outputTokens: 0,
				totalTokens: 0,
				requests: index + 1,
				output_image: index + 1,
				bfl_credits: Number(billedCredits.toFixed(6)),
			};
			const rawResponse = [...rawResponses];
			rawResponse[rawResponse.length - 1] = { submit: submitted.json, poll: poll ?? { status } };
			const pendingResponse: IRImageGenerationResponse = {
				id: args.requestId,
				nativeId: taskIds.length > 0 ? taskIds.join(",") : undefined,
				created: Math.floor(Date.now() / 1000),
				model: args.providerModelSlug || ir.model,
				provider: args.providerId,
				data,
				usage,
				rawResponse,
			};
			return {
				kind: "completed",
				ir: pendingResponse,
				upstream: new Response(JSON.stringify({ id: taskId || null, status }), {
					status: 202,
					headers: { "Content-Type": "application/json" },
				}),
				bill: { cost_cents: billedCredits, currency: "USD", usage, finish_reason: "pending" },
				keySource: keyInfo.source,
				byokKeyId: keyInfo.byokId,
				rawResponse,
			};
		};
		const pollingUrl = trustedBflPollingUrl(submitted.json?.polling_url);
		if (!pollingUrl) {
			return acceptedResult("polling_url_unavailable");
		}

		const polled = await pollBflJob({
			pollingUrl,
			key: keyInfo.key,
			timeoutMs: pollTimeoutMs,
			intervalMs: pollIntervalMs,
			upstreamTiming: args.upstreamTiming,
		});
		if ("pending" in polled) {
			return acceptedResult(polled.status, polled.json);
		}
		if ("terminal" in polled) {
			return acceptedResult(`terminal:${polled.status}`, polled.json);
		}
		lastUpstream = polled.response;
		rawResponses[rawResponses.length - 1].poll = polled.json;
		const credits = extractCreditsCost(polled.json) ?? submitCredits;
		const sampleUrl = String(polled.json?.result?.sample ?? "").trim();
		if (!sampleUrl) {
			return acceptedResult("result_unavailable", polled.json, credits);
		}
		totalCredits += credits;

		if (wantsB64) {
			const asBase64 = await imageUrlToBase64(sampleUrl, args.upstreamTiming);
			if (asBase64?.base64) {
				data.push({
					url: null,
					b64Json: asBase64.base64,
					revisedPrompt: null,
				});
				continue;
			}
		}

		data.push({
			url: sampleUrl,
			b64Json: null,
			revisedPrompt: null,
		});
	}

	const usage: any = {
		inputTokens: 0,
		outputTokens: 0,
		totalTokens: 0,
		requests: data.length || 1,
		output_image: data.length || 1,
	};
	if (totalCredits > 0) {
		usage.bfl_credits = Number(totalCredits.toFixed(6));
	}

	const irResponse: IRImageGenerationResponse = {
		id: args.requestId,
		nativeId: taskIds.length > 0 ? taskIds.join(",") : undefined,
		created: Math.floor(Date.now() / 1000),
		model: args.providerModelSlug || ir.model,
		provider: args.providerId,
		data,
		usage,
		rawResponse: rawResponses,
	};

	return {
		kind: "completed",
		ir: irResponse,
		upstream: lastUpstream ?? new Response(null, { status: 200 }),
		bill: {
			cost_cents: totalCredits > 0 ? Number(totalCredits.toFixed(6)) : 0,
			currency: "USD",
			usage,
			upstream_id:
				lastUpstream?.headers.get("x-request-id") ??
				lastUpstream?.headers.get("request-id") ??
				undefined,
			finish_reason: "stop",
		},
		keySource: keyInfo.source,
		byokKeyId: keyInfo.byokId,
		mappedRequest: args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest
			? JSON.stringify(payload)
			: undefined,
		rawResponse: rawResponses,
	};
}

export const executor: ProviderExecutor = execute;
