import { buildEmbeddingsMultimodalInput, buildModerationInput, splitEmbeddingTextInput, type EmbeddingContentPart } from "@/lib/chat/roomRequestBuilders";
import type { Mode } from "./modelTryModes";

type Label = keyof import("@/i18n/default-messages").SourceCatalogueMessages["modelTry"];
type Field = { name: string; label: Label; hint?: string; hintKey?: Label; optional?: boolean; kind?: "lines" | "audio" | "image" | "number"; choices?: string[] };
const prompt: Field = { name: "prompt", label: "prompt", kind: "lines" };
const image: Field = { name: "image", label: "image", kind: "image" };
const audio: Field = { name: "audio", label: "audio", kind: "audio" };
const size: Field = { name: "size", label: "size", optional: true, hint: "1024x1024" };
const duration: Field = { name: "duration", label: "duration", optional: true, kind: "number" };
const input: Field = { name: "input", label: "text", kind: "lines" };
export type FormMode = Exclude<Mode, "text.generate" | "audio.realtime">;
export const fields: Record<FormMode, Field[]> = {
	"image.generate": [prompt, size],
	"image.edit": [image, prompt, size],
	"video.generate": [prompt, duration, { name: "resolution", label: "resolution", optional: true, hint: "720p" },
		{ name: "frame", label: "frame", optional: true, hint: "https://…" }],
	"audio.speech": [input, { name: "voice", label: "voice", optional: true }, { name: "format", label: "format", choices: ["mp3", "wav", "ogg", "aac"] }],
	"audio.transcription": [audio],
	"audio.translations": [audio],
	"music.generate": [prompt, duration],
	"text.embed": [{ ...input, optional: true, label: "compare", hintKey: "line" },
		{ ...image, optional: true }, { name: "audioUrl", label: "audioUrl", optional: true }, { name: "videoUrl", label: "videoUrl", optional: true }],
	"text.moderate": [{ ...input, optional: true }, { ...image, optional: true }],
	"text.rerank": [{ name: "query", label: "query" }, { name: "documents", label: "docs", kind: "lines", hintKey: "docLine" },
		{ name: "top_n", label: "count", kind: "number", optional: true }],
	"decisions.make": [{ name: "task", label: "decision", choices: ["choose", "rank", "optimize"] },
		{ name: "state", label: "context", kind: "lines" },
		{ name: "instructions", label: "objective", kind: "lines", hintKey: "objective" },
		{ name: "options", label: "options", kind: "lines", hintKey: "optionLine" }],
	ocr: [image],
	parse: [image, { name: "output_format", label: "output", choices: ["markdown", "blocks"] }],
	"extraction.extract": [input, { name: "fields", label: "fields", hint: "name, email, company" }],
	batch: [{ name: "prompts", label: "prompts", kind: "lines", hintKey: "requestLine" }],
};

const lines = (value: string) => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

// Match the gateway's file_url exemptions in AudioTranscriptionSchema.
export function acceptsAudioUrl(model: string) {
	const id = model.toLowerCase();
	const name = id.split("/").at(-1) ?? "";
	return /^(mistral|morpheus|eleven-labs|assemblyai|fish-audio)\//.test(id)
		|| /^(voxtral-|scribe-|universal-\d|transcribe-(?:\d|stream-\d))/.test(name);
}

export function buildInput(mode: FormMode, model: string, values: Record<string, string>, file?: File, batchMode?: Mode, t: (key: Label) => string = key => key): Record<string, unknown> {
	if (mode === "audio.transcription" || mode === "audio.translations") {
		if (file) return { model, file };
		if (mode === "audio.transcription" && acceptsAudioUrl(model) && /^https?:\/\//i.test(values.audio?.trim())) return { model, file_url: values.audio.trim() };
		throw new Error(t("audio") + " · " + t("required"));
	}
	const body: Record<string, unknown> = { model };
	for (const field of fields[mode]) {
		const value = values[field.name]?.trim() || field.choices?.[0];
		if (!value && field.optional) continue;
		if (!value) throw new Error(t(field.label) + " · " + t("required"));
		if (field.kind === "number" && (!Number.isSafeInteger(Number(value)) || Number(value) < 1)) throw new Error(t(field.label) + " · " + t("positive"));
		if ((field.kind === "image" || field.kind === "audio") && !value.startsWith("data:" + field.kind + "/") && !/^https?:\/\//i.test(value)) throw new Error(t("validUrl"));
		body[field.name] = field.kind === "number" ? Number(value) : value;
	}
	switch (mode) {
		case "text.embed": {
			const texts = splitEmbeddingTextInput(values.input ?? "");
			const parts: EmbeddingContentPart[] = [];
			if (body.image) parts.push({ type: "input_image", image_url: String(body.image) });
			if (body.audioUrl) parts.push({ type: "input_audio", input_audio: { url: String(body.audioUrl) } });
			if (body.videoUrl) parts.push({ type: "input_video", url: String(body.videoUrl) });
			if (!parts.length && !texts.length) throw new Error(t("embedError"));
			if (!parts.length) return { model, input: texts };
			if (texts.length) parts.unshift({ type: "input_text", text: texts.join("\n") });
			return { model, input: buildEmbeddingsMultimodalInput(parts) };
		}
		case "text.moderate":
			if (!body.input && !body.image) throw new Error(t("moderateError"));
			return { model, input: buildModerationInput({ text: values.input, imageUrls: body.image ? [String(body.image)] : [] }) };
		case "text.rerank": {
			const documents = lines(values.documents);
			return { ...body, documents, top_n: Math.min(Number(body.top_n ?? documents.length), documents.length), return_documents: true };
		}
		case "video.generate":
			if (body.frame) {
				if (!/^https:\/\//i.test(String(body.frame))) throw new Error(t("https"));
				body.frame_images = [{ type: "image_url", frame_type: "first_frame", image_url: { url: body.frame } }];
				delete body.frame;
			}
			return body;
		case "decisions.make": {
			const choices = [...new Set(lines(values.options))];
			if (choices.length < 2) throw new Error(t("two"));
			const criteria = Object.fromEntries(choices.map((choice, i) => ["option_" + (i + 1), choice]));
			const type = body.task === "rank" ? "ranking" : "choice";
			const instructions = body.task === "optimize" ? "Choose the feasible option that best satisfies this objective: " + body.instructions : body.instructions;
			return { model, state: body.state, questions: { result: { type, instructions, criteria } }, meta: true };
		}
		case "extraction.extract": {
			const names = values.fields.split(",").map(name => name.trim());
			if (names.length > 64 || names.some(name => !/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name))) throw new Error(t("names"));
			return { model, input: body.input, fields: Object.fromEntries(names.map(name => [name, { type: "text" }])) };
		}
		case "parse": return { model, document: { type: "image_url", image_url: body.image }, output_format: body.output_format };
		case "batch": {
			const prompts = lines(values.prompts);
			const endpoint = batchMode === "text.embed" ? "/v1/embeddings"
				: batchMode === "text.moderate" ? "/v1/moderations"
				: batchMode === "image.generate" ? "/v1/images/generations" : null;
			if (!endpoint) return { model, prompts };
			return {
				model, endpoint,
				requests: prompts.map((input, index) => ({
					custom_id: String(index + 1),
					body: batchMode === "image.generate" ? { model, prompt: input } : { model, input },
				})),
			};
		}
		default: return body;
	}
}
