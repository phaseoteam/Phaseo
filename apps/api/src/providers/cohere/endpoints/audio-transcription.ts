// Purpose: Cohere Transcribe on Cohere's native Audio Transcriptions API.
// Why: Transcribe 2.0 adds language auto-detection, word timestamps and a clean
//      transcript mode; `transcript_mode` is documented only on the native endpoint
//      (https://docs.cohere.com/v2/docs/audio-transcription-quickstart), not on the
//      OpenAI compatibility API (https://docs.cohere.com/docs/compatibility-api).
// How: Validates each parameter against what the model accepts, then sends the
//      multipart form to POST /v2/audio/transcriptions with `file` last. It always asks
//      for verbose_json so it can bill the audio `duration` Cohere reports (json has
//      only `text`), and returns the json shape when the client asked for json. The
//      measured file length is the fallback only if Cohere omits `duration`.

import type { AdapterResult, ProviderExecuteArgs } from "../../types";
import { AudioTranscriptionSchema, type AudioTranscriptionRequest } from "@core/schemas";
import { buildAdapterPayload } from "../../utils";
import { resolveOpenAICompatKey } from "../../openai-compatible/config";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { getBindings } from "@/runtime/env";
import { estimateOpenAiSpeechToTextUsage, mergeSpeechToTextUsage } from "../../openai/endpoints/audio-transcription-usage";

// https://docs.cohere.com/reference/create-audio-transcription
export const COHERE_TRANSCRIPTION_URL = "https://api.cohere.com/v2/audio/transcriptions";
const COHERE_TRANSCRIPTION_PATH = "/v2/audio/transcriptions";

/**
 * The native transcription URL. COHERE_BASE_URL (a proxy, or the compatibility
 * base used by the chat routes) sets the origin; its path, such as
 * `/compatibility/v1`, does not apply to the native route.
 */
export function cohereTranscriptionUrl(): string {
	const configured = (getBindings() as unknown as Record<string, string | undefined>).COHERE_BASE_URL?.trim();
	if (!configured) return COHERE_TRANSCRIPTION_URL;
	try {
		return new URL(COHERE_TRANSCRIPTION_PATH, new URL(configured).origin).toString();
	} catch {
		return COHERE_TRANSCRIPTION_URL;
	}
}

/**
 * cohere-transcribe-2.0 and cohere-transcribe-2.0-nano share one feature set:
 * word-level timestamps, automatic language detection and verbatim or clean
 * transcripts (https://docs.cohere.com/docs/models, Audio).
 */
export function isCohereTranscribe2(model: string): boolean {
	return /^cohere-transcribe-2(?:\.\d+)?(?:$|-)/.test(model.split("/").pop()!.toLowerCase());
}

// "Supported file extensions are flac, mp3, mpeg, mpga, ogg, and wav."
// https://docs.cohere.com/reference/create-audio-transcription
const SUPPORTED_EXTENSIONS = new Set(["flac", "mp3", "mpeg", "mpga", "ogg", "wav"]);

// For uploads without a filename extension: the supported format from the MIME type.
const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
	"audio/flac": "flac",
	"audio/x-flac": "flac",
	"audio/mpeg": "mp3",
	"audio/mp3": "mp3",
	"audio/mpga": "mp3",
	"audio/ogg": "ogg",
	"application/ogg": "ogg",
	"audio/wav": "wav",
	"audio/wave": "wav",
	"audio/x-wav": "wav",
	"audio/vnd.wave": "wav",
};

// ISO-639-1: two letters (https://docs.cohere.com/v2/docs/transcribe).
const ISO_639_1 = /^[a-z]{2}$/i;

// Not supported by Cohere Transcribe: "stream, prompt, chunking_strategy, include,
// known_speaker_names, known_speaker_references" (https://docs.cohere.com/docs/compatibility-api).
// "The models don't identify individual speakers" and "don't support keyword prompting or
// custom vocabulary lists" (https://docs.cohere.com/v2/docs/transcribe). Uploads only.
const UNSUPPORTED_PARAMETERS = [
	"file_url",
	"s3_presigned_url",
	"file_id",
	"languages",
	"keywords",
	"prompt",
	"include",
	"chunking_strategy",
	"known_speaker_names",
	"known_speaker_references",
	"context_bias",
	"output_content",
	"session_id",
] as const satisfies readonly (keyof AudioTranscriptionRequest)[];

function invalidParameterResponse(param: string, message: string): Response {
	return new Response(JSON.stringify({ error: { type: "invalid_request_error", message, param } }), {
		status: 400,
		headers: { "Content-Type": "application/json" },
	});
}

function emptyBill() {
	return { cost_cents: 0, currency: "USD" as const, usage: undefined, upstream_id: null, finish_reason: null };
}

function fileName(file: File | Blob): string {
	return typeof File !== "undefined" && file instanceof File ? file.name : "";
}

function fileExtension(file: File | Blob): string {
	const name = fileName(file).toLowerCase();
	return name.includes(".") ? name.split(".").pop() ?? "" : "";
}

/**
 * The upload's format: its filename extension, or for an extensionless upload the
 * one its MIME type names. Null when the format can't be established.
 */
function uploadExtension(file: File | Blob): string | null {
	const extension = fileExtension(file);
	if (extension) return extension;
	const mimeType = String(file.type ?? "").split(";")[0]!.trim().toLowerCase();
	return EXTENSION_BY_MIME_TYPE[mimeType] ?? null;
}

/** The first problem with the request for this model, or null. */
export function cohereTranscriptionProblem(body: AudioTranscriptionRequest, model: string): { param: string; message: string } | null {
	const transcribe2 = isCohereTranscribe2(model);
	const unsupported = UNSUPPORTED_PARAMETERS.find((name) => {
		const value = body[name];
		return Array.isArray(value) ? value.length > 0 : value != null && value !== "";
	});
	if (unsupported) return { param: unsupported, message: `Cohere Transcribe does not support ${unsupported}.` };
	if (body.stream === true) return { param: "stream", message: "Cohere Transcribe does not support streaming." };
	if (body.diarize === true || body.enable_diarization === true) {
		return { param: "diarize", message: "Cohere Transcribe does not identify speakers." };
	}
	if (!body.file) return { param: "file", message: "Cohere Transcribe requires a file upload." };
	const extension = uploadExtension(body.file);
	if (!extension || !SUPPORTED_EXTENSIONS.has(extension)) {
		return { param: "file", message: "Cohere Transcribe accepts flac, mp3, mpeg, mpga, ogg and wav files." };
	}
	// "response_format (json or verbose_json)" (https://docs.cohere.com/docs/compatibility-api).
	const responseFormat = body.response_format ?? "json";
	if (responseFormat !== "json" && responseFormat !== "verbose_json") {
		return { param: "response_format", message: "Cohere Transcribe supports response_format \"json\" or \"verbose_json\"." };
	}
	// "only word is supported, and response_format must be verbose_json; Transcribe 2 models only"
	// (https://docs.cohere.com/docs/compatibility-api).
	const granularities = body.timestamp_granularities ?? [];
	if (granularities.length > 0) {
		if (!transcribe2) return { param: "timestamp_granularities", message: `${model} does not return timestamps; use cohere-transcribe-2.0.` };
		if (granularities.some((entry) => entry !== "word")) {
			return { param: "timestamp_granularities", message: "Cohere Transcribe supports only word timestamps." };
		}
		if (responseFormat !== "verbose_json") {
			return { param: "timestamp_granularities", message: "Cohere word timestamps require response_format \"verbose_json\"." };
		}
	}
	// Earlier models "don't support transcript_mode=clean" (https://docs.cohere.com/v2/docs/transcribe).
	if (body.transcript_mode === "clean" && !transcribe2) {
		return { param: "transcript_mode", message: `${model} does not support transcript_mode "clean"; use cohere-transcribe-2.0.` };
	}
	// Only Transcribe 2 detects the language ("auto"); the earlier models need an
	// ISO-639-1 code (https://docs.cohere.com/v2/docs/transcribe).
	if (!transcribe2 && (!body.language || body.language.toLowerCase() === "auto")) {
		return { param: "language", message: `${model} needs an ISO-639-1 language code; automatic detection needs cohere-transcribe-2.0.` };
	}
	if (!transcribe2 && !ISO_639_1.test(body.language ?? "")) {
		return { param: "language", message: `${model} needs a two-letter ISO-639-1 language code, such as "en".` };
	}
	return null;
}

export async function exec(args: ProviderExecuteArgs): Promise<AdapterResult> {
	const keyInfo = await resolveOpenAICompatKey(args);
	const body = buildAdapterPayload(AudioTranscriptionSchema, args.body, []).adapterPayload as AudioTranscriptionRequest;
	const model = args.providerModelSlug || body.model.split("/").pop() || body.model;
	const problem = cohereTranscriptionProblem(body, model);
	if (problem) {
		return {
			kind: "completed",
			upstream: invalidParameterResponse(problem.param, problem.message),
			bill: emptyBill(),
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
		};
	}
	const file = body.file!;
	const responseFormat = body.response_format ?? "json";

	// "file (required, must be the last parameter in the HTTP form-data request)"
	// (https://docs.cohere.com/docs/compatibility-api); the native examples send it last too.
	const form = new FormData();
	form.append("model", model);
	// language is required; "To use automatic language detection, pass auto"
	// (https://docs.cohere.com/v2/docs/audio-transcription-quickstart). OpenAI clients may
	// omit it, so Transcribe 2 requests without one detect the language.
	form.append("language", body.language || "auto");
	if (typeof body.temperature === "number") form.append("temperature", String(body.temperature));
	// Always verbose_json: it reports the audio `duration` billing needs; json has
	// only `text`. A json client gets the json shape back below.
	form.append("response_format", "verbose_json");
	for (const entry of body.timestamp_granularities ?? []) form.append("timestamp_granularities[]", entry);
	if (body.transcript_mode) form.append("transcript_mode", body.transcript_mode);
	// Cohere reads the format from the filename, so an extensionless upload gets the
	// extension its MIME type established.
	const name = fileName(file);
	const extension = uploadExtension(file)!;
	const filename = name ? (fileExtension(file) ? name : `${name}.${extension}`) : `audio.${extension}`;
	form.append("file", file, filename);

	const res = await (args.upstreamTiming?.fetch ?? fetch)(cohereTranscriptionUrl(), {
		method: "POST",
		headers: {
			Authorization: `Bearer ${keyInfo.key}`,
			...(args.meta?.appName ? { "X-Client-Name": args.meta.appName } : {}),
			...upstreamTestHeaders(args.meta),
		},
		body: form,
	});
	const payload = await res.clone().json().catch(() => undefined);
	let usage: Record<string, any> | undefined;
	if (res.ok) {
		// verbose_json carries the audio `duration` in seconds
		// (https://docs.cohere.com/v2/docs/audio-transcription-quickstart); the measured
		// file length is only the fallback if Cohere leaves it out.
		const duration = typeof payload?.duration === "number" && Number.isFinite(payload.duration) ? payload.duration : undefined;
		const estimated = await estimateOpenAiSpeechToTextUsage({
			file,
			text: typeof payload?.text === "string" ? payload.text : undefined,
		});
		usage = mergeSpeechToTextUsage(duration !== undefined ? { input_audio_seconds: duration } : undefined, estimated);
	}
	// json clients get the json shape: `text` only.
	const transcript = payload && typeof payload === "object"
		? (res.ok && responseFormat === "json" ? { text: payload.text } : payload)
		: undefined;
	const normalized = transcript ? { ...transcript, ...(usage ? { usage } : {}) } : undefined;
	return {
		kind: "completed",
		upstream: res,
		normalized,
		bill: {
			cost_cents: 0,
			currency: "USD",
			usage: usage as any,
			upstream_id: res.headers.get("x-request-id") ?? res.headers.get("request-id"),
			finish_reason: null,
		},
		keySource: keyInfo.source,
		byokKeyId: keyInfo.byokId,
	};
}
