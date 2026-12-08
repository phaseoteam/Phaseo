// Purpose: Executor for fish-audio / audio-speech.
// Why: Fish Audio's TTS takes {text, reference_id, format, prosody, ...} as JSON with the model in a
// `model` header, and streams the audio back as chunked bytes.
// How: Maps the OpenAI speech fields it can honour, refuses the rest before the call, streams the
// audio through, and bills the UTF-8 bytes of the input text (Fish Audio bills UTF-8 bytes).

import type { IRAudioSpeechRequest } from "@core/ir";
import type { ExecutorResult, ProviderExecutor } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { FISH_AUDIO_SPEECH_MODELS, FISH_AUDIO_TTS_URL, resolveFishAudioKey } from "@providers/fish-audio/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

const FORMATS = new Set(["mp3", "wav", "pcm", "opus"]);

function refuse(param: string, message: string): ExecutorResult {
	return {
		kind: "completed",
		terminal: true,
		localClientError: true,
		upstream: Response.json({ error: { type: "invalid_request_error", code: "unsupported_parameter", param, message } }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

function voiceId(voice: IRAudioSpeechRequest["voice"]): string | undefined {
	if (typeof voice === "string") return voice.trim() || undefined;
	if (!voice || typeof voice !== "object") return undefined;
	return String(voice.id ?? voice.name ?? voice.voiceName ?? "").trim() || undefined;
}

/** The documented Fish Audio TTS body this request maps to, or the parameter it cannot honour. */
export function buildFishSpeechBody(ir: IRAudioSpeechRequest): Record<string, unknown> | { unsupported: string; message: string } {
	const format = ir.responseFormat ?? ir.format ?? "mp3";
	if (!FORMATS.has(format)) {
		// The surface copies `format` into responseFormat when response_format is absent.
		const field = ir.format !== undefined && ir.responseFormat === ir.format ? "format" : "response_format";
		return { unsupported: field, message: `Fish Audio speech supports ${field} mp3, wav, pcm or opus.` };
	}
	if (ir.streamFormat === "sse") return { unsupported: "stream_format", message: "Fish Audio speech streams raw audio only; stream_format sse is not supported." };
	if (ir.instructions !== undefined) return { unsupported: "instructions", message: "Fish Audio speech does not take instructions; put [bracket] cues or <emphasis> tags in the input instead." };
	if (ir.speed !== undefined && (ir.speed < 0.5 || ir.speed > 2)) return { unsupported: "speed", message: "Fish Audio speech speed must be between 0.5 and 2.0." };
	if (ir.vendor && Object.values(ir.vendor).some(value => value !== undefined)) return { unsupported: "vendor", message: "Fish Audio speech does not take vendor options." };
	const voice = voiceId(ir.voice);
	return {
		text: ir.input,
		format,
		...(voice ? { reference_id: voice } : {}),
		...(ir.speed !== undefined ? { prosody: { speed: ir.speed } } : {}),
	};
}

/** Fish Audio bills the UTF-8 encoded bytes of the text it synthesises. */
export function utf8ByteLength(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRAudioSpeechRequest;
	const model = args.providerModelSlug || "";
	// A missing or unknown model header silently falls back to s2.1-pro, billed as s2.1-pro.
	if (!FISH_AUDIO_SPEECH_MODELS.has(model)) return refuse("model", `Fish Audio speech does not serve model ${model || "(none)"}.`);
	const body = buildFishSpeechBody(ir);
	if ("unsupported" in body) return refuse(String(body.unsupported), String(body.message));

	const key = resolveFishAudioKey(args);
	let upstream: Response;
	try {
		upstream = await fetchUpstream(args, FISH_AUDIO_TTS_URL, {
			method: "POST",
			headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json", model, ...upstreamTestHeaders(args.meta) },
			body: JSON.stringify(body),
		});
	} catch {
		return {
			kind: "completed", terminal: true, keySource: key.source, byokKeyId: key.byokId,
			upstream: Response.json({ error: { type: "upstream_error", message: "Fish Audio speech outcome is uncertain; do not automatically resubmit." } }, { status: 502 }),
			bill: { cost_cents: 0, currency: "USD" },
		};
	}
	const usage = { input_text_bytes: utf8ByteLength(ir.input), requests: 1 };
	const bill = {
		cost_cents: 0,
		currency: "USD",
		usage: upstream.ok && upstream.body ? usage as any : undefined,
		upstream_id: upstream.headers.get("x-request-id"),
	};
	const common = {
		upstream, bill, keySource: key.source, byokKeyId: key.byokId,
		...(args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest ? { mappedRequest: JSON.stringify({ model, ...body }) } : {}),
	};
	if (!upstream.ok || !upstream.body) return { kind: "completed", ...common };
	return { kind: "stream", ...common, stream: failIfEmpty(upstream.body), usageFinalizer: async () => bill };
};

/** Errors a stream that ends before any audio byte, so the stream failure path suppresses billing. */
export function failIfEmpty(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
	const reader = source.getReader();
	let sawAudio = false;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const chunk = await reader.read();
			if (chunk.done) {
				if (sawAudio) controller.close();
				else controller.error(new Error("Fish Audio speech stream ended without audio"));
				return;
			}
			if (chunk.value?.byteLength) sawAudio = true;
			controller.enqueue(chunk.value);
		},
		async cancel(reason) {
			await reader.cancel(reason).catch(() => undefined);
		},
	});
}
