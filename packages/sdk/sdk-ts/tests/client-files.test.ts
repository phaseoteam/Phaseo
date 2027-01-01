import { describe, expect, test, vi } from "vitest";
import { Phaseo, toFile } from "../src/index.js";
import { Client, PhaseoHttpError } from "../src/runtime/client.js";
import { uploadFile } from "../src/oapi-gen/client/default.js";

describe("Phaseo file content helpers", () => {
  test("snapshots only the requested upload bytes before the caller reuses the buffer", async () => {
    for (const buffer of [new ArrayBuffer(8), new SharedArrayBuffer(8)]) {
      const bytes = new Uint8Array(buffer);
      bytes.set([99, 1, 2, 3, 4, 98]);
      const file = toFile(new DataView(buffer, 1, 4), "data.bin");
      bytes.fill(0);
      expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([1, 2, 3, 4]);
    }
  });

  test("keeps audio URL transcription requests as JSON", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: "test", audio_url: "https://example.test/audio.wav" });
      return new Response(JSON.stringify({ text: "hello" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    const client = new Phaseo({ apiKey: "sk_test", baseUrl: "https://example.test", fetchImpl });
    await client.generateTranscription({ model: "test", audio_url: "https://example.test/audio.wav" });
  });
  test("uploads user data through the generated multipart operation", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.body).toBeInstanceOf(FormData);
      const form = init!.body as FormData;
      expect(form.get("purpose")).toBe("user_data");
      expect(await (form.get("file") as Blob).text()).toBe("sample");
      return new Response(JSON.stringify({ id: "file_1" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    await uploadFile(new Client({ baseUrl: "https://example.test", fetchImpl }), {
      body: { file: new Blob(["sample"], { type: "audio/wav" }), purpose: "user_data" },
    });
  });
  test("downloads file bytes through getFileContent", async () => {
    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://example.test/batches/files/file_123/content");
      expect(init?.method).toBe("GET");
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer sk_test_123",
      });
      return new Response('{"ok":true}\n', {
        status: 200,
        headers: { "Content-Type": "application/jsonl" },
      });
    }) as unknown as typeof fetch;

    const client = new Phaseo({
      apiKey: "sk_test_123",
      baseUrl: "https://example.test",
      fetchImpl,
    });

    const content = await client.getFileContent("file_123");

    expect(new TextDecoder().decode(content)).toBe('{"ok":true}\n');
  });

  test("uploads batch files through the batches API model surface", async () => {
    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://example.test/batches/files?model=llama-3.3-70b-versatile");
      expect(init?.method).toBe("POST");
      expect(init?.headers).toMatchObject({ Authorization: "Bearer sk_test_123" });
      expect(init?.body).toBeInstanceOf(FormData);
      return new Response(JSON.stringify({
        id: "file_groq_123",
        object: "file",
        purpose: "batch",
        status: "uploaded",
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;

    const client = new Phaseo({ apiKey: "sk_test_123", baseUrl: "https://example.test", fetchImpl });
    await expect(client.uploadFile({
      model: "llama-3.3-70b-versatile",
      purpose: "batch",
      file: new Blob(['{"ok":true}\n'], { type: "application/jsonl" }),
    })).resolves.toMatchObject({ id: "file_groq_123", status: "uploaded" });
  });

  test("surfaces HTTP errors from getFileContent", async () => {
    const fetchImpl: typeof fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: "not_found" }), {
        status: 404,
        statusText: "Not Found",
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const client = new Phaseo({
      apiKey: "sk_test_123",
      baseUrl: "https://example.test",
      fetchImpl,
    });

    await expect(client.getFileContent("file_missing_123")).rejects.toBeInstanceOf(PhaseoHttpError);
  });
});
