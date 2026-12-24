import { describe, expect, it, vi } from "vitest";

const auditSuccessMock = vi.fn();
const auditFailureMock = vi.fn();
const emitGatewayRequestEventMock = vi.fn();
const recordUsageAndChargeOnceMock = vi.fn();
const onCallEndMock = vi.fn();
const reportProbeResultMock = vi.fn();
const maybeOpenOnRecentErrorsMock = vi.fn();
const maybeWriteStickyRoutingFromUsageMock = vi.fn();
const classifyProviderHealthImpactMock = vi.fn();
const recordManagedProviderTokensOnceMock = vi.fn();
const calculatePricingMock = vi.fn();

vi.mock("../audit", () => ({
	auditSuccess: (...args: any[]) => auditSuccessMock(...args),
	auditFailure: (...args: any[]) => auditFailureMock(...args),
}));

vi.mock("@observability/events", () => ({
	emitGatewayRequestEvent: (...args: any[]) => emitGatewayRequestEventMock(...args),
}));

vi.mock("./charge", () => ({
	recordUsageAndChargeOnce: (...args: any[]) => recordUsageAndChargeOnceMock(...args),
}));

vi.mock("@core/provider-rate-limits", () => ({
	recordManagedProviderTokensOnce: (...args: any[]) => recordManagedProviderTokensOnceMock(...args),
}));

vi.mock("../execute/health", () => ({
	classifyProviderHealthImpact: (...args: any[]) => classifyProviderHealthImpactMock(...args),
	onCallEnd: (...args: any[]) => onCallEndMock(...args),
	reportProbeResult: (...args: any[]) => reportProbeResultMock(...args),
	maybeOpenOnRecentErrors: (...args: any[]) => maybeOpenOnRecentErrorsMock(...args),
}));

vi.mock("../execute/sticky-routing", () => ({
	maybeWriteStickyRoutingFromUsage: (...args: any[]) => maybeWriteStickyRoutingFromUsageMock(...args),
	resolveCacheAwareRoutingPreference: () => false,
}));

vi.mock("../pricing/byok-fee", () => ({
	applyByokServiceFee: async ({
		baseCostNanos,
		pricedUsage,
		currencyHint,
	}: {
		baseCostNanos: number;
		pricedUsage: any;
		currencyHint: string;
	}) => ({
		totalCents: Math.round(baseCostNanos / 1e7),
		totalNanos: baseCostNanos,
		currency: currencyHint,
		pricedUsage,
	}),
}));

vi.mock("./pricing", () => ({
	calculatePricing: (usage: any, ...args: any[]) => calculatePricingMock(usage, ...args) ?? ({
		pricedUsage: usage,
		totalCents: 0,
		totalNanos: 0,
		currency: "USD",
	}),
}));

vi.mock("@/runtime/env", () => ({
	ensureRuntimeForBackground: () => () => {},
	dispatchBackground: (promise: Promise<unknown>) => {
		void promise.catch(() => {});
	},
}));

import { handleStreamResponse } from "./stream";

function makeOpenAIStream(usage: any = { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 }): Response {
	const frames = [
		{
			id: "chatcmpl_local_usage_test",
			object: "chat.completion.chunk",
			choices: [{ index: 0, delta: { content: "hello" }, finish_reason: null }],
			usage: null,
		},
		{
			id: "chatcmpl_local_usage_test",
			object: "chat.completion.chunk",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: null,
		},
		{
			id: "chatcmpl_local_usage_test",
			object: "chat.completion.chunk",
			choices: [],
			usage,
		},
	];
	const body = frames
		.map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
		.join("") + "data: [DONE]\n\n";
	return new Response(body, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

function makeIncompleteOpenAIStream(): Response {
	const frame = {
		id: "chatcmpl_incomplete",
		object: "chat.completion.chunk",
		choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }],
	};
	return new Response(`data: ${JSON.stringify(frame)}\n\n`, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

function makeEmptySuccessfulOpenAIStream(): Response {
	const frame = {
		id: "chatcmpl_empty_success",
		object: "chat.completion.chunk",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	};
	return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

function makeFailedOpenAIStream(): Response {
	const frame = {
		id: "chatcmpl_failed",
		object: "chat.completion.chunk",
		choices: [{ index: 0, delta: {}, finish_reason: "error" }],
	};
	return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

function baseCtx(): any {
	return {
		requestId: "req_local_openai_usage_test",
		workspaceId: "ws_local_test",
		endpoint: "chat.completions",
		protocol: "openai.chat.completions",
		capability: "text.generate",
		model: "openai/gpt-5.6-luna",
		requestedModel: "openai/gpt-5.6-luna",
		stream: true,
		body: { model: "openai/gpt-5.6-luna", stream: true },
		rawBody: { model: "openai/gpt-5.6-luna", stream: true },
		meta: {
			requestId: "req_local_openai_usage_test",
			apiKeyId: "key_local_test",
			authMethod: "api_key",
		},
		providers: [],
		pricing: {},
		gating: {
			key: { ok: true, reason: null, resetAt: null },
			keyLimit: { ok: true, reason: null, resetAt: null },
			credit: { ok: true, reason: null, resetAt: null },
		},
	};
}

describe("handleStreamResponse OpenAI usage finalization", () => {
    it.each([false, true])("keeps private stream health scoped when failure=%s", async failed => {
        onCallEndMock.mockReset().mockResolvedValue(undefined);
        reportProbeResultMock.mockReset().mockResolvedValue(undefined);
        maybeOpenOnRecentErrorsMock.mockReset().mockResolvedValue(undefined);
        classifyProviderHealthImpactMock.mockReset().mockReturnValue(failed ? "failure" : "success");
        auditSuccessMock.mockReset().mockResolvedValue(undefined);
        auditFailureMock.mockReset().mockResolvedValue(undefined);
        emitGatewayRequestEventMock.mockReset().mockResolvedValue(undefined);
        recordUsageAndChargeOnceMock.mockReset().mockResolvedValue(undefined);
        const upstream = failed ? makeFailedOpenAIStream() : makeEmptySuccessfulOpenAIStream();
        const scopedProvider = "private-model:workspace-a:route-1";
        const response = await handleStreamResponse(baseCtx(), { kind: "stream", stream: upstream.body, upstream, provider: "private-model", healthContext: { provider: scopedProvider, isProbe: true }, usageFinalizer: async () => null, bill: { cost_cents: 0, currency: "USD", usage: null, finish_reason: null } } as any, null);
        await response.text();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(onCallEndMock).toHaveBeenCalledWith("chat.completions", expect.objectContaining({ provider: scopedProvider, ok: !failed }));
        expect(reportProbeResultMock).toHaveBeenCalledWith("chat.completions", scopedProvider, "openai/gpt-5.6-luna", !failed);
    });

	it.each(["pricing_rule_missing:cached_read_text_tokens", "usage_charge_persistence_failed"])("persists usage and pending accounting after %s on a delivered response", async (failure) => {
		recordManagedProviderTokensOnceMock.mockClear();
		auditSuccessMock.mockReset().mockResolvedValue(undefined);
		auditFailureMock.mockReset().mockResolvedValue(undefined);
		recordUsageAndChargeOnceMock.mockReset().mockResolvedValue(undefined);
		onCallEndMock.mockReset().mockResolvedValue(undefined);
		classifyProviderHealthImpactMock.mockReset().mockReturnValue("success");
		if (failure.startsWith("pricing_rule_missing")) {
			calculatePricingMock.mockImplementation(() => { throw new Error(failure); });
		} else {
			calculatePricingMock.mockImplementation((usage) => ({ pricedUsage: usage, totalNanos: 54321, totalCents: 0, currency: "USD" }));
			recordUsageAndChargeOnceMock.mockRejectedValue(new Error(failure));
		}
		try {
			const upstream = makeOpenAIStream({ prompt_tokens: 11, completion_tokens: 4, total_tokens: 15, prompt_tokens_details: { cached_tokens: 5 } });
			const ctx = { ...baseCtx(), billingRequestId: "billing_local" };
			const providerResponse = { id: "provider_response", usage: { prompt_tokens: 11 } };
			const response = await handleStreamResponse(ctx, {
				kind: "stream", stream: upstream.body, upstream, provider: "novita",
				usageFinalizer: async () => null,
				rawResponse: providerResponse,
				bill: { cost_cents: 0, currency: "USD", usage: null, finish_reason: null, upstream_id: "provider_response" },
			} as any, { rules: [] } as any);
			expect(await response.text()).toContain("hello");
			await new Promise((resolve) => setTimeout(resolve, 0));
			if (failure.startsWith("pricing_rule_missing")) {
				expect(recordUsageAndChargeOnceMock).not.toHaveBeenCalled();
			} else {
				expect(recordUsageAndChargeOnceMock).toHaveBeenCalledWith(expect.objectContaining({ costNanos: 54321, throwOnFailure: true }));
				expect(recordManagedProviderTokensOnceMock.mock.invocationCallOrder.at(-1)).toBeLessThan(recordUsageAndChargeOnceMock.mock.invocationCallOrder[0]);
			}
			expect(auditSuccessMock).not.toHaveBeenCalled();
			expect(auditFailureMock).toHaveBeenCalledTimes(1);
			expect(auditFailureMock.mock.calls[0][0]).toMatchObject({
				errorCode: "gateway:stream_finalization_failed",
				providerResponse,
				nativeResponseId: "provider_response",
				usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15, input_tokens_details: { cached_tokens: 5 } },
				detailMetadata: { accounting_finalization: {
					upstream_status: 200, billing_status: "pending_reconciliation",
					cause: failure,
					billing_request_id: "billing_local",
					finish_reason: "stop",
					pricing_card: { rules: [] },
				} },
			});
			expect(auditFailureMock.mock.calls[0][0].gatewayResponse).not.toHaveProperty("error");
			expect(auditFailureMock.mock.calls[0][0].detailMetadata.accounting_finalization.raw_usage).toBeTruthy();
		} finally {
			calculatePricingMock.mockReset();
		}
	});
	it("passes trailing usage-only tokens into charging and persisted audit facts", async () => {
		auditSuccessMock.mockReset().mockResolvedValue(undefined);
		emitGatewayRequestEventMock.mockReset().mockResolvedValue(undefined);
		recordUsageAndChargeOnceMock.mockReset().mockResolvedValue(undefined);
		onCallEndMock.mockReset().mockResolvedValue(undefined);
		reportProbeResultMock.mockReset().mockResolvedValue(undefined);
		maybeOpenOnRecentErrorsMock.mockReset().mockResolvedValue(undefined);
		maybeWriteStickyRoutingFromUsageMock.mockReset().mockResolvedValue(undefined);
		classifyProviderHealthImpactMock.mockReset().mockReturnValue("success");

		const ctx = baseCtx();
		ctx.meta.returnMeta = true;
		ctx.meta.startedAtMs = Date.now() - 100;
		ctx.meta.upstreamStartMs = Date.now() - 80;
		const upstream = makeOpenAIStream();
		const finishExperimentStream = vi.fn();
		const response = await handleStreamResponse(
			ctx,
			{
				kind: "stream", finishExperimentStream,
				stream: upstream.body,
				upstream,
				provider: "openai",
				generationTimeMs: 120,
				usageFinalizer: async () => null,
				bill: {
					cost_cents: 0,
					currency: "USD",
					usage: null,
					finish_reason: null,
					upstream_id: "chatcmpl_local_usage_test",
				},
				mappedRequest: null,
				rawResponse: null,
			} as any,
			null,
		);

		const downstream = await response.text();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(finishExperimentStream).toHaveBeenCalledExactlyOnceWith(true, 4, ctx.meta.provider_ttft_ms);
		expect(ctx.meta.provider_ttft_ms).toBeGreaterThan(0);
		expect(downstream).toContain('"finish_reason":"stop"');
		expect(downstream).toContain('"total_tokens":15');
		const usageFrame = JSON.parse(
			downstream
				.split("\n")
				.find((line) => line.startsWith("data: ") && line.includes('"completion_tokens":4'))
				?.slice(6) ?? "{}",
		);
		expect(usageFrame.meta.throughput_tps).toBeCloseTo(
			4 / ((ctx.meta.generation_ms as number) / 1000),
			5,
		);
		expect(recordUsageAndChargeOnceMock).toHaveBeenCalledTimes(1);
		expect(auditSuccessMock).toHaveBeenCalledTimes(1);
		expect(auditSuccessMock.mock.calls[0]?.[0]?.usagePriced).toMatchObject({
			input_tokens: 11,
			output_tokens: 4,
			total_tokens: 15,
		});
	});

	it("does not charge when the upstream stream ends without successful completion", async () => {
		auditSuccessMock.mockReset().mockResolvedValue(undefined);
		auditFailureMock.mockReset().mockResolvedValue(undefined);
		emitGatewayRequestEventMock.mockReset().mockResolvedValue(undefined);
		recordUsageAndChargeOnceMock.mockReset().mockResolvedValue(undefined);
		onCallEndMock.mockReset().mockResolvedValue(undefined);
		reportProbeResultMock.mockReset().mockResolvedValue(undefined);
		maybeOpenOnRecentErrorsMock.mockReset().mockResolvedValue(undefined);
		maybeWriteStickyRoutingFromUsageMock.mockReset().mockResolvedValue(undefined);
		classifyProviderHealthImpactMock.mockReset().mockReturnValue("failure");
		recordManagedProviderTokensOnceMock.mockReset().mockResolvedValue(undefined);

		const upstream = makeIncompleteOpenAIStream();
		const response = await handleStreamResponse(
			baseCtx(),
			{
				kind: "stream",
				stream: upstream.body,
				upstream,
				provider: "openai",
				usageFinalizer: async () => null,
				bill: { cost_cents: 10, currency: "USD", usage: { input_tokens: 10 }, finish_reason: null },
			} as any,
			null,
		);

		await response.text();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(recordUsageAndChargeOnceMock).not.toHaveBeenCalled();
		expect(recordManagedProviderTokensOnceMock).toHaveBeenCalledWith(expect.objectContaining({
			providerId: "openai",
			usage: expect.objectContaining({ input_tokens: 10 }),
		}));
		expect(auditSuccessMock).not.toHaveBeenCalled();
		expect(auditFailureMock).toHaveBeenCalledTimes(1);
	});

	it("does not classify a successfully completed empty response as provider failure", async () => {
		auditSuccessMock.mockReset().mockResolvedValue(undefined);
		auditFailureMock.mockReset().mockResolvedValue(undefined);
		emitGatewayRequestEventMock.mockReset().mockResolvedValue(undefined);
		recordUsageAndChargeOnceMock.mockReset().mockResolvedValue(undefined);
		onCallEndMock.mockReset().mockResolvedValue(undefined);
		reportProbeResultMock.mockReset().mockResolvedValue(undefined);
		maybeOpenOnRecentErrorsMock.mockReset().mockResolvedValue(undefined);
		maybeWriteStickyRoutingFromUsageMock.mockReset().mockResolvedValue(undefined);
		classifyProviderHealthImpactMock.mockReset().mockReturnValue("success");

		const upstream = makeEmptySuccessfulOpenAIStream();
		const response = await handleStreamResponse(
			baseCtx(),
			{
				kind: "stream",
				stream: upstream.body,
				upstream,
				provider: "openai",
				usageFinalizer: async () => null,
				bill: { cost_cents: 0, currency: "USD", usage: null, finish_reason: null },
			} as any,
			null,
		);

		await response.text();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(classifyProviderHealthImpactMock).toHaveBeenCalledWith(expect.objectContaining({
			upstreamStatus: 200,
			finishReason: "stop",
		}));
		expect(onCallEndMock).toHaveBeenCalledWith("chat.completions", expect.objectContaining({
			ok: true,
			healthImpact: "success",
		}));
		expect(auditFailureMock).not.toHaveBeenCalled();
		expect(maybeOpenOnRecentErrorsMock).not.toHaveBeenCalled();
	});

	it("does not charge a stream with a terminal error finish reason", async () => {
		auditSuccessMock.mockReset().mockResolvedValue(undefined);
		auditFailureMock.mockReset().mockResolvedValue(undefined);
		emitGatewayRequestEventMock.mockReset().mockResolvedValue(undefined);
		recordUsageAndChargeOnceMock.mockReset().mockResolvedValue(undefined);
		onCallEndMock.mockReset().mockResolvedValue(undefined);
		reportProbeResultMock.mockReset().mockResolvedValue(undefined);
		maybeOpenOnRecentErrorsMock.mockReset().mockResolvedValue(undefined);
		maybeWriteStickyRoutingFromUsageMock.mockReset().mockResolvedValue(undefined);
		classifyProviderHealthImpactMock.mockReset().mockImplementation(({ finishReason }) =>
			finishReason === "error" ? "failure" : "success",
		);

		const upstream = makeFailedOpenAIStream();
		const finishExperimentStream = vi.fn();
		const response = await handleStreamResponse(
			baseCtx(),
			{
				kind: "stream", finishExperimentStream,
				stream: upstream.body,
				upstream,
				provider: "openai",
				usageFinalizer: async () => null,
				bill: { cost_cents: 10, currency: "USD", usage: { input_tokens: 10 }, finish_reason: null },
			} as any,
			null,
		);

		await response.text();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(finishExperimentStream).toHaveBeenCalledExactlyOnceWith(false, 0, null);
		expect(classifyProviderHealthImpactMock).toHaveBeenCalledWith(expect.objectContaining({ finishReason: "error" }));
		expect(recordUsageAndChargeOnceMock).not.toHaveBeenCalled();
		expect(auditSuccessMock).not.toHaveBeenCalled();
		expect(auditFailureMock).toHaveBeenCalledTimes(1);
	});
});
