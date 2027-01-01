import { afterEach, beforeEach, expect, it } from "vitest";
import { AudioSpeechSchema } from "@core/schemas";
import { resolveProviderExecutor } from "@executors/index";
import type { ExecutorExecuteArgs } from "@executors/types";
import { decodeNonTextRequest } from "@pipeline/surfaces/non-text";
import { installFetchMock } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

const model = "heygen-voice-1-turbo-free";
const endpoint = "https://api.heygen.com/v3/models/audio/tts/stream";
const providerId = "heygen";
beforeEach(() => setupRuntimeFromEnv({ OPENAI_API_KEY: "unrelated" }));
afterEach(teardownTestRuntime);

function speak(options = {}, providerModelSlug = model, withKey = true, meta = {}) {
	return resolveProviderExecutor(providerId, "audio.speech")!({
		ir: decodeNonTextRequest("audio.speech", {
			model: "heygen/heygen-voice-1-turbo:free", input: "Hello", voice: "public-id", ...options,
		}),
		providerId, providerModelSlug, endpoint: "audio.speech", requestId: "test", workspaceId: "test",
		meta, pricingCard: {},
		byokMeta: withKey ? [{ id: "workspace", providerId, key: "customer", alwaysUse: true }] : [],
	} as unknown as ExecutorExecuteArgs);
}

it("requests raw MP3 explicitly and always sends the free model", async () => {
	const mock = installFetchMock([{
		match: (url, init) => url === endpoint && init?.redirect === "manual",
		response: new Response("audio", { headers: { "Content-Type": "audio/mpeg", "X-Request-Id": "request" } }),
	}]);
	try {
		const result = await speak({ speed: 1.1 });
		expect(result).not.toHaveProperty("mappedRequest");
		expect(mock.calls).toHaveLength(1);
		expect(mock.calls[0]).toMatchObject({ method: "POST", headers: { "X-Api-Key": "customer" } });
		expect(mock.calls[0].bodyJson).toEqual({
			model, text: "Hello", voice_id: "public-id", speed: 1.1,
			output_format: { encoding: "mp3", sample_rate_hertz: 44100, bitrate_bps: 192000 },
		});
		expect(result).toMatchObject({ keySource: "byok", byokKeyId: "workspace",
			bill: { cost_cents: 0, upstream_id: "request", usage: { requests: 1, input_characters: 5 } } });
		if (result.kind !== "stream") throw new Error("Expected audio");
		expect(await new Response(result.stream).text()).toBe("audio");
	} finally { mock.restore(); }
});

it.each(["returnUpstreamRequest", "echoUpstreamRequest"])("captures only the serialized body for %s", async flag => {
	const mock = installFetchMock([{ match: url => url === endpoint, response: new Response("audio", {
		headers: { "Content-Type": "audio/mpeg" },
	}) }]);
	try {
		const result = await speak({ config: {} }, model, true, { [flag]: true });
		expect(result.mappedRequest).toBe(mock.calls[0].bodyText);
		expect(result.mappedRequest).not.toContain("customer");
	} finally { mock.restore(); }
});

it("accepts 10,000 Unicode characters through the public speech schema and executor", async () => {
	const request = { model: "heygen/heygen-voice-1-turbo:free", voice: "public-id", input: "😀".repeat(10_000) };
	expect(AudioSpeechSchema.safeParse({ ...request, input: request.input + "x" }).success).toBe(false);
	expect(AudioSpeechSchema.safeParse({ ...request, model: "openai/tts-1", input: "x".repeat(4097) }).success).toBe(false);
	const mock = installFetchMock([{ match: url => url === endpoint, response: new Response("audio", {
		headers: { "Content-Type": "audio/mpeg" },
	}) }]);
	try {
		const result = await speak(AudioSpeechSchema.parse(request));
		expect(result.bill.usage).toMatchObject({ input_characters: 10_000 });
		expect(mock.calls[0].bodyJson.text).toBe(request.input);
	} finally { mock.restore(); }
});

it.each([{ google: { voice_name: "test" } }, { other: {} }])("rejects non-empty public config before dispatch", async config => {
	const request = AudioSpeechSchema.parse({ model: "heygen/heygen-voice-1-turbo:free", voice: "public-id", input: "Hi", config });
	const mock = installFetchMock([]);
	try {
		expect(await speak(request)).toMatchObject({ localClientError: true, upstream: { status: 400 } });
		expect(mock.calls).toHaveLength(0);
	} finally { mock.restore(); }
});

it("requires a HeyGen key and refuses missing or paid model IDs", async () => {
	const mock = installFetchMock([]);
	try {
		await expect(speak({}, model, false)).rejects.toThrow("heygen_key_missing");
		for (const id of ["", "heygen-voice-1", "heygen-voice-1-turbo"]) {
			expect((await speak({}, id)).localClientError).toBe(true);
		}
		expect(mock.calls).toHaveLength(0);
	} finally { mock.restore(); }
});

it.each([{ voice: "" }, { input: "a".repeat(10001) }, { response_format: "wav" },
	{ instructions: "sing" }, { speed: 2 }, { stream_format: "sse" }, { config: { elevenlabs: {} } }])(
	"rejects unsupported input locally (%#)", async options => {
		const mock = installFetchMock([]);
		try {
			expect(await speak(options)).toMatchObject({ localClientError: true, upstream: { status: 400 } });
			expect(mock.calls).toHaveLength(0);
		} finally { mock.restore(); }
	});

it.each([402, 429, 500, 307, 200, 0])("stops after one submission on status %i or lost response", async status => {
	const mock = installFetchMock([{ match: url => url === endpoint, response: () => {
		if (!status) throw new TypeError("lost response");
		return new Response("unexpected", { status });
	} }]);
	try {
		const result = await speak();
		expect(result).toMatchObject({ kind: "completed", terminal: true, upstream: { status: status >= 300 ? status : 502 } });
		expect(result.bill.usage).toBeUndefined();
		expect(mock.calls.map(call => call.bodyJson.model)).toEqual([model]);
	} finally { mock.restore(); }
});
