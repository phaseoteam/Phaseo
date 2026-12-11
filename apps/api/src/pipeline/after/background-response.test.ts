import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PriceCard } from "@pipeline/pricing/types";

const upsertAsyncOperationMock = vi.fn();
const reserveWalletCreditsMock = vi.fn();
const releaseWalletReservationMock = vi.fn();
const handleSuccessAuditMock = vi.fn();
const handleFailureAuditMock = vi.fn();
const loadProviderPricingMock = vi.fn();
const fetchMock = vi.fn();

vi.mock("@core/async-operations", () => ({
	upsertAsyncOperation: (...args: unknown[]) => upsertAsyncOperationMock(...args),
	getAsyncOperation: vi.fn(),
}));
vi.mock("@core/wallet-reservations", () => ({
	reserveWalletCredits: (...args: unknown[]) => reserveWalletCreditsMock(...args),
	releaseWalletReservation: (...args: unknown[]) => releaseWalletReservationMock(...args),
}));
vi.mock("@pipeline/pricing/byok-fee", () => ({
	applyByokServiceFee: async (args: { baseCostNanos: number; pricedUsage: unknown }) => ({ pricedUsage: args.pricedUsage, totalNanos: args.baseCostNanos }),
}));
vi.mock("@core/provider-rate-limits", () => ({ recordManagedProviderTokensOnce: vi.fn(async () => undefined) }));
vi.mock("./audit", () => ({
	handleSuccessAudit: (...args: unknown[]) => handleSuccessAuditMock(...args),
	handleFailureAudit: (...args: unknown[]) => handleFailureAuditMock(...args),
}));
vi.mock("./pricing", () => ({ loadProviderPricing: (...args: unknown[]) => loadProviderPricingMock(...args) }));
vi.mock("@/runtime/env", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/runtime/env")>()),
	getBindings: () => ({ OPENAI_API_KEY: "sk-gateway" }),
	dispatchBackground: (promise: Promise<unknown>) => { void promise; },
	ensureRuntimeForBackground: () => () => { },
}));

import { backgroundResponseStatus, handleBackgroundResponseSubmit } from "./background-response";
import { openAIResponsesToIR } from "@executors/_shared/text-generate/openai-compat/transform";
import { encodeOpenAIResponsesResponse } from "@protocols/openai-responses/encode";
import { hasUsableIRChatResponse } from "@pipeline/surfaces/empty-response";
import { isResponseCacheEligible } from "@core/response-cache";
import { estimateResponseHoldNanos } from "@core/background-responses";

const card = {
	provider: "openai", model: "openai/gpt-6.2-astra", endpoint: "text.generate", effective_from: null, effective_to: null, currency: "USD", version: null,
	rules: [
		{ pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "5", currency: "USD", match: [], priority: 0 },
		{ pricing_plan: "standard", meter: "output_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "30", currency: "USD", match: [], priority: 0 },
	],
} as unknown as PriceCard;

const queued = {
	id: "resp_native", object: "response", created_at: 1_763_500_000, status: "queued", background: true,
	model: "gpt-6.2-astra-2026-11-01", output: [], usage: null, service_tier: "default",
};

function makeCtx(body: Record<string, unknown>) {
	return {
		endpoint: "responses",
		stream: false,
		requestId: "req_bg",
		billingRequestId: "bill_1",
		workspaceId: "ws_1",
		model: "openai/gpt-6.2-astra",
		requestedModel: "openai/gpt-6.2-astra",
		capability: "text.generate",
		body,
		rawBody: body,
		meta: { apiKeyId: "11111111-1111-4111-8111-111111111111", apiKeyRef: "kid_1", keySource: "gateway", startedAtMs: Date.now(), sessionId: "sess_1" },
		providers: [{ providerId: "openai", apiModelId: "openai/gpt-6.2-astra", maxOutputTokens: 128_000 }],
		pricing: {},
	} as any;
}

function makeResult(json: Record<string, unknown> = queued) {
	return {
		kind: "completed",
		provider: "openai",
		apiModelId: "openai/gpt-6.2-astra",
		providerModelSlug: "gpt-6.2-astra",
		ir: openAIResponsesToIR(json, "req_bg", "openai/gpt-6.2-astra", "openai"),
		rawResponse: json,
		upstream: new Response("{}", { status: 200 }),
		bill: { cost_cents: 0, currency: "USD", usage: undefined, finish_reason: null },
		keySource: "gateway",
		byokKeyId: null,
		generationTimeMs: 0,
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("fetch", fetchMock);
	loadProviderPricingMock.mockResolvedValue(card);
	reserveWalletCreditsMock.mockResolvedValue({ applied: true, alreadyApplied: false, status: "held", amountNanos: 0 });
	fetchMock.mockResolvedValue(new Response(JSON.stringify({ ...queued, status: "cancelled" }), { status: 200 }));
});
afterEach(() => vi.unstubAllGlobals());

describe("queued background responses", () => {
	it("encodes a queued response as queued with no output or usage, never completed", () => {
		const ir = openAIResponsesToIR(queued, "req_bg", "openai/gpt-6.2-astra", "openai");
		expect(ir.asyncStatus).toBe("queued");
		expect(ir.choices[0]?.finishReason).toBeNull();
		const encoded = encodeOpenAIResponsesResponse(ir, "req_bg");
		expect(encoded).toMatchObject({ id: "req_bg", nativeResponseId: "resp_native", status: "queued", output: [], usage: null, background: true });
		expect(encodeOpenAIResponsesResponse(openAIResponsesToIR({ ...queued, status: "in_progress" }, "req_bg", "m", "openai"), "req_bg").status).toBe("in_progress");
		// Not a background request: an empty completed answer stays what it was.
		expect(openAIResponsesToIR({ ...queued, background: false }, "req_bg", "m", "openai").asyncStatus).toBeUndefined();
	});

	it("is a usable answer (no empty-response failure or provider fallback) and is never cached", () => {
		expect(hasUsableIRChatResponse(openAIResponsesToIR(queued, "req_bg", "m", "openai"))).toBe(true);
		expect(hasUsableIRChatResponse(openAIResponsesToIR({ ...queued, background: false, status: "completed" }, "req_bg", "m", "openai"))).toBe(false);
		expect(isResponseCacheEligible({ endpoint: "responses", stream: false, background: true })).toEqual({ eligible: false, reason: "background_request" });
	});
});

describe("handleBackgroundResponseSubmit", () => {
	it("does not count arbitrary function result audio_url fields as audio", () => {
		const body = { input: [{ type: "function_call_output", call_id: "call_1", output: { audio_url: "https://example.com/audio.wav" } }], max_output_tokens: 10 };
		const estimate = estimateResponseHoldNanos({ body, card, completionWindow: null });
		expect(estimate?.estimate.inputTokenUpperBound).toBe(new TextEncoder().encode(JSON.stringify(body)).byteLength + 16);
	});
	it("includes one documented example read per hosted video in the estimate", () => {
		const body = { input: [{ role: "user", content: [{ type: "input_video_reference", execution: "server", file_id: "file_1" }] }], max_output_tokens: 10 };
		const estimate = estimateResponseHoldNanos({ body, card, completionWindow: null });
		const expectedInput = new TextEncoder().encode(JSON.stringify(body)).byteLength + 16 + 1_656;
		expect(estimate?.estimate.inputTokenUpperBound).toBe(expectedInput);
		expect(estimate?.nanos).toBe(expectedInput * 5_000 + 10 * 30_000);
	});
	it("includes the documented maximum audio cost for each recording in the hold", () => {
		const body = { input: [
			{ role: "user", content: [{ type: "input_audio", file_id: "file_1" }, { type: "input_audio", audio_url: "data:audio/wav;base64,AQ==" }] },
			{ type: "video_read_call_output", output: { audio: { audio_url: "data:audio/wav;base64,Ag==" } } },
		], max_output_tokens: 10 };
		const estimate = estimateResponseHoldNanos({ body, card, completionWindow: null });
		const withoutAudioData = JSON.stringify(body, (key, value) => key === "audio_url" ? "" : value);
		const expectedInput = new TextEncoder().encode(withoutAudioData).byteLength + 16 + 3 * 24_000;
		expect(estimate?.estimate.inputTokenUpperBound).toBe(expectedInput);
		expect(estimate?.nanos).toBe(expectedInput * 5_000 + 10 * 30_000);
		const longerPayload = { input: [{ type: "input_audio", audio_url: `data:audio/wav;base64,${"A".repeat(100_000)}` }], max_output_tokens: 10 };
		const shortPayload = { input: [{ type: "input_audio", audio_url: "data:audio/wav;base64,AQ==" }], max_output_tokens: 10 };
		expect(estimateResponseHoldNanos({ body: longerPayload, card, completionWindow: null })?.nanos)
			.toBe(estimateResponseHoldNanos({ body: shortPayload, card, completionWindow: null })?.nanos);
	});
	it("holds the upper-bound cost on the 8h card, registers the job, and returns it queued", async () => {
		const body = { model: "openai/gpt-6.2-astra", input: "Summarise the report.", background: true, background_options: { completion_window: "8h" }, max_output_tokens: 1000 };
		const ctx = makeCtx(body);
		const result = makeResult();
		const status = backgroundResponseStatus(ctx, result);
		expect(status).toBe("queued");
		const response = await handleBackgroundResponseSubmit(ctx, result, status!);
		expect(response.status).toBe(200);
		const payload = await response.json() as Record<string, any>;
		expect(payload).toMatchObject({ id: "req_bg", object: "response", status: "queued", background: true, output: [], usage: null, model: "openai/gpt-6.2-astra", nativeResponseId: "resp_native" });

		// Input bound: one token per UTF-8 byte of the body (+16), at 0.6 x $5/M; output 1000 at 0.6 x $30/M.
		const inputTokens = new TextEncoder().encode(JSON.stringify(body)).byteLength + 16;
		const expectedHold = inputTokens * 3_000 + 1000 * 18_000;
		expect(reserveWalletCreditsMock).toHaveBeenCalledWith({
			workspaceId: "ws_1", reservationId: "response_hold:req_bg", amountNanos: expectedHold, holdRefId: "req_bg",
			// Counted against the key's limits like a video hold (one request).
			keyId: "11111111-1111-4111-8111-111111111111", requestCount: 1,
		});
		expect(upsertAsyncOperationMock).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_1", kind: "response", internalId: "req_bg", requestId: "req_bg", sessionId: "sess_1",
			provider: "openai", nativeId: "resp_native", model: "openai/gpt-6.2-astra", status: "queued",
			meta: expect.objectContaining({
				completionWindow: "8h", keySource: "gateway", reservationId: "response_hold:req_bg", reservedNanos: expectedHold,
				keyId: "11111111-1111-4111-8111-111111111111", apiModelId: "openai/gpt-6.2-astra",
				estimate: expect.objectContaining({ inputTokenUpperBound: inputTokens, outputTokenUpperBound: 1000, pricingPlan: "background_8h" }),
			}),
		}));
		// Written at $0; nothing is charged now.
		await vi.waitFor(() => expect(handleSuccessAuditMock).toHaveBeenCalled());
		expect(handleSuccessAuditMock.mock.calls[0]?.slice(4, 6)).toEqual([0, 0]);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("uses the route's output limit when the request sets none, on the Standard card for soonest", async () => {
		const body = { model: "openai/gpt-6.2-astra", input: "hi", background: true };
		await handleBackgroundResponseSubmit(makeCtx(body), makeResult(), "queued");
		const inputTokens = new TextEncoder().encode(JSON.stringify(body)).byteLength + 16;
		expect(reserveWalletCreditsMock).toHaveBeenCalledWith(expect.objectContaining({ amountNanos: inputTokens * 5_000 + 128_000 * 30_000 }));
	});

	it("holds an OAuth access token's request at workspace level (it has no key row)", async () => {
		const body = { model: "openai/gpt-6.2-astra", input: "hi", background: true, max_output_tokens: 10 };
		const ctx = makeCtx(body);
		ctx.meta.apiKeyRef = "oauth_client_1";
		await handleBackgroundResponseSubmit(ctx, makeResult(), "queued");
		const args = reserveWalletCreditsMock.mock.calls[0]![0] as Record<string, unknown>;
		expect(args.keyId).toBeUndefined();
		expect(args.requestCount).toBeUndefined();
	});

	it("stores the parsed request webhook on the job, and none when the request has none", async () => {
		const webhook = { endpointId: "we_1", secret: null, events: ["response.completed"] };
		await handleBackgroundResponseSubmit(
			makeCtx({ model: "openai/gpt-6.2-astra", input: "hi", background: true, max_output_tokens: 10, webhook }),
			makeResult(),
			"queued",
		);
		expect(upsertAsyncOperationMock).toHaveBeenCalledWith(expect.objectContaining({
			kind: "response",
			status: "queued",
			meta: expect.objectContaining({ webhook }),
		}));

		upsertAsyncOperationMock.mockClear();
		await handleBackgroundResponseSubmit(makeCtx({ model: "openai/gpt-6.2-astra", input: "hi", background: true, max_output_tokens: 10 }), makeResult(), "queued");
		expect((upsertAsyncOperationMock.mock.calls[0]![0] as { meta: Record<string, unknown> }).meta).not.toHaveProperty("webhook");
	});

	it("marks the request row as a background response for the spend functions", async () => {
		const body = { model: "openai/gpt-6.2-astra", input: "hi", background: true, max_output_tokens: 10 };
		await handleBackgroundResponseSubmit(makeCtx(body), makeResult(), "queued");
		await vi.waitFor(() => expect(handleSuccessAuditMock).toHaveBeenCalled());
		expect(handleSuccessAuditMock.mock.calls[0]![3]).toEqual({ background_response: true });
	});

	it("cancels the job upstream and returns 402 when the hold is refused", async () => {
		reserveWalletCreditsMock.mockResolvedValue({ applied: false, alreadyApplied: false, status: "insufficient_funds", amountNanos: 0 });
		const body = { model: "openai/gpt-6.2-astra", input: "hi", background: true, max_output_tokens: 1000 };
		const response = await handleBackgroundResponseSubmit(makeCtx(body), makeResult(), "queued");
		expect(response.status).toBe(402);
		const payload = await response.json() as Record<string, any>;
		expect(JSON.stringify(payload)).toContain("insufficient_funds");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(String(url)).toBe("https://api.openai.com/v1/responses/resp_native/cancel");
		expect(init).toMatchObject({ method: "POST", headers: expect.objectContaining({ Authorization: "Bearer sk-gateway" }) });
		expect(upsertAsyncOperationMock).not.toHaveBeenCalled();
		expect(handleSuccessAuditMock).not.toHaveBeenCalled();
		expect(handleFailureAuditMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), 402, "user", "insufficient_funds", expect.any(String), expect.anything(), expect.anything());
	});

	it("returns 429 for a spending limit", async () => {
		reserveWalletCreditsMock.mockResolvedValue({ applied: false, alreadyApplied: false, status: "workspace_monthly_cost_budget_reached", amountNanos: 0 });
		const response = await handleBackgroundResponseSubmit(makeCtx({ input: "hi", background: true, max_output_tokens: 10 }), makeResult(), "queued");
		expect(response.status).toBe(429);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
