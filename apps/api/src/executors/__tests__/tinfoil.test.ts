import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveProviderExecutor } from "@executors/index";
import type { ExecutorExecuteArgs } from "@executors/types";
import { DecisionsSchema } from "@core/schemas";
import { decodeDecisionsRequest } from "@protocols/decisions/decode";
import { installFetchMock, jsonResponse } from "../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../tests/helpers/runtime";

const base = "https://inference.tinfoil.sh/v1";
function args(model: string, endpoint: string, ir: unknown) {
	return {
		providerId: "tinfoil", providerModelSlug: model, endpoint, ir,
		requestId: "req_tinfoil", workspaceId: "test", meta: {}, pricingCard: { rules: [] },
		byokMeta: [{ id: "customer", providerId: "tinfoil", key: "test-key", alwaysUse: true }],
	} as ExecutorExecuteArgs;
}

beforeEach(() => setupRuntimeFromEnv({ OPENAI_API_KEY: "unrelated" }));
afterEach(teardownTestRuntime);

describe("Tinfoil BYOK", () => {
	it("routes embeddings to the upstream model and meters input", async () => {
		const mock = installFetchMock([{ match: url => url === base + "/embeddings", response: jsonResponse({
			object: "list", model: "qwen-embed-text", data: [{ object: "embedding", embedding: [1, 0], index: 0 }],
			usage: { prompt_tokens: 4, total_tokens: 4 },
		}) }]);
		try {
			const result = await resolveProviderExecutor("tinfoil", "text.embed")!(
				args("qwen-embed-text", "embeddings", { model: "qwen/qwen3-embedding-0.6b", input: "test" }));
			expect(mock.calls[0].headers.Authorization).toBe("Bearer test-key");
			expect(mock.calls[0].bodyJson).toMatchObject({ model: "qwen-embed-text" });
			expect(result).toMatchObject({ keySource: "byok", bill: { usage: { input_tokens: 4 } } });
		} finally { mock.restore(); }
	});

	it("maps predicate questions and attributes usage to the supplied key", async () => {
		const model = "decision-medium";
		const mock = installFetchMock([{ match: url => url === base + "/decisions", response: jsonResponse({
			model, answers: [{ type: "predicate", name: "urgent", probability: 0.7 }],
			usage: { input_tokens: 12, output_tokens: 0, total_tokens: 12 },
		}) }]);
		try {
			const ir = decodeDecisionsRequest(DecisionsSchema.parse({
				model: "vllm-sr/d3-flash", state: "ticket", questions: { urgent: { type: "noul", instructions: "Urgent?" } },
			}));
			const execute = resolveProviderExecutor("tinfoil", "decisions.make")!;
			const result = await execute(args(model, "decisions", ir));
			expect(mock.calls[0].bodyJson).toMatchObject({ model, input: "ticket", questions: [{ type: "predicate" }] });
			expect(result).toMatchObject({ keySource: "byok", bill: { usage: { input_tokens: 12 } } });
			expect((await execute(args("unknown", "decisions", ir))).upstream.status).toBe(400);
			expect(mock.calls).toHaveLength(1);
		} finally { mock.restore(); }
	});

	it.each(["audio.transcription", "audio.translations"])("sends %s as a customer-authenticated file upload", async endpoint => {
		const path = endpoint === "audio.transcription" ? "transcriptions" : "translations";
		const mock = installFetchMock([{ match: (url, init) => url === base + "/audio/" + path &&
			(init?.body as FormData).get("model") === "voxtral-small-24b" &&
			(init?.body as FormData).get("response_format") === "json",
			response: jsonResponse({ text: "test", usage: { prompt_tokens: 10, completion_tokens: 1 } }) }]);
		try {
			const result = await resolveProviderExecutor("tinfoil", endpoint)!(args("voxtral-small-24b", endpoint, {
				model: "mistral/voxtral-small", file: new File(["test"], "sample.wav", { type: "audio/wav" }),
			}));
			expect(mock.calls[0].headers.Authorization).toBe("Bearer test-key");
			expect(result).toMatchObject({ keySource: "byok", bill: { usage: { requests: 1, input_text_tokens: 10, output_text_tokens: 1 } } });
		} finally { mock.restore(); }
	});

	it("defaults to WAV speech and rejects MP3 before the network", async () => {
		const mock = installFetchMock([{ match: url => url === base + "/audio/speech",
			response: new Response("audio", { headers: { "content-type": "audio/wav" } }) }]);
		try {
			const execute = resolveProviderExecutor("tinfoil", "audio.speech")!;
			const ir = { model: "qwen/qwen3-tts-12hz-1.7b-customvoice", input: "Hi", voice: "serena" };
			const result = await execute(args("qwen3-tts", "audio.speech", ir));
			expect(result.keySource).toBe("byok");
			expect(mock.calls[0].bodyJson).toMatchObject({ model: "qwen3-tts", response_format: "wav" });
			const invalid = await execute(args("qwen3-tts", "audio.speech", { ...ir, responseFormat: "mp3" }));
			expect(invalid.upstream.status).toBe(400);
			expect(mock.calls).toHaveLength(1);
		} finally { mock.restore(); }
	});

	it("does not expose unrelated capabilities", () => {
		for (const id of ["image.generate", "image.edit", "video.generate", "redact", "audio.realtime"]) {
			expect(resolveProviderExecutor("tinfoil", id)).toBeNull();
		}
	});
});
