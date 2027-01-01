import { describe, expect, it, vi } from "vitest";
import { passthroughWithPricing } from "./streaming";

// An upstream that ends with no stop and no final snapshot (a provider disconnect
// after partial output) must reach every client surface as a failure, as a
// mid-stream provider error does: never message_stop, response.completed or [DONE].

type SourceFrame = { event?: string; data: any };

function sseText(frames: SourceFrame[]): string {
	return frames.map((frame) => `${frame.event ? `event: ${frame.event}\n` : ""}data: ${JSON.stringify(frame.data)}\n\n`).join("");
}

function sseResponse(text: string): Response {
	return new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function baseCtx(protocol: string): any {
	return { requestId: "req_interrupted_test", workspaceId: "team_test", endpoint: "responses", protocol, meta: {} };
}

function parseBlocks(text: string): Array<{ event: string | null; data: any }> {
	return text.split(/\n\n/).filter(Boolean).map((block) => {
		const lines = block.split("\n");
		const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim() ?? null;
		const data = lines.find((line) => line.startsWith("data:"))?.slice(5).trim() ?? "";
		return { event, data: data === "[DONE]" ? data : JSON.parse(data) };
	});
}

async function run(protocol: string, upstream: Response, provider = "groq") {
	const usageInfo: any[] = [];
	const response = await passthroughWithPricing({
		upstream,
		ctx: baseCtx(protocol),
		provider,
		priceCard: null,
		onFinalUsage: (_usage, info) => {
			usageInfo.push(info);
		},
	});
	return { blocks: parseBlocks(await response.text()), usageInfo };
}

it("keeps a quiet Claude 5.6 stream alive without producing model output", async () => {
	vi.useFakeTimers();
	const source = new TransformStream<Uint8Array, Uint8Array>();
	const writer = source.writable.getWriter();
	try {
		const response = await passthroughWithPricing({
			upstream: new Response(source.readable, { headers: { "Content-Type": "text/event-stream" } }),
			ctx: { ...baseCtx("openai.responses"), model: "anthropic/claude-opus-5.6" },
			provider: "anthropic", priceCard: null, onFinalUsage: () => {},
		});
		const text = response.text();
		await vi.advanceTimersByTimeAsync(31000);
		await writer.close();
		const result = await text;
		expect(result.match(/: keep-alive/g)).toHaveLength(2);
		expect(result).toContain("response.failed");
		expect(result).not.toContain("response.output_text.delta");
	} finally {
		vi.useRealTimers();
	}
});

const partialChat: SourceFrame[] = [
	{ data: { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "Hel" }, finish_reason: null }] } },
];
const partialResponses: SourceFrame[] = [
	{ event: "response.created", data: { type: "response.created", response: { id: "r", object: "response", status: "in_progress" } } },
	{ event: "response.output_text.delta", data: { type: "response.output_text.delta", output_index: 0, item_id: "m", delta: "Hel" } },
];
const partialMessages: SourceFrame[] = [
	{ event: "message_start", data: { type: "message_start", message: { id: "msg", type: "message", role: "assistant", content: [], usage: { input_tokens: 3, output_tokens: 0 } } } },
	{ event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
	{ event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } } },
];

describe("passthroughWithPricing when the upstream ends without a stop", () => {
	it.each([
		["a Chat upstream", partialChat],
		["a Responses upstream (re-encoded)", partialResponses],
	])("ends a Chat client stream from %s with an error frame and no [DONE]", async (_name, frames) => {
		const { blocks, usageInfo } = await run("openai.chat.completions", sseResponse(sseText(frames)));
		expect(blocks.map((block) => block.data)).not.toContain("[DONE]");
		expect(blocks.at(-1)?.data).toMatchObject({
			object: "error",
			code: "upstream_stream_failure",
			error: { type: "server_error", code: "upstream_stream_failure", message: "The upstream stream ended before the response completed." },
		});
		expect(blocks.flatMap((block) => block.data?.choices ?? []).some((choice: any) => choice.finish_reason)).toBe(false);
		expect(usageInfo).toEqual([{ aborted: true, sawFinalUsage: false }]);
	});

	it.each([
		["a Responses upstream", partialResponses],
		["a Chat upstream (re-encoded)", partialChat],
	])("ends a Responses client stream from %s with response.failed", async (_name, frames) => {
		const { blocks } = await run("openai.responses", sseResponse(sseText(frames)));
		const events = blocks.map((block) => block.event);
		expect(events).not.toContain("response.completed");
		expect(events).not.toContain("response.incomplete");
		expect(blocks.at(-1)).toMatchObject({
			event: "response.failed",
			data: { type: "response.failed", response: { status: "failed", error: { code: "upstream_stream_failure" } } },
		});
	});

	it.each([
		["a Messages upstream", partialMessages],
		["a Chat upstream (re-encoded)", partialChat],
		["a Responses upstream (re-encoded)", partialResponses],
	])("ends a Messages client stream from %s with an error event and no message_stop", async (_name, frames) => {
		const { blocks } = await run("anthropic.messages", sseResponse(sseText(frames)));
		const events = blocks.map((block) => block.event ?? block.data?.type);
		expect(events).not.toContain("message_delta");
		expect(events).not.toContain("message_stop");
		expect(blocks.at(-1)).toMatchObject({
			event: "error",
			data: { type: "error", error: { type: "api_error" } },
		});
	});

	it("does not add a second failure after an upstream error frame", async () => {
		const { blocks } = await run("openai.chat.completions", sseResponse(sseText([
			...partialChat,
			{ data: { error: { message: "upstream reset", type: "server_error" } } },
		])));
		expect(blocks.at(-1)?.data).toEqual({ error: { message: "upstream reset", type: "server_error" } });
		expect(blocks.filter((block) => block.data?.error)).toHaveLength(1);
	});

	it("does not take a [DONE] with no finish_reason before it as completion", async () => {
		// Some executors (Google) append [DONE] after the upstream body ends, however it ended.
		const { blocks } = await run("openai.chat.completions", sseResponse(`${sseText(partialChat)}data: [DONE]\n\n`), "google");
		expect(blocks.map((block) => block.data)).not.toContain("[DONE]");
		expect(blocks.at(-1)?.data).toMatchObject({ error: { code: "upstream_stream_failure" } });
	});

	it("reports the interruption when the upstream body errors mid-stream", async () => {
		let sent = false;
		const upstream = new Response(new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent) {
					controller.error(new Error("connection reset"));
					return;
				}
				sent = true;
				controller.enqueue(new TextEncoder().encode(sseText(partialChat)));
			},
		}), { headers: { "Content-Type": "text/event-stream" } });
		const { blocks, usageInfo } = await run("openai.chat.completions", upstream);
		expect(blocks.map((block) => block.data)).not.toContain("[DONE]");
		expect(blocks.at(-1)?.data).toMatchObject({ error: { code: "upstream_stream_failure" } });
		expect(usageInfo).toEqual([{ aborted: true, sawFinalUsage: false }]);
	});

	it("still completes a stream that sent its finish", async () => {
		const { blocks } = await run("openai.chat.completions", sseResponse(`${sseText([
			...partialChat,
			{ data: { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] } },
		])}data: [DONE]\n\n`));
		expect(blocks.at(-1)?.data).toBe("[DONE]");
		expect(blocks.some((block) => block.data?.error)).toBe(false);
	});
});

describe("multi-choice Chat completion", () => {
	const chunk = (...choices: any[]) => ({ data: { id: "c", object: "chat.completion.chunk", choices } });
	const start = chunk({ index: 0, delta: { content: "A" } }, { index: 1, delta: { role: "assistant" } });
	const stop = (index: number) => chunk({ index, delta: {}, finish_reason: "stop" });
	const chat = (frames: SourceFrame[]) => run("openai.chat.completions", sseResponse(sseText(frames)));

	it.each([0, 1])("requires both stops when choice %i finishes first", async (first) => {
		const partial = await chat([start, stop(first)]);
		expect(partial.blocks.at(-1)?.data).toMatchObject({ error: { code: "upstream_stream_failure" } });
		expect(partial.usageInfo).toEqual([{ aborted: true, sawFinalUsage: false }]);
		const complete = await chat([start, stop(first), stop(1 - first)]);
		expect(complete.blocks.at(-1)?.data).toBe("[DONE]");
		expect(complete.usageInfo[0].aborted).toBe(false);
	});

	it("fails on a transport reset with one open choice", async () => {
		let sent = false;
		const upstream = new Response(new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent) return controller.error(new Error("connection reset"));
				sent = true;
				controller.enqueue(new TextEncoder().encode(sseText([start, stop(0)])));
			},
		}), { headers: { "Content-Type": "text/event-stream" } });
		const result = await run("openai.chat.completions", upstream);
		expect(result.blocks.at(-1)?.data).toMatchObject({ error: { code: "upstream_stream_failure" } });
		expect(result.usageInfo[0].aborted).toBe(true);
	});

	it("includes choices first seen after a stop", async () => {
		const result = await chat([stop(0), chunk({ index: 1, delta: { content: "B" } })]);
		expect(result.usageInfo[0].aborted).toBe(true);
	});

	it("accepts a whole response snapshot after one stop", async () => {
		const result = await chat([start, stop(1), { data: { object: "chat.completion",
			choices: [{ index: 0, message: { content: "A" }, finish_reason: "stop" }] } }]);
		expect(result.blocks.at(-1)?.data).toBe("[DONE]");
		expect(result.usageInfo[0].aborted).toBe(false);
	});
});
