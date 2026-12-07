// Together usage billing regression (Dec 2026): every Together request billed 0 tokens.
// The gateway always streams Together upstream, and Together sends usage only when
// stream_options.include_usage is set: "usage": null on every content chunk, then a final
// chunk with choices: [] and the full usage. #2997 stopped sending stream_options to Together,
// so the final usage chunk never came.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExecutorExecuteArgs } from "@executors/types";
import { execute as executeTogether } from "@executors/together/text-generate";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { passthroughWithPricing } from "@pipeline/after/streaming";
import { bufferStreamToIR } from "../index";
import { installFetchMock, jsonResponse } from "../../../../../../tests/helpers/mock-fetch";
import { sseResponse } from "../../../../../../tests/helpers/sse";
import { setupTestRuntime, teardownTestRuntime } from "../../../../../../tests/helpers/runtime";

vi.mock("@supabase/supabase-js", () => ({
	createClient: () => ({}),
}));

beforeAll(() => {
	setupTestRuntime();
});

afterAll(() => {
	teardownTestRuntime();
});

const TOGETHER_CHAT_URL = "https://api.together.example/v1/chat/completions";
const MODEL = "openai/gpt-oss-120b";

const TOGETHER_USAGE = {
	prompt_tokens: 72,
	completion_tokens: 41,
	total_tokens: 113,
	prompt_tokens_details: { cached_tokens: 0 },
	completion_tokens_details: { reasoning_tokens: 29 },
};

const chunk = (choices: unknown[], usage: unknown) => ({
	id: "o9Xk2-together",
	object: "chat.completion.chunk",
	created: 1765100000,
	model: MODEL,
	choices,
	usage,
});

// Together's stream with include_usage: usage is null on every content chunk (including the
// one carrying finish_reason), and the totals arrive on a final choices: [] chunk.
function togetherStreamFrames() {
	return [
		chunk([{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }], null),
		chunk([{ index: 0, delta: { reasoning: "The user greets." }, finish_reason: null }], null),
		chunk([{ index: 0, delta: { content: "Hello" }, finish_reason: null }], null),
		chunk([{ index: 0, delta: { content: " there!" }, finish_reason: null }], null),
		chunk([{ index: 0, delta: {}, finish_reason: "stop" }], null),
		chunk([], TOGETHER_USAGE),
		"[DONE]",
	];
}

function buildArgs(stream: boolean): ExecutorExecuteArgs {
	return {
		ir: {
			model: MODEL,
			stream,
			messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
		},
		requestId: `req_together_usage_${stream ? "stream" : "buffered"}`,
		workspaceId: "team_test",
		providerId: "together",
		endpoint: "chat.completions",
		protocol: "openai.chat.completions",
		capability: "text.generate",
		providerModelSlug: MODEL,
		capabilityParams: null,
		byokMeta: [],
		pricingCard: { rules: [] } as any,
		meta: {},
	} as ExecutorExecuteArgs;
}

function expectTogetherMeters(meters: Record<string, number> | null | undefined) {
	expect(meters).toBeTruthy();
	expect(meters?.input_text_tokens).toBe(72);
	expect(meters?.output_text_tokens).toBe(41);
}

describe("Together usage billing", () => {
	it("asks Together for stream usage and bills a buffered (non-stream) client", async () => {
		const mock = installFetchMock([{
			match: (url) => url === TOGETHER_CHAT_URL,
			response: () => sseResponse(togetherStreamFrames()),
		}]);
		try {
			const result = await executeTogether(buildArgs(false));
			const body = mock.calls[0].bodyJson;
			expect(body.stream).toBe(true);
			expect(body.stream_options).toEqual({ include_usage: true });

			expect(result.kind).toBe("completed");
			if (result.kind !== "completed") return;
			expect(result.ir?.usage?.inputTokens).toBe(72);
			expect(result.ir?.usage?.outputTokens).toBe(41);
			expect(result.ir?.usage?.reasoningTokens).toBe(29);
			expectTogetherMeters(result.bill.usage as any);
		} finally {
			mock.restore();
		}
	});

	it("bills a streaming client from the final choices: [] usage chunk", async () => {
		const mock = installFetchMock([{
			match: (url) => url === TOGETHER_CHAT_URL,
			response: () => sseResponse(togetherStreamFrames()),
		}]);
		try {
			const result = await executeTogether(buildArgs(true));
			expect(mock.calls[0].bodyJson.stream_options).toEqual({ include_usage: true });
			expect(result.kind).toBe("stream");
			if (result.kind !== "stream") return;

			const ctx: any = {
				protocol: "openai.chat.completions",
				endpoint: "chat.completions",
				requestId: "req_together_usage_stream",
				workspaceId: "team_test",
				model: MODEL,
				meta: {},
				providers: [],
			};
			let resolveUsage!: (value: any) => void;
			const finalUsage = new Promise<any>((resolve) => { resolveUsage = resolve; });
			const response = await passthroughWithPricing({
				upstream: new Response(result.stream, { status: 200 }),
				ctx,
				provider: "together",
				priceCard: null,
				onFinalUsage: (usageRaw) => resolveUsage(usageRaw),
			});
			const clientText = await response.text();
			const usageRaw = await finalUsage;

			expect(usageRaw?.prompt_tokens ?? usageRaw?.input_tokens).toBe(72);
			expect(usageRaw?.completion_tokens ?? usageRaw?.output_tokens).toBe(41);
			expectTogetherMeters(normalizeTextUsageForPricing(usageRaw) as any);
			// The client also sees the final usage chunk.
			expect(clientText).toContain("\"prompt_tokens\":72");
		} finally {
			mock.restore();
		}
	});

	it("keeps the final usage when null usage chunks come before it", async () => {
		const { ir, usage } = await bufferStreamToIR(
			sseResponse(togetherStreamFrames()),
			buildArgs(false),
			"chat",
			Date.now(),
		);
		expect(usage?.prompt_tokens).toBe(72);
		expect(usage?.completion_tokens).toBe(41);
		expect(ir.usage?.reasoningTokens).toBe(29);
	});

	it("bills a Together non-stream JSON body", async () => {
		const { ir, usage } = await bufferStreamToIR(
			jsonResponse({
				id: "o9Xk2-together",
				object: "chat.completion",
				created: 1765100000,
				model: MODEL,
				choices: [{ index: 0, message: { role: "assistant", content: "Hello there!", reasoning: "The user greets." }, finish_reason: "stop" }],
				usage: TOGETHER_USAGE,
			}),
			buildArgs(false),
			"chat",
			Date.now(),
		);
		expect(usage?.prompt_tokens).toBe(72);
		expect(ir.usage?.outputTokens).toBe(41);
		expectTogetherMeters(normalizeTextUsageForPricing(ir.usage) as any);
	});
});
