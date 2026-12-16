import * as z from "zod";
import { azureVoice } from "./realtime-voice-providers";
import { LIVE_VOICES, liveFunctionToolSchema, LIVE_MAX_FUNCTION_TOOLS } from "./live-settings";

// Limit negotiation to formats the relay meters. Never forward arbitrary
// session fields, alternate models, hosted tools or embedded media.
const pcm = z.strictObject({ type: z.literal("audio/pcm"), rate: z.literal(24000) });
const inputPcm = pcm.extend({ rate: z.union([z.literal(16000), z.literal(24000)]) });
const g711 = z.strictObject({ type: z.enum(["audio/pcmu", "audio/pcma"]) });
const vad = z.strictObject({
	type: z.enum(["server_vad", "semantic_vad"]),
	eagerness: z.enum(["auto", "high", "medium", "low"]).optional(),
	prefix_padding_ms: z.number().int().min(0).max(5000).optional(),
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
const modalities = z.tuple([z.enum(["audio", "text"])]);
const session = z.strictObject({
	type: z.literal("realtime").optional(),
	instructions: z.string().max(4000).optional(),
	output_modalities: modalities.optional(),
	temperature: z.number().min(0).max(2).optional(),
	max_output_tokens: z.union([z.number().int().positive(), z.literal("inf")]).optional(),
	tools: z.array(tool).max(128).optional(),
	tool_choice: z.union([z.enum(["auto", "none", "required"]), z.strictObject({ type: z.literal("function"), name: z.string().min(1).max(64) })]).optional(),
	audio: z.strictObject({
		input: z.strictObject({
			format: z.union([inputPcm, g711]).optional(),
			transcription: z.strictObject({ language: z.string().max(32).optional(), prompt: z.string().max(1000).optional() }).nullable().optional(),
			turn_detection: vad.nullable().optional(),
			noise_reduction: z.strictObject({ type: z.enum(["near_field", "far_field"]) }).nullable().optional(),
		}).optional(),
		output: z.strictObject({ format: z.union([pcm, g711]).optional(), speed: z.number().min(0.25).max(1.5).optional(), voice: z.string().min(1).max(80).optional() }).optional(),
	}).optional(),
});
// The backend and model are authorized before upgrade. A native start can
// configure the voice and local functions but cannot change the billed route.
export const liveSocketStart = z.strictObject({
	type: z.literal("session.start"),
	event_id: z.string().max(256).optional(),
	session: z.strictObject({
		model: z.string().optional(),
		store: z.literal(false).optional(),
		instructions: z.string().max(4000).optional(),
		audio: z.strictObject({
			format: pcm.optional(),
			output: z.strictObject({ voice: z.enum(LIVE_VOICES) }).optional(),
		}).optional(),
		delegation: z.strictObject({
			type: z.literal("responses"),
			responses: z.strictObject({
				model: z.string().optional(),
				instructions: z.string().max(16000).optional(),
				tools: z.array(liveFunctionToolSchema).max(LIVE_MAX_FUNCTION_TOOLS).optional(),
			}),
		}).optional(),
	}),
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
	z.strictObject({ type: z.literal("response.create"), event_id, response: z.strictObject({
		instructions: z.string().max(4000).optional(), tools: z.array(tool).max(128).optional(),
		output_modalities: modalities.optional(),
	}).optional() }),
	z.strictObject({ type: z.literal("conversation.item.delete"), item_id: id, event_id }),
	z.strictObject({ type: z.literal("conversation.item.retrieve"), item_id: id, event_id }),
	z.strictObject({ type: z.literal("input_audio_buffer.clear"), event_id }),
	z.strictObject({ type: z.literal("input_audio_buffer.commit"), event_id }),
]);

export function realtimeControl(frame: unknown, provider: string, model?: string) {
	const result = controls.safeParse(frame);
	if (!result.success || provider === "google-ai-studio") return null;
	const event = result.data;
	if (event.type !== "session.update") return event;
	const input = event.session.audio?.input;
	const output = event.session.audio?.output;
	if (input?.format?.type === "audio/pcm" && input.format.rate !== (provider === "alibaba-cloud" ? 16000 : 24000)) return null;
	if ((input?.format && input.format.type !== "audio/pcm" || output?.format && output.format.type !== "audio/pcm")
		&& provider !== "openai" && provider !== "azure") return null;
	if (input?.transcription && !["elevenlabs", "spacex-ai", "x-ai"].includes(provider)) return null;
	if (provider === "azure" && output?.speed !== undefined) return null;
	if (provider === "openai") return event;
	if (provider === "elevenlabs") return event;
	if (!["spacex-ai", "x-ai", "azure", "alibaba-cloud"].includes(provider)) return null;
	const { audio, instructions, tools, tool_choice, temperature, max_output_tokens, output_modalities } = event.session;
	const beta = { instructions, tools, tool_choice, temperature, modalities: output_modalities,
		max_response_output_tokens: max_output_tokens, turn_detection: input?.turn_detection };
	if (provider === "azure") {
		const format = (type?: string) => type === "audio/pcmu" ? "g711_ulaw" : type === "audio/pcma" ? "g711_alaw" : type ? "pcm16" : undefined;
		return { ...event, session: { ...beta, voice: azureVoice(output?.voice, model), input_audio_format: format(input?.format?.type),
			input_audio_sampling_rate: input?.format ? input.format.type === "audio/pcm" ? 24000 : 8000 : undefined,
			output_audio_format: format(output?.format?.type), input_audio_noise_reduction: input?.noise_reduction } };
	}
	if (provider === "alibaba-cloud") return { ...event, session: { ...beta,
		voice: output?.voice, modalities: output_modalities?.includes("audio") ? ["audio", "text"] : output_modalities,
		input_audio_format: input?.format ? "pcm" : undefined, output_audio_format: output?.format ? "pcm" : undefined } };
	return { ...event, session: { ...beta, voice: output?.voice, input_audio_transcription: input?.transcription } };
}

export class GoogleRealtimeEvents {
	private responseId = "";
	private transcript = "";
	private settings?: z.infer<typeof session>;
	private readonly calls = new Map<string, string>();
	private text = "";
	private speaking = false;
	private configured = false;

	get manual() { return this.settings?.audio?.input?.turn_detection === null; }

	configure(frame: unknown) {
		if (this.configured) return "session_already_configured";
		if (frame) {
			const parsed = controls.safeParse(frame);
			if (!parsed.success || parsed.data.type !== "session.update") return "invalid_session";
			const settings = parsed.data.session;
			const input = settings.audio?.input?.format;
			const output = settings.audio?.output?.format;
			if (settings.tool_choice === "required" || typeof settings.tool_choice === "object"
				|| settings.audio?.input?.transcription || settings.output_modalities?.[0] === "text"
				|| (input && (input.type !== "audio/pcm" || input.rate !== 16000))
				|| (output && output.type !== "audio/pcm")) return "invalid_session";
			this.settings = settings;
		}
		this.configured = true;
		return null;
	}

	setup(base: Record<string, any>) {
		const settings = this.settings;
		if (!settings) return base;
		const detection = settings.audio?.input?.turn_detection;
		const voice = settings.audio?.output?.voice;
		const functions = settings.tool_choice === "none" ? [] : settings.tools ?? [];
		return {
			...base,
			generationConfig: {
				...base.generationConfig,
				...(voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } : {}),
				...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
				...(typeof settings.max_output_tokens === "number" ? { maxOutputTokens: settings.max_output_tokens } : {}),
			},
			...(settings.instructions ? { systemInstruction: { parts: [{ text: settings.instructions }] } } : {}),
			...(functions.length ? { tools: [{ functionDeclarations: functions.map(({ name, description, parameters }) =>
				({ name, description, parametersJsonSchema: parameters })) }] } : {}),
			...(this.manual ? { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } }
				: detection ? { realtimeInputConfig: { ...base.realtimeInputConfig, automaticActivityDetection: {
					...base.realtimeInputConfig.automaticActivityDetection,
					silenceDurationMs: detection.silence_duration_ms ?? 1100,
					prefixPaddingMs: detection.prefix_padding_ms ?? 300,
				} } } : {}),
		};
	}

	startAudio() {
		if (!this.manual || this.speaking) return false;
		this.speaking = true;
		return true;
	}

	control(frame: unknown): Record<string, unknown>[] | null {
		const parsed = controls.safeParse(frame);
		if (!parsed.success) return null;
		const command = parsed.data;
		switch (command.type) {
			case "input_audio_buffer.clear": return [];
			case "input_audio_buffer.commit":
				if (!this.manual || !this.speaking) return null;
				this.speaking = false;
				return [{ realtimeInput: { activityEnd: {} } }];
			case "conversation.item.create": {
				const item = command.item;
				if (item.type === "function_call_output") {
					const name = this.calls.get(item.call_id);
					if (!name) return null;
					this.calls.delete(item.call_id);
					return [{ toolResponse: { functionResponses: [{ id: item.call_id, name, response: { output: item.output } }] } }];
				}
				const text = this.text + item.content.map(part => part.text).join("\n") + "\n";
				if (text.length > 65536) return null;
				this.text = text;
				return [];
			}
			case "response.create": {
				if (command.response?.tools !== undefined) return null;
				const text = (this.text + (command.response?.instructions ?? "")).trim();
				if (!text) return null;
				this.text = "";
				return [{ realtimeInput: { text } }];
			}
			default: return null;
		}
	}

	translate(frame: Record<string, any>, sessionId: string) {
		const events: Record<string, unknown>[] = [];
		const emit = (type: string, data: Record<string, unknown>) =>
			events.push({ type, event_id: crypto.randomUUID(), ...data });
		if (frame.setupComplete) emit("session.updated", { session: { id: sessionId, type: "realtime" } });
		if (frame.error) emit("error", { error: { type: "server_error", code: "provider_error", message: "Provider error" } });
		for (const id of frame.toolCallCancellation?.ids ?? []) this.calls.delete(id);
		for (const call of frame.toolCall?.functionCalls ?? []) {
			if (!call.id || !call.name || this.calls.size >= 128 || this.calls.has(call.id)) continue;
			this.calls.set(call.id, call.name);
			const item = { type: "function_call", id: "item_" + call.id, call_id: call.id,
				name: call.name, arguments: JSON.stringify(call.args ?? {}), status: "completed" };
			const response_id = this.responseId || "resp_" + crypto.randomUUID();
			emit("response.function_call_arguments.done", { response_id, item_id: item.id,
				call_id: call.id, name: call.name, arguments: item.arguments, output_index: 0 });
			emit("response.output_item.done", { response_id, item, output_index: 0 });
			emit("response.done", { response: { id: response_id, status: "completed", output: [item] } });
			this.responseId = this.transcript = "";
		}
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
