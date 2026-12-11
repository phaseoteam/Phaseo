import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExecutorExecuteArgs } from "@executors/types";
import { executor } from "./index";
import { setupTestRuntime, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { computeBill } from "@pipeline/pricing/engine";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";

const getFile = vi.hoisted(() => vi.fn());
vi.mock("@core/batch-jobs", () => ({ getBatchFileMeta: getFile }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({}) }));

const args = {
	ir: { model: "openai/gpt-6.3-astra", stream: false, messages: [{ role: "user", content: [{ type: "responses_media", modality: "audio", block: { type: "input_audio", file_id: "file-private" } }] }] },
	requestId: "req_media", workspaceId: "workspace_a", providerId: "openai", endpoint: "responses", protocol: "openai.responses", capability: "text.generate", providerModelSlug: "gpt-6.3-astra", capabilityParams: null, byokMeta: [], pricingCard: { rules: [] }, meta: {},
} as unknown as ExecutorExecuteArgs;

beforeAll(() => setupTestRuntime());
afterAll(() => teardownTestRuntime());

describe("OpenAI Responses media ownership", () => {
	it.each(["image", "file"] as const)("rejects unowned %s file references under the shared credential", async (type) => {
		getFile.mockResolvedValueOnce(null);
		const ir = { ...args.ir, messages: [{ role: "user", content: [{ type, source: "id", data: "file-private" }] }] };
		const result = await executor({ ...args, ir } as ExecutorExecuteArgs);
		expect(result.upstream?.status).toBe(404);
	});
	it.each(["image", "file"] as const)("forwards owned %s file references", async (type) => {
		getFile.mockResolvedValueOnce({ provider: "openai", purpose: "user_data", keySource: "gateway", status: "uploaded" });
		const mock = installFetchMock([{ match: (url) => url === "https://api.openai.com/v1/responses", response: jsonResponse({ id: "resp_1", status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1 } }) }]);
		try {
			const ir = { ...args.ir, messages: [{ role: "user", content: [{ type, source: "id", data: "file-private" }] }] };
			const result = await executor({ ...args, ir } as ExecutorExecuteArgs);
			expect(result.upstream?.status).toBe(200);
			expect(mock.calls[0]?.bodyJson.input[0].content[0]).toMatchObject({ file_id: "file-private" });
		} finally { mock.restore(); }
	});
	it("rejects a file that does not belong to the requesting workspace", async () => {
		getFile.mockResolvedValueOnce(null);
		const result = await executor(args);
		expect(getFile).toHaveBeenCalledWith("workspace_a", "file-private");
		expect(result.upstream?.status).toBe(404);
	});

	it("fails closed when ownership cannot be checked", async () => {
		getFile.mockRejectedValueOnce(new Error("unavailable"));
		const result = await executor(args);
		expect(result.upstream?.status).toBe(503);
	});

	it("forwards an owned audio file to OpenAI", async () => {
		getFile.mockResolvedValueOnce({ provider: "openai", purpose: "user_data", keySource: "gateway" });
		const mock = installFetchMock([{ match: (url) => url === "https://api.openai.com/v1/responses", response: jsonResponse({ id: "resp_audio", status: "completed", model: "gpt-6.3-astra", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "A doorbell." }] }], usage: { input_tokens: 20, output_tokens: 4, total_tokens: 24 } }) }]);
		try {
			const result = await executor(args);
			expect(result.upstream?.status).toBe(200);
			expect(mock.calls[0]?.bodyJson.input[0].content).toEqual([{ type: "input_audio", file_id: "file-private" }]);
		} finally { mock.restore(); }
	});

	it("charges billable audio input tokens once at Astra's text input rate", () => {
		const rule = (meter: string, price: string) => ({ pricing_plan: "standard", meter, unit: "token", unit_size: 1_000_000, price_per_unit: price, currency: "USD", match: [], priority: 100 });
		const card = { provider: "openai", model: "openai/gpt-6.3-astra", endpoint: "text.generate", currency: "USD", rules: [rule("input_text_tokens", "8"), rule("output_text_tokens", "40")] } as any;
		const usage = normalizeTextUsageForPricing({ input_tokens: 1210, output_tokens: 10, total_tokens: 1220, input_tokens_details: { audio_tokens: 1200 } });
		expect(usage?.input_audio_tokens).toBe(1200);
		expect(Number((computeBill(usage!, card).pricing as any).total_nanos)).toBe(10_080_000);
	});
});
