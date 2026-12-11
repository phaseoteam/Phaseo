import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { IRChatRequest, IRChatResponse } from "@core/ir";
import type { ExecutorExecuteArgs } from "@executors/types";
import { executor } from "./index";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupTestRuntime, teardownTestRuntime } from "../../../../tests/helpers/runtime";

vi.mock("@supabase/supabase-js", () => ({
	createClient: () => ({}),
}));

function buildArgs(overrides?: Partial<IRChatRequest>): ExecutorExecuteArgs {
	return {
		ir: {
			model: "openai/gpt-6.2-astra",
			stream: false,
			background: true,
			backgroundOptions: { completionWindow: "8h" },
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			...overrides,
		},
		requestId: "req_bg_exec",
		workspaceId: "team_test",
		providerId: "openai",
		endpoint: "responses",
		protocol: "openai.responses",
		capability: "text.generate",
		providerModelSlug: "gpt-6.2-astra",
		capabilityParams: null,
		byokMeta: [],
		pricingCard: { rules: [] } as any,
		meta: {},
	} as unknown as ExecutorExecuteArgs;
}

beforeAll(() => setupTestRuntime());
afterAll(() => teardownTestRuntime());

describe("OpenAI background submission", () => {
	it("submits without streaming, unstored, and returns the queued handle", async () => {
		const mock = installFetchMock([{
			match: (url) => url === "https://api.openai.com/v1/responses",
			response: jsonResponse({
				id: "resp_bg_1", object: "response", created_at: 1_763_500_000, status: "queued", background: true,
				model: "gpt-6.2-astra", output: [], usage: null, service_tier: "default",
			}, { status: 200 }),
		}]);
		const result = await executor(buildArgs());
		mock.restore();

		expect(mock.calls).toHaveLength(1);
		expect(mock.calls[0]?.bodyJson).toMatchObject({
			background: true, stream: false, store: false, service_tier: "default", background_options: { completion_window: "8h" },
		});
		expect(result.kind).toBe("completed");
		if (result.kind !== "completed") return;
		const ir = result.ir as IRChatResponse;
		expect(ir.asyncStatus).toBe("queued");
		expect(ir.nativeId).toBe("resp_bg_1");
		expect(result.rawResponse).toMatchObject({ id: "resp_bg_1", status: "queued" });
	});

	it.each([{ persistentDeadline: "24h" as const }, { persistentDeadline: "24h" as const, enabled: true }, { persistentDeadline: "24h" as const, summary: "auto" as const }])("sends persistent reasoning and the clock tool without synthesized effort", async (reasoning) => {
		const mock = installFetchMock([{ match: (url) => url === "https://api.openai.com/v1/responses", response: jsonResponse({ id: "resp_persistent", status: "queued", background: true, model: "gpt-6.3-astra", output: [], usage: null }) }]);
		try {
			await executor({ ...buildArgs({ backgroundOptions: undefined, reasoning, tools: [{ name: "clock", type: "clock", parameters: {}, raw: { type: "clock" } }] }), providerModelSlug: "gpt-6.3-astra" });
			expect(mock.calls[0]?.bodyJson).toMatchObject({ reasoning: { experimental: { persistent: { deadline: "24h" } } }, tools: [{ type: "clock" }], background: true });
			expect(mock.calls[0]?.bodyJson.reasoning.effort).toBeUndefined();
		} finally { mock.restore(); }
	});

	it("keeps a synchronous request streamed and unstored", async () => {
		const mock = installFetchMock([{
			match: (url) => url === "https://api.openai.com/v1/responses",
			response: jsonResponse({
				id: "resp_sync", object: "response", created_at: 1_763_500_000, status: "completed",
				model: "gpt-6.2-astra", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
				usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
			}, { status: 200 }),
		}]);
		await executor(buildArgs({ background: undefined, backgroundOptions: undefined }));
		mock.restore();
		expect(mock.calls[0]?.bodyJson).toMatchObject({ stream: true, store: false });
	});
});
