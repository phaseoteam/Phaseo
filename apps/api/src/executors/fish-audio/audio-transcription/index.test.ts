import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFishTranscriptionFields, executor } from "./index";
import { resolveProviderExecutor } from "@executors/index";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

const URL = "https://api.fish.audio/v1/asr";
const audio = new Blob(["RIFF....WAVE"], { type: "audio/wav" });
const baseArgs = (ir: Record<string, unknown>, providerModelSlug = "transcribe-2-pro") => ({ ir: { model: "fish-audio/transcribe-2-pro", file: audio, ...ir }, providerModelSlug, providerId: "fish-audio", endpoint: "audio.transcription", requestId: "req", workspaceId: "ws", byokMeta: [], pricingCard: {}, meta: {} }) as any;

beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ FISH_AUDIO_API_KEY: "fish-key" }) }));
afterEach(teardownTestRuntime);

describe("fish-audio audio.transcription", () => {
	it("is registered", async () => {
		expect(await resolveProviderExecutor("fish-audio", "audio.transcription")?.load()).toBe(executor);
	});

	it("uploads multipart audio with the model header, maps fields and bills the reported duration", async () => {
		let form: FormData | null = null;
		const mock = installFetchMock([{
			match: (url, init) => { form = init?.body as FormData; return url === URL; },
			response: jsonResponse({
				text: "<|speaker:0|>Hi there <|speaker:1|>Hello",
				duration: 90,
				segments: [{ text: "Hi", start: 0.1, end: 0.4 }, { text: "there", start: 0.45, end: 0.9 }],
				speaker_turns: [{ speaker: "speaker:0", text: "Hi there", start: 0.1, end: 0.9 }, { speaker: "speaker:1", text: "Hello", start: 1, end: 1.5 }],
				language: "English",
				language_code: "en",
				request_id: "fish_req_1",
			}),
		}]);
		try {
			const result = await executor(baseArgs({ language: "en", keywords: ["Phaseo"], diarize: true, timestampGranularities: ["word"] }));
			expect(mock.calls[0].headers).toMatchObject({ Authorization: "Bearer fish-key", model: "transcribe-2-pro" });
			expect((form!.get("audio") as Blob).size).toBe(audio.size);
			expect(form!.get("language")).toBe("en");
			expect(form!.get("ignore_timestamps")).toBe("false");
			expect(form!.get("diarize")).toBe("true");
			expect(form!.getAll("keyterms")).toEqual(["Phaseo"]);
			expect(result.kind).toBe("completed");
			if (result.kind === "completed") {
				expect(result.ir).toMatchObject({
					nativeId: "fish_req_1",
					language: "en",
					duration: 90,
					words: [{ word: "Hi", start: 0.1, end: 0.4 }, { word: "there", start: 0.45, end: 0.9 }],
					segments: [{ speaker: "0", text: "Hi there" }, { speaker: "1", text: "Hello" }],
				});
				expect(result.bill.usage).toMatchObject({ input_audio_seconds: 90, input_audio_minutes: 1.5, requests: 1 });
				expect(result.bill.upstream_id).toBe("fish_req_1");
			}
		} finally { mock.restore(); }
	});

	it("keeps timestamps off and diarization explicitly off for a plain Pro request", () => {
		expect(buildFishTranscriptionFields({ model: "m" } as any, "transcribe-2-pro")).toEqual({ fields: [["ignore_timestamps", "true"], ["diarize", "false"]], wantsTimestamps: false, wantsDiarization: false });
	});

	it("does not send diarize to transcribe-1, and refuses diarization there", () => {
		expect(buildFishTranscriptionFields({ model: "m" } as any, "transcribe-1")).toEqual({ fields: [["ignore_timestamps", "true"]], wantsTimestamps: false, wantsDiarization: false });
		for (const ir of [{ diarize: true }, { enableDiarization: true }, { responseFormat: "diarized_json" }]) {
			expect(buildFishTranscriptionFields({ model: "m", ...ir } as any, "transcribe-1")).toMatchObject({ unsupported: expect.stringContaining("diarization") });
		}
	});

	it("checks the combined keywords and context_bias list against Fish limits", () => {
		const keywords = Array.from({ length: 128 }, (_, i) => `term${i}`);
		expect(buildFishTranscriptionFields({ model: "m", keywords } as any, "transcribe-2-pro")).not.toHaveProperty("unsupported");
		expect(buildFishTranscriptionFields({ model: "m", keywords, contextBias: ["extra"] } as any, "transcribe-2-pro")).toMatchObject({ unsupported: "keywords" });
		expect(buildFishTranscriptionFields({ model: "m", contextBias: ["x".repeat(51)] } as any, "transcribe-2-pro")).toMatchObject({ unsupported: "keywords" });
		expect(buildFishTranscriptionFields({ model: "m", contextBias: ["Smith, John"] } as any, "transcribe-2-pro")).toMatchObject({ unsupported: "keywords" });
	});

	it("passes Fish Audio errors through without billing", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: jsonResponse({ status: 400, code: "audio_too_short", message: "Too short" }, { status: 400 }) }]);
		try {
			const result = await executor(baseArgs({}));
			expect(result.upstream.status).toBe(400);
			expect(result.bill.usage).toBeUndefined();
		} finally { mock.restore(); }
	});

	it("refuses an unknown model rather than letting Fish fall back to transcribe-1", async () => {
		const mock = installFetchMock([]);
		try {
			const result = await executor(baseArgs({}, "transcribe-stream-2"));
			expect(mock.calls).toHaveLength(0);
			expect(result.upstream.status).toBe(400);
			expect(result).toMatchObject({ terminal: true, localClientError: true });
		} finally { mock.restore(); }
	});

	it("refuses keyterms on models that ignore them", () => {
		expect(buildFishTranscriptionFields({ model: "m", keywords: ["Phaseo"] } as any, "transcribe-1")).toMatchObject({ unsupported: expect.stringContaining("keywords") });
	});

	it.each([
		[{ stream: true }, "stream"],
		[{ temperature: 0.2 }, "temperature"],
		[{ prompt: "A call" }, "prompt"],
		[{ include: ["logprobs"] }, "include"],
		[{ fileId: "file_1" }, "file_id"],
		[{ chunkingStrategy: "auto" }, "chunking_strategy"],
		[{ languages: ["en", "es"] }, "more than one language"],
		[{ responseFormat: "srt" }, "response_format srt"],
		[{ responseFormat: "vtt" }, "response_format vtt"],
		[{ timestampGranularities: ["segment"] }, "timestamp_granularities segment"],
		[{ timestampGranularities: ["word", "segment"] }, "timestamp_granularities segment"],
	])("refuses %j", (ir, param) => {
		expect(buildFishTranscriptionFields({ model: "m", ...ir } as any, "transcribe-2-pro")).toMatchObject({ unsupported: expect.stringContaining(param) });
	});

	it("allows segment timestamps when diarizing, since speaker turns carry start and end", () => {
		expect(buildFishTranscriptionFields({ model: "m", timestampGranularities: ["segment"], diarize: true } as any, "transcribe-2-pro"))
			.toMatchObject({ wantsTimestamps: true, wantsDiarization: true });
	});
});
