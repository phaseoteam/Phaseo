import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { geminiToIR, irToGemini, resolveVertexModelRoute, resolveVertexApiBase } from "../index";
import { withNormalizedReasoning } from "@executors/google/text-generate/normalize-reasoning";
import type { IRChatRequest } from "@core/ir";
import type { ExecutorExecuteArgs } from "@executors/types";
import { execute } from "../index";
import { consumeTextProtocolStreamToIR } from "@pipeline/surfaces/server-tools.stream";
import { installFetchMock } from "../../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, setupTestRuntime, teardownTestRuntime } from "../../../../../tests/helpers/runtime";

vi.mock("@supabase/supabase-js", () => ({
	createClient: () => ({}),
}));

beforeAll(() => setupTestRuntime());
afterAll(() => teardownTestRuntime());

function buildExecuteArgs(): ExecutorExecuteArgs {
	const ir: IRChatRequest = {
		model: "google/gemini-3.6-flash",
		stream: false,
		messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
	};
	return {
		ir,
		requestId: "req_google_vertex_empty",
		workspaceId: "team_test",
		providerId: "google-vertex",
		endpoint: "responses",
		protocol: "openai.responses",
		capability: "text.generate",
		providerModelSlug: "gemini-3.6-flash",
		capabilityParams: null,
		byokMeta: [],
		pricingCard: null as any,
		meta: {},
	} as ExecutorExecuteArgs;
}

describe("google-vertex route resolution", () => {
	it("preserves Helium's explicit reasoning token limit when effort is also set", async () => {
		const normalized = withNormalizedReasoning({
			model: "google/gemini-4-helium",
			stream: false,
			reasoning: { enabled: true, effort: "low", maxTokens: 1024 },
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
		} as any, null, "gemini-helium");
		const request = await irToGemini(normalized, "gemini-helium");

		expect(request.generationConfig?.thinkingConfig).toMatchObject({ thinkingBudget: 1024 });
		expect(request.generationConfig?.thinkingConfig).not.toHaveProperty("thinkingLevel");
	});

	it.each(["openai.chat.completions", "openai.responses", "anthropic.messages"] as const)("preserves typed tool calls and authoritative usage on %s", async (protocol) => {
		const functionCalls = [
			{ id: "vertex-call", name: "lookup", willContinue: true },
			{ partialArgs: [{ jsonPath: "$.city", stringValue: "Lon", willContinue: true }], willContinue: true },
			{ partialArgs: [{ jsonPath: "$.city", stringValue: "don" }], willContinue: false },
		];
		const frames = functionCalls.map((functionCall) => ({ candidates: [{ index: 0, content: { parts: [{ functionCall }] } }] }));
		const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
			`data: ${JSON.stringify({ candidates: [{ index: 0, finishReason: "STOP", content: { parts: [] } }], usageMetadata: { promptTokenCount: 12, cachedContentTokenCount: 4, candidatesTokenCount: 3, totalTokenCount: 15 } })}\n\n`;
		const mock = installFetchMock([{
			match: (url) => url.includes(":streamGenerateContent"),
			response: new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
		}]);
		try {
			const args = buildExecuteArgs();
			const result = await execute({ ...args, protocol, ir: { ...args.ir, stream: true, tools: [{ name: "lookup", parameters: { type: "object" } }] } });
			expect(mock.calls[0].bodyJson.toolConfig.functionCallingConfig.streamFunctionCallArguments).toBe(true);
			if (result.kind !== "stream") throw new Error("Expected a stream");
			const consumed = await consumeTextProtocolStreamToIR({ protocol, stream: result.stream, requestId: args.requestId, model: args.ir.model, provider: args.providerId });
			expect(consumed.ir.choices[0].message.toolCalls).toEqual([expect.objectContaining({ id: "vertex-call", name: "lookup", arguments: '{"city":"London"}' })]);
			expect(consumed.ir.choices[0].finishReason).toBe("tool_calls");
			expect(result.usageFinalizerAuthoritative).toBe(true);
			expect((await result.usageFinalizer?.())?.usage).toMatchObject({ input_tokens: 12, input_text_tokens: 8, cached_read_text_tokens: 4, output_tokens: 3 });
		} finally { mock.restore(); }
	});

	it.each([true, false])("enables Claude eager tool streaming only for client streaming: %s", async (stream) => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "us", GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const mock = installFetchMock([{
			match: (url) => url.includes("/publishers/anthropic/models/"),
			response: Response.json({ id: "msg_1", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }),
		}]);
		try {
			const args = buildExecuteArgs();
			await execute({ ...args, providerModelSlug: "claude-opus-4-8", ir: { ...args.ir, stream, tools: [{ name: "lookup", parameters: { type: "object" } }] } });
			expect(mock.calls[0].bodyJson.tools[0].eager_input_streaming).toBe(stream ? true : undefined);
		} finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	});

	it.each([
		{ model: "gemini-3.5-flash", stream: true, expected: true },
		{ model: "gemini-3.5-flash", stream: false, expected: undefined },
		{ model: "gemini-2.5-flash", stream: true, expected: undefined },
		{ model: "gemini-3.1-flash-lite", stream: true, expected: undefined },
	])("gates argument streaming for $model with stream=$stream", async ({ model, stream, expected }) => {
		const payload = await irToGemini({
			model, stream, messages: [], toolChoice: { name: "write_file" },
			tools: [{ name: "write_file", parameters: { type: "object", properties: { body: { type: "string" } } } }],
		});
		expect(payload.toolConfig.functionCallingConfig.streamFunctionCallArguments).toBe(expected);
		expect(payload.toolConfig.functionCallingConfig.allowedFunctionNames).toEqual(["write_file"]);
	});


	it.each([
		["flex", "ON_DEMAND_FLEX"],
		["priority", "ON_DEMAND_PRIORITY"],
		["fast", "ON_DEMAND_PRIORITY"],
	])("selects Vertex Gemini %s using PayGo headers and preserves its actual tier", async (tier, trafficType) => {
		const mock = installFetchMock([{
			match: (url) => url.includes("/publishers/google/models/gemini-3.6-flash:streamGenerateContent"),
			response: new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "OK" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7, trafficType } })}\r\n\r\n`, { headers: { "Content-Type": "text/event-stream" } }),
		}]);
		try {
			const args = buildExecuteArgs();
			(args.ir as IRChatRequest).serviceTier = tier;
			const result = await execute(args);
			expect(mock.calls[0].headers["X-Vertex-AI-LLM-Request-Type"]).toBe("shared");
			expect(mock.calls[0].headers["X-Vertex-AI-LLM-Shared-Request-Type"]).toBe(tier === "fast" ? "priority" : tier);
			expect(mock.calls[0].bodyJson).not.toHaveProperty("serviceTier");
			if (result.kind !== "completed") throw new Error("Expected a buffered Vertex response");
			expect(result.ir?.usage?.serviceTier).toBe(tier === "fast" ? "priority" : tier);
			expect(result.bill?.usage?.service_tier).toBe(tier === "fast" ? "priority" : tier);
		} finally { mock.restore(); }
	});

	it.each(["google-vertex", "google-vertex-eu"])("sends Haiku 5.5 adaptive thinking through %s", async (providerId) => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const host = providerId === "google-vertex-eu" ? "aiplatform.eu.rep.googleapis.com" : "aiplatform.googleapis.com";
		const location = providerId === "google-vertex-eu" ? "eu" : "global";
		const mock = installFetchMock([{ match: url => url === `https://${host}/v1/projects/test-project/locations/${location}/publishers/anthropic/models/claude-haiku-5-5:streamRawPredict`, response: Response.json({ id: "message", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }) }]);
		try {
			const args = buildExecuteArgs();
			(args.ir as IRChatRequest).reasoning = { effort: "high" };
			await execute({ ...args, providerId, providerModelSlug: "claude-haiku-5-5" });
			expect(mock.calls[0].bodyJson).toMatchObject({ anthropic_version: "vertex-2023-10-16", thinking: { type: "adaptive" }, output_config: { effort: "high" } });
			expect(mock.calls[0].bodyJson).not.toHaveProperty("model");
		} finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	});

	it("routes managed GPT OSS 20B to its supported region and preserves SSE usage", async () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const chunks = [
			{ model: "openai/gpt-oss-20b-maas", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Reason" } }] },
			{ choices: [{ index: 0, delta: { content: "Answer" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_tokens_details: { cached_tokens: 4 } } },
		];
		const mock = installFetchMock([{ match: url => url === "https://us-central1-aiplatform.googleapis.com/v1/projects/test-project/locations/us-central1/endpoints/openapi/chat/completions", response: new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }) }]);
		try {
			const result = await execute({ ...buildExecuteArgs(), providerModelSlug: "openai/gpt-oss-20b-maas" });
			expect(mock.calls[0].bodyJson).toMatchObject({ model: "openai/gpt-oss-20b-maas", stream: true, stream_options: { include_usage: true } });
			if (result.kind !== "completed") throw new Error("Expected buffered completion");
			expect((result.ir as any).choices[0].message.content).toEqual(expect.arrayContaining([{ type: "reasoning_text", text: "Reason" }, { type: "text", text: "Answer" }]));
			expect(result.bill.usage).toMatchObject({ input_tokens: 10, output_tokens: 5 });
		} finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	});
	it("keeps global Claude pricing and EU residency aligned with native endpoints", () => {
		const bindings = { GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "us-east5" };
		expect(resolveVertexApiBase(bindings, "google-vertex", "anthropic")).toContain("aiplatform.googleapis.com/v1/projects/test-project/locations/global");
		expect(resolveVertexApiBase(bindings, "google-vertex-eu", "anthropic")).toContain("aiplatform.eu.rep.googleapis.com/v1/projects/test-project/locations/eu");
		expect(() => resolveVertexApiBase(bindings, "google-vertex-eu", "gemini")).toThrow("google-vertex_eu_location_required");
		expect(() => resolveVertexApiBase({ ...bindings, GOOGLE_VERTEX_BASE_URL: "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global" }, "google-vertex-eu", "anthropic")).toThrow("google-vertex_endpoint_region_mismatch");
		expect(resolveVertexApiBase({ ...bindings, GOOGLE_VERTEX_LOCATION: "europe-west4" }, "google-vertex-eu", "gemini")).toContain("europe-west4-aiplatform.googleapis.com");
		// Gemini 3.1 Flash-Lite is served on the eu multi-region only, not in europe-west4.
		expect(resolveVertexApiBase({ ...bindings, GOOGLE_VERTEX_LOCATION: "europe-west4" }, "google-vertex-eu", "gemini", "gemini-3.1-flash-lite"))
			.toContain("aiplatform.eu.rep.googleapis.com/v1/projects/test-project/locations/eu");
	});
	it.each(["us", "eu"])("uses the %s multi-region Claude streaming endpoint", async location => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: location, GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const mock = installFetchMock([{ match: url => url === `https://aiplatform.${location}.rep.googleapis.com/v1/projects/test-project/locations/${location}/publishers/anthropic/models/claude-opus-4-8:streamRawPredict`, response: Response.json({ id: "message", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }) }]);
		try {
			await execute({ ...buildExecuteArgs(), providerId: location === "eu" ? "google-vertex-eu" : "vertex-test", providerModelSlug: "claude-opus-4-8" });
			expect(mock.calls[0].bodyJson).toMatchObject({ anthropic_version: "vertex-2023-10-16", stream: true });
			expect(mock.calls[0].bodyJson).not.toHaveProperty("model");
		} finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	});
	it("uses the global API hostname for global requests", async () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "global", GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const mock = installFetchMock([{
			match: (url) => url.startsWith("https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/"),
			response: new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }), { headers: { "Content-Type": "application/json" } }),
		}]);
		try { expect((await execute(buildExecuteArgs())).kind).toBe("completed"); }
		finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	});
	it.each(["gemini-4-argon", "google/gemini-4-argon", "gemini-4-carbon", "google/gemini-4-carbon", "gemini-3.1-flash-lite", "google/gemini-3.1-flash-lite"])("routes %s to global when the configured region is us-central1", async model => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "us-central1", GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const mock = installFetchMock([{
			match: url => url === `https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/${model.replace(/^google\//, "")}:streamGenerateContent?alt=sse`,
			response: Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }),
		}]);
		try { expect((await execute({ ...buildExecuteArgs(), providerId: "google-vertex", providerModelSlug: model })).kind).toBe("completed"); }
		finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	});
	// Gemini 3 and later are served on global and the us/eu multi-regions, not us-central1
	// (https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-5-flash).
	it.each(["gemini-3-flash-preview", "gemini-3.1-pro-preview", "gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.1-flash-image", "gemini-2.5-flash"])(
		"serves %s from global with Phaseo's credential whatever region is configured",
		model => {
			const bindings = { GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "us-central1" };
			const global = "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global";
			expect(resolveVertexApiBase(bindings, "google-vertex", "gemini", model)).toBe(global);
			expect(resolveVertexApiBase({ ...bindings, GOOGLE_VERTEX_BASE_URL: "https://us-central1-aiplatform.googleapis.com" }, "google-vertex", "gemini", model)).toBe(global);
			expect(resolveVertexApiBase({ ...bindings, GOOGLE_VERTEX_BASE_URL: "https://us-central1-aiplatform.googleapis.com/v1/projects/test-project/locations/us-central1" }, "google-vertex", "gemini", model)).toBe(global);
		},
	);
	it("keeps EU Gemini in Europe, a customer's region, and regional non-Gemini models", () => {
		const bindings = { GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "us-central1" };
		expect(resolveVertexApiBase({ ...bindings, GOOGLE_VERTEX_LOCATION: "europe-west4" }, "google-vertex-eu", "gemini", "gemini-3.6-flash"))
			.toBe("https://europe-west4-aiplatform.googleapis.com/v1/projects/test-project/locations/europe-west4");
		expect(() => resolveVertexApiBase(bindings, "google-vertex-eu", "gemini", "gemini-3.6-flash")).toThrow("google-vertex_eu_location_required");
		expect(resolveVertexApiBase(bindings, "google-vertex", "gemini", "gemini-3.6-flash", { project: "customer", location: "us" }))
			.toBe("https://aiplatform.us.rep.googleapis.com/v1/projects/customer/locations/us");
		expect(resolveVertexApiBase(bindings, "google-vertex", "openapi_chat", "meta/llama-4-scout-17b-16e-instruct")).toContain("locations/us-central1");
		expect(resolveVertexApiBase(bindings, "google-vertex", "openapi_chat", "openai/gpt-oss-20b-maas")).toContain("locations/us-central1");
	});
	it("streams Gemini 3.6 Flash from global when the configured region is us-central1", async () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "us-central1", GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const mock = installFetchMock([{
			match: url => url === "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-3.6-flash:streamGenerateContent?alt=sse",
			response: Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }),
		}]);
		try { expect((await execute({ ...buildExecuteArgs(), providerId: "google-vertex" })).kind).toBe("completed"); }
		finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	});
	it("routes prefixed models by family", () => {
		expect(resolveVertexModelRoute("google/gemini-2.5-flash").family).toBe("gemini");
		expect(resolveVertexModelRoute("anthropic/claude-sonnet-4@20250514").family).toBe("anthropic");
		expect(resolveVertexModelRoute("openai/gpt-4.1").family).toBe("openapi_chat");
	});
});

describe("google-vertex empty response handling", () => {
	it("preserves usage and billing for a successful zero-output Gemini response", async () => {
		const mock = installFetchMock([{
			match: (url) => url.includes(":streamGenerateContent"),
			response: new Response(JSON.stringify({
				candidates: [{ finishReason: "STOP" }],
				usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 0, totalTokenCount: 8 },
			}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		}]);

		let result: Awaited<ReturnType<typeof execute>>;
		try {
			result = await execute(buildExecuteArgs());
		} finally {
			mock.restore();
		}

		expect(result.kind).toBe("completed");
		if (result.kind !== "completed") return;
		expect(result.ir?.usage).toMatchObject({ inputTokens: 8, outputTokens: 0, totalTokens: 8 });
		expect(result.bill.usage).toMatchObject({ input_tokens: 8, output_tokens: 0 });
		expect(result.upstream?.status).toBe(200);
	});
});

describe("google-vertex irToGemini", () => {
	it("sends seed as generationConfig.seed", async () => {
		const request = await irToGemini({
			model: "gemini-3.8-flash",
			stream: false,
			seed: 42,
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
		} as any);
		expect(request.generationConfig?.seed).toBe(42);
	});

	it("keeps Vertex tier controls out of the Gemini body while mapping structured output", async () => {
		const request = await irToGemini({
			model: "gemini-3.8-flash",
			stream: false,
			serviceTier: "flex",
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			responseFormat: {
				type: "json_schema",
				name: "result",
				schema: { type: "object", properties: { answer: { type: "string" } } },
			},
		} as any);

		expect(request).not.toHaveProperty("serviceTier");
		expect(request.generationConfig).toMatchObject({
			responseMimeType: "application/json",
			responseSchema: { type: "object", properties: { answer: { type: "string" } } },
		});
	});

	it("removes JSON Schema additionalProperties from function declarations", async () => {
		const request = await irToGemini({
			model: "gemini-3.5-flash-lite",
			stream: false,
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			tools: [{
				name: "lookup",
				description: "Look something up",
				parameters: {
					type: "object",
					additionalProperties: false,
					properties: {
						query: { type: "string", additionalProperties: false },
					},
				},
			}],
		} as any);

		expect(request.tools?.[0]?.functionDeclarations?.[0]?.parameters).toEqual({
			type: "object",
			properties: { query: { type: "string" } },
		});
	});

	it("maps system and developer roles into systemInstruction parts", async () => {
		const request = await irToGemini({
			model: "gemini-2.5-flash",
			stream: false,
			messages: [
				{ role: "system", content: [{ type: "text", text: "system prompt" }] },
				{ role: "developer", content: [{ type: "text", text: "developer prompt" }] },
				{ role: "user", content: [{ type: "text", text: "hello" }] },
			],
		} as any);

		expect(request.systemInstruction?.parts).toEqual([
			{ text: "system prompt" },
			{ text: "developer prompt" },
		]);
	});

	it("maps gemini-3 reasoning enabled to thinkingLevel", async () => {
		const request = await irToGemini({
			model: "gemini-3-pro",
			stream: false,
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			reasoning: { enabled: true },
		} as any, "gemini-3-pro");

		expect(request.generationConfig?.thinkingConfig?.includeThoughts).toBe(true);
		expect(request.generationConfig?.thinkingConfig?.thinkingLevel).toBe("HIGH");
		expect(request.generationConfig?.thinkingConfig?.thinkingBudget).toBeUndefined();
	});

	it("maps reasoning.effort to thinkingLevel for gemini-3.1 image preview", async () => {
		const request = await irToGemini({
			model: "gemini-3.1-flash-image-preview",
			stream: false,
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			reasoning: { effort: "medium", enabled: true },
		} as any, "gemini-3.1-flash-image-preview");

		expect(request.generationConfig?.thinkingConfig?.thinkingLevel).toBe("MEDIUM");
		expect(request.generationConfig?.thinkingConfig?.thinkingBudget).toBeUndefined();
	});

	it("maps imageConfig into generationConfig.imageConfig", async () => {
		const request = await irToGemini({
			model: "gemini-2.5-flash-image",
			stream: false,
			messages: [{ role: "user", content: [{ type: "text", text: "draw a cat" }] }],
			imageConfig: {
				aspectRatio: "1:1",
				imageSize: "0.5K",
				includeRaiReason: true,
				referenceImages: [{ referenceType: "REFERENCE_TYPE_RAW" }],
			},
		} as any);

		expect(request.generationConfig?.imageConfig).toEqual({
			aspectRatio: "1:1",
			imageSize: "0.5K",
			includeRaiReason: true,
			referenceImages: [{ referenceType: "REFERENCE_TYPE_RAW" }],
		});
	});

	it("supports disabling thought inclusion explicitly", async () => {
		const request = await irToGemini({
			model: "gemini-3-pro",
			stream: false,
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
			reasoning: { includeThoughts: false, enabled: true },
		} as any, "gemini-3-pro");

		expect(request.generationConfig?.thinkingConfig?.includeThoughts).toBe(false);
	});
});

describe("google-vertex geminiToIR", () => {
	it("maps thought parts to reasoning_text content", () => {
		const ir = geminiToIR({
			id: "vertex_resp_1",
			candidates: [{
				index: 0,
				content: {
					parts: [
						{
							text: "thinking...",
							thought: true,
							thought_signature: "sig_1",
						},
						{
							text: "final answer",
						},
					],
				},
				finishReason: "STOP",
			}],
			usageMetadata: {
				promptTokenCount: 5,
				candidatesTokenCount: 3,
				totalTokenCount: 8,
			},
		}, "req_1", "gemini-2.5-flash", "google-vertex");

		expect(ir.choices).toHaveLength(1);
		expect(ir.choices[0].message.content[0]).toMatchObject({
			type: "reasoning_text",
			text: "thinking...",
			thoughtSignature: "sig_1",
		});
		expect(ir.choices[0].message.content[1]).toMatchObject({
			type: "text",
			text: "final answer",
		});
	});
});

// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-argon: "Supports
// thinking levels LOW, MEDIUM (default), and HIGH. Setting thinking_budget or
// thinking_level="MINIMAL" returns an HTTP 400 validation error."
describe("google-vertex Gemini thinking levels", () => {
	async function thinkingConfigFor(model: string, reasoning: IRChatRequest["reasoning"]): Promise<any> {
		teardownTestRuntime();
		setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "test-project", GOOGLE_VERTEX_LOCATION: "us-central1", GOOGLE_VERTEX_ACCESS_TOKEN: "test-token" } as any);
		const mock = installFetchMock([{
			match: url => url.includes(`/publishers/google/models/${model}:streamGenerateContent`),
			response: Response.json({ candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }),
		}]);
		try {
			const args = buildExecuteArgs();
			await execute({ ...args, ir: { ...args.ir, model: `google/${model}`, reasoning } as IRChatRequest, providerModelSlug: model });
			expect(mock.calls).toHaveLength(1);
			return mock.calls[0].bodyJson.generationConfig?.thinkingConfig;
		} finally { mock.restore(); teardownTestRuntime(); setupTestRuntime(); }
	}

	it.each([
		["minimal", "LOW"],
		["low", "LOW"],
		["medium", "MEDIUM"],
		["high", "HIGH"],
		["max", "HIGH"],
	])("maps Argon effort %s to thinkingLevel %s", async (effort, level) => {
		const config = await thinkingConfigFor("gemini-4-argon", { effort: effort as any });
		expect(config.thinkingLevel).toBe(level);
		expect(config).not.toHaveProperty("thinkingBudget");
	});

	it.each([[{ enabled: true }, "HIGH"], [{ maxTokens: 4096 }, "HIGH"], [{ maxTokens: 0 }, "LOW"]] as const)(
		"never sends Argon a thinkingBudget (%j)",
		async (reasoning, level) => {
			const config = await thinkingConfigFor("gemini-4-argon", { ...reasoning });
			expect(config.thinkingLevel).toBe(level);
			expect(config).not.toHaveProperty("thinkingBudget");
		},
	);

	it.each([[{ effort: "low" }, "LOW"], [{ effort: "medium" }, "MEDIUM"], [{ maxTokens: 4096 }, "HIGH"]] as const)(
		"never sends Carbon a thinkingBudget (%j)",
		async (reasoning, level) => {
			const config = await thinkingConfigFor("gemini-4-carbon", { ...reasoning } as any);
			expect(config.thinkingLevel).toBe(level);
			expect(config).not.toHaveProperty("thinkingBudget");
		},
	);

	// Live Vertex probe 2026-11-12: Hydrogen answered a thinkingBudget with HTTP 400
	// "Thinking budget is not supported for this model. Use thinking level instead."
	it.each([[{ effort: "minimal" }, "LOW"], [{ effort: "high" }, "HIGH"], [{ effort: "xhigh" }, "XHIGH"], [{ effort: "max" }, "XHIGH"], [{ enabled: true }, "HIGH"]] as const)(
		"sends Hydrogen a thinkingLevel and no thinkingBudget for effort or enabled (%j)",
		async (reasoning, level) => {
			const config = await thinkingConfigFor("gemini-4-hydrogen", { ...reasoning } as any);
			expect(config.thinkingLevel).toBe(level);
			expect(config).not.toHaveProperty("thinkingBudget");
		},
	);

	it("forwards a Hydrogen token budget unchanged so Google's explicit error, not a silent level, is the signal", async () => {
		const config = await thinkingConfigFor("gemini-4-hydrogen", { maxTokens: 1024 } as any);
		expect(config.thinkingBudget).toBe(1024);
		expect(config).not.toHaveProperty("thinkingLevel");
	});

	// Live Vertex probe 2026-11-18: Neon accepts LOW to XHIGH and rejects MINIMAL and any thinkingBudget.
	it.each([[{ effort: "minimal" }, "LOW"], [{ effort: "low" }, "LOW"], [{ effort: "xhigh" }, "XHIGH"], [{ enabled: true }, "HIGH"]] as const)(
		"sends Neon a thinkingLevel and no thinkingBudget for effort or enabled (%j)",
		async (reasoning, level) => {
			const config = await thinkingConfigFor("gemini-4-neon", { ...reasoning } as any);
			expect(config.thinkingLevel).toBe(level);
			expect(config).not.toHaveProperty("thinkingBudget");
		},
	);

	it("keeps thinkingBudget for Gemini 3 models that still accept it", async () => {
		const config = await thinkingConfigFor("gemini-3.6-flash", { maxTokens: 4096 });
		expect(config.thinkingBudget).toBe(4096);
	});

	it.each([["gemini-4-argon", "LOW"], ["gemini-3.7-flash", "LOW"], ["gemini-3.1-pro-preview", "LOW"], ["gemini-3.6-flash", "MINIMAL"]])(
		"turns %s thinking down to %s when it is disabled",
		async (model, level) => {
			expect(await thinkingConfigFor(model, { enabled: false })).toEqual({ includeThoughts: false, thinkingLevel: level });
		},
	);

	it("still sends no thinkingConfig when reasoning is absent", async () => {
		expect(await thinkingConfigFor("gemini-4-argon", undefined)).toBeUndefined();
	});
});
