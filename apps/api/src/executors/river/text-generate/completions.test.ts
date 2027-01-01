import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveProviderExecutor } from "@executors/index";
import type { ExecutorExecuteArgs } from "@executors/types";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

beforeAll(() => setupRuntimeFromEnv({}));
afterAll(teardownTestRuntime);

function completionArgs(
	protocol: "openai.chat.completions" | "openai.responses" | "anthropic.messages",
	overrides: Record<string, unknown> = {},
): ExecutorExecuteArgs {
	const endpoint =
		protocol === "openai.responses" ? "responses" : protocol === "anthropic.messages" ? "messages" : "chat.completions";
	return {
		ir: {
			model: "river/river-1-base",
			stream: true,
			messages: [{ role: "user", content: [{ type: "text", text: "def fib(n):\n" }] }],
			maxTokens: 128,
			temperature: 0.2,
			topP: 0.95,
			stop: ["\n\n"],
		},
		requestId: "req_river_completion",
		workspaceId: "ws_test",
		providerId: "river",
		providerModelSlug: "river/River-1-Base",
		endpoint,
		protocol,
		capability: "text.generate",
		capabilityParams: { legacy_completions: {} },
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

const upstreamFrames = [
	{ id: "cmpl_1", object: "text_completion", created: 123, model: "river/River-1-Base",
		choices: [{ index: 0, text: "    if n", finish_reason: null }] },
	{ id: "cmpl_1", object: "text_completion", created: 123, model: "river/River-1-Base",
		choices: [{ index: 0, text: "", finish_reason: "stop" }] },
	{ id: "cmpl_1", object: "text_completion", created: 123, model: "river/River-1-Base",
		choices: [], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
	"[DONE]",
];

describe("River legacy completions executor", () => {
	it.each([
		["openai.chat.completions", "chat.completion.chunk"],
		["openai.responses", "response.output_text.delta"],
		["anthropic.messages", "content_block_delta"],
	] as const)("serves %s by calling River /v1/completions", async (protocol, expectedFrame) => {
		const mock = installFetchMock([{
			match: (url) => url === "https://api.river.ai/v1/completions",
			response: sse(upstreamFrames),
		}]);
		try {
			const executor = resolveProviderExecutor("river", "text.generate");
			const result = await executor!(completionArgs(protocol));
			expect(mock.calls).toHaveLength(1);
			expect(mock.calls[0].headers.Authorization).toBe("Bearer river-key");
			expect(mock.calls[0].bodyJson).toMatchObject({
				model: "river/River-1-Base",
				prompt: "def fib(n):\n",
				max_tokens: 128,
				temperature: 0.2,
				top_p: 0.95,
				stop: ["\n\n"],
				stream: true,
				stream_options: { include_usage: true },
			});
			expect(result.kind).toBe("stream");
			if (result.kind !== "stream") return;
			const body = await new Response(result.stream).text();
			expect(body).toContain(expectedFrame);
			expect(body).toContain("    if n");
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
			const result = await executor!(completionArgs("openai.chat.completions"));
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

	it.each([
		["tools", { tools: [{ name: "lookup", parameters: { type: "object" } }] }],
		["logprobs", { logprobs: true, topLogprobs: 2 }],
	])("rejects unsupported %s explicitly", async (_label, feature) => {
		const mock = installFetchMock([]);
		try {
			const executor = resolveProviderExecutor("river", "text.generate");
			const args = completionArgs("openai.chat.completions", {
				ir: {
					model: "river/river-1-base",
					stream: false,
					messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
					...feature,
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
