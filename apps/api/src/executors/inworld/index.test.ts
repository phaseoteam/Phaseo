import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveProviderExecutor } from "@executors/index";
import { installFetchMock, jsonResponse } from "../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../tests/helpers/runtime";
import { speech, transcription } from "./index";

beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ INWORLD_API_KEY: "test-key" }) }));
afterEach(teardownTestRuntime);

function args(providerModelSlug: string, ir: Record<string, unknown>) {
	return { providerId: "inworld", providerModelSlug, ir: { model: providerModelSlug, ...ir }, meta: {}, requestId: "req", byokMeta: [] } as any;
}

it.each(["inworld-tts-2", "inworld-tts-2-flash"])("synthesizes %s and uses the processed character count", async model => {
	expect(await resolveProviderExecutor("inworld", "audio.speech")?.load()).toBe(speech);
	const mock = installFetchMock([{
		match: url => url === "https://api.inworld.ai/tts/v1/voice",
		response: jsonResponse({ audioContent: "YWJj", usage: { processedCharactersCount: 3 } }),
	}]);
	try {
		const result = await speech(args(model, { input: "hello", voice: "Ashley", speed: 1.1 }));
		expect(mock.calls[0].headers.Authorization).toBe("Basic test-key");
		expect(mock.calls[0].bodyJson).toEqual({ modelId: model, text: "hello", voiceId: "Ashley", audioConfig: { audioEncoding: "MP3", speakingRate: 1.1 } });
		expect(result).toMatchObject({ ir: { audio: { data: "YWJj", mimeType: "audio/mpeg" } }, bill: { usage: { input_characters: 3 } } });
	} finally { mock.restore(); }
});

it.each(["inworld/inworld-stt-1.5", "inworld/inworld-stt-1"])("transcribes multipart audio with %s and meters milliseconds", async model => {
	expect(await resolveProviderExecutor("inworld", "audio.transcription")?.load()).toBe(transcription);
	let form!: FormData;
	const mock = installFetchMock([{
		match: (url, init) => { form = init?.body as FormData; return url === "https://api.inworld.ai/stt/v1/transcribe"; },
		response: jsonResponse({ transcription: { transcript: "hi" }, usage: { transcribedAudioMs: 1500 } }),
	}]);
	try {
		const result = await transcription(args(model, { file: new Blob(["wav"]), language: "en" }));
		expect(JSON.parse(await (form.get("transcribeConfig") as Blob).text())).toEqual({ modelId: model, language: "en", audioEncoding: "AUTO_DETECT" });
		expect(await (form.get("file") as Blob).text()).toBe("wav");
		expect(result).toMatchObject({ ir: { text: "hi", duration: 1.5 }, bill: { usage: { input_audio_seconds: 1.5 } } });
	} finally { mock.restore(); }
});

it("rejects unsupported parameters before sending audio", async () => {
	expect((await speech(args("inworld-tts-2", { input: "hi", voice: "Ashley", speed: 2 }))).upstream.status).toBe(400);
	expect((await transcription(args("inworld/inworld-stt-1.5", { file: new Blob(["wav"]), diarize: true }))).upstream.status).toBe(400);
});

it.each([200, 429])("does not charge for missing audio or an upstream error (%s)", async status => {
	const mock = installFetchMock([{ match: () => true, response: jsonResponse({}, { status }) }]);
	try {
		const result = await speech(args("inworld-tts-2", { input: "hi", voice: "Ashley" }));
		expect(result.upstream.status).toBe(status === 200 ? 502 : status);
		expect(result.bill.usage).toBeUndefined();
	} finally { mock.restore(); }
});
