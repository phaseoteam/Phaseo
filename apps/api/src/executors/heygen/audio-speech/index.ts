import { failIfEmpty } from "@executors/_shared/audio-stream";
import type { IRAudioSpeechRequest } from "@core/ir";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import type { ProviderExecutor } from "@executors/types";
import { resolveProviderKey } from "@providers/keys";

// https://developers.heygen.com/docs/voices/heygen-voice-speech.md
// Omitting the model selects paid speech. Accepted retries also consume the trial.
const model = "heygen-voice-1-turbo-free";

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRAudioSpeechRequest;
	const voice = typeof ir.voice === "string" ? ir.voice : ir.voice?.id;
	const bill = { cost_cents: 0, currency: "USD" };
	const unsupported = args.providerModelSlug !== model ? "model"
		: typeof voice !== "string" || !voice.trim() ? "voice (provide a HeyGen voice ID)"
		: !ir.input?.trim() || [...ir.input].length > 10_000 ? "input (1 to 10,000 characters)"
		: (ir.responseFormat ?? ir.format ?? "mp3") !== "mp3" ? "response_format (MP3 only)"
		: ir.streamFormat === "sse" ? "stream_format"
		: ir.instructions !== undefined ? "instructions"
		: ir.speed !== undefined && (!Number.isFinite(ir.speed) || ir.speed < 0.75 || ir.speed > 1.25) ? "speed (0.75 to 1.25)"
		: ir.rawRequest?.config && Object.keys(ir.rawRequest.config).length > 0 ? "config"
		: ir.vendor && Object.values(ir.vendor).some(value => value !== undefined) ? "vendor" : null;
	if (unsupported) return {
		kind: "completed", terminal: true, localClientError: true, bill,
		upstream: Response.json({ error: { type: "invalid_request_error", message: "Invalid HeyGen Turbo Free parameter: " + unsupported } }, { status: 400 }),
	};

	const key = resolveProviderKey({ ...args, forceGatewayKey: args.meta.forceGatewayKey }, () => undefined);
	const body = JSON.stringify({
		model, voice_id: voice?.trim(), text: ir.input, speed: ir.speed,
		output_format: { encoding: "mp3", sample_rate_hertz: 44100, bitrate_bps: 192000 },
	});
	const common = {
		keySource: key.source, byokKeyId: key.byokId, bill,
		...(args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest ? { mappedRequest: body } : {}),
	};
	let upstream: Response;
	try {
		upstream = await fetchUpstream(args, "https://api.heygen.com/v3/models/audio/tts/stream", {
			method: "POST", redirect: "manual",
			headers: { "X-Api-Key": key.key, "Content-Type": "application/json" },
			body,
		});
	} catch {
		return { kind: "completed", terminal: true, ...common, upstream: Response.json({
			error: { type: "upstream_error", message: "HeyGen may have consumed a free generation. Do not automatically retry." },
		}, { status: 502 }) };
	}
	if (!upstream.ok) return { kind: "completed", terminal: true, ...common, upstream };
	if (!upstream.body || !/^audio\/mpeg(?:;|$)/i.test(upstream.headers.get("content-type") ?? "")) {
		return { kind: "completed", terminal: true, ...common, upstream: Response.json({
			error: { type: "upstream_error", message: "HeyGen did not return MP3 audio." },
		}, { status: 502 }) };
	}
	const finalBill = { ...bill, usage: { requests: 1, input_characters: [...ir.input].length },
		upstream_id: upstream.headers.get("x-request-id") };
	const stream = failIfEmpty(upstream.body, "HeyGen");
	return { kind: "stream", ...common, upstream, stream, bill: finalBill, usageFinalizer: async () => finalBill };
};
