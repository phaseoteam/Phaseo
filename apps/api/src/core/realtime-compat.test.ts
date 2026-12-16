import { describe, expect, it } from "vitest";
import { GoogleRealtimeEvents, realtimeControl } from "./realtime-compat";

describe("realtime compatibility", () => {
	it("accepts metered PCM, server VAD and function definitions", () => {
		const frame = { type: "session.update", session: { type: "realtime", tools: [{ type: "function", name: "lookup" }],
			audio: { input: { format: { type: "audio/pcm", rate: 24000 }, turn_detection: { type: "server_vad" } } } } };
		expect(realtimeControl(frame, "openai")).toEqual(frame);
		expect(realtimeControl(frame, "spacex-ai")).toMatchObject({ session: { turn_detection: { type: "server_vad" } } });
	});
	it.each([
		{ type: "session.update", session: { model: "other" } },
		{ type: "session.update", session: { audio: { input: { format: { type: "audio/pcm", rate: 8000 } } } } },
		{ type: "session.update", session: { tools: [{ type: "web_search" }] } },
		{ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_audio", audio: "AA==" }] } },
		{ type: "response.create", response: { input: [] } },
	])("rejects unmetered overrides %#", frame => expect(realtimeControl(frame, "openai")).toBeNull());
	it("converts Google audio and interruptions without leaking native handles", () => {
		const relay = new GoogleRealtimeEvents();
		const send = (serverContent: unknown) => relay.translate({ serverContent }, "s");
		expect(relay.translate({ sessionResumptionUpdate: { newHandle: "private" } }, "s")).toEqual([]);
		const start = send({ modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AA==" } }] } });
		expect(start[1]).toMatchObject({ type: "response.output_audio.delta", delta: "AA==" });
		const end = send({ interrupted: true });
		expect(end[0].type).toBe("input_audio_buffer.speech_started");
		expect(end.at(-1)).toMatchObject({ type: "response.done", response: { status: "cancelled", id: start[1].response_id } });
		expect(send({ turnComplete: true })).toEqual([]);
		expect(realtimeControl({ type: "response.cancel" }, "google-ai-studio")).toBeNull();
	});
});
