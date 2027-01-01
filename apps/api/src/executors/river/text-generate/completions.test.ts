import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveProviderExecutor } from "@executors/index";
import type { ExecutorExecuteArgs } from "@executors/types";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

beforeAll(() => setupRuntimeFromEnv({}));
afterAll(teardownTestRuntime);

function completionArgs(overrides: Record<string, unknown> = {}): ExecutorExecuteArgs {
	return {
		ir: {
			model: "river/river-1-base",
			stream: true,
			messages: [{ role: "user", content: [{ type: "text", text: "def fib(n):\n" }] }],
			legacyCompletions: {
				prompt: "def fib(n):\n",
				echo: true,
				ignoreEos: true,
				logprobs: 2,
			},
			maxTokens: 128,
			temperature: 0.2,
			topP: 0.95,
			stop: ["\n\n"],
		},
		requestId: "req_river_completion",
		workspaceId: "ws_test",
		providerId: "river",
		providerModelSlug: "river/River-1-Base",
		endpoint: "completions",
		protocol: "openai.chat.completions",
		capability: "text.generate",
		capabilityParams: { prompt: {}, legacy_completions: {} },
		byokMeta: [{ id: "byok_river", providerId: "river", key: "river-key", alwaysUse: true }],
		pricingCard: { rules: [] },
		meta: {},
		...overrides,
	} as unknown as ExecutorExecuteArgs;
}

function sse(frames: unknown[]): Response {
	return new Response(
		frames.map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`).join(""),
		{ status: 200, headers: { "Content-Type": "text/event-stream" } },
	);
}

describe("River legacy completions executor", () => {
	it("sends a raw prompt to /v1/completions and streams text_completion as chat chunks", async () => {
		const mock = installFetchMock([{
			match: (url) => url === "https://api.river.ai/v1/completions",
			response: sse([
				{ id: "cmpl_1", object: "text_completion", created: 123, model: "river/River-1-Base",
					choices: [{ index: 0, text: "    if n", finish_reason: null }] },
				{ id: "cmpl_1", object: "text_completion", created: 123, model: "river/River-1-Base",
					choices: [{ index: 0, text: "", finish_reason: "stop" }] },
				{ id: "cmpl_1", object: "text_completion", created: 123, model: "river/River-1-Base",
					choices: [], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
				"[DONE]",
			]),
		}]);
		try {
			const executor = resolveProviderExecutor("river", "text.generate");
			const result = await executor!(completionArgs());
			expect(mock.calls).toHaveLength(1);
			expect(mock.calls[0].headers.Authorization).toBe("Bearer river-key");
			expect(mock.calls[0].bodyJson).toMatchObject({
				model: "river/River-1-Base",
				prompt: "def fib(n):\n",
				max_tokens: 128,
				temperature: 0.2,
				top_p: 0.95,
				stop: ["\n\n"],
				echo: true,
				ignore_eos: true,
				logprobs: 2,
				stream: true,
				stream_options: { include_usage: true },
			});
			expect(result.kind).toBe("stream");
			if (result.kind !== "stream") return;
			const frames = (await new Response(result.stream).text())
				.split("\n")
				.filter((line) => line.startsWith("data: "))
				.map((line) => line.slice(6));
			expect(frames.at(-1)).toBe("[DONE]");
			expect(JSON.parse(frames[0])).toMatchObject({
				object: "chat.completion.chunk",
				choices: [{ index: 0, delta: { content: "    if n" }, finish_reason: null }],
			});
			expect(JSON.parse(frames[2])).toMatchObject({
				object: "chat.completion.chunk",
				choices: [],
				usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
			});
		} finally {
			mock.restore();
		}
	});

	it("accepts a non-streaming text_completion JSON response", async () => {
		const mock = installFetchMock([{
			match: (url) => url === "https://api.river.ai/v1/completions",
			response: jsonResponse({
				id: "cmpl_json",
				object: "text_completion",
				created: 123,
				model: "river/River-1-Base",
				choices: [{ index: 0, text: "return n", finish_reason: "stop" }],
				usage: {
					prompt_tokens: 10,
					completion_tokens: 5,
					total_tokens: 15,
					prompt_tokens_details: { cached_tokens: 4 },
				},
			}),
		}]);
		try {
			const executor = resolveProviderExecutor("river", "text.generate");
			const result = await executor!(completionArgs());
			expect(result.kind).toBe("completed");
			if (result.kind !== "completed") return;
			expect(result.ir?.choices[0]).toMatchObject({
				finishReason: "stop",
				message: { content: [{ type: "text", text: "return n" }] },
			});
			expect(result.bill.usage).toMatchObject({
				input_tokens: 10,
				output_tokens: 5,
				cached_read_text_tokens: 4,
			});
		} finally {
			mock.restore();
		}
	});

	it("rejects chat-shaped requests for River-1-Base with a clear client error", async () => {
		const mock = installFetchMock([]);
		try {
			const executor = resolveProviderExecutor("river", "text.generate");
			const args = completionArgs({
				ir: {
					model: "river/river-1-base",
					stream: false,
					messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
				},
			});
			const result = await executor!(args);
			expect(result).toMatchObject({ kind: "completed", localClientError: true, terminal: true });
			expect(mock.calls).toHaveLength(0);
		} finally {
			mock.restore();
		}
	});
});
