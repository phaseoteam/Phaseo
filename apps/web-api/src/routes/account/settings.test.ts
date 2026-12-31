import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";

// The fixtures' users have a verified TOTP factor, so their session must have used it (aal2).
const sessionToken = `header.${btoa(JSON.stringify({ sub: "user-1", aal: "aal2" })).replace(/=+$/, "")}.signature`;

const env = {
	ENV: "development" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_ANON_KEY: "anon-key",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

afterEach(() => vi.unstubAllGlobals());

it.each(["keys", "management-api-keys", "management-keys", "management-keys/management-key-1"])("omits credential material from the %s response", async (path) => {
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => authenticatedFetch(input)));
	const response = await app.request(`https://phaseo.app/api/account/settings/${path}?workspaceId=workspace-1`, { headers: { authorization: `Bearer ${sessionToken}` } }, env);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	expect(await response.text()).not.toContain("do-not-send");
});

it("reports weekly and monthly key usage from the gateway's window totals", async () => {
	const fetchMock = vi.fn(async (input: RequestInfo | URL) => authenticatedFetch(input));
	vi.stubGlobal("fetch", fetchMock);
	const response = await app.request("https://phaseo.app/api/account/settings/keys?workspaceId=workspace-1", { headers: { authorization: `Bearer ${sessionToken}` } }, env);
	const payload = await response.json() as { teamsWithKeys: Array<{ keys: Array<Record<string, unknown>> }> };
	expect(payload.teamsWithKeys[0]?.keys[0]).toMatchObject({
		current_usage_daily: 3,
		current_usage_weekly: 20,
		current_usage_monthly: 80,
		current_usage_daily_cost_nanos: 100,
		current_usage_weekly_cost_nanos: 500,
		current_usage_monthly_cost_nanos: 2000,
	});
	const urls = fetchMock.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input));
	expect(urls.some((url) => url.includes("/rpc/get_workspace_key_usage"))).toBe(false);
});

it("leaves workload identity keys off the Keys page", async () => {
	const fetchMock = vi.fn(async (input: RequestInfo | URL) => authenticatedFetch(input));
	vi.stubGlobal("fetch", fetchMock);
	await app.request("https://phaseo.app/api/account/settings/keys?workspaceId=workspace-1", { headers: { authorization: `Bearer ${sessionToken}` } }, env);
	const keyList = fetchMock.mock.calls
		.map(([input]) => new URL(input instanceof Request ? input.url : String(input)))
		.find((url) => url.pathname.endsWith("/rest/v1/keys"));
	expect(keyList?.searchParams.get("key_kind")).toBe("neq.workload_identity");
});

it.each([
	[false, false, []],
	[false, true, []],
	[true, false, ["beta"]],
	[true, true, ["beta", "alpha"]],
] as const)("respects BYOK provider channels with beta=%s and alpha=%s", async (beta, alpha, expected) => {
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.pathname.endsWith("/workspace_settings")) {
			expect(url.searchParams.get("select")).toContain("beta_channel_enabled,alpha_channel_enabled");
			return Response.json([{ beta_channel_enabled: beta, alpha_channel_enabled: alpha }]);
		}
		if (url.pathname.endsWith("/v2_providers")) {
			const statuses = url.searchParams.get("status") ?? "";
			return Response.json(["beta", "alpha"].filter(status => statuses.includes(status)).map(status => ({
				provider_slug: status, name: status, status, routable: true, routing_enabled: true, routes: [{}],
			})));
		}
		return authenticatedFetch(input);
	}));
	const response = await app.request("https://phaseo.app/api/account/settings/byok?workspaceId=workspace-1", {
		headers: { authorization: `Bearer ${sessionToken}` },
	}, env);
	expect(response.status).toBe(200);
	const { providers } = await response.json() as { providers: { id: string; available: boolean }[] };
	expect(providers.map(provider => provider.id)).toEqual(expected);
	expect(providers.every(provider => provider.available)).toBe(true);
});

function authenticatedFetch(input: RequestInfo | URL): Response {
	const url = input instanceof Request ? input.url : String(input);
	if (url.includes("/auth/v1/user")) {
		return new Response(JSON.stringify({
			id: "user-1",
			email: "user@example.com",
			created_at: "2025-01-01T00:00:00Z",
			app_metadata: { provider: "email" },
			factors: [{ id: "factor-1", factor_type: "totp", status: "verified" }],
		}), { status: 200 });
	}
	if (url.includes("workspace_members") && url.includes("teams%3Aworkspaces")) {
		return new Response(JSON.stringify([{
			workspace_id: "workspace-1",
			teams: { id: "workspace-1", name: "Team One" },
		}]), { status: 200 });
	}
	if (url.includes("workspace_members") && url.includes("select=workspace_id")) {
		return new Response(JSON.stringify([{ workspace_id: "workspace-1" }]), { status: 200 });
	}
	if (url.includes("workspaces") && url.includes("id%2Cname") && url.includes("owner_user_id=eq.user-1")) {
		return new Response(JSON.stringify([{
			id: "workspace-2",
			name: "Owned Workspace",
		}]), { status: 200 });
	}
	if (url.includes("workspace_members")) {
		return new Response(JSON.stringify([{ role: "admin" }]), { status: 200 });
	}
	if (url.includes("notification_event_destinations")) {
		return new Response(JSON.stringify([{ event_kind: "low_balance", destination_id: "destination-1" }]), { status: 200 });
	}
	if (url.includes("notification_destinations")) {
		return new Response(JSON.stringify([{ id: "destination-1", name: "Operations", type: "slack", status: "active", target_preview: "hooks.slack.com/•••", created_at: "2026-08-24T00:00:00Z" }]), { status: 200 });
	}
	if (url.includes("select=owner_user_id")) {
		return new Response(JSON.stringify([{ owner_user_id: "user-1" }]), { status: 200 });
	}
	if (url.includes("name%2Ctier%2Cbilling_mode")) {
		return new Response(JSON.stringify([{ name: "Team One", tier: "enterprise", billing_mode: "invoice", workspace_kind: "enterprise" }]), { status: 200 });
	}
	if (url.includes("tier%2Cbilling_mode")) {
		return new Response(JSON.stringify([{ tier: "enterprise", billing_mode: "invoice" }]), { status: 200 });
	}
	if (url.includes("beta_opt_in")) {
		return new Response(JSON.stringify([{
			beta_opt_in: true,
			beta_features: { models_catalogue_v2: true },
		}]), { status: 200 });
	}
	if (url.includes("obfuscate_info")) {
		return new Response(JSON.stringify([{
			user_id: "user-1",
			display_name: "Test User",
			default_workspace_id: "workspace-1",
			obfuscate_info: false,
			created_at: "2025-01-01T00:00:00Z",
		}]), { status: 200 });
	}
	if (url.includes("workspace_guardrails") && url.includes("is_workspace_baseline=eq.true")) {
		// The workspace baseline guardrail holds the Settings, Privacy rules; workspace_settings mirrors it.
		return new Response(JSON.stringify([{
			id: "baseline-1",
			privacy_enable_paid_may_train: false,
			privacy_zdr_only: true,
			provider_restriction_mode: "none",
			model_restriction_mode: "allowlist",
			allowed_api_model_ids: ["gpt-test"],
		}]), { status: 200 });
	}
	if (url.includes("workspace_settings")) {
		if (url.includes("low_balance_email")) {
			return new Response(JSON.stringify([{
				low_balance_email_enabled: true,
				low_balance_email_threshold_nanos: 5000000000,
			}]), { status: 200 });
		}
		return new Response(JSON.stringify([{
			privacy_zdr_only: true,
			provider_restriction_mode: "allow",
		}]), { status: 200 });
	}
	if (url.includes("/wallets")) {
		return new Response(JSON.stringify([{
			workspace_id: "workspace-1", stripe_customer_id: "cus_test",
			balance_nanos: 12500000000, reserved_nanos: 0, auto_top_up_enabled: false,
		}]), { status: 200 });
	}
	if (url.includes("/rpc/get_workspace_recent_credit_spend")) return new Response(JSON.stringify(35_000_000_000), { status: 200 });
	if (url.includes("credit_ledger")) {
		return new Response(JSON.stringify([{
			event_time: "2026-07-13T00:00:00Z", status: "paid", amount_nanos: 10000000000,
		}]), { status: 200 });
	}
	if (url.includes("v2_providers") && url.includes("v2_pricing_skus")) {
		expect(new URL(url).searchParams.get("routes.model.status")).toBe("in.(active,available,deprecated,retired)");
		return Response.json([
			{ provider_slug: "wafer-us", name: "Wafer", offer_scope: "regional", offer_label: "US", status: "active", routable: true, routing_enabled: true, routes: [{}] },
			{ provider_slug: "external", name: "External", status: "external", routable: true, routing_enabled: true, routes: [{ override: "true" }] },
			{ provider_slug: "private-draft", status: "not_ready", routes: [] },
			{ provider_slug: "inactive", name: "Inactive", status: "external", routable: true, routing_enabled: true, routes: [{}] },
		]);
	}
	if (url.includes("v2_providers")) {
		return new Response(JSON.stringify([{
			api_provider_id: "openai-eu",
			api_provider_name: "OpenAI",
			offer_label: "OpenAI EU",
			offer_scope: "regional",
		}]), { status: 200 });
	}
	if (url.includes("v2_model_provider_routes")) {
		return new Response(JSON.stringify([{
			provider_id: "openai-eu",
			api_model_id: "gpt-test",
			model_id: "openai/gpt-test",
			internal_model_id: "openai/gpt-test",
			is_active_gateway: true,
		}]), { status: 200 });
	}
	if (url.includes("v2_models")) {
		return new Response(JSON.stringify([{
			model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai",
		}]), { status: 200 });
	}
	if (url.includes("/rpc/broadcast_destination_health_summary")) {
		return new Response(JSON.stringify([{
			destination_id: "destination-row-1",
			last_success_at: "2026-10-21T09:00:00Z",
			last_failure_at: "2026-10-21T10:00:00Z",
			last_http_status: 401,
			last_error: "OTLP endpoint returned 401",
			consecutive_failures: 3,
			delivered_24h: "120",
			failed_24h: "4",
		}]), { status: 200 });
	}
	if (url.includes("workspace_broadcast_destinations")) {
		return new Response(JSON.stringify([{
			id: "destination-row-1",
			destination_id: "destination-1",
			name: "Primary",
			enabled: true,
			sampling_rate: 0.5,
			destination_config: { url: "https://example.com" },
			updated_at: "2026-07-14T00:00:00Z",
		}]), { status: 200 });
	}
	if (url.includes("api_apps")) {
		return new Response(JSON.stringify([
			{
				id: "app-1", title: "Customer App", app_key: "customer-app",
				category: "chat,invalid,research", docs_url: "https://docs.example.com",
				url: "https://example.com", image_url: null, is_public: true,
				is_active: true, last_seen: "2026-07-14T00:00:00Z",
				created_at: "2026-01-01T00:00:00Z",
			},
			{ id: "internal", title: "Phaseo Chat", app_key: "phaseo-chat", is_active: true, is_public: true },
		]), { status: 200 });
	}
	if (url.includes("oauth_authorizations")) {
		return new Response(JSON.stringify([{
			id: "authorization-1", client_id: "client-1", workspace_id: "workspace-1",
			scopes: ["models:read"], created_at: "2026-01-01T00:00:00Z",
			last_used_at: "2026-07-14T00:00:00Z",
		}]), { status: 200 });
	}
	if (url.includes("oauth_app_metadata")) {
		return new Response(JSON.stringify([{
			client_id: "client-1", name: "Example OAuth App", description: "Example",
			logo_url: null, homepage_url: "https://example.com",
			allowed_scopes: ["models:read", "usage:read"],
		}]), { status: 200 });
	}
	if (url.includes("oauth_apps_with_stats")) {
		return new Response(JSON.stringify([{
			client_id: "client-1", workspace_id: "workspace-1", name: "Example OAuth App",
		}]), { status: 200 });
	}
	if (url.includes("gateway_requests")) {
		if (url.includes("request_id")) {
			return new Response(JSON.stringify([{
				request_id: "request-1", created_at: "2026-07-14T00:00:00Z",
				oauth_user_id: "user-1", endpoint: "chat/completions", model_id: "openai/gpt-test",
				provider: "openai", success: true, status_code: 200, error_code: null,
				cost_nanos: 1000, latency_ms: 120,
			}]), { status: 200 });
		}
		return new Response(JSON.stringify([{
			created_at: "2026-07-14T00:00:00Z", success: true, cost_nanos: 1000,
		}]), { status: 200 });
	}
	if (url.includes("management_keys")) {
		return new Response(JSON.stringify([{
			id: "management-key-1", workspace_id: "workspace-1", name: "Automation",
			hash: "do-not-send-credential-hash", encrypted_key: "do-not-send-ciphertext", kid: "do-not-send-kid",
			created_at: "2026-01-01T00:00:00Z",
		}]), { status: 200 });
	}
	if (url.includes("/rest/v1/keys?")) {
		return new Response(JSON.stringify([{
			id: "key-1", workspace_id: "workspace-1", name: "Production",
			hash: "do-not-send-credential-hash", encrypted_key: "do-not-send-ciphertext",
			status: "active", last_used_at: null,
		}]), { status: 200 });
	}
	if (url.includes("/rpc/gateway_workspace_key_usage")) {
		return new Response(JSON.stringify([{
			key_id: "key-1", daily_request_count: 3, weekly_request_count: 20,
			monthly_request_count: 80, daily_cost_nanos: 100, weekly_cost_nanos: 500,
			monthly_cost_nanos: 2000, last_used_at: "2026-07-14T00:00:00Z",
		}]), { status: 200 });
	}
	if (url.includes("byok_keys")) {
		return new Response(JSON.stringify([
			{
				id: "byok-new", provider_id: "openai", name: "OpenAI key", prefix: "sk-",
				suffix: "1234", created_at: "2026-07-01T00:00:00Z", enabled: true, always_use: true,
				last_used_at: "2026-07-15T12:00:00Z", verification_status: "format_valid_strict", error_message: null,
			},
			{
				id: "byok-old", provider_id: "openai", name: "Old key", prefix: "sk-",
				suffix: "0000", created_at: "2026-01-01T00:00:00Z", enabled: false, always_use: false,
			},
		]), { status: 200 });
	}
	if (url.includes("workspace_byok_monthly_usage")) {
		return new Response(JSON.stringify([{ request_count: 1_000_250 }]), { status: 200 });
	}
	if (url.includes("select=id%2Cname")) {
		return new Response(JSON.stringify([{ id: "workspace-1", name: "Team One" }]), { status: 200 });
	}
	if (url.includes("/workspaces") && url.includes("select=id") && url.includes("owner_user_id")) {
		return new Response(JSON.stringify([{ id: "workspace-1" }]), { status: 200 });
	}
	return new Response(JSON.stringify([]), { status: 200 });
}

describe("account settings routes", () => {
	it("excludes usage debits before limiting billing transaction history", async () => {
		let ledgerQuery: URL | undefined;
		const billingKinds = ["top_up", "auto_top_up", "refund", "promo_credit", "adjustment", null];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.pathname.endsWith("/workspaces") && url.searchParams.get("select") === "tier,billing_mode") {
				return new Response(JSON.stringify({ tier: "basic", billing_mode: "wallet" }), { status: 200 });
			}
			if (url.pathname.endsWith("/credit_ledger")) {
				ledgerQuery = url;
				return new Response(JSON.stringify(billingKinds.map((kind, index) => ({
					id: `billing-${index}`, kind, amount_nanos: kind === "refund" ? -1000000000 : 1000000000,
					status: "paid", event_time: "2026-09-07T12:00:00Z",
				}))), { status: 200 });
			}
			return authenticatedFetch(input);
		}));
		const response = await app.request(
			"https://phaseo.app/api/account/settings/credits/transactions?workspaceId=workspace-1",
			{ headers: { authorization: `Bearer ${sessionToken}` } }, env,
		);
		expect(response.status).toBe(200);
		expect(ledgerQuery?.searchParams.get("workspace_id")).toBe("eq.workspace-1");
		expect(ledgerQuery?.searchParams.get("or")).toBe("(kind.is.null,kind.not.in.(charge,usage),ref_type.eq.slack_agent_month,ref_type.eq.connect_month)");
		expect(ledgerQuery?.searchParams.get("limit")).toBe("250");
		const body = await response.json() as { transactions: Array<{ kind: string | null }> };
		expect(body.transactions.map(row => row.kind)).toEqual(billingKinds);
	});

	it.each(["phaseo_cli", "aistats_cli"])("identifies the first-party CLI client %s without metadata", async (clientId) => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("oauth_authorizations")) {
				return new Response(JSON.stringify([{
					id: "authorization-cli", client_id: clientId, workspace_id: "workspace-1",
					scopes: ["models:read"], created_at: "2026-01-01T00:00:00Z", last_used_at: null,
				}]), { status: 200 });
			}
			if (url.includes("oauth_app_metadata")) return new Response(JSON.stringify([]), { status: 200 });
			return authenticatedFetch(input);
		}));

		const response = await app.request("https://phaseo.app/api/account/settings/authorized-apps", {
			headers: { authorization: `Bearer ${sessionToken}` },
		}, env);

		expect(response.status).toBe(200);
		const payload = await response.json() as { authorizedApps: Array<Record<string, unknown>> };
		expect(payload.authorizedApps[0]).toMatchObject({
			app_client_id: clientId,
			app_name: "Phaseo CLI",
			app_description: "The official Phaseo command-line interface.",
			app_homepage_url: "https://phaseo.app/docs/v1/developers/cli-and-mcp",
			app_is_identified: true,
		});
	});

	it("lets an authorization owner reduce granted scopes", async () => {
		let updatedScopes: unknown = null;
		let expected: string | null = null;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = input instanceof Request ? input : new Request(String(input), init);
			if (request.url.includes("oauth_authorizations")) {
				if (request.method === "PATCH") {
					updatedScopes = (await request.clone().json() as { scopes?: unknown }).scopes;
					expected = new URL(request.url).searchParams.get("scopes");
					return new Response(JSON.stringify([{ id: "authorization-1" }]), { status: 200 });
				}
				return new Response(JSON.stringify([{
					id: "authorization-1", scopes: ["models:read", "usage:read"],
				}]), { status: 200 });
			}
			return authenticatedFetch(input);
		}));

		const response = await app.request(
			"https://phaseo.app/api/account/settings/authorized-apps/authorization-1/scopes",
			{
				method: "PATCH",
				headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
				body: JSON.stringify({ scopes: ["models:read"] }),
			},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({ success: true, scopes: ["models:read"] });
		expect(updatedScopes).toEqual(["models:read"]);
		// Only while the stored scopes are still the ones read.
		expect(expected).toBe('eq.{"models:read","usage:read"}');
	});

	it.each([
		["stored order", ["usage:read", "models:read"], ["models:read"], 'eq.{"usage:read","models:read"}'],
		["duplicates", ["models:read", "usage:read", "models:read"], ["models:read"], 'eq.{"models:read","usage:read","models:read"}'],
		["a reordered request", ["keys:read", "models:read", "usage:read"], ["usage:read", "keys:read"], 'eq.{"keys:read","models:read","usage:read"}'],
	])("matches the stored scopes exactly as read, keeping %s", async (_label, stored, requested, filter) => {
		let sentFilter: string | null = null;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = input instanceof Request ? input : new Request(String(input), init);
			if (request.url.includes("oauth_authorizations")) {
				if (request.method === "PATCH") {
					sentFilter = new URL(request.url).searchParams.get("scopes");
					return new Response(JSON.stringify([{ id: "authorization-1" }]), { status: 200 });
				}
				return new Response(JSON.stringify([{ id: "authorization-1", scopes: stored }]), { status: 200 });
			}
			return authenticatedFetch(input);
		}));
		const response = await app.request(
			"https://phaseo.app/api/account/settings/authorized-apps/authorization-1/scopes",
			{
				method: "PATCH",
				headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
				body: JSON.stringify({ scopes: requested }),
			},
			env,
		);
		expect(response.status).toBe(200);
		// Not sorted or deduplicated: Postgres compares text[] element by element, so only the array as read matches.
		expect(sentFilter).toBe(filter);
	});

	it("doesn't put back a scope the dashboard removed after the reduction read it", async () => {
		// The stored row, as PostgREST would apply the update's filters to it.
		let stored = ["models:read", "usage:read", "keys:read"];
		const literal = (values: string[]) => `{${values.map((value) => `"${value}"`).join(",")}}`;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = input instanceof Request ? input : new Request(String(input), init);
			if (request.url.includes("oauth_authorizations")) {
				if (request.method === "PATCH") {
					if (new URL(request.url).searchParams.get("scopes") !== `eq.${literal(stored)}`) return new Response(JSON.stringify([]), { status: 200 });
					stored = (await request.clone().json() as { scopes: string[] }).scopes;
					return new Response(JSON.stringify([{ id: "authorization-1" }]), { status: 200 });
				}
				const snapshot = [...stored];
				// Meanwhile the person removes usage:read in the dashboard.
				stored = ["models:read", "keys:read"];
				return new Response(JSON.stringify([{ id: "authorization-1", scopes: snapshot }]), { status: 200 });
			}
			return authenticatedFetch(input);
		}));

		const response = await app.request(
			"https://phaseo.app/api/account/settings/authorized-apps/authorization-1/scopes",
			{
				method: "PATCH",
				headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
				body: JSON.stringify({ scopes: ["models:read", "usage:read"] }),
			},
			env,
		);

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toMatchObject({ error: "scopes_changed" });
		expect(stored).toEqual(["models:read", "keys:read"]);
	});

	it("rejects attempts to add scopes through authorization settings", async () => {
		let updateRequested = false;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = input instanceof Request ? input : new Request(String(input), init);
			if (request.url.includes("oauth_authorizations")) {
				if (request.method === "PATCH") updateRequested = true;
				return new Response(JSON.stringify([{
					id: "authorization-1", scopes: ["models:read"],
				}]), { status: 200 });
			}
			return authenticatedFetch(input);
		}));

		const response = await app.request(
			"https://phaseo.app/api/account/settings/authorized-apps/authorization-1/scopes",
			{
				method: "PATCH",
				headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
				body: JSON.stringify({ scopes: ["models:read", "usage:read"] }),
			},
			env,
		);

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({ error: "scopes_can_only_be_reduced" });
		expect(updateRequested).toBe(false);
	});

	it("reauthorizes first-party CLI scopes on the web", async () => {
		let updatedScopes: unknown = null;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = input instanceof Request ? input : new Request(String(input), init);
			if (request.url.includes("oauth_authorizations")) {
				if (request.method === "PATCH") {
					updatedScopes = (await request.clone().json() as { scopes?: unknown }).scopes;
					return new Response(JSON.stringify([]), { status: 200 });
				}
				return new Response(JSON.stringify([{
					id: "authorization-cli", client_id: "phaseo_cli", scopes: ["openid", "models:read"],
				}]), { status: 200 });
			}
			return authenticatedFetch(input);
		}));

		const response = await app.request(
			"https://phaseo.app/api/account/settings/authorized-apps/authorization-cli/reauthorize",
			{
				method: "POST",
				headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
				body: JSON.stringify({ scopes: ["openid", "models:read", "pricing:read"] }),
			},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			success: true,
			scopes: ["openid", "models:read", "pricing:read"],
			applies_on_next_refresh: true,
		});
		expect(updatedScopes).toEqual(["openid", "models:read", "pricing:read"]);
	});

	it("returns private layout, beta, and privacy bootstrap data", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => authenticatedFetch(input)));
		const init = {
			headers: { authorization: `Bearer ${sessionToken}` },
		};
		const [layout, beta, privacy, broadcast, danger, details, mfa, apps, authorizedApps, oauthApps, managementKeys, byok, keys, onboarding, transactions, credits, paymentMethods, oauthAppDetail, observability, workspacePrivacy] = await Promise.all([
			app.request("https://phaseo.app/api/account/settings/layout?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/beta", init, env),
			app.request("https://phaseo.app/api/account/settings/privacy?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/broadcast?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/account/danger", init, env),
			app.request("https://phaseo.app/api/account/settings/account/details?obfuscateInfo=1", init, env),
			app.request("https://phaseo.app/api/account/settings/account/mfa", init, env),
			app.request("https://phaseo.app/api/account/settings/apps?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/authorized-apps", init, env),
			app.request("https://phaseo.app/api/account/settings/oauth-apps?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/management-api-keys?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/byok?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/keys?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/credits/onboarding?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/credits/transactions?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/credits?workspaceId=workspace-1&obfuscateInfo=1", init, env),
			app.request("https://phaseo.app/api/account/settings/payment-methods?workspaceId=workspace-1&obfuscateInfo=1", init, env),
			app.request("https://phaseo.app/api/account/settings/oauth-apps/client-1", init, env),
			app.request("https://phaseo.app/api/account/settings/observability/destinations/new/webhook?workspaceId=workspace-1", init, env),
			app.request("https://phaseo.app/api/account/settings/workspace/privacy-settings?workspaceId=workspace-1", init, env),
		]);

		for (const response of [layout, beta, privacy, broadcast, danger, details, mfa, apps, authorizedApps, oauthApps, managementKeys, byok, keys, onboarding, transactions, credits, paymentMethods, oauthAppDetail, observability, workspacePrivacy]) {
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe("private, no-store");
			expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
		}
		await expect(layout.json()).resolves.toEqual({
			isEnterpriseInvoiceMode: true,
			showBroadcast: true,
			signedIn: true,
			workspaceId: "workspace-1",
			workspaceName: "Team One",
			accountContext: {
				platformRole: "user",
				isInternalAdmin: false,
				isProvider: false,
				providerMode: false,
				providerSlugs: [],
				workspaceRole: "admin",
				workspaceKind: "enterprise",
				workspaceExperience: "enterprise",
				experiences: ["enterprise"],
			},
		});
		await expect(beta.json()).resolves.toMatchObject({
			signedIn: true,
			profile: { betaOptIn: true, betaFeatures: { models_catalogue_v2: true } },
		});
		await expect(privacy.json()).resolves.toMatchObject({
			canManage: true,
			workspaceId: "workspace-1",
			teamName: "Team One",
			initialGlobal: { privacy_zdr_only: true, privacy_enable_paid_may_train: false, model_restriction_model_ids: ["gpt-test"] },
			policy: { privacyEnablePaidMayTrain: false, privacyZdrOnly: true, modelRestrictionMode: "allowlist", modelRestrictionModelIds: ["gpt-test"] },
			providers: [{ id: "openai-eu", name: "OpenAI (EU)" }],
			activeProviderModels: [{
				apiModelId: "gpt-test",
				internalModelId: "openai/gpt-test",
				providerId: "openai-eu",
			}],
		});
		await expect(broadcast.json()).resolves.toMatchObject({
			workspaceId: "workspace-1",
			teamName: "Team One",
			configuredDestinations: [{
				id: "destination-row-1",
				destinationId: "destination-1",
				samplingRate: 0.5,
				health: {
					lastSuccessAt: "2026-10-21T09:00:00Z",
					lastFailureAt: "2026-10-21T10:00:00Z",
					lastHttpStatus: 401,
					lastError: "OTLP endpoint returned 401",
					consecutiveFailures: 3,
					delivered24h: 120,
					failed24h: 4,
				},
			}],
		});
		await expect(danger.json()).resolves.toEqual({ signedIn: true });
		await expect(details.json()).resolves.toEqual({
			hasPassword: true,
			teams: [
				{ id: "workspace-2", name: "Owned Workspace" },
				{ id: "workspace-1", name: "Team One" },
			],
			user: {
				id: "user-1",
				displayName: "Test User",
				email: "user@example.com",
				defaultWorkspaceId: "workspace-1",
				declaredCountryCode: null,
				countryStorageAvailable: true,
				obfuscateInfo: true,
				createdAt: "2025-01-01T00:00:00Z",
			},
		});
		await expect(mfa.json()).resolves.toEqual({
			hasPassword: true,
			mfaEnabled: true,
			mfaFactorId: "factor-1",
			signedIn: true,
		});
		await expect(apps.json()).resolves.toMatchObject({
			apps: [{
				id: "app-1",
				category: "chat,research",
				title: "Customer App",
			}, {
				id: "internal",
				category: "chat,productivity",
				is_managed: true,
				title: "Phaseo Chat",
				url: "https://phaseo.app/chat",
			}],
		});
		await expect(authorizedApps.json()).resolves.toMatchObject({
			signedIn: true,
			userId: "user-1",
			authorizedApps: [{
				authorization_id: "authorization-1",
				app_name: "Example OAuth App",
				additional_scopes: ["usage:read"],
				team_name: "Team One",
			}],
		});
		await expect(oauthApps.json()).resolves.toMatchObject({
			initialTeamId: "workspace-1",
			signedIn: true,
			oauthApps: [{ client_id: "client-1" }],
		});
		await expect(managementKeys.json()).resolves.toMatchObject({
			currentUserId: "user-1",
			workspace: { id: "workspace-1", name: "Team One" },
			teamsWithKeys: [{ keys: [{ id: "management-key-1" }] }],
		});
		await expect(byok.json()).resolves.toMatchObject({
			fallbackEnabled: false,
			freeRemaining: 0,
			keyEntries: [
				{ id: "byok-new", providerId: "openai", suffix: "1234", lastUsedAt: "2026-07-15T12:00:00Z", verificationStatus: "format_valid_strict", errorMessage: null },
				{ id: "byok-old", providerId: "openai", suffix: "0000", lastUsedAt: null, verificationStatus: null, errorMessage: null },
			],
			legacyHiddenTotal: 0,
			monthlyRequestCount: 1_000_250,
			paidTierRequests: 750250,
			providers: [
				{ id: "wafer-us", label: "US", regional: true, available: true },
				{ id: "external", external: true, available: true },
				{ id: "inactive", external: true, available: false },
			],
			workspaceId: "workspace-1",
		});
		await expect(keys.json()).resolves.toMatchObject({
			currentUserId: "user-1",
			initialWorkspaceId: "workspace-1",
			workspaces: [{ id: "workspace-1", name: "Team One" }],
			teamsWithKeys: [{
				id: "workspace-1",
				keys: [{
					id: "key-1",
					current_usage_daily: 3,
					current_usage_monthly_cost_nanos: 2000,
					last_used_at: "2026-07-14T00:00:00Z",
				}],
			}],
		});
		await expect(onboarding.json()).resolves.toMatchObject({
			canAccessOnboarding: true,
			canManageBilling: true,
			currentBillingMode: "invoice",
			initialBillingDay: 1,
			initialPaymentTermsDays: 30,
			invoiceProfileEnabled: false,
			signedIn: true,
			workspaceId: "workspace-1",
		});
		await expect(transactions.json()).resolves.toMatchObject({
			billingMode: "invoice",
			isEnterpriseInvoiceMode: true,
			teamTier: "enterprise",
			invoices: [],
			transactions: [],
			workspaceId: "workspace-1",
		});
		await expect(credits.json()).resolves.toMatchObject({
			initialBalance: 12.5,
			latestPaymentSuccessAt: "2026-07-13T00:00:00Z",
			mfaEnabled: true,
			lowBalanceEmailEnabled: true,
			lowBalanceEmailThresholdUsd: 5,
			notificationRoutes: { low_balance: ["destination-1"] },
			notificationDestinations: [{ id: "destination-1", name: "Operations" }],
			obfuscateInfo: true,
			// $35 of applied charges over the 7-day window.
			recentCreditSpend: { dailyNanos: 5_000_000_000, windowDays: 7 },
			stripeInfo: {
				customer: { id: null, email: null },
				defaultPaymentMethodId: null,
				hasPaymentMethod: false,
				paymentMethods: [],
			},
		});
		await expect(paymentMethods.json()).resolves.toMatchObject({
			customerId: null,
			obfuscateInfo: true,
			initialData: {
				customer: { id: "", email: null },
				defaultPaymentMethodId: null,
				paymentMethods: [],
			},
		});
		await expect(oauthAppDetail.json()).resolves.toMatchObject({
			currentUserId: "user-1",
			signedIn: true,
			oauthApp: { client_id: "client-1", workspace_id: "workspace-1" },
			recentRequests: [{ request_id: "request-1", success: true }],
			usageStats: [{ success: true, cost_nanos: 1000 }],
		});
		await expect(observability.json()).resolves.toMatchObject({
			destinationFound: true,
			teamName: "Team One",
			workspaceId: "workspace-1",
			keys: [{ id: "key-1", name: "Production" }],
			providerOptions: [{ value: "openai-eu", label: "OpenAI" }],
			modelOptions: [{ value: "gpt-test", label: "GPT Test", logoId: "openai" }],
		});
		await expect(workspacePrivacy.json()).resolves.toMatchObject({
			isAuthenticated: true,
			privacyZdrOnly: true,
			providerRestrictionMode: "none",
		});
	});

	it("returns an anonymous private danger response without caching", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response("Unauthorized", { status: 401 })));
		const response = await app.request(
			"https://phaseo.app/api/account/settings/account/danger",
			{},
			env,
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		await expect(response.json()).resolves.toEqual({ signedIn: false });
	});

	it("merges authoritative requests and V2 analytics through one atomic RPC", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("api_apps") && url.includes("id=in.")) {
				return new Response(JSON.stringify([
					{ id: "source-app", workspace_id: "workspace-1", title: "Source", app_key: "source" },
					{ id: "target-app", workspace_id: "workspace-1", title: "Target", app_key: "target" },
				]), { status: 200 });
			}
			if (url.includes("/rpc/merge_v2_gateway_app_history")) {
				return new Response(JSON.stringify({ gateway_requests: 2, request_facts: 2 }), { status: 200 });
			}
			return authenticatedFetch(input);
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/account/settings/apps/source-app/merge",
			{
				method: "POST",
				headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
				body: JSON.stringify({ targetAppId: "target-app" }),
			},
			env,
			{
				waitUntil: vi.fn(),
				passThroughOnException: vi.fn(),
				props: {},
			} as unknown as ExecutionContext,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			success: true,
			merge: { gateway_requests: 2, request_facts: 2 },
		});
		const requestedUrls = fetchMock.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input));
		expect(requestedUrls.some((url) => url.includes("/rpc/merge_v2_gateway_app_history"))).toBe(true);
		expect(requestedUrls.some((url) => url.includes("/gateway_requests?"))).toBe(false);
	});

	describe("app editing, publishing and merging", () => {
		const executionCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} } as unknown as ExecutionContext;
		function stubApps(role: string, patchError?: { code: string; message: string }) {
			const writes: string[] = [];
			vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = input instanceof Request ? input.url : String(input);
				const method = (input instanceof Request ? input.method : init?.method ?? "GET").toUpperCase();
				if (url.includes("workspace_members") && !url.includes("teams%3Aworkspaces") && !url.includes("select=workspace_id")) return new Response(JSON.stringify([{ role }]), { status: 200 });
				// The shared fixture makes user-1 the workspace owner; here only the member role decides.
				if (url.includes("select=owner_user_id")) return new Response(JSON.stringify([{ owner_user_id: "owner-1" }]), { status: 200 });
				if (url.includes("/rpc/merge_v2_gateway_app_history")) { writes.push("merge"); return new Response(JSON.stringify({ gateway_requests: 1 }), { status: 200 }); }
				if (url.includes("api_apps")) {
					if (method === "PATCH" && patchError) return new Response(JSON.stringify(patchError), { status: 409 });
					if (method === "PATCH") { writes.push(`update:${url}`); return new Response(JSON.stringify({ id: "app-1", is_public: true, is_active: true, image_url: null }), { status: 200 }); }
					return new Response(JSON.stringify(url.includes("id=in.")
						? [{ id: "app-1", workspace_id: "workspace-1", title: "One", app_key: "one" }, { id: "app-2", workspace_id: "workspace-1", title: "Two", app_key: "two" }]
						: [{ id: "app-1", workspace_id: "workspace-1", title: "One", app_key: "one" }]), { status: 200 });
				}
				return authenticatedFetch(input);
			}));
			return writes;
		}
		const put = (body: Record<string, unknown>) => app.request("https://phaseo.app/api/account/settings/apps/app-1", { method: "PUT", headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" }, body: JSON.stringify(body) }, env, executionCtx);
		const merge = () => app.request("https://phaseo.app/api/account/settings/apps/app-1/merge", { method: "POST", headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" }, body: JSON.stringify({ targetAppId: "app-2" }) }, env, executionCtx);

		it("refuses plain members before writing anything", async () => {
			const writes = stubApps("member");
			expect((await put({ is_public: true, title: "Mine", url: "https://mine.example" })).status).toBe(403);
			expect((await merge()).status).toBe(403);
			expect(writes).toEqual([]);
		});

		it("lets admins publish and merge apps", async () => {
			const writes = stubApps("admin");
			expect((await put({ is_public: true })).status).toBe(200);
			expect((await merge()).status).toBe(200);
			expect(writes.some((write) => write.startsWith("update:"))).toBe(true);
			expect(writes).toContain("merge");
		});

		it.each(["javascript:alert(1)", "data:text/html,hi", "not a url"])("rejects the app URL %s", async (url) => {
			const writes = stubApps("owner");
			const response = await put({ url });
			expect(response.status).toBe(400);
			await expect(response.json()).resolves.toEqual({ error: "invalid_url" });
			expect(writes).toEqual([]);
		});

		it("says the URL is in use when another app in the workspace already has it, including no URL", async () => {
			stubApps("owner", { code: "23505", message: "duplicate key value violates unique constraint \"api_apps_workspace_id_url_key\"" });
			for (const url of ["", "https://taken.example.com"]) {
				const response = await put({ url });
				expect(response.status, url).toBe(409);
				await expect(response.json()).resolves.toEqual({ error: "app_url_in_use", message: "Another app in this workspace already uses this URL" });
			}
			// Other failures are still reported as unavailable.
			stubApps("owner", { code: "57014", message: "canceling statement due to statement timeout" });
			expect((await put({ title: "Renamed" })).status).toBe(503);
		});

		it("treats about:blank, which the dashboard sends for no URL, like an empty URL", async () => {
			const bodies: unknown[] = [];
			stubApps("owner");
			const inner = globalThis.fetch;
			vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = input instanceof Request ? input : new Request(String(input), init);
				if (request.method === "PATCH" && request.url.includes("api_apps")) bodies.push(JSON.parse(await request.clone().text()));
				return inner(request);
			}));
			for (const url of ["about:blank", " ABOUT:BLANK ", "", null]) expect((await put({ url })).status, String(url)).toBe(200);
			expect(bodies).toEqual([{ url: "about:blank" }, { url: "about:blank" }, { url: "about:blank" }, { url: "about:blank" }]);
		});

		it("accepts http(s) app URLs as typed and clears an empty one", async () => {
			stubApps("owner");
			expect((await put({ url: " https://app.example.com/path " })).status).toBe(200);
			expect((await put({ url: "" })).status).toBe(200);
		});
	});

	it("rejects a workspace that is not accessible to the authenticated user", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/auth/v1/user")) {
				return new Response(JSON.stringify({ id: "user-1" }), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const response = await app.request(
			"https://phaseo.app/api/account/settings/privacy?workspaceId=workspace-2",
			{ headers: { authorization: `Bearer ${sessionToken}` } },
			env,
		);
		expect(response.status).toBe(403);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});
});
