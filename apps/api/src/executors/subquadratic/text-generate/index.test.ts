import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRChatRequest } from "@core/ir";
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
