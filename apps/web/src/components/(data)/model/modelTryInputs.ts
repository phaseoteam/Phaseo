import { buildEmbeddingsMultimodalInput, buildModerationInput, splitEmbeddingTextInput, type EmbeddingContentPart } from "@/lib/chat/roomRequestBuilders";
import type { Mode } from "./modelTryModes";

type Field = { name: string; label: string; hint?: string; optional?: boolean; kind?: "lines" | "audio" | "image" | "number"; choices?: string[] };
const prompt: Field = { name: "prompt", label: "Prompt", kind: "lines" };
const image: Field = { name: "image", label: "Image", kind: "image" };
const audio: Field = { name: "audio", label: "Audio", kind: "audio" };
const size: Field = { name: "size", label: "Size", optional: true, hint: "1024x1024" };
const duration: Field = { name: "duration", label: "Duration in seconds", optional: true, kind: "number" };
const input: Field = { name: "input", label: "Text", kind: "lines" };
export type FormMode = Exclude<Mode, "text.generate" | "audio.realtime">;
export const fields: Record<FormMode, Field[]> = {
	"image.generate": [prompt, size],
	"image.edit": [image, prompt, size],
	"video.generate": [prompt, duration, { name: "resolution", label: "Resolution", optional: true, hint: "720p" },
		{ name: "frame", label: "First frame URL", optional: true, hint: "https://…" }],
	"audio.speech": [input, { name: "voice", label: "Voice ID", optional: true }, { name: "format", label: "Format", choices: ["mp3", "wav", "ogg", "aac"] }],
	"audio.transcription": [audio],
	"audio.translations": [audio],
	"music.generate": [prompt, duration],
	"text.embed": [{ ...input, optional: true, label: "Texts to compare", hint: "One text per line" },
		{ ...image, optional: true }, { name: "audioUrl", label: "Audio URL", optional: true }, { name: "videoUrl", label: "Video URL", optional: true }],
	"text.moderate": [{ ...input, optional: true }, { ...image, optional: true }],
	"text.rerank": [{ name: "query", label: "Search query" }, { name: "documents", label: "Documents", kind: "lines", hint: "One document per line" },
		{ name: "top_n", label: "Number of results", kind: "number", optional: true }],
	"decisions.make": [{ name: "task", label: "Decision", choices: ["Choose best", "Rank options", "Optimize for objective"] },
		{ name: "state", label: "Context and constraints", kind: "lines" },
		{ name: "instructions", label: "Question or objective", kind: "lines", hint: "Which option best meets the constraints?" },
		{ name: "options", label: "Options", kind: "lines", hint: "One option per line" }],
	ocr: [image],
	parse: [image, { name: "output_format", label: "Output", choices: ["markdown", "blocks"] }],
	"extraction.extract": [input, { name: "fields", label: "Field names", hint: "name, email, company" }],
	batch: [{ name: "prompts", label: "Prompts", kind: "lines", hint: "One request per line" }],
};

const lines = (value: string) => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

export function buildInput(mode: FormMode, model: string, values: Record<string, string>, file?: File, batchMode?: Mode): Record<string, unknown> {
	if (mode === "audio.transcription" || mode === "audio.translations") {
		if (file) return { model, file };
		if (mode === "audio.transcription" && /^https?:\/\//i.test(values.audio?.trim())) return { model, file_url: values.audio.trim() };
		throw new Error("Choose an audio file.");
	}
	const body: Record<string, unknown> = { model };
	for (const field of fields[mode]) {
		const value = values[field.name]?.trim() || field.choices?.[0];
		if (!value && field.optional) continue;
		if (!value) throw new Error("Enter " + field.label.toLowerCase() + ".");
		if (field.kind === "number" && (!Number.isSafeInteger(Number(value)) || Number(value) < 1)) throw new Error(field.label + " must be a positive integer.");
		if ((field.kind === "image" || field.kind === "audio") && !value.startsWith("data:" + field.kind + "/") && !/^https?:\/\//i.test(value)) throw new Error("Choose a file or enter a valid URL.");
		body[field.name] = field.kind === "number" ? Number(value) : value;
	}
	switch (mode) {
		case "text.embed": {
			const texts = splitEmbeddingTextInput(values.input ?? "");
			const parts: EmbeddingContentPart[] = [];
			if (body.image) parts.push({ type: "input_image", image_url: String(body.image) });
			if (body.audioUrl) parts.push({ type: "input_audio", input_audio: { url: String(body.audioUrl) } });
			if (body.videoUrl) parts.push({ type: "input_video", url: String(body.videoUrl) });
			if (!parts.length && !texts.length) throw new Error("Add text or media to embed.");
			if (!parts.length) return { model, input: texts };
			if (texts.length) parts.unshift({ type: "input_text", text: texts.join("\n") });
			return { model, input: buildEmbeddingsMultimodalInput(parts) };
		}
		case "text.moderate":
			if (!body.input && !body.image) throw new Error("Add text or an image to moderate.");
			return { model, input: buildModerationInput({ text: values.input, imageUrls: body.image ? [String(body.image)] : [] }) };
		case "text.rerank": {
			const documents = lines(values.documents);
			return { ...body, documents, top_n: Math.min(Number(body.top_n ?? documents.length), documents.length), return_documents: true };
		}
		case "video.generate":
			if (body.frame) {
				if (!/^https:\/\//i.test(String(body.frame))) throw new Error("Use an HTTPS first frame URL.");
				body.frame_images = [{ type: "image_url", frame_type: "first_frame", image_url: { url: body.frame } }];
				delete body.frame;
			}
			return body;
		case "decisions.make": {
			const choices = [...new Set(lines(values.options))];
			if (choices.length < 2) throw new Error("Enter at least two different options.");
			const criteria = Object.fromEntries(choices.map((choice, i) => ["option_" + (i + 1), choice]));
			const type = body.task === "Rank options" ? "ranking" : "choice";
			const instructions = body.task === "Optimize for objective" ? "Choose the feasible option that best satisfies this objective: " + body.instructions : body.instructions;
			return { model, state: body.state, questions: { result: { type, instructions, criteria } }, meta: true };
		}
		case "extraction.extract": {
			const names = values.fields.split(",").map(name => name.trim());
			if (names.length > 64 || names.some(name => !/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name))) throw new Error("Use up to 64 comma-separated field names without spaces.");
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
