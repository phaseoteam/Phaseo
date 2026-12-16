import { describe, expect, it, vi } from "vitest";
import { addOpenAIUsage, connectWebSocket } from "./realtime-relay-durable-object";
import { canonicalVoiceEvent, voiceConnection, voiceSession } from "./realtime-voice-providers";
import { elevenLabsScribeProviderModel, isElevenLabsScribeRealtimeModel } from "./elevenlabs-scribe-realtime";
import { GoogleRealtimeEvents, liveSocketStart, realtimeControl } from "./realtime-compat";
import type { GatewayBindings } from "@/runtime/env.types";

const env = { AZURE_VOICE_RESOURCE: "voice-example", ALIBABA_REALTIME_WORKSPACE: "ws-example" } as GatewayBindings;

describe("realtime provider contracts", () => {
	it.each(["azure", "alibaba-cloud"] as const)("keeps %s credentials in upgrade headers", provider => {
		const connection = voiceConnection(provider, "model&override=true", "test-secret", env);
		const url = new URL(connection.url);
		expect(url.protocol).toBe("wss:");
		expect(url.searchParams.get("model")).toBe("model&override=true");
		expect(url.searchParams.has("override")).toBe(false);
		expect(connection.url).not.toContain("test-secret");
		expect(connection.headers.get(provider === "azure" ? "api-key" : "authorization"))
			.toBe(provider === "azure" ? "test-secret" : "Bearer test-secret");
		if (provider === "azure") expect(() => voiceConnection(provider, "test", "secret", {} as GatewayBindings)).toThrow();
		else expect(voiceConnection(provider, "test", "secret", {} as GatewayBindings).url)
			.toBe("wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=test");
		expect(() => voiceConnection(provider, "test", "secret", {
			AZURE_VOICE_RESOURCE: "example.org/", ALIBABA_REALTIME_WORKSPACE: "bad@host",
		} as GatewayBindings)).toThrow();
	});
	it("preserves provider credentials in the actual upgrade request", async () => {
		const fetcher = vi.fn(async (_url: string, _init: RequestInit) => ({ status: 101, webSocket: { accept: vi.fn() } }));
		vi.stubGlobal("fetch", fetcher);
		try {
			const { url, headers } = voiceConnection("alibaba-cloud", "test", "test-key", env);
			await connectWebSocket(url, { headers });
			const sent = new Headers(fetcher.mock.calls[0][1].headers);
			expect(sent.get("authorization")).toBe("Bearer test-key");
			expect(sent.get("upgrade")).toBe("websocket");
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it("charges text-only turns but excludes Qwen audio transcripts", () => {
		const text = addOpenAIUsage({}, { output_text_tokens: 4 }, "alibaba-cloud");
		const mixed = { output_token_details: { text_tokens: 8, audio_tokens: 20 } };
		expect(addOpenAIUsage(text, mixed, "alibaba-cloud")).toMatchObject({ output_text_tokens: 4, output_audio_tokens: 20 });
		expect(addOpenAIUsage(text, mixed, "openai")).toMatchObject({ output_text_tokens: 12, output_audio_tokens: 20 });
	});
	it("pins the negotiated rates to the relay meter", () => {
		expect(voiceSession("azure", "ava", undefined, "azure-realtime").session).toMatchObject({ input_audio_sampling_rate: 24000, voice: { type: "azure-realtime-native", name: "ava" } });
		expect(voiceSession("alibaba-cloud", "longanqian_v3.1").session).toMatchObject({
			voice: "longanqian_v3.1", input_audio_format: "pcm", output_audio_format: "pcm",
		});
		const update = { type: "session.update", session: { audio: { input: { format: { type: "audio/pcm", rate: 16000 } } } } };
		expect(realtimeControl(update, "azure")).toBeNull();
		expect(realtimeControl(update, "alibaba-cloud")).toBeTruthy();
		expect(canonicalVoiceEvent({ type: "response.audio.delta", delta: "AA==" }))
			.toEqual({ type: "response.output_audio.delta", delta: "AA==" });
	});
	it("translates telephony settings while rejecting hosted tools and unsupported formats", () => {
		const update = { type: "session.update", session: { audio: { input: { format: { type: "audio/pcmu" } } } } };
		expect(realtimeControl(update, "azure")).toMatchObject({ session: { input_audio_format: "g711_ulaw" } });
		expect(realtimeControl(update, "openai")).toEqual(update);
		expect(realtimeControl(update, "alibaba-cloud")).toBeNull();
		expect(realtimeControl({ type: "response.create", response: { tools: [{ type: "mcp" }] } }, "openai")).toBeNull();
		expect(liveSocketStart.safeParse({ type: "session.start", session: { store: true } }).success).toBe(false);
		expect(liveSocketStart.safeParse({ type: "session.start", session: { instructions: "Be brief" } }).success).toBe(true);
	});
	it("keeps both Scribe versions on the transcription adapter", () => {
		expect(isElevenLabsScribeRealtimeModel("elevenlabs/scribe-v2-realtime")).toBe(true);
		expect(elevenLabsScribeProviderModel("eleven-labs/scribe-v2-realtime")).toBe("scribe_v2_realtime");
		expect(elevenLabsScribeProviderModel("eleven-labs/scribe-v3-live")).toBe("scribe_v3_live");
	});
	it("preserves Gemini setup on resume and handles manual audio turns", () => {
		const client = new GoogleRealtimeEvents();
		const update = { type: "session.update", session: { instructions: "Be concise",
			tools: [{ type: "function", name: "lookup" }], audio: { input: { turn_detection: null } } } };
		expect(client.configure(update)).toBeNull();
		expect(client.configure(update)).toBe("session_already_configured");
		expect(client.setup({ sessionResumption: { handle: "resume" } })).toMatchObject({
			sessionResumption: { handle: "resume" }, tools: [{ functionDeclarations: [{ name: "lookup" }] }],
			systemInstruction: { parts: [{ text: "Be concise" }] },
			realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
		});
		expect(client.startAudio()).toBe(true);
		expect(client.startAudio()).toBe(false);
		expect(client.control({ type: "input_audio_buffer.commit" })).toEqual([{ realtimeInput: { activityEnd: {} } }]);
		expect(client.startAudio()).toBe(true);
	});
	it("submits text once and accepts results only for pending Google calls", () => {
		const client = new GoogleRealtimeEvents();
		expect(client.control({ type: "conversation.item.create", item: { type: "message", role: "user",
			content: [{ type: "input_text", text: "hello" }] } })).toEqual([]);
		expect(client.control({ type: "response.create" })).toEqual([{ realtimeInput: { text: "hello" } }]);
		expect(client.control({ type: "response.create" })).toBeNull();
		const result = { type: "conversation.item.create", item: { type: "function_call_output", call_id: "id", output: "42" } };
		expect(client.control(result)).toBeNull();
		const events = client.translate({ toolCall: { functionCalls: [{ id: "id", name: "lookup", args: {} }] } }, "session");
		expect(events.at(-1)).toMatchObject({ type: "response.done", response: { output: [{ call_id: "id" }] } });
		expect(client.control(result)).toEqual([{ toolResponse: { functionResponses: [
			{ id: "id", name: "lookup", response: { output: "42" } },
		] } }]);
		expect(client.control(result)).toBeNull();
	});
});
