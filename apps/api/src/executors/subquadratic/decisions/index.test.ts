import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExecutorExecuteArgs } from "@executors/types";
import { calculatePricing } from "@pipeline/after/pricing";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { executor } from "./index";

const URL = "https://api.subq.ai/v1/systemone";
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const MiB = 1024 * 1024;

function buildArgs(ir: Record<string, unknown> = {}): ExecutorExecuteArgs {
	return {
		ir: {
			model: "subquadratic/subq-snap-1.3",
			state: "Ticket: the package arrived crushed.",
			questions: { urgent: { type: "noul", instructions: "Is this urgent?" } },
			...ir,
		},
		requestId: "req_subq_snap_test",
		workspaceId: "team_test",
		providerId: "subquadratic",
		endpoint: "decisions",
		protocol: "phaseo.decisions",
		capability: "decisions.make",
		providerModelSlug: "subq-snap-1.3",
		capabilityParams: null,
		byokMeta: [],
		pricingCard: { rules: [] },
		meta: {},
	} as unknown as ExecutorExecuteArgs;
}

const snapResponse = (answers: Record<string, unknown>, usage: Record<string, unknown> = { input_tokens: 120, output_tokens: 0 }) =>
	jsonResponse({ model: "subq-snap-1.3", answers, usage });

async function run(ir: Record<string, unknown>, response: Response | null) {
	const mock = installFetchMock(response ? [{ match: url => url === URL, response }] : []);
	try {
		const result = await executor(buildArgs(ir));
		return { result, calls: mock.calls };
	} finally {
		mock.restore();
	}
}

// The provider key comes from the GATEWAY_PROVIDER_KEYS bundle, as in production.
beforeEach(() => setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ SUBQ_API_KEY: "subq-test-key" }) } as any));
afterEach(teardownTestRuntime);

describe("SubQ Snap decisions executor", () => {
	it("posts state, questions and images as {mediaType, base64} to /v1/systemone", async () => {
		const { result, calls } = await run(
			{ images: [PNG, { content_type: "image/webp", base64: "UklGRg==" }] },
			snapResponse({ urgent: { type: "noul", noul: 0.91 } }),
		);
		expect(calls[0]?.headers.Authorization).toBe("Bearer subq-test-key");
		expect(calls[0]?.bodyJson).toEqual({
			model: "subq-snap-1.3",
			state: "Ticket: the package arrived crushed.",
			questions: { urgent: { type: "noul", instructions: "Is this urgent?" } },
			images: [{ mediaType: "image/png", base64: "iVBORw0KGgo=" }, { mediaType: "image/webp", base64: "UklGRg==" }],
		});
		expect(result.upstream.status).toBe(200);
	});

	it("returns each answer type and bills input tokens at the input rate", async () => {
		const questions = {
			urgent: { type: "noul", instructions: "Is this urgent?", criteria: { true: "Needs action today" } },
			team: { type: "choice", instructions: "Which team?", criteria: { billing: "Money", shipping: "Delivery" } },
			severity: { type: "score", instructions: "How bad?", criteria: ["minor", "major", "critical"] },
		};
		const answers = {
			urgent: { type: "noul", noul: 0.8 },
			team: { type: "choice", choice: "shipping", probabilities: { billing: 0.1, shipping: 0.9 }, confidence: 0.9 },
			severity: { type: "score", score: 1.2, legend: ["minor", "major", "critical"], probabilities: { 0: 0.1, 1: 0.6, 2: 0.3 }, confidence: 0.6 },
		};
		const { result } = await run({ questions }, snapResponse(answers, { input_tokens: 1000, output_tokens: 0 }));
		expect(result.upstream.status).toBe(200);
		expect((result as any).ir.answers).toMatchObject(answers);
		const usage = result.bill.usage as Record<string, number>;
		expect(usage).toMatchObject({ requests: 1, input_tokens: 1000, input_text_tokens: 1000, output_tokens: 0, total_tokens: 1000 });
		const card = {
			provider: "subquadratic", model: "subquadratic/subq-snap-1.3", endpoint: "decisions.make", currency: "USD",
			effective_from: null, effective_to: null, version: null,
			rules: [{ id: "in", pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "1", currency: "USD", match: [], priority: 0 }],
		} as any;
		// 1,000 tokens at an example $1/M is $0.001 = 1,000,000 nanos.
		expect(calculatePricing(usage, card, { model: "subquadratic/subq-snap-1.3" }).totalNanos).toBe(1_000_000);
	});

	it("bills a request with images at the input rate", async () => {
		const { result } = await run({ images: [PNG] }, snapResponse({ urgent: { type: "noul", noul: 0.5 } }, { input_tokens: 2000, output_tokens: 0 }));
		const usage = result.bill.usage as Record<string, number>;
		const card = {
			provider: "subquadratic", model: "subquadratic/subq-snap-1.3", endpoint: "decisions.make", currency: "USD",
			effective_from: null, effective_to: null, version: null,
			rules: [{ id: "in", pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "1", currency: "USD", match: [], priority: 0 }],
		} as any;
		expect(calculatePricing(usage, card, { model: "subquadratic/subq-snap-1.3" }).totalNanos).toBe(2_000_000);
	});

	it("rejects a malformed answer as an invalid provider response", async () => {
		const { result } = await run({}, snapResponse({ urgent: { type: "noul", noul: 3 } }));
		expect(result.upstream.status).toBe(502);
	});

	it.each([
		[422, "validation_error", "questions.q1.criteria: at least 2 options"],
		[529, "overloaded_error", "Overloaded"],
	])("rewrites SubQ's detail error shape for status %s", async (status, errorType, message) => {
		const { result } = await run({}, jsonResponse({ detail: { error_type: errorType, message } }, { status }));
		expect(result.upstream.status).toBe(status);
		expect(await result.upstream.json()).toEqual({ error: { type: errorType, code: errorType, message } });
	});

	it("passes through an error body that is not in the detail shape", async () => {
		const { result } = await run({}, new Response("upstream unavailable", { status: 503 }));
		expect(result.upstream.status).toBe(503);
		expect(await result.upstream.text()).toBe("upstream unavailable");
	});

	it.each([
		["an image of exactly 4 MiB", [`data:image/png;base64,${Buffer.alloc(4 * MiB).toString("base64")}`], 200],
		["an image one byte over 4 MiB", [`data:image/png;base64,${Buffer.alloc(4 * MiB + 1).toString("base64")}`], 400],
		["two 4 MiB images (8 MiB in all)", Array.from({ length: 2 }, () => `data:image/png;base64,${Buffer.alloc(4 * MiB).toString("base64")}`), 200],
		["three 3 MiB images (over 8 MiB in all)", Array.from({ length: 3 }, () => `data:image/png;base64,${Buffer.alloc(3 * MiB).toString("base64")}`), 400],
	])("applies SubQ's image size limits: %s", async (_label, images, status) => {
		const { result } = await run({ images }, snapResponse({ urgent: { type: "noul", noul: 0.5 } }));
		expect(result.upstream.status).toBe(status);
	});

	it("rejects a body over 13 MiB", async () => {
		const { result, calls } = await run({ state: "x".repeat(13 * MiB) }, null);
		expect(result.upstream.status).toBe(400);
		expect(calls).toHaveLength(0);
	});

	it.each([
		["remote image URLs", { images: ["https://example.com/a.png"] }],
		["GIF images", { images: ["data:image/gif;base64,R0lGODlh"] }],
		["multi-line base64", { images: [{ content_type: "image/png", base64: "iVBO\nRw0KGgo=" }] }],
		["more than 16 images", { images: Array.from({ length: 17 }, () => PNG) }],
		["audio", { audio: [{ type: "audio", source: "data", data: "AAAA", format: "wav" }] }],
		["video", { videos: ["data:video/mp4;base64,AAAA"] }],
		["box questions", { questions: { where: { type: "box", instructions: "Find the dent." } } }],
		["a choice with one option", { questions: { q: { type: "choice", instructions: "Pick", criteria: { a: "Only" } } } }],
		["a multiple choice", { questions: { q: { type: "choice", multiple: true, instructions: "Pick", criteria: { a: "A", b: "B" } } } }],
		["a score with 11 levels", { questions: { q: { type: "score", instructions: "Rate", criteria: Array.from({ length: 11 }, (_, i) => `l${i}`) } } }],
		["a score with named levels", { questions: { q: { type: "score", instructions: "Rate", criteria: { low: "Low", high: "High" } } } }],
		["noul criteria with other keys", { questions: { q: { type: "noul", instructions: "Yes?", criteria: { maybe: "?" } } } }],
		["no questions", { questions: {} }],
		["257 questions", { questions: Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`q${i}`, { type: "noul", instructions: "?" }])) }],
		["streaming", { rawRequest: { stream: true } }],
		["generation controls", { rawRequest: { temperature: 0.2 } }],
		["tools", { rawRequest: { tools: [] } }],
	])("rejects %s locally", async (_label, ir) => {
		const { result, calls } = await run(ir, null);
		expect(result.upstream.status).toBe(400);
		expect((await result.upstream.json()).error).toBe("unsupported_decision_request");
		expect(calls).toHaveLength(0);
	});
});
