import type { IRAudioSpeechRequest, IRAudioTranscriptionRequest } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult, ProviderExecutor } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { resolveProviderKey } from "@providers/keys";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { getBindings } from "@/runtime/env";
import { readProviderSecret } from "@/runtime/provider-key-bundle";

const formats = new Map([
	["mp3", ["MP3", "audio/mpeg"]],
	["wav", ["WAV", "audio/wav"]],
	["opus", ["OGG_OPUS", "audio/ogg"]],
	["flac", ["FLAC", "audio/flac"]],
	["pcm", ["PCM", "audio/pcm"]],
]);

const noCharge = { cost_cents: 0, currency: "USD" };

function unsupported(param: string, message: string): ExecutorResult {
	return {
		kind: "completed", terminal: true, localClientError: true, bill: noCharge,
		upstream: Response.json({ error: { type: "invalid_request_error", code: "unsupported_parameter", param, message } }, { status: 400 }),
	};
}

async function post(args: ExecutorExecuteArgs, path: string, body: string | FormData) {
	const key = resolveProviderKey({ ...args, forceGatewayKey: args.meta.forceGatewayKey },
		() => readProviderSecret("INWORLD_API_KEY", getBindings() as unknown as Record<string, unknown>));
	// Inworld supplies an already encoded Basic credential in the Portal.
	const upstream = await fetchUpstream(args, "https://api.inworld.ai/" + path, {
		method: "POST",
		headers: {
			Authorization: "Basic " + key.key.trim().replace(/^Basic\s+/i, ""),
			...(typeof body === "string" ? { "Content-Type": "application/json" } : {}),
			...upstreamTestHeaders(args.meta),
		},
		body,
	});
	return { upstream, keySource: key.source, byokKeyId: key.byokId };
}

function invalidResponse(): ExecutorResult {
	return {
		kind: "completed", terminal: true, bill: noCharge,
		upstream: Response.json({ error: { type: "upstream_error", message: "Invalid Inworld audio response." } }, { status: 502 }),
	};
}

export const speech: ProviderExecutor = async args => {
	const ir = args.ir as IRAudioSpeechRequest;
	const modelId = args.providerModelSlug;
	if (modelId !== "inworld-tts-2" && modelId !== "inworld-tts-2-flash") return unsupported("model", "Unsupported Inworld speech model.");
	const voiceId = typeof ir.voice === "string" ? ir.voice : ir.voice?.id ?? ir.voice?.name ?? ir.voice?.voiceName;
	if (!voiceId?.trim()) return unsupported("voice", "Supply an Inworld voice ID.");
	if (ir.input.length > 2000) return unsupported("input", "Inworld accepts at most 2,000 UTF-16 code units.");
	const format = formats.get(ir.responseFormat ?? ir.format ?? "mp3");
	if (!format) return unsupported("response_format", "Choose mp3, wav, opus, flac or pcm.");
	if (ir.speed !== undefined && (ir.speed < 0.5 || ir.speed > 1.5)) return unsupported("speed", "Choose a speed from 0.5 to 1.5.");
	if (ir.streamFormat === "sse") return unsupported("stream_format", "Inworld returns a complete audio file.");
	if (ir.instructions !== undefined) return unsupported("instructions", "Use inline delivery cues in the input.");
	if (ir.vendor && Object.values(ir.vendor).some(Boolean)) return unsupported("vendor", "Unsupported vendor settings.");
	const result = await post(args, "tts/v1/voice", JSON.stringify({
		modelId, voiceId, text: ir.input, audioConfig: { audioEncoding: format[0], speakingRate: ir.speed },
	}));
	if (!result.upstream.ok) return { kind: "completed", ...result, bill: noCharge };
	const data = await result.upstream.clone().json().catch(() => null) as { audioContent?: string; usage?: { processedCharactersCount?: number } } | null;
	if (typeof data?.audioContent !== "string" || !data.audioContent) return invalidResponse();
	try { if (!atob(data.audioContent).length) return invalidResponse(); } catch { return invalidResponse(); }
	const count = data.usage?.processedCharactersCount;
	const usage = { input_characters: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : ir.input.length, requests: 1 };
	return {
		kind: "completed", ...result, bill: { ...noCharge, usage },
		ir: { id: args.requestId, model: ir.model, provider: args.providerId, audio: { data: data.audioContent, mimeType: format[1] } },
	};
};

export const transcription: ProviderExecutor = async args => {
	const ir = args.ir as IRAudioTranscriptionRequest;
	const modelId = args.providerModelSlug;
	if (modelId !== "inworld/inworld-stt-1.5" && modelId !== "inworld/inworld-stt-1") return unsupported("model", "Unsupported Inworld transcription model.");
	if (!ir.file?.size || ir.file.size > 16_000_000) return unsupported("file", "Upload a nonempty audio file of at most 16 MB.");
	if (ir.stream || ir.responseFormat && !["text", "json", "verbose_json"].includes(ir.responseFormat)) return unsupported("response_format", "Inworld supports non-streaming text, json and verbose_json.");
	if (ir.languages?.length && (ir.languages.length > 1 || ir.language && ir.languages[0] !== ir.language)) return unsupported("languages", "Supply one language hint.");
	if (ir.diarize || ir.enableDiarization || ir.knownSpeakerNames?.length || ir.knownSpeakerReferences?.length) return unsupported("diarize", "Speaker diarization is unavailable.");
	if (ir.timestampGranularities?.length || ir.prompt !== undefined || ir.temperature !== undefined || ir.keywords?.length || ir.include?.length || ir.chunkingStrategy || ir.contextBias?.length || ir.transcriptMode || ir.outputContent) {
		return unsupported("file", "Inworld transcription supports a file and an optional language hint.");
	}
	const form = new FormData();
	const config = { modelId, audioEncoding: "AUTO_DETECT", language: ir.language ?? ir.languages?.[0] };
	form.append("transcribeConfig", new Blob([JSON.stringify(config)], { type: "application/json" }));
	form.append("file", ir.file, "audio");
	const result = await post(args, "stt/v1/transcribe", form);
	if (!result.upstream.ok) return { kind: "completed", ...result, bill: noCharge };
	const data = await result.upstream.clone().json().catch(() => null) as {
		transcription?: { transcript?: string; language?: string }; usage?: { transcribedAudioMs?: number };
	} | null;
	const text = data?.transcription?.transcript;
	const ms = Number(data?.usage?.transcribedAudioMs);
	if (typeof text !== "string" || !Number.isFinite(ms) || ms <= 0) return invalidResponse();
	const duration = ms / 1000;
	const usage = { input_audio_seconds: duration, input_audio_minutes: duration / 60, requests: 1 };
	return {
		kind: "completed", ...result, bill: { ...noCharge, usage },
		ir: { id: args.requestId, provider: args.providerId, model: ir.model, text, duration, language: data?.transcription?.language ?? config.language },
	};
};
