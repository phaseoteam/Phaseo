import * as z from "zod";

// Only PCM16 can pass through the relay's duration meter. Never forward arbitrary
// session fields, alternate models, hosted tools or embedded media.
const pcm = z.strictObject({ type: z.literal("audio/pcm"), rate: z.literal(24000) });
const vad = z.strictObject({
	type: z.literal("server_vad"),
	interrupt_response: z.boolean().optional(),
	create_response: z.boolean().optional(),
	silence_duration_ms: z.number().int().min(100).max(5000).optional(),
	threshold: z.number().min(0).max(1).optional(),
});
const tool = z.strictObject({
	type: z.literal("function"), name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
	description: z.string().max(1024).optional(),
	parameters: z.record(z.string(), z.unknown()).optional(),
});
const session = z.strictObject({
	type: z.literal("realtime").optional(),
	instructions: z.string().max(4000).optional(),
	output_modalities: z.tuple([z.literal("audio")]).optional(),
	tools: z.array(tool).max(16).optional(),
	tool_choice: z.enum(["auto", "none", "required"]).optional(),
	audio: z.strictObject({
		input: z.strictObject({ format: pcm.optional(), turn_detection: vad.nullable().optional() }).optional(),
		output: z.strictObject({ format: pcm.optional(), voice: z.string().min(1).max(80).optional() }).optional(),
	}).optional(),
});
const id = z.string().min(1).max(256);
const event_id = id.optional();
const controls = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("session.update"), session, event_id }),
	z.strictObject({ type: z.literal("conversation.item.create"), event_id, item: z.union([
		z.strictObject({ type: z.literal("message"), role: z.literal("user"),
			content: z.array(z.strictObject({ type: z.literal("input_text"), text: z.string().max(8192) })).min(1).max(8) }),
		z.strictObject({ type: z.literal("function_call_output"), call_id: id, output: z.string().max(65536) }),
	]) }),
	z.strictObject({ type: z.literal("conversation.item.truncate"), item_id: id,
		content_index: z.number().int().nonnegative(), audio_end_ms: z.number().int().nonnegative(), event_id }),
	z.strictObject({ type: z.literal("response.cancel"), response_id: id.optional(), event_id }),
	z.strictObject({ type: z.literal("response.create"), event_id }),
	z.strictObject({ type: z.literal("input_audio_buffer.clear"), event_id }),
	z.strictObject({ type: z.literal("input_audio_buffer.commit"), event_id }),
]);

export function realtimeControl(frame: unknown, provider: string) {
	const result = controls.safeParse(frame);
	if (!result.success || provider === "google-ai-studio") return null;
	const event = result.data;
	if (event.type !== "session.update" || provider === "openai") return event;
	if (provider !== "spacex-ai" && provider !== "x-ai") return null;
	const { audio, instructions, tools, tool_choice } = event.session;
	return { ...event, session: { instructions, tools, tool_choice,
		voice: audio?.output?.voice, turn_detection: audio?.input?.turn_detection } };
}

export class GoogleRealtimeEvents {
	private responseId = "";
	private transcript = "";

	translate(frame: Record<string, any>, sessionId: string) {
		const events: Record<string, unknown>[] = [];
		const emit = (type: string, data: Record<string, unknown>) =>
			events.push({ type, event_id: crypto.randomUUID(), ...data });
		if (frame.setupComplete) emit("session.created", { session: { id: sessionId, type: "realtime" } });
		if (frame.error) emit("error", { error: { type: "server_error", code: "provider_error", message: "Provider error" } });
		const turn = frame.serverContent;
		if (!turn) return events;
		if (turn.interrupted) emit("input_audio_buffer.speech_started", {});
		if (turn.inputTranscription?.text) emit("conversation.item.input_audio_transcription.delta", { delta: turn.inputTranscription.text });
		const parts = turn.modelTurn?.parts ?? [];
		if (!this.responseId && (parts.length || turn.outputTranscription?.text)) {
			this.responseId = "resp_" + crypto.randomUUID();
			emit("response.created", { response: { id: this.responseId, status: "in_progress", output: [] } });
		}
		if (!this.responseId) return events;
		const position = { response_id: this.responseId, item_id: "item_" + this.responseId, output_index: 0, content_index: 0 };
		for (const part of parts) {
			if (part.inlineData?.mimeType?.startsWith("audio/pcm") && part.inlineData.data)
				emit("response.output_audio.delta", { ...position, delta: part.inlineData.data });
			if (part.text && !part.thought) emit("response.output_text.delta", { ...position, delta: part.text });
		}
		if (turn.outputTranscription?.text) {
			this.transcript += turn.outputTranscription.text;
			emit("response.output_audio_transcript.delta", { ...position, delta: turn.outputTranscription.text });
		}
		if (turn.interrupted || turn.turnComplete) {
			if (this.transcript) emit("response.output_audio_transcript.done", { ...position, transcript: this.transcript });
			emit("response.output_audio.done", position);
			emit("response.done", { response: { id: this.responseId, status: turn.interrupted ? "cancelled" : "completed", output: [] } });
			this.responseId = this.transcript = "";
		}
		return events;
	}
}
