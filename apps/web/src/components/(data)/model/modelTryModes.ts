import { modelCapability } from "@/lib/models/modelCapabilities";

export const modes = {
	"text.generate": ["Text", "text", "responses", ""],
	"image.generate": ["Generate image", "image", "images/generations", "image"],
	"image.edit": ["Edit image", "image-edit", "images/edits", "image"],
	"video.generate": ["Video", "video", "videos", "video"],
	"audio.speech": ["Speech", "audio", "audio/speech", "speech"],
	"audio.transcription": ["Transcribe", "audio", "audio/transcriptions", "speech-to-text"],
	"audio.translations": ["Translate audio", "audio", "audio/translations", null],
	"music.generate": ["Music", "audio", "music/generations", "music"],
	"audio.realtime": ["Realtime voice", "realtime", "realtime/sessions", "realtime"],
	"text.embed": ["Embeddings", "embeddings", "embeddings", "embeddings"],
	"text.rerank": ["Rerank", "rerank", "rerank", "rerank"],
	"decisions.make": ["Decisions", "decisions", "decisions", "decisions"],
	"text.moderate": ["Moderation", "moderation", "moderations", "moderation"],
	ocr: ["Read image", "ocr", "ocr", "ocr"],
	parse: ["Parse document", "parse", "parse", null],
	"extraction.extract": ["Extract fields", "extractions", "extractions", null],
	batch: ["Batch", "batches", "batches", null],
} as const;

export type Mode = keyof typeof modes;
export type TryOption = { mode: Mode; model: string };

export function tryOptions(providers: readonly { endpoint: string; model_id: string }[], preferred: string): TryOption[] {
	const available = new Map<Mode, string>();
	for (const provider of providers) {
		const capability = modelCapability(provider.endpoint === "audio.music" ? "music.generate" : provider.endpoint);
		const mode = capability === "rerank.create" ? "text.rerank" : capability as Mode;
		if (!Object.hasOwn(modes, mode)) continue;
		if (!available.has(mode) || provider.model_id === preferred) available.set(mode, provider.model_id || preferred);
	}
	return (Object.keys(modes) as Mode[]).flatMap(mode => {
		const model = available.get(mode);
		return model ? [{ mode, model }] : [];
	});
}
