import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executor } from "./index";
import { resolveProviderExecutor } from "@executors/index";
import { installFetchMock } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

const URL = "https://tts.us.assemblyai.com/v1/openai/audio/speech";
const baseArgs = (ir: Record<string, unknown>) => ({ ir: { model: "assemblyai/tts-en", input: "hello", ...ir }, providerModelSlug: "assemblyai-tts-en", providerId: "assemblyai", endpoint: "audio.speech", requestId: "req", workspaceId: "ws", byokMeta: [], pricingCard: {}, meta: {} }) as any;

beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ ASSEMBLYAI_API_KEY: "aai-key" }) }));
afterEach(teardownTestRuntime);

describe("assemblyai audio.speech", () => {
	it("sends the workspace key and the requested TTS model", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: new Response("sound", { headers: { "content-type": "audio/mpeg" } }) }]);
		try {
			const result = await executor({
				...baseArgs({ voice: "aai-kyla" }),
				providerModelSlug: "assemblyai-tts-1-1",
				byokMeta: [{ id: "workspace-key", providerId: "assemblyai", key: "customer-key", alwaysUse: true }],
			});
			expect(mock.calls[0].headers.Authorization).toBe("Bearer customer-key");
			expect(mock.calls[0].bodyJson).toMatchObject({ model: "assemblyai-tts-1-1" });
			expect(result).toMatchObject({ keySource: "byok", byokKeyId: "workspace-key" });
		} finally { mock.restore(); }
	});

	it("is registered", async () => {
		expect(await resolveProviderExecutor("assemblyai", "audio.speech")?.load()).toBe(executor);
	});

	it("streams the audio from the OpenAI-shaped route with the bundled key and bills characters", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: new Response("mp3-bytes", { headers: { "Content-Type": "audio/mpeg" } }) }]);
		try {
			const result = await executor(baseArgs({ voice: "aai-kyla", responseFormat: "mp3" }));
			expect(mock.calls[0].headers).toMatchObject({ Authorization: "Bearer aai-key" });
			expect(mock.calls[0].bodyJson).toEqual({ model: "assemblyai-tts-en", input: "hello", voice: "aai-kyla", response_format: "mp3" });
			expect(result.kind).toBe("stream");
			if (result.kind === "stream") expect(await new Response(result.stream).text()).toBe("mp3-bytes");
			expect(result.bill.usage).toMatchObject({ input_characters: 5 });
		} finally { mock.restore(); }
	});

	it("bills Unicode code points, not UTF-16 code units", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: new Response("mp3") }]);
		try {
			// "Hello 😀" is 8 UTF-16 code units but 7 code points; the flag is 2 code points.
			const result = await executor(baseArgs({ input: "Hello 😀🇬🇧" }));
			expect(result.bill.usage).toMatchObject({ input_characters: 9 });
		} finally { mock.restore(); }
	});

	it("sends a cloned voice as an object", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: new Response("pcm") }]);
		try {
			await executor(baseArgs({ voice: { id: "my-clone" }, responseFormat: "pcm" }));
			expect(mock.calls[0].bodyJson).toMatchObject({ voice: { id: "my-clone" }, response_format: "pcm" });
		} finally { mock.restore(); }
	});

	it.each([
		[{ responseFormat: "opus" }, "response_format"],
		[{ speed: 1.2 }, "speed"],
		[{ instructions: "whisper" }, "instructions"],
		[{ streamFormat: "sse" }, "stream_format"],
	])("refuses %j before calling AssemblyAI", async (extra, field) => {
		const mock = installFetchMock([]);
		try {
			const result = await executor(baseArgs(extra));
			expect(mock.calls).toHaveLength(0);
			expect(result.upstream.status).toBe(400);
			expect(JSON.stringify(await result.upstream.json())).toContain(field);
		} finally { mock.restore(); }
	});

	it("reports assemblyai_key_missing without a key", async () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({});
		await expect(executor(baseArgs({}))).rejects.toMatchObject({ code: "assemblyai_key_missing" });
	});
});
