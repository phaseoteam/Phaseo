import { ocrText } from "@/lib/chat/documentTools";
import { buildInput } from "./modelTryInputs";
import { rememberModelTryAttribution, takeModelTryAttribution } from "@/lib/productAnalytics";
import { describe, expect, it, vi } from "vitest";
import { fetchChatWebApi } from "@/lib/web-api/client";
import { modelTryCode, modelTryExamples } from "./modelTryCode";
import { modelTryRequest } from "./modelTryRequest";
import { tryOptions } from "./modelTryModes";
import { runTry } from "./modelTryRun";
import { streamReply } from "./modelTryStream";

vi.mock("@/lib/web-api/client", () => ({ fetchChatWebApi: vi.fn() }));

it("omits batch endpoints from Try it even when they are the only capability", () => {
	const batches = ["batch", "batch.create", "/v1/batches"].map(endpoint => ({ endpoint, model_id: "test" }));
	expect(tryOptions(batches, "test")).toEqual([]);
	expect(tryOptions([...batches, { endpoint: "text.generate", model_id: "test" }], "test"))
		.toEqual([{ mode: "text.generate", model: "test" }]);
});

const history = [
	{ role: "user", content: "What's new?" },
	{ role: "assistant", content: "Earlier answer", meta: { provider: "secret" } },
	{ role: "user", content: "More detail" },
] as const;
const turns = [...history, { role: "assistant" as const, content: "Final answer" }];

describe("model try", () => {
	it("reads both nested and plain page markdown", () => {
		expect(ocrText({ pages: [{ markdown: { content: "# Title" } }, { markdown: "Body" }] })).toBe("# Title\n\nBody");
	});

	it.each([
		["text.embed", "/v1/embeddings", "input"],
		["text.moderate", "/v1/moderations", "input"],
		["image.generate", "/v1/images/generations", "prompt"],
	] as const)("builds %s batch requests", (mode, endpoint, key) => {
		expect(buildInput("batch", "test", { prompts: "cat\ndog" }, undefined, mode)).toEqual({
			model: "test", endpoint, requests: [
				{ custom_id: "1", body: { model: "test", [key]: "cat" } },
				{ custom_id: "2", body: { model: "test", [key]: "dog" } },
			],
		});
	});

	it("replays the last request without answer metadata or the last response", () => {
		expect(modelTryRequest("test", turns)).toEqual({
			model: "test", input: history.map(({ role, content }) => ({ role, content })), stream: true, meta: true,
		});
	});

	it.each(modelTryExamples)("exports $group / $title", (example) => {
		const code = modelTryCode(example, modelTryRequest("test/model", turns));
		expect(code).toContain("test/model");
		expect(code).toContain("More detail");
		expect(code).not.toMatch(/Final answer|secret/);
		if (example.title === "JavaScript") expect(code).not.toContain("PHASEO_API_KEY!");
		if (example.title === "Rust" && example.sample) expect(code).toMatch(/^\/\/ Cargo.toml/);
		if (example.group !== "Phaseo Agent SDK") expect(code).toContain("Earlier answer");
		if (example.group === "HTTP" && example.title !== "JSON") expect(code).toContain("/responses");
	});

	const read = (response: Response, onDelta = vi.fn()) => {
		vi.mocked(fetchChatWebApi).mockResolvedValueOnce(response);
		return streamReply("test", [...history], new AbortController().signal, onDelta, "Request failed");
	};
	it("uses local copy for backend errors", async () => {
		expect(await read(Response.json({ message: "Internal provider detail" }, { status: 503 })))
			.toMatchObject({ error: { message: "Request failed" } });
	});

	it("reads text blocks and falls back from blank markdown", () => {
		expect(ocrText({ pages: [{ markdown: { content: " " }, text: "Title" }, { blocks: [
			{ type: "text", text: { content: "Invoice" } }, { text: "Total" },
		] }] })).toBe("Title\n\nInvoice\n\nTotal");
	});

	it("requires a file for Whisper and accepts URLs for supported transcription models", () => {
		const audio = "https://example.org/speech.wav";
		expect(() => buildInput("audio.transcription", "openai/whisper-1", { audio })).toThrow();
		expect(buildInput("audio.transcription", "mistral/voxtral-mini", { audio })).toMatchObject({ file_url: audio });
	});

	const batch = () => runTry("batch", {}, new AbortController().signal, vi.fn(), undefined, key => key);

	it("preserves an uncertain submission ID without retrying", async () => {
		vi.mocked(fetchChatWebApi).mockResolvedValueOnce(Response.json({ error: { batch_id: "batch_123" } }, { status: 502 }));
		await expect(batch()).rejects.toMatchObject({ batchId: "batch_123", status: 502 });
	});

	it.each(["failed", "expired", "cancelled"])("retrieves available results for a %s batch", async status => {
		vi.mocked(fetchChatWebApi).mockResolvedValueOnce(Response.json({ status, id: "batch_1", results_url: "/results" }))
			.mockResolvedValueOnce(Response.json({ custom_id: "first" }));
		await expect(batch()).resolves.toMatchObject({ partial: true, raw: { results: { custom_id: "first" } } });
		expect(vi.mocked(fetchChatWebApi).mock.lastCall?.[0]).toBe("/api/chat/batches/batch_1?results=1");
	});

	it("does not report success for a batch without results", async () => {
		vi.mocked(fetchChatWebApi).mockResolvedValueOnce(Response.json({ status: "completed", id: "batch_1" }));
		await expect(batch()).rejects.toMatchObject({ batchId: "batch_1" });
	});

	const delta = 'data: {"type":"response.output_text.delta","delta":"Hi"}\n\n';

	it("requires a completed response even after text arrived", async () => {
		expect(await read(new Response(delta))).toMatchObject({ error: { kind: "other" } });
		await expect(read(new Response(delta + 'data: {"type":"response.failed"}\n\n'))).rejects.toThrow();
	});

	it("keeps response metadata and emits the text once", async () => {
		const append = vi.fn();
		const result = await read(new Response(delta + 'data: {"type":"response.completed","response":{"id":"r1","output_text":"Hi"}}\n\n'), append);
		expect(result).toMatchObject({ meta: { request_id: "r1" } });
		expect(append).toHaveBeenCalledExactlyOnceWith("Hi");
		expect(JSON.parse(String(vi.mocked(fetchChatWebApi).mock.lastCall?.[1]?.body)).requestBody).toEqual(modelTryRequest("test", turns));
	});

	it.each([[401, "signed_out"], [402, "no_credits"]] as const)("handles HTTP %s", async (status, kind) => {
		expect(await read(new Response("", { status }))).toMatchObject({ error: { kind } });
	});

	it("accepts a non-streaming JSON fallback", async () => {
		const append = vi.fn();
		const reply = await read(Response.json({ output_text: "Hi", id: "req1", meta: { provider: "test", latency_ms: 42 } }), append);
		expect(reply).toMatchObject({ meta: { request_id: "req1", provider: "test", latency_ms: 42 } });
		expect(append).toHaveBeenCalledWith("Hi");
	});
});

it("attributes only the first key created within 30 minutes of the panel link", () => {
	const entries = new Map<string, string>();
	vi.stubGlobal("sessionStorage", {
		getItem: (key: string) => entries.get(key),
		setItem: (key: string, value: string) => entries.set(key, value),
		removeItem: (key: string) => entries.delete(key),
	});
	vi.useFakeTimers();
	try {
		rememberModelTryAttribution("example");
		expect(takeModelTryAttribution()).toEqual({ model_try_id: "example" });
		expect(takeModelTryAttribution()).toEqual({});
		rememberModelTryAttribution("example");
		vi.advanceTimersByTime(30 * 60_000);
		expect(takeModelTryAttribution()).toEqual({});
	} finally {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	}
});
