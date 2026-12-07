import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRChatRequest, IRChatResponse } from "@core/ir";
import { openReasoningState, sealReasoningState } from "@core/reasoning-state";
import { encodeOpenAIChatResponse } from "@protocols/openai-chat/encode";
import type { ExecutorExecuteArgs } from "@executors/types";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { executor } from "./index";

// The provider key comes from the GATEWAY_PROVIDER_KEYS bundle, as in production.
beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ SUBQ_API_KEY: "subq-test-key" }) } as any));
afterEach(() => { vi.restoreAllMocks(); teardownTestRuntime(); });

function argsFor(overrides: Partial<IRChatRequest> = {}): ExecutorExecuteArgs {
	return {
		providerId: "subquadratic", providerModelSlug: "subq-savant-1.4", endpoint: "chat.completions",
		requestId: "req_subq_savant", workspaceId: "ws_test", byokMeta: [], pricingCard: {}, meta: {},
		capability: "text.generate", protocol: "openai.chat.completions",
		ir: { model: "subquadratic/subq-savant-1.4", stream: false,
			messages: [{ role: "user", content: [{ type: "text", text: "Summarise the contract." }] }], ...overrides },
	} as ExecutorExecuteArgs;
}

const completion = () => Response.json({
	id: "chatcmpl-subq", object: "chat.completion", created: 1765000000, model: "subq-savant-1.4",
	choices: [{ index: 0, message: { role: "assistant", content: "Done.", reasoning: "Read it." }, finish_reason: "stop" }],
	usage: {
		prompt_tokens: 1000, completion_tokens: 300, total_tokens: 1300,
		prompt_tokens_details: { cached_tokens: 600 },
		completion_tokens_details: { reasoning_tokens: 250 },
	},
	metadata: {},
});

async function send(overrides: Partial<IRChatRequest> = {}) {
	const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => completion());
	const result = await executor(argsFor(overrides));
	const body = fetchMock.mock.calls[0] ? JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) : null;
	return { result, fetchMock, body };
}

describe("SubQ Savant text executor", () => {
	it("sends Chat Completions to api.subq.ai with the bundled key and bills cached and reasoning tokens", async () => {
		const { result, fetchMock, body } = await send({ maxTokens: 20_000 });
		expect(result.upstream.status).toBe(200);
		expect(fetchMock.mock.calls[0][0]).toBe("https://api.subq.ai/v1/chat/completions");
		expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("authorization")).toBe("Bearer subq-test-key");
		expect(body).toMatchObject({ model: "subq-savant-1.4", max_tokens: 20_000 });
		expect(body.max_completion_tokens).toBeUndefined();
		// Reasoning tokens are part of completion_tokens and billed as output.
		// Cached prompt tokens are billed at the cached rate, the rest at the input rate.
		expect(result.bill.usage).toMatchObject({
			input_tokens: 1000, input_text_tokens: 400, cached_read_text_tokens: 600,
			output_tokens: 300, output_text_tokens: 300, reasoning_tokens: 250, total_tokens: 1300,
		});
	});

	it("accepts temperature 1 and sends it", async () => {
		const { result, body } = await send({ temperature: 1 });
		expect(result.upstream.status).toBe(200);
		expect(body.temperature).toBe(1);
	});

	it.each([0, 0.7, 2])("rejects temperature %s locally", async (temperature) => {
		const { result, fetchMock } = await send({ temperature });
		expect(result.upstream.status).toBe(400);
		expect((await result.upstream.json()).message).toContain("temperature at 1");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		["instant", "low"], ["minimal", "low"], ["low", "low"],
		["medium", "high"], ["high", "high"],
		["xhigh", "max"], ["max", "max"],
	] as const)("maps reasoning effort %s to %s", async (effort, expected) => {
		const { body } = await send({ reasoning: { effort } });
		expect(body.reasoning_effort).toBe(expected);
		expect(body.reasoning).toBeUndefined();
	});

	it("leaves reasoning_effort to SubQ's default when only enabled is set", async () => {
		const { body } = await send({ reasoning: { enabled: true } });
		expect(body.reasoning_effort).toBeUndefined();
	});

	it.each([
		["reasoning effort none", { reasoning: { effort: "none" } }, "cannot turn reasoning off"],
		["reasoning disabled", { reasoning: { enabled: false } }, "cannot turn reasoning off"],
		["logprobs", { logprobs: true }, "logprobs"],
		["logit_bias", { logitBias: { "42": 1 } }, "logit_bias"],
		["tool_choice required", { toolChoice: "required" }, "tool_choice"],
		["a named tool_choice", { toolChoice: { name: "lookup" } }, "tool_choice"],
		["web search", { webSearchOptions: {} }, "web_search_options"],
		["audio output", { modalities: ["text", "audio"] }, "audio"],
		["remote image URLs", { messages: [{ role: "user", content: [{ type: "image", source: "url", data: "https://example.com/a.png" }] }] }, "data URLs"],
		["audio input", { messages: [{ role: "user", content: [{ type: "audio", source: "data", data: "AAAA", format: "wav" }] }] }, "audio and video"],
	] as Array<[string, Partial<IRChatRequest>, string]>)("rejects %s locally", async (_label, overrides, text) => {
		const { result, fetchMock } = await send(overrides);
		expect(result.upstream.status).toBe(400);
		expect((await result.upstream.json()).message).toContain(text);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("sends inline images as image_url data URLs", async () => {
		const { result, body } = await send({
			messages: [{ role: "user", content: [
				{ type: "text", text: "What is this?" },
				{ type: "image", source: "data", data: "iVBORw0KGgo=", mimeType: "image/png" },
			] }],
		});
		expect(result.upstream.status).toBe(200);
		expect(JSON.stringify(body.messages)).toContain("data:image/png;base64,iVBORw0KGgo=");
	});
});

// Live Savant replies carry `message.reasoning` as an opaque token ("rt1.0.…"), not
// the readable text the docs describe (https://docs.subq.ai/endpoints/chat-completions-api/).
const TOKEN = "rt1.0.71wJyCpuQk8sZ0aGVsbG8tb3BhcXVlLXJlYXNvbmluZw";

function sse(frames: unknown[]): Response {
	const body = frames.map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`).join("");
	return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function streamChunk(delta: Record<string, unknown>, finish: string | null = null) {
	return { id: "chatcmpl-subq", object: "chat.completion.chunk", created: 1765000000, model: "subq-savant-1.4", choices: [{ index: 0, delta, finish_reason: finish }] };
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
	return await new Response(stream).text();
}

function dataFrames(text: string): any[] {
	return text.split(/\n\n/).map((frame) => frame.split("\n").find((line) => line.startsWith("data: "))?.slice(6))
		.filter((data): data is string => Boolean(data) && data !== "[DONE]")
		.map((data) => { try { return JSON.parse(data); } catch { return null; } })
		.filter(Boolean);
}

describe("SubQ Savant encrypted reasoning", () => {
	it("returns the opaque token as sealed encrypted reasoning, not as reasoning text", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
			id: "chatcmpl-subq", object: "chat.completion", created: 1765000000, model: "subq-savant-1.4",
			choices: [{ index: 0, message: { role: "assistant", content: "Done.", reasoning: TOKEN }, finish_reason: "stop" }],
			usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
		}));
		const result = await executor(argsFor());
		expect(result.kind).toBe("completed");
		const ir = (result as any).ir as IRChatResponse;
		const reasoning = ir.choices[0].message.content.find((part) => part.type === "reasoning_text") as any;
		expect(reasoning).toMatchObject({ text: "", encryptedContent: TOKEN, reasoningFormat: "subquadratic-v1" });

		const encoded = encodeOpenAIChatResponse(ir, "req_subq_savant") as any;
		const message = encoded.choices[0].message;
		expect(message.content).toBe("Done.");
		expect(JSON.stringify([message.reasoning_content, message.reasoning])).not.toContain("rt1.0.");
		expect(message.reasoning_details).toHaveLength(1);
		expect(message.reasoning_details[0]).toMatchObject({ type: "reasoning.encrypted", format: "subquadratic-v1" });
		expect(openReasoningState(message.reasoning_details[0].data)).toMatchObject({
			format: "subquadratic-v1", kind: "encrypted", value: TOKEN, provider: "subquadratic",
		});
	});

	it("leaves plain-text reasoning readable", async () => {
		const { result } = await send();
		const ir = (result as any).ir as IRChatResponse;
		expect(ir.choices[0].message.content.find((part) => part.type === "reasoning_text")).toMatchObject({ text: "Read it." });
	});

	it("never sends the token back to SubQ on the next turn", async () => {
		const sealed = sealReasoningState({ format: "subquadratic-v1", kind: "encrypted", value: TOKEN, provider: "subquadratic", model: "subquadratic/subq-savant-1.4" });
		const opened = openReasoningState(sealed)!;
		const { body } = await send({
			messages: [
				{ role: "user", content: [{ type: "text", text: "Hi" }] },
				{ role: "assistant", content: [{ type: "reasoning_text", text: "", encryptedContent: opened.value, reasoningFormat: opened.format }, { type: "text", text: "Hello." }] },
				{ role: "user", content: [{ type: "text", text: "Again" }] },
			],
		});
		expect(JSON.stringify(body)).not.toContain("rt1.0.");
		expect(body.messages[1]).toMatchObject({ role: "assistant", content: "Hello." });
	});

	it("streams the token, split across deltas, as one sealed encrypted entry to Chat clients", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => sse([
			streamChunk({ role: "assistant", reasoning: TOKEN.slice(0, 20) }),
			streamChunk({ reasoning: TOKEN.slice(20) }),
			streamChunk({ content: "Done" }),
			streamChunk({ content: "." }, "stop"),
			{ id: "chatcmpl-subq", object: "chat.completion.chunk", created: 1765000000, model: "subq-savant-1.4", choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
			"[DONE]",
		]));
		const result = await executor(argsFor({ stream: true }));
		expect(result.kind).toBe("stream");
		const text = await readAll((result as any).stream);
		// The token appears only inside the sealed reasoning_details entry.
		expect(text.replace(/"data":"phx1.[^"]+"/g, "")).not.toContain("rt1.0.");
		const deltas = dataFrames(text).map((frame) => frame.choices?.[0]?.delta).filter(Boolean);
		expect(deltas.map((delta) => delta.content ?? "").join("")).toBe("Done.");
		expect(deltas.some((delta) => delta.reasoning || delta.reasoning_content)).toBe(false);
		const details = deltas.flatMap((delta) => delta.reasoning_details ?? []);
		expect(details).toHaveLength(1);
		expect(details[0]).toMatchObject({ type: "reasoning.encrypted", format: "subquadratic-v1" });
		expect(openReasoningState(details[0].data)).toMatchObject({ format: "subquadratic-v1", kind: "encrypted", value: TOKEN });
	});

	it("holds back a split token prefix until it completes", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => sse([
			streamChunk({ role: "assistant", reasoning: "rt1" }),
			streamChunk({ reasoning: ".0.payload" }),
			streamChunk({ content: "Done." }, "stop"),
			"[DONE]",
		]));
		const result = await executor(argsFor({ stream: true }));
		const text = await readAll((result as any).stream);
		const deltas = dataFrames(text).map((frame) => frame.choices?.[0]?.delta).filter(Boolean);
		expect(deltas.some((delta) => delta.reasoning || delta.reasoning_content)).toBe(false);
		const details = deltas.flatMap((delta) => delta.reasoning_details ?? []);
		expect(details).toHaveLength(1);
		expect(openReasoningState(details[0].data)).toMatchObject({ format: "subquadratic-v1", kind: "encrypted", value: "rt1.0.payload" });
	});

	it("releases held-back text as plain reasoning when it is not the token prefix", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => sse([
			streamChunk({ role: "assistant", reasoning: "rt1" }),
			streamChunk({ reasoning: " rows to check." }),
			streamChunk({ reasoning: "r" }),
			streamChunk({ content: "Done." }, "stop"),
			"[DONE]",
		]));
		const result = await executor(argsFor({ stream: true }));
		const text = await readAll((result as any).stream);
		const deltas = dataFrames(text).map((frame) => frame.choices?.[0]?.delta).filter(Boolean);
		expect(deltas.map((delta) => delta.reasoning ?? delta.reasoning_content ?? "").join("")).toBe("rt1 rows to check.r");
		expect(deltas.flatMap((delta) => delta.reasoning_details ?? []).filter((detail: any) => detail.type === "reasoning.encrypted")).toHaveLength(0);
	});

	it("streams the token to Responses clients as the reasoning item's encrypted_content", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => sse([
			streamChunk({ role: "assistant", reasoning: TOKEN }),
			streamChunk({ content: "Done." }, "stop"),
			"[DONE]",
		]));
		const result = await executor({ ...argsFor({ stream: true }), endpoint: "responses", protocol: "openai.responses" } as ExecutorExecuteArgs);
		const text = await readAll((result as any).stream);
		expect(text).not.toContain("response.reasoning_text.delta");
		const completed = dataFrames(text).find((frame) => frame?.response?.status === "completed")?.response;
		const item = completed.output.find((entry: any) => entry.type === "reasoning");
		expect(item.content ?? []).toEqual([]);
		expect(openReasoningState(item.encrypted_content)).toMatchObject({ format: "subquadratic-v1", value: TOKEN });
		expect(completed.output.find((entry: any) => entry.type === "message").content[0].text).toBe("Done.");
	});
});
