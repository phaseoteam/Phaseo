import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The response timeline's steps from the end of "before" to the first fetch, measured on a real
// doRequestWithIR attempt with a controlled clock (performance.now and Date.now move together).
import { Timer } from "../telemetry/timer";
import { doRequestWithIR } from "./index";
import { buildResponseTimeline, buildRoutingSteps } from "../after/timing";

import { resetManagedCredentialStateForTests } from "./managedCredentials";

const guardCandidatesMock = vi.fn();
const guardPricingFoundMock = vi.fn();
const guardAllFailedMock = vi.fn();
const rankProvidersMock = vi.fn();
const admitThroughBreakerMock = vi.fn();
const onCallStartMock = vi.fn();
const onCallEndMock = vi.fn();
const maybeOpenOnRecentErrorsMock = vi.fn();
const reportProbeResultMock = vi.fn();
const resolveProviderExecutorMock = vi.fn();
const loadPriceCardMock = vi.fn();
const freeQuotaMock = vi.fn();
const policyGuardMock = vi.fn();
const policyTokenChargeMock = vi.fn();
const releaseBackgroundRuntimeMock = vi.fn();
const ensureRuntimeForBackgroundMock = vi.fn(() => releaseBackgroundRuntimeMock);
const runtimeBindings = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
const classifyHealthCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>);
// Providers whose (mocked) text executor reads its managed key like the OpenAI-compatible wire.
const openAICompatTextProviders = vi.hoisted(() => new Set<string>());

vi.mock("@/runtime/env", () => ({
	getBindings: () => runtimeBindings.value ?? {},
	getCache: () => ({ get: async () => null, put: async () => undefined }),
	getBindingsIfConfigured: () => runtimeBindings.value,
	captureBackgroundDispatcher: () => (promise: Promise<unknown>) => void promise,
	dispatchBackground: (promise: Promise<unknown>) => void promise,
	ensureRuntimeForBackground: () => ensureRuntimeForBackgroundMock(),
    getSupabaseAdmin: () => ({ from: (table: string) => {
        if (table === "byok_keys") return { update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) };
        if (table === "provider_rate_limits") return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        throw new Error(`Unexpected database table: ${table}`);
    } }),
}));

vi.mock("./guards", () => ({
	guardCandidates: (...args: any[]) => guardCandidatesMock(...args),
	guardPricingFound: (...args: any[]) => guardPricingFoundMock(...args),
	guardAllFailed: (...args: any[]) => guardAllFailedMock(...args),
}));

vi.mock("./providers", () => ({
	rankProviders: (...args: any[]) => rankProvidersMock(...args),
}));

vi.mock("./health", () => ({
	admitThroughBreaker: (...args: any[]) => admitThroughBreakerMock(...args),
	classifyProviderHealthImpact: (args: { upstreamStatus?: number | null } = {}) => {
		classifyHealthCalls.push(args);
		const status = Number(args.upstreamStatus ?? 0);
		return status >= 200 && status < 300 ? "success" : "failure";
	},
	onCallStart: (...args: any[]) => onCallStartMock(...args),
	onCallEnd: (...args: any[]) => onCallEndMock(...args),
	maybeOpenOnRecentErrors: (...args: any[]) => maybeOpenOnRecentErrorsMock(...args),
	reportProbeResult: (...args: any[]) => reportProbeResultMock(...args),
}));

vi.mock("../../executors", () => ({
	resolveProviderExecutor: (...args: any[]) => resolveProviderExecutorMock(...args),
	normalizeCapability: (capability: string) => capability,
	textExecutorUsesOpenAICompatKey: (providerId: string) => openAICompatTextProviders.has(providerId),
}));

vi.mock("@core/customer-rate-limits", () => ({
	guardFreeRouteQuota: (...args: any[]) => freeQuotaMock(...args),
}));

vi.mock("@core/rate-limit-policies", () => ({
	prepareRateLimitPlan: vi.fn(),
	guardRateLimitPolicies: (...args: any[]) => policyGuardMock(...args),
	chargeRateLimitPolicyTokens: (...args: any[]) => policyTokenChargeMock(...args),
}));

vi.mock("../pricing", () => ({
	loadPriceCard: (...args: any[]) => loadPriceCardMock(...args),
}));

function createCtx(overrides?: Partial<any>): any {
	return {
		endpoint: "images.generations",
		capability: "image.generate",
		requestId: "req_test_1",
		workspaceId: "team_test_1",
		keyId: "key_test_1",
		model: "openai/gpt-image-1-mini",
		body: {},
		meta: {
			stream: false,
			debug: undefined,
			returnMeta: false,
		},
		teamSettings: {
			routingMode: "balanced",
			byokFallbackEnabled: true,
			betaChannelEnabled: false,
			billingMode: "wallet",
		},
		testingMode: false,
		...overrides,
	};
}

function createTiming() {
	return {
		timer: new Timer(),
		internal: {
			adapterMarked: false,
		},
	};
}

describe("pre-dispatch step timing after the before phase", () => {
	let now = 0;
	const advance = (ms: number) => { now += ms; };
	beforeEach(() => {
		vi.clearAllMocks();
		resetManagedCredentialStateForTests();
		now = 1_000;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		vi.spyOn(Date, "now").mockImplementation(() => now);
		guardPricingFoundMock.mockResolvedValue({ ok: true });
		policyGuardMock.mockImplementation(async () => { advance(4); return null; });
		admitThroughBreakerMock.mockImplementation(async () => { advance(2); return "closed"; });
		onCallStartMock.mockResolvedValue(undefined);
		onCallEndMock.mockResolvedValue(undefined);
		maybeOpenOnRecentErrorsMock.mockResolvedValue(undefined);
		reportProbeResultMock.mockResolvedValue(undefined);
		guardAllFailedMock.mockResolvedValue({ ok: false, response: new Response("{}", { status: 502 }) });
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 200 }));
	});
	afterEach(() => { vi.restoreAllMocks(); });

	function setUp(pricingCard: Record<string, unknown>) {
		const candidates = [{ providerId: "first", accessScope: "public", pricingCard, byokMeta: [], providerModelSlug: "model", capabilityParams: {} }];
		guardCandidatesMock.mockResolvedValue({ ok: true, value: candidates });
		rankProvidersMock.mockImplementation(async () => { advance(3); return candidates.map(candidate => ({ candidate, health: {} })); });
		resolveProviderExecutorMock.mockReturnValue(async (args: any) => {
			advance(15); // the executor builds and signs its request
			const upstream = await args.upstreamTiming.fetch("https://provider.test/generate");
			return { kind: "completed", ir: {}, upstream, bill: { cost_cents: 0, currency: "USD" }, keySource: "gateway" };
		});
		// What the before phase and the pipeline entry leave on the request's timer.
		const timing = createTiming();
		timing.timer.record("admission", 2);
		timing.timer.record("before_start", 46);
		timing.timer.record("guardContext", 46);
		timing.timer.mark("before_end");
		advance(1); // protocol detection, decode, response cache
		timing.timer.mark("execute_start");
		timing.timer.between("before_to_execute", "before_end", "execute_start");
		// Received 50 ms before execute started: 2 admission + 46 before + 1 hand-over + 1 untimed.
		const ctx = createCtx({ billingRequestId: "billing-1", meta: { startedAtMs: now - 50 } });
		return { ctx, timing, candidates };
	}

	it.each(["pinned", "inconsistent-stream", "internal", "unavailable"])("keeps A for %s requests", async mode => {
		const { ctx, timing } = setUp({ version: "1", currency: "USD", rules: [] });
		const model = "lab/model";
		Object.assign(ctx, { endpoint: "chat.completions", capability: "text.generate", model, internal: mode === "internal",
			rawBody: { model, session_id: "session", stream: mode === "inconsistent-stream", provider: mode === "pinned" ? { only: ["first"] } : undefined },
			routingDiagnostics: { algorithm: { selectionMethod: "weighted_order" } } });
		const fetch = vi.fn().mockRejectedValue(new Error("unavailable"));
		runtimeBindings.value = {
			PROVIDER_EXPERIMENT_PAIRS: JSON.stringify([{ provider: "first", model, control: "model", challenger: "model-b", revision: "v1" }]),
			PROVIDER_EXPERIMENTS: { idFromName: String, get: () => ({ fetch }) },
		};
		const executor = vi.fn(async (args: any) => ({
			kind: "completed", ir: { choices: [] }, upstream: await args.upstreamTiming.fetch("https://provider.test/generate"),
			bill: { cost_cents: 1, currency: "USD" }, keySource: "gateway",
		}));
		resolveProviderExecutorMock.mockReturnValue(executor);
		try {
			const result = await doRequestWithIR(ctx, { model, messages: [] } as any, timing);
			expect(result.ok).toBe(true);
			expect(executor.mock.calls[0][0].providerModelSlug).toBe("model");
			expect(fetch).toHaveBeenCalledTimes(mode === "unavailable" ? 1 : 0);
		} finally { runtimeBindings.value = null; }
	});

	it.each(["buffered", "stream", "rejected"])("selects a verified deployment at the parent price for %s responses", async mode => {
		const stream = mode !== "buffered";
		const price = { version: "1", currency: "USD", rules: [{ pricing_plan: "standard", price_per_unit: "1", currency: "USD" }] };
		const { ctx, timing, candidates } = setUp(price);
		const model = "lab/model";
		Object.assign(ctx, { endpoint: "chat.completions", capability: "text.generate", model,
			stream, rawBody: { model, stream, session_id: "private-session" }, routingDiagnostics: { algorithm: { selectionMethod: "weighted_order" } } });
		const commands: any[] = [];
		runtimeBindings.value = {
			PROVIDER_EXPERIMENT_PAIRS: JSON.stringify([{ provider: "first", model, control: "model", challenger: "model-b", revision: "v1" }]),
			PROVIDER_EXPERIMENTS: { idFromName: String, get: () => ({ fetch: async (_url: string, init: RequestInit) => {
				const { command } = JSON.parse(String(init.body));
				commands.push(command);
				return Response.json({ arm: "B", run: "test" });
			} }) },
		};
		const executor = vi.fn(async (args: any) => ({
			kind: stream ? "stream" : "completed", ir: { choices: [] },
			upstream: mode === "rejected" ? new Response("{}", { status: 429 }) : await args.upstreamTiming.fetch("https://provider.test/generate"),
			terminal: mode === "rejected",
			bill: { cost_cents: 1, currency: "USD" }, keySource: "gateway",
		}));
		resolveProviderExecutorMock.mockReturnValue(executor);
		try {
			const result = await doRequestWithIR(ctx, { model, stream, messages: [] } as any, timing);
			expect(result.ok).toBe(mode !== "rejected");
			expect(commands[0].stream).toBe(stream);
			if (mode === "stream" && result.ok) {
				expect(commands).toHaveLength(1);
				advance(800);
				result.result.finishExperimentStream!(true, 40, 170);
				result.result.finishExperimentStream!(false, 0, null);
				expect(commands[1]).toMatchObject({ ok: true, ms: 800, tokens: 40, ttft: 170 });
			}
			if (mode === "rejected") expect(commands[1]).toMatchObject({ ok: false, limited: true });
			expect(executor.mock.calls[0][0]).toMatchObject({ providerModelSlug: "model-b", pricingCard: price });
			expect(candidates[0].providerModelSlug).toBe("model");
			expect(commands.map(c => c.action)).toEqual(["assign", "record"]);
			expect(JSON.stringify(commands)).not.toContain("private-session");
		} finally { runtimeBindings.value = null; }
	});

	it("times every step of a free-model request up to its first fetch, including the free quota's Durable Object", async () => {
		const { ctx, timing } = setUp({ currency: "USD", rules: [{ pricing_plan: "free", price_per_unit: "0", currency: "USD" }] });
		// A cold free-quota counter: limits read 30 ms, then the Durable Object's admit 525 ms.
		freeQuotaMock.mockImplementation(async (args: any) => {
			advance(30); args.timing.limitsMs = 30;
			advance(525); args.timing.counterMs = 525;
			return null;
		});

		const result = await doRequestWithIR(ctx, { model: "model", prompt: "test" } as any, timing);

		expect(result.ok).toBe(true);
		ctx.timing = timing.timer.snapshot();
		const steps = buildRoutingSteps(ctx);
		expect(steps).toMatchObject({
			admission: 2,
			before: 46,
			before_to_execute: 1,
			ranking: 3,
			execute_to_attempt: 3,
			attempt_rate_limit_policies: 4,
			attempt_free_quota: 555,
			attempt_free_quota_limits: 30,
			attempt_free_quota_counter: 525,
			attempt_breaker: 2,
			attempt_resolve_executor: 0,
			attempt_to_executor: 561,
			attempt_executor_to_dispatch: 15,
		});
		// Receipt at startedAtMs; first fetch 629 ms later, as in the 11-04 request.
		expect(ctx.meta.timeToUpstreamRequestMs).toBe(629);
		const timeline = buildResponseTimeline(ctx);
		expect(timeline.routing_ms).toBe(629);
		// 2 + 46 + 1 + 3 + 561 + 15 = 628 of 629 ms attributed.
		expect(timeline.unattributed_ms).toBe(1);
	});

	it("keeps the first round's steps when a server-tool continuation reuses the timer", async () => {
		const { ctx, timing } = setUp({ currency: "USD", rules: [{ pricing_plan: "free", price_per_unit: "0", currency: "USD" }] });
		freeQuotaMock.mockImplementation(async (args: any) => {
			advance(30); args.timing.limitsMs = 30;
			advance(525); args.timing.counterMs = 525;
			return null;
		});
		expect((await doRequestWithIR(ctx, { model: "model", prompt: "test" } as any, timing)).ok).toBe(true);

		// The provider generates and the tools run; recordProviderRound clears the round's dispatch.
		advance(3_000);
		delete ctx.meta.upstreamFetchStartMs;
		// The follow-up round: same timer, attempt numbering restarts at 1, a different preparation.
		freeQuotaMock.mockImplementation(async (args: any) => {
			advance(7); args.timing.limitsMs = 7;
			return null;
		});
		expect((await doRequestWithIR(ctx, { model: "model", prompt: "follow-up" } as any, timing)).ok).toBe(true);
		// text-generate snapshots the timer again after the last round.
		ctx.timing = timing.timer.snapshot();

		// The live timer now holds the second round's figures...
		expect(ctx.timing.attempt_1_free_quota_limits).toBe(7);
		// ...but the timeline still describes the first dispatch, which routing_ms measures.
		const timeline = buildResponseTimeline(ctx);
		expect(timeline.routing_ms).toBe(629);
		expect(timeline.unattributed_ms).toBe(1);
		expect(timeline.steps).toMatchObject({
			execute_to_attempt: 3,
			attempt_to_executor: 561,
			attempt_free_quota: 555,
			attempt_free_quota_limits: 30,
			attempt_free_quota_counter: 525,
			attempt_executor_to_dispatch: 15,
		});
	});

	it("records no free-quota parts for a paid model, and only first-attempt steps", async () => {
		const { ctx, timing } = setUp({ currency: "USD", rules: [{ pricing_plan: "standard", price_per_unit: "1", currency: "USD" }] });
		freeQuotaMock.mockResolvedValue(null);
		await doRequestWithIR(ctx, { model: "model", prompt: "test" } as any, timing);
		ctx.timing = timing.timer.snapshot();
		const steps = buildRoutingSteps(ctx)!;
		expect(steps).not.toHaveProperty("attempt_free_quota_limits");
		expect(steps).not.toHaveProperty("attempt_free_quota_counter");
		expect(steps.attempt_executor_to_dispatch).toBe(15);
		expect(Object.keys(steps).some(key => key.includes("attempt_2"))).toBe(false);
	});
});
