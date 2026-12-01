// Purpose: Executor for speechify / audio-speech.
// Why: Speechify's native TTS takes {input, voice_id, model, audio_format} and returns JSON with
// base64 audio_data and the billable character count.
// How: Maps the OpenAI speech fields it can honour, refuses the rest before the call, and bills
// Speechify's own billable_characters_count (SSML tags are not billed).

import type { IRAudioSpeechRequest, IRAudioSpeechResponse } from "@core/ir";
import type { ExecutorResult, ProviderExecutor } from "@executors/types";
import { resolveSpeechifyKey, SPEECHIFY_SPEECH_URL } from "@providers/speechify/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

const MIME_TYPES: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", aac: "audio/aac", pcm: "audio/pcm" };

function voiceId(voice: IRAudioSpeechRequest["voice"]): string | undefined {
	if (typeof voice === "string") return voice.trim() || undefined;
	if (!voice || typeof voice !== "object") return undefined;
	return String(voice.id ?? voice.name ?? voice.voiceName ?? "").trim() || undefined;
}

function refuse(message: string): ExecutorResult {
	return {
		kind: "completed",
		upstream: Response.json({ error: { message, type: "invalid_request_error" } }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRAudioSpeechRequest;
	const format = ir.responseFormat ?? ir.format ?? "mp3";
	const mimeType = MIME_TYPES[format];
	if (!mimeType) return refuse("Speechify speech supports response_format mp3, wav, aac or pcm.");
	const voice = voiceId(ir.voice);
	if (!voice) return refuse("Speechify speech needs a voice: a Speechify voice_id such as geffen_32.");
	const unsupported = ir.streamFormat === "sse" ? "stream_format" : ir.speed !== undefined ? "speed (use SSML prosody in input)" : ir.instructions !== undefined ? "instructions" : undefined;
	if (unsupported) return refuse(`Speechify speech does not support ${unsupported}.`);

	const key = resolveSpeechifyKey(args);
	const body = { input: ir.input, voice_id: voice, model: args.providerModelSlug || ir.model, audio_format: format };
	const upstream = await (args.upstreamTiming?.fetch ?? fetch)(SPEECHIFY_SPEECH_URL, {
		method: "POST",
		headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json", ...upstreamTestHeaders(args.meta) },
		body: JSON.stringify(body),
	});
	const mappedRequest = args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest ? JSON.stringify(body) : undefined;
	const common = { upstream, keySource: key.source, byokKeyId: key.byokId, mappedRequest };
	if (!upstream.ok) return { kind: "completed", ...common, bill: { cost_cents: 0, currency: "USD" } };

	const json = await upstream.clone().json().catch(() => null) as Record<string, any> | null;
	const audioData = typeof json?.audio_data === "string" ? json.audio_data : "";
	if (!audioData) {
		return {
			kind: "completed",
			...common,
			upstream: Response.json({ error: { message: "Speechify returned no audio.", type: "upstream_error" } }, { status: 502 }),
			bill: { cost_cents: 0, currency: "USD" },
		};
	}
	const billable = typeof json?.billable_characters_count === "number" ? json.billable_characters_count : Number.NaN;
	// Speechify reports the characters it bills (spoken text, SSML tags excluded). Without that
	// count, fall back to Unicode code points of the input rather than UTF-16 code units.
	const usage = { input_characters: Number.isFinite(billable) && billable >= 0 ? billable : [...ir.input].length, requests: 1 };
	// The JSON response carries speech marks too; keep only the scalar fields as the raw response.
	const rawResponse = { audio_format: json?.audio_format, billable_characters_count: json?.billable_characters_count };
	const response: IRAudioSpeechResponse = {
		id: args.requestId,
		model: ir.model,
		provider: args.providerId,
		audio: { data: audioData, mimeType },
		usage: usage as any,
		rawResponse,
	};
	return { kind: "completed", ...common, ir: response, bill: { cost_cents: 0, currency: "USD", usage: usage as any, finish_reason: null }, rawResponse };
};
