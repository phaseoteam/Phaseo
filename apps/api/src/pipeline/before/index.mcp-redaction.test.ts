// Purpose: MCP server credentials never reach the before stage's observability snapshot.
// Why: The snapshot (requestPayload) is what before-stage errors report and store; requests
//      can carry an MCP server's authorization_token, headers or a keyed URL.
// How: Run beforeRequest with the same stubbed guards as index.zero-data-retention.test.ts.


import { beforeEach, describe, expect, it, vi } from "vitest";

const guardAuthMock = vi.fn();
const guardJsonMock = vi.fn();
const guardZodMock = vi.fn();
const guardModelMock = vi.fn();
const guardContextMock = vi.fn();
const makeMetaMock = vi.fn();
const validateCapabilitiesMock = vi.fn();
const fetchWorkspacePolicyMock = vi.fn();
const applyWorkspacePolicyMock = vi.fn();

vi.mock("@core/schemas", () => ({
	schemaFor: vi.fn(() => null),
}));

vi.mock("@/runtime/env", () => ({
	getBindings: () => ({ ENV: "test" }),
}));

vi.mock("./guards", () => ({
	guardAuth: (...args: any[]) => guardAuthMock(...args),
	guardJson: (...args: any[]) => guardJsonMock(...args),
	guardZod: (...args: any[]) => guardZodMock(...args),
	guardModel: (...args: any[]) => guardModelMock(...args),
	guardContext: (...args: any[]) => guardContextMock(...args),
	makeMeta: (...args: any[]) => makeMetaMock(...args),
	normalizeReturnFlag: (value: unknown) => value === true || value === "true" || value === "1",
}));

vi.mock("./capabilityValidation", () => ({
	validateCapabilities: (...args: any[]) => validateCapabilitiesMock(...args),
}));

vi.mock("./testingMode", () => ({
	isTestingModeRequested: () => false,
	resolveTestingMode: async () => ({ enabled: false, reason: "not_requested" }),
	resolvePerfGatewayAccess: () => ({ allowed: true, perfEnvironment: false }),
	isPerfGatewayEndpointAllowed: () => true,
}));

vi.mock("@/executors", () => ({
	EXECUTORS_BY_PROVIDER: { openai: {} },
	isProviderCapabilityEnabled: () => true,
	normalizeCapability: (value: string) => value,
}));

vi.mock("@/lib/config/capabilityToEndpoints", () => ({
	resolveCapabilityFromEndpoint: () => "text.generate",
}));

vi.mock("./workspacePolicy", () => ({
	fetchWorkspacePolicy: (...args: any[]) => fetchWorkspacePolicyMock(...args),
	applyWorkspacePolicy: (...args: any[]) => applyWorkspacePolicyMock(...args),
}));

vi.mock("./promptInjection", () => ({
	applyPromptInjectionGuardrails: (args: any) => ({ ok: true, body: args.body, rawBody: args.rawBody, enforcement: null }),
}));

vi.mock("./sensitiveInfo", () => ({
	applySensitiveInfoGuardrails: (args: any) => ({ ok: true, body: args.body, rawBody: args.rawBody, enforcement: args.existingEnforcement ?? null }),
}));

import { beforeRequest, type BeforeRequestObservabilitySnapshot } from "./index";
import { Timer } from "../telemetry/timer";

const provider = {
	providerId: "openai",
	providerStatus: "active",
	providerRoutingStatus: "active",
	modelRoutingStatus: "active",
	capabilityStatus: "active",
	adapter: { name: "openai", supports: () => true, execute: async () => new Response("{}") },
	baseWeight: 1,
	byokMeta: [],
	pricingCard: {
		provider: "openai",
		model: "openai/gpt-4.1-mini",
		endpoint: "text.generate",
		effective_from: null,
		effective_to: null,
		currency: "USD",
		version: null,
		rules: [{ pricing_plan: "standard", meter: "requests", unit: "request", unit_size: 1, price_per_unit: "0.01", currency: "USD", match: [], priority: 100 }],
	},
	providerModelSlug: null,
	inputModalities: ["text"],
	outputModalities: ["text"],
	capabilityParams: {},
	maxInputTokens: null,
	maxOutputTokens: null,
};

function useRequest(rawBody: Record<string, unknown>, options: { preset?: unknown; guardrailZdr?: boolean } = {}) {
	guardJsonMock.mockResolvedValue({ ok: true, value: rawBody });
	guardZodMock.mockImplementation((_schema: unknown, body: unknown) => ({ ok: true, value: body }));
	guardModelMock.mockImplementation((body: any) => ({ ok: true, value: { body, model: body.model, stream: false } }));
	guardContextMock.mockResolvedValue({
		ok: true,
		value: {
			context: {
				pricing: { openai: provider.pricingCard },
				key: { ok: true, reason: null, resetAt: null },
				keyLimit: { ok: true, reason: null, resetAt: null },
				credit: { ok: true, reason: null, resetAt: null },
				teamSettings: { billingMode: "wallet" },
				preset: options.preset ?? null,
			},
			providers: [provider],
			resolvedModel: "openai/gpt-4.1-mini",
			candidateDiagnostics: { totalProviders: 1, supportsEndpointCount: 1, droppedUnsupportedEndpoint: [], droppedMissingAdapter: [], candidateCount: 1 },
		},
	});
	applyWorkspacePolicyMock.mockImplementation((args: any) => ({
		ok: true,
		providers: args.providers,
		diagnostics: {
			resolvedModel: args.resolvedModel,
			allowedApiModels: [],
			providerAllowlist: [],
			providerBlocklist: [],
			requestProviderOnly: [],
			requestProviderIgnore: [],
			activeGuardrailIds: [],
			privacyZdrOnly: options.guardrailZdr === true,
			beforeCount: args.providers.length,
			afterCount: args.providers.length,
		},
	}));
}

async function contextFor(rawBody: Record<string, unknown>, options?: { preset?: unknown; guardrailZdr?: boolean }) {
	useRequest(rawBody, options);
	const result = await beforeRequest(
		new Request("https://gateway.local/v1/responses", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(rawBody),
		}),
		"responses",
		new Timer(),
		null,
	);
	expect(result.ok).toBe(true);
	if (!result.ok) throw new Error("beforeRequest failed");
	return result.ctx;
}

describe("beforeRequest MCP credential redaction", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		guardAuthMock.mockResolvedValue({
			ok: true,
			value: { requestId: "req_zdr", workspaceId: "team_zdr", apiKeyId: "key_zdr", apiKeyRef: "kid_zdr", apiKeyKid: "kid_zdr", userId: null, internal: false },
		});
		makeMetaMock.mockReturnValue({ apiKeyId: "key_zdr", apiKeyRef: "kid_zdr", apiKeyKid: "kid_zdr", requestId: "req_zdr", stream: false, startedAtMs: Date.now() });
		validateCapabilitiesMock.mockImplementation((args: any) => ({
			ok: true,
			body: args.body,
			providers: args.providers,
			requestedParams: [],
			paramRoutingDiagnostics: {
				requestedParams: [],
				unknownParams: [],
				providerCountBefore: args.providers.length,
				providerCountAfter: args.providers.length,
				perParamSupport: [],
				droppedProviders: [],
				filteringStages: [],
			},
		}));
		fetchWorkspacePolicyMock.mockResolvedValue({ dynamicRoute: null });
	});


	const model = "openai/gpt-4.1-mini";
	const TOKEN = "mcp-token-do-not-store";
	const KEYED_URL = "https://mcp.example.test/mcp?api_key=keyed-url-secret";
	const body = () => ({
		model,
		input: "hello",
		tools: [
			{ type: "phaseo:mcp", url: KEYED_URL, name: "tracker", authorization_token: TOKEN },
			{ type: "mcp", server_url: "https://native.example.test/mcp", server_label: "native", headers: { Authorization: `Bearer ${TOKEN}` } },
		],
		mcp_servers: [{ type: "url", url: "https://mcp.example.test/mcp", name: "other", authorization_token: TOKEN }],
	});

	function expectNoSecrets(snapshots: BeforeRequestObservabilitySnapshot[]) {
		expect(snapshots.length).toBeGreaterThan(0);
		const text = JSON.stringify(snapshots);
		expect(text).not.toContain(TOKEN);
		expect(text).not.toContain("keyed-url-secret");
		expect(text).toContain("[redacted]");
	}

	it("keeps MCP tokens and keyed URLs out of every snapshot, but not out of the request the gateway acts on", async () => {
		useRequest(body());
		const snapshots: BeforeRequestObservabilitySnapshot[] = [];
		const result = await beforeRequest(
			new Request("https://gateway.local/v1/responses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body()) }),
			"responses",
			new Timer(),
			null,
			{ onObservabilitySnapshot: (snapshot) => snapshots.push(snapshot) },
		);
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error("beforeRequest failed");
		expectNoSecrets(snapshots);
		// The gateway still needs the token to call the server.
		expect(JSON.stringify(result.ctx.body)).toContain(TOKEN);
	});

	it("keeps them out of the snapshot a before-stage error reports", async () => {
		useRequest(body(), {
			// Only allows a provider the model doesn't have, so the request fails after the payload is reported.
			preset: { id: "preset_x", name: "@x", slug: "x", description: null, visibility: "team", config: { allowedProviders: ["anthropic"] } },
		});
		const snapshots: BeforeRequestObservabilitySnapshot[] = [];
		const result = await beforeRequest(
			new Request("https://gateway.local/v1/responses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body()) }),
			"responses",
			new Timer(),
			null,
			{ onObservabilitySnapshot: (snapshot) => snapshots.push(snapshot) },
		);
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("beforeRequest succeeded");
		expect(JSON.stringify(await result.response.json())).not.toContain(TOKEN);
		expectNoSecrets(snapshots);
		// The error handler gets the last snapshot (pipeline/index.ts earlyRequestObservability).
		expect(snapshots.at(-1)?.requestPayload).toMatchObject({ tools: [{ authorization_token: "[redacted]" }, { headers: { Authorization: "[redacted]" } }] });
	});
});

describe("connections permission on the context", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		makeMetaMock.mockReturnValue({ apiKeyId: "key_zdr", apiKeyRef: "kid_zdr", apiKeyKid: "kid_zdr", requestId: "req_zdr", stream: false, startedAtMs: Date.now() });
		validateCapabilitiesMock.mockImplementation((args: any) => ({
			ok: true, body: args.body, providers: args.providers, requestedParams: [],
			paramRoutingDiagnostics: { requestedParams: [], unknownParams: [], providerCountBefore: 1, providerCountAfter: 1, perParamSupport: [], droppedProviders: [], filteringStages: [] },
		}));
	});

	async function accessFor(auth: Record<string, unknown>, policy: Record<string, unknown>) {
		guardAuthMock.mockResolvedValue({ ok: true, value: { requestId: "req", workspaceId: "team", apiKeyId: "key", apiKeyRef: "kid", apiKeyKid: "kid", userId: "user-a", internal: false, ...auth } });
		fetchWorkspacePolicyMock.mockResolvedValue({ dynamicRoute: null, ...policy });
		useRequest({ model: "openai/gpt-4.1-mini", input: "hi" });
		const result = await beforeRequest(
			new Request("https://gateway.local/v1/responses", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
			"responses",
			new Timer(),
			null,
		);
		if (!result.ok) throw new Error("beforeRequest failed");
		return result.ctx.mcpAccess;
	}

	it("lets an API key use its creator's connections only with the key setting on", async () => {
		expect(await accessFor({}, {})).toMatchObject({ connectionsAllowed: false, connectionsDenial: "key_setting" });
		expect(await accessFor({}, { connectionsEnabled: true })).toMatchObject({ connectionsAllowed: true, connectionsDenial: null });
	});

	it("needs connections:use for OAuth tokens, whatever the key setting", async () => {
		expect(await accessFor({ authMethod: "oauth", oauthScopes: ["gateway:access"] }, { connectionsEnabled: true })).toMatchObject({ connectionsAllowed: false, connectionsDenial: "oauth_scope" });
		expect(await accessFor({ authMethod: "oauth", oauthScopes: ["gateway:access", "connections:use"] }, {})).toMatchObject({ connectionsAllowed: true, connectionsDenial: null });
	});
});
