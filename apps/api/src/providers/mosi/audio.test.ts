import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveProviderExecutor } from "../../executors";
import { installFetchMock, jsonResponse } from "../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../tests/helpers/runtime";

const pro = "moss-tts-2.0-pro-preview";
const asr = "moss-transcribe-diarize-pro";
function run(model: string, ir: Record<string, unknown>) {
	const endpoint = model === asr ? "audio.transcription" : "audio.speech";
	return resolveProviderExecutor("mosi", endpoint)!({
		endpoint, providerId: "mosi", providerModelSlug: model, ir: { model: "mosi/" + model, ...ir },
		requestId: "moss-test", workspaceId: "test", byokMeta: [], pricingCard: { rules: [] }, meta: {},
	} as any);
}

let restore: () => void;
function mock(response: Response, inspect?: (init?: RequestInit) => void) {
	const fetchMock = installFetchMock([{ match: (url, init) => {
		inspect?.(init);
		return url.startsWith("https://api.mosi.cn/v1/audio/");
	}, response }]);
	restore = fetchMock.restore;
	return fetchMock.calls;
}
beforeEach(() => setupRuntimeFromEnv({ MOSS_API_KEY: "test-key" } as any));
afterEach(() => { restore?.(); teardownTestRuntime(); });

it.each([pro, "moss-tts-2.0-flash-preview", "moss-tts-1.5-flash", "moss-tts-1.0-pro"])("maps %s to single-speaker speech", async model => {
	const calls = mock(new Response("sound", { headers: { "content-type": "audio/mpeg" } }));
	const result = await run(model, { voice: "voice123", input: "Hi\u{1F600}" });
	expect(calls[0].url).toBe("https://api.mosi.cn/v1/audio/speech");
	expect(calls[0].headers.Authorization).toBe("Bearer test-key");
	expect(calls[0].bodyJson).toEqual({ model, voice_id: "voice123", input: "Hi\u{1F600}", response_format: "mp3" });
	expect(result.kind).toBe("stream");
	if (result.kind !== "stream") throw new Error("expected stream");
	expect(result.bill.usage).toBeUndefined();
	expect(await new Response(result.stream).text()).toBe("sound");
	expect((await result.usageFinalizer())?.usage?.input_characters).toBe(3);
});

it("uses raw PCM for low-latency speech and forwards language", async () => {
	const calls = mock(new Response("sound", { headers: { "content-type": "audio/pcm" } }));
	await run(pro, { input: "Hello", voice: { id: "v" }, responseFormat: "pcm", streamFormat: "audio",
		rawRequest: { config: { mosi: { language: "English" } } } });
	expect(calls[0].bodyJson).toMatchObject({ voice_id: "v", stream: true, stream_format: "audio", language: "English" });
});

it("reuses dialogue speakers and bills only the submitted lines", async () => {
	const calls = mock(new Response("sound", { headers: { "content-type": "audio/mpeg" } }));
	const result = await run("moss-ttsd-1.0", { input: "A\r\nB\nC", rawRequest: { config: { mosi: { voice_ids: ["a", "b", "a"] } } } });
	expect(calls[0].url).toBe("https://api.mosi.cn/v1/audio/speech/speakers");
	expect(calls[0].headers.Platform).toBe("moss-platform");
	expect(calls[0].bodyJson.speakers).toHaveLength(2);
	expect(calls[0].bodyJson.segments[2]).toEqual({ speaker: "speaker1", text: "C" });
	if (result.kind !== "stream") throw new Error("expected stream");
	expect(result.bill.usage).toBeUndefined();
	expect(await new Response(result.stream).text()).toBe("sound");
	expect((await result.usageFinalizer())?.usage?.input_characters).toBe(3);
});

it.each([{ voice: "" }, { speed: 2 }, { streamFormat: "sse" }, { rawRequest: { config: { mosi: { webhook_url: "invalid" } } } }])("rejects unsupported speech inputs before dispatch", async extra => {
	const calls = mock(new Response());
	const result = await run(pro, { input: "hello", voice: "v", ...extra });
	expect(result.upstream.status).toBe(400);
	expect(calls).toHaveLength(0);
});

it("preserves upstream errors without charging", async () => {
	mock(Response.json({ error: { code: "voice_not_found" } }, { status: 404 }));
	const result = await run(pro, { voice: "unknown", input: "hi" });
	expect(result.upstream.status).toBe(404);
	expect(result.bill.usage).toBeUndefined();
});

const upload = () => new File(["audio"], "example.wav", { type: "audio/wav" });
it("uploads multipart keyterms and preserves fractional ASR duration", async () => {
	let form: FormData | undefined;
	const calls = mock(jsonResponse({ text: "Hi", segments: [{ speaker: "A" }], usage: { seconds: 3, input_audio_seconds: 2.88 } }),
		init => { form = init?.body as FormData; });
	const result = await run(asr, { file: upload(), keywords: ["Phaseo"], diarize: true });
	expect(calls[0].url).toBe("https://api.mosi.cn/v1/audio/transcriptions");
	expect(new Headers(calls[0].headers).has("content-type")).toBe(false);
	expect(form?.get("diarize")).toBe("true");
	expect(form?.get("keyterms")).toBe('["Phaseo"]');
	expect(result.bill.usage?.input_audio_seconds).toBe(2.88);
	expect(result.kind === "completed" && result.ir).toMatchObject({ text: "Hi", segments: [{ speaker: "A" }] });
});

it("does not accept an ASR result without usage or duration", async () => {
	mock(jsonResponse({ text: "missing usage" }));
	expect((await run(asr, { file: upload() })).upstream.status).toBe(502);
});

it("passes PCM speech events through unchanged", async () => {
	const event = 'data: {"type":"speech.audio.done"}\n\n';
	const calls = mock(new Response(event, { headers: { "content-type": "text/event-stream; charset=utf-8" } }));
	const result = await run(pro, { input: "Hi", voice: "v", streamFormat: "sse", responseFormat: "pcm" });
	expect(calls[0].bodyJson).toMatchObject({ stream: true, stream_format: "sse", response_format: "pcm" });
	expect(result.kind === "stream" && await new Response(result.stream).text()).toBe(event);
});

it("rejects successful JSON instead of charging it as audio", async () => {
	mock(jsonResponse({ task_id: "unexpected" }));
	const result = await run(pro, { input: "Hi", voice: "v" });
	expect(result.upstream.status).toBe(502);
	expect(result.bill.usage).toBeUndefined();
});

it("requires exactly one dialogue voice per line", async () => {
	const calls = mock(new Response());
	const result = await run("moss-ttsd-1.0", { input: "A\nB", rawRequest: { config: { mosi: { voice_ids: ["a"] } } } });
	expect(result.upstream.status).toBe(400);
	expect(calls).toHaveLength(0);
});

it("rejects too many keyterms before uploading", async () => {
	const calls = mock(new Response());
	const result = await run(asr, { file: upload(), keywords: Array(21).fill("term") });
	expect(result.upstream.status).toBe(400);
	expect(calls).toHaveLength(0);
});

it.each([
	'event: error\r\ndata: {"message":"failed"}\r\n\r\n',
	'data: {"type":"error"}\n\n',
	'data: {"error":{"code":"failed"}}\n\n',
	'data: [DONE]\n\n',
	'',
])("suppresses usage on failed or truncated SSE %s", async tail => {
	const events = 'data: {"type":"speech.audio.delta","audio":"AAAA"}\n\n' + tail;
	mock(new Response(events, { headers: { "content-type": "text/event-stream" } }));
	const result = await run(pro, { input: "Hello", voice: "v", streamFormat: "sse", responseFormat: "pcm" });
	if (result.kind !== "stream") throw new Error("expected stream");
	await expect(new Response(result.stream).text()).rejects.toThrow(/moss_speech/);
	expect(result.bill.usage).toBeUndefined();
	expect(await result.usageFinalizer()).toBeNull();
});

it("uses final MOSS character usage across chunk boundaries", async () => {
	const chunks = ['data: {"type":"speech.audio.', 'done","usage":{"input_characters":9}}\r', '\n\r\n'];
	const source = new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
			controller.close();
		},
	});
	mock(new Response(source, { headers: { "content-type": "text/event-stream" } }));
	const result = await run(pro, { input: "Hello", voice: "v", streamFormat: "sse", responseFormat: "pcm" });
	if (result.kind !== "stream") throw new Error("expected stream");
	expect(await new Response(result.stream).text()).toBe(chunks.join(""));
	expect((await result.usageFinalizer())?.usage?.input_characters).toBe(9);
});

it("rejects empty HTTP 200 audio without charging", async () => {
	mock(new Response(new Uint8Array(), { headers: { "content-type": "audio/mpeg" } }));
	const result = await run(pro, { voice: "v", input: "Hello" });
	if (result.kind !== "stream") throw new Error("expected stream");
	await expect(new Response(result.stream).arrayBuffer()).rejects.toThrow("moss_speech_incomplete");
	expect(result.bill.usage).toBeUndefined();
	expect(await result.usageFinalizer()).toBeNull();
});

it.each([true, false])("settles on disconnect using upstream completion (%s)", async success => {
	let source!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
	mock(new Response(body, { headers: { "content-type": "text/event-stream" } }));
	const result = await run(pro, { input: "Hi", voice: "v", streamFormat: "sse", responseFormat: "pcm" });
	if (result.kind !== "stream") throw new Error("expected stream");
	const reader = result.stream.getReader();
	source.enqueue(new TextEncoder().encode('data: {"type":"speech.audio.delta","audio":"AAAA"}\n\n'));
	await reader.read();
	const usage = result.usageFinalizer();
	const cancelled = reader.cancel();
	source.enqueue(new TextEncoder().encode(success
		? 'data: {"type":"speech.audio.done","usage":{"input_characters":7}}\n\n'
		: 'data: {"type":"error"}\n\n'));
	source.close();
	await cancelled;
	expect((await usage)?.usage?.input_characters).toBe(success ? 7 : undefined);
});

it("never bills rounded MOSS usage.seconds when exact duration is absent", async () => {
	mock(jsonResponse({ text: "Hi", usage: { seconds: 3 } }));
	const result = await run(asr, { file: upload() });
	expect(result.upstream.status).toBe(502);
	expect(result.bill.usage).toBeUndefined();
});

it("uses precise diarized duration when fractional usage is omitted", async () => {
	mock(jsonResponse({ text: "Hi", duration: 2.35, usage: { seconds: 3 } }));
	const result = await run(asr, { file: upload(), diarize: true });
	expect(result.bill.usage?.input_audio_seconds).toBe(2.35);
});
