import { readChatCompletion, StreamError } from "./stream";

function body(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

const packet = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

describe("readChatCompletion", () => {
  it("keeps fragmented events across split CRLF separators and flushes the final event at EOF", async () => {
    const first = packet({ choices: [{ delta: { content: "Hello" } }] }).trimEnd();
    const last = packet({ choices: [{ delta: { content: " there" }, finish_reason: "stop" }] }).trimEnd();
    const chunks = [first.slice(0, 8), first.slice(8), "\r", "\n", "\r", "\n" + last.slice(0, 7), last.slice(7)];
    const deltas: string[] = [];
    const result = await readChatCompletion(body(chunks), { onText: (text) => deltas.push(text) });
    expect(deltas).toEqual(["Hello", " there"]);
    expect(result.text).toBe("Hello there");
  });

  it("reports a dropped connection during an incomplete event", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("data: {")); },
      pull(controller) { controller.error(new TypeError("disconnected")); },
    });
    await expect(readChatCompletion(stream, { onText: () => undefined }))
      .rejects.toMatchObject({ code: "stream_dropped", retryable: true });
  });

  it("joins text and reasoning deltas split across reads", async () => {
    const text: string[] = [];
    const thoughts: string[] = [];
    const full = packet({ choices: [{ delta: { reasoning: "Think" } }] }) + packet({ choices: [{ delta: { content: "Hel" } }] }) + packet({ choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] }) + packet({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } }) + "data: [DONE]\n\n";
    const result = await readChatCompletion(body([full.slice(0, 37), full.slice(37, 90), full.slice(90)]), { onText: (value) => text.push(value), onReasoning: (value) => thoughts.push(value) });
    expect(result.text).toBe("Hello");
    expect(result.reasoning).toBe("Think");
    expect(text.join("")).toBe("Hello");
    expect(thoughts).toEqual(["Think"]);
    expect(result.usage).toMatchObject({ prompt_tokens: 3, completion_tokens: 2 });
  });

  it("puts tool calls together from their streamed pieces", async () => {
    const full = packet({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "read_", arguments: "{\"pa" } }] } }] })
      + packet({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "file", arguments: "th\":\"x\"}" } }, { index: 1, function: { name: "search_code", arguments: "{}" } }] } }] })
      + packet({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) + "data: [DONE]\n\n";
    const result = await readChatCompletion(body([full]), { onText: () => undefined });
    expect(result.text).toBe("");
    expect(result.toolCalls).toEqual([{ id: "call_a", name: "read_file", arguments: "{\"path\":\"x\"}" }, { id: "call_1", name: "search_code", arguments: "{}" }]);
  });

  it("refuses tool calls from a stream that ended before it finished", async () => {
    const cut = packet({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "read_file", arguments: "{\"pa" } }] } }] });
    await expect(readChatCompletion(body([cut]), { onText: () => undefined })).rejects.toMatchObject({ code: "stream_truncated" });
  });

  it("surfaces a provider error sent mid-stream", async () => {
    await expect(readChatCompletion(body([packet({ choices: [{ delta: { content: "Hi" } }] }), packet({ error: { message: "Upstream overloaded" } })]), { onText: () => undefined }))
      .rejects.toMatchObject({ message: "Upstream overloaded", code: "stream_error" });
  });

  it("reports an answer cut off by the output limit", async () => {
    await expect(readChatCompletion(body([packet({ choices: [{ delta: { content: "Partial" }, finish_reason: "length" }] })]), { onText: () => undefined }))
      .rejects.toBeInstanceOf(StreamError);
  });
});
