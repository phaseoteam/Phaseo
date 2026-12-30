import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExecutorExecuteArgs } from "@executors/types";
import { DecisionsSchema } from "@core/schemas";
import { decodeDecisionsRequest } from "@protocols/decisions/decode";
import { resolveProviderExecutor } from "@executors/index";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { executor } from "./index";

const image = "data:image/png;base64,AQID";
const answers = {
	urgent: { type: "noul", noul: 0.9, confidence: 0.9 },
	team: { type: "choice", choice: "technical", confidence: 0.8, probabilities: { technical: 0.8, billing: 0.2 } },
	severity: { type: "score", score: 0.8, confidence: 0.7, legend: ["low", "high"], probabilities: { "0": 0.2, "1": 0.8 } },
};
const questions = {
	urgent: { type: "noul", instructions: "Urgent?" },
	team: { type: "choice", instructions: "Team?", criteria: { technical: "Outages", billing: "Payments" } },
	severity: { type: "score", instructions: "Severity?", criteria: ["low", "high"] },
};
function argsFor(overrides: Record<string, unknown> = {}): ExecutorExecuteArgs {
	return {
		ir: { model: "nace/drex-max-v2", state: "Checkout is down", questions, ...overrides },
		requestId: "req_nace", workspaceId: "ws_test", providerId: "nace", providerModelSlug: "drex-max-v2",
		endpoint: "decisions", protocol: "phaseo.decisions", capability: "decisions.make",
		byokMeta: [{ id: "nace-key", key: "test-nace-key" }] as ExecutorExecuteArgs["byokMeta"], meta: { returnUpstreamRequest: true },
	};
}
beforeEach(() => setupRuntimeFromEnv({}));
afterEach(teardownTestRuntime);

describe("Nace Drex Max decisions", () => {

	it("prefers the customer key when both v2.5 credentials are available", async () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ NACE_API_KEY: "managed-test-key" });
		const model = "drex-max-v2.5";
		const mock = installFetchMock([{ match: () => true,
			response: jsonResponse({ model, answers, usage: { input_tokens: 87, output_tokens: 0 } }) }]);
		try {
			const result = await executor({ ...argsFor({ model: "nace/drex-max-v2.5" }), providerModelSlug: model });
			expect(mock.calls[0].headers.Authorization).toBe("Bearer test-nace-key");
			expect(result.keySource).toBe("byok");
			expect(result.upstream.status).toBe(200);
		} finally { mock.restore(); }
	});
	it("uses the managed key for v2.5 and keeps v2 BYOK-only", async () => {
		teardownTestRuntime();
		setupRuntimeFromEnv({ NACE_API_KEY: "managed-test-key" });
		const model = "drex-max-v2.5";
		const mock = installFetchMock([{ match: () => true,
			response: jsonResponse({ model, answers, usage: { input_tokens: 87, output_tokens: 0 } }) }]);
		try {
			await expect(executor({ ...argsFor(), byokMeta: [] })).rejects.toThrow("nace_key_missing");
			const result = await executor({ ...argsFor({ model: "nace/drex-max-v2.5" }), providerModelSlug: model, byokMeta: [] });
			expect(mock.calls[0].headers.Authorization).toBe("Bearer managed-test-key");
			expect(mock.calls[0].bodyJson.model).toBe(model);
			expect(result.keySource).toBe("gateway");
			expect(result.upstream.status).toBe(200);
		} finally { mock.restore(); }
	});
	it("registers only the decisions executor", async () => {
		expect(await resolveProviderExecutor("nace", "decisions.make")?.load()).toBe(executor);
		expect(await resolveProviderExecutor("nace", "systemone")?.load()).toBe(executor);
		expect(resolveProviderExecutor("nace", "text.generate")).toBeNull();
	});
	it("sends the pinned model and inline images, preserving answers and billed input usage", async () => {
		const mock = installFetchMock([{ match: url => url === "https://console.nace.ai/v1/systemone",
			response: jsonResponse({ model: "drex-max-v2", request_id: "nace-request", answers, usage: { input_tokens: 1000, output_tokens: 12, image_tokens: 400 } }) }]);
		try {
			const result = await executor(argsFor({ images: [{ content_type: "image/png", base64: "AQID" }] }));
			expect(result.upstream.status).toBe(200);
			expect(mock.calls[0].headers.Authorization).toBe("Bearer test-nace-key");
			expect(mock.calls[0].bodyJson).toEqual({ model: "drex-max-v2", state: "Checkout is down", questions, images: [image] });
			expect(result.ir).toMatchObject({ model: "nace/drex-max-v2", answers });
			expect(result.bill.usage).toMatchObject({ input_tokens: 1000, output_tokens: 12, total_tokens: 1012 });
			expect(result.keySource).toBe("byok");
		} finally { mock.restore(); }
	});
	it("maps native image positions without rewriting literal text", async () => {
		const request = DecisionsSchema.parse({ model: "nace/drex-max-v2",
			input: [{ role: "user", content: [{ type: "input_text", text: "Keep [Image 0]" }, { type: "input_image", image_url: image }] }],
			questions: [{ type: "predicate", instructions: "Visible?" }] });
		const mock = installFetchMock([{ match: () => true, response: jsonResponse({
			model: "drex-max-v2", answers: { question_0: answers.urgent }, usage: { input_tokens: 10, output_tokens: 0 },
		}) }]);
		try {
			const result = await executor({ ...argsFor(), ir: decodeDecisionsRequest(request) });
			expect(result.upstream.status).toBe(200);
			expect(mock.calls[0].bodyJson.state).toEqual([{ role: "user", content: "Keep [Image 0]\nImage 1" }]);
		} finally { mock.restore(); }
	});
	it("forwards eight inline images", async () => {
		const mock = installFetchMock([{ match: () => true, response: jsonResponse({
			model: "drex-max-v2", answers, usage: { input_tokens: 500, output_tokens: 0 },
		}) }]);
		try {
			const result = await executor(argsFor({ images: Array(8).fill(image) }));
			expect(result.upstream.status).toBe(200);
			expect(mock.calls[0].bodyJson.images).toHaveLength(8);
		} finally { mock.restore(); }
	});
	it("accepts 512 questions", async () => {
		const manyQuestions = Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`q${i}`, questions.urgent]));
		const manyAnswers = Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`q${i}`, answers.urgent]));
		const mock = installFetchMock([{ match: () => true, response: jsonResponse({
			model: "drex-max-v2", answers: manyAnswers, usage: { input_tokens: 500, output_tokens: 0 },
		}) }]);
		try {
			const result = await executor(argsFor({ questions: manyQuestions }));
			expect(result.upstream.status).toBe(200);
			expect(Object.keys(mock.calls[0].bodyJson.questions)).toHaveLength(512);
		} finally { mock.restore(); }
	});
	it("requires a Nace BYOK credential", async () => {
		const mock = installFetchMock([]);
		try {
			await expect(executor({ ...argsFor(), byokMeta: [] })).rejects.toThrow("nace_key_missing");
			expect(mock.calls).toHaveLength(0);
		} finally { mock.restore(); }
	});
	it.each([
		{ images: Array(9).fill(image) },
		{ images: ["https://example.com/image.png"] },
		{ images: ["data:image/png;base64,A"] },
		{ audio: [{ type: "audio", source: "data", data: "AQID" }] },
		{ videos: ["https://example.com/video.mp4"] },
		{ rawRequest: { temperature: 0.5 } },
		{ rawRequest: { stream: true } },
		{ questions: { q: { type: "box", instructions: "Locate" } } },
		{ questions: Object.fromEntries(Array.from({ length: 513 }, (_, i) => [`q${i}`, questions.urgent])) },
		{ questions: { q: { type: "choice", instructions: "Pick", criteria: Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`k${i}`, null])) } } },
		{ state: "x".repeat(4 * 1024 * 1024) },
	])("rejects unsupported or oversized inputs without a request", async overrides => {
		const mock = installFetchMock([]);
		try {
			expect((await executor(argsFor(overrides))).upstream.status).toBe(400);
			expect(mock.calls).toHaveLength(0);
		} finally { mock.restore(); }
	});
	it("returns upstream errors without billing usage", async () => {
		const mock = installFetchMock([{ match: () => true, response: jsonResponse({ error: { message: "unavailable" } }, { status: 529 }) }]);
		try {
			const result = await executor(argsFor());
			expect(result.upstream.status).toBe(529);
			expect(result.bill.usage).toBeUndefined();
		} finally { mock.restore(); }
	});
	it("rejects malformed answers without billing usage", async () => {
		const mock = installFetchMock([{ match: () => true, response: jsonResponse({ answers: {}, usage: { input_tokens: 2, output_tokens: 0 } }) }]);
		try {
			const result = await executor(argsFor());
			expect(result.upstream.status).toBe(502);
			expect(result.bill.usage).toBeUndefined();
		} finally { mock.restore(); }
	});
	it("rejects a substituted upstream model", async () => {
		const mock = installFetchMock([{ match: () => true, response: jsonResponse({ model: "drex-max-v1.2", answers, usage: { input_tokens: 10, output_tokens: 0 } }) }]);
		try {
			const result = await executor(argsFor());
			expect(result.upstream.status).toBe(502);
			expect(result.bill.usage).toBeUndefined();
		} finally { mock.restore(); }
	});
});
