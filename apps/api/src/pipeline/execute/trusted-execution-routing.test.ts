import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timer } from "../telemetry/timer";
import { guardAllFailed } from "./guards";
import { routeProviders } from "./routing";
import { getEffectiveRoutingHints, requestDataLimits } from "../requestRouting";
import { providerMeetsResidencyRequirement } from "@/lib/config/providerResidency";
import { isResponseCacheEligible } from "@core/response-cache";
import { presetConfigSchema } from "../before/schemas";
import { mergePresetWithBody } from "../before/presetMerge";
import { autoRouterResidencyRequirement, autoRouterUnmetResidency, providersMeetingResidency } from "../before/auto-router";

const readHealthManyMock = vi.fn();

vi.mock("@/runtime/env", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	getBindings: () => ({}),
}));

vi.mock("@core/provider-rate-limits", () => ({
	providerLimitModel: (c: { providerModelSlug?: string | null; apiModelId?: string | null }) => c.providerModelSlug || c.apiModelId || null,
	providerQuotaPressure: () => 0,
	providerQuotaHeadroom: () => 1,
}));

vi.mock("./health", () => ({
	readHealthManyOptimistic: (...args: any[]) => readHealthManyMock(...args),
}));

vi.mock("./sticky-routing", () => ({
	readStickyRoutingForRouting: async () => ({ entry: null, mode: "l1" }),
	resolveStickyRoutingContext: async () => null,
	STICKY_ROUTING_PIN_MULTIPLIER: 1_000_000,
}));

function health(provider: string) {
	return {
		endpoint: "chat.completions",
		provider,
		model: "venice/model",
		lat_ewma_10s: 800,
		lat_ewma_60s: 800,
		lat_ewma_300s: 800,
		err_ewma_10s: 0,
		err_ewma_60s: 0,
		err_ewma_300s: 0,
		rate_10s: 0,
		rate_60s: 0,
		tp_ewma_60s: 1,
		rec_ok_ew_60s: 0,
		rec_tot_ew_60s: 0,
		inflight: 0,
		current_load: 0,
		breaker: "closed",
		breaker_until_ms: 0,
		breaker_attempts: 0,
		last_ts_10s: 0,
		last_ts_60s: 0,
		last_ts_300s: 0,
		last_updated: Date.now(),
	} as const;
}

function candidate(providerId: string, extra: Record<string, unknown> = {}) {
	return {
		providerId,
		providerFamilyId: null,
		offerScope: null,
		offerLabel: null,
		dataPolicyVariant: "standard",
		providerStatus: "active",
		externalRoutingOverride: false,
		providerRoutingStatus: "active",
		modelRoutingStatus: "active",
		capabilityStatus: "active",
		residencyMode: "unknown",
		executionRegions: null,
		dataRegions: null,
		zeroDataRetention: false,
		trustedExecution: false,
		availabilityPolicy: null,
		apiModelId: "venice/model",
		adapter: { name: providerId } as any,
		baseWeight: 1,
		byokMeta: [],
		pricingCard: null,
		providerModelSlug: null,
		...extra,
	} as any;
}

const routeCtx = (body: unknown) => ({
	endpoint: "chat.completions" as const,
	model: "venice/model",
	workspaceId: "team_tee",
	requestId: "req_tee",
	body,
});

function makeTiming() {
	return { timer: new Timer(), internal: { adapterMarked: false } };
}

describe("trusted execution routing preference", () => {
	beforeEach(() => {
		readHealthManyMock.mockReset();
		readHealthManyMock.mockImplementation((_endpoint: string, _model: string, providerIds: string[]) =>
			Object.fromEntries(providerIds.map((providerId) => [providerId, health(providerId)])),
		);
	});

	it("reads the preference from provider or routing, including the short alias", () => {
		expect(getEffectiveRoutingHints({ provider: { require_trusted_execution: true } }).requireTrustedExecution).toBe(true);
		expect(getEffectiveRoutingHints({ provider: { requireTrustedExecution: true } }).requireTrustedExecution).toBe(true);
		expect(getEffectiveRoutingHints({ provider: { tee: true } }).requireTrustedExecution).toBe(true);
		expect(getEffectiveRoutingHints({ routing: { require_trusted_execution: "true" } }).requireTrustedExecution).toBe(true);
		expect(getEffectiveRoutingHints({ provider: {} }).requireTrustedExecution).toBeNull();
		// The routing block wins over provider, as for the other routing fields.
		expect(getEffectiveRoutingHints({ provider: { tee: true }, routing: { require_trusted_execution: false } }).requireTrustedExecution).toBe(false);
	});

	it("carries the requirement to side requests that see the content", () => {
		expect(requestDataLimits({ provider: { tee: true } })).toEqual({ require_trusted_execution: true });
		expect(requestDataLimits({ provider: { require_trusted_execution: false } })).toBeNull();
	});

	it("accepts only offers flagged as trusted execution", () => {
		const base = { residencyMode: null, executionRegions: null, dataRegions: null, zeroDataRetention: false, residencyNotes: null, residencySourceUrl: null };
		expect(providerMeetsResidencyRequirement({ ...base, trustedExecution: true }, { requireTrustedExecution: true })).toEqual({ ok: true, reason: null });
		expect(providerMeetsResidencyRequirement({ ...base, trustedExecution: false }, { requireTrustedExecution: true })).toEqual({ ok: false, reason: "trusted_execution_unsupported" });
		// Metadata from before the flag existed is not trusted.
		expect(providerMeetsResidencyRequirement(base, { requireTrustedExecution: true }).ok).toBe(false);
		expect(providerMeetsResidencyRequirement(base, { requireTrustedExecution: false }).ok).toBe(true);
	});

	it("routes only to trusted execution offers when required", async () => {
		const providers = [candidate("venice"), candidate("venice-e2ee", { trustedExecution: true }), candidate("other")];

		const required = await routeProviders(providers, routeCtx({ provider: { require_trusted_execution: true } }));
		expect(required.ranked.map((entry) => entry.candidate.providerId)).toEqual(["venice-e2ee"]);
		expect(required.diagnostics.requestedRouting.requireTrustedExecution).toBe(true);
		const gate = required.diagnostics.filterStages.find((stage) => stage.stage === "residency_gate");
		expect(gate?.droppedProviders.map((entry) => [entry.providerId, entry.reason])).toEqual([
			["venice", "trusted_execution_unsupported"],
			["other", "trusted_execution_unsupported"],
		]);

		const notRequired = await routeProviders(providers, routeCtx({}));
		expect(notRequired.ranked).toHaveLength(3);
	});

	it("keeps a specialized trusted execution offer that has a global sibling", async () => {
		const providers = [
			candidate("venice", { providerFamilyId: "venice", offerScope: "global" }),
			candidate("venice-e2ee", { providerFamilyId: "venice", offerScope: "specialized", trustedExecution: true }),
		];
		const result = await routeProviders(providers, routeCtx({ provider: { tee: true } }));
		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["venice-e2ee"]);
	});

	it("returns 403 trusted_execution_unavailable when no offer qualifies", async () => {
		const routed = await routeProviders(
			[candidate("venice"), candidate("other")],
			routeCtx({ provider: { require_trusted_execution: true } }),
		);
		expect(routed.ranked).toEqual([]);

		const ctx: any = {
			model: "venice/model",
			endpoint: "chat.completions",
			requestId: "req_tee",
			meta: {},
			attemptErrors: [],
			routingDiagnostics: routed.diagnostics,
		};
		const result = await guardAllFailed(ctx, makeTiming());
		if (result.ok) throw new Error("expected failure");
		expect(result.response.status).toBe(403);
		const payload = await result.response.json();
		expect(payload).toMatchObject({
			error: "trusted_execution_unavailable",
			reason: "no_trusted_execution_provider",
			unmet_requirements: { trusted_execution: true },
		});
		expect(payload.description).toBe("This model has no provider that runs requests in a trusted execution environment.");
		expect(payload.action).toContain("require_trusted_execution");
		expect(payload.failed_providers ?? null).toBeNull();
	});

	it("lists trusted execution beside other unmet residency requirements", async () => {
		const routed = await routeProviders(
			// Each route fails a different requirement: one is in the EU but not trusted, the other the reverse.
			[candidate("a", { executionRegions: ["eu"] }), candidate("b", { trustedExecution: true, executionRegions: ["us"] })],
			routeCtx({ provider: { require_trusted_execution: true, required_execution_region: "eu" } }),
		);
		const ctx: any = {
			model: "venice/model",
			endpoint: "chat.completions",
			requestId: "req_tee_eu",
			meta: {},
			attemptErrors: [],
			routingDiagnostics: routed.diagnostics,
		};
		const result = await guardAllFailed(ctx, makeTiming());
		if (result.ok) throw new Error("expected failure");
		const payload = await result.response.json();
		// With other unmet requirements it stays the residency error and lists them all.
		expect(payload.error).toBe("model_region_unavailable");
		expect(payload.reason).toBe("no_provider_meets_residency_requirements");
		expect(payload.unmet_requirements).toEqual({ execution_region: "eu", trusted_execution: true });
	});

	it("takes the requirement from a preset unless the request sets its own", () => {
		const config = presetConfigSchema.parse({ provider: { require_trusted_execution: true } });
		expect(config.provider?.requireTrustedExecution).toBe(true);
		expect(presetConfigSchema.parse({ provider: { only: ["a"] } }).provider).not.toHaveProperty("requireTrustedExecution");
		const preset = { id: "p", name: "p", slug: null, description: null, visibility: "private" as const, config };
		expect(getEffectiveRoutingHints(mergePresetWithBody({}, preset)).requireTrustedExecution).toBe(true);
		expect(getEffectiveRoutingHints(mergePresetWithBody({ provider: { tee: false } }, preset)).requireTrustedExecution).toBe(false);
	});

	it("keeps trusted execution requests out of the response cache", () => {
		expect(isResponseCacheEligible({ endpoint: "chat.completions", stream: false, trustedExecution: true })).toEqual({
			eligible: false,
			reason: "trusted_execution",
		});
	});

	it("lets the auto router skip models with no trusted execution offer and explain why", () => {
		const requirement = autoRouterResidencyRequirement({ provider: { tee: true } });
		expect(requirement.requireTrustedExecution).toBe(true);
		const offers = [candidate("venice"), candidate("venice-e2ee", { trustedExecution: true })];
		expect(providersMeetingResidency(offers, requirement).map((offer) => offer.providerId)).toEqual(["venice-e2ee"]);

		const unmet = autoRouterUnmetResidency({
			requirement,
			rejected: [],
			droppedForResidency: 2,
			unmetByDropped: ["trusted_execution"],
		});
		expect(unmet).toEqual({
			unmet: { trusted_execution: true },
			description: "No model Auto can choose has a provider that runs requests in a trusted execution environment.",
		});
	});
});
