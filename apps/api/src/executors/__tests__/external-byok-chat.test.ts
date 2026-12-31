import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveProviderExecutor } from "@executors/index";
import type { ExecutorExecuteArgs } from "@executors/types";
import { resolveOpenAICompatKey } from "@providers/openai-compatible/config";
import { installFetchMock, jsonResponse } from "../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../tests/helpers/runtime";

const gateways = [
	["decart", "https://api.cogito.decart.ai/v1/chat/completions"],
	["confidential-ai", "https://api.confidential.ai/v1/chat/completions"],
	["openinference", "https://api.openinference.ai/v1/chat/completions"],
	["nextbit", "https://api.nextbit256.com/v1/chat/completions"],
	["celeris", "https://inference.celeris.ai/celeris-1/v1/chat/completions"],
	["modelrun", "https://api.modular.com/v1/chat/completions"],
	["perceptron", "https://api.perceptron.inc/v1/chat/completions"],
	["nscale", "https://inference.api.nscale.com/v1/chat/completions"],
	["ant-digital", "https://maas-api.antdigital.com/v1/chat/completions"],
	["digitalocean", "https://inference.do-ai.run/v1/chat/completions"],
	["inworld", "https://api.inworld.ai/v1/chat/completions"],
	["nearai", "https://cloud-api.near.ai/v1/chat/completions"],
	["nvidia", "https://integrate.api.nvidia.com/v1/chat/completions"],
	["pearl-research", "https://inference.pearlresearch.ai/v1/chat/completions"],
	["phala", "https://inference.phala.com/v1/chat/completions"],
	["river", "https://api.river.ai/v1/chat/completions"],
	["tencent-cloud", "https://tokenhub-intl.tencentcloudmaas.com/v1/chat/completions"],
	["tenstorrent", "https://console.tenstorrent.com/v1/chat/completions"],
	["hyperbolic", "https://api.hyperbolic.ai/inference/v1/chat/completions"],
	["chutes", "https://llm.chutes.ai/v1/chat/completions"],
	["inceptron", "https://api.inceptron.io/v1/chat/completions"],
	["pareto-inference", "https://api.paretoinference.com/v1/chat/completions"],
	["particle-ai", "https://api.particle.ai/v1/chat/completions"],
	["tinfoil", "https://inference.tinfoil.sh/v1/chat/completions"],
	["requesty", "https://router.requesty.ai/v1/chat/completions"],
	["nano-gpt", "https://api.nano-gpt.com/api/v1/chat/completions"],
	["fastrouter", "https://api.fastrouter.ai/api/v1/chat/completions"],
	["kilo", "https://ai-gateway.kilo.ai/api/v1/chat/completions"],
	["vercel", "https://ai-gateway.vercel.sh/v1/chat/completions"],
] as const;

beforeAll(() => setupRuntimeFromEnv({ OPENAI_API_KEY: "unrelated-managed-key" }));
afterAll(teardownTestRuntime);

describe.each([
	["required tool", { toolChoice: "required" }, { tool_choice: "required" }],
	["named tool", { toolChoice: { name: "weather" } }, { tool_choice: { type: "function", function: { name: "weather" } } }],
	["JSON object", { responseFormat: { type: "json_object" } }, { response_format: { type: "json_object" } }],
	["JSON schema", { responseFormat: { type: "json_schema", schema: { type: "object" } } }, { response_format: { type: "json_schema" } }],
] as const)("Celeris %s", (_, options, expected) => {
	const providerId = "celeris";
	const model = "celeris-1";
	function execute(stream: boolean) {
		return resolveProviderExecutor(providerId, "text.generate")!({
			ir: { model, stream, streamOptions: { include_usage: true }, ...options,
				tools: [{ name: "weather", parameters: { type: "object" } }],
				messages: [{ role: "user", content: [{ type: "text", text: "weather" }] }] },
			requestId: "test", workspaceId: "test", providerId, providerModelSlug: model,
			endpoint: "chat.completions", protocol: "openai.chat.completions", capability: "text.generate",
			byokMeta: [{ id: "workspace", providerId, key: "byok", alwaysUse: true }],
			pricingCard: { rules: [] }, meta: {},
		} as unknown as ExecutorExecuteArgs);
	}

	it("sends a non-streaming request with the requested constraint", async () => {
		const mock = installFetchMock([{
			match: url => url === "https://inference.celeris.ai/celeris-1/v1/chat/completions",
			response: jsonResponse({ id: "test", model, object: "chat.completion",
				choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" }] }),
		}]);
		try {
			expect(await execute(false)).toMatchObject({ kind: "completed", keySource: "byok", byokKeyId: "workspace" });
			expect(mock.calls).toHaveLength(1);
			expect(mock.calls[0].headers.Authorization).toBe("Bearer byok");
			expect(mock.calls[0].bodyJson).toMatchObject({ stream: false, ...expected });
			expect(mock.calls[0].bodyJson).not.toHaveProperty("stream_options");
		} finally { mock.restore(); }
	});

	it("rejects client streaming before submission", async () => {
		const mock = installFetchMock([]);
		try {
			expect(await execute(true)).toMatchObject({ localClientError: true, upstream: { status: 400 } });
			expect(mock.calls).toHaveLength(0);
		} finally { mock.restore(); }
	});
});

describe.each(gateways)("%s BYOK chat", (providerId, url) => {
	it("never falls back to an unrelated managed key", () => {
		expect(() => resolveOpenAICompatKey({ providerId, byokMeta: [] })).toThrow(providerId + "_key_missing");
	});

	it.each(["sse", "json", "stream"])("attributes %s usage to the supplied key", async (format) => {
		const model = providerId === "decart" ? "zai-org/GLM-5.2-NVFP4" : "openai/gpt-4.1-mini";
		const usage = { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, prompt_tokens_details: { cached_tokens: 4 } };
		const chunk = (data: object) => "data: " + JSON.stringify({
			id: "chat-test", model, object: "chat.completion.chunk", ...data,
		}) + "\n\n";
		const message = { role: "assistant", content: "ok" };
		const response = format !== "json"
			? new Response([
				chunk({ choices: [{ index: 0, delta: message, finish_reason: null }] }),
				chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
				chunk({ choices: [], usage }),
				"data: [DONE]\n\n",
			].join(""), { headers: { "Content-Type": "text/event-stream" } })
			: jsonResponse({ id: "chat-test", object: "chat.completion", model, usage,
				choices: [{ index: 0, message, finish_reason: "stop" }] });
		const mock = installFetchMock([{ match: (target) => target === url, response }]);
		try {
			const executor = resolveProviderExecutor(providerId, "text.generate");
			const result = await executor!({
				ir: { model: "canonical/model", stream: format === "stream",
					messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] },
				requestId: "req_test", workspaceId: "test", providerId, providerModelSlug: model,
				endpoint: "chat.completions", protocol: "openai.chat.completions", capability: "text.generate",
				capabilityParams: { params: ["max_tokens"] },
				byokMeta: [{ id: "user-key", providerId, key: "provided-secret", alwaysUse: true }],
				pricingCard: { rules: [] }, meta: {},
			} as unknown as ExecutorExecuteArgs);
			expect(mock.calls).toHaveLength(1);
			expect(mock.calls[0].headers.Authorization).toBe(providerId === "inworld" ? "Basic provided-secret" : "Bearer provided-secret");
			expect(mock.calls[0].bodyJson).toMatchObject({ model, stream: true, stream_options: { include_usage: true } });
			expect(result).toMatchObject({ keySource: "byok", byokKeyId: "user-key" });
			if (format === "stream") {
				if (result.kind !== "stream") throw new Error("Expected a streaming response");
				const body = await new Response(result.stream).text();
				const frames = body.split("\n").filter(line => line.startsWith("data: {"))
					.map(line => JSON.parse(line.slice(6)));
				expect(frames.find(frame => frame.usage)?.usage).toMatchObject(usage);
				return;
			}
			expect(result).toMatchObject({
				kind: "completed",
				bill: { usage: { input_tokens: 12, output_tokens: 3, cached_read_text_tokens: 4 } },
			});
		} finally {
			mock.restore();
		}
	});
});
