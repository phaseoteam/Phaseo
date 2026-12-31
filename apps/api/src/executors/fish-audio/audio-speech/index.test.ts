import { failIfEmpty } from "@executors/_shared/audio-stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFishSpeechBody, executor, utf8ByteLength } from "./index";
import { resolveProviderExecutor } from "@executors/index";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

const URL = "https://api.fish.audio/v1/tts";
const baseArgs = (ir: Record<string, unknown>, providerModelSlug = "s3-pro") => ({ ir: { model: "fish-audio/s3-pro", input: "Hello there", ...ir }, providerModelSlug, providerId: "fish-audio", endpoint: "audio.speech", requestId: "req", workspaceId: "ws", byokMeta: [], pricingCard: {}, meta: {} }) as any;

beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ FISH_AUDIO_API_KEY: "fish-key" }) }));
afterEach(teardownTestRuntime);

describe("fish-audio audio.speech", () => {
	it("uses the workspace key even when a managed key exists", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: new Response("sound", { headers: { "content-type": "audio/mpeg" } }) }]);
		try {
			const result = await executor({ ...baseArgs({ input: "Hello" }),
				byokMeta: [{ id: "workspace-key", providerId: "fish-audio", key: "customer-key", alwaysUse: true }],
			});
			expect(mock.calls[0].headers.Authorization).toBe("Bearer customer-key");
			expect(result).toMatchObject({ keySource: "byok", byokKeyId: "workspace-key" });
		} finally { mock.restore(); }
	});

	it("is registered", async () => {
		expect(await resolveProviderExecutor("fish-audio", "audio.speech")?.load()).toBe(executor);
	});

	it("sends JSON with the model header, streams the audio and bills UTF-8 bytes", async () => {
		const mock = installFetchMock([{
			match: url => url === URL,
			response: new Response("mp3-bytes", { status: 200, headers: { "content-type": "audio/mpeg", "x-request-id": "fish_req_1" } }),
		}]);
		try {
			const result = await executor(baseArgs({ input: "Héllo 😀", voice: "voice_123", speed: 1.25, responseFormat: "opus" }));
			expect(mock.calls[0].headers).toMatchObject({ Authorization: "Bearer fish-key", model: "s3-pro", "Content-Type": "application/json" });
			expect(mock.calls[0].bodyJson).toEqual({ text: "Héllo 😀", format: "opus", reference_id: "voice_123", prosody: { speed: 1.25 } });
			expect(result.kind).toBe("stream");
			// "Héllo 😀" is 6 + 1 + 4 = 11 UTF-8 bytes (é is 2 bytes, the emoji 4).
			expect(result.bill.usage).toMatchObject({ input_text_bytes: 11, requests: 1 });
			expect(result.bill.upstream_id).toBe("fish_req_1");
		} finally { mock.restore(); }
	});

	it("passes Fish Audio errors through without billing", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: jsonResponse({ status: 402, message: "No payment" }, { status: 402 }) }]);
		try {
			const result = await executor(baseArgs({}));
			expect(result.kind).toBe("completed");
			expect(result.upstream.status).toBe(402);
			expect(result.bill.usage).toBeUndefined();
		} finally { mock.restore(); }
	});

	it("refuses an unknown model rather than letting Fish fall back to s2.1-pro", async () => {
		const mock = installFetchMock([]);
		try {
			const result = await executor(baseArgs({}, "s9-pro"));
			expect(mock.calls).toHaveLength(0);
			expect(result.upstream.status).toBe(400);
			expect(result).toMatchObject({ terminal: true, localClientError: true });
		} finally { mock.restore(); }
	});

	it.each([
		[{ responseFormat: "aac" }, "response_format"],
		[{ format: "aac", responseFormat: "aac" }, "format"],
		[{ streamFormat: "sse" }, "stream_format"],
		[{ instructions: "Speak warmly" }, "instructions"],
		[{ speed: 3 }, "speed"],
		[{ vendor: { elevenlabs: { stability: 1 } } }, "vendor"],
	])("refuses %j", (ir, param) => {
		expect(buildFishSpeechBody({ model: "m", input: "x", ...ir } as any)).toMatchObject({ unsupported: param });
	});

	it("defaults to mp3 and omits the voice when none is given", () => {
		expect(buildFishSpeechBody({ model: "m", input: "x" } as any)).toEqual({ text: "x", format: "mp3" });
	});

	it("counts UTF-8 bytes, not characters", () => {
		expect(utf8ByteLength("abc")).toBe(3);
		expect(utf8ByteLength("日本")).toBe(6);
	});
});

describe("failIfEmpty", () => {
	const read = async (stream: ReadableStream<Uint8Array>) => {
		const reader = stream.getReader();
		const chunks: number[] = [];
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return chunks;
			chunks.push(value.byteLength);
		}
	};
	const from = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(c) { for (const chunk of chunks) c.enqueue(chunk); c.close(); } });

	it("errors a stream that ends before any audio, so billing is suppressed", async () => {
		await expect(read(failIfEmpty(from(), "Fish Audio"))).rejects.toThrow("without audio");
		await expect(read(failIfEmpty(from(new Uint8Array(0)), "Fish Audio"))).rejects.toThrow("without audio");
	});

	it("passes audio through unchanged", async () => {
		await expect(read(failIfEmpty(from(new Uint8Array(3), new Uint8Array(2)), "Fish Audio"))).resolves.toEqual([3, 2]);
	});
});
