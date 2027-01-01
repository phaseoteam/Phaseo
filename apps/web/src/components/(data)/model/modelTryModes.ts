import { modelCapability } from "@/lib/models/modelCapabilities";

export const modes = {
	"text.generate": ["text", "text", "responses", ""],
	"image.generate": ["imageGenerate", "image", "images/generations", "image"],
	"image.edit": ["edit", "image-edit", "images/edits", "image"],
	"video.generate": ["video", "video", "videos", "video"],
	"audio.speech": ["speech", "audio", "audio/speech", "speech"],
	"audio.transcription": ["transcribe", "audio", "audio/transcriptions", "speech-to-text"],
	"audio.translations": ["translate", "audio", "audio/translations", null],
	"music.generate": ["music", "audio", "music/generations", "music"],
	"audio.realtime": ["realtime", "realtime", "realtime/sessions", "realtime"],
	"text.embed": ["embeddings", "embeddings", "embeddings", "embeddings"],
	"text.rerank": ["rerank", "rerank", "rerank", "rerank"],
	"decisions.make": ["decisions", "decisions", "decisions", "decisions"],
	"text.moderate": ["moderation", "moderation", "moderations", "moderation"],
	ocr: ["ocr", "ocr", "ocr", "ocr"],
	parse: ["parse", "parse", "parse", null],
	"extraction.extract": ["extract", "extractions", "extractions", null],
	batch: ["batch", "batches", "batches", null],
} as const;

export type Mode = keyof typeof modes;
export type TryOption = { mode: Mode; model: string };

export function tryOptions(providers: readonly { endpoint: string; model_id: string }[], preferred: string): TryOption[] {
	const available = new Map<Mode, string>();
	for (const provider of providers) {
		const capability = modelCapability(provider.endpoint === "audio.music" ? "music.generate" : provider.endpoint);
		const mode = capability === "rerank.create" ? "text.rerank" : capability as Mode;
		if (mode === "batch" || !Object.hasOwn(modes, mode)) continue;
		if (!available.has(mode) || provider.model_id === preferred) available.set(mode, provider.model_id || preferred);
	}
	return (Object.keys(modes) as Mode[]).flatMap(mode => {
		const model = available.get(mode);
		return model ? [{ mode, model }] : [];
	});
}
