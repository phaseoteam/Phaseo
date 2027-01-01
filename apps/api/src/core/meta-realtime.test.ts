import { describe, expect, it, vi } from "vitest";
import { RealtimeRelayDurableObject } from "./realtime-relay-durable-object";
import { museAudio, museHandshake, museServerEvent } from "./meta-realtime";
import { canonicalModel, isDurationBilledRealtimeProvider, providerFromModel, realtimeMaxDurationSeconds } from "./realtime-sessions";

vi.mock("@/runtime/env", () => ({ configureRuntime: vi.fn(), getBindings: () => ({}) }));

const model = "muse-realtime-voice-1.0";

describe("Muse Realtime Voice", () => {
	it("limits routing to the supported voice model and bills connected time", () => {
		expect(providerFromModel("meta/" + model)).toBe("meta");
		expect(providerFromModel(model, "meta")).toBe("meta");
		expect(providerFromModel("meta/muse-spark", "meta")).toBeNull();
		expect(canonicalModel("meta", model)).toBe("meta/" + model);
		expect(isDurationBilledRealtimeProvider("meta")).toBe(true);
		expect(realtimeMaxDurationSeconds("meta")).toBe(3600);
	});
	it("requires server credentials and leaves paid delegation off", () => {
		expect(() => museHandshake("", model)).toThrow("meta_key_missing");
		expect(() => museHandshake("key", "other")).toThrow("unsupported");
		const config = museHandshake("test", model, "rain", "Speak briefly");
		expect(config.authorization.access_token).toBe("test");
		expect(config.session.audio.output).toEqual({ voice: "rain", format: { type: "audio/pcm", rate: 24000 } });
		expect(config.session).not.toHaveProperty("delegation");
	});
	it("wraps microphone events and unwraps speech and transcripts", () => {
		const event = museAudio("AQI=");
		expect(event.message).toEqual({ type: "input_audio_buffer.append", audio: "AQI=" });
		for (const type of ["response.output_audio.delta", "response.output_audio_transcript.delta"]) {
			expect(museServerEvent({ type, message: { type, delta: "abc" } })).toMatchObject({ type, delta: "abc" });
		}
	});
	it("suppresses setup details and upstream errors", () => {
		for (const type of ["session.created", "error"]) {
			expect(JSON.stringify(museServerEvent({ type, message: { authorization: "secret" } }))).not.toContain("secret");
		}
	});
});

it("waits for Meta acceptance, relays PCM and meters silence until disconnect", async () => {
	vi.useFakeTimers();
	try {
		const socket = { readyState: 1, bufferedAmount: 0, send: vi.fn(), accept: vi.fn(), addEventListener: vi.fn() };
		vi.stubGlobal("WebSocket", { OPEN: 1 });
		vi.stubGlobal("fetch", vi.fn(async () => ({ status: 101, webSocket: socket })));
		const relay = new RealtimeRelayDurableObject({} as any, { MODEL_API_KEY: "test-key" } as any) as any;
		relay.session = { provider: "meta", model_id: "meta/" + model, metadata: {}, voice: "rain" };
		relay.checkpointUsage = vi.fn();
		relay.maybePersistUsage = vi.fn();
		relay.resetIdleTimer = vi.fn();
		relay.sendClientRaw = vi.fn();
		const connecting = relay.connectProvider();
		await vi.advanceTimersByTimeAsync(0);
		expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual(museHandshake("test-key", model, "rain"));
		expect(relay.providerSetupComplete).toBe(false);
		await relay.handleUpstreamMessage(JSON.stringify({ type: "session.created", message: { authorization: "test-key" } }));
		await connecting;
		expect(JSON.stringify(relay.sendClientRaw.mock.calls)).not.toContain("test-key");
		relay.acceptingAudio = true;
		const audio = Buffer.alloc(1920).toString("base64");
		await relay.handleClientMessage(JSON.stringify({ type: "client.audio", audio }));
		expect(JSON.parse(socket.send.mock.calls[1][0]).message).toEqual({ type: "input_audio_buffer.append", audio });
		await vi.advanceTimersByTimeAsync(60_000);
		relay.refreshProviderSessionDuration();
		expect(relay.usage.audio_ms).toBe(60_000);
	} finally {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	}
});
