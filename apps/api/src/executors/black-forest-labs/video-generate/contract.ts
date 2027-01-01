// Purpose: Map a Phaseo video request to BFL's FLUX 3 video body.
// Why: BFL's API rejects unknown fields, and price depends on mode, resolution and draft.
// How: Validate against the documented values (docs.bfl.ml FLUX 3 video reference,
//      checked 2026-11-05), then build the body and the pricing inputs together.
import type { IRVideoGenerationRequest } from "@core/ir";

export const UPSCALE_V2 = "flux-tools/video-upscale-v2";

export function mapBflUpscale(ir: IRVideoGenerationRequest) {
	const options = ir.providerParams ?? {};
	if (Object.keys(options).some(key => !["upscale_factor", "creativity", "safety_tolerance"].includes(key))) throw new Error("Unsupported upscale option.");
	const refs = ir.inputReferences ?? [];
	const input = refs[0]?.url ?? ir.inputVideo;
	if (refs.length > 1 || refs.some(ref => ref.type !== "video") || typeof input !== "string" || !/^https:\/\//i.test(input) || ir.inputImage || ir.lastFrame || ir.inputReference) {
		throw new Error("Provide one HTTPS source video.");
	}
	if ([ir.seconds, ir.duration, ir.durationSeconds, ir.size, ir.resolution, ir.aspectRatio, ir.ratio,
		ir.quality, ir.seed, ir.negativePrompt, ir.fps, ir.frameRate, ir.generateAudio, ir.cameraFixed, ir.enhancePrompt, ir.compressionQuality, ir.personGeneration, ir.resizeMode].some(value => value != null)
		|| (ir.sampleCount ?? ir.numberOfVideos ?? 1) !== 1) throw new Error("Upscaling preserves source timing and aspect ratio. Use upscale_factor to control size.");
	const { creativity = 1, upscale_factor = 2, safety_tolerance } = options;
	if (creativity !== 0 && creativity !== 1) throw new Error("creativity must be 0 or 1.");
	if (!Number.isFinite(upscale_factor) || upscale_factor < 1 || upscale_factor > (creativity ? 5 : 3)) throw new Error("upscale_factor must be 1-3 for precise or 1-5 for creative mode.");
	if (safety_tolerance !== undefined && (!Number.isInteger(safety_tolerance) || safety_tolerance < 0 || safety_tolerance > 6)) throw new Error("Invalid safety_tolerance.");
	// Remote dimensions and duration are unknown until BFL processes the clip.
	// Hold the documented maximum (13.75 MP x 60 s) and settle only BFL's reported credits.
	return { seconds: 60, resolution: "auto", mode: "upscale", draft: false,
		creditCeiling: 13.75 * 60 * (creativity ? 5 : 3.5),
		body: { input_video: input, prompt: ir.prompt ?? "", creativity, upscale_factor, safety_tolerance } };
}

const RESOLUTIONS = ["hd", "fhd", "qhd", "uhd"];
const ASPECT_RATIOS = ["auto", "21:9", "2:1", "16:9", "4:3", "1:1", "3:4", "9:16", "9:21"];

export function mapBflVideo(ir: IRVideoGenerationRequest, slug = ir.model.replace(/^black-forest-labs\//, "")) {
	const options = ir.providerParams ?? {};
	if (Object.keys(options).some((key) => !["mode", "draft", "safety_tolerance", "version"].includes(key))) throw new Error("Unsupported FLUX 3 provider option.");
	if (ir.seed != null || ir.negativePrompt != null || ir.cameraFixed != null || ir.enhancePrompt != null) throw new Error("FLUX 3 does not support seed, negative prompt, camera fixed, or prompt enhancement controls.");
	if ((ir.sampleCount ?? ir.numberOfVideos ?? 1) !== 1) throw new Error("FLUX 3 accepts one output per request.");
	if ((ir.frameRate ?? ir.fps ?? 24) !== 24) throw new Error("FLUX 3 supports 24 fps.");
	if (slug === "flux-3.1-video") return mapFlux31Video(ir);
	const refs = ir.inputReferences ?? [];
	if (refs.some((ref) => ref.type !== "image" && ref.type !== "video")) throw new Error("FLUX 3 accepts image keyframes or a source video.");
	const media = (ref: (typeof refs)[number]): string => {
		if (ref.url) return ref.url;
		if (ref.data && ref.mimeType) return `data:${ref.mimeType};base64,${ref.data}`;
		throw new Error("FLUX 3 references need a URL or inline data with a MIME type.");
	};
	const images = refs.filter((ref) => ref.type === "image").map(media);
	const videos = refs.filter((ref) => ref.type === "video").map(media);
	for (const value of [ir.inputReference, ir.inputImage, ir.input?.image, ir.lastFrame, ir.input?.lastFrame]) {
		if (typeof value === "string" && !images.includes(value)) images.push(value);
	}
	for (const value of [ir.inputVideo, ir.input?.video]) {
		if (typeof value === "string" && !videos.includes(value)) videos.push(value);
	}
	if (images.length > 10 || videos.length > 1 || (images.length && videos.length)) throw new Error("FLUX 3 accepts up to ten keyframes or one source video, separately.");
	const mode = videos.length ? "v2v" : images.length ? "i2v" : "t2v";
	if (options.mode != null && options.mode !== mode) throw new Error("FLUX 3 mode must match the supplied media; draft enhancement requires a separate contract.");
	const seconds = Number(ir.durationSeconds ?? ir.duration ?? ir.seconds ?? 5);
	if (!Number.isInteger(seconds) || seconds < 5 || seconds > (mode === "v2v" ? 15 : 20)) throw new Error("FLUX 3 requires 5–20 whole seconds, or 5–15 for continuation.");
	// fhd, qhd and uhd are the hd generation finished by BFL's upsampler; each is priced separately.
	const resolution = ir.resolution ?? ir.size ?? "hd";
	if (!RESOLUTIONS.includes(resolution)) throw new Error("FLUX 3 resolution must be hd, fhd, qhd, or uhd.");
	const draft = options.draft ?? false;
	if (typeof draft !== "boolean" || (draft && resolution !== "hd")) throw new Error("FLUX 3 drafts require hd resolution and a boolean draft option.");
	const ratio = ir.aspectRatio ?? ir.ratio ?? "auto";
	if (!ASPECT_RATIOS.includes(ratio)) throw new Error("Unsupported FLUX 3 aspect ratio.");
	if (options.version != null && options.version !== "latest") throw new Error("FLUX 3 currently supports version latest.");
	// BFL documents 0-7; levels above the account's approved maximum come back as a 422.
	if (options.safety_tolerance != null && (!Number.isInteger(options.safety_tolerance) || options.safety_tolerance < 0 || options.safety_tolerance > 7)) throw new Error("FLUX 3 safety_tolerance must be an integer from 0 to 7.");
	return { seconds, resolution, mode, draft, body: { ...options, mode, prompt: ir.prompt, duration: seconds, resolution, aspect_ratio: ratio, draft,
		generate_audio: ir.generateAudio ?? true, ...(images.length ? { keyframes: images.length === 1 ? images[0] : images } : {}), ...(videos.length ? { start_video: videos[0] } : {}) } };
}

// FLUX 3.1 uses mode for render effort. Keep reference pricing in the
// journaled mode key so reservation and reconciliation select the same rate.
function mapFlux31Video(ir: IRVideoGenerationRequest) {
	const options = ir.providerParams ?? {};
	const effort: string = options.mode ?? "quality";
	if (effort !== "fast" && effort !== "quality") throw new Error("FLUX 3.1 mode must be fast or quality.");
	if (options.draft != null || ir.generateAudio === false || ir.lastFrame || ir.input?.lastFrame) {
		throw new Error("FLUX 3.1 does not support drafts, silent generation or last frames.");
	}
	if (options.version != null && options.version !== "latest") throw new Error("Unsupported FLUX 3.1 version.");
	const safety = options.safety_tolerance;
	if (safety != null && (!Number.isInteger(safety) || safety < 0 || safety > 6)) throw new Error("FLUX 3.1 safety_tolerance must be an integer from 0 to 6.");
	const seconds = Number(ir.durationSeconds ?? ir.duration ?? ir.seconds ?? 5);
	if (!Number.isInteger(seconds) || seconds < 5 || seconds > 20) throw new Error("FLUX 3.1 requires 5 to 20 whole seconds.");
	const resolution = ir.resolution ?? ir.size ?? "hd";
	const ratio = ir.aspectRatio ?? ir.ratio ?? "auto";
	if (!RESOLUTIONS.includes(resolution) || !ASPECT_RATIOS.includes(ratio)) throw new Error("Unsupported FLUX 3.1 resolution or aspect ratio.");

	const refs = ir.inputReferences ?? [];
	const frames = refs.filter(ref => ref.role === "first_frame");
	const input = ir.inputReference ?? ir.inputImage ?? ir.input?.image ?? frames[0]?.url;
	const frame = input && typeof input === "object" && "image_url" in input ? input.image_url : input;
	if (frames.length > 1 || frames.some(ref => ref.type !== "image" || !ref.url || ref.url !== frame)) throw new Error("Provide one FLUX 3.1 start image.");
	if (input != null && (typeof frame !== "string" || !frame.trim())) throw new Error("Provide a start image URL or base64 string.");
	const references = refs.filter(ref => ref.role !== "first_frame").map(ref => {
		if (ref.role === "last_frame" || ref.role === "mask" || ref.type === "mask") throw new Error("Unsupported FLUX 3.1 reference.");
		if (ref.url && /^https?:\/\//i.test(ref.url)) return { type: ref.type, url: ref.url };
		if (ref.data || ref.url?.startsWith("data:")) return { type: ref.type, base64: ref.data ?? ref.url };
		throw new Error("Provide an HTTP URL or inline media for each FLUX 3.1 reference.");
	});
	if (!refs.some(ref => ref.type === "video") && (ir.inputVideo || ir.input?.video)) throw new Error("Pass source videos through input_references.");
	if (references.length > 8 || (frame && references.length)) throw new Error("Use a start frame or up to eight references, separately.");
	const mode = references.length ? effort + "_reference" : effort;
	return { seconds, resolution, mode, draft: false, body: {
		prompt: ir.prompt, duration: seconds, resolution, aspect_ratio: ratio, mode: effort,
		...(frame ? { start_frame: frame } : {}),
		...(references.length ? { references } : {}),
		...(safety != null ? { safety_tolerance: safety } : {}),
	} };
}
