import { describe, expect, test, vi } from "vitest";
import { Phaseo } from "../src/index.js";

describe("Phaseo chat helpers", () => {
  test("preserves gateway chat metadata through generateText", async () => {
    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://example.test/chat/completions");
      expect(init?.method).toBe("POST");
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer sk_test_123",
      });
      return new Response(
        JSON.stringify({
          id: "req_123",
          nativeResponseId: "chatcmpl_123",
          object: "chat.completion",
          created: 1_723_000_000,
          model: "openai/gpt-5-nano",
          provider: "openai",
          session_id: "session_ts_chat_1",
          upstream_request_id: "upstream_ts_chat_1",
          provider_attempts: [{ provider: "openai", status_code: 200, duration_ms: 412 }],
          pricing_lines: [{ provider: "openai", cost_usd: 0.0025 }],
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "hi" },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 1,
            completion_tokens: 1,
            total_tokens: 2,
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }) as unknown as typeof fetch;

    const client = new Phaseo({
      apiKey: "sk_test_123",
      baseUrl: "https://example.test",
      fetchImpl,
    });

    const response = await client.generateText({
      model: "openai/gpt-5-nano",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(response.provider).toBe("openai");
    expect(response.nativeResponseId).toBe("chatcmpl_123");
    expect((response as any).session_id).toBe("session_ts_chat_1");
    expect((response as any).upstream_request_id).toBe("upstream_ts_chat_1");
    expect((response as any).provider_attempts).toEqual([{ provider: "openai", status_code: 200, duration_ms: 412 }]);
    expect((response as any).pricing_lines).toEqual([{ provider: "openai", cost_usd: 0.0025 }]);
    expect(response.choices?.[0]?.message?.content).toBe("hi");
  });

  test("reads fragmented UTF-8, multiple lines per chunk and a final line without a newline", async () => {
    const encoder = new TextEncoder();
    const first = "data: " + "x".repeat(65_528) + "🌊";
    const bytes = encoder.encode(first);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 128) controller.enqueue(bytes.subarray(i, i + 128));
        controller.enqueue(encoder.encode("\r"));
        controller.enqueue(encoder.encode("\n\r\n data: second \n\ndata: thi"));
        controller.enqueue(encoder.encode("rd"));
        controller.close();
      },
    });
    const client = new Phaseo({ apiKey: "test", modelLifecycleChecks: false, fetchImpl: async () => new Response(body) });
    const lines = [];
    for await (const line of client.streamText({ model: "test", messages: [] })) lines.push(line);
    expect(lines).toEqual([first, "data: second", "data: third"]);
  });

  test("propagates a dropped stream without emitting an incomplete line", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
    const client = new Phaseo({ apiKey: "test", modelLifecycleChecks: false, fetchImpl: async () => new Response(body) });
    const lines = client.streamText({ model: "test", messages: [] });
    source.enqueue(new TextEncoder().encode("data: ready\ndata: partial"));
    expect((await lines.next()).value).toBe("data: ready");
    source.error(new Error("connection lost"));
    await expect(lines.next()).rejects.toThrow("connection lost");
  });

  test("parses chat stream chunks with text and usage", async () => {
    const encoder = new TextEncoder();
    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://example.test/chat/completions");
      expect(init?.method).toBe("POST");

      const body = JSON.parse(String(init?.body));
      expect(body.stream).toBe(true);

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(
              'data: {"choices":[{"delta":{"content":"hel"}}]}\n\n',
            ));
            controller.enqueue(encoder.encode(
              'data: {"choices":[{"delta":{"content":"lo"}}],"usage":{"completion_tokens_details":{"reasoning_tokens":7}}}\n\n',
            ));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        },
      );
    }) as unknown as typeof fetch;

    const client = new Phaseo({
      apiKey: "sk_test_123",
      baseUrl: "https://example.test",
      fetchImpl,
    });

    let text = "";
    let reasoningTokens: number | null | undefined = null;

    for await (const chunk of client.streamChat({
      model: "openai/gpt-5-nano",
      messages: [{ role: "user", content: "hi" }],
    })) {
      text += chunk.text;
      if (chunk.reasoningTokens !== null) {
        reasoningTokens = chunk.reasoningTokens;
      }
    }

    expect(text).toBe("hello");
    expect(reasoningTokens).toBe(7);
  });

  test("parses response stream chunks with text and usage", async () => {
    const encoder = new TextEncoder();
    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://example.test/responses");
      expect(init?.method).toBe("POST");

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(
              'data: {"type":"response.output_text.delta","delta":"hel"}\n\n',
            ));
            controller.enqueue(encoder.encode(
              'data: {"type":"response.completed","response":{"usage":{"output_tokens_details":{"reasoning_tokens":9}}}}\n\n',
            ));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        },
      );
    }) as unknown as typeof fetch;

    const client = new Phaseo({
      apiKey: "sk_test_123",
      baseUrl: "https://example.test",
      fetchImpl,
    });

    let text = "";
    let reasoningTokens: number | null | undefined = null;

    for await (const chunk of client.streamResponses({
      model: "openai/gpt-5-nano",
      input: "hi",
    })) {
      text += chunk.text;
      if (chunk.reasoningTokens !== null) {
        reasoningTokens = chunk.reasoningTokens;
      }
    }

    expect(text).toBe("hel");
    expect(reasoningTokens).toBe(9);
  });

  test("names response stream chunks from the SSE event line when the data has no type", async () => {
    const encoder = new TextEncoder();
    const fetchImpl: typeof fetch = vi.fn(async () => new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('event: response.reasoning_text.delta\ndata: {"delta":"think"}\n\n'));
          controller.enqueue(encoder.encode('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}\n\n'));
          controller.enqueue(encoder.encode('data: {"delta":"!"}\n\n'));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    )) as unknown as typeof fetch;

    const client = new Phaseo({ apiKey: "sk_test_123", baseUrl: "https://example.test", fetchImpl });
    const dataChunks = [];
    let text = "";
    for await (const chunk of client.streamResponses({ model: "openai/gpt-5-nano", input: "hi" })) {
      if (typeof chunk.delta === "string") dataChunks.push({ type: chunk.type, delta: chunk.delta });
      text += chunk.text;
    }

    expect(dataChunks).toEqual([
      { type: "response.reasoning_text.delta", delta: "think" },
      { type: "response.output_text.delta", delta: "hi" },
      { type: undefined, delta: "!" },
    ]);
    // The reasoning delta, named only on its event: line, is not reply text.
    expect(text).toBe("hi!");
  });

  test("parses message stream chunks with text and usage", async () => {
    const encoder = new TextEncoder();
    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://example.test/messages");
      expect(init?.method).toBe("POST");

      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(
              'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
            ));
            controller.enqueue(encoder.encode(
              'data: {"type":"message_delta","message":{"usage":{"reasoning_tokens":3}}}\n\n',
            ));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        },
      );
    }) as unknown as typeof fetch;

    const client = new Phaseo({
      apiKey: "sk_test_123",
      baseUrl: "https://example.test",
      fetchImpl,
    });

    let text = "";
    let reasoningTokens: number | null | undefined = null;

    for await (const chunk of client.streamMessages({
      model: "anthropic/claude-sonnet-4.5",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 16,
    } as any)) {
      text += chunk.text;
      if (chunk.reasoningTokens !== null) {
        reasoningTokens = chunk.reasoningTokens;
      }
    }

    expect(text).toBe("hi");
    expect(reasoningTokens).toBe(3);
  });
});

test.each([false, true])("snapshots chat messages before asynchronous work (stream %s)", async (stream) => {
  const bodies: unknown[] = [];
  const client = new Phaseo({
    apiKey: "sk_test",
    baseUrl: "https://example.test",
    fetchImpl: async (_, init) => {
      bodies.push(JSON.parse(String(init?.body)).messages);
      return stream
        ? new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } })
        : Response.json({ choices: [] });
    },
  });
  const messages = [{ role: "user" as const, content: "first" }];
  const request = { model: "openai/gpt-5-nano" as const, messages };
  const result = stream ? client.streamText(request).next() : client.generateText(request);
  messages.push({ role: "user", content: "later" });
  await result;
  expect(bodies).toEqual([[{ role: "user", content: "first" }]]);
});

test("rejects a non-array message list before sending either request", async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  const client = new Phaseo({ apiKey: "sk_test", baseUrl: "https://example.test", fetchImpl });
  const request = { model: "openai/gpt-5-nano" as const, messages: "invalid" as never };
  await expect(client.generateText(request)).rejects.toThrow(TypeError);
  await expect(client.streamText(request).next()).rejects.toThrow(TypeError);
  expect(fetchImpl).not.toHaveBeenCalled();
});
