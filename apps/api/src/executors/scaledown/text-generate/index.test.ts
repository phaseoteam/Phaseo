import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRChatRequest } from "@core/ir";
import type { ExecutorExecuteArgs } from "@executors/types";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { executor } from "./index";

beforeEach(() => setupRuntimeFromEnv({ SCALEDOWN_API_KEY: "scaledown-test" }));
afterEach(() => { vi.restoreAllMocks(); teardownTestRuntime(); });

const invoice = {
	type: "json_schema" as const, name: "invoice",
	schema: { type: "object", properties: { vendor: { type: "string", description: "company name" } } },
};
const bookTool = {
	name: "book_restaurant", description: "Book a restaurant table",
	parameters: { type: "object", properties: { restaurant: { type: "string" }, party_size: { type: "integer" }, time: { type: "string" } }, required: ["restaurant", "party_size", "time"] },
};
function argsFor(slug: string, overrides: Partial<IRChatRequest> = {}): ExecutorExecuteArgs {
	return {
		providerId: "scaledown", providerModelSlug: slug, endpoint: "chat.completions",
		requestId: "req_scaledown", workspaceId: "ws_test", byokMeta: [], pricingCard: {}, meta: {},
		capability: "text.generate", protocol: "openai.chat.completions",
		ir: { model: `scaledown/${slug}`, stream: false,
			messages: [{ role: "user", content: [{ type: "text", text: "Acme Corp invoiced $500." }] }], ...overrides },
	} as ExecutorExecuteArgs;
}
const completion = (content: Record<string, unknown>) => Response.json({
	id: "chatcmpl-1", object: "chat.completion", created: 1760000000, model: "extract-1",
	choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(content) }, finish_reason: "stop" }],
	usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
});

describe("ScaleDown Summarize and Extract", () => {
	it.each([undefined, false])("sends Extract with strict=%s as a non-strict schema and x-api-key", async (strict) => {
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(completion({ entities: [], structured_result: null }));
		const result = await executor(argsFor("extract-1", { responseFormat: { ...invoice, strict } }));
		expect(result.upstream.status).toBe(200);
		expect(fetchMock.mock.calls[0][0]).toBe("https://api.scaledown.ai/v1/chat/completions");
		const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
		expect(headers.get("x-api-key")).toBe("scaledown-test");
		const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
		expect(body).toMatchObject({ model: "extract-1", stream: false, response_format: { type: "json_schema", json_schema: { strict: false } } });
		expect(body.temperature).toBeUndefined();
	});
	it("accepts Extract over Messages, whose output_config schema is always strict", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(completion({ entities: [], structured_result: null }));
		const result = await executor({ ...argsFor("extract-1", { responseFormat: { ...invoice, strict: true }, maxTokens: 1024 }), protocol: "anthropic.messages" } as ExecutorExecuteArgs);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
		expect(body.response_format.json_schema.strict).toBe(false);
		expect(result.upstream.status).toBe(200);
	});
	it("sends Summarize with max_tokens and no sampling params", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(completion({ summary: "Acme billed $500." }));
		const result = await executor(argsFor("summarize-1", { maxTokens: 150 }));
		expect(result.upstream.status).toBe(200);
		const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
		expect(body.model).toBe("summarize-1");
		expect(body.max_tokens ?? body.max_completion_tokens).toBe(150);
		expect(body.temperature).toBeUndefined();
	});
	it("replays the one complete result as a stream when the pipeline streams", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(completion({ summary: "Acme billed $500." }));
		const result = await executor(argsFor("summarize-1", { stream: true }));
		const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
		expect(body.stream).toBe(false);
		expect(body.stream_options).toBeUndefined();
		expect(result.kind).toBe("stream");
		if (result.kind !== "stream") return;
		const text = await new Response(result.stream).text();
		expect(text).toContain("data: ");
		expect(text).toContain("Acme billed $500.");
		expect(text.trim().endsWith("data: [DONE]")).toBe(true);
		const finalized = await result.usageFinalizer();
		expect(finalized?.usage).toBeTruthy();
	});
	it.each([
		["summarize-1", { tools: [{ type: "function", function: { name: "f", parameters: {} } }] }],
		["extract-1", {}],
		["extract-1", { responseFormat: { type: "json_object" } }],
		["extract-1", { responseFormat: { ...invoice, strict: true } }],
		["summarize-1", { temperature: 0.7 }],
		["summarize-1", { topP: 0.9 }],
		["summarize-1", { topK: 5 }],
		["summarize-1", { minP: 0.1 }],
		["summarize-1", { seed: 0 }],
		["summarize-1", { stop: ["stop"] }],
		["summarize-1", { frequencyPenalty: 0 }],
		["summarize-1", { presencePenalty: 0 }],
		["summarize-1", { repetitionPenalty: 1 }],
		["summarize-1", { logitBias: {} }],
		["summarize-1", { logprobs: false }],
		["summarize-1", { topLogprobs: 0 }],
		["summarize-1", { toolChoice: "none" }],
		["summarize-1", { parallelToolCalls: false }],
		["summarize-1", { maxToolCalls: 1 }],
		["compress", {}],
		["toolcall", {}],
		["toolcall-fast", {}],
		["toolcall", { tools: [] }],
		["toolcall", { tools: [bookTool], toolChoice: "none" }],
		["toolcall", { tools: [bookTool], parallelToolCalls: true }],
		["toolcall", { tools: [bookTool], responseFormat: { type: "json_object" } }],
		["toolcall", { tools: [bookTool], logprobs: true }],
		["toolcall", { tools: Array.from({ length: 65 }, (_, i) => ({ ...bookTool, name: `f${i}` })) }],
		["toolcall", { tools: [bookTool, bookTool] }],
		["toolcall", { tools: [{ ...bookTool, type: "web_search_preview" }] }],
	] as Array<[string, Partial<IRChatRequest>]>)("rejects %s %o before a request", async (slug, overrides) => {
		const fetchMock = vi.spyOn(globalThis, "fetch");
		const result = await executor(argsFor(slug, overrides));
		expect(result.upstream.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

const toolCallCompletion = () => Response.json({
	id: "chatcmpl-2", object: "chat.completion", created: 1795282372, model: "toolcall",
	choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{
		id: "call_1", type: "function",
		function: { name: "book_restaurant", arguments: "{\"restaurant\":\"Le Petit Bistro\",\"party_size\":2,\"time\":\"20:00\"}" },
	}] } }],
	usage: { prompt_tokens: 201, completion_tokens: 29, total_tokens: 230 },
});

describe("ScaleDown Toolcall", () => {
	it.each(["toolcall", "toolcall-fast", "toolcall-fast-1"])("forwards tools and tool_choice for %s and returns one tool call", async (slug) => {
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(toolCallCompletion());
		const result = await executor(argsFor(slug, {
			tools: [bookTool], toolChoice: "required", temperature: 0.2, parallelToolCalls: false,
		}));
		expect(result.upstream.status).toBe(200);
		expect(fetchMock.mock.calls[0][0]).toBe("https://api.scaledown.ai/v1/chat/completions");
		const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
		expect(body).toMatchObject({ model: slug, stream: false, tool_choice: "required" });
		expect(body.tools).toHaveLength(1);
		expect(body.tools[0].function.name).toBe("book_restaurant");
		expect(body.parallel_tool_calls).toBeUndefined();
		expect(body.response_format).toBeUndefined();
		if (result.kind !== "completed") throw new Error("expected a completed result");
		expect(JSON.stringify(result.ir)).toContain("book_restaurant");
	});
	it("replays the tool call as a stream when the pipeline streams", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(toolCallCompletion());
		const result = await executor(argsFor("toolcall-1", { tools: [bookTool], stream: true }));
		expect(result.kind).toBe("stream");
		if (result.kind !== "stream") return;
		const text = await new Response(result.stream).text();
		expect(text).toContain("tool_calls");
		expect(text).toContain("book_restaurant");
		expect(text).toContain("Le Petit Bistro");
		expect(text.trim().endsWith("data: [DONE]")).toBe(true);
	});
});
