import { SseParser, type SseFrame } from "@core/sse-parser";
import * as z from "zod";
import { AudioSpeechSchema, AudioTranscriptionSchema } from "@core/schemas";
import { resolveOpenAITransport } from "../shared/openai-transport";
import { upstreamTestHeaders } from "../shared/testing";
import type { AdapterResult, ProviderExecuteArgs } from "../types";

function invalid(param: string, message = "Unsupported MOSS audio parameter."): AdapterResult {
	return {
		kind: "completed",
		upstream: Response.json({ error: { type: "invalid_request_error", param, message } }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

// An HTTP 200 can still contain a synthesis failure. Only finalize usage
// after both the MOSS completion event and a clean end of stream.
function validateSpeech(source: ReadableStream<Uint8Array>, fallback: number, sse: boolean) {
	const parser = sse ? new SseParser() : null;
	let characters: number | undefined;
	let complete = false;
	function inspect(frames: SseFrame[]) {
		for (const frame of frames) {
			if (frame.event === "error") throw new Error("moss_speech_error");
			if (!frame.dataLines || frame.data.trim() === "[DONE]") continue;
			const event = JSON.parse(frame.data);
			if (event.error || event.type === "error" || event.type === "speech.audio.error") {
				throw new Error("moss_speech_error");
			}
			if (event.type === "speech.audio.done" || frame.event === "speech.audio.done") {
				const count = event.usage?.input_characters;
				characters = Number.isSafeInteger(count) && count >= 0 ? count : fallback;
			}
		}
	}
	const validated = source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			if (parser) inspect(parser.pushBytes(chunk));
			else if (chunk.byteLength > 0) characters = fallback;
			controller.enqueue(chunk);
		},
		flush() {
			if (parser) inspect(parser.flush());
			if (characters == null) throw new Error("moss_speech_incomplete");
			complete = true;
		},
	}));
	// Keep backpressure during delivery. After a disconnect, drain only for
	// settlement and bound the wait if the provider never closes.
	const reader = validated.getReader();
	const usage = reader.closed.then(
		() => complete && characters != null ? { input_characters: characters } : null,
		() => null,
	);
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const chunk = await reader.read();
			if (cancelled) return;
			if (chunk.done) controller.close();
			else controller.enqueue(chunk.value);
		},
		async cancel() {
			cancelled = true;
			const timeout = setTimeout(() => void reader.cancel().catch(() => {}), 25_000);
			try {
				while (!(await reader.read()).done) {
					// Drop bytes once the client has disconnected.
				}
			} catch {
				// reader.closed already suppresses failed synthesis usage.
			} finally {
				clearTimeout(timeout);
			}
		},
	});
	return { stream, usage };
}

const singleSpeaker = new Set([
	"moss-tts-1.0-pro", "moss-tts-1.5-flash", "moss-tts-2.0-flash-preview", "moss-tts-2.0-pro-preview",
]);

// https://platform.moss.cn/en/docs/reference/speech and /speakers
export async function speech(args: ProviderExecuteArgs): Promise<AdapterResult> {
	const body = AudioSpeechSchema.parse(args.body);
	const model = args.providerModelSlug || body.model;
	const dialogue = model === "moss-ttsd-1.0";
	if (!dialogue && !singleSpeaker.has(model)) return invalid("model");
	if (body.instructions != null) return invalid("instructions");
	if (body.speed != null) return invalid("speed");
	const format = body.response_format ?? body.format ?? "mp3";
	if (format === "ogg") return invalid("format");
	const options = z.object({
		language: z.string().trim().min(1).optional(),
		voice_ids: z.array(z.string().trim().min(1)).min(1).optional(),
	}).strict().safeParse(body.config?.mosi ?? {});
	if (!options.success) return invalid("config.mosi");
	const { language, voice_ids } = options.data;
	const stream = body.stream_format === "sse" || (format === "pcm" && body.stream_format === "audio" && !dialogue && model !== "moss-tts-1.0-pro");
	if (stream && (dialogue || model === "moss-tts-1.0-pro" || format !== "pcm")) {
		return invalid("stream_format", "MOSS streaming requires PCM and a 1.5 or 2.0 speech model.");
	}
	if (language && (dialogue || model === "moss-tts-1.0-pro")) return invalid("config.mosi.language");
	const payload: Record<string, unknown> = { model, response_format: format };
	let text = body.input;
	if (dialogue) {
		if (body.voice != null) return invalid("voice", "Use config.mosi.voice_ids with one voice ID per dialogue line.");
		const lines = body.input.split(/\r?\n/);
		if (!voice_ids || voice_ids.length !== lines.length || lines.some(line => !line.trim())) {
			return invalid("config.mosi.voice_ids", "Provide one voice ID for each nonempty line of input.");
		}
		const ids = [...new Set(voice_ids)];
		if (ids.length > 2) return invalid("config.mosi.voice_ids", "MOSS dialogue supports up to two voices.");
		const speakers = ids.map((voice_id, i) => ({ id: "speaker" + (i + 1), voice_id }));
		payload.speakers = speakers;
		payload.segments = lines.map((text, i) => ({ speaker: speakers[ids.indexOf(voice_ids[i])].id, text }));
		text = lines.join("");
	} else {
		if (voice_ids) return invalid("config.mosi.voice_ids");
		const voice = typeof body.voice === "string" ? body.voice : body.voice?.id;
		if (!voice?.trim()) return invalid("voice", "Provide a MOSS voice ID.");
		Object.assign(payload, { input: text, voice_id: voice.trim(), language });
		if (stream) Object.assign(payload, { stream: true, stream_format: body.stream_format });
	}

	const path = dialogue ? "/audio/speech/speakers" : "/audio/speech";
	const { keyInfo, url, headers } = resolveOpenAITransport(args, path, {
		...upstreamTestHeaders(args.meta),
		...(dialogue ? { Platform: "moss-platform" } : {}),
	});
	const upstream = await (args.upstreamTiming?.fetch ?? fetch)(url, {
		method: "POST", headers, body: JSON.stringify(payload),
	});
	const auth = { keySource: keyInfo.source, byokKeyId: keyInfo.byokId };
	const bill = { cost_cents: 0, currency: "USD", upstream_id: upstream.headers.get("x-request-id") };
	if (!upstream.ok) return { kind: "completed", upstream, bill, ...auth };
	const mime = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
	const isAudio = mime?.startsWith("audio/") || mime === "application/octet-stream";
	if (!upstream.body || (body.stream_format === "sse" ? mime !== "text/event-stream" : !isAudio)) {
		await upstream.body?.cancel();
		return { kind: "completed", upstream: Response.json({ error: { message: "Expected MOSS audio." } }, { status: 502 }), bill, ...auth };
	}
	const audio = validateSpeech(upstream.body, Array.from(text).length, body.stream_format === "sse");
	return {
		kind: "stream", upstream, stream: audio.stream, bill, ...auth,
		usageFinalizer: async () => {
			const usage = await audio.usage;
			return usage ? { ...bill, usage } : null;
		},
	};
}

// https://platform.moss.cn/en/docs/reference/transcriptions
export async function transcribe(args: ProviderExecuteArgs): Promise<AdapterResult> {
	const body = AudioTranscriptionSchema.parse(args.body);
	const model = args.providerModelSlug || body.model;
	if (model !== "moss-transcribe-diarize-pro") return invalid("model");
	if (!body.file || body.file_url || body.file_id || body.s3_presigned_url) return invalid("file");
	if (body.stream) return invalid("stream");
	if (body.response_format && !["json", "text", "diarized_json"].includes(body.response_format)) return invalid("response_format");
	for (const key of ["language", "temperature", "context_bias", "prompt", "timestamp_granularities", "include", "chunking_strategy", "output_content"] as const) {
		if (body[key] != null) return invalid(key);
	}
	if (body.keywords && (body.keywords.length > 20 || body.keywords.some(term => Array.from(term).length > 30))) return invalid("keywords");
	const data = new FormData();
	data.append("model", model);
	data.append("file", body.file);
	if (body.keywords) data.append("keyterms", JSON.stringify(body.keywords));
	if (body.diarize || body.enable_diarization || body.response_format === "diarized_json") data.append("diarize", "true");
	// Always request JSON for usage. The gateway handles plain-text rendering.
	data.append("response_format", "json");
	const { keyInfo, url, headers } = resolveOpenAITransport(args, "/audio/transcriptions", upstreamTestHeaders(args.meta));
	delete headers["Content-Type"];
	const upstream = await (args.upstreamTiming?.fetch ?? fetch)(url, { method: "POST", headers, body: data });
	const auth = { keySource: keyInfo.source, byokKeyId: keyInfo.byokId };
	const bill = { cost_cents: 0, currency: "USD", upstream_id: upstream.headers.get("x-request-id") };
	if (!upstream.ok) return { kind: "completed", upstream, bill, ...auth };
	const result = await upstream.clone().json<{ text?: string; duration?: number; usage?: { input_audio_seconds?: number } }>().catch(() => null);
	// MOSS rounds usage.seconds up, so it cannot be used for per-second billing.
	const seconds = result?.usage?.input_audio_seconds ?? result?.duration;
	if (typeof result?.text !== "string" || typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
		return { kind: "completed", upstream: Response.json({ error: { message: "Missing MOSS transcript or duration." } }, { status: 502 }), bill, ...auth };
	}
	const usage = { input_audio_seconds: seconds };
	return { kind: "completed", upstream, normalized: { ...result, usage }, bill: { ...bill, usage }, ...auth };
}
