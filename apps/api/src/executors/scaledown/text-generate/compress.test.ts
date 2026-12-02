import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRChatRequest } from "@core/ir";
import type { ExecutorExecuteArgs } from "@executors/types";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { executor } from "./index";

beforeEach(() => setupRuntimeFromEnv({ SCALEDOWN_API_KEY: "scaledown-test" }));
afterEach(() => { vi.restoreAllMocks(); teardownTestRuntime(); });

const text = (value: string) => [{ type: "text" as const, text: value }];
const CONTEXT = "Phaseo routes each request to the best available provider. It tracks latency, uptime and price.";

function argsFor(overrides: Partial<IRChatRequest> = {}, protocol = "openai.chat.completions"): ExecutorExecuteArgs {
	return {
		providerId: "scaledown", providerModelSlug: "compress", endpoint: "chat.completions",
		requestId: "req_compress", workspaceId: "ws_test", byokMeta: [], pricingCard: {}, meta: {},
		capability: "text.generate", protocol,
		ir: { model: "scaledown/compress", stream: false, messages: [
			{ role: "system", content: text(CONTEXT) },
			{ role: "user", content: text("How does Phaseo pick a provider?") },
		], ...overrides },
	} as ExecutorExecuteArgs;
}

const compressed = () => Response.json({
	results: { success: true, compressed_prompt: "Phaseo routes requests to best provider; tracks latency, uptime, price.",
		original_prompt: "How does Phaseo pick a provider?", original_prompt_tokens: 22, compressed_prompt_tokens: 12, compression_ratio: 0.55 },
	model_used: "gpt-4o", input_tokens: 22, total_original_tokens: 22, total_compressed_tokens: 12,
	num_pairs_processed: 1, num_successful: 1, num_failed: 0, successful: true, partially_successful: false, latency_ms: 900,
});

describe("ScaleDown Compress on the chat surfaces", () => {
	it("sends the system text as context and the last user message as the prompt", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(compressed());
		const result = await executor(argsFor());
		expect(result.upstream.status).toBe(200);
		expect(fetchMock.mock.calls[0][0]).toBe("https://api.scaledown.ai/compress/raw/");
		const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
		expect(headers.get("x-api-key")).toBe("scaledown-test");
		expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
			context: CONTEXT, prompt: "How does Phaseo pick a provider?", scaledown: { rate: "auto" },
		});
		if (result.kind !== "completed") throw new Error("expected a completed result");
		expect(JSON.stringify(result.ir)).toContain("Phaseo routes requests to best provider");
		expect(result.bill.usage).toMatchObject({ input_tokens: 22, output_tokens: 12 });
	});

	it("passes provider_options.scaledown.rate and keeps earlier turns in order", async () => {
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(compressed());
		await executor(argsFor({ vendor: { scaledown: { rate: 0.5 } }, messages: [
			{ role: "user", content: text("Here are my notes: the build failed twice on Monday.") },
			{ role: "assistant", content: text("Noted.") },
			{ role: "user", content: text("What failed?") },
		] }));
		const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
		expect(body.scaledown).toEqual({ rate: 0.5 });
		expect(body.prompt).toBe("What failed?");
		expect(body.context).toBe("User: Here are my notes: the build failed twice on Monday.\n\nAssistant: Noted.");
	});

	it("replays the compressed context as a stream when the client streams", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(compressed());
		const result = await executor(argsFor({ stream: true }));
		expect(result.kind).toBe("stream");
		if (result.kind !== "stream") return;
		const body = await new Response(result.stream).text();
		expect(body).toContain("Phaseo routes requests to best provider");
		expect(body.trim().endsWith("data: [DONE]")).toBe(true);
	});

	it("passes an upstream error through without billing", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ message: "Endpoint request timed out" }, { status: 504 }));
		const result = await executor(argsFor());
		expect(result.upstream.status).toBe(504);
		expect(result.bill.usage).toBeUndefined();
	});

	it.each(["openai.chat.completions", "openai.responses", "anthropic.messages"])(
		"rejects output limits before streaming or calling upstream on %s", async (protocol) => {
			const fetchMock = vi.spyOn(globalThis, "fetch");
			const result = await executor(argsFor({ maxTokens: 1, stream: true }, protocol));
			expect(result.upstream.status).toBe(400);
			expect(await result.upstream.text()).toContain("does not support output-token limits");
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);

	it.each([
		["an output-token limit", { maxTokens: 1 }],
		["no context", { messages: [{ role: "user", content: text("Compress me") }] }],
		["no user prompt", { messages: [{ role: "system", content: text(CONTEXT) }] }],
		["rate out of range", { vendor: { scaledown: { rate: 1.5 } } }],
		["rate as a word", { vendor: { scaledown: { rate: "high" } } }],
		["tools", { tools: [{ name: "f", parameters: {} }] }],
		["json output", { responseFormat: { type: "json_object" } }],
		["an image", { messages: [{ role: "system", content: text(CONTEXT) },
			{ role: "user", content: [{ type: "image", source: "url", data: "https://example.com/a.png" }] }] }],
	] as Array<[string, Partial<IRChatRequest>]>)("refuses %s before a request", async (_label, overrides) => {
		const fetchMock = vi.spyOn(globalThis, "fetch");
		const result = await executor(argsFor(overrides));
		expect(result.upstream.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
