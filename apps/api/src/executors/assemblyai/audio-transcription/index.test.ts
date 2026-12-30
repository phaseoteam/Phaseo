import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSyncConfig, executor } from "./index";
import { resolveProviderExecutor } from "@executors/index";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

const URL = "https://sync.assemblyai.com/v1/transcribe";
const audio = new Blob(["RIFF....WAVE"], { type: "audio/wav" });
const baseArgs = (ir: Record<string, unknown>) => ({ ir: { model: "assemblyai/universal-3-6-pro", file: audio, ...ir }, providerModelSlug: "universal-3-6-pro", providerId: "assemblyai", endpoint: "audio.transcription", requestId: "req", workspaceId: "ws", byokMeta: [], pricingCard: {}, meta: {} }) as any;

beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ ASSEMBLYAI_API_KEY: "aai-key" }) }));
afterEach(teardownTestRuntime);

describe("assemblyai audio.transcription", () => {
	it("is registered", async () => {
		expect(await resolveProviderExecutor("assemblyai", "audio.transcription")?.load()).toBe(executor);
	});

	it("uploads multipart audio with the raw key and model header, and bills the reported duration", async () => {
		let form: FormData | null = null;
		const mock = installFetchMock([{
			match: (url, init) => {
				form = init?.body as FormData;
				return url === URL;
			},
			response: jsonResponse({
				text: "Hi there",
				words: [{ text: "Hi", confidence: 0.9, start: 100, end: 400 }, { text: "there", confidence: 0.9, start: 450, end: 900 }],
				confidence: 0.9,
				audio_duration_ms: 90_000,
				session_id: "sess_1",
			}),
		}]);
		try {
			const result = await executor(baseArgs({ language: "en", prompt: "A call", timestampGranularities: ["word"] }));
			expect(mock.calls[0].headers).toMatchObject({ Authorization: "aai-key", "X-AAI-Model": "universal-3-6-pro" });
			expect(form).toBeInstanceOf(FormData);
			expect((form!.get("audio") as Blob).size).toBe(audio.size);
			expect(JSON.parse(await (form!.get("config") as Blob).text())).toEqual({ prompt: "A call", language_codes: "en", timestamps: true });
			expect(result.kind).toBe("completed");
			if (result.kind === "completed") {
				expect(result.ir).toMatchObject({ text: "Hi there", duration: 90, words: [{ word: "Hi", start: 0.1, end: 0.4 }, { word: "there", start: 0.45, end: 0.9 }] });
				expect(result.bill.usage).toMatchObject({ input_audio_seconds: 90, input_audio_minutes: 1.5, requests: 1 });
				expect(result.bill.upstream_id).toBe("sess_1");
			}
		} finally { mock.restore(); }
	});

	it("sends no config part when nothing is configured", async () => {
		let form: FormData | null = null;
		const mock = installFetchMock([{ match: (url, init) => { form = init?.body as FormData; return url === URL; }, response: jsonResponse({ text: "", words: [], confidence: 0, audio_duration_ms: 500, session_id: "s" }) }]);
		try {
			await executor(baseArgs({}));
			expect(form!.has("config")).toBe(false);
		} finally { mock.restore(); }
	});

	it("passes AssemblyAI errors through without billing", async () => {
		const mock = installFetchMock([{ match: url => url === URL, response: jsonResponse({ title: "Audio too short" }, { status: 400 }) }]);
		try {
			const result = await executor(baseArgs({}));
			expect(result.upstream.status).toBe(400);
			expect(result.bill.usage).toBeUndefined();
		} finally { mock.restore(); }
	});

	it.each([
		[{ stream: true }, "stream"],
		[{ diarize: true }, "diarization"],
		[{ temperature: 0.2 }, "temperature"],
		[{ timestampGranularities: ["segment"] }, "segment timestamps"],
		[{ include: ["logprobs"] }, "include (logprobs)"],
		[{ fileId: "file_1" }, "file_id"],
		[{ chunkingStrategy: "auto" }, "chunking_strategy"],
	])("refuses %j", (ir, field) => {
		expect(buildSyncConfig({ model: "m", ...ir } as any)).toEqual({ unsupported: field });
	});

	it("rejects include: [\"logprobs\"] before calling AssemblyAI", async () => {
		const mock = installFetchMock([]);
		try {
			const result = await executor(baseArgs({ include: ["logprobs"] }));
			expect(mock.calls).toHaveLength(0);
			expect(result.upstream.status).toBe(400);
			expect(JSON.stringify(await result.upstream.json())).toContain("logprobs");
		} finally { mock.restore(); }
	});

	it("maps several languages and keyterms", () => {
		expect(buildSyncConfig({ model: "m", languages: ["en", "es"], keywords: ["Phaseo"], contextBias: ["Pareto"] } as any)).toEqual({
			language_codes: ["en", "es"],
			keyterms_prompt: ["Phaseo", "Pareto"],
		});
	});
});
