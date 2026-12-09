import { beforeEach, describe, expect, it, vi } from "vitest";

import {
	getBatchApiFeatureGateName,
	getGatewayIoLoggingFeatureGateName,
	getDataContributionFeatureGateName,
	getAutoRoutingFeatureGateName,
	getRequestClassifiersFeatureGateName,
	getModelSuccessorRedirectFeatureGateName,
	getWorkloadIdentityFeatureGateName,
	getMcpConnectionsFeatureGateName,
	getVideoApiFeatureGateName,
	getRealtimeVoiceFeatureGateName,
	getLiveWebRTCFeatureGateName,
	isBatchApiAccessEnabled,
	isVideoApiAccessEnabled,
	isGatewayIoLoggingFeatureEnabled,
	isDataContributionAccessEnabled,
	isRealtimeVoiceAccessEnabled,
	isAutoRoutingAccessEnabled,
	isModelSuccessorRedirectAccessEnabled,
	isWorkloadIdentityAccessEnabled,
	__resetFeatureGateCacheForTests,
} from "./feature-flags";
import type { AuthSuccess } from "@pipeline/before/auth";

const auth: AuthSuccess = {
	ok: true,
	workspaceId: "ws_batch_admin",
	apiKeyId: "key_batch_admin",
	apiKeyRef: "kid_batch_admin",
	apiKeyKid: "batch_admin",
	userId: "user_admin",
	internal: false,
};

describe("batch API feature gate", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		__resetFeatureGateCacheForTests();
	});

	it("reuses a recent gate evaluation instead of calling Statsig every time", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ value: true }), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const bindings = { STATSIG_SERVER_KEY: "secret-statsig-key" };

		await expect(isBatchApiAccessEnabled(auth, bindings)).resolves.toBe(true);
		await expect(isBatchApiAccessEnabled(auth, bindings)).resolves.toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		await expect(isBatchApiAccessEnabled({ ...auth, apiKeyId: "other_key" }, bindings)).resolves.toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("uses the configured Statsig gate name", () => {
		expect(getBatchApiFeatureGateName({ STATSIG_BATCH_API_GATE: "custom_batch_gate" })).toBe("custom_batch_gate");
		expect(getBatchApiFeatureGateName({})).toBe("gateway_batch_api");
		expect(getVideoApiFeatureGateName({ STATSIG_VIDEO_API_GATE: "custom_video_gate" })).toBe("custom_video_gate");
		expect(getVideoApiFeatureGateName({})).toBe("gateway_video_api");
		expect(getRealtimeVoiceFeatureGateName({ STATSIG_REALTIME_VOICE_GATE: "custom_realtime_gate" })).toBe("custom_realtime_gate");
		expect(getRealtimeVoiceFeatureGateName({})).toBe("gateway_realtime_voice");
		expect(getRealtimeVoiceFeatureGateName({}, "chat")).toBe("chat_realtime_voice");
		expect(getRealtimeVoiceFeatureGateName({ STATSIG_CHAT_REALTIME_VOICE_GATE: "custom_chat_gate" }, "chat")).toBe("custom_chat_gate");
		expect(getLiveWebRTCFeatureGateName({})).toBe("live_webrtc");
		expect(getLiveWebRTCFeatureGateName({ STATSIG_LIVE_WEBRTC_GATE: "custom_webrtc_gate" })).toBe("custom_webrtc_gate");
		expect(getGatewayIoLoggingFeatureGateName({ STATSIG_GATEWAY_IO_LOGGING_GATE: "custom_io_gate" })).toBe("custom_io_gate");
		expect(getGatewayIoLoggingFeatureGateName({})).toBe("gateway_io_logging");
		expect(getDataContributionFeatureGateName({ STATSIG_DATA_CONTRIBUTION_GATE: "custom_contribution_gate" })).toBe("custom_contribution_gate");
		expect(getDataContributionFeatureGateName({})).toBe("gateway_data_contribution");
		expect(getAutoRoutingFeatureGateName({ STATSIG_AUTO_ROUTING_GATE: "custom_auto_gate" })).toBe("custom_auto_gate");
		expect(getAutoRoutingFeatureGateName({})).toBe("gateway_auto_routing");
		expect(getRequestClassifiersFeatureGateName({ STATSIG_REQUEST_CLASSIFIERS_GATE: "custom_classifier_gate" })).toBe("custom_classifier_gate");
		expect(getRequestClassifiersFeatureGateName({})).toBe("gateway_request_classifiers");
		expect(getModelSuccessorRedirectFeatureGateName({ STATSIG_MODEL_SUCCESSOR_REDIRECT_GATE: "custom_successor_gate" })).toBe("custom_successor_gate");
		expect(getModelSuccessorRedirectFeatureGateName({})).toBe("gateway_model_successor_redirect");
		expect(getWorkloadIdentityFeatureGateName({ STATSIG_WORKLOAD_IDENTITY_GATE: "custom_oidc_gate" })).toBe("custom_oidc_gate");
		expect(getWorkloadIdentityFeatureGateName({})).toBe("gateway_workload_identity");
		expect(getMcpConnectionsFeatureGateName({ STATSIG_MCP_CONNECTIONS_GATE: "custom_connections_gate" })).toBe("custom_connections_gate");
		expect(getMcpConnectionsFeatureGateName({})).toBe("mcp_connections");
	});

	it("fails workload identity closed when the workspace owner cannot be found", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ value: true })));
		vi.stubGlobal("fetch", fetchMock);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(isWorkloadIdentityAccessEnabled(
			{ workspaceId: "ws_without_owner", apiKeyId: "key_oidc" },
			{ STATSIG_SERVER_KEY: "secret-statsig-key" },
		)).resolves.toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
		consoleError.mockRestore();
	});

	it("checks the model successor redirect against its own gate for the given owner", async () => {
		vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				gateName: "gateway_model_successor_redirect",
				user: { userID: "user_owner", custom: { workspace_id: "ws_batch_admin", surface: "gateway_model_successor_redirect" } },
			});
			return new Response(JSON.stringify({ value: false }));
		}));
		await expect(isModelSuccessorRedirectAccessEnabled(
			{ workspaceId: "ws_batch_admin", userId: "user_owner" },
			{ STATSIG_SERVER_KEY: "secret-statsig-key" },
		)).resolves.toBe(false);
	});

	it("checks Auto Routing against its independent workspace gate", async () => {
		vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				gateName: "gateway_auto_routing",
				user: { custom: { workspace_id: "ws_batch_admin", surface: "gateway_auto_routing" } },
			});
			return new Response(JSON.stringify({ value: true }));
		}));
		await expect(isAutoRoutingAccessEnabled(auth, { STATSIG_SERVER_KEY: "secret-statsig-key" })).resolves.toBe(true);
	});

	it("checks video access independently with the authenticated workspace", async () => {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				gateName: "gateway_video_api",
				user: { custom: { workspace_id: "ws_batch_admin", surface: "gateway_video_api" } },
			});
			return new Response(JSON.stringify({ value: true }));
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(isVideoApiAccessEnabled(auth, {
			STATSIG_SERVER_KEY: "secret-statsig-key",
		})).resolves.toBe(true);
	});

	it("checks realtime voice with the same authenticated Statsig subject", async () => {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				gateName: "gateway_realtime_voice",
				user: {
					userID: "user_admin",
					customIDs: {
						workspaceID: "ws_batch_admin",
						apiKeyID: "key_batch_admin",
						apiKeyKid: "batch_admin",
					},
					custom: {
						surface: "gateway_realtime_voice",
					},
				},
			});
			return new Response(JSON.stringify({ name: "gateway_realtime_voice", value: true }), {
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(isRealtimeVoiceAccessEnabled(auth, {
			STATSIG_SERVER_KEY: "secret-statsig-key",
		})).resolves.toBe(true);
	});

	it("checks Chat realtime voice against the Chat gate", async () => {
		vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			expect(JSON.parse(String(init?.body))).toMatchObject({ gateName: "chat_realtime_voice", user: { custom: { surface: "chat_realtime_voice" } } });
			return new Response(JSON.stringify({ value: true }));
		}));
		await expect(isRealtimeVoiceAccessEnabled(auth, { STATSIG_SERVER_KEY: "secret-statsig-key" }, "chat")).resolves.toBe(true);
	});

	it("fails realtime voice closed when Statsig is unavailable", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));

		await expect(isRealtimeVoiceAccessEnabled(auth, {
			STATSIG_SERVER_KEY: "secret-statsig-key",
		})).resolves.toBe(false);
	});

	it("checks the Statsig gate with workspace and API key identifiers", async () => {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				gateName: "gateway_batch_api",
				user: {
					userID: "user_admin",
					customIDs: {
						workspaceID: "ws_batch_admin",
						apiKeyID: "key_batch_admin",
						apiKeyKid: "batch_admin",
					},
					custom: {
						workspace_id: "ws_batch_admin",
						api_key_id: "key_batch_admin",
						api_key_ref: "kid_batch_admin",
						api_key_kid: "batch_admin",
						is_internal: false,
						surface: "gateway_batch_api",
					},
				},
			});
			return new Response(JSON.stringify({ name: "gateway_batch_api", value: true }), {
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(isBatchApiAccessEnabled(auth, {
			STATSIG_SERVER_KEY: "secret-statsig-key",
			STATSIG_ENVIRONMENT_TIER: "staging",
		})).resolves.toBe(true);

		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.statsig.com/v1/check_gate",
			expect.objectContaining({
				method: "POST",
				headers: expect.objectContaining({
					"statsig-api-key": "secret-statsig-key",
				}),
				signal: expect.any(AbortSignal),
			}),
		);
	});

	it("fails closed when Statsig rejects the gate check", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));

		await expect(isBatchApiAccessEnabled(auth, {
			STATSIG_SERVER_KEY: "secret-statsig-key",
		})).resolves.toBe(false);
	});

	it("checks I/O logging against the staged gate and authenticated owner", async () => {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				gateName: "gateway_io_logging",
				user: {
					userID: "workspace_owner",
					custom: {
						workspace_id: "ws_io",
						surface: "gateway_io_logging",
					},
					statsigEnvironment: { tier: "staging" },
				},
			});
			return new Response(JSON.stringify({ name: "gateway_io_logging", value: true }), {
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(isGatewayIoLoggingFeatureEnabled({
			workspaceId: "ws_io",
			userId: "workspace_owner",
		}, {
			STATSIG_SERVER_KEY: "secret-statsig-key",
			STATSIG_ENVIRONMENT_TIER: "staging",
		})).resolves.toBe(true);
	});

	it("fails data contribution closed unless its independent gate is enabled", async () => {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				gateName: "gateway_data_contribution",
				user: { custom: { workspace_id: "ws_batch_admin", surface: "gateway_data_contribution" } },
			});
			return new Response(JSON.stringify({ value: false }));
		});
		vi.stubGlobal("fetch", fetchMock);

		await expect(isDataContributionAccessEnabled(auth, {
			STATSIG_SERVER_KEY: "secret-statsig-key",
		})).resolves.toBe(false);
	});
});
