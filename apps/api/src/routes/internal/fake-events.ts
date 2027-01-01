import type { Context } from "hono";
import type { Env } from "@/runtime/types";
import { speechText } from "@core/fake-provider-operations";
import samples from "./fake-media.json";

export async function sampleEvents(c: Context<Env>, operation: string, model: string, prompt: string, stream: boolean, scenario: string, tokensPerSecond?: number) {
	const audio = operation === "audio.speech";
	const id = crypto.randomUUID();
	const reply = "Simulated reply to “" + prompt.slice(0, 240) + "”.";
	const paced = operation === "responses" && tokensPerSecond;
	const words = reply.match(paced ? /[\s\S]{1,4}/gu : /[\s\S]{1,8}/gu)!;
	const interval = paced ? 1000 / paced : 0;
	if (paced && !stream) await new Promise(resolve => setTimeout(resolve, interval * (words.length - 1)));
	const usage = { input_tokens: Math.ceil(prompt.length / 4), output_tokens: words.length };
	const frames: (Uint8Array | { type: string; [key: string]: unknown })[] = [];
	if (audio) {
		const speech = Uint8Array.from(atob(samples.speech), ch => ch.charCodeAt(0));
		c.header("x-sample-bytes", String(speech.length));
		c.header("Content-Type", "audio/mpeg");
		if (!stream) return c.body(speech);
		for (let i = 0; i < speech.length; i += 1024) frames.push(speech.slice(i, i + 1024));
	} else if (operation === "responses") {
		const message = { id: "msg_" + id, type: "message", role: "assistant", status: "completed",
			content: [{ type: "output_text", text: reply, annotations: [] }] };
		const response = { id: "resp_" + id, object: "response", model, provider: "fake-provider", status: "completed", output: [message],
			usage: { ...usage, total_tokens: usage.input_tokens + usage.output_tokens } };
		if (!stream) return c.json(response);
		const index = { item_id: message.id, output_index: 0, content_index: 0 };
		frames.push({ type: "response.created", response: { ...response, output: [], status: "in_progress", usage: null } },
			{ type: "response.output_item.added", output_index: 0, item: { ...message, content: [], status: "in_progress" } },
			{ type: "response.content_part.added", ...index, part: { ...message.content[0], text: "" } },
			...words.map(delta => ({ type: "response.output_text.delta", ...index, delta })),
			{ type: "response.output_text.done", ...index, text: reply },
			{ type: "response.content_part.done", ...index, part: message.content[0] },
			{ type: "response.output_item.done", output_index: 0, item: message },
			{ type: "response.completed", response });
	} else if (operation === "messages") {
		const message = { id: "msg_" + id, type: "message", role: "assistant", model, content: [{ type: "text", text: reply }],
			stop_reason: "end_turn", stop_sequence: null, usage };
		if (!stream) return c.json(message);
		frames.push({ type: "message_start", message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } } },
			{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
			...words.map(text => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
			{ type: "content_block_stop", index: 0 },
			{ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
			{ type: "message_stop" });
	} else {
		// Replay a single turn as SSE so tests need neither a microphone nor a provider session.
		frames.push({ type: "session.created", session: { id, model, format: "audio/mpeg" } },
			{ type: "response.created", response: { id, status: "in_progress" } });
		for (const delta of samples.speech.match(/.{1,1536}/g)!) frames.push({ type: "response.output_audio.delta", delta });
		frames.push({ type: "response.output_audio.done" }, { type: "response.output_audio_transcript.done", transcript: speechText },
			{ type: "response.done", response: { id, status: "completed" } });
	}

	const encoder = new TextEncoder();
	let index = 0;
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			// Headers, first token and terminal events add no artificial delay.
			const delay = paced ? (index > 3 && index < 3 + words.length ? interval : 0) : scenario === "slow" ? 175 : 55;
			if (delay) await new Promise(resolve => setTimeout(resolve, delay));
			if (cancelled) return;
			const frame = frames[index++];
			controller.enqueue(frame instanceof Uint8Array ? frame :
				encoder.encode("event: " + frame.type + "\ndata: " + JSON.stringify(frame) + "\n\n"));
			if (index === frames.length || (scenario === "interrupt" && index === 3)) controller.close();
		},
		cancel() { cancelled = true; },
	});
	if (!audio) c.header("Content-Type", "text/event-stream; charset=utf-8");
	return c.body(body);
}
