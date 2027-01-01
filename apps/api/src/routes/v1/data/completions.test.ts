import { describe, expect, it } from "vitest";
import { ChatCompletionsSchema, CompletionsSchema } from "@core/schemas";
import { decodeOpenAIChatRequest } from "@protocols/openai-chat/decode";
import {
	chatChunkToCompletionsChunk,
	chatResponseToCompletionsResponse,
	completionsToChatBody,
	transformChatStreamToCompletionsStream,
	transformCompletionsResponse,
} from "./completions";

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
	return new Response(stream).text();
}

describe("legacy completions request translation", () => {
	it("builds a chat-shaped request the pipeline decodes as legacy completions", () => {
		const parsed = CompletionsSchema.parse({
			model: "river/river-1-base",
			prompt: "def fib(n):\n",
			max_tokens: 64,
			temperature: 0.2,
			top_p: 0.95,
			stop: ["\n\n"],
			echo: true,
			ignore_eos: true,
			logprobs: 2,
		});
		const chatBody = completionsToChatBody(parsed);
		expect(chatBody).toMatchObject({
			model: "river/river-1-base",
			prompt: "def fib(n):\n",
			max_tokens: 64,
			temperature: 0.2,
			top_p: 0.95,
			echo: true,
			ignore_eos: true,
			logprobs: true,
			phaseo_completions: {
				prompt: "def fib(n):\n",
				echo: true,
				ignore_eos: true,
				logprobs: 2,
			},
		});
		const decoded = decodeOpenAIChatRequest(ChatCompletionsSchema.parse(chatBody) as any);
		expect(decoded.legacyCompletions).toEqual({
			prompt: "def fib(n):\n",
			echo: true,
			ignoreEos: true,
			logprobs: 2,
		});
		expect(decoded.maxTokens).toBe(64);
	});

	it("rejects multi-prompt batches", () => {
		expect(CompletionsSchema.safeParse({
			model: "river/river-1-base",
			prompt: ["a", "b"],
		}).success).toBe(false);
	});
});

describe("legacy completions response translation", () => {
	it("converts a chat completion response to a text completion", () => {
		const converted = chatResponseToCompletionsResponse({
			id: "req_1",
			object: "chat.completion",
			created: 123,
			model: "river/river-1-base",
			provider: "river",
			choices: [{
				index: 0,
				message: { role: "assistant", content: "    return n" },
				finish_reason: "stop",
				logprobs: null,
			}],
			usage: { prompt_tokens: 12, completion_tokens: 28, total_tokens: 40 },
		});
		expect(converted).toMatchObject({
			id: "req_1",
			object: "text_completion",
			created: 123,
			model: "river/river-1-base",
			choices: [{
				index: 0,
				text: "    return n",
				finish_reason: "stop",
				logprobs: null,
			}],
			usage: { prompt_tokens: 12, completion_tokens: 28, total_tokens: 40 },
		});
	});

	it("converts chat stream chunks to text completion chunks", () => {
		expect(chatChunkToCompletionsChunk({
			id: "req_1",
			object: "chat.completion.chunk",
			created: 123,
			model: "river/river-1-base",
			choices: [{ index: 0, delta: { content: "hello" }, finish_reason: null }],
		})).toEqual({
			id: "req_1",
			object: "text_completion",
			created: 123,
			model: "river/river-1-base",
			choices: [{ index: 0, text: "hello", logprobs: null, finish_reason: null }],
		});
	});

	it("transforms fragmented SSE streams and preserves usage and DONE", async () => {
		const upstream = streamFrom([
			'data: {"id":"req_1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"hel"}',
			'}]}\n\ndata: {"id":"req_1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
			'data: {"id":"req_1","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n',
			"data: [DONE]\n\n",
		]);
		const output = await readStream(transformChatStreamToCompletionsStream(upstream));
		const frames = output
			.split("\n")
			.filter((line) => line.startsWith("data: "))
			.map((line) => line.slice(6));
		expect(frames.at(-1)).toBe("[DONE]");
		expect(JSON.parse(frames[0])).toMatchObject({
			object: "text_completion",
			choices: [{ text: "hel", finish_reason: null }],
		});
		expect(JSON.parse(frames[2])).toMatchObject({
			object: "text_completion",
			choices: [],
			usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
		});
	});

	it("leaves error responses untouched", async () => {
		const response = new Response(JSON.stringify({ error: "upstream_error" }), {
			status: 502,
			headers: { "content-type": "application/json" },
		});
		const converted = await transformCompletionsResponse(response);
		expect(converted.status).toBe(502);
		expect(await converted.json()).toEqual({ error: "upstream_error" });
	});
});
