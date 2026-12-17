// https://dev.meta.ai/docs/muse-realtime-voice
export function museHandshake(key: string | undefined, model: string, voice = "jade", instructions?: string) {
	if (!key?.trim()) throw new Error("meta_key_missing");
	if (model !== "muse-realtime-voice-1.0") throw new Error("meta_realtime_model_unsupported");
	const format = { type: "audio/pcm", rate: 24_000 };
	return {
		model,
		authorization: { access_token: key.trim() },
		session: {
			instructions,
			audio: {
				input: {
					format,
					turn_detection: {
						create_response: true,
						vad_settings: { type: "native_vad", endpointing_delay_ms: 600 },
					},
				},
				output: { format, voice },
			},
		},
	};
}

export function museAudio(audio: string) {
	const type = "input_audio_buffer.append";
	return { event_id: "evt_" + crypto.randomUUID().replaceAll("-", ""), type, message: { type, audio } };
}

export function museServerEvent(frame: Record<string, unknown> | null): Record<string, unknown> {
	const type = frame?.type;
	// Never echo the handshake or provider diagnostics containing credentials.
	if (type === "session.created") return { type, event_id: frame?.event_id };
	const message = frame?.message;
	if (typeof type !== "string" || type === "error" || !message || typeof message !== "object"
		|| Array.isArray(message) || ("type" in message && message.type !== type)) {
		return { type: "error", error: { message: "Meta realtime event failed" } };
	}
	return { ...message, type, event_id: frame?.event_id };
}
