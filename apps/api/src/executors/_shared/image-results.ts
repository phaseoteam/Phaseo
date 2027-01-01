import type { IRImageGenerationRequest, IRImageGenerationResponse } from "@core/ir";
import type { ExecutorUpstreamTiming } from "@executors/types";
import { fetchPublicMedia } from "@core/public-media-fetch";

export function imageBytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	return btoa(binary);
}

export async function imageInputUrl(image: string | Blob): Promise<string> {
	if (typeof image === "string") return image;
	if (image.size > 10 * 1024 * 1024) throw new Error("Input image exceeds 10 MB.");
	return `data:${image.type || "image/png"};base64,${imageBytesToBase64(new Uint8Array(await image.arrayBuffer()))}`;
}

export function unsupportedImageOption(ir: IRImageGenerationRequest): string | undefined {
	for (const key of ["mask", "quality", "partialImages", "outputCompression", "background", "moderation", "inputFidelity", "style"] as const) {
		if (ir[key] !== undefined) return key;
	}
	if (ir.stream) return "stream";
	if (ir.outputFormat && ir.outputFormat !== "png") return "outputFormat";
	if (ir.responseFormat && !["url", "b64_json"].includes(ir.responseFormat)) return "responseFormat";
	return undefined;
}

// The image decoder keeps these controls on rawRequest, outside the common IR fields.
export function unsupportedTextToImageControl(ir: IRImageGenerationRequest): string | undefined {
	return ["width", "height", "resolution", "complexity", "frame_count", "frame_duration_ms", "svg",
		"prompt_optimizer", "negative_prompt", "steps", "num_inference_steps", "guidance", "guidance_scale",
		"prompt_extend", "prompt_upsampling", "disable_prompt_enhanced", "watermark", "safety_tolerance", "area",
		"styles", "image_style_references", "moodboards", "image_url"].find(key => ir.rawRequest?.[key] != null);
}

export async function imageResultData(urls: string[], responseFormat?: string, upstreamTiming?: ExecutorUpstreamTiming): Promise<IRImageGenerationResponse["data"]> {
	const data: IRImageGenerationResponse["data"] = [];
	for (const url of urls) {
		if (responseFormat === "b64_json") {
			const image = await fetchPublicMedia({ url, maxBytes: 20 * 1024 * 1024, upstreamTiming });
			data.push({ b64Json: imageBytesToBase64(image.bytes) });
		} else data.push({ url });
	}
	return data;
}
