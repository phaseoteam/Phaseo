// Purpose: Executor for assemblyai / audio-speech.
// Why: AssemblyAI's TTS has an OpenAI-shaped speech route on its own host.
// How: Sends the OpenAI speech fields it documents and streams the audio back. Fields it does not
// document (speed, instructions, aac/flac/opus, SSE events) are refused before the call.

import type { IRAudioSpeechRequest } from "@core/ir";
import type { ExecutorResult, ProviderExecutor } from "@executors/types";
import { ASSEMBLYAI_TTS_SPEECH_URL, resolveAssemblyAIKey } from "@providers/assemblyai/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

const FORMATS = new Set(["mp3", "wav", "pcm"]);

function voiceValue(voice: IRAudioSpeechRequest["voice"]): string | { id: string } | undefined {
	if (typeof voice === "string") return voice.trim() || undefined;
	const id = voice && typeof voice === "object" ? String(voice.id ?? "").trim() : "";
	return id ? { id } : undefined;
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
	if (!FORMATS.has(format)) return refuse("AssemblyAI speech supports response_format mp3, wav or pcm.");
	const unsupported = ir.streamFormat === "sse" ? "stream_format" : ir.speed !== undefined ? "speed" : ir.instructions !== undefined ? "instructions" : undefined;
	if (unsupported) return refuse(`AssemblyAI speech does not support ${unsupported}.`);

	const key = resolveAssemblyAIKey(args);
	const voice = voiceValue(ir.voice);
	const body = {
		model: args.providerModelSlug || ir.model,
		input: ir.input,
		...(voice ? { voice } : {}),
		response_format: format,
	};
	const upstream = await (args.upstreamTiming?.fetch ?? fetch)(ASSEMBLYAI_TTS_SPEECH_URL, {
		method: "POST",
		headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json", ...upstreamTestHeaders(args.meta) },
		body: JSON.stringify(body),
	});
	// AssemblyAI bills Unicode code points of the submitted text, not UTF-16 code units.
	const bill = { cost_cents: 0, currency: "USD", usage: upstream.ok ? { input_characters: [...ir.input].length, requests: 1 } : undefined };
	const common = {
		upstream,
		bill,
		keySource: key.source,
		byokKeyId: key.byokId,
		mappedRequest: args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest ? JSON.stringify(body) : undefined,
	};
	if (!upstream.ok || !upstream.body) return { kind: "completed", ...common };
	return { kind: "stream", ...common, stream: upstream.body, usageFinalizer: async () => bill };
};
