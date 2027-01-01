import { adapterFor } from "@providers/index";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routeProviders } from "./routing";
import { isRecoveryProbeRequest } from "./health.config";

const readHealthManyMock = vi.fn();
const readStickyRoutingMock = vi.fn();
const resolveStickyRoutingContextMock = vi.fn();
const providerQuotaPressureMock = vi.fn((_providerId: string, _model: string | null) => 0);
const providerQuotaHeadroomMock = vi.fn((_providerId: string, _model: string | null) => 1);
let routingAlgorithmSetting: string | undefined;

vi.mock("@/runtime/env", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	getBindings: () => ({ GATEWAY_ROUTING_ALGORITHM: routingAlgorithmSetting }),
}));

vi.mock("@core/provider-rate-limits", () => ({
	providerLimitModel: (c: { providerModelSlug?: string | null; apiModelId?: string | null }) => c.providerModelSlug || c.apiModelId || null,
	providerQuotaPressure: (providerId: string, model: string | null) => providerQuotaPressureMock(providerId, model),
	providerQuotaHeadroom: (providerId: string, model: string | null) => providerQuotaHeadroomMock(providerId, model),
}));

vi.mock("./health", () => ({
	readHealthManyOptimistic: (...args: any[]) => readHealthManyMock(...args),
}));

vi.mock("./sticky-routing", () => ({
	readStickyRoutingForRouting: async (...args: any[]) => ({ entry: readStickyRoutingMock(...args), mode: "l1" }),
	resolveStickyRoutingContext: (...args: any[]) => resolveStickyRoutingContextMock(...args),
	STICKY_ROUTING_PIN_MULTIPLIER: 1_000_000,
}));

function health(
	provider: string,
	overrides?: Partial<{
		lat_ewma_10s: number;
		lat_ewma_60s: number;
		lat_ewma_300s: number;
		tp_ewma_60s: number;
		err_ewma_10s: number;
		err_ewma_60s: number;
		err_ewma_300s: number;
		rate_10s: number;
		rate_60s: number;
		current_load: number;
	}>
) {
	return {
		endpoint: "responses",
		provider,
		model: "openai/gpt-4o-mini",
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
		...overrides,
	} as const;
}

function candidate(args: {
	providerId: string;
	providerFamilyId?: string | null;
	offerScope?: "global" | "regional" | "specialized" | null;
	offerLabel?: string | null;
	dataPolicyVariant?: "standard" | "zdr" | null;
	apiModelId?: string | null;
	providerModelSlug?: string | null;
	providerStatus?: "active" | "beta" | "alpha" | "external" | "not_ready";
	externalRoutingOverride?: boolean;
	providerRoutingStatus?: "active" | "degraded" | "deranked" | "disabled";
	modelRoutingStatus?: "active" | "degraded" | "deranked" | "disabled";
	capabilityStatus?: "active" | "degraded" | "deranked" | "disabled" | "internal_testing";
	residencyMode?: "unknown" | "provider_managed" | "customer_selectable" | "account_selected" | null;
	executionRegions?: string[] | null;
	dataRegions?: string[] | null;
	zeroDataRetention?: boolean | null;
	availabilityPolicy?: any;
	pricingCard?: any;
}) {
	return {
		providerId: args.providerId,
		providerFamilyId: args.providerFamilyId ?? null,
		offerScope: args.offerScope ?? null,
		offerLabel: args.offerLabel ?? null,
		dataPolicyVariant: args.dataPolicyVariant ?? "standard",
		providerStatus: args.providerStatus ?? "active",
		externalRoutingOverride: args.externalRoutingOverride ?? false,
		providerRoutingStatus: args.providerRoutingStatus ?? "active",
		modelRoutingStatus: args.modelRoutingStatus ?? "active",
		capabilityStatus: args.capabilityStatus ?? "active",
		residencyMode: args.residencyMode ?? "unknown",
		executionRegions: args.executionRegions ?? null,
		dataRegions: args.dataRegions ?? null,
		zeroDataRetention: args.zeroDataRetention ?? false,
		availabilityPolicy: args.availabilityPolicy ?? null,
		apiModelId: args.apiModelId ?? null,
		adapter: { name: args.providerId } as any,
		baseWeight: 1,
		byokMeta: [],
		pricingCard: args.pricingCard ?? null,
		providerModelSlug: args.providerModelSlug ?? null,
	} as any;
}


function textPricingCard(inputTextPerToken: number, cachedReadPerToken: number) {
	return {
		provider: "test",
		model: "openai/gpt-4o-mini",
		endpoint: "responses",
		effective_from: null,
		effective_to: null,
		currency: "USD",
		version: "1",
		rules: [
			{
				pricing_plan: "standard",
				meter: "input_text_tokens",
				unit: "token",
				unit_size: 1,
				price_per_unit: String(inputTextPerToken),
				currency: "USD",
				match: [],
				priority: 1,
			},
			{
				pricing_plan: "standard",
				meter: "cached_read_text_tokens",
				unit: "token",
				unit_size: 1,
				price_per_unit: String(cachedReadPerToken),
				currency: "USD",
				match: [],
				priority: 1,
			},
		],
	};
}

describe("routeProviders testing mode", () => {
	beforeEach(() => {
		readHealthManyMock.mockReset();
		readStickyRoutingMock.mockReset();
		resolveStickyRoutingContextMock.mockReset();
		readHealthManyMock.mockImplementation((_endpoint: string, _model: string, providerIds: string[]) =>
			Object.fromEntries(providerIds.map((providerId) => [providerId, health(providerId)]))
		);
		resolveStickyRoutingContextMock.mockResolvedValue(null);
		readStickyRoutingMock.mockReturnValue(null);
	});

    it("isolates private endpoint health by workspace and route despite a shared adapter", async () => {
        const privateRoute = { ...candidate({ providerId: "private-model" }), privateEndpoint: { baseUrl: "https://customer.example/v1" }, byokMeta: [{ id: "route-1" }] };
        const context = { endpoint: "responses" as const, model: "m", workspaceId: "workspace-a", requestId: "isolation" };
        const first = await routeProviders([privateRoute], context);
        const second = await routeProviders([privateRoute], { ...context, workspaceId: "workspace-b" });
        const third = await routeProviders([{ ...privateRoute, byokMeta: [{ id: "route-2" }] }], context);
        expect(first.ranked[0].health.provider).toBe("private-model:workspace-a:route-1");
        expect(second.ranked[0].health.provider).toBe("private-model:workspace-b:route-1");
        expect(third.ranked[0].health.provider).toBe("private-model:workspace-a:route-2");
    });

	it("keeps beta providers gated on public traffic", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", providerStatus: "active" }),
				candidate({ providerId: "google-ai-studio", providerStatus: "beta" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				betaChannelEnabled: false,
				providerCapabilitiesBeta: false,
				testingMode: false,
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["openai"]);
		expect(result.diagnostics.testingMode).toBe(false);
		const statusStage = result.diagnostics.filterStages.find((stage) => stage.stage === "status_gate");
		expect(statusStage?.afterCount).toBe(1);
	});


	it("bypasses rollout gating when testing mode is enabled", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", providerStatus: "active" }),
				candidate({ providerId: "google-ai-studio", providerStatus: "beta" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				betaChannelEnabled: false,
				providerCapabilitiesBeta: false,
				testingMode: true,
			}
		);

		expect(result.ranked).toHaveLength(2);
		expect(result.diagnostics.testingMode).toBe(true);
		const statusStage = result.diagnostics.filterStages.find((stage) => stage.stage === "status_gate");
		expect(statusStage?.afterCount).toBe(2);
	});

	it("requires an explicit override for external providers, including testing mode", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", providerStatus: "active" }),
				candidate({ providerId: "openrouter", providerStatus: "external" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				testingMode: true,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["openai"]);
		expect(
			result.diagnostics.filterStages.find((stage) => stage.stage === "status_gate")?.droppedProviders,
		).toEqual([
			expect.objectContaining({
				providerId: "openrouter",
				reason: "external_provider_requires_explicit_routing_override",
			}),
		]);
	});

	it("admits an explicitly overridden external provider but keeps it behind active providers", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", providerStatus: "active" }),
				candidate({
					providerId: "openrouter",
					providerStatus: "external",
					externalRoutingOverride: true,
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { provider: { sort: "latency" } },
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["openai", "openrouter"]);
		expect(
			result.ranked.find((entry) => entry.candidate.providerId === "openrouter")?.scoreTrace.calculation.rolloutMultiplier,
		).toBe(0.1);
	});

	it("keeps overridden external providers out of the primary weighted pool", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				{
					...candidate({
						providerId: "openrouter",
						providerStatus: "external",
						externalRoutingOverride: true,
					}),
					baseWeight: 1_000,
				},
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini:fast",
				workspaceId: "team_123",
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual([
			"openai",
			"openrouter",
		]);
	});

	it("keeps alpha providers gated unless alpha channel is enabled", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", providerStatus: "active" }),
				candidate({ providerId: "atlascloud", providerStatus: "alpha" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				betaChannelEnabled: true,
				alphaChannelEnabled: false,
				providerCapabilitiesBeta: false,
				testingMode: false,
				body: { provider: { include_alpha: true } },
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["openai"]);
		expect(result.diagnostics.includeAlpha).toBe(false);
		expect(result.diagnostics.includeAlphaHint).toBe(true);
		const statusStage = result.diagnostics.filterStages.find((stage) => stage.stage === "status_gate");
		expect(statusStage?.afterCount).toBe(1);
	});

	it("allows alpha providers when beta and alpha channels are enabled", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", providerStatus: "active" }),
				candidate({ providerId: "atlascloud", providerStatus: "alpha" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				betaChannelEnabled: true,
				alphaChannelEnabled: true,
				providerCapabilitiesBeta: false,
				testingMode: false,
			}
		);

		expect(result.ranked).toHaveLength(2);
		expect(result.diagnostics.includeAlpha).toBe(true);
		const statusStage = result.diagnostics.filterStages.find((stage) => stage.stage === "status_gate");
		expect(statusStage?.afterCount).toBe(2);
	});

	it("filters disabled provider/model routing statuses", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "mistral", providerRoutingStatus: "disabled" }),
				candidate({ providerId: "anthropic", modelRoutingStatus: "disabled" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				testingMode: false,
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["openai"]);
		const providerGate = result.diagnostics.filterStages.find((stage) => stage.stage === "provider_routing_status_gate");
		const modelGate = result.diagnostics.filterStages.find((stage) => stage.stage === "model_routing_status_gate");
		expect(providerGate?.afterCount).toBe(2);
		expect(modelGate?.afterCount).toBe(1);
	});

	it("filters providers by residency requirements", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					executionRegions: ["us", "eu"],
					dataRegions: ["us", "eu"],
					zeroDataRetention: true,
				}),
				candidate({
					providerId: "anthropic",
					executionRegions: null,
					dataRegions: null,
					zeroDataRetention: true,
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: {
					provider: {
						required_execution_region: "eu",
						required_data_region: "eu",
						require_zero_data_retention: true,
					},
				},
				testingMode: false,
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual([
			"openai",
		]);
		const residencyGate = result.diagnostics.filterStages.find(
			(stage) => stage.stage === "residency_gate",
		);
		expect(residencyGate?.afterCount).toBe(1);
	});

	it("honours ZDR-first OCR order with registered Mistral adapters", async () => {
		const order = ["mistral-zdr", "mistral"];
		const providers = ["mistral", "mistral-zdr"].map((providerId) => ({
			...candidate({ providerId, providerFamilyId: "mistral", zeroDataRetention: providerId === "mistral-zdr" }),
			adapter: adapterFor(providerId, "ocr")!,
		}));
		const result = await routeProviders(providers, {
			endpoint: "ocr", model: "mistral/ocr-3", workspaceId: "team_123", body: { provider: { order } },
		});
		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(order);
	});

	it.each(["audio.speech", "audio.transcription", "ocr"] as const)("routes %s across eligible accounts without requiring a ZDR opt-in", async (endpoint) => {
		const standard = candidate({ providerId: "mistral", providerFamilyId: "mistral", offerScope: "global", dataPolicyVariant: "standard", zeroDataRetention: false });
		const zdr = candidate({ providerId: "mistral-zdr", providerFamilyId: "mistral", offerScope: "specialized", offerLabel: "ZDR", dataPolicyVariant: "zdr", zeroDataRetention: true });
		const ctx = { endpoint, model: "mistral/voxtral", workspaceId: "team_123", testingMode: false };
		const providers = [standard, zdr];
		const normal = await routeProviders(providers, ctx);
		expect(normal.ranked.map((entry) => entry.candidate.providerId).sort()).toEqual(["mistral", "mistral-zdr"]);
		const onlyLive = await routeProviders([zdr], ctx);
		expect(onlyLive.ranked.map((entry) => entry.candidate.providerId)).toEqual(["mistral-zdr"]);
		const strict = await routeProviders(providers, { ...ctx, body: { routing: { zdr: true } } });
		expect(strict.ranked.map((entry) => entry.candidate.providerId)).toEqual(["mistral-zdr"]);
		const workspace = await routeProviders(providers, { ...ctx, workspaceZdrOnly: true });
		expect(workspace.ranked.map((entry) => entry.candidate.providerId)).toEqual(["mistral-zdr"]);
		const pinned = await routeProviders(providers, { ...ctx, body: { provider: { only: ["mistral"] } } });
		expect(pinned.ranked.map((entry) => entry.candidate.providerId)).toEqual(["mistral"]);
	});

	it.each(["region", "country"])("keeps a compliant standard sibling when the ZDR offer fails the %s gate", async (gate) => {
		const standard = candidate({
			providerId: "example", providerFamilyId: "example", offerScope: "global",
			zeroDataRetention: true, executionRegions: ["eu"],
		});
		const zdr = candidate({
			providerId: "example-zdr", providerFamilyId: "example", offerScope: "specialized",
			dataPolicyVariant: "zdr", zeroDataRetention: true,
			executionRegions: gate === "region" ? ["us"] : ["eu"],
			availabilityPolicy: gate === "country" ? {
				mode: "allowlist", countries: ["US"], countrySource: "request_origin", unknownCountry: "deny",
			} : null,
		});
		const ctx = {
			endpoint: "audio.speech" as const, model: "example/model", workspaceId: "team_123", requestCountry: "FR",
			body: { provider: { required_execution_region: "eu", require_zero_data_retention: true } },
		};
		const result = await routeProviders([standard, zdr], ctx);
		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["example"]);
		const blocked = await routeProviders([{ ...standard, zeroDataRetention: false }, zdr], ctx);
		expect(blocked.ranked).toEqual([]);
	});

	it.each(["audio.transcription", "ocr"] as const)("excludes Mistral ZDR for %s file IDs even without fallback", async (endpoint) => {
		const providers = [
			candidate({ providerId: "mistral", providerFamilyId: "mistral", offerScope: "global", zeroDataRetention: false }),
			candidate({ providerId: "mistral-zdr", providerFamilyId: "mistral", offerScope: "specialized", dataPolicyVariant: "zdr", zeroDataRetention: true }),
		];
		const ctx = {
			endpoint, model: endpoint === "ocr" ? "mistral/ocr-3" : "mistral/voxtral", workspaceId: "team_123",
			body: {
				...(endpoint === "ocr" ? { document: { type: "file", file_id: "upload" } } : { file_id: "upload" }),
				provider: { allow_fallbacks: false },
			},
		};
		const result = await routeProviders(providers, ctx);
		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["mistral"]);
		const strict = await routeProviders(providers, { ...ctx, body: { ...ctx.body, routing: { zdr: true } } });
		expect(strict.ranked).toEqual([]);
	});

	it("uses a distinct ZDR provider variant for responses only when ZDR is required", async () => {
		const providers = [
			candidate({
				providerId: "example",
				providerFamilyId: "example",
				offerScope: "global",
				dataPolicyVariant: "standard",
				zeroDataRetention: false,
			}),
			candidate({
				providerId: "example-zdr",
				providerFamilyId: "example",
				offerScope: "specialized",
				offerLabel: "ZDR",
				dataPolicyVariant: "zdr",
				zeroDataRetention: true,
			}),
		];

		const normal = await routeProviders(providers, {
			endpoint: "responses",
			model: "example/model",
			workspaceId: "team_123",
			testingMode: false,
		});
		expect(normal.ranked.map((entry) => entry.candidate.providerId)).toEqual(["example"]);

		const zdr = await routeProviders(providers, {
			endpoint: "responses",
			model: "example/model",
			workspaceId: "team_123",
			body: { routing: { zdr: true } },
			testingMode: false,
		});
		expect(zdr.ranked.map((entry) => entry.candidate.providerId)).toEqual(["example-zdr"]);
		expect(
			zdr.diagnostics.filterStages
				.find((stage) => stage.stage === "offer_scope_gate")
				?.droppedProviders,
		).toEqual([
			expect.objectContaining({
				providerId: "example",
				reason: "standard_offer_replaced_by_zdr_specialized_offer",
			}),
		]);
	});

	it("admits a specialized ZDR offer for a workspace ZDR policy without a request-level ZDR flag", async () => {
		// With the safety-retention exception on, the gateway doesn't add routing.zdr to the request, so
		// the workspace's ZDR policy reaches routing as workspaceZdrOnly. The ZDR offer stays eligible, a
		// standard sibling gives way to it, and an unrelated safety-retention route is not held to strict ZDR.
		const providers = [
			candidate({ providerId: "example", providerFamilyId: "example", offerScope: "global", dataPolicyVariant: "standard", zeroDataRetention: false }),
			candidate({ providerId: "example-zdr", providerFamilyId: "example", offerScope: "specialized", offerLabel: "ZDR", dataPolicyVariant: "zdr", zeroDataRetention: true }),
			candidate({ providerId: "safety-co", providerFamilyId: "safety-co", offerScope: "global", dataPolicyVariant: "standard", zeroDataRetention: false }),
		];
		const result = await routeProviders(providers, {
			endpoint: "responses",
			model: "example/model",
			workspaceId: "team_123",
			testingMode: false,
			workspaceZdrOnly: true,
		});
		expect(result.ranked.map((entry) => entry.candidate.providerId).sort()).toEqual(["example-zdr", "safety-co"]);
	});

	it("keeps regional offers out of the default routing pool when a global sibling exists", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					providerFamilyId: "openai",
					offerScope: "global",
				}),
				candidate({
					providerId: "openai-eu",
					providerFamilyId: "openai",
					offerScope: "regional",
					offerLabel: "EU",
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-5.5",
				workspaceId: "team_123",
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["openai"]);
		const offerStage = result.diagnostics.filterStages.find(
			(stage) => stage.stage === "offer_scope_gate",
		);
		expect(offerStage?.afterCount).toBe(1);
		expect(offerStage?.droppedProviders[0]?.reason).toBe(
			"regional_offer_requires_explicit_opt_in",
		);
	});

	it("allows explicit opt-in to a regional offer through provider.only", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					providerFamilyId: "openai",
					offerScope: "global",
				}),
				candidate({
					providerId: "openai-eu",
					providerFamilyId: "openai",
					offerScope: "regional",
					offerLabel: "EU",
					executionRegions: ["eu"],
					dataRegions: ["eu"],
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-5.5",
				workspaceId: "team_123",
				body: {
					provider: {
						only: ["openai-eu"],
						required_execution_region: "eu",
					},
				},
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual([
			"openai-eu",
		]);
	});

	it("normalizes provider.only aliases before routing", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "novita",
				}),
				candidate({
					providerId: "openai",
				}),
			],
			{
				endpoint: "responses",
				model: "deepseek/deepseek-r1-turbo",
				workspaceId: "team_123",
				body: {
					provider: {
						only: ["novitaai"],
					},
				},
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["novita"]);
		const onlyStage = result.diagnostics.filterStages.find((stage) => stage.stage === "hints.only");
		expect(onlyStage?.afterCount).toBe(1);
	});

	it("routes priority-tier requests to specialized provider offers", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "minimax",
					providerFamilyId: "minimax",
					offerScope: "global",
				}),
				candidate({
					providerId: "minimax-lightning",
					providerFamilyId: "minimax",
					offerScope: "specialized",
					offerLabel: "priority",
				}),
			],
			{
				endpoint: "responses",
				model: "minimax/minimax-m2.1",
				workspaceId: "team_123",
				body: {
					service_tier: "priority",
				},
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual([
			"minimax-lightning",
		]);
	});

	it("keeps the global offer when its Ultrafast sibling is ineligible", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "example",
					providerFamilyId: "example",
					offerScope: "global",
				}),
				candidate({
					providerId: "example-ultrafast",
					providerFamilyId: "example",
					offerScope: "specialized",
					offerLabel: "ultrafast",
					dataPolicyVariant: "zdr",
					zeroDataRetention: true,
				}),
			],
			{
				endpoint: "responses",
				model: "example/model",
				workspaceId: "team_123",
				body: { service_tier: "ultrafast" },
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["example"]);
		expect(
			result.diagnostics.filterStages.find((stage) => stage.stage === "offer_scope_gate")?.droppedProviders,
		).toEqual([
			expect.objectContaining({
				providerId: "example-ultrafast",
				reason: "zdr_offer_requires_zdr_request",
			}),
		]);
		expect(
			result.diagnostics.filterStages.find((stage) => stage.stage === "service_tier_offer_replacement")?.afterCount,
		).toBe(1);
	});

	it("expands provider.only for priority-tier specialized siblings", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "moonshotai",
					providerFamilyId: "moonshotai",
					offerScope: "global",
				}),
				candidate({
					providerId: "moonshotai-turbo",
					providerFamilyId: "moonshotai",
					offerScope: "specialized",
					offerLabel: "priority",
				}),
			],
			{
				endpoint: "responses",
				model: "moonshotai/kimi-k2",
				workspaceId: "team_123",
				body: {
					service_tier: "priority",
					provider: {
						only: ["moonshotai"],
					},
				},
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual([
			"moonshotai-turbo",
		]);
	});

	it("ranks a provider and model at its upstream limit last without dropping it", async () => {
		providerQuotaPressureMock.mockImplementation((providerId, model) => providerId === "openai" && model === "gpt-4o-mini" ? 1.2 : 0);
		try {
			const candidates = [
				candidate({ providerId: "openai", providerModelSlug: "gpt-4o-mini", pricingCard: textPricingCard(0.000001, 0) }),
				candidate({ providerId: "google-ai-studio", providerModelSlug: "gemini", pricingCard: textPricingCard(0.000004, 0) }),
				candidate({ providerId: "anthropic", providerModelSlug: "claude", pricingCard: textPricingCard(0.000004, 0) }),
			];
			const context = { endpoint: "responses" as const, model: "openai/gpt-4o-mini", workspaceId: "team_123", requestId: "quota", debug: { enabled: true } };
			const result = await routeProviders(candidates, context as any);
			expect(result.ranked.map((entry) => entry.candidate.providerId).at(-1)).toBe("openai");
			expect(result.ranked).toHaveLength(3);
			const saturated = result.ranked.find((entry) => entry.candidate.providerId === "openai")!;
			expect(saturated.scoreTrace.calculation.providerQuotaMultiplier).toBe(1e-6);

			// The limits cover Phaseo's managed credentials; a customer's own key is unaffected.
			const ownKey = { ...candidates[0], byokMeta: [{ id: "key-1", routingMode: "priority" }] };
			const withOwnKey = await routeProviders([ownKey, candidates[1], candidates[2]], context as any);
			expect(withOwnKey.ranked.find((entry) => entry.candidate.providerId === "openai")!
				.scoreTrace.calculation.providerQuotaMultiplier).toBe(1);
		} finally {
			providerQuotaPressureMock.mockReset().mockReturnValue(0);
		}
	});

	it("eases a provider approaching its limit by its headroom multiplier, unless it is saturated", async () => {
		providerQuotaHeadroomMock.mockImplementation((providerId, model) => providerId === "openai" && model === "gpt-4o-mini" ? 0.3 : 1);
		try {
			const candidates = [
				candidate({ providerId: "openai", providerModelSlug: "gpt-4o-mini", pricingCard: textPricingCard(0.000004, 0) }),
				candidate({ providerId: "google-ai-studio", providerModelSlug: "gemini", pricingCard: textPricingCard(0.000004, 0) }),
			];
			const context = { endpoint: "responses" as const, model: "openai/gpt-4o-mini", workspaceId: "team_123", requestId: "headroom" };
			const result = await routeProviders(candidates, context as any);
			const eased = result.ranked.find((entry) => entry.candidate.providerId === "openai")!;
			const other = result.ranked.find((entry) => entry.candidate.providerId === "google-ai-studio")!;
			expect(eased.scoreTrace.calculation.providerQuotaMultiplier).toBe(0.3);
			expect(other.scoreTrace.calculation.providerQuotaMultiplier).toBe(1);
			expect(eased.score).toBeLessThan(other.score);

			// A customer's own key is unaffected.
			const ownKey = { ...candidates[0], byokMeta: [{ id: "key-1", routingMode: "priority" }] };
			const withOwnKey = await routeProviders([ownKey, candidates[1]], context as any);
			expect(withOwnKey.ranked.find((entry) => entry.candidate.providerId === "openai")!
				.scoreTrace.calculation.providerQuotaMultiplier).toBe(1);

			// Saturation takes precedence over the headroom penalty.
			providerQuotaPressureMock.mockImplementation((providerId) => providerId === "openai" ? 1.1 : 0);
			const saturated = await routeProviders(candidates, context as any);
			expect(saturated.ranked.find((entry) => entry.candidate.providerId === "openai")!
				.scoreTrace.calculation.providerQuotaMultiplier).toBe(1e-6);
		} finally {
			providerQuotaHeadroomMock.mockReset().mockReturnValue(1);
			providerQuotaPressureMock.mockReset().mockReturnValue(0);
		}
	});

	it("routes every candidate when all are at their limits, least over first", async () => {
		const overage: Record<string, number> = { openai: 2, "google-ai-studio": 1.1, anthropic: 1.5 };
		providerQuotaPressureMock.mockImplementation((providerId) => overage[providerId] ?? 0);
		readHealthManyMock.mockImplementation((_endpoint: string, _model: string, providerIds: string[]) =>
			Object.fromEntries(providerIds.map((providerId) => [providerId, providerId === "mistral"
				? health(providerId, { breaker: "open", breaker_until_ms: Date.now() + 60_000 })
				: health(providerId)])));
		try {
			const candidates = [
				// The cheapest candidate is the furthest over its limit.
				candidate({ providerId: "openai", providerModelSlug: "gpt-4o-mini", pricingCard: textPricingCard(0.000001, 0) }),
				candidate({ providerId: "google-ai-studio", providerModelSlug: "gemini", pricingCard: textPricingCard(0.000004, 0) }),
				candidate({ providerId: "anthropic", providerModelSlug: "claude", pricingCard: textPricingCard(0.000004, 0) }),
				candidate({ providerId: "mistral", providerModelSlug: "mistral", pricingCard: textPricingCard(0.000004, 0) }),
			];
			for (const requestId of ["quota-1", "quota-2", "quota-3", "quota-4"]) {
				const context = { endpoint: "responses" as const, model: "openai/gpt-4o-mini", workspaceId: "team_123", requestId };
				const result = await routeProviders(candidates, context as any);
				expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["google-ai-studio", "anthropic", "openai", "mistral"]);
			}
		} finally {
			providerQuotaPressureMock.mockReset().mockReturnValue(0);
		}
	});

	it("tries a deranked route only after every healthy provider, however cheap it is", async () => {
		const candidates = [
			candidate({ providerId: "openai", providerModelSlug: "gpt", pricingCard: textPricingCard(0.000004, 0) }),
			// Stored as `degraded` in the catalogue, at the capability and at the route.
			candidate({ providerId: "google-ai-studio", providerModelSlug: "gemini", capabilityStatus: "degraded", pricingCard: textPricingCard(0.0000001, 0) }),
			candidate({ providerId: "anthropic", providerModelSlug: "claude", modelRoutingStatus: "degraded", pricingCard: textPricingCard(0.0000001, 0) }),
			candidate({ providerId: "mistral", providerModelSlug: "mistral", pricingCard: textPricingCard(0.000004, 0) }),
		];
		for (const model of ["openai/gpt-4o-mini", "openai/gpt-4o-mini:fast"]) {
			for (let index = 0; index < 50; index++) {
				const context = { endpoint: "responses" as const, model, workspaceId: "team_123", requestId: `last-resort-${index}` };
				const ids = (await routeProviders(candidates, context as any)).ranked.map((entry) => entry.candidate.providerId);
				expect(new Set(ids.slice(0, 2))).toEqual(new Set(["openai", "mistral"]));
				expect(new Set(ids.slice(2))).toEqual(new Set(["google-ai-studio", "anthropic"]));
			}
		}
	});

	it("orders fallbacks: last resort, then providers at their limit, then open breakers", async () => {
		providerQuotaPressureMock.mockImplementation((providerId) => providerId === "openai" ? 1.5 : 0);
		readHealthManyMock.mockImplementation((_endpoint: string, _model: string, providerIds: string[]) =>
			Object.fromEntries(providerIds.map((providerId) => [providerId, providerId === "anthropic"
				? health(providerId, { breaker: "open", breaker_until_ms: Date.now() + 60_000 })
				: health(providerId)])));
		try {
			const candidates = [
				candidate({ providerId: "openai", providerModelSlug: "gpt", pricingCard: textPricingCard(0.000001, 0) }),
				candidate({ providerId: "google-ai-studio", providerModelSlug: "gemini", providerRoutingStatus: "deranked", pricingCard: textPricingCard(0.000001, 0) }),
				candidate({ providerId: "anthropic", providerModelSlug: "claude", pricingCard: textPricingCard(0.000001, 0) }),
				candidate({ providerId: "mistral", providerModelSlug: "mistral", pricingCard: textPricingCard(0.000004, 0) }),
			];
			for (const requestId of ["tier-1", "tier-2", "tier-3", "tier-4"]) {
				const context = { endpoint: "responses" as const, model: "openai/gpt-4o-mini", workspaceId: "team_123", requestId };
				const result = await routeProviders(candidates, context as any);
				expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["mistral", "google-ai-studio", "openai", "anthropic"]);
			}
		} finally {
			providerQuotaPressureMock.mockReset().mockReturnValue(0);
		}
	});

	it("never promotes a deranked route ahead of the main pool for a recovery probe", async () => {
		readHealthManyMock.mockImplementation((_endpoint: string, _model: string, providerIds: string[]) =>
			Object.fromEntries(providerIds.map((providerId) => [providerId, providerId === "google-ai-studio"
				? health(providerId, { breaker: "half_open", breaker_until_ms: Date.now() - 1_000 })
				: health(providerId)])));
		const probeIds = Array.from({ length: 400 }, (_, index) => `probe-${index}`)
			.filter((requestId) => isRecoveryProbeRequest("team_123", requestId)).slice(0, 5);
		expect(probeIds).toHaveLength(5);
		const route = (status: "active" | "degraded") => Promise.all(probeIds.map(async (requestId) => (await routeProviders([
			candidate({ providerId: "openai", providerModelSlug: "gpt" }),
			candidate({ providerId: "google-ai-studio", providerModelSlug: "gemini", capabilityStatus: status }),
		], { endpoint: "responses", model: "openai/gpt-4o-mini", workspaceId: "team_123", requestId } as any)).ranked[0].candidate.providerId));
		// The same probe requests do promote the recovering route when it is not deranked.
		expect(new Set(await route("active"))).toEqual(new Set(["google-ai-studio"]));
		expect(new Set(await route("degraded"))).toEqual(new Set(["openai"]));
	});

	it("keeps a deranked route reachable when it is the only one requested", async () => {
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", providerRoutingStatus: "active" }),
				candidate({ providerId: "google-ai-studio", providerRoutingStatus: "degraded" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { provider: { only: ["google-ai-studio"] } },
				testingMode: false,
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["google-ai-studio"]);
	});

	it("honors provider.sort=price from the request body", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 250,
				lat_ewma_300s: 250,
				tp_ewma_60s: 14,
			}),
			anthropic: health("anthropic", {
				lat_ewma_60s: 1200,
				lat_ewma_300s: 1200,
				tp_ewma_60s: 4,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					pricingCard: textPricingCard(0.00004, 0.00002),
				}),
				candidate({
					providerId: "anthropic",
					pricingCard: textPricingCard(0.00001, 0.000005),
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { provider: { sort: "price" } },
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)[0]).toBe("anthropic");
		expect(result.diagnostics.routingMode).toBe("price");
	});

	it("keeps shared meter costs aligned with candidates after price sorting", async () => {
		const cheap = textPricingCard(0.00001, 0.0001);
		cheap.rules[1].meter = "output_text_tokens";
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", pricingCard: textPricingCard(0.00004, 0) }),
				candidate({ providerId: "anthropic", pricingCard: cheap }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { provider: { sort: "price" } },
			},
		);

		expect(result.ranked.map(({ candidate, scoreTrace }) => [
			candidate.providerId, scoreTrace.inputs.priceMeters, scoreTrace.inputs.comparablePrice,
		])).toEqual([
			["anthropic", ["input_text_tokens"], 0.00001],
			["openai", ["input_text_tokens"], 0.00004],
		]);
	});

	it("keeps price dominant over latency and throughput in default routing on v8", async () => {
		routingAlgorithmSetting = "v8";
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 250,
				lat_ewma_300s: 250,
				tp_ewma_60s: 20,
			}),
			anthropic: health("anthropic", {
				lat_ewma_60s: 900,
				lat_ewma_300s: 900,
				tp_ewma_60s: 3,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					pricingCard: textPricingCard(0.00004, 0.00002),
				}),
				candidate({
					providerId: "anthropic",
					pricingCard: textPricingCard(0.00001, 0.000005),
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { routing: { mode: "balanced" } },
				testingMode: false,
			},
		);

		routingAlgorithmSetting = undefined;
		const cheap = result.ranked.find(entry => entry.candidate.providerId === "anthropic")!;
		const expensive = result.ranked.find(entry => entry.candidate.providerId === "openai")!;
		expect(cheap.score / expensive.score).toBeGreaterThan(13);
		expect(result.diagnostics.routingMode).toBe("balanced");
		expect(result.diagnostics.rankedProviders[0]?.scoreFactors.priceScore).toBeGreaterThan(0);
		expect(result.diagnostics.rankedProviders[0]?.scoreFactors.reliabilitySample).toEqual(expect.any(Number));
		expect(result.diagnostics.algorithm).toEqual(expect.objectContaining({
            version: "provider-score-v8",
			selectionMethod: "weighted_order",
			seed: expect.any(Number),
			poolBounds: expect.objectContaining({
				comparablePriceMin: expect.any(Number),
				comparablePriceMax: expect.any(Number),
			}),
		}));
		expect(result.ranked[0]?.scoreTrace).toEqual(expect.objectContaining({
			inputs: expect.objectContaining({
				comparablePrice: expect.any(Number),
				priceMeters: expect.arrayContaining(["input_text_tokens"]),
			}),
			calculation: expect.objectContaining({
				formula: "price_weighted_performance",
				finalScore: expect.any(Number),
			}),
			contributions: expect.objectContaining({
				latency: expect.any(Number),
				throughput: expect.any(Number),
				price: expect.any(Number),
			}),
		}));
	});

	it("prices waiting in default routing, so a much faster provider can outrank a cheaper one", async () => {
		readHealthManyMock.mockImplementation(() => ({
			fast: health("fast", { lat_ewma_60s: 250, lat_ewma_300s: 250, tp_ewma_60s: 20 }),
			slow: health("slow", { lat_ewma_60s: 900, lat_ewma_300s: 900, tp_ewma_60s: 3 }),
		}));

		const result = await routeProviders(
			[
				candidate({ providerId: "fast", pricingCard: textPricingCard(0.00004, 0.00002) }),
				candidate({ providerId: "slow", pricingCard: textPricingCard(0.00001, 0.000005) }),
			],
			{ endpoint: "responses", model: "openai/gpt-4o-mini", workspaceId: "team_123", body: {}, testingMode: false },
		);

		const fast = result.ranked.find(entry => entry.candidate.providerId === "fast")!;
		const slow = result.ranked.find(entry => entry.candidate.providerId === "slow")!;
		expect(fast.score).toBeGreaterThan(slow.score);
		expect(result.diagnostics.algorithm.version).toBe("routing-cost-v9");
		expect(fast.scoreTrace.calculation.formula).toBe("routing_cost");
		expect(fast.scoreTrace.routingCost).toEqual(expect.objectContaining({
			promptTokens: 4000,
			outputTokens: 500,
			effectivePrice: expect.any(Number),
			waitSeconds: expect.any(Number),
			successProbability: 1,
			shareWeight: 1,
		}));
	});

	it("penalises provider errors more than rate limits at the same failure rate", async () => {
		const evidence = { err_ewma_10s: 0.05, err_ewma_60s: 0.05, rec_tot_ew_10s: 20, rec_ok_ew_10s: 19, rec_tot_ew_60s: 60, rate_60s: 1 };
		readHealthManyMock.mockImplementation(() => ({
			limited: { ...health("limited"), ...evidence, rec_rate_limited_ew_10s: 1 },
			erroring: { ...health("erroring"), ...evidence, rec_rate_limited_ew_10s: 0 },
		}));
		const result = await routeProviders(
			[
				candidate({ providerId: "limited", pricingCard: textPricingCard(0.00001, 0.000005) }),
				candidate({ providerId: "erroring", pricingCard: textPricingCard(0.00001, 0.000005) }),
			],
			{ endpoint: "responses", model: "m", workspaceId: "t", body: {} },
		);
		const limited = result.ranked.find(entry => entry.candidate.providerId === "limited")!;
		const erroring = result.ranked.find(entry => entry.candidate.providerId === "erroring")!;
		expect(limited.scoreTrace.routingCost!.rateLimitedShare).toBeGreaterThan(0);
		expect(erroring.scoreTrace.routingCost!.providerErrorRate).toBeGreaterThan(0);
		expect(limited.score).toBeGreaterThan(erroring.score);
	});

	it("compares the same eligible pool and seed without affecting the live order or reading health twice", async () => {
		const log = vi.spyOn(console, "info").mockImplementation(() => {});
		const pool = ["a", "b"].map(providerId => candidate({ providerId, pricingCard: textPricingCard(0.00001, 0.000005) }));
		readHealthManyMock.mockImplementation(() => ({
			a: { ...health("a", { tp_ewma_60s: 100 }), last_success_ms: Date.now(),
				tpsWeight: 10, fastTps: 4, fastTpsWeight: 8, longTps: { value: 100, weight: 100 } },
			b: health("b", { tp_ewma_60s: 70 }),
		}));
		try {
			let changed = 0;
			for (let n = 0; n < 24; n++) {
				const context = { endpoint: "responses" as const, model: "m", workspaceId: "private", requestId: "req-" + n, body: { input: "sensitive" } };
				routingAlgorithmSetting = "v9";
				const baseline = await routeProviders(pool, context);
				routingAlgorithmSetting = "v11";
				const expected = await routeProviders(pool, context);
				routingAlgorithmSetting = "v9-shadow-v11";
				log.mockClear();
				readHealthManyMock.mockClear();
				const result = await routeProviders(pool, context);
				expect(readHealthManyMock).toHaveBeenCalledTimes(1);
				expect(result.diagnostics.algorithm).toEqual(baseline.diagnostics.algorithm);
				expect(result.ranked.map(r => [r.candidate.providerId, r.score])).toEqual(baseline.ranked.map(r => [r.candidate.providerId, r.score]));
				const provider = baseline.ranked[0].candidate.providerId;
				const shadowProvider = expected.ranked[0].candidate.providerId;
				if (provider !== shadowProvider) changed++;
				expect(log).toHaveBeenCalledWith("[gateway] routing shadow", expect.objectContaining({ provider, shadowProvider, changed: provider !== shadowProvider }));
				expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|sensitive|req-/);
			}
			expect(changed).toBeGreaterThan(0);
			log.mockClear();
			await routeProviders(pool, { endpoint: "responses", model: "m", workspaceId: "t", body: { provider: { order: ["b"] } } });
			expect(log).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
			routingAlgorithmSetting = undefined;
		}
	});

	it("exposes v11 cost estimates while keeping raw provider observations intact", async () => {
		routingAlgorithmSetting = "v11";
		try {
			readHealthManyMock.mockImplementation(() => ({
				a: { ...health("a", { tp_ewma_60s: 100 }), last_success_ms: Date.now(),
					tpsWeight: 10, fastTps: 20, fastTpsWeight: 6, longTps: { value: 100, weight: 100 } },
				b: health("b", { tp_ewma_60s: 70 }),
			}));
			const pool = ["a", "b"].map(providerId => candidate({ providerId, pricingCard: textPricingCard(0.00001, 0.000005) }));
			const ctx = { endpoint: "responses" as const, model: "m", workspaceId: "t", body: {} };
			const result = await routeProviders(pool, ctx);
			const a = result.ranked.find(r => r.candidate.providerId === "a")!;
			expect(result.diagnostics.algorithm.version).toBe("routing-cost-v11");
			expect(a.health.tp_ewma_60s).toBe(100);
			expect(a.scoreTrace.routingCost?.throughputTps).toBeCloseTo(28);
			const ordered = await routeProviders(pool, { ...ctx, body: { provider: { order: ["a"] } } });
			expect(ordered.diagnostics.algorithm.version).toBe("provider-score-v8");
			expect(ordered.ranked[0].candidate.providerId).toBe("a");
		} finally {
			routingAlgorithmSetting = undefined;
		}
	});

	it("keeps explicit sorts and non-text endpoints off the routing cost", async () => {
		const pool = [
			candidate({ providerId: "a", pricingCard: textPricingCard(0.00001, 0.000005) }),
			candidate({ providerId: "b", pricingCard: textPricingCard(0.00002, 0.00001) }),
		];
		const sorted = await routeProviders(pool, {
			endpoint: "responses", model: "m", workspaceId: "t", body: { provider: { sort: "latency" } },
		});
		const embeddings = await routeProviders(pool, { endpoint: "embeddings", model: "m", workspaceId: "t", body: {} });
		const ordered = await routeProviders(pool, {
			endpoint: "responses", model: "m", workspaceId: "t", body: { provider: { order: ["b"] } },
		});
		expect(sorted.diagnostics.algorithm.version).toBe("provider-score-v8");
		expect(ordered.diagnostics.algorithm.version).toBe("provider-score-v8");
		expect(ordered.ranked[1].scoreTrace.routingCost).toBeUndefined();
		expect(embeddings.diagnostics.algorithm.version).toBe("provider-score-v8");
		expect(embeddings.ranked[0].scoreTrace.routingCost).toBeUndefined();
	});

	it("shares equal-price traffic across twenty providers with only a small performance preference", async () => {
        const pool = Array.from({ length: 20 }, (_, i) => candidate({ providerId: `provider-${i}`, pricingCard: textPricingCard(0.00001, 0.000005) }));
        readHealthManyMock.mockImplementation(() => Object.fromEntries(pool.map((p, i) => [p.providerId, health(p.providerId, { tp_ewma_60s: i === 0 ? 110 : 100, lat_ewma_60s: 200 })])));
        const counts = Array<number>(20).fill(0);
        for (let i = 0; i < 10_000; i++) {
            const result = await routeProviders(pool, { endpoint: "responses", model: "m", workspaceId: "test", requestId: `distribution-${i}`, body: {} });
            counts[Number(result.ranked[0].candidate.providerId.split("-")[1])]++;
            if (i === 0) {
                const fast = result.ranked.find(p => p.candidate.providerId === "provider-0")!;
                const normal = result.ranked.find(p => p.candidate.providerId === "provider-1")!;
                expect(fast.score).toBeGreaterThan(normal.score);
                expect(fast.score / normal.score).toBeLessThan(1.05);
            }
        }
        for (const count of counts) { expect(count).toBeGreaterThan(400); expect(count).toBeLessThan(600); }
    });

	it("prefers a more reliable provider when the cheapest provider is repeatedly failing", async () => {
		readHealthManyMock.mockImplementation(() => ({
			cheap: health("cheap", {
				err_ewma_10s: 0.95,
				err_ewma_60s: 0.95,
				err_ewma_300s: 0.9,
				rate_10s: 1,
				rate_60s: 1,
			}),
			reliable: health("reliable", {
				err_ewma_10s: 0.01,
				err_ewma_60s: 0.01,
				err_ewma_300s: 0.01,
				rate_10s: 1,
				rate_60s: 1,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({ providerId: "cheap", pricingCard: textPricingCard(0.00001, 0.000005) }),
				candidate({ providerId: "reliable", pricingCard: textPricingCard(0.00002, 0.00001) }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				requestId: "reliability-test",
				testingMode: false,
			},
		);

		expect(result.ranked[0]?.candidate.providerId).toBe("reliable");
		expect(result.ranked).toHaveLength(2);
	});

	it("continues to explore an uncertain cheap provider without always selecting it", async () => {
		readHealthManyMock.mockImplementation(() => ({
			unseen: health("unseen"),
			stable: health("stable", {
				err_ewma_10s: 0.02,
				err_ewma_60s: 0.02,
				err_ewma_300s: 0.02,
				rate_10s: 1,
				rate_60s: 1,
			}),
		}));

		const firstProviders = new Set<string>();
		for (let index = 0; index < 80; index += 1) {
			const result = await routeProviders(
				[
					candidate({ providerId: "unseen", pricingCard: textPricingCard(0.00001, 0.000005) }),
					candidate({ providerId: "stable", pricingCard: textPricingCard(0.000012, 0.000006) }),
				],
				{
					endpoint: "responses",
					model: "openai/gpt-4o-mini",
					workspaceId: "team_123",
					requestId: `exploration-${index}`,
					testingMode: false,
				},
			);
			firstProviders.add(result.ranked[0]?.candidate.providerId ?? "");
		}

		expect(firstProviders).toEqual(new Set(["unseen", "stable"]));
	});

	it("does not use isolate-local load to change the routing order", async () => {
		const run = async (firstLoad: number, secondLoad: number) => {
			readHealthManyMock.mockImplementation(() => ({
				first: health("first", { current_load: firstLoad }),
				second: health("second", { current_load: secondLoad }),
			}));
			return routeProviders(
				[
					candidate({ providerId: "first", pricingCard: textPricingCard(0.00001, 0.000005) }),
					candidate({ providerId: "second", pricingCard: textPricingCard(0.00001, 0.000005) }),
				],
				{
					endpoint: "responses",
					model: "openai/gpt-4o-mini",
					workspaceId: "team_123",
					requestId: "same-request",
					testingMode: false,
				},
			);
		};

		const loadedFirst = await run(1, 0);
		const loadedSecond = await run(0, 1);
		expect(loadedFirst.ranked.map((entry) => entry.candidate.providerId)).toEqual(
			loadedSecond.ranked.map((entry) => entry.candidate.providerId),
		);
	});

	it("honors provider.sort=latency from the request body", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 220,
				lat_ewma_300s: 220,
				tp_ewma_60s: 6,
			}),
			anthropic: health("anthropic", {
				lat_ewma_60s: 950,
				lat_ewma_300s: 950,
				tp_ewma_60s: 12,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { provider: { sort: "latency" } },
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)[0]).toBe("openai");
		expect(result.diagnostics.routingMode).toBe("latency");
	});

	it("honors provider.sort=throughput from the request body", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 600,
				lat_ewma_300s: 600,
				tp_ewma_60s: 4,
			}),
			anthropic: health("anthropic", {
				lat_ewma_60s: 600,
				lat_ewma_300s: 600,
				tp_ewma_60s: 18,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { provider: { sort: "throughput" } },
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)[0]).toBe("anthropic");
		expect(result.diagnostics.routingMode).toBe("throughput");
	});

	it("honors the first-class routing.mode object", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 180,
				lat_ewma_300s: 180,
			}),
			anthropic: health("anthropic", {
				lat_ewma_60s: 900,
				lat_ewma_300s: 900,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: { routing: { mode: "latency" } },
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)[0]).toBe("openai");
		expect(result.diagnostics.requestedRouting.requestedMode).toBe("latency");
	});

	it("treats :cheap as the single price-first alias", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 120,
				lat_ewma_300s: 120,
				tp_ewma_60s: 10,
			}),
			anthropic: health("anthropic", {
				lat_ewma_60s: 900,
				lat_ewma_300s: 900,
				tp_ewma_60s: 2,
			}),
		}));

		const cheapResult = await routeProviders(
			[
				candidate({
					providerId: "openai",
					pricingCard: textPricingCard(0.00004, 0.00002),
				}),
				candidate({
					providerId: "anthropic",
					pricingCard: textPricingCard(0.00001, 0.000005),
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini:cheap",
				workspaceId: "team_123",
				testingMode: false,
			},
		);

		expect(cheapResult.ranked[0]?.candidate.providerId).toBe("anthropic");
		expect(cheapResult.diagnostics.routingMode).toBe("price");
	});

	it.each([
		[":nitro", "throughput"],
		[":cheap", "price"],
		[":fast", "latency"],
	] as const)(
		"gives %s precedence over conflicting request and workspace routing modes",
		async (suffix, expectedMode) => {
			const result = await routeProviders(
				[
					candidate({ providerId: "openai" }),
					candidate({ providerId: "anthropic" }),
				],
				{
					endpoint: "responses",
					model: `openai/gpt-4o-mini${suffix}`,
					workspaceId: "team_123",
					body: { routing: { mode: "balanced" }, provider: { sort: "price" } },
					routingMode: "latency",
					testingMode: false,
				},
			);

			expect(result.diagnostics.routingMode).toBe(expectedMode);
		},
	);

	it("filters providers by first-class routing max_price ceilings", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					pricingCard: textPricingCard(0.00004, 0.00002),
				}),
				candidate({
					providerId: "anthropic",
					pricingCard: textPricingCard(0.00001, 0.000005),
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: {
					routing: {
						max_price: {
							prompt: 20,
						},
					},
				},
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["anthropic"]);
		expect(
			result.diagnostics.filterStages.find((stage) => stage.stage === "pricing_cap_gate")?.afterCount,
		).toBe(1);
	});

	it("maps routing.zdr to zero-data-retention enforcement", async () => {
		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					zeroDataRetention: true,
				}),
				candidate({
					providerId: "anthropic",
					zeroDataRetention: false,
				}),
				candidate({
					providerId: "mistral",
					zeroDataRetention: false,
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				body: {
					routing: {
						zdr: true,
					},
				},
				testingMode: false,
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["openai"]);
		expect(result.diagnostics.requestedRouting.requireZeroDataRetention).toBe(true);
	});

	it("prioritizes hinted provider when sticky cache metadata exists", async () => {
		resolveStickyRoutingContextMock.mockResolvedValue({
			key: "context:abc",
			source: "context_hash",
		});
		readStickyRoutingMock.mockReturnValue({
			providerId: "anthropic",
			cachedReadTokens: 2000,
			contextKey: "context:abc",
			source: "context_hash",
			createdAt: new Date().toISOString(),
		});

		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini:fast",
				workspaceId: "team_123",
				body: { input: "hello world" },
				testingMode: false,
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)[0]).toBe("anthropic");
		expect(result.diagnostics.stickyRouting.hintedProvider).toBe("anthropic");
		expect(result.diagnostics.stickyRouting.applied).toBe(true);
	});

	it("skips sticky cache boost when cached reads are not cheaper than input pricing", async () => {
		resolveStickyRoutingContextMock.mockResolvedValue({
			key: "context:priced",
			source: "context_hash",
		});
		readStickyRoutingMock.mockReturnValue({
			providerId: "anthropic",
			cachedReadTokens: 2000,
			contextKey: "context:priced",
			source: "context_hash",
			createdAt: new Date().toISOString(),
		});
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", { lat_ewma_10s: 400, lat_ewma_60s: 400, lat_ewma_300s: 400 }),
			anthropic: health("anthropic", { lat_ewma_10s: 1200, lat_ewma_60s: 1200, lat_ewma_300s: 1200 }),
		}));

		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					pricingCard: textPricingCard(0.00001, 0.000005),
				}),
				candidate({
					providerId: "anthropic",
					pricingCard: textPricingCard(0.00001, 0.00002),
				}),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini:fast",
				workspaceId: "team_123",
				body: { input: "hello world" },
				testingMode: false,
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)[0]).toBe("openai");
		expect(result.diagnostics.stickyRouting.hintedProvider).toBe("anthropic");
		expect(result.diagnostics.stickyRouting.applied).toBe(false);
	});

	it("allows disabling cache-aware routing", async () => {
		resolveStickyRoutingContextMock.mockResolvedValue({
			key: "context:abc",
			source: "context_hash",
		});
		readStickyRoutingMock.mockReturnValue({
			providerId: "anthropic",
			cachedReadTokens: 2000,
			contextKey: "context:abc",
			source: "context_hash",
			createdAt: new Date().toISOString(),
		});

		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini:fast",
				workspaceId: "team_123",
				cacheAwareRouting: false,
				testingMode: false,
			}
		);

		expect(resolveStickyRoutingContextMock).not.toHaveBeenCalled();
		expect(readStickyRoutingMock).not.toHaveBeenCalled();
		expect(result.diagnostics.stickyRouting.enabled).toBe(false);
		expect(result.diagnostics.stickyRouting.applied).toBe(false);
	});

	it("captures considered providers and ranked score diagnostics", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 300,
				lat_ewma_300s: 350,
				tp_ewma_60s: 12,
			}),
			anthropic: health("anthropic", {
				lat_ewma_60s: 800,
				lat_ewma_300s: 900,
				tp_ewma_60s: 6,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini:fast",
				workspaceId: "team_123",
				testingMode: false,
			},
		);

		expect(result.diagnostics.consideredProviders).toEqual([
			expect.objectContaining({
				providerId: "openai",
				providerStatus: "active",
			}),
			expect.objectContaining({
				providerId: "anthropic",
				providerStatus: "active",
			}),
		]);
		expect(result.diagnostics.rankedProviders[0]).toEqual(
			expect.objectContaining({
				providerId: expect.any(String),
				score: expect.any(Number),
				scoreFactors: expect.objectContaining({
					successRate: expect.any(Number),
					latencyScore: expect.any(Number),
					throughputScore: expect.any(Number),
					priceScore: expect.any(Number),
					tokenAffinity: expect.any(Number),
					cacheBoostMultiplier: expect.any(Number),
				}),
			}),
		);
	});

	it("keeps multiple free-model variants from the same provider routable", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				lat_ewma_60s: 320,
				lat_ewma_300s: 350,
				tp_ewma_60s: 10,
			}),
			"google-ai-studio": health("google-ai-studio", {
				lat_ewma_60s: 500,
				lat_ewma_300s: 550,
				tp_ewma_60s: 8,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({
					providerId: "openai",
					apiModelId: "openai/gpt-free-a",
					providerModelSlug: "gpt-free-a",
				}),
				candidate({
					providerId: "openai",
					apiModelId: "openai/gpt-free-b",
					providerModelSlug: "gpt-free-b",
				}),
				candidate({
					providerId: "google-ai-studio",
					apiModelId: "google/gemini-free",
					providerModelSlug: "gemini-free",
				}),
			],
			{
				endpoint: "responses",
				model: "phaseo/free",
				workspaceId: "team_123",
				testingMode: false,
			},
		);

		expect(result.ranked).toHaveLength(3);
		expect(
			result.diagnostics.consideredProviders.filter(
				(provider) => provider.providerId === "openai",
			),
		).toHaveLength(2);
		expect(result.diagnostics.rankedProviders).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					providerId: "openai",
					apiModelId: "openai/gpt-free-a",
					providerModelSlug: "gpt-free-a",
				}),
				expect.objectContaining({
					providerId: "openai",
					apiModelId: "openai/gpt-free-b",
					providerModelSlug: "gpt-free-b",
				}),
				expect.objectContaining({
					providerId: "google-ai-studio",
					apiModelId: "google/gemini-free",
					providerModelSlug: "gemini-free",
				}),
			]),
		);
	});

	it("keeps open-breaker providers reachable as tail fallbacks", async () => {
		readHealthManyMock.mockImplementation(() => ({
			openai: health("openai", {
				breaker: "open",
				breaker_until_ms: Date.now() + 60_000,
			}),
			anthropic: health("anthropic", {
				breaker: "closed",
				breaker_until_ms: 0,
			}),
		}));

		const result = await routeProviders(
			[
				candidate({ providerId: "openai" }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini:fast",
				workspaceId: "team_123",
				testingMode: false,
			}
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["anthropic", "openai"]);
		const breakerStage = result.diagnostics.filterStages.find((stage) => stage.stage === "health_breaker");
		expect(breakerStage?.beforeCount).toBe(2);
		expect(breakerStage?.afterCount).toBe(2);
		expect(breakerStage?.droppedProviders).toEqual([
			{
				providerId: "openai",
				apiModelId: null,
				providerModelSlug: null,
				reason: "breaker_open_deranked",
			},
		]);
	});

	it("filters unavailable routes while retaining an eligible fallback", async () => {
		const policy = {
			mode: "allowlist" as const,
			countries: ["US"],
			countrySource: "request_origin" as const,
			unknownCountry: "deny" as const,
		};
		const result = await routeProviders(
			[
				candidate({ providerId: "openai", availabilityPolicy: policy }),
				candidate({ providerId: "anthropic" }),
			],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				requestCountry: "CN",
			},
		);

		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["anthropic"]);
		expect(result.diagnostics.filterStages.find(
			(stage) => stage.stage === "geographic_availability_gate",
		)?.droppedProviders).toEqual([
			expect.objectContaining({ providerId: "openai", reason: "request_country_not_allowed" }),
		]);
	});

	it("does not let provider.only bypass geographic availability", async () => {
		const result = await routeProviders(
			[candidate({
				providerId: "openai",
				availabilityPolicy: {
					mode: "blocklist",
					countries: ["CN"],
					countrySource: "request_origin",
					unknownCountry: "deny",
				},
			})],
			{
				endpoint: "responses",
				model: "openai/gpt-4o-mini",
				workspaceId: "team_123",
				requestCountry: "CN",
				body: { provider: { only: ["openai"] } },
			},
		);

		expect(result.ranked).toEqual([]);
		expect(result.diagnostics.filterStages.find(
			(stage) => stage.stage === "geographic_availability_gate",
		)?.afterCount).toBe(0);
	});
});

describe("routeProviders JSON output evidence", () => {
	beforeEach(() => {
		readHealthManyMock.mockReset();
		readStickyRoutingMock.mockReset();
		resolveStickyRoutingContextMock.mockReset();
		readHealthManyMock.mockImplementation((_endpoint: string, _model: string, providerIds: string[]) =>
			Object.fromEntries(providerIds.map((providerId) => [providerId, health(providerId)]))
		);
		resolveStickyRoutingContextMock.mockResolvedValue(null);
		readStickyRoutingMock.mockReturnValue(null);
	});

	// Novita's route declares a param list without response_format (it rejects JSON mode) and
	// is the cheapest; SiliconFlow's declares nothing; Together's lists response_format.
	const routes = () => [
		{ ...candidate({ providerId: "novita", pricingCard: textPricingCard(0.0000001, 0) }), capabilityParams: { max_tokens: {}, temperature: {}, tools: {} } },
		{ ...candidate({ providerId: "siliconflow", pricingCard: textPricingCard(0.000001, 0) }), capabilityParams: {} },
		{ ...candidate({ providerId: "together", pricingCard: textPricingCard(0.00001, 0) }), capabilityParams: { max_tokens: {}, response_format: {} } },
	];
	const route = (body: Record<string, unknown>, requestId: string) => routeProviders(routes(), {
		endpoint: "chat.completions",
		model: "inclusionai/ling-3.0-flash",
		workspaceId: "team_123",
		requestId,
		body,
	} as any);

	it("tries routes that list response_format first and keeps the rest as failover", async () => {
		for (const requestId of ["json-1", "json-2", "json-3", "json-4", "json-5"]) {
			for (const type of ["json_schema", "json_object"]) {
				const result = await route({ response_format: { type, json_schema: { name: "x", schema: {} } } }, requestId);
				expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["together", "siliconflow", "novita"]);
				expect(result.diagnostics.filterStages.find((stage) => stage.stage === "json_output_evidence")?.droppedProviders)
					.toEqual([
						expect.objectContaining({ providerId: "novita", reason: "json_output_unlisted_deranked" }),
						expect.objectContaining({ providerId: "siliconflow", reason: "json_output_unlisted_deranked" }),
					]);
			}
		}
	});

	it("puts a route with no param list ahead of one whose list leaves the format out", async () => {
		const withoutExplicit = () => routes().filter((entry) => entry.providerId !== "together");
		for (const requestId of ["json-6", "json-7", "json-8"]) {
			const result = await routeProviders(withoutExplicit(), {
				endpoint: "responses",
				model: "inclusionai/ling-3.0-flash",
				workspaceId: "team_123",
				requestId,
				body: { text: { format: { type: "json_schema", name: "x", schema: {} } } },
			} as any);
			expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["siliconflow", "novita"]);
		}
	});

	it("treats a declared value list without the requested mode as not listing it", async () => {
		const candidates = [
			{ ...candidate({ providerId: "tensorix", pricingCard: textPricingCard(0.0000001, 0) }), capabilityParams: { max_tokens: {}, response_format: { supported_values: ["json_object"] } } },
			{ ...candidate({ providerId: "together", pricingCard: textPricingCard(0.00001, 0) }), capabilityParams: { max_tokens: {}, structured_outputs: {} } },
		];
		const result = await routeProviders(candidates as any, {
			endpoint: "chat.completions",
			model: "deepseek/deepseek-v4-flash",
			workspaceId: "team_123",
			requestId: "json-9",
			body: { response_format: { type: "json_schema", json_schema: { name: "x", schema: {} } } },
		} as any);
		expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["together", "tensorix"]);
	});

	it("keeps a deranked route that lists the format behind healthy routes that do not", async () => {
		const candidates = [
			...routes().filter((entry) => entry.providerId !== "together"),
			{ ...candidate({ providerId: "together", providerRoutingStatus: "deranked", pricingCard: textPricingCard(0.00001, 0) }), capabilityParams: { max_tokens: {}, response_format: {} } },
		];
		for (const requestId of ["json-10", "json-11", "json-12", "json-13", "json-14"]) {
			for (const strict of [false, true]) {
				const result = await routeProviders(candidates as any, {
					endpoint: "chat.completions",
					model: strict ? "inclusionai/ling-3.0-flash:fast" : "inclusionai/ling-3.0-flash",
					workspaceId: "team_123",
					requestId,
					body: { response_format: { type: "json_schema", json_schema: { name: "x", schema: {} } } },
				} as any);
				expect(result.ranked.map((entry) => entry.candidate.providerId)).toEqual(["siliconflow", "novita", "together"]);
			}
		}
	});

	it("leaves the order alone for requests without a JSON output mode", async () => {
		for (const requestId of ["text-1", "text-2", "text-3"]) {
			const plain = await route({}, requestId);
			const textFormat = await route({ response_format: { type: "text" } }, requestId);
			expect(textFormat.ranked.map((entry) => entry.candidate.providerId))
				.toEqual(plain.ranked.map((entry) => entry.candidate.providerId));
			expect(plain.diagnostics.filterStages.some((stage) => stage.stage === "json_output_evidence")).toBe(false);
		}
		// The cheapest route still wins plain traffic some of the time.
		const firsts = new Set<string>();
		for (let i = 0; i < 40; i++) firsts.add((await route({}, `text-spread-${i}`)).ranked[0].candidate.providerId);
		expect(firsts.has("novita")).toBe(true);
	});
});
