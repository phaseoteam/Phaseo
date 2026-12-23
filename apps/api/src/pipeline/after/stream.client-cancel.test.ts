import { beforeEach, describe, expect, it, vi } from "vitest";

const failureAuditMock = vi.fn(async (..._args: any[]) => undefined);
// Background work the stream handler dispatches, so each test can drain it before it ends.
const backgroundWork: Promise<unknown>[] = [];
let failureAudited: Promise<void> = Promise.resolve();
const successAuditMock = vi.fn(async (..._args: any[]) => undefined);
const { onCallEndMock, maybeOpenOnRecentErrorsMock } = vi.hoisted(() => ({
	onCallEndMock: vi.fn(async (..._args: any[]) => undefined),
	maybeOpenOnRecentErrorsMock: vi.fn(async (..._args: any[]) => undefined),
}));

vi.mock("./audit", () => ({
	handleFailureAudit: (...args: any[]) => failureAuditMock(...args),
	handleSuccessAudit: (...args: any[]) => successAuditMock(...args),
}));

vi.mock("@observability/events", () => ({
	emitGatewayRequestEvent: vi.fn(async () => undefined),
}));

vi.mock("./charge", () => ({
	recordUsageAndChargeOnce: vi.fn(async () => undefined),
}));

vi.mock("@core/provider-rate-limits", () => ({
	recordManagedProviderTokensOnce: vi.fn(async () => undefined),
}));

vi.mock("../execute/health", async () => {
	const { classifyAttemptHealth, PROVIDER_FAILURE_CLASSES } = await import("../execute/attempt-health");
	return {
		classifyProviderHealthImpact: (args: any) => {
			const healthClass = classifyAttemptHealth(args);
			if (healthClass === "success") return "success";
			return PROVIDER_FAILURE_CLASSES.has(healthClass) ? "failure" : "neutral";
		},
		onCallEnd: (...args: any[]) => onCallEndMock(...args),
		reportProbeResult: vi.fn(async () => undefined),
		maybeOpenOnRecentErrors: (...args: any[]) => maybeOpenOnRecentErrorsMock(...args),
	};
});

vi.mock("../execute/sticky-routing", () => ({
	maybeWriteStickyRoutingFromUsage: vi.fn(async () => undefined),
	resolveCacheAwareRoutingPreference: () => false,
}));

vi.mock("@/runtime/env", () => ({
	ensureRuntimeForBackground: () => () => {},
	dispatchBackground: (promise: Promise<unknown>) => {
		backgroundWork.push(promise.catch(() => {}));
	},
}));

import { handleStreamResponse } from "./stream";

// A chat stream that stops after one delta: no finish reason, no usage, no [DONE].
function truncatedChatStream(): Response {
	const frame = { id: "chatcmpl_cut", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "hel" }, finish_reason: null }] };
	return new Response(`data: ${JSON.stringify(frame)}\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function ctxFor(downstreamDisconnected: boolean): any {
	return {
		requestId: "req_stream_cancel",
		workspaceId: "ws_local_test",
		endpoint: "chat.completions",
		protocol: "openai.chat.completions",
		capability: "text.generate",
		model: "openai/gpt-5-mini",
		requestedModel: "openai/gpt-5-mini",
		stream: true,
		body: { model: "openai/gpt-5-mini", stream: true },
		rawBody: { model: "openai/gpt-5-mini", stream: true },
		meta: {
			requestId: "req_stream_cancel",
			apiKeyId: "key_local_test",
			authMethod: "api_key",
			// streaming.ts sets this when the client closes the response.
			...(downstreamDisconnected ? { downstreamDisconnected: true } : {}),
		},
		providers: [],
		pricing: {},
		providerAttempts: [{ attempt_number: 1, provider: "openai", outcome: "success", status: 200, health_class: "success" }],
		gating: {
			key: { ok: true, reason: null, resetAt: null },
			keyLimit: { ok: true, reason: null, resetAt: null },
			credit: { ok: true, reason: null, resetAt: null },
		},
	};
}

async function runTruncated(ctx: any) {
	const upstream = truncatedChatStream();
	const finishExperimentStream = vi.fn();
	const response = await handleStreamResponse(ctx, {
		kind: "stream", finishExperimentStream,
		stream: upstream.body,
		upstream,
		provider: "openai",
		keySource: "gateway",
		usageFinalizer: async () => null,
		bill: { cost_cents: 0, currency: "USD", usage: null, finish_reason: null },
		mappedRequest: null,
		rawResponse: null,
	} as any, { rules: [] } as any);
	await response.text();
	await failureAudited;
	await Promise.all(backgroundWork);
	expect(finishExperimentStream).toHaveBeenCalledTimes(1);
	return finishExperimentStream.mock.calls[0][0];
}

describe("a stream that ends without a terminal event", () => {
	beforeEach(() => {
		failureAuditMock.mockClear();
		successAuditMock.mockClear();
		onCallEndMock.mockClear();
		maybeOpenOnRecentErrorsMock.mockClear();
		backgroundWork.length = 0;
		// Resolves when the stream handler writes its failure audit.
		failureAudited = new Promise<void>((resolve) => {
			failureAuditMock.mockImplementationOnce(async () => {
				resolve();
				return undefined;
			});
		});
	});

	it("is a customer cancellation when the client had already disconnected", async () => {
		expect(await runTruncated(ctxFor(true))).toBeNull();
		expect(failureAuditMock).toHaveBeenCalledTimes(1);
		const [, , status, attribution, code] = failureAuditMock.mock.calls[0];
		expect([status, attribution, code]).toEqual([499, "client", "client_closed_request"]);
		expect(successAuditMock).not.toHaveBeenCalled();
		// The caller leaving says nothing about the provider: neutral for routing.
		expect(onCallEndMock).toHaveBeenCalledTimes(1);
		expect(onCallEndMock.mock.calls[0][1]).toMatchObject({ ok: false, healthImpact: "neutral" });
		expect(maybeOpenOnRecentErrorsMock).not.toHaveBeenCalled();
	});

	it("is a provider stream failure when the client was still reading", async () => {
		expect(await runTruncated(ctxFor(false))).toBe(false);
		expect(failureAuditMock).toHaveBeenCalledTimes(1);
		const [, , status, attribution, code] = failureAuditMock.mock.calls[0];
		expect([status, attribution, code]).toEqual([502, "upstream", "upstream_stream_failure"]);
		// The provider dropped the stream while the client was reading: a failure
		// for the routing breaker, which may then open.
		expect(onCallEndMock).toHaveBeenCalledTimes(1);
		expect(onCallEndMock.mock.calls[0][1]).toMatchObject({ ok: false, healthImpact: "failure" });
		expect(maybeOpenOnRecentErrorsMock).toHaveBeenCalledTimes(1);
	});
});
