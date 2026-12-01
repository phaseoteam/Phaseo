// Purpose: Executor for assemblyai / audio-transcription.
// Why: AssemblyAI's Sync STT API returns a finished transcript in one call (audio up to 20 minutes).
// How: Uploads the audio as multipart with an optional JSON config part, names the model in the
// X-AAI-Model header, sends the key raw (no Bearer) and bills the audio duration it reports.
// The asynchronous /v2/transcript API (polling, longer audio) is not used.

import type { IRAudioTranscriptionRequest, IRAudioTranscriptionResponse } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult, ProviderExecutor } from "@executors/types";
import { fetchPublicMedia } from "@core/public-media-fetch";
import { mediaInputErrorResult } from "@executors/_shared/media/remote-media";
import { ASSEMBLYAI_DEFAULT_SYNC_MODEL, ASSEMBLYAI_SYNC_TRANSCRIBE_URL, resolveAssemblyAIKey } from "@providers/assemblyai/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

// Matches the default transcription upload limit in core/schemas.ts.
const MAX_REMOTE_AUDIO_BYTES = 25 * 1024 * 1024;
const REMOTE_AUDIO_TIMEOUT_MS = 30_000;

function refuse(message: string): ExecutorResult {
	return {
		kind: "completed",
		upstream: Response.json({ error: { message, type: "invalid_request_error" } }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

async function resolveAudio(ir: IRAudioTranscriptionRequest, args: ExecutorExecuteArgs): Promise<Blob | ExecutorResult> {
	if (ir.file) return ir.file;
	const url = ir.fileUrl || ir.s3PresignedUrl;
	if (!url) return refuse("AssemblyAI transcription needs an audio file or file_url.");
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
			return mediaInputErrorResult("file_too_large", "Audio at file_url must be at most 25 MB.", args.requestId);
		}
		if (code.startsWith("remote_media_fetch_failed") || name === "AbortError" || name === "TimeoutError") {
			return mediaInputErrorResult("invalid_file_url", "Unable to retrieve audio from file_url. Check that the server is available and responds within 30 seconds.", args.requestId);
		}
		throw error;
	}
}

/** The documented Sync STT config fields this request maps to, or the name of a field it cannot honour. */
export function buildSyncConfig(ir: IRAudioTranscriptionRequest): Record<string, unknown> | { unsupported: string } {
	if (ir.stream) return { unsupported: "stream" };
	if (ir.diarize || ir.enableDiarization) return { unsupported: "diarization" };
	if (ir.temperature !== undefined) return { unsupported: "temperature" };
	if (ir.timestampGranularities?.includes("segment")) return { unsupported: "segment timestamps" };
	// Sync STT returns text, words and confidence only: no logprobs or other extra outputs.
	if (ir.include?.length) return { unsupported: `include (${ir.include.join(", ")})` };
	if (ir.fileId) return { unsupported: "file_id" };
	if (ir.chunkingStrategy !== undefined) return { unsupported: "chunking_strategy" };
	if (ir.knownSpeakerNames?.length || ir.knownSpeakerReferences?.length) return { unsupported: "known speakers" };
	const languages = ir.languages?.length ? ir.languages : ir.language ? [ir.language] : [];
	const keyterms = [...(ir.keywords ?? []), ...(ir.contextBias ?? [])].filter(term => term.trim());
	return {
		...(ir.prompt ? { prompt: ir.prompt } : {}),
		...(languages.length === 1 ? { language_codes: languages[0] } : languages.length > 1 ? { language_codes: languages } : {}),
		...(keyterms.length ? { keyterms_prompt: keyterms } : {}),
		...(ir.timestampGranularities?.includes("word") ? { timestamps: true } : {}),
	};
}

/** AssemblyAI words carry millisecond times; the OpenAI shape uses seconds. */
function toOpenAIWord(word: Record<string, any>) {
	return {
		word: String(word?.text ?? ""),
		...(typeof word?.start === "number" ? { start: word.start / 1000 } : {}),
		...(typeof word?.end === "number" ? { end: word.end / 1000 } : {}),
	};
}

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRAudioTranscriptionRequest;
	const config = buildSyncConfig(ir);
	if ("unsupported" in config) return refuse(`AssemblyAI transcription does not support ${config.unsupported}.`);
	const audio = await resolveAudio(ir, args);
	if (!(audio instanceof Blob)) return audio;

	const model = args.providerModelSlug || ASSEMBLYAI_DEFAULT_SYNC_MODEL;
	const form = new FormData();
	form.append("audio", audio, "audio");
	if (Object.keys(config).length) form.append("config", new Blob([JSON.stringify(config)], { type: "application/json" }));
	const key = resolveAssemblyAIKey(args);
	const upstream = await (args.upstreamTiming?.fetch ?? fetch)(ASSEMBLYAI_SYNC_TRANSCRIBE_URL, {
		method: "POST",
		headers: { Authorization: key.key, "X-AAI-Model": model, ...upstreamTestHeaders(args.meta) },
		body: form,
	});
	const rawResponse = await upstream.clone().json().catch(() => null) as Record<string, any> | null;
	const durationMs = Number(rawResponse?.audio_duration_ms);
	const usage = upstream.ok && Number.isFinite(durationMs) && durationMs > 0
		? { input_audio_seconds: durationMs / 1000, input_audio_minutes: durationMs / 60_000, requests: 1 }
		: upstream.ok ? { requests: 1 } : undefined;
	const responseIr: IRAudioTranscriptionResponse | undefined = upstream.ok && rawResponse ? {
		id: args.requestId,
		model,
		provider: args.providerId,
		text: String(rawResponse.text ?? ""),
		language: ir.language,
		...(Number.isFinite(durationMs) ? { duration: durationMs / 1000 } : {}),
		words: Array.isArray(rawResponse.words) && ir.timestampGranularities?.includes("word") ? rawResponse.words.map(toOpenAIWord) : undefined,
		usage: usage as any,
		rawResponse,
	} : undefined;
	return {
		kind: "completed",
		upstream,
		ir: responseIr,
		bill: { cost_cents: 0, currency: "USD", usage: usage as any, upstream_id: typeof rawResponse?.session_id === "string" ? rawResponse.session_id : null, finish_reason: null },
		keySource: key.source,
		byokKeyId: key.byokId,
		mappedRequest: args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest ? JSON.stringify({ model, config }) : undefined,
		rawResponse,
	};
};
