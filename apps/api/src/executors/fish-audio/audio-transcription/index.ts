// Purpose: Executor for fish-audio / audio-transcription.
// Why: Fish Audio's /v1/asr transcribes one file per synchronous call (Pro models take up to 60
// minutes of audio) and picks the model from a `model` header.
// How: Uploads the audio as multipart, maps language, keyterms, word timestamps and diarization to
// Fish's fields, and bills the audio duration Fish reports. Failed requests are not billed.

import type { IRAudioTranscriptionRequest, IRAudioTranscriptionResponse } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult, ProviderExecutor } from "@executors/types";
import { fetchPublicMedia } from "@core/public-media-fetch";
import { mediaInputErrorResult } from "@executors/_shared/media/remote-media";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { FISH_AUDIO_ASR_URL, FISH_AUDIO_KEYTERM_MODELS, FISH_AUDIO_TRANSCRIPTION_MODELS, resolveFishAudioKey } from "@providers/fish-audio/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

// Matches the Fish Audio upload ceiling in core/schemas.ts.
const MAX_REMOTE_AUDIO_BYTES = 100 * 1024 * 1024;
const REMOTE_AUDIO_TIMEOUT_MS = 30_000;

function refuse(param: string, message: string): ExecutorResult {
	return {
		kind: "completed",
		terminal: true,
		localClientError: true,
		upstream: Response.json({ error: { type: "invalid_request_error", code: "unsupported_parameter", param, message } }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

async function resolveAudio(ir: IRAudioTranscriptionRequest, args: ExecutorExecuteArgs): Promise<Blob | ExecutorResult> {
	if (ir.file) return ir.file;
	const url = ir.fileUrl || ir.s3PresignedUrl;
	if (!url) return refuse("file", "Fish Audio transcription needs an audio file or file_url.");
	try {
		const media = await fetchPublicMedia({ url, maxBytes: MAX_REMOTE_AUDIO_BYTES, timeoutMs: REMOTE_AUDIO_TIMEOUT_MS, allowHttp: false, upstreamTiming: args.upstreamTiming });
		return new Blob([media.bytes as Uint8Array<ArrayBuffer>], { type: media.contentType ?? "" });
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		const name = error instanceof Error ? error.name : "";
		if (code.startsWith("remote_media_url_rejected") || code === "remote_media_redirect_rejected") {
			return mediaInputErrorResult("invalid_file_url", "Audio URLs and redirect targets must use public HTTPS addresses.", args.requestId);
		}
		if (code === "remote_media_too_large" || code === "remote_media_invalid_content_length") {
			return mediaInputErrorResult("file_too_large", "Audio at file_url must be at most 100 MB.", args.requestId);
		}
		if (code.startsWith("remote_media_fetch_failed") || name === "AbortError" || name === "TimeoutError") {
			return mediaInputErrorResult("invalid_file_url", "Unable to retrieve audio from file_url. Check that the server is available and responds within 30 seconds.", args.requestId);
		}
		throw error;
	}
}

type FishFields = { fields: Array<[string, string]>; wantsTimestamps: boolean; wantsDiarization: boolean };

/** The documented /v1/asr form fields this request maps to, or the parameter it cannot honour. */
export function buildFishTranscriptionFields(ir: IRAudioTranscriptionRequest, model: string): FishFields | { unsupported: string; message: string } {
	const no = (param: string) => ({ unsupported: param, message: `Fish Audio transcription does not support ${param}.` });
	if (ir.stream) return no("stream");
	if (ir.temperature !== undefined) return no("temperature");
	if (ir.prompt) return no("prompt (use keywords for names and terms)");
	if (ir.include?.length) return no(`include (${ir.include.join(", ")})`);
	if (ir.fileId) return no("file_id");
	if (ir.chunkingStrategy !== undefined) return no("chunking_strategy");
	if (ir.knownSpeakerNames?.length || ir.knownSpeakerReferences?.length) return no("known speakers");
	if (ir.languages && ir.languages.length > 1) return no("more than one language");
	const keyterms = [...(ir.keywords ?? []), ...(ir.contextBias ?? [])].map(term => term.trim()).filter(Boolean);
	if (keyterms.length && !FISH_AUDIO_KEYTERM_MODELS.has(model)) return no(`keywords on ${model} (use transcribe-2-pro)`);
	// The schema checks keywords alone; context_bias joins them here, so check the combined list.
	if (keyterms.length > 128) return { unsupported: "keywords", message: "Fish Audio takes at most 128 keyterms across keywords and context_bias." };
	if (keyterms.some(term => term.length > 50 || term.split(/\s+/).length > 8 || /[,<>{}\[\]\\]/.test(term))) {
		return { unsupported: "keywords", message: "Fish Audio keyterms must be at most 50 characters and 8 words, without commas, backslashes or < > [ ] { }." };
	}
	// Fish returns JSON only and nothing here builds subtitles, so refuse rather than bill a JSON body.
	if (ir.responseFormat === "srt" || ir.responseFormat === "vtt") return no(`response_format ${ir.responseFormat} (use json, text or verbose_json)`);
	const wantsDiarization = Boolean(ir.diarize || ir.enableDiarization || ir.responseFormat === "diarized_json");
	// Diarization and speaker_turns are Pro-only on Fish.
	const isPro = model.endsWith("-pro");
	if (wantsDiarization && !isPro) return no(`diarization on ${model} (use transcribe-2-pro)`);
	// Fish timestamps are word level; only diarized speaker turns give timed segments.
	if (ir.timestampGranularities?.includes("segment") && !wantsDiarization) return no("timestamp_granularities segment without diarization (use word)");
	const wantsTimestamps = wantsDiarization || Boolean(ir.timestampGranularities?.length) || ir.responseFormat === "verbose_json";
	const language = ir.languages?.[0] ?? ir.language;
	const fields: Array<[string, string]> = [];
	if (language) fields.push(["language", language]);
	// Fish defaults ignore_timestamps to true; any value other than "true" turns timestamps on.
	fields.push(["ignore_timestamps", wantsTimestamps ? "false" : "true"]);
	// Pro defaults diarize to auto, which leaves speaker markers in the text, so always send it there.
	if (isPro) fields.push(["diarize", wantsDiarization ? "true" : "false"]);
	for (const term of keyterms) fields.push(["keyterms", term]);
	return { fields, wantsTimestamps, wantsDiarization };
}

/** Fish segments are word or character level with seconds; map them to OpenAI words. */
function toWords(segments: unknown): Array<{ word: string; start?: number; end?: number }> | undefined {
	if (!Array.isArray(segments)) return undefined;
	return segments.map((segment: any) => ({
		word: String(segment?.text ?? ""),
		...(typeof segment?.start === "number" ? { start: segment.start } : {}),
		...(typeof segment?.end === "number" ? { end: segment.end } : {}),
	}));
}

/** Fish speaker turns ({speaker: "speaker:N", text, start, end}) as OpenAI diarized segments. */
function toDiarizedSegments(turns: unknown): any[] | undefined {
	if (!Array.isArray(turns)) return undefined;
	return turns.map((turn: any, index: number) => ({
		id: `seg_${index}`,
		type: "transcript.text.segment",
		speaker: String(turn?.speaker ?? "").replace(/^speaker:/, "") || "0",
		text: String(turn?.text ?? ""),
		...(typeof turn?.start === "number" ? { start: turn.start } : {}),
		...(typeof turn?.end === "number" ? { end: turn.end } : {}),
	}));
}

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRAudioTranscriptionRequest;
	const model = args.providerModelSlug || "";
	// A missing or unknown model header silently falls back to transcribe-1, billed as transcribe-1.
	if (!FISH_AUDIO_TRANSCRIPTION_MODELS.has(model)) return refuse("model", `Fish Audio transcription does not serve model ${model || "(none)"}.`);
	const mapped = buildFishTranscriptionFields(ir, model);
	if ("unsupported" in mapped) return refuse(mapped.unsupported, mapped.message);
	const audio = await resolveAudio(ir, args);
	if (!(audio instanceof Blob)) return audio;

	const form = new FormData();
	form.append("audio", audio, "audio");
	for (const [name, value] of mapped.fields) form.append(name, value);
	const key = resolveFishAudioKey(args);
	const upstream = await fetchUpstream(args, FISH_AUDIO_ASR_URL, {
		method: "POST",
		headers: { Authorization: `Bearer ${key.key}`, model, ...upstreamTestHeaders(args.meta) },
		body: form,
	});
	const rawResponse = await upstream.clone().json().catch(() => null) as Record<string, any> | null;
	const duration = Number(rawResponse?.duration);
	const usage = upstream.ok && Number.isFinite(duration) && duration > 0
		? { input_audio_seconds: duration, input_audio_minutes: duration / 60, requests: 1 }
		: upstream.ok ? { requests: 1 } : undefined;
	const words = mapped.wantsTimestamps ? toWords(rawResponse?.segments) : undefined;
	const diarization = mapped.wantsDiarization ? toDiarizedSegments(rawResponse?.speaker_turns) : undefined;
	const responseIr: IRAudioTranscriptionResponse | undefined = upstream.ok && rawResponse ? {
		id: args.requestId,
		...(typeof rawResponse.request_id === "string" ? { nativeId: rawResponse.request_id } : {}),
		model,
		provider: args.providerId,
		text: String(rawResponse.text ?? ""),
		language: typeof rawResponse.language_code === "string" ? rawResponse.language_code : ir.language,
		...(Number.isFinite(duration) ? { duration } : {}),
		...(words ? { words } : {}),
		...(diarization ? { segments: diarization } : {}),
		usage: usage as any,
		rawResponse,
	} : undefined;
	return {
		kind: "completed",
		upstream,
		ir: responseIr,
		bill: {
			cost_cents: 0, currency: "USD", usage: usage as any, finish_reason: null,
			upstream_id: typeof rawResponse?.request_id === "string" ? rawResponse.request_id : upstream.headers.get("x-request-id"),
		},
		keySource: key.source,
		byokKeyId: key.byokId,
		mappedRequest: args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest ? JSON.stringify({ model, fields: mapped.fields }) : undefined,
		rawResponse,
	};
};
