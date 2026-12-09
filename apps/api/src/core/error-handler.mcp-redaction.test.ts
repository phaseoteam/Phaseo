// Purpose: MCP server credentials never reach error telemetry, the audit or the replay payload.
// Why: handleError reports ctx.rawBody, ctx.body (which still holds MCP tokens for the
//      gateway's own use) or the before stage's snapshot.
// How: Run handleError with a payload carrying an MCP token and a keyed URL, and capture
//      what telemetry and the audit receive.

import { beforeEach, describe, expect, it, vi } from "vitest";

const background = vi.hoisted(() => [] as Promise<unknown>[]);
const sendAxiomWideEvent = vi.hoisted(() => vi.fn(async (_event: Record<string, unknown>) => {}));

vi.mock("@/runtime/env", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/runtime/env")>()),
	ensureRuntimeForBackground: () => () => {},
	dispatchBackground: (promise: Promise<unknown>) => { background.push(promise.catch(() => undefined)); },
}));
vi.mock("@observability/axiom", () => ({
	sendAxiomWideEvent,
	emitGatewayTelemetryDeliveryFailure: async () => {},
	emitGatewayOperationalFailure: async () => {},
}));
// Neither the workspace nor the key's guardrails require ZDR.
vi.mock("@/pipeline/before/workspacePolicy", () => ({
	fetchWorkspacePolicy: async () => ({ privacyZdrOnly: false, neverStoreContent: false }),
}));
// Broadcasts (the customer's own destination) are not under test and would hit the network.
vi.mock("@observability/otlp-export", () => ({ enqueueGatewayOtlpExport: async () => {} }));

import { clearRuntime, configureRuntime } from "@/runtime/env";
import { handleError } from "./error-handler";

// The response beforeRequest returns when a preset's filters leave no provider.
function presetFilterRejection() {
	return new Response(JSON.stringify({
		error: "validation_error",
		details: [{
			message: 'Preset "@private" filters resulted in no available providers',
			path: ["preset"],
			keyword: "no_providers_after_preset_filter",
			params: { preset: "@private" },
		}],
		request_id: "req_preset_zdr",
		workspace_id: "ws_preset",
	}), { status: 400, headers: { "content-type": "application/json" } });
}

const TOKEN = "mcp-token-do-not-store";

describe("handleError with MCP server credentials in the request", () => {
	beforeEach(() => {
		sendAxiomWideEvent.mockClear();
		background.length = 0;
	});

	it("reports the request without them", async () => {
		let auditArgs: any = null;
		configureRuntime({
			SUPABASE_URL: "https://example.supabase.co",
			SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
			GATEWAY_CACHE: {} as KVNamespace,
			NODE_ENV: "test",
			AXIOM_API_KEY: "axiom_test_key",
			AXIOM_DATASET: "gateway-wide",
			AXIOM_DETAIL_SAMPLE_RATE: "1",
		} as any);
		try {
			await handleError({
				stage: "before",
				res: presetFilterRejection(),
				endpoint: "responses",
				requestObservability: {
					requestPayload: {
						model: "openai/gpt-4.1-mini",
						input: "hi",
						tools: [{ type: "phaseo:mcp", url: "https://mcp.example.test/mcp?token=keyed-url-secret", name: "tracker", authorization_token: TOKEN }],
						mcp_servers: [{ type: "url", url: "https://mcp.example.test/mcp", name: "other", authorization_token: TOKEN }],
					},
					requestedModel: "openai/gpt-4.1-mini",
					workspaceId: "ws_preset",
					apiKeyId: "key_preset",
				},
				auditFailure: async (args) => {
					auditArgs = args;
				},
			});
			await Promise.all(background.splice(0));
		} finally {
			clearRuntime();
		}
		const reported = JSON.stringify({ events: sendAxiomWideEvent.mock.calls, audit: auditArgs });
		expect(auditArgs).not.toBeNull();
		expect(reported).not.toContain(TOKEN);
		expect(reported).not.toContain("keyed-url-secret");
	});
});
