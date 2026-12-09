import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	deviceRow: null as Record<string, unknown> | null,
	authorizationRow: null as Record<string, unknown> | null,
	authorizationCodeRow: null as Record<string, unknown> | null,
	client: { id: "phaseo_cli", name: "Phaseo CLI", client_type: "public" } as Record<string, unknown>,
	updateResult: null as Record<string, unknown> | null,
	updatePayloads: [] as Array<Record<string, unknown>>,
	updateFilters: [] as Array<Array<{ column: string; value: unknown }>>,
	issuedTokenPairs: [] as Array<Record<string, unknown>>,
	issuedManagedKeys: [] as Array<Record<string, unknown>>,
	registeredClients: [] as Array<Record<string, unknown>>,
	consentParams: null as string | null,
	oauthAuth: { ok: false, reason: "invalid_token" } as Record<string, unknown>,
	pollStatus: "ok" as string,
	displayName: null as string | null,
	memberships: [] as Array<{ workspace_id: string }>,
	insertedCodes: [] as Array<Record<string, unknown>>,
	issuedCliMcpTokens: [] as Array<Record<string, unknown>>,
	cliMcpClaims: null as Record<string, unknown> | null,
}));

const FUTURE_EXPIRES_AT = "2999-01-01T00:00:00.000Z";

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			...headers,
		},
	});
}

vi.mock("@/runtime/env", () => ({
	getBindings: () => ({ PHASEO_MCP_RESOURCE_SERVER_SECRET: "s".repeat(64) }),
	getSupabaseAdmin: () => ({
		auth: {
			admin: {
				getUserById: async () => ({
					data: {
						user: {
							email: "user@example.com",
							user_metadata: { full_name: "Phaseo User", avatar_url: "https://lh3.googleusercontent.com/a/photo" },
						},
					},
				}),
			},
		},
		rpc: async () => ({ data: state.pollStatus, error: null }),
		from(table: string) {
			if (table === "users") {
				return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { display_name: state.displayName ?? null }, error: null }) }) }) };
			}
			if (table === "oauth_clients") {
				return {
					insert: async (payload: Record<string, unknown>) => {
						state.registeredClients.push(payload);
						return { error: null };
					},
				};
			}
			if (table === "workspace_members") {
				return { select: () => ({ eq: () => ({ in: async () => ({ data: state.memberships, error: null }) }) }) };
			}
			if (table === "oauth_authorization_codes") {
				return {
					insert: async (payload: Record<string, unknown>) => {
						state.insertedCodes.push(payload);
						return { error: null };
					},
					select: () => ({
						in: () => ({
							eq: () => ({
								maybeSingle: async () => ({ data: state.authorizationCodeRow, error: null }),
							}),
						}),
					}),
				};
			}
			if (table === "oauth_authorizations") {
				return {
					select: () => ({
						eq: () => ({
							eq: () => ({
								eq: () => ({
									maybeSingle: async () => ({ data: state.authorizationRow, error: null }),
								}),
							}),
						}),
					}),
				};
			}
			if (table !== "oauth_device_codes") throw new Error(`Unexpected table: ${table}`);
			return {
				select: () => ({
					in: () => ({
						eq: () => ({
							maybeSingle: async () => ({ data: state.deviceRow, error: null }),
						}),
						maybeSingle: async () => ({ data: state.deviceRow, error: null }),
					}),
					eq: () => ({
						eq: () => ({
							maybeSingle: async () => ({ data: state.deviceRow, error: null }),
						}),
						maybeSingle: async () => ({ data: state.deviceRow, error: null }),
					}),
				}),
				update: (payload: Record<string, unknown>) => {
					state.updatePayloads.push(payload);
					const filters: Array<{ column: string; value: unknown }> = [];
					state.updateFilters.push(filters);
					return {
						eq(column: string, value: unknown) {
							filters.push({ column, value });
							return this;
						},
						is(column: string, value: unknown) {
							filters.push({ column, value });
							return this;
						},
						select() {
							return this;
						},
						maybeSingle: async () => ({ data: state.updateResult, error: null }),
					};
				},
			};
		},
	}),
}));

vi.mock("@/routes/utils", () => ({
	json,
	withRuntime: (handler: (req: Request) => Promise<Response>) => async (c: any) => handler(c.req.raw),
}));

vi.mock("@/pipeline/before/auth", () => ({
	authenticateManagement: vi.fn(async () => state.oauthAuth),
}));

vi.mock("@/lib/oauth/service", () => ({
	CLI_CLIENT_ID: "phaseo_cli",
	CLI_DEFAULT_SCOPES: ["openid"],
	DESKTOP_CLIENT_ID: "phaseo_desktop",
	assertRedirectAllowed: vi.fn(() => true),
	authorizationConsentUrl: vi.fn((params: URLSearchParams) => {
		state.consentParams = params.toString();
		return "https://example.com/consent";
	}),
	bearerToken: vi.fn(() => "user-session"),
	claimsScopes: vi.fn(() => []),
	createOpaqueCode: vi.fn(() => "opaque-code"),
	createUserCode: vi.fn(() => "ABCD-EFGH"),
	defaultDeviceIntervalSeconds: vi.fn(() => 5),
	desktopKeyWorkspace: vi.fn(async (_userId: string, requested?: string | null) => requested ?? "00000000-0000-4000-8000-000000000001"),
	deviceExpiresInSeconds: vi.fn(() => 600),
	filterAllowedScopes: vi.fn((client, scopes) => {
		const allowedScopes = Array.isArray(client?.allowed_scopes)
			? new Set(client.allowed_scopes.map(String))
			: null;
		return allowedScopes ? scopes.filter((scope: string) => allowedScopes.has(scope)) : scopes;
	}),
	getApiBaseUrl: vi.fn(() => "https://api.example.com"),
	getGatewayOAuthResource: vi.fn(() => "https://api.example.com/v1"),
	getIssuer: vi.fn(() => "https://api.example.com/oauth"),
	getLocalJwks: vi.fn(async () => ({ keys: [] })),
	getActiveOAuthWorkspaceScopes: vi.fn(async () => (
		state.authorizationRow && state.authorizationRow.revoked_at == null
			? (state.authorizationRow.scopes as string[] | undefined) ?? []
			: null
	)),
	issueCliMcpAccessToken: vi.fn(async (input: Record<string, unknown>) => {
		state.issuedCliMcpTokens.push(input);
		return { access_token: "cli-mcp-jwt", token_type: "Bearer", expires_in: 900, scope: (input.scopes as string[]).join(" ") };
	}),
	validateCliMcpAccessToken: vi.fn(async () => state.cliMcpClaims),
	getSupabaseActor: vi.fn(async () => ({ userId: "user_1" })),
	hashOAuthSecret: vi.fn(async (value: string) => `hash:${value}`),
	hashOAuthSecretCandidates: vi.fn(async (value: string) => [`hash:${value}`]),
	hasActiveOAuthWorkspaceAccess: vi.fn(async () => Boolean(
		state.authorizationRow && state.authorizationRow.revoked_at == null,
	)),
	issueDesktopSessionKey: vi.fn(async (args: { workspaceId: string }) => (args.workspaceId === "00000000-0000-4000-8000-00000000dead"
		? null
		: { key: "phaseo_v1_sk_desktop", expiresAt: "2999-01-01T00:00:00.000Z", scopes: ["gateway:access", "models:read"] })),
	issueTokenPairForGrant: vi.fn(async (_grant: Record<string, unknown>, input: Record<string, unknown>) => {
		state.issuedTokenPairs.push(input);
		return { access_token: "token" };
	}),
	issueOAuthManagedKeyForAuthorizationCode: vi.fn(async (_grantId: string, input: Record<string, unknown>) => {
		state.issuedManagedKeys.push(input);
		return { ok: true, tokens: { access_token: "phaseo_v1_sk_test", token_type: "Bearer" } };
	}),
	issueMcpUpstreamToken: vi.fn(async () => ({ access_token: "upstream-jwt", token_type: "Bearer", expires_in: 300 })),
	isGatewayOAuthResource: vi.fn((resource: string | null | undefined) => {
		if (!resource) return false;
		const candidate = new URL(resource);
		candidate.pathname = candidate.pathname.replace(/\/+$/, "") || "/";
		return candidate.toString() === "https://api.example.com/v1";
	}),
	isValidPkceChallenge: vi.fn((value: string) => /^[A-Za-z0-9_-]{43}$/.test(value)),
	isFirstPartyCliClient: vi.fn((clientId: string) => clientId === "phaseo_cli" || clientId === "aistats_cli"),
	isReservedOAuthClientName: vi.fn((value: string) => /\b(?:phaseo|ai[\s_-]*stats)\b/i.test(value.normalize("NFKC"))),
	isThirdPartyOAuthEnabled: vi.fn(() => true),
	loadOAuthClient: vi.fn(async () => state.client),
	makeAuthCodeExpiry: vi.fn(() => "2026-06-10T16:00:00.000Z"),
	makeDeviceCodeExpiry: vi.fn(() => "2026-06-10T16:00:00.000Z"),
	normalizeScopes: vi.fn((raw, fallback) => {
		if (Array.isArray(raw)) return raw.map(String);
		if (typeof raw === "string" && raw.trim()) return raw.trim().split(/[\s,]+/);
		return fallback ?? [];
	}),
	normalizeUserCode: vi.fn((value: string) => value.trim().toUpperCase()),
	parseTokenRequestBody: vi.fn((raw: string) => (raw ? JSON.parse(raw) : {})),
	renewDesktopKey: vi.fn(async (keyId: string) => (keyId === "key_desktop" ? { expiresAt: "2999-01-01T00:00:00.000Z" } : null)),
	revokeToken: vi.fn(async () => undefined),
	rotateRefreshToken: vi.fn(async () => ({ ok: false, reason: "invalid_grant" })),
	validateLocalAccessToken: vi.fn(async () => ({ valid: false })),
	verificationUriFor: vi.fn(() => "https://phaseo.app/activate"),
	verifyPkce: vi.fn(async () => true),
	ensureGrant: vi.fn(async () => undefined),
	ensureGrants: vi.fn(async () => undefined),
	verifyClientSecret: vi.fn(async () => true),
}));

describe("OAuth route security", () => {
	it("blocks direct device approval from an MFA account with an aal1 session", async () => {
		const service = await import("@/lib/oauth/service");
		vi.mocked(service.getSupabaseActor).mockResolvedValueOnce({ userId: "user_1", mfaRequired: true, assuranceLevel: "aal1" });
		state.deviceRow = { id: "device_1", client_id: "phaseo_cli", scopes: ["openid"], status: "pending", expires_at: FUTURE_EXPIRES_AT };
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/device/activate", {
			method: "POST", headers: { authorization: "Bearer user-session", "content-type": "application/json" },
			body: JSON.stringify({ user_code: "ABCD-EFGH", action: "approve", workspace_id: "workspace_1" }),
		});
		expect(response.status).toBe(403);
		expect(state.updatePayloads).toEqual([]);
	});
	beforeEach(() => {
		state.deviceRow = null;
		state.authorizationRow = null;
		state.authorizationCodeRow = null;
		state.displayName = null;
		state.client = { id: "phaseo_cli", name: "Phaseo CLI", client_type: "public" };
		state.updateResult = null;
		state.updatePayloads.length = 0;
		state.updateFilters.length = 0;
		state.issuedTokenPairs.length = 0;
		state.issuedManagedKeys.length = 0;
		state.registeredClients.length = 0;
		state.issuedCliMcpTokens.length = 0;
		state.cliMcpClaims = null;
		state.consentParams = null;
		state.oauthAuth = { ok: false, reason: "invalid_token" };
		state.pollStatus = "ok";
		state.memberships = [];
		state.insertedCodes.length = 0;
		vi.resetModules();
	});

	it("allows browser-based OAuth clients to preflight token requests", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "OPTIONS",
			headers: {
				origin: "http://localhost:6274",
				"access-control-request-method": "POST",
				"access-control-request-headers": "content-type",
			},
		});

		expect(response.status).toBe(204);
		expect(response.headers.get("access-control-allow-origin")).toBe("*");
		expect(response.headers.get("access-control-allow-methods")).toContain("POST");
		expect(response.headers.get("access-control-allow-headers")).toContain("Content-Type");
		expect(response.headers.get("access-control-allow-headers")).toContain("MCP-Protocol-Version");
	});

	it("allows browser-based MCP clients to discover root OAuth metadata", async () => {
		const { rootRouter } = await import("./root");
		const preflight = await rootRouter.request(
			"https://example.com/.well-known/oauth-authorization-server/oauth",
			{
				method: "OPTIONS",
				headers: {
					origin: "http://localhost:6284",
					"access-control-request-method": "GET",
					"access-control-request-headers": "mcp-protocol-version",
				},
			},
		);

		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
		expect(preflight.headers.get("access-control-allow-headers")).toContain("MCP-Protocol-Version");

		const metadata = await rootRouter.request(
			"https://example.com/.well-known/oauth-authorization-server/oauth",
			{ headers: { origin: "http://localhost:6284" } },
		);

		expect(metadata.status).toBe(200);
		expect(metadata.headers.get("access-control-allow-origin")).toBe("*");
		expect(await metadata.json()).toMatchObject({
			issuer: "https://api.example.com/oauth",
			authorization_endpoint: "https://api.example.com/oauth/authorize",
			token_endpoint: "https://api.example.com/oauth/token",
			authorization_response_iss_parameter_supported: true,
		});
	});

	it("binds authorization responses to the advertised issuer", async () => {
		const { authorizationSuccessUrl } = await import("./oauth");
		const redirect = new URL(authorizationSuccessUrl(
			"https://client.example/callback",
			"authorization-code",
			"opaque-state",
		));

		expect(redirect.searchParams.get("code")).toBe("authorization-code");
		expect(redirect.searchParams.get("iss")).toBe("https://api.example.com/oauth");
		expect(redirect.searchParams.get("state")).toBe("opaque-state");
	});

	it("does not let device-code denial overwrite a code that is no longer pending", async () => {
		state.deviceRow = {
			id: "device_1",
			client_id: "phaseo_cli",
			scopes: ["openid"],
			status: "approved",
			expires_at: FUTURE_EXPIRES_AT,
		};

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/device/activate", {
			method: "POST",
			headers: {
				authorization: "Bearer user-session",
				"content-type": "application/json",
			},
			body: JSON.stringify({ user_code: "ABCD-EFGH", action: "deny" }),
		});
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body).toMatchObject({ error: "invalid_grant" });
		expect(state.updatePayloads).toEqual([]);
		expect(state.updateFilters).toEqual([]);
	});

	it("rejects oversized OAuth request bodies before parsing them", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"content-length": "16385",
			},
			body: "{}",
		});

		expect(response.status).toBe(413);
		expect(response.headers.get("access-control-allow-origin")).toBe("*");
		await expect(response.json()).resolves.toMatchObject({ error: "invalid_request" });
	});

	it("reserves device authorization for the first-party CLI", async () => {
		state.client = { id: "third_party", name: "Third Party", client_type: "public" };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/device/code", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ client_id: "third_party", scope: "openid" }),
		});

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			error: "invalid_client",
			error_description: "Device authorization is only available to the Phaseo CLI",
		});
	});

	it("returns slow_down when the atomic device poll check rejects the cadence", async () => {
		state.deviceRow = {
			id: "device_1",
			client_id: "phaseo_cli",
			status: "pending",
			expires_at: FUTURE_EXPIRES_AT,
		};
		state.pollStatus = "slow_down";

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				client_id: "phaseo_cli",
				device_code: "device-code",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "slow_down" });
	});

	it("does not issue a device token when the approval grant is missing", async () => {
		state.deviceRow = {
			id: "device_1",
			client_id: "phaseo_cli",
			user_id: "user_1",
			workspace_id: "ws_1",
			scopes: ["openid"],
			status: "approved",
			expires_at: FUTURE_EXPIRES_AT,
			consumed_at: null,
		};

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				device_code: "device-code",
				client_id: "phaseo_cli",
			}),
		});
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body).toMatchObject({ error: "invalid_grant" });
		expect(state.issuedTokenPairs).toEqual([]);
		expect(state.updatePayloads).toEqual([]);
	});

	it("issues a device token when the approved code has an active grant", async () => {
		state.deviceRow = {
			id: "device_1",
			client_id: "phaseo_cli",
			user_id: "user_1",
			workspace_id: "ws_1",
			scopes: ["openid"],
			status: "approved",
			expires_at: FUTURE_EXPIRES_AT,
			consumed_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };
		state.updateResult = { id: "device_1" };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				device_code: "device-code",
				client_id: "phaseo_cli",
			}),
		});
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(body).toMatchObject({ access_token: "token" });
		expect(state.issuedTokenPairs).toEqual([
			{
				userId: "user_1",
				workspaceId: "ws_1",
				clientId: "phaseo_cli",
				scopes: ["openid"],
			},
		]);
	});

	it("does not exchange a legacy third-party device code for a refreshable session", async () => {
		state.client = { id: "third_party", name: "Third Party", client_type: "public" };
		state.deviceRow = {
			id: "device_third_party",
			client_id: "third_party",
			user_id: "user_1",
			workspace_id: "ws_1",
			scopes: ["openid"],
			status: "approved",
			expires_at: FUTURE_EXPIRES_AT,
			consumed_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				device_code: "device-code",
				client_id: "third_party",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_grant",
			error_description: "Device authorization is only available to the Phaseo CLI",
		});
		expect(state.issuedTokenPairs).toEqual([]);
	});

	it("keeps browser-based CLI login on a refreshable token pair", async () => {
		state.authorizationCodeRow = {
			id: "authorization_code_1",
			client_id: "phaseo_cli",
			user_id: "user_1",
			workspace_id: "ws_1",
			redirect_uri: "http://127.0.0.1:8976/callback",
			scopes: ["openid"],
			code_challenge: "challenge",
			code_challenge_method: "S256",
			expires_at: FUTURE_EXPIRES_AT,
			used_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "authorization_code",
				client_id: "phaseo_cli",
				code: "authorization-code",
				redirect_uri: "http://127.0.0.1:8976/callback",
				code_verifier: "verifier",
			}),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ access_token: "token" });
		expect(state.issuedTokenPairs).toContainEqual({
			userId: "user_1",
			workspaceId: "ws_1",
			clientId: "phaseo_cli",
			scopes: ["openid"],
		});
		expect(state.issuedManagedKeys).toEqual([]);
	});

	it("issues a managed key only for a third-party PKCE client", async () => {
		state.client = { id: "third_party", name: "Third Party", client_type: "confidential" };
		state.authorizationCodeRow = {
			id: "authorization_code_2",
			client_id: "third_party",
			user_id: "user_1",
			workspace_id: "ws_1",
			redirect_uri: "https://example.com/callback",
			scopes: ["gateway:access", "models:read"],
			code_challenge: "challenge",
			code_challenge_method: "S256",
			expires_at: FUTURE_EXPIRES_AT,
			used_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "authorization_code",
				client_id: "third_party",
				code: "authorization-code",
				redirect_uri: "https://example.com/callback",
				code_verifier: "verifier",
			}),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ access_token: "phaseo_v1_sk_test" });
		expect(state.issuedTokenPairs).toEqual([]);
		expect(state.issuedManagedKeys).toContainEqual({
			userId: "user_1",
			workspaceId: "ws_1",
			clientId: "third_party",
			scopes: ["gateway:access", "models:read"],
		});
	});

	it("refuses the exchange with a clear error when the app's key in the workspace is paused", async () => {
		const service = await import("@/lib/oauth/service");
		vi.mocked(service.issueOAuthManagedKeyForAuthorizationCode).mockResolvedValueOnce({ ok: false, reason: "key_inactive" });
		state.client = { id: "third_party", name: "Third Party", client_type: "public" };
		state.authorizationCodeRow = {
			id: "authorization_code_paused",
			client_id: "third_party",
			user_id: "user_1",
			workspace_id: "ws_1",
			redirect_uri: "https://example.com/callback",
			scopes: ["gateway:access"],
			code_challenge: "challenge",
			code_challenge_method: "S256",
			expires_at: FUTURE_EXPIRES_AT,
			used_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "authorization_code",
				client_id: "third_party",
				code: "authorization-code",
				redirect_uri: "https://example.com/callback",
				code_verifier: "verifier",
			}),
		});

		expect(response.status).toBe(400);
		const body = await response.json() as { error: string; error_description: string };
		expect(body.error).toBe("invalid_grant");
		expect(body.error_description).toContain("paused");
		expect(body).not.toHaveProperty("access_token");
	});

	it("reports a revocation the database could not store instead of claiming success", async () => {
		const service = await import("@/lib/oauth/service");
		vi.mocked(service.revokeToken).mockRejectedValueOnce(new Error("connection reset"));
		const { oauthRouter } = await import("./oauth");

		const response = await oauthRouter.request("https://example.com/revoke", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ token: "refresh-token" }),
		});

		expect(response.status).toBe(500);
		await expect(response.json()).resolves.toMatchObject({ error: "server_error" });
	});

	it("rejects Gateway API resource authorization without gateway access consent", async () => {
		state.client = { id: "third_party", name: "Third Party", client_type: "public" };
		const challenge = "a".repeat(43);
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request(
			`https://example.com/authorize?client_id=third_party&redirect_uri=${encodeURIComponent("https://example.com/callback")}&response_type=code&scope=models%3Aread&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent("https://api.example.com/v1/")}`,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_scope",
			error_description: "gateway:access is required for third-party OAuth",
		});
	});

	it("blocks OAuth consent approval from an MFA account with an aal1 session", async () => {
		const service = await import("@/lib/oauth/service");
		vi.mocked(service.getSupabaseActor).mockResolvedValueOnce({ userId: "user_1", mfaRequired: true, assuranceLevel: "aal1" } as never);
		state.client = { id: "dynamic_mcp", name: "Claude", client_type: "public", registration_source: "dynamic", allowed_scopes: ["models:read"] };
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/authorize/approve", {
			method: "POST",
			headers: { authorization: "Bearer user-session", "content-type": "application/json" },
			body: JSON.stringify({
				client_id: "dynamic_mcp",
				redirect_uri: "https://example.com/callback",
				primary_workspace_id: "ws_1",
				scopes: ["models:read", "keys:write"],
				code_challenge: "a".repeat(43),
				code_challenge_method: "S256",
				resource: "https://mcp.phaseo.app/mcp",
			}),
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "access_denied" });
		expect(vi.mocked(service.ensureGrants)).not.toHaveBeenCalled();
	});

	describe("monthly spending limit on consent", () => {
		const approve = async (extra: Record<string, unknown>) => {
			const { oauthRouter } = await import("./oauth");
			return oauthRouter.request("https://example.com/authorize/approve", {
				method: "POST",
				headers: { authorization: "Bearer user-session", "content-type": "application/json" },
				body: JSON.stringify({
					client_id: state.client.id,
					redirect_uri: "https://example.com/callback",
					primary_workspace_id: "ws_1",
					scopes: ["gateway:access", "models:read"],
					code_challenge: "a".repeat(43),
					code_challenge_method: "S256",
					...extra,
				}),
			});
		};

		beforeEach(() => {
			state.client = { id: "partner_app", name: "Partner App", client_type: "public", is_first_party: false };
			state.memberships = [{ workspace_id: "ws_1" }];
		});

		it("stores the chosen limit with this consent's authorization code, for the active workspace", async () => {
			const response = await approve({ monthly_limit_cost_nanos: 35_000_000_000 });

			expect(response.status).toBe(200);
			expect(state.insertedCodes).toEqual([expect.objectContaining({
				client_id: "partner_app",
				user_id: "user_1",
				workspace_id: "ws_1",
				key_monthly_limit_cost_nanos: 35_000_000_000,
			})]);
		});

		it("keeps each approval's amount with its own code when two are in flight", async () => {
			expect((await approve({ monthly_limit_cost_nanos: 10_000_000_000 })).status).toBe(200);
			expect((await approve({ monthly_limit_cost_nanos: 30_000_000_000 })).status).toBe(200);

			expect(state.insertedCodes.map((code) => code.key_monthly_limit_cost_nanos)).toEqual([10_000_000_000, 30_000_000_000]);
		});

		it("stores no limit as 0, and $20 a month when the consent page sent none", async () => {
			expect((await approve({ monthly_limit_cost_nanos: 0 })).status).toBe(200);
			expect((await approve({})).status).toBe(200);
			expect(state.insertedCodes.map((code) => code.key_monthly_limit_cost_nanos)).toEqual([0, 20_000_000_000]);
		});

		it("rejects a limit that isn't a whole number of nanodollars in range, before granting anything", async () => {
			const service = await import("@/lib/oauth/service");
			vi.mocked(service.ensureGrants).mockClear();
			for (const value of [-1, 1.5, "20", 1_000_000_000_000_001]) {
				const response = await approve({ monthly_limit_cost_nanos: value });
				expect(response.status).toBe(400);
				expect(await response.json()).toMatchObject({ error: "invalid_request" });
			}
			expect(vi.mocked(service.ensureGrants)).not.toHaveBeenCalled();
			expect(state.insertedCodes).toEqual([]);
		});

		it("sets no limit for first-party apps", async () => {
			state.client = { id: "phaseo_cli", name: "Phaseo CLI", client_type: "public", is_first_party: true };
			const response = await approve({ scopes: ["openid", "models:read"] });

			expect(response.status).toBe(200);
			expect(state.insertedCodes).toHaveLength(1);
			expect(state.insertedCodes[0]).not.toHaveProperty("key_monthly_limit_cost_nanos");
		});
	});

	it("rejects Gateway API resource approval without gateway access consent", async () => {
		state.client = { id: "third_party", name: "Third Party", client_type: "public" };
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/authorize/approve", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_id: "third_party",
				redirect_uri: "https://example.com/callback",
				primary_workspace_id: "ws_1",
				scopes: ["models:read"],
				code_challenge: "a".repeat(43),
				code_challenge_method: "S256",
				resource: "https://api.example.com/v1",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_scope",
			error_description: "gateway:access is required for third-party OAuth",
		});
	});

	it("does not exchange a Gateway API resource grant without gateway access consent", async () => {
		state.client = { id: "third_party", name: "Third Party", client_type: "confidential" };
		state.authorizationCodeRow = {
			id: "authorization_code_gateway_resource",
			client_id: "third_party",
			user_id: "user_1",
			workspace_id: "ws_1",
			redirect_uri: "https://example.com/callback",
			scopes: ["models:read"],
			resource: "https://api.example.com/v1/",
			code_challenge: "challenge",
			code_challenge_method: "S256",
			expires_at: FUTURE_EXPIRES_AT,
			used_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "authorization_code",
				client_id: "third_party",
				code: "authorization-code",
				redirect_uri: "https://example.com/callback",
				code_verifier: "verifier",
				resource: "https://api.example.com/v1/",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_scope",
			error_description: "gateway:access consent is required for a delegated key",
		});
		expect(state.issuedManagedKeys).toEqual([]);
	});

	it("does not issue a delegated key from identity-only consent", async () => {
		state.client = { id: "third_party", name: "Third Party", client_type: "confidential" };
		state.authorizationCodeRow = {
			id: "authorization_code_identity_only",
			client_id: "third_party",
			user_id: "user_1",
			workspace_id: "ws_1",
			redirect_uri: "https://example.com/callback",
			scopes: ["openid"],
			code_challenge: "challenge",
			code_challenge_method: "S256",
			expires_at: FUTURE_EXPIRES_AT,
			used_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };

		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "authorization_code",
				client_id: "third_party",
				code: "authorization-code",
				redirect_uri: "https://example.com/callback",
				code_verifier: "verifier",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_scope",
			error_description: "gateway:access consent is required for a delegated key",
		});
		expect(state.issuedManagedKeys).toEqual([]);
	});

	it("accepts an explicit inference scope without broadening default clients", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Model comparison", redirect_uris: ["https://chatgpt.com/aip/callback"], scope: "models:read pricing:read gateway:access", token_endpoint_auth_method: "none" }) });
		expect(response.status).toBe(201);
		expect(state.registeredClients[0]?.allowed_scopes).toEqual(["models:read", "pricing:read", "gateway:access"]);
	});

	it("rejects privileged scopes for an unverified dynamically registered client", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "ChatGPT",
				redirect_uris: ["https://chatgpt.com/aip/callback"],
				scope: "openid gateway:access me:read keys:read keys:write keys:delete workspaces:write presets:delete settings:write guardrails:write management_keys:delete oauth_clients:write",
				token_endpoint_auth_method: "none",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_scope",
			error_description: "Dynamically registered MCP clients cannot request administrative access",
		});
		expect(state.registeredClients).toEqual([]);
	});

	it("narrows broad authorization requests for a resource-bound MCP client", async () => {
		const mcpScopes = [
			"models:read",
			"providers:read",
			"pricing:read",
			"credits:read",
			"activity:read",
			"analytics:read",
			"generations:read",
		];
		state.client = {
			id: "dynamic_mcp_client",
			name: "Codex",
			client_type: "public",
			registration_source: "dynamic",
			allowed_scopes: mcpScopes,
		};
		const requestedScopes = [
			"openid",
			"profile",
			"email",
			"gateway:access",
			...mcpScopes,
			"workspaces:read",
			"workspaces:write",
			"keys:read",
			"keys:write",
		];
		const challenge = "a".repeat(43);
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request(
			`https://example.com/authorize?client_id=dynamic_mcp_client&redirect_uri=${encodeURIComponent("http://127.0.0.1:64726/callback/test")}&response_type=code&scope=${encodeURIComponent(requestedScopes.join(" "))}&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent("https://mcp.phaseo.app/mcp")}`,
		);

		expect(response.status).toBe(302);
		expect(new URLSearchParams(state.consentParams ?? "").get("scope")).toBe(mcpScopes.join(" "));
	});

	it("does not narrow broad authorization requests for developer clients", async () => {
		state.client = {
			id: "developer_client",
			name: "Developer client",
			client_type: "public",
			registration_source: "developer",
			allowed_scopes: ["models:read"],
		};
		const challenge = "a".repeat(43);
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request(
			`https://example.com/authorize?client_id=developer_client&redirect_uri=${encodeURIComponent("https://client.example/callback")}&response_type=code&scope=${encodeURIComponent("models:read keys:write")}&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent("https://client.example/resource")}`,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_scope",
			error_description: "One or more requested scopes are not allowed for this client",
		});
	});

	it("narrows full authorization-server scope catalogues to resource-bound MCP scopes", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Codex",
				redirect_uris: ["http://127.0.0.1:54709/callback/test"],
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
				scope: [
					"openid",
					"profile",
					"email",
					"gateway:access",
					"me:read",
					"models:read",
					"providers:read",
					"pricing:read",
					"credits:read",
					"activity:read",
					"analytics:read",
					"generations:read",
					"workspaces:read",
					"workspaces:write",
					"keys:read",
					"keys:write",
				].join(" "),
			}),
		});

		expect(response.status).toBe(201);
		expect(state.registeredClients[0]?.allowed_scopes).toEqual([
			"models:read",
			"providers:read",
			"pricing:read",
			"credits:read",
			"activity:read",
			"analytics:read",
			"generations:read",
		]);
		expect(await response.json()).toMatchObject({
			scope: "models:read providers:read pricing:read credits:read activity:read analytics:read generations:read",
		});
	});

	it("defaults dynamic MCP registration to read-only scopes", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Read-only MCP",
				redirect_uris: ["https://client.example/callback"],
			}),
		});

		expect(response.status).toBe(201);
		expect(state.registeredClients[0]?.allowed_scopes).not.toContain("keys:write");
		expect(state.registeredClients[0]?.allowed_scopes).not.toContain("gateway:access");
		expect(state.registeredClients[0]?.allowed_scopes).toEqual([
			"me:read",
			"models:read",
			"providers:read",
			"pricing:read",
			"credits:read",
			"activity:read",
			"analytics:read",
			"generations:read",
			"workspaces:read",
			"keys:read",
			"presets:read",
			"settings:read",
			"guardrails:read",
			"management_keys:read",
			"oauth_clients:read",
		]);
	});

	it("lets existing dynamic Phaseo MCP clients explicitly step up to inference consent", async () => {
		state.client = { id: "existing_mcp", name: "ChatGPT", client_type: "public", registration_source: "dynamic", allowed_scopes: ["models:read", "pricing:read"] };
		const { oauthRouter, filterMcpAuthorizationScopes } = await import("./oauth");
		const requested = ["models:read", "pricing:read", "gateway:access"];
		const challenge = "a".repeat(43);
		const params = new URLSearchParams({ client_id: "existing_mcp", redirect_uri: "https://chatgpt.com/aip/callback", response_type: "code", scope: requested.join(" "), code_challenge: challenge, code_challenge_method: "S256", resource: "https://mcp.phaseo.app/mcp" });
		const response = await oauthRouter.request(`https://example.com/authorize?${params}`);
		expect(response.status).toBe(302);
		expect(new URLSearchParams(state.consentParams ?? "").get("scope")).toBe(requested.join(" "));
		expect(state.client.allowed_scopes).toEqual(["models:read", "pricing:read"]);
		const client = state.client as Parameters<typeof filterMcpAuthorizationScopes>[0];
		for (const resource of ["https://other.example/mcp", "https://api.example.com/v1", ""]) {
			expect(filterMcpAuthorizationScopes(client, requested, resource)).not.toContain("gateway:access");
		}
		for (const registration_source of ["developer", "cimd", "first_party"] as const) {
			expect(filterMcpAuthorizationScopes({ ...client, registration_source }, requested, params.get("resource")!)).not.toContain("gateway:access");
		}
		expect(filterMcpAuthorizationScopes(client, [...requested, "workspaces:write"], params.get("resource")!)).not.toContain("gateway:access");
		expect(filterMcpAuthorizationScopes(client, ["models:read"], params.get("resource")!)).toEqual(["models:read"]);

		// connections:use steps up the same way, alone or with gateway:access, and only for Phaseo's MCP server.
		const mcpResource = params.get("resource")!;
		expect(filterMcpAuthorizationScopes(client, ["models:read", "connections:use"], mcpResource)).toEqual(["models:read", "connections:use"]);
		expect(filterMcpAuthorizationScopes(client, [...requested, "connections:use"], mcpResource)).toEqual([...requested, "connections:use"]);
		expect(filterMcpAuthorizationScopes(client, ["models:read", "connections:use"], "https://other.example/mcp")).not.toContain("connections:use");
		expect(filterMcpAuthorizationScopes({ ...client, registration_source: "developer" }, ["connections:use"], mcpResource)).not.toContain("connections:use");
		expect(filterMcpAuthorizationScopes(client, ["connections:use", "openid"], mcpResource)).not.toContain("connections:use");
	});

	it("lets existing dynamic Phaseo MCP clients explicitly step up to account-management consent", async () => {
		state.client = { id: "existing_mcp", name: "Claude", client_type: "public", registration_source: "dynamic", allowed_scopes: ["models:read", "pricing:read"] };
		const { oauthRouter, filterMcpAuthorizationScopes } = await import("./oauth");
		const requested = ["models:read", "pricing:read", "keys:read", "keys:write", "keys:delete", "budgets:write", "settings:write"];
		const challenge = "a".repeat(43);
		const params = new URLSearchParams({ client_id: "existing_mcp", redirect_uri: "https://claude.ai/api/mcp/auth_callback", response_type: "code", scope: requested.join(" "), code_challenge: challenge, code_challenge_method: "S256", resource: "https://mcp.phaseo.app/mcp" });
		const response = await oauthRouter.request(`https://example.com/authorize?${params}`);
		expect(response.status).toBe(302);
		expect(new URLSearchParams(state.consentParams ?? "").get("scope")).toBe(requested.join(" "));
		expect(state.client.allowed_scopes).toEqual(["models:read", "pricing:read"]);

		const client = state.client as Parameters<typeof filterMcpAuthorizationScopes>[0];
		const resource = params.get("resource")!;
		// Management scopes are only granted when the client names them for the Phaseo MCP.
		for (const otherResource of ["https://other.example/mcp", "https://api.example.com/v1", ""]) {
			expect(filterMcpAuthorizationScopes(client, requested, otherResource)).toEqual(["models:read", "pricing:read"]);
		}
		for (const registration_source of ["developer", "cimd", "first_party"] as const) {
			expect(filterMcpAuthorizationScopes({ ...client, registration_source }, requested, resource)).toEqual(["models:read", "pricing:read"]);
		}
		// A request that also names a scope outside the MCP list gets no step-up at all.
		for (const outside of ["openid", "workspaces:write", "management_keys:write", "oauth_clients:delete", "presets:delete"]) {
			expect(filterMcpAuthorizationScopes(client, [...requested, outside], resource)).toEqual(["models:read", "pricing:read"]);
		}
		// Asking for read-only scopes never adds management scopes.
		expect(filterMcpAuthorizationScopes(client, ["models:read", "pricing:read"], resource)).toEqual(["models:read", "pricing:read"]);
	});

	it("never stores management write scopes at dynamic registration, which has no resource", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ client_name: "Unbound", redirect_uris: ["https://client.example/callback"], scope: "models:read openid gateway:access keys:write", token_endpoint_auth_method: "none" }),
		});
		expect(response.status).toBe(201);
		expect(state.registeredClients[0]?.allowed_scopes).toEqual(["models:read"]);
		expect(await response.json()).toMatchObject({ scope: "models:read" });
	});

	it("strips stored management write scopes unless the authorization is for the Phaseo MCP resource", async () => {
		const { filterMcpAuthorizationScopes } = await import("./oauth");
		// A client whose stored allowlist already holds a write scope (for example from an older registration).
		const client = { id: "dynamic_mcp", name: "Unbound", client_type: "public", registration_source: "dynamic", allowed_scopes: ["models:read", "gateway:access", "keys:write", "workspaces:read"] } as Parameters<typeof filterMcpAuthorizationScopes>[0];
		for (const resource of ["", "https://other.example/mcp", "https://api.phaseo.app/v1"]) {
			expect(filterMcpAuthorizationScopes(client, ["models:read", "gateway:access", "keys:write"], resource)).toEqual(["models:read", "gateway:access"]);
		}
		// Bound to the MCP but mixed with a scope the MCP does not use.
		expect(filterMcpAuthorizationScopes(client, ["models:read", "keys:write", "workspaces:read"], "https://mcp.phaseo.app/mcp")).toEqual(["models:read", "workspaces:read"]);
		expect(filterMcpAuthorizationScopes(client, ["models:read", "keys:write"], "https://mcp.phaseo.app/mcp")).toEqual(["models:read", "keys:write"]);
	});

	it("rejects an unbound or unrelated authorization request for management write scopes", async () => {
		state.client = { id: "dynamic_mcp", name: "Unbound", client_type: "public", registration_source: "dynamic", allowed_scopes: ["models:read", "gateway:access", "keys:write"] };
		const { oauthRouter } = await import("./oauth");
		for (const resource of [undefined, "https://other.example/mcp"]) {
			const params = new URLSearchParams({ client_id: "dynamic_mcp", redirect_uri: "https://client.example/callback", response_type: "code", scope: "models:read gateway:access keys:write", code_challenge: "a".repeat(43), code_challenge_method: "S256", ...(resource ? { resource } : {}) });
			const response = await oauthRouter.request(`https://example.com/authorize?${params}`);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_scope" });
		}
	});

	it("does not exchange a management grant that is not bound to the Phaseo MCP resource", async () => {
		state.client = { id: "dynamic_mcp", name: "Unbound", client_type: "public", registration_source: "dynamic", allowed_scopes: ["models:read", "gateway:access", "keys:write"] };
		for (const resource of [undefined, "https://other.example/mcp"]) {
			state.issuedManagedKeys.length = 0;
			state.authorizationCodeRow = {
				id: "authorization_code_management",
				client_id: "dynamic_mcp",
				user_id: "user_1",
				workspace_id: "ws_1",
				redirect_uri: "https://client.example/callback",
				scopes: ["models:read", "gateway:access", "keys:write"],
				...(resource ? { resource } : {}),
				code_challenge: "challenge",
				code_challenge_method: "S256",
				expires_at: FUTURE_EXPIRES_AT,
				used_at: null,
			};
			state.authorizationRow = { id: "auth_1", revoked_at: null };
			const { oauthRouter } = await import("./oauth");
			const response = await oauthRouter.request("https://example.com/token", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ grant_type: "authorization_code", client_id: "dynamic_mcp", code: "authorization-code", redirect_uri: "https://client.example/callback", code_verifier: "verifier", ...(resource ? { resource } : {}) }),
			});
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_scope", error_description: "Management scopes are only available on tokens bound to the Phaseo MCP" });
			expect(state.issuedManagedKeys).toEqual([]);
		}
	});

	it("narrows registration to read-only scopes when management scopes come with administrative ones", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ client_name: "Catalogue", redirect_uris: ["https://client.example/callback"], scope: "models:read pricing:read keys:write workspaces:delete", token_endpoint_auth_method: "none" }),
		});
		expect(response.status).toBe(201);
		expect(state.registeredClients[0]?.allowed_scopes).toEqual(["models:read", "pricing:read"]);
	});

	it("classifies legacy loopback registrations as native clients", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Local MCP host",
				redirect_uris: ["http://127.0.0.1:6284/oauth/callback"],
			}),
		});

		expect(response.status).toBe(201);
		await expect(response.json()).resolves.toMatchObject({ application_type: "native" });
	});

	it("rejects web clients that request HTTP loopback redirects", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Invalid web MCP host",
				application_type: "web",
				redirect_uris: ["http://127.0.0.1:6284/oauth/callback"],
			}),
		});

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toMatchObject({ error: "invalid_redirect_uri" });
		expect(state.registeredClients).toEqual([]);
	});

	it("registers dynamic clients for the authorization-code and refresh-token grants it issues", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "MCP Inspector",
				redirect_uris: ["http://localhost:6284/oauth/callback"],
				response_types: ["code"],
				grant_types: ["authorization_code", "refresh_token"],
				token_endpoint_auth_method: "none",
			}),
		});

		expect(response.status).toBe(201);
		await expect(response.json()).resolves.toMatchObject({
			response_types: ["code"],
			grant_types: ["authorization_code", "refresh_token"],
			token_endpoint_auth_method: "none",
		});
	});

	it("rejects unsupported dynamic registration grant types", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Unsupported grant client",
				redirect_uris: ["https://client.example/callback"],
				response_types: ["code"],
				grant_types: ["authorization_code", "client_credentials"],
			}),
		});

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toMatchObject({ error: "invalid_client_metadata" });
		expect(state.registeredClients).toEqual([]);
	});

	it("returns authenticated consent metadata with an explicit dynamic trust source", async () => {
		state.client = {
			id: "dynamic_client",
			name: "Unverified MCP",
			client_type: "public",
			redirect_uris: ["https://client.example/callback"],
			is_first_party: false,
			registration_source: "dynamic",
		};
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/client-metadata?client_id=dynamic_client", {
			headers: { Authorization: "Bearer user-session" },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			client_id: "dynamic_client",
			is_first_party: false,
			registration_source: "dynamic",
		});
	});

	it("rejects control characters in dynamic client metadata", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Bad\nClient",
				redirect_uris: ["https://client.example/callback"],
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_client_metadata" });
	});

	it("rejects reserved Phaseo branding during dynamic registration", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Phaseo Support",
				redirect_uris: ["https://attacker.example/callback"],
			}),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_client_metadata" });
		expect(state.registeredClients).toEqual([]);
	});

	it("advertises dynamic registration and public-client token exchange", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/.well-known/oauth-authorization-server");

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			issuer: "https://api.example.com/oauth",
			registration_endpoint: "https://api.example.com/oauth/register",
			token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
			code_challenge_methods_supported: ["S256"],
		});
	});

	it("rejects unknown or internal scopes during dynamic client registration", async () => {
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/register", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				client_name: "Untrusted client",
				redirect_uris: ["https://example.com/callback"],
				scope: "openid keys:delete internal:admin",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_scope" });
		expect(state.registeredClients).toEqual([]);
	});

	it("serves userinfo for an opaque delegated OAuth access token", async () => {
		state.oauthAuth = {
			ok: true,
			workspaceId: "workspace_1",
			apiKeyId: "key_1",
			apiKeyRef: "oauth_client_1",
			apiKeyKid: "kid_1",
			userId: "user_1",
			authMethod: "oauth",
			oauthClientId: "client_1",
			oauthScopes: ["openid", "profile", "email"],
		};
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/userinfo", {
			headers: { Authorization: "Bearer phaseo_v1_sk_example" },
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			sub: "user_1",
			email: "user@example.com",
			name: "Phaseo User",
			given_name: "Phaseo",
			picture: "https://lh3.googleusercontent.com/a/photo",
			workspace_id: "workspace_1",
			client_id: "client_1",
		});

		// The name set on the profile page wins over the sign-in provider's.
		state.displayName = "  Ada Lovelace  ";
		const renamed = await oauthRouter.request("https://example.com/userinfo", { headers: { Authorization: "Bearer phaseo_v1_sk_example" } });
		expect(await renamed.json()).toMatchObject({ name: "Ada Lovelace", given_name: "Ada" });

		// Without the profile scope, neither the name nor the picture is shared.
		state.oauthAuth = { ...state.oauthAuth, oauthScopes: ["openid", "email"] };
		const narrow = await (await oauthRouter.request("https://example.com/userinfo", { headers: { Authorization: "Bearer phaseo_v1_sk_example" } })).json();
		expect(narrow).not.toHaveProperty("name"); expect(narrow).not.toHaveProperty("given_name"); expect(narrow).not.toHaveProperty("picture");
	});

	it("gives the desktop app a key for the person signed in to it, after two-factor sign-in", async () => {
		const service = await import("@/lib/oauth/service");
		const { oauthRouter } = await import("./oauth");
		const request = (body?: unknown) => oauthRouter.request("https://example.com/desktop/key", {
			method: "POST",
			headers: { authorization: "Bearer user-session", "content-type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const issued = await request();
		expect(issued.status).toBe(200);
		expect(issued.headers.get("Cache-Control")).toBe("no-store");
		expect(await issued.json()).toMatchObject({
			access_token: "phaseo_v1_sk_desktop", token_type: "Bearer", workspace_id: "00000000-0000-4000-8000-000000000001",
			scope: "gateway:access models:read", resource: "https://api.example.com/v1", expires_at: "2999-01-01T00:00:00.000Z",
		});
		const chosen = await request({ workspace_id: "00000000-0000-4000-8000-000000000002" });
		expect(await chosen.json()).toMatchObject({ workspace_id: "00000000-0000-4000-8000-000000000002" });
		expect(vi.mocked(service.issueDesktopSessionKey)).toHaveBeenLastCalledWith({ userId: "user_1", workspaceId: "00000000-0000-4000-8000-000000000002" });

		// Not a member, not a workspace id, no login, or a login that skipped its second factor.
		expect((await request({ workspace_id: "00000000-0000-4000-8000-00000000dead" })).status).toBe(403);
		expect((await request({ workspace_id: "workspace_1" })).status).toBe(400);
		expect((await request({ workspace_id: 7 })).status).toBe(400);
		vi.mocked(service.getSupabaseActor).mockResolvedValueOnce(null);
		expect((await request()).status).toBe(401);
		vi.mocked(service.getSupabaseActor).mockResolvedValueOnce({ userId: "user_1", mfaRequired: true, assuranceLevel: "aal1" } as never);
		const partial = await request();
		expect(partial.status).toBe(401);
		expect(await partial.json()).toMatchObject({ error: "insufficient_user_authentication" });
		vi.mocked(service.getSupabaseActor).mockResolvedValueOnce({ userId: "user_1", mfaRequired: true, assuranceLevel: "aal2" } as never);
		expect((await request()).status).toBe(200);
	});

	it("lets the desktop app ask for connections:use, and nothing else", async () => {
		const service = await import("@/lib/oauth/service");
		const { oauthRouter } = await import("./oauth");
		const request = (body: unknown) => oauthRouter.request("https://example.com/desktop/key", {
			method: "POST",
			headers: { authorization: "Bearer user-session", "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		expect((await request({ scope: "connections:use" })).status).toBe(200);
		expect(vi.mocked(service.issueDesktopSessionKey)).toHaveBeenLastCalledWith({ userId: "user_1", workspaceId: "00000000-0000-4000-8000-000000000001", scopes: ["connections:use"] });
		vi.mocked(service.issueDesktopSessionKey).mockClear();
		for (const scope of ["keys:write", "connections:use gateway:admin"]) {
			const refused = await request({ scope });
			expect(refused.status).toBe(400);
			expect(await refused.json()).toMatchObject({ error: "invalid_scope" });
		}
		expect((await request({ scope: ["connections:use"] })).status).toBe(400);
		expect(vi.mocked(service.issueDesktopSessionKey)).not.toHaveBeenCalled();
	});

	it("renews the desktop app's own delegated key, and nothing else", async () => {
		const desktop = { ok: true, workspaceId: "workspace_1", apiKeyId: "key_desktop", apiKeyRef: "kid_abc", apiKeyKid: "abc", userId: "user_1", authMethod: "oauth", oauthClientId: "phaseo_desktop", oauthScopes: ["gateway:access"] };
		const { oauthRouter } = await import("./oauth");
		const renew = () => oauthRouter.request("https://example.com/desktop/renew", { method: "POST", headers: { Authorization: "Bearer phaseo_v1_sk_example" } });
		state.oauthAuth = desktop;
		const renewed = await renew();
		expect(renewed.status).toBe(200);
		expect(renewed.headers.get("Cache-Control")).toBe("no-store");
		expect(await renewed.json()).toMatchObject({ expires_at: "2999-01-01T00:00:00.000Z", expires_in: expect.any(Number) });
		// Another app's key, a session token, a plain API key, or a key past renewing.
		for (const auth of [
			{ ...desktop, oauthClientId: "client_1" },
			{ ...desktop, apiKeyRef: "oauth_phaseo_desktop" },
			{ ...desktop, authMethod: "api_key" },
			{ ok: false, reason: "key_expired" },
			{ ...desktop, apiKeyId: "key_revoked" },
		]) {
			state.oauthAuth = auth;
			expect((await renew()).status).toBe(401);
		}
	});

	it("binds a delegated access token to the resource echoed at token exchange", async () => {
		state.client = { id: "mcp_client", name: "MCP Client", client_type: "public" };
		state.authorizationCodeRow = {
			id: "authorization_code_resource",
			client_id: "mcp_client",
			user_id: "user_1",
			workspace_id: "ws_1",
			redirect_uri: "https://chatgpt.com/connector/oauth/callback",
			scopes: ["models:read", "pricing:read"],
			code_challenge: "challenge",
			code_challenge_method: "S256",
			resource: "https://mcp.phaseo.app/mcp",
			expires_at: FUTURE_EXPIRES_AT,
			used_at: null,
		};
		state.authorizationRow = { id: "auth_1", revoked_at: null };
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "authorization_code",
				client_id: "mcp_client",
				code: "authorization-code",
				redirect_uri: "https://chatgpt.com/connector/oauth/callback",
				code_verifier: "verifier",
				resource: "https://mcp.phaseo.app/mcp",
			}),
		});

		expect(response.status).toBe(200);
		expect(state.issuedManagedKeys).toContainEqual({
			userId: "user_1",
			workspaceId: "ws_1",
			clientId: "mcp_client",
			scopes: ["models:read", "pricing:read"],
			resource: "https://mcp.phaseo.app/mcp",
		});
	});

	it("exchanges an MCP audience token for a separate short-lived API token", async () => {
		state.oauthAuth = {
			ok: true,
			workspaceId: "workspace_1",
			apiKeyId: "key_1",
			apiKeyRef: "oauth_client_1",
			apiKeyKid: "kid_1",
			userId: "user_1",
			authMethod: "oauth",
			oauthClientId: "client_1",
			oauthScopes: ["openid", "gateway:access", "models:read"],
			oauthResource: "https://mcp.phaseo.app/mcp",
		};
		const credentials = btoa(`phaseo_mcp_resource_server:${"s".repeat(64)}`);
		const { oauthRouter } = await import("./oauth");
		const response = await oauthRouter.request("https://example.com/mcp/token-exchange", {
			method: "POST",
			headers: {
				Authorization: `Basic ${credentials}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				subject_token: "resource-bound-token",
				resource: "https://mcp.phaseo.app/mcp",
			}),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			active: true,
			resource: "https://mcp.phaseo.app/mcp",
			workspace_id: "workspace_1",
			upstream_access_token: "upstream-jwt",
			expires_in: 300,
		});
	});
});

describe("phaseo mcp token exchange", () => {
	const MCP = "https://mcp.phaseo.app/mcp";
	const cliClaims = (overrides: Record<string, unknown> = {}) => ({
		iss: "https://api.example.com/oauth",
		sub: "user_1",
		aud: "phaseo-api",
		user_id: "user_1",
		workspace_id: "ws_1",
		client_id: "phaseo_cli",
		scope: "openid models:read pricing:read keys:read keys:write gateway:access",
		...overrides,
	});

	async function exchange(body: Record<string, unknown>) {
		const { oauthRouter } = await import("./oauth");
		return oauthRouter.request("https://example.com/token", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
				subject_token: "cli-access-jwt",
				subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
				resource: MCP,
				...body,
			}),
		});
	}

	async function useValidCliToken(claims: Record<string, unknown>) {
		const service = await import("@/lib/oauth/service");
		vi.mocked(service.validateLocalAccessToken).mockResolvedValueOnce({ valid: true, claims } as never);
	}

	beforeEach(() => {
		state.authorizationRow = null;
		state.issuedCliMcpTokens.length = 0;
		state.cliMcpClaims = null;
		state.oauthAuth = { ok: false, reason: "invalid_token" };
	});

	it("swaps a CLI token for an MCP-only token with the MCP scopes the session still holds", async () => {
		await useValidCliToken(cliClaims());
		// keys:write was consented once but is no longer on the authorization.
		state.authorizationRow = { revoked_at: null, scopes: ["openid", "models:read", "pricing:read", "keys:read", "gateway:access"] };
		const response = await exchange({});
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(state.issuedCliMcpTokens).toEqual([{
			userId: "user_1",
			workspaceId: "ws_1",
			clientId: "phaseo_cli",
			// Never openid (not an MCP scope), gateway:access (no spending) or a withdrawn scope.
			scopes: ["models:read", "pricing:read", "keys:read"],
			resource: MCP,
		}]);
	});

	it("narrows to the scopes the CLI asks for, so plain `phaseo mcp` stays read-only", async () => {
		await useValidCliToken(cliClaims());
		state.authorizationRow = { revoked_at: null, scopes: ["models:read", "pricing:read", "keys:read", "keys:write"] };
		const response = await exchange({ scope: "models:read pricing:read" });
		expect(response.status).toBe(200);
		expect(state.issuedCliMcpTokens[0]?.scopes).toEqual(["models:read", "pricing:read"]);
	});

	it("never widens: asking for a scope the token lacks gets nothing extra", async () => {
		await useValidCliToken(cliClaims({ scope: "models:read" }));
		state.authorizationRow = { revoked_at: null, scopes: ["models:read", "keys:write"] };
		const response = await exchange({ scope: "models:read keys:write" });
		expect(response.status).toBe(200);
		expect(state.issuedCliMcpTokens[0]?.scopes).toEqual(["models:read"]);
	});

	it("refuses tokens from any client other than the Phaseo CLI", async () => {
		for (const clientId of ["phaseo_desktop", "mcp_client", "https://evil.example/client.json"]) {
			await useValidCliToken(cliClaims({ client_id: clientId }));
			state.authorizationRow = { revoked_at: null, scopes: ["models:read"] };
			const response = await exchange({});
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_grant" });
		}
		expect(state.issuedCliMcpTokens).toEqual([]);
	});

	it("refuses any resource other than the Phaseo MCP", async () => {
		for (const resource of ["https://api.example.com/v1", "https://evil.example/mcp", "", "https://mcp.phaseo.app/mcp/"]) {
			const response = await exchange({ resource });
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_target" });
		}
		expect(state.issuedCliMcpTokens).toEqual([]);
	});

	it("refuses invalid or expired subject tokens, revoked sessions and odd token types", async () => {
		state.authorizationRow = { revoked_at: null, scopes: ["models:read"] };
		const invalid = await exchange({});
		expect(await invalid.json()).toMatchObject({ error: "invalid_grant" });

		await useValidCliToken(cliClaims());
		state.authorizationRow = { revoked_at: "2026-11-01T00:00:00Z", scopes: ["models:read"] };
		const revoked = await exchange({});
		expect(await revoked.json()).toMatchObject({ error: "invalid_grant" });

		const refreshType = await exchange({ subject_token_type: "urn:ietf:params:oauth:token-type:refresh_token" });
		expect(await refreshType.json()).toMatchObject({ error: "invalid_request" });
		const withActor = await exchange({ actor_token: "x" });
		expect(await withActor.json()).toMatchObject({ error: "invalid_request" });
		const otherClient = await (async () => {
			await useValidCliToken(cliClaims());
			state.authorizationRow = { revoked_at: null, scopes: ["models:read"] };
			return exchange({ client_id: "mcp_client" });
		})();
		expect(otherClient.status).toBe(401);
		expect(state.issuedCliMcpTokens).toEqual([]);
	});

	it("refuses a session with no MCP scopes left instead of issuing an empty token", async () => {
		await useValidCliToken(cliClaims({ scope: "openid gateway:access workspaces:read" }));
		state.authorizationRow = { revoked_at: null, scopes: ["openid", "gateway:access", "workspaces:read"] };
		const response = await exchange({});
		expect(await response.json()).toMatchObject({ error: "invalid_scope" });
		expect(state.issuedCliMcpTokens).toEqual([]);
	});

	async function mcpTokenExchange() {
		const { oauthRouter } = await import("./oauth");
		return oauthRouter.request("https://example.com/mcp/token-exchange", {
			method: "POST",
			headers: {
				Authorization: `Basic ${btoa(`phaseo_mcp_resource_server:${"s".repeat(64)}`)}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ subject_token: "cli-mcp-jwt", resource: MCP }),
		});
	}

	it("lets the MCP accept a `phaseo mcp` token, with the scopes still consented", async () => {
		state.cliMcpClaims = cliClaims({ aud: MCP, scope: "models:read pricing:read keys:write" });
		state.authorizationRow = { revoked_at: null, scopes: ["models:read", "pricing:read"] };
		const response = await mcpTokenExchange();
		expect(await response.json()).toMatchObject({
			active: true,
			resource: MCP,
			client_id: "phaseo_cli",
			workspace_id: "ws_1",
			scope: "models:read pricing:read",
			upstream_access_token: "upstream-jwt",
		});
	});

	it("turns the MCP off for a `phaseo mcp` token at once when the CLI's authorization is revoked", async () => {
		state.cliMcpClaims = cliClaims({ aud: MCP, scope: "models:read" });
		state.authorizationRow = { revoked_at: "2026-11-01T00:00:00Z", scopes: ["models:read"] };
		const response = await mcpTokenExchange();
		expect(await response.json()).toEqual({ active: false });
	});
});
