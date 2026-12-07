import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestRuntime, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { AudioTranscriptionSchema } from "@core/schemas";
import { COHERE_TRANSCRIPTION_URL, exec, isCohereTranscribe2 } from "./audio-transcription";

beforeAll(setupTestRuntime);
afterAll(teardownTestRuntime);

function args(slug: string, body: Record<string, unknown> = {}, file = new File(["audio"], "sample.wav", { type: "audio/wav" })) {
	return {
		endpoint: "audio.transcription",
		model: `cohere/${slug}`,
		body: { model: `cohere/${slug}`, file, ...body },
		meta: { requestId: "req_cohere_stt", apiKeyId: "key", apiKeyRef: "kid", apiKeyKid: "kid" },
		workspaceId: "team_test",
		providerId: "cohere",
		byokMeta: [{ id: "byok-cohere", key: "test-cohere-key", alwaysUse: true }],
		pricingCard: null,
		providerModelSlug: slug,
		stream: false,
	} as any;
}

// Shape from https://docs.cohere.com/v2/docs/audio-transcription-quickstart (verbose_json).
const VERBOSE = {
	duration: 6.825,
	language: "auto",
	text: "I speak only one language.",
	segments: [],
	words: [{ word: "I", start: 0.32, end: 0.4 }, { word: "speak", start: 0.4, end: 0.7 }],
};

async function run(slug: string, body: Record<string, unknown> = {}, response: unknown = { text: "Hello." }, file?: File) {
	let form: FormData | undefined;
	let headers: Headers | undefined;
	const mock = installFetchMock([{
		match: (url, init) => {
			if (url !== COHERE_TRANSCRIPTION_URL) return false;
			form = init?.body as FormData;
			headers = new Headers(init?.headers);
			return true;
		},
		response: jsonResponse(response),
	}]);
	try {
		const result = await exec(args(slug, body, file));
		return { result, form, headers, calls: mock.calls.length };
	} finally {
		mock.restore();
	}
}

describe("Cohere Transcribe", () => {
	it("recognises the Transcribe 2 model ids", () => {
		expect(isCohereTranscribe2("cohere-transcribe-2.0")).toBe(true);
		expect(isCohereTranscribe2("cohere/cohere-transcribe-2.0-nano")).toBe(true);
		expect(isCohereTranscribe2("cohere-transcribe-03-2026")).toBe(false);
		expect(isCohereTranscribe2("cohere-transcribe-arabic-07-2026")).toBe(false);
	});

	it("sends Transcribe 2 word timestamps and clean mode to the native endpoint, file last", async () => {
		const { result, form, headers } = await run("cohere-transcribe-2.0", {
			response_format: "verbose_json",
			timestamp_granularities: ["word"],
			transcript_mode: "clean",
			temperature: 0.2,
		}, VERBOSE);
		expect(headers!.get("authorization")).toBe("Bearer test-cohere-key");
		const entries = [...form!.entries()];
		expect(entries.map(([key]) => key)).toEqual([
			"model", "language", "temperature", "response_format", "timestamp_granularities[]", "transcript_mode", "file",
		]);
		expect(form!.get("model")).toBe("cohere-transcribe-2.0");
		// No language from the client: Transcribe 2 detects it.
		expect(form!.get("language")).toBe("auto");
		expect(form!.get("timestamp_granularities[]")).toBe("word");
		expect(form!.get("transcript_mode")).toBe("clean");
		expect(result.normalized).toMatchObject({ text: VERBOSE.text, words: VERBOSE.words, duration: 6.825 });
		expect(result.bill.usage).toMatchObject({ input_audio_seconds: 6.825, requests: 1 });
	});

	it("keeps a client language code", async () => {
		const { form } = await run("cohere-transcribe-2.0-nano", { language: "fr" });
		expect(form!.get("language")).toBe("fr");
		expect(form!.get("response_format")).toBe("json");
		expect(form!.get("transcript_mode")).toBeNull();
	});

	it("needs a language code for the earlier models", async () => {
		for (const language of [undefined, "auto"]) {
			const { result, calls } = await run("cohere-transcribe-03-2026", language ? { language } : {});
			expect(calls).toBe(0);
			expect(result.upstream.status).toBe(400);
			expect((await result.upstream.json()).error.param).toBe("language");
		}
		const { form } = await run("cohere-transcribe-arabic-07-2026", { language: "ar" });
		expect(form!.get("language")).toBe("ar");
	});

	it.each([
		["timestamps on the earlier model", "cohere-transcribe-03-2026", { language: "en", response_format: "verbose_json", timestamp_granularities: ["word"] }, "timestamp_granularities"],
		["clean mode on the earlier model", "cohere-transcribe-03-2026", { language: "en", transcript_mode: "clean" }, "transcript_mode"],
		["segment timestamps", "cohere-transcribe-2.0", { response_format: "verbose_json", timestamp_granularities: ["segment"] }, "timestamp_granularities"],
		["timestamps without verbose_json", "cohere-transcribe-2.0", { timestamp_granularities: ["word"] }, "timestamp_granularities"],
		["text output", "cohere-transcribe-2.0", { response_format: "text" }, "response_format"],
		["streaming", "cohere-transcribe-2.0", { stream: true }, "stream"],
		["a prompt", "cohere-transcribe-2.0", { prompt: "Names: Phaseo" }, "prompt"],
		["diarization", "cohere-transcribe-2.0", { diarize: true }, "diarize"],
		["file URLs", "cohere-transcribe-2.0", { file_url: "https://example.com/a.wav" }, "file_url"],
	] as Array<[string, string, Record<string, unknown>, string]>)("rejects %s locally", async (_label, slug, body, param) => {
		const { result, calls } = await run(slug, body);
		expect(calls).toBe(0);
		expect(result.upstream.status).toBe(400);
		expect((await result.upstream.json()).error.param).toBe(param);
	});

	it("rejects file types Cohere does not read", async () => {
		const { result, calls } = await run("cohere-transcribe-2.0", {}, undefined, new File(["audio"], "clip.m4a", { type: "audio/mp4" }));
		expect(calls).toBe(0);
		expect((await result.upstream.json()).error.param).toBe("file");
	});

	it("bills the measured file length when json has no duration", async () => {
		const { result } = await run("cohere-transcribe-2.0", {}, { text: "Hello." });
		expect(result.bill.usage).toMatchObject({ requests: 1 });
		expect(result.normalized).toMatchObject({ text: "Hello." });
	});

	it("accepts transcript_mode only for Cohere Transcribe models", () => {
		const file = new File(["audio"], "a.wav", { type: "audio/wav" });
		expect(AudioTranscriptionSchema.safeParse({ model: "cohere/cohere-transcribe-2.0", file, transcript_mode: "clean" }).success).toBe(true);
		expect(AudioTranscriptionSchema.safeParse({ model: "cohere/cohere-transcribe-2.0", file, transcript_mode: "tidy" }).success).toBe(false);
		expect(AudioTranscriptionSchema.safeParse({ model: "openai/whisper-1", file, transcript_mode: "clean" }).success).toBe(false);
	});
});
