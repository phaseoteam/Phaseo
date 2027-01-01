import { expect, it, vi } from "vitest";
import { readFakeCompletion } from "./fakeCompletion";

const text = 'data: {"choices":[{"delta":{"content":"🌱"}}]}\r\n\r\n';
const end = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
	'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n';

function stream(data: string, fragment = false) {
	return new Response(new ReadableStream({
		start(controller) {
			const bytes = new TextEncoder().encode(data);
			if (fragment) for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
			else controller.enqueue(bytes);
			controller.close();
		},
	}), { headers: { "Content-Type": "text/event-stream" } });
}

it.each([true, false])("handles UTF-8 and multiple frames with fragmentation=%s", async fragment => {
	const progress = vi.fn();
	expect(await readFakeCompletion(stream(text + end, fragment), true, progress)).toEqual({
		text: "🌱", input: 2, output: 1, finish: "stop", chunks: 1,
	});
	expect(progress).toHaveBeenCalledExactlyOnceWith("🌱");
});
it.each([text, text + "data: [DONE]\n\n", text + end + text, "data: {\n\n", end])("rejects malformed or incomplete streams", async data => {
	await expect(readFakeCompletion(stream(data), true, vi.fn())).rejects.toThrow();
});
