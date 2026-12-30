import { BodyLimitExceededError, readStreamBytesWithLimit } from "@core/bounded-stream";
import { qwenImage35Size } from "@core/image-request-options";
import type { IRImageGenerationRequest, IRImageGenerationResponse } from "@core/ir";
import { imageBytesToBase64, imageInputUrl, unsupportedImageOption } from "@executors/_shared/image-results";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import type { ExecutorResult, ProviderExecutor } from "@executors/types";
import { openAICompatUrl, resolveOpenAICompatKey } from "@providers/openai-compatible/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

// Venice lists generation and editing separately in /models?type=image and ?type=inpaint.
const ratios = new Set(["1:1", "3:2", "16:9", "21:9", "9:16", "2:3", "3:4", "4:5"]);

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRImageGenerationRequest;
	const edit = args.endpoint === "images.edits" || args.capability === "image.edit";
	const model = args.providerModelSlug;
	const fail = (status: number, message: string): ExecutorResult => ({
		kind: "completed", upstream: Response.json({ error: { message } }, { status }),
		bill: { cost_cents: 0, currency: "USD" },
	});
	if (model !== (edit ? "qwen-image-3-5-edit" : "qwen-image-3-5")) return fail(400, "Unsupported Venice image model.");
	const unsupported = unsupportedImageOption({ ...ir, background: undefined });
	if (unsupported) return fail(400, `Venice images do not support ${unsupported}.`);
	if (ir.responseFormat === "url") return fail(400, "Venice images require b64_json.");
	if (ir.n !== undefined && ir.n !== 1) return fail(400, "Venice returns one image per request.");
	if (ir.prompt.length > 10000) return fail(400, "Venice accepts prompts up to 10000 characters.");
	const raw = ir.rawRequest ?? {};
	if (raw.seed !== undefined) {
		if (edit) return fail(400, "Venice image edits do not support seed.");
		if (!Number.isInteger(raw.seed) || Math.abs(raw.seed) > 999999999) return fail(400, "Venice seed must be an integer from -999999999 to 999999999.");
	}
	const size = qwenImage35Size(ir.size ?? raw.resolution);
	if (raw.resolution && qwenImage35Size(raw.resolution)?.resolution !== size?.resolution) return fail(400, "size and resolution disagree.");
	if (!size || !["1024x1024", "2048x2048"].includes(size.pixels) || raw.width != null || raw.height != null) {
		return fail(400, "Use 1K or 2K and an optional aspect_ratio for Venice.");
	}
	if (raw.aspect_ratio !== undefined && !(edit && raw.aspect_ratio === "auto") && !ratios.has(raw.aspect_ratio)) return fail(400, "Unsupported Venice aspect ratio.");
	const inputs = ir.image === undefined ? [] : Array.isArray(ir.image) ? ir.image : [ir.image];
	if (edit && (!inputs.length || inputs.length > 10)) return fail(400, "Venice editing requires 1 to 10 images.");
	if (!edit && inputs.length) return fail(400, "Input images require images.edits.");
	let images: string[];
	try {
		images = await Promise.all(inputs.map(async input =>
			(await imageInputUrl(input)).replace(/^data:image\/[^;]+;base64,/i, "")));
	} catch (error) {
		return fail(400, (error as Error).message);
	}
	const action = !edit ? "generate" : images.length === 1 ? "edit" : "multi-edit";
	const body = {
		prompt: ir.prompt, resolution: size.resolution.toUpperCase(), aspect_ratio: raw.aspect_ratio,
		...(ir.background && ir.background !== "auto" ? { transparent_background: ir.background === "transparent" } : {}),
		...(!edit ? { model, format: "png", return_binary: true, seed: raw.seed }
			: images.length === 1 ? { model, image: images[0], output_format: "png" }
			: { modelId: model, images, output_format: "png" }),
	};
	const key = resolveOpenAICompatKey({ ...args, forceGatewayKey: args.meta.forceGatewayKey });
	const upstream = await fetchUpstream(args, openAICompatUrl(args.providerId, `/image/${action}`), {
		method: "POST", body: JSON.stringify(body),
		headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json", ...upstreamTestHeaders(args.meta) },
	});
	const keyInfo = { keySource: key.source, byokKeyId: key.byokId };
	if (!upstream.ok) return { kind: "completed", upstream, ...keyInfo, bill: { cost_cents: 0, currency: "USD" } };
	if (upstream.headers.get("content-type")?.split(";")[0] !== "image/png") return fail(502, "Venice did not return a PNG.");
	let bytes: Uint8Array;
	try {
		bytes = await readStreamBytesWithLimit(upstream.body, 20 * 1024 * 1024);
	} catch (error) {
		if (error instanceof BodyLimitExceededError) return fail(502, "Venice image exceeds 20 MB.");
		throw error;
	}
	if (!bytes.length) return fail(502, "Venice returned an empty image.");
	const usage = { ...(edit ? { input_image: images.length } : {}), output_image: 1, requests: 1 };
	const response: IRImageGenerationResponse = {
		id: args.requestId, created: Math.floor(Date.now() / 1000), model, provider: args.providerId,
		outputFormat: "png", data: [{ b64Json: imageBytesToBase64(bytes) }],
		usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, ...usage },
	};
	return {
		kind: "completed", upstream, ir: response, ...keyInfo,
		bill: { cost_cents: 0, currency: "USD", usage, finish_reason: "stop" },
		mappedRequest: args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest ? JSON.stringify(body) : undefined,
	};
};
