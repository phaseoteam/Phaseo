import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	settings: {
		io_logging_enabled: true,
		io_logging_retention_days: 365,
		io_logging_include_provider_payloads: true,
		io_logging_billing_status: "active",
	} as Record<string, unknown>,
	bucket: {
		put: vi.fn(async () => null),
	},
	metadataRows: [] as Array<Record<string, unknown>>,
	keyPolicy: { privacyZdrOnly: false } as { privacyZdrOnly: boolean; neverStoreContent?: boolean } | Error,
}));

vi.mock("@/pipeline/before/workspacePolicy", () => ({
	fetchWorkspacePolicy: async () => {
		if (state.keyPolicy instanceof Error) throw state.keyPolicy;
		return state.keyPolicy;
	},
}));

vi.mock("@/runtime/env", () => ({
	getBindings: () => ({
		GATEWAY_IO_LOGS_BUCKET: state.bucket,
		GATEWAY_IO_LOGS_BUCKET_NAME: "ai-stats-gateway-io-logs",
		GATEWAY_IO_LOGGING_MAX_BYTES: "5242880",
	}),
	getSupabaseAdmin: () => ({
		from: (table: string) => {
			if (table === "workspace_settings") {
				return {
					select: () => ({
						eq: () => ({
							maybeSingle: async () => ({ data: state.settings, error: null }),
						}),
					}),
				};
			}
			if (table === "gateway_io_logs") {
				return {
					upsert: async (row: Record<string, unknown>) => {
						state.metadataRows.push(row);
						return { error: null };
					},
				};
			}
			throw new Error(`unexpected table: ${table}`);
		},
	}),
}));

describe("persistGatewayIoLog", () => {
	beforeEach(() => {
		state.settings = {
			io_logging_enabled: true,
			io_logging_retention_days: 365,
			io_logging_include_provider_payloads: true,
			io_logging_billing_status: "active",
		};
		state.bucket.put.mockClear();
		state.metadataRows = [];
		state.keyPolicy = { privacyZdrOnly: false };
		vi.resetModules();
	});

	it("does not write an object when workspace logging is disabled", async () => {
		state.settings.io_logging_enabled = false;
		const { persistGatewayIoLog } = await import("./io-logging");

		const result = await persistGatewayIoLog({
			requestId: "req_disabled",
			workspaceId: "workspace_1",
			success: true,
		});

		expect(result).toEqual({ io_log_status: "not_enabled" });
		expect(state.bucket.put).not.toHaveBeenCalled();
		expect(state.metadataRows).toEqual([
			expect.objectContaining({
				workspace_id: "workspace_1",
				request_id: "req_disabled",
				io_log_status: "not_enabled",
			}),
		]);
	});

	it("stores private structured payloads with durable object metadata", async () => {
		const { persistGatewayIoLog } = await import("./io-logging");

		const result = await persistGatewayIoLog({
			requestId: "req_123",
			workspaceId: "workspace_1",
			appId: "app_1",
			keyId: "key_1",
			endpoint: "chat.completions",
			modelId: "phaseo/test",
			provider: "test-provider",
			statusCode: 200,
			success: true,
			requestPayload: { messages: [{ role: "user", content: "Hello" }] },
			gatewayResponse: { id: "chatcmpl_1" },
			providerRequest: { prompt: "Hello" },
			providerResponse: { output: "Hi" },
			metadata: { session_id: "session_1" },
			lifecycleEvents: { version: 1, events: [{ sequence: 1, type: "provider.started", elapsed_ms: 0, timestamp_ms: 1000 }], truncated: false },
		});

		expect(result).toMatchObject({
			io_log_status: "stored",
			io_log_storage_provider: "cloudflare_r2",
			io_log_bucket: "ai-stats-gateway-io-logs",
			io_log_object_key: expect.stringMatching(
				/^workspaces\/workspace_1\/\d{4}\/\d{2}\/\d{2}\/req_123\.json$/,
			),
			io_log_content_type: "application/json",
			io_log_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
		});
		expect(state.bucket.put).toHaveBeenCalledTimes(1);
		expect(state.metadataRows).toEqual([
			expect.objectContaining({
				workspace_id: "workspace_1",
				request_id: "req_123",
				io_log_status: "stored",
			}),
		]);

		const [, bytes, options] = state.bucket.put.mock.calls[0] ?? [];
		const payload = JSON.parse(new TextDecoder().decode(bytes as Uint8Array));
		expect(payload).toMatchObject({
			request_id: "req_123",
			workspace_id: "workspace_1",
			provider_request: { prompt: "Hello" },
			provider_response: { output: "Hi" },
			lifecycle_events: { version: 1, events: [{ sequence: 1, type: "provider.started", elapsed_ms: 0, timestamp_ms: 1000 }], truncated: false },
		});
		expect(options).toMatchObject({
			httpMetadata: { contentType: "application/json" },
			customMetadata: {
				request_id: "req_123",
				workspace_id: "workspace_1",
			},
		});
	});

	it("stores no image, audio or file bytes, but keeps image URLs and reasoning tokens", async () => {
		const { persistGatewayIoLog } = await import("./io-logging");
		const bytes64 = "A".repeat(400);

		await persistGatewayIoLog({
			requestId: "req_media",
			workspaceId: "workspace_1",
			keyId: "key_1",
			endpoint: "messages",
			success: true,
			requestPayload: {
				messages: [{
					role: "user",
					content: [
						{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
						{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
						{ type: "image_url", image_url: { url: "https://example.com/cat.png" } },
						{ type: "text", text: "See ![x](data:image/png;base64,iVBORw0KGgo=) here" },
						{ type: "thinking", thinking: "Hmm", signature: bytes64 },
					],
				}],
			},
			gatewayResponse: { data: [{ b64_json: "iVBORw0KGgo=" }], output: [{ type: "reasoning", encrypted_content: bytes64 }] },
			providerResponse: { candidates: [{ content: { parts: [{ inline_data: { mime_type: "image/png", data: bytes64 } }] } }] },
		});

		const [, stored] = state.bucket.put.mock.calls[0] ?? [];
		const text = new TextDecoder().decode(stored as Uint8Array);
		expect(text).not.toContain("iVBORw0KGgo");
		const payload = JSON.parse(text);
		expect(payload.request_payload.messages[0].content).toEqual([
			{ type: "image", source: { type: "base64", media_type: "image/png", data: "[REDACTED_BASE64]" } },
			{ type: "image_url", image_url: { url: "[REDACTED_DATA_URL]" } },
			{ type: "image_url", image_url: { url: "https://example.com/cat.png" } },
			{ type: "text", text: "See ![x]([REDACTED_DATA_URL]) here" },
			{ type: "thinking", thinking: "Hmm", signature: bytes64 },
		]);
		expect(payload.gateway_response).toEqual({
			data: [{ b64_json: "[REDACTED_BASE64]" }],
			output: [{ type: "reasoning", encrypted_content: bytes64 }],
		});
		expect(payload.provider_response.candidates[0].content.parts[0].inline_data.data).toBe("[REDACTED_BASE64]");
	});

	it("redacts MCP credentials in retained object and serialized requests without changing the caller input", async () => {
		const { persistGatewayIoLog } = await import("./io-logging");
		const request = { mcp_servers: [{ name: "docs", authorization_token: "private-mcp-token" }] };
		await persistGatewayIoLog({
			requestId: "req_mcp", workspaceId: "workspace_1", keyId: "key_1", endpoint: "messages",
			success: true, requestPayload: request, providerRequest: JSON.stringify(request),
		});
		const [, stored] = state.bucket.put.mock.calls[0] ?? [];
		const text = new TextDecoder().decode(stored as Uint8Array);
		expect(text).not.toContain("private-mcp-token");
		const payload = JSON.parse(text);
		const redacted = { mcp_servers: [{ name: "docs", authorization_token: "[REDACTED]" }] };
		expect(payload.request_payload).toEqual(redacted);
		expect(JSON.parse(payload.provider_request)).toEqual(redacted);
		expect(request.mcp_servers[0].authorization_token).toBe("private-mcp-token");
	});

	it("strips media from serialised provider requests and short schema byte fields", async () => {
		const { persistGatewayIoLog } = await import("./io-logging");
		const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
		const serialized = JSON.stringify({
			messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(400) } }] }],
		});

		await persistGatewayIoLog({
			requestId: "req_serialized",
			workspaceId: "workspace_1",
			keyId: "key_1",
			endpoint: "chat.completions",
			success: true,
			requestPayload: {
				messages: [{ role: "user", content: [
					{ type: "file", file: { filename: "pixel.png", file_data: pixel } },
					{ type: "input_file", file_data: "https://example.com/doc.pdf" },
				] }],
				images: [{ content_type: "image/png", base64: pixel }],
			},
			providerRequest: serialized,
			providerResponse: "{\"output\":\"plain text\"}",
		});

		const [, stored] = state.bucket.put.mock.calls[0] ?? [];
		const text = new TextDecoder().decode(stored as Uint8Array);
		expect(text).not.toContain(pixel);
		expect(text).not.toContain("A".repeat(400));
		const payload = JSON.parse(text);
		expect(payload.request_payload.messages[0].content).toEqual([
			{ type: "file", file: { filename: "pixel.png", file_data: "[REDACTED_BASE64]" } },
			{ type: "input_file", file_data: "https://example.com/doc.pdf" },
		]);
		expect(payload.request_payload.images).toEqual([{ content_type: "image/png", base64: "[REDACTED_BASE64]" }]);
		expect(JSON.parse(payload.provider_request).messages[0].content[0].source.data).toBe("[REDACTED_BASE64]");
		// Serialised bodies with no media are stored exactly as they were.
		expect(payload.provider_response).toBe("{\"output\":\"plain text\"}");
	});

	it("keeps new logs for the included 90-day window when extended retention is suspended", async () => {
		state.settings.io_logging_billing_status = "suspended";
		const { persistGatewayIoLog } = await import("./io-logging");
		const startedAt = Date.now();

		const result = await persistGatewayIoLog({
			requestId: "req_suspended",
			workspaceId: "workspace_1",
			success: true,
		});

		const retentionUntil = Date.parse(result.io_log_retention_until ?? "");
		expect(retentionUntil).toBeGreaterThanOrEqual(startedAt + 89 * 24 * 60 * 60 * 1000);
		expect(retentionUntil).toBeLessThanOrEqual(startedAt + 91 * 24 * 60 * 60 * 1000);
	});

	it("keeps configured extended retention while billing is in grace", async () => {
		state.settings.io_logging_billing_status = "grace";
		const { persistGatewayIoLog } = await import("./io-logging");
		const startedAt = Date.now();

		const result = await persistGatewayIoLog({
			requestId: "req_grace",
			workspaceId: "workspace_1",
			success: true,
		});

		const retentionUntil = Date.parse(result.io_log_retention_until ?? "");
		expect(retentionUntil).toBeGreaterThanOrEqual(startedAt + 364 * 24 * 60 * 60 * 1000);
		expect(retentionUntil).toBeLessThanOrEqual(startedAt + 366 * 24 * 60 * 60 * 1000);
	});

	it("never stores bodies for a zero data retention workspace", async () => {
		state.settings.privacy_zdr_only = true;
		const { persistGatewayIoLog, resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		const policy = await resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1" });
		const result = await persistGatewayIoLog({
			requestId: "req_zdr_workspace",
			workspaceId: "workspace_1",
			success: true,
			requestPayload: { messages: [{ role: "user", content: "secret" }] },
		});

		expect(policy).toMatchObject({ zeroDataRetention: true, captureEnabled: false, recordZeroDataRetentionSkip: true });
		expect(result).toEqual({
			io_log_status: "not_enabled",
			io_log_error: "Skipped: zero data retention is required for this request",
		});
		expect(state.bucket.put).not.toHaveBeenCalled();
	});

	it("never stores bodies when the key's guardrail requires zero data retention", async () => {
		const { persistGatewayIoLog } = await import("./io-logging");

		const result = await persistGatewayIoLog({
			requestId: "req_zdr_guardrail",
			workspaceId: "workspace_1",
			success: true,
			requestPayload: { messages: [{ role: "user", content: "secret" }] },
			metadata: { routing_diagnostics: { workspacePolicy: { privacyZdrOnly: true } } },
		});

		expect(result).toEqual({
			io_log_status: "not_enabled",
			io_log_error: "Skipped: zero data retention is required for this request",
		});
		expect(state.bucket.put).not.toHaveBeenCalled();
	});

	it("never stores bodies when the key's guardrail requires ZDR, even without diagnostics", async () => {
		state.keyPolicy = { privacyZdrOnly: true };
		const { persistGatewayIoLog, resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		const policy = await resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1", keyId: "key_1" });
		const result = await persistGatewayIoLog({ requestId: "req_key_zdr", workspaceId: "workspace_1", keyId: "key_1", success: false });

		expect(policy).toMatchObject({ zeroDataRetention: true, captureEnabled: false, recordZeroDataRetentionSkip: true });
		expect(result).toEqual({
			io_log_status: "not_enabled",
			io_log_error: "Skipped: zero data retention is required for this request",
		});
		expect(state.bucket.put).not.toHaveBeenCalled();
	});

	it.each([
		["provider.require_zero_data_retention", { provider: { require_zero_data_retention: true } }],
		["routing.requireZeroDataRetention", { routing: { requireZeroDataRetention: true } }],
		["provider.zdr", { provider: { zdr: true } }],
	])("never stores bodies for a request that asks for zero data retention itself (%s)", async (_name, routing) => {
		const { persistGatewayIoLog } = await import("./io-logging");

		const result = await persistGatewayIoLog({
			requestId: "req_zdr_request",
			workspaceId: "workspace_1",
			keyId: "key_1",
			success: true,
			requestPayload: { model: "openai/gpt-5-mini", input: "secret", ...routing },
			gatewayResponse: { output: "answer" },
		});

		expect(result).toEqual({
			io_log_status: "not_enabled",
			io_log_error: "Skipped: zero data retention is required for this request",
		});
		expect(state.bucket.put).not.toHaveBeenCalled();
	});

	it("never stores bodies when the request context says zero data retention applies", async () => {
		// A preset's require_zero_data_retention is only in the merged body the context was built from.
		const { persistGatewayIoLog } = await import("./io-logging");

		const result = await persistGatewayIoLog({
			requestId: "req_zdr_preset",
			workspaceId: "workspace_1",
			keyId: "key_1",
			success: true,
			requestPayload: { model: "@preset/private", input: "secret" },
			zeroDataRetention: true,
		});

		expect(result).toMatchObject({ io_log_status: "not_enabled" });
		expect(state.bucket.put).not.toHaveBeenCalled();
	});

	it("still stores bodies for a request that turns zero data retention off", async () => {
		const { persistGatewayIoLog } = await import("./io-logging");

		const result = await persistGatewayIoLog({
			requestId: "req_zdr_off",
			workspaceId: "workspace_1",
			keyId: "key_1",
			success: true,
			requestPayload: { model: "openai/gpt-5-mini", input: "hello", provider: { require_zero_data_retention: false } },
			zeroDataRetention: false,
		});

		expect(result).toMatchObject({ io_log_status: "stored" });
		expect(state.bucket.put).toHaveBeenCalledTimes(1);
	});

	it("keeps bodies out of storage when the key's policy can't be read", async () => {
		state.keyPolicy = new Error("kv down");
		const { resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		await expect(resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1", keyId: "key_1" }))
			.resolves.toMatchObject({ captureEnabled: false });
	});

	it("never stores bodies for a key created with never_store_content, even with workspace logging on", async () => {
		state.keyPolicy = { privacyZdrOnly: false, neverStoreContent: true };
		const { persistGatewayIoLog, resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		const policy = await resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1", keyId: "key_agent" });
		const result = await persistGatewayIoLog({
			requestId: "req_never_store",
			workspaceId: "workspace_1",
			keyId: "key_agent",
			success: true,
			requestPayload: { messages: [{ role: "user", content: "secret" }] },
			gatewayResponse: { output: "answer" },
		});

		expect(policy).toMatchObject({
			enabled: true,
			zeroDataRetention: false,
			neverStoreContent: true,
			featureEnabled: false,
			captureEnabled: false,
		});
		expect(result).toEqual({ io_log_status: "not_enabled" });
		expect(state.bucket.put).not.toHaveBeenCalled();
	});

	it("still stores bodies for other keys in the same workspace", async () => {
		state.keyPolicy = { privacyZdrOnly: false, neverStoreContent: false };
		const { resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		await expect(resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1", keyId: "key_1" }))
			.resolves.toMatchObject({ neverStoreContent: false, captureEnabled: true });
	});
});

describe("zero data retention skip records", () => {
	beforeEach(() => {
		state.settings = {
			io_logging_enabled: true,
			io_logging_retention_days: 365,
			io_logging_include_provider_payloads: true,
			io_logging_billing_status: "active",
		};
		state.bucket.put.mockClear();
		state.metadataRows = [];
		state.keyPolicy = { privacyZdrOnly: false };
		vi.resetModules();
	});

	it.each([
		["the workspace setting", () => { state.settings.privacy_zdr_only = true; }, false],
		["a key guardrail", () => { state.keyPolicy = { privacyZdrOnly: true }; }, false],
		["the request, its preset or its routing", () => {}, true],
		["the request, with a key that never stores content", () => { state.keyPolicy = { privacyZdrOnly: false, neverStoreContent: true }; }, true],
	] as Array<[string, () => void, boolean]>)("are recorded when ZDR comes from %s", async (_source, arrange, requestZdr) => {
		arrange();
		const { resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		await expect(resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1", keyId: "key_1", zeroDataRetention: requestZdr }))
			.resolves.toMatchObject({ captureEnabled: false, recordZeroDataRetentionSkip: true });
	});

	it.each([
		["workspace I/O logging is off", () => { state.settings.io_logging_enabled = false; state.settings.privacy_zdr_only = true; }],
		["only the key never stores content", () => { state.keyPolicy = { privacyZdrOnly: false, neverStoreContent: true }; }],
		// The read failure keeps bodies out, but ZDR isn't known to be the reason.
		["the key's policy can't be read", () => { state.keyPolicy = new Error("kv down"); }],
	] as Array<[string, () => void]>)("aren't recorded when %s", async (_case, arrange) => {
		arrange();
		const { resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		await expect(resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1", keyId: "key_1" }))
			.resolves.toMatchObject({ captureEnabled: false, recordZeroDataRetentionSkip: false });
	});

	it("are recorded for a request that asks for ZDR even when the key's policy can't be read", async () => {
		state.keyPolicy = new Error("kv down");
		const { resolveGatewayIoLoggingPolicy } = await import("./io-logging");

		await expect(resolveGatewayIoLoggingPolicy({ workspaceId: "workspace_1", keyId: "key_1", zeroDataRetention: true }))
			.resolves.toMatchObject({ captureEnabled: false, recordZeroDataRetentionSkip: true });
	});

	it("hold the reason and no content, and read back as the zero_data_retention reason code", async () => {
		const { gatewayIoLogSkipReason, recordGatewayIoLogZeroDataRetentionSkip } = await import("./io-logging");

		await recordGatewayIoLogZeroDataRetentionSkip({ requestId: "req_zdr", workspaceId: "workspace_1" });

		expect(state.metadataRows).toEqual([{
			workspace_id: "workspace_1",
			request_id: "req_zdr",
			io_log_status: "not_enabled",
			io_log_error: "Skipped: zero data retention is required for this request",
		}]);
		expect(state.bucket.put).not.toHaveBeenCalled();
		expect(gatewayIoLogSkipReason(state.metadataRows[0]!)).toBe("zero_data_retention");
		expect(gatewayIoLogSkipReason({ io_log_status: "not_enabled", io_log_error: null })).toBeNull();
		expect(gatewayIoLogSkipReason({
			io_log_status: "missing_bucket",
			io_log_error: "Not stored: request contents aren't kept for requests served by regional endpoints",
		})).toBeNull();
	});
});

describe("keyNeverStoresContent", () => {
	beforeEach(() => {
		state.keyPolicy = { privacyZdrOnly: false };
		vi.resetModules();
	});

	it("uses what the request context already knows", async () => {
		state.keyPolicy = new Error("must not be read");
		const { keyNeverStoresContent } = await import("./io-logging");

		await expect(keyNeverStoresContent({ workspaceId: "workspace_1", keyId: "key_1", known: true })).resolves.toBe(true);
		await expect(keyNeverStoresContent({ workspaceId: "workspace_1", keyId: "key_1", known: false })).resolves.toBe(false);
	});

	it("reads the key's policy for requests that failed before routing", async () => {
		const { keyNeverStoresContent } = await import("./io-logging");

		state.keyPolicy = { privacyZdrOnly: false, neverStoreContent: true };
		await expect(keyNeverStoresContent({ workspaceId: "workspace_1", keyId: "key_agent" })).resolves.toBe(true);
		state.keyPolicy = { privacyZdrOnly: false };
		await expect(keyNeverStoresContent({ workspaceId: "workspace_1", keyId: "key_2" })).resolves.toBe(false);
	});

	it("has nothing to look up without a key or a workspace", async () => {
		state.keyPolicy = new Error("must not be read");
		const { keyNeverStoresContent } = await import("./io-logging");

		await expect(keyNeverStoresContent({ workspaceId: "workspace_1", keyId: null })).resolves.toBe(false);
		await expect(keyNeverStoresContent({ workspaceId: "unknown", keyId: "key_1" })).resolves.toBe(false);
	});

	it("counts an unreadable policy as never store", async () => {
		state.keyPolicy = new Error("kv down");
		const { keyNeverStoresContent } = await import("./io-logging");

		await expect(keyNeverStoresContent({ workspaceId: "workspace_1", keyId: "key_1" })).resolves.toBe(true);
	});

	it("reads ZDR diagnostics from a guardrail rejection's error body", async () => {
		const { persistGatewayIoLog } = await import("./io-logging");

		const result = await persistGatewayIoLog({
			requestId: "req_rejected",
			workspaceId: "workspace_1",
			success: false,
			metadata: { routing_diagnostics: null },
			gatewayResponse: { error: "guardrail_blocked", routing_diagnostics: { workspacePolicy: { privacyZdrOnly: true } } },
		});

		expect(result.io_log_status).toBe("not_enabled");
		expect(state.bucket.put).not.toHaveBeenCalled();
	});
});

describe("keyKeepsContentOutOfTelemetry", () => {
	beforeEach(() => {
		state.keyPolicy = { privacyZdrOnly: false };
		vi.resetModules();
	});

	it("uses what the request context already knows", async () => {
		state.keyPolicy = new Error("must not be read");
		const { keyKeepsContentOutOfTelemetry } = await import("./io-logging");

		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "workspace_1", keyId: "key_1", known: true })).resolves.toBe(true);
		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "workspace_1", keyId: "key_1", known: false })).resolves.toBe(false);
	});

	it("keeps content out under zero data retention, which never_store_content alone does not cover", async () => {
		const { keyKeepsContentOutOfTelemetry, keyNeverStoresContent } = await import("./io-logging");

		// ZDR from the workspace setting or one of the key's guardrails (fetchWorkspacePolicy merges both).
		state.keyPolicy = { privacyZdrOnly: true, neverStoreContent: false };
		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "workspace_1", keyId: "key_zdr" })).resolves.toBe(true);
		// Broadcasts to the customer's own destination still follow never_store_content only.
		await expect(keyNeverStoresContent({ workspaceId: "workspace_1", keyId: "key_zdr" })).resolves.toBe(false);

		state.keyPolicy = { privacyZdrOnly: false, neverStoreContent: true };
		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "workspace_1", keyId: "key_agent" })).resolves.toBe(true);
		state.keyPolicy = { privacyZdrOnly: false, neverStoreContent: false };
		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "workspace_1", keyId: "key_2" })).resolves.toBe(false);
	});

	it("has nothing to look up without a key or a workspace, and counts an unreadable policy as keep out", async () => {
		state.keyPolicy = new Error("must not be read");
		const { keyKeepsContentOutOfTelemetry } = await import("./io-logging");

		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "workspace_1", keyId: null })).resolves.toBe(false);
		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "unknown", keyId: "key_1" })).resolves.toBe(false);
		await expect(keyKeepsContentOutOfTelemetry({ workspaceId: "workspace_1", keyId: "key_1" })).resolves.toBe(true);
	});
});
