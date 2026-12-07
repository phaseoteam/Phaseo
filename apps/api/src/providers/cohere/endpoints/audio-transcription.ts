// Purpose: Cohere Transcribe on Cohere's native Audio Transcriptions API.
// Why: Transcribe 2.0 adds language auto-detection, word timestamps and a clean
//      transcript mode; `transcript_mode` is documented only on the native endpoint
//      (https://docs.cohere.com/v2/docs/audio-transcription-quickstart), not on the
//      OpenAI compatibility API (https://docs.cohere.com/docs/compatibility-api).
// How: Validates each parameter against what the model accepts, then sends the
//      multipart form to POST /v2/audio/transcriptions with `file` last and bills the
//      audio duration (verbose_json `duration`, else the measured file length).

import type { AdapterResult, ProviderExecuteArgs } from "../../types";
import { AudioTranscriptionSchema, type AudioTranscriptionRequest } from "@core/schemas";
import { buildAdapterPayload } from "../../utils";
import { resolveOpenAICompatKey } from "../../openai-compatible/config";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { estimateOpenAiSpeechToTextUsage, mergeSpeechToTextUsage } from "../../openai/endpoints/audio-transcription-usage";

// https://docs.cohere.com/reference/create-audio-transcription
export const COHERE_TRANSCRIPTION_URL = "https://api.cohere.com/v2/audio/transcriptions";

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

function fileExtension(file: File | Blob): string {
	const name = typeof File !== "undefined" && file instanceof File ? file.name.toLowerCase() : "";
	return name.includes(".") ? name.split(".").pop() ?? "" : "";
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
	const extension = fileExtension(body.file);
	if (extension && !SUPPORTED_EXTENSIONS.has(extension)) {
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
	form.append("response_format", responseFormat);
	for (const entry of body.timestamp_granularities ?? []) form.append("timestamp_granularities[]", entry);
	if (body.transcript_mode) form.append("transcript_mode", body.transcript_mode);
	const filename = typeof File !== "undefined" && file instanceof File && file.name ? file.name : "audio.wav";
	form.append("file", file, filename);

	const res = await (args.upstreamTiming?.fetch ?? fetch)(COHERE_TRANSCRIPTION_URL, {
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
		// verbose_json carries the audio `duration` in seconds; json has only `text`
		// (https://docs.cohere.com/v2/docs/audio-transcription-quickstart).
		const duration = typeof payload?.duration === "number" && Number.isFinite(payload.duration) ? payload.duration : undefined;
		const estimated = await estimateOpenAiSpeechToTextUsage({
			file,
			text: typeof payload?.text === "string" ? payload.text : undefined,
		});
		usage = mergeSpeechToTextUsage(duration !== undefined ? { input_audio_seconds: duration } : undefined, estimated);
	}
	const normalized = payload && typeof payload === "object" ? { ...payload, ...(usage ? { usage } : {}) } : undefined;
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
