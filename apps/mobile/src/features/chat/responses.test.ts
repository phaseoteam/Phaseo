import { buildResponsesBody, readResponsesStream, toResponsesInput, type ChatToolCall } from "./responses";
import { MATH_FORMATTING } from "./settings";
import { StreamError } from "./stream";

const sse = (events: Record<string, unknown>[]) => {
  const text = events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });
};

describe("the Responses body", () => {
  test("carries the system prompt, the thread in Responses parts, the connections and the settings by their Responses names", () => {
    const tools = [{ type: "phaseo:mcp", server: "linear" }];
    const body = buildResponsesBody({
      model: "openai/gpt-6.1",
      messages: [
        { role: "user", content: [{ type: "text", text: "What's this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }, { type: "input_audio", input_audio: { data: "BBB", format: "mp3" } }] },
        { role: "assistant", content: "A chart." },
      ],
      settings: { maxOutputTokens: 400, temperature: 0.2, systemPrompt: "Be brief." },
      tools,
    });
    expect(body).toEqual({
      model: "openai/gpt-6.1",
      input: [
        { role: "system", content: `${MATH_FORMATTING}\n\nBe brief.` },
        { role: "user", content: [{ type: "input_text", text: "What's this?" }, { type: "input_image", image_url: "data:image/png;base64,AAA" }, { type: "input_audio", input_audio: { data: "BBB", format: "mp3" } }] },
        { role: "assistant", content: "A chart." },
      ],
      tools,
      stream: true,
      temperature: 0.2,
      max_output_tokens: 400,
    });
    expect("max_tokens" in body).toBe(false);
    expect(toResponsesInput([{ role: "user", content: "hi" }])).toEqual([{ role: "user", content: "hi" }]);
  });
});

describe("reading the stream", () => {
  test("keeps text, a call the gateway ran with its result, and a call handed back without one", async () => {
    const seen: ChatToolCall[][] = [];
    const text: string[] = [];
    const result = await readResponsesStream(sse([
      { type: "response.created", response: { id: "r1" } },
      { type: "response.reasoning_text.delta", delta: "thinking" },
      { type: "response.output_item.added", output_index: 0, item: { id: "fc_1", type: "function_call", call_id: "call_1", name: "linear__list_issues", arguments: "", status: "in_progress" } },
      { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: "{\"team\":" },
      { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: "\"PHA\"}" },
      { type: "response.output_item.done", output_index: 0, item: { id: "fc_1", type: "function_call", call_id: "call_1", name: "linear__list_issues", arguments: "{\"team\":\"PHA\"}", status: "completed", output: "{\"status\":\"ok\"}" } },
      { type: "response.output_text.delta", delta: "Filing " },
      { type: "response.output_text.delta", delta: "it." },
      { type: "response.output_item.added", output_index: 2, item: { id: "fc_2", type: "function_call", call_id: "call_2", name: "linear__create_issue", arguments: "", status: "in_progress" } },
      { type: "response.function_call_arguments.done", item_id: "fc_2", arguments: "{\"title\":\"Bug\"}" },
      { type: "response.output_item.done", output_index: 2, item: { id: "fc_2", type: "function_call", call_id: "call_2", name: "linear__create_issue", arguments: "{\"title\":\"Bug\"}", status: "completed" } },
      { type: "response.completed", response: { usage: { input_tokens: 12, output_tokens: 7, cost: 0.002 } } },
    ]), { onText: (delta) => text.push(delta), onToolCalls: (calls) => seen.push(calls.map((entry) => ({ ...entry }))) });
    expect(result.text).toBe("Filing it.");
    expect(text).toEqual(["Filing ", "it."]);
    expect(result.reasoning).toBe("thinking");
    expect(result.toolCalls).toEqual([
      { id: "call_1", name: "linear__list_issues", inputText: "{\"team\":\"PHA\"}", output: "{\"status\":\"ok\"}", status: "completed" },
      { id: "call_2", name: "linear__create_issue", inputText: "{\"title\":\"Bug\"}", status: "completed" },
    ]);
    // Rows show the call running while its arguments arrive.
    expect(seen[0]).toEqual([{ id: "call_1", name: "linear__list_issues", inputText: "", status: "running" }]);
    expect(result.usage).toMatchObject({ prompt_tokens: 12, completion_tokens: 7, cost: 0.002 });
  });

  test("reports a failed response and an answer cut off by its output limit", async () => {
    await expect(readResponsesStream(sse([{ type: "response.failed", response: { error: { message: "Upstream broke" } } }]), { onText: () => {} })).rejects.toThrow("Upstream broke");
    const cut = readResponsesStream(sse([{ type: "response.output_text.delta", delta: "Half" }, { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } }]), { onText: () => {} });
    await expect(cut).rejects.toBeInstanceOf(StreamError);
    await expect(readResponsesStream(sse([{ type: "response.output_item.done", item: { type: "function_call", call_id: "c", name: "linear__x" } }]), { onText: () => {} })).rejects.toMatchObject({ code: "stream_truncated" });
  });
});
