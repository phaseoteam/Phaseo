import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executor } from "./index";
import { resolveProviderExecutor } from "@executors/index";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

const URL = "https://api.speechify.ai/v1/audio/speech";
const baseArgs = (ir: Record<string, unknown>) => ({ ir: { model: "speechify/simba-3.5", input: "Hello <break time=\"1s\"/>", voice: "geffen_32", ...ir }, providerModelSlug: "simba-3.5", providerId: "speechify", endpoint: "audio.speech", requestId: "req", workspaceId: "ws", byokMeta: [], pricingCard: {}, meta: {} }) as any;

beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ SPEECHIFY_API_KEY: "sp-key" }) }));
afterEach(teardownTestRuntime);

describe("speechify audio.speech", () => {
	it("uses the workspace key even when a managed key exists", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: jsonResponse({ audio_data: btoa("sound"), billable_characters_count: 5 }) }]);
		try {
			const result = await executor({ ...baseArgs({ input: "Hello" }),
				byokMeta: [{ id: "workspace-key", providerId: "speechify", key: "customer-key", alwaysUse: true }],
			});
			expect(mock.calls[0].headers.Authorization).toBe("Bearer customer-key");
			expect(result).toMatchObject({ keySource: "byok", byokKeyId: "workspace-key" });
		} finally { mock.restore(); }
	});

	it("is registered", async () => {
		expect(await resolveProviderExecutor("speechify", "audio.speech")?.load()).toBe(executor);
	});

	it("maps the request, returns the decoded-ready audio and bills Speechify's character count", async () => {
		const mock = installFetchMock([{
			match: url => url === URL,
			response: jsonResponse({ audio_data: btoa("mp3-bytes"), audio_format: "mp3", billable_characters_count: 6, speech_marks: { chunks: [] } }),
		}]);
		try {
			const result = await executor(baseArgs({ responseFormat: "mp3" }));
			expect(mock.calls[0].headers).toMatchObject({ Authorization: "Bearer sp-key" });
			expect(mock.calls[0].bodyJson).toEqual({ input: "Hello <break time=\"1s\"/>", voice_id: "geffen_32", model: "simba-3.5", audio_format: "mp3" });
			expect(result.kind).toBe("completed");
			if (result.kind === "completed") {
				expect(result.ir).toMatchObject({ provider: "speechify", audio: { data: btoa("mp3-bytes"), mimeType: "audio/mpeg" } });
				expect(result.bill.usage).toMatchObject({ input_characters: 6, requests: 1 });
				expect(JSON.stringify(result.rawResponse)).not.toContain("speech_marks");
			}
		} finally { mock.restore(); }
	});

	it("falls back to Unicode code points when Speechify omits its character count", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: jsonResponse({ audio_data: "AA==", audio_format: "mp3" }) }]);
		try {
			const result = await executor(baseArgs({ input: "Hi 😀" }));
			expect(result.bill.usage).toMatchObject({ input_characters: 4 });
		} finally { mock.restore(); }
	});

	it("defaults to mp3 and accepts a voice object", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: jsonResponse({ audio_data: "AA==", audio_format: "mp3", billable_characters_count: 1 }) }]);
		try {
			await executor(baseArgs({ voice: { id: "cloned_1" } }));
			expect(mock.calls[0].bodyJson).toMatchObject({ voice_id: "cloned_1", audio_format: "mp3" });
		} finally { mock.restore(); }
	});

	it("turns a 200 without audio into a 502", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: jsonResponse({ audio_format: "mp3" }) }]);
		try {
			const result = await executor(baseArgs({}));
			expect(result.upstream.status).toBe(502);
			expect(result.bill.usage).toBeUndefined();
		} finally { mock.restore(); }
	});

	it.each([
		[{ voice: undefined }, "voice"],
		[{ responseFormat: "flac" }, "response_format"],
		[{ speed: 1.5 }, "speed"],
		[{ instructions: "calm" }, "instructions"],
		[{ streamFormat: "sse" }, "stream_format"],
	])("refuses %j before calling Speechify", async (extra, field) => {
		const mock = installFetchMock([]);
		try {
			const result = await executor(baseArgs(extra));
			expect(mock.calls).toHaveLength(0);
			expect(result.upstream.status).toBe(400);
			expect(JSON.stringify(await result.upstream.json())).toContain(field);
		} finally { mock.restore(); }
	});
});
