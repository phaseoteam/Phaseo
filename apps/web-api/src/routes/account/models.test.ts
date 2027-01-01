import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";

afterEach(() => vi.unstubAllGlobals());

describe("account model source routes", () => {
	it("searches display names and IDs with punctuation-independent words", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requests.push(url);
			if (url.includes("/auth/v1/user")) return Response.json({ id: "user-1" });
			if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
			return Response.json([], { headers: { "content-range": "0-0/0" } });
		}));
		const response = await app.request(
			"https://phaseo.app/api/account/models/catalog/list?resource=models&q=GPT-6%20Astra",
			{ headers: { authorization: "Bearer session-token" } },
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);
		expect(response.status).toBe(200);
		const query = new URL(requests.find((url) => url.includes("/rest/v1/v2_models"))!);
		expect(query.searchParams.get("or")).toBe("(and(model_slug.ilike.%GPT%,model_slug.ilike.%6%,model_slug.ilike.%Astra%),and(name.ilike.%GPT%,name.ilike.%6%,name.ilike.%Astra%))");
	});
	it.each([
		["hidden", "hidden", "eq.true"],
		["missing-organisation", "lab_slug", "is.null"],
	])("filters the full catalog by %s before pagination", async (attention, column, value) => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requests.push(url);
			if (url.includes("/auth/v1/user")) return Response.json({ id: "user-1" });
			if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
			return Response.json([], { headers: { "content-range": "0-0/0" } });
		}));
		const response = await app.request(
			`https://phaseo.app/api/account/models/catalog/list?resource=models&attention=${attention}&page=2&pageSize=25`,
			{ headers: { authorization: "Bearer session-token" } },
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);
		expect(response.status).toBe(200);
		const query = new URL(requests.find((url) => url.includes("/rest/v1/v2_models"))!);
		expect(query.searchParams.get(column)).toBe(value);
		expect(query.searchParams.get("offset")).toBe("25");
		expect(query.searchParams.get("limit")).toBe("25");
	});

	it.each([
		"/api/account/models/catalog/list?resource=models&attention=hidden",
		"/api/account/models/audit/source",
		"/api/account/models/hidden",
		"/api/account/models/provider-audit/source",
		"/api/account/models/catalog/overview",
		"/api/account/models/catalog/successor-routing?model=openai%2Fgpt-test",
		"/api/account/models/openai%2Fgpt-test/source",
		"/api/account/models/openai%2Fgpt-test/pricing-editor",
	])("rejects unauthenticated access to %s with private cache headers", async (path) => {
		const response = await app.request(`https://phaseo.app${path}`, {}, { ENV: "development" });
		expect(response.status).toBe(401);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("vary")).toBe("Authorization, Cookie");
	});

	it("lists only hidden models without loading routes unless requested", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requests.push(url);
			if (url.includes("/auth/v1/user")) return Response.json({ id: "user-1" });
			if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
			if (url.includes("/rest/v1/v2_models")) return Response.json([{ model_id: "test/staged", hidden: true }]);
			return Response.json([]);
		}));
		const response = await app.request(
			"https://phaseo.app/api/account/models/hidden",
			{ headers: { authorization: "Bearer session-token" } },
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ models: [{ model_id: "test/staged", hidden: true }] });
		const query = new URL(requests.find((url) => url.includes("/rest/v1/v2_models"))!);
		expect(query.searchParams.get("hidden")).toBe("eq.true");
		expect(query.searchParams.get("status")).toBeNull();
		expect(requests.some((url) => url.includes("/rest/v1/v2_model_provider_routes"))).toBe(false);
		expect(requests.some((url) => url.includes("/rest/v1/v2_benchmark_results"))).toBe(false);
	});

	it("limits hidden models to unreleased drafts when staged models are requested", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requests.push(url);
			if (url.includes("/auth/v1/user")) return Response.json({ id: "user-1" });
			if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
			if (url.includes("/rest/v1/v2_models")) return Response.json([{ model_id: "test/staged", hidden: true, status: "draft" }]);
			return Response.json([]);
		}));
		const response = await app.request(
			"https://phaseo.app/api/account/models/hidden?staged=true",
			{ headers: { authorization: "Bearer session-token" } },
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);
		expect(response.status).toBe(200);
		const query = new URL(requests.find((url) => url.includes("/rest/v1/v2_models"))!);
		expect(query.searchParams.get("hidden")).toBe("eq.true");
		expect(query.searchParams.get("status")).toBe("eq.draft");
	});

	it("batches hidden model routes into a bounded number of chunked lookups", async () => {
		const routeQueries: URL[] = [];
		const models = Array.from({ length: 30 }, (_, index) => ({ model_id: `test/m${index}`, hidden: true }));
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/auth/v1/user")) return Response.json({ id: "user-1" });
			if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
			if (url.includes("/rest/v1/v2_models")) return Response.json(models);
			if (url.includes("/rest/v1/v2_model_provider_routes")) {
				routeQueries.push(new URL(url));
				return Response.json([{ provider_model_id: "route-1", provider_slug: "test", model_slug: "test/m0", status: "active", access_scope: "internal" }]);
			}
			return Response.json([]);
		}));
		const response = await app.request(
			"https://phaseo.app/api/account/models/hidden?includeRoutes=true",
			{ headers: { authorization: "Bearer session-token" } },
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);
		expect(response.status).toBe(200);
		const body = await response.json() as { models: unknown[]; providerRows: Array<{ provider_api_model_id: string; access_scope: string }> };
		expect(body.models).toHaveLength(30);
		expect(routeQueries).toHaveLength(2);
		expect(routeQueries[0].searchParams.get("model_slug")).toContain("test/m24-flex");
		expect(routeQueries[0].searchParams.get("model_slug")).not.toContain("test/m25");
		expect(body.providerRows).toHaveLength(1);
		expect(body.providerRows[0]).toMatchObject({ access_scope: "internal" });
	});

	it.each([
		"/api/account/models/audit/source",
		"/api/account/models/hidden",
		"/api/account/models/catalog/overview",
		"/api/account/models/openai%2Fgpt-test/pricing-editor",
	])("rejects authenticated non-admin access to %s", async (path) => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "user-1" }), { status: 200 });
			if (url.includes("/rest/v1/users")) return new Response(JSON.stringify({ role: "user" }), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			`https://phaseo.app${path}`,
			{ headers: { authorization: "Bearer session-token" } },
			{
				ENV: "development",
				SUPABASE_URL: "https://example.supabase.co",
				SUPABASE_ANON_KEY: "anon-key",
				SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
			},
		);
		expect(response.status).toBe(403);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});

	it("allows an admin to save a validated pricing SKU through the atomic RPC", async () => {
		const requests: Array<{ url: string; body: string | null }> = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			requests.push({ url, body: typeof init?.body === "string" ? init.body : null });
			if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001" }), { status: 200 });
			if (url.includes("/rest/v1/users")) return new Response(JSON.stringify({ role: "admin" }), { status: 200, headers: { "content-type": "application/json" } });
			if (url.includes("/rest/v1/rpc/mutate_v2_admin_pricing_sku")) return new Response(JSON.stringify({ sku: { sku_id: "00000000-0000-4000-8000-000000000002" }, meters: [] }), { status: 200, headers: { "content-type": "application/json" } });
			return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
		}));

		const response = await app.request(
			"https://phaseo.app/api/account/models/openai%2Fgpt-test/pricing-editor",
			{
				method: "PUT",
				headers: { authorization: "Bearer session-token", "content-type": "application/json" },
				body: JSON.stringify({
					provider_model_id: "openai:gpt-test",
					sku_code: "standard",
					version: 1,
					operation: "text.generate",
					status: "active",
					service_tier_slug: "standard",
					display_name: "Standard",
					currency: "USD",
					effective_from: "2026-08-10T10:00:00.000Z",
					meters: [{ meter_key: "input_tokens", modality: "text", direction: "input", unit: "token", unit_quantity: 1_000_000, price_nanos: 2_000_000_000, display_label: "Input tokens", display_unit: "1M tokens", billable: true, meter_order: 100, metadata: {} }],
				}),
			},
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);

		expect(response.status).toBe(200);
		const rpcRequest = requests.find((request) => request.url.includes("mutate_v2_admin_pricing_sku"));
		expect(rpcRequest).toBeDefined();
		expect(JSON.parse(rpcRequest?.body ?? "{}")).toMatchObject({
			p_actor_user_id: "00000000-0000-4000-8000-000000000001",
			p_model_slug: "openai/gpt-test",
			p_action: "save",
		});
	});

	it("rejects an invalid pricing payload before invoking the database", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001" }), { status: 200 });
			if (url.includes("/rest/v1/users")) return new Response(JSON.stringify({ role: "admin" }), { status: 200, headers: { "content-type": "application/json" } });
			return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
		});
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request(
			"https://phaseo.app/api/account/models/openai%2Fgpt-test/pricing-editor",
			{ method: "PUT", headers: { authorization: "Bearer session-token", "content-type": "application/json" }, body: JSON.stringify({ meters: [] }) },
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);
		expect(response.status).toBe(400);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("mutate_v2_admin_pricing_sku"))).toBe(false);
	});

	it("loads every editable provider-route field for the pricing editor", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requests.push(url);
			if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001" }), { status: 200 });
			if (url.includes("/rest/v1/users")) return new Response(JSON.stringify({ role: "admin" }), { status: 200, headers: { "content-type": "application/json" } });
			if (url.includes("/rest/v1/v2_models")) return new Response(JSON.stringify({ model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai" }), { status: 200, headers: { "content-type": "application/json" } });
			return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
		}));

		const response = await app.request(
			"https://phaseo.app/api/account/models/openai%2Fgpt-test/pricing-editor",
			{ headers: { authorization: "Bearer session-token" } },
			{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" },
		);

		expect(response.status).toBe(200);
		const routeQuery = requests.find((url) => url.includes("/rest/v1/v2_model_provider_routes"));
		expect(routeQuery).toBeDefined();
		for (const field of ["is_stealth", "provider_availability_status", "phaseo_status", "access_scope", "routing_enabled", "input_modalities", "output_modalities", "context_length", "max_output_tokens", "effective_from", "effective_to", "metadata"]) {
			expect(routeQuery).toContain(field);
		}
	});

	it("routes validated catalogue and model graph writes through the audited V2 RPCs", async () => {
		const requests: Array<{ url: string; body: string | null }> = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			requests.push({ url, body: typeof init?.body === "string" ? init.body : null });
			if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001" }), { status: 200 });
			if (url.includes("/rest/v1/users")) return new Response(JSON.stringify({ role: "admin" }), { status: 200, headers: { "content-type": "application/json" } });
			return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
		}));
		const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" };
		const headers = { authorization: "Bearer session-token", "content-type": "application/json" };
		const purgedTags: string[][] = [];
		const executionContext = {
			waitUntil: vi.fn(),
			passThroughOnException: vi.fn(),
			props: {},
			cache: { purge: vi.fn(async ({ tags }: { tags: string[] }) => { purgedTags.push(tags); return { success: true }; }) },
		} as unknown as ExecutionContext;

		const organisation = await app.request("https://phaseo.app/api/account/models/catalog/organisations", { method: "POST", headers, body: JSON.stringify({ organisation_id: "test-lab", name: "Test Lab", social_links: [] }) }, env, executionContext);
		const graph = await app.request("https://phaseo.app/api/account/models/openai%2Fgpt-test/graph", { method: "PUT", headers, body: JSON.stringify({ modelId: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", provider_capabilities: [{ provider_id: "external-provider", provider_model_id: "external-route", provider_model_slug: "gpt-test", capability_id: "text.generate", previous_capability_id: "chat.generate" }] }) }, env, executionContext);
		const route = await app.request("https://phaseo.app/api/account/models/openai%2Fgpt-test/provider-routes", { method: "PUT", headers, body: JSON.stringify({ provider_slug: "external-provider", provider_model_slug: "gpt-test", status: "active", routing_enabled: false }) }, env, executionContext);

		expect(organisation.status).toBe(200);
		expect(graph.status).toBe(200);
		expect(route.status).toBe(200);
		expect(requests.some((request) => request.url.includes("/rpc/mutate_v2_admin_catalogue"))).toBe(true);
		expect(requests.some((request) => request.url.includes("/rpc/mutate_v2_admin_model_graph_editable"))).toBe(true);
		expect(requests.find((request) => request.url.includes("/rpc/mutate_v2_admin_model_graph_editable"))?.body).toContain("previous_capability_id");
		expect(requests.some((request) => request.url.includes("/rpc/mutate_v2_admin_provider_route"))).toBe(true);
		expect(purgedTags).toHaveLength(3);
		expect(purgedTags.every((tags) => tags.includes("web-api-models") && tags.includes("web-api-gateway-models"))).toBe(true);
	});
	it("submits a model and successor as one RPC and reports validation failure", async () => {
		const requests: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			requests.push(url);
			if (url.includes("/auth/v1/user")) return Response.json({ id: "00000000-0000-4000-8000-000000000001" });
			if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
			if (url.includes("/rpc/mutate_v2_admin_model_graph_editable")) return Response.json({ message: "recommended successor cannot be the same model" }, { status: 400 });
			return Response.json({ ok: true });
		}));
		const response = await app.request("https://phaseo.app/api/account/models/openai%2Fgpt-test/graph", {
			method: "PUT",
			headers: { authorization: "Bearer session-token", "content-type": "application/json" },
			body: JSON.stringify({ modelId: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", replacement_model_id: "openai/gpt-test" }),
		}, { ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" });
		expect(response.status).toBe(409);
		expect(requests.filter((url) => url.includes("/rpc/"))).toEqual([expect.stringContaining("/rpc/mutate_v2_admin_model_graph_editable")]);
	});
    it("end-dates a saved price and rejects deletion without a delete RPC", async () => {
        const requests: Array<{ url: string; body: string | null }> = [];
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            requests.push({ url, body: typeof init?.body === "string" ? init.body : null });
            if (url.includes("/auth/v1/user")) return Response.json({ id: "00000000-0000-4000-8000-000000000001" });
            if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
            return Response.json({ sku: { effective_to: "2026-12-01T00:00:00Z" }, meters: [] });
        }));
        const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" };
        const headers = { authorization: "Bearer session-token", "content-type": "application/json" };
        const url = "https://phaseo.app/api/account/models/openai%2Fgpt-test/pricing-editor/00000000-0000-4000-8000-000000000002";
        const response = await app.request(url + "/end-date", { method: "POST", headers, body: JSON.stringify({ effective_to: "2026-12-01T00:00:00Z" }) }, env);
        expect(response.status).toBe(200);
        expect(JSON.parse(requests.find((request) => request.url.includes("/rpc/"))!.body!)).toMatchObject({ p_action: "end_date", p_model_slug: "openai/gpt-test", p_sku: { sku_id: "00000000-0000-4000-8000-000000000002", effective_to: "2026-12-01T00:00:00Z" } });
        const rpcCount = requests.filter((request) => request.url.includes("/rpc/")).length;
        expect((await app.request(url, { method: "DELETE", headers }, env)).status).toBe(405);
        expect((await app.request(url + "/end-date", { method: "POST", headers, body: JSON.stringify({ effective_to: "bad-date" }) }, env)).status).toBe(400);
        expect(requests.filter((request) => request.url.includes("/rpc/"))).toHaveLength(rpcCount);
    });

	it("approves successor routing through the admin RPC and reports rejections", async () => {
		const requests: Array<{ url: string; body: string | null }> = [];
		let role = "admin";
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			requests.push({ url, body: typeof init?.body === "string" ? init.body : null });
			if (url.includes("/auth/v1/user")) return Response.json({ id: "00000000-0000-4000-8000-000000000001" });
			if (url.includes("/rest/v1/users")) return Response.json({ role });
			if (url.includes("/rpc/set_model_successor_routing") && requests.filter((request) => request.url.includes("/rpc/set_model_successor_routing")).length > 1) {
				return Response.json({ message: "Successor openai/gpt-free cannot be approved: free_to_paid" }, { status: 400 });
			}
			return Response.json({ model_slug: "openai/gpt-old", auto_route_enabled: true, approval_current: true });
		}));
		const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" };
		const headers = { authorization: "Bearer session-token", "content-type": "application/json" };
		const url = "https://phaseo.app/api/account/models/catalog/successor-routing";
		const post = (body: unknown) => app.request(url, { method: "POST", headers, body: JSON.stringify(body) }, env);

		const approved = await post({ model: "openai/gpt-old", enabled: true, allowWarnings: true, notes: "reviewed" });
		expect(approved.status).toBe(200);
		expect(approved.headers.get("cache-control")).toBe("private, no-store");
		expect(await approved.json()).toEqual({ routing: { model_slug: "openai/gpt-old", auto_route_enabled: true, approval_current: true } });
		expect(JSON.parse(requests.find((request) => request.url.includes("/rpc/set_model_successor_routing"))!.body!)).toEqual({
			p_actor_user_id: "00000000-0000-4000-8000-000000000001", p_model_slug: "openai/gpt-old", p_enabled: true, p_allow_incompatible: true, p_notes: "reviewed",
		});

		const rejected = await post({ model: "openai/gpt-free", enabled: true });
		expect(rejected.status).toBe(409);
		expect(await rejected.json()).toMatchObject({ error: "successor_routing_rejected", message: expect.stringContaining("free_to_paid") });

		const rpcCount = requests.filter((request) => request.url.includes("/rpc/")).length;
		expect((await post({ model: "", enabled: true })).status).toBe(400);
		expect((await app.request(`${url}?model=`, { headers }, env)).status).toBe(400);
		role = "user";
		expect((await post({ model: "openai/gpt-old", enabled: false })).status).toBe(403);
		expect((await app.request(`${url}?model=openai%2Fgpt-old`, { headers }, env)).status).toBe(403);
		expect(requests.filter((request) => request.url.includes("/rpc/"))).toHaveLength(rpcCount);
	});

});

describe("provider residency editing", () => {
  it.each(["admin", "user", "anonymous"])("authorizes notice saves and clear requests for %s", async (role) => {
    const payloads: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/user")) return role === "anonymous" ? Response.json({}, { status: 401 }) : Response.json({ id: "00000000-0000-4000-8000-000000000001" });
      if (url.includes("/rest/v1/users")) return Response.json({ role });
      if (url.includes("/rpc/mutate_v2_admin_model_notice")) { payloads.push(JSON.parse(String(init?.body))); return Response.json(null); }
      return Response.json([]);
    }));
    const env = { ENV: "development" as const, SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" };
    const headers = { authorization: "Bearer session-token", "content-type": "application/json" };
    const url = "https://phaseo.app/api/account/models/openai%2Fgpt-test/notice";
    for (const notice of [{ tone: "warning", markdown: "Notice" }, null]) {
      const response = await app.request(url, { method: "PUT", headers, body: JSON.stringify(notice) }, env);
      expect(response.status).toBe(role === "admin" ? 200 : role === "user" ? 403 : 401);
    }
    if (role === "admin") {
      expect(payloads).toEqual([{ p_actor_user_id: "00000000-0000-4000-8000-000000000001", p_model_slug: "openai/gpt-test", p_notice: { tone: "warning", markdown: "Notice" } }, { p_actor_user_id: "00000000-0000-4000-8000-000000000001", p_model_slug: "openai/gpt-test", p_notice: null }]);
      expect((await app.request(url, { method: "PUT", headers, body: "{broken" }, env)).status).toBe(400);
      expect((await app.request(url, { method: "PUT", headers, body: JSON.stringify({ tone: "invalid", markdown: "Notice" }) }, env)).status).toBe(400);
      expect(payloads).toHaveLength(2);
    } else expect(payloads).toHaveLength(0);
  });
  it.each(["admin", "user", "anonymous"])("restricts provider creation and forwards regional fields for %s", async (role) => {
    let payload: unknown;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/user")) return role === "anonymous" ? Response.json({}, { status: 401 }) : Response.json({ id: "00000000-0000-4000-8000-000000000001" });
      if (url.includes("/rest/v1/users")) return Response.json({ role });
      if (url.includes("/rpc/mutate_v2_admin_provider_offer")) { payload = JSON.parse(String(init?.body)); return Response.json({ provider_slug: "openai-eu" }); }
      return Response.json([]);
    }));
    const offer = { api_provider_id: "openai-eu", api_provider_name: "OpenAI", parent_provider_slug: "openai", offer_scope: "regional", offer_label: "Europe", residency_mode: "provider_managed", default_execution_regions: ["eu"], default_data_regions: ["eu"], country_code: "US", subdivision_code: "US-CA", base_url: "https://eu.example.com/v1", link: "https://example.com" };
    const response = await app.request("https://phaseo.app/api/account/models/catalog/providers", { method: "POST", headers: { authorization: "Bearer session-token", "content-type": "application/json" }, body: JSON.stringify(offer) }, { ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" });
    expect(response.status).toBe(role === "admin" ? 200 : role === "user" ? 403 : 401);
    if (role === "admin") expect(payload).toMatchObject({ p_action: "create", p_provider_slug: "openai-eu", p_payload: offer });
    else expect(payload).toBeUndefined();
  });
  it.each(["admin", "user", "anonymous"])("restricts regional writes for %s", async (role) => {
    let payload: any;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url=String(input);
      if (url.includes("/auth/v1/user")) return role === "anonymous" ? Response.json({}, { status: 401 }) : Response.json({ id: "00000000-0000-4000-8000-000000000001" });
      if (url.includes("/rest/v1/users")) return Response.json({ role });
      if (url.includes("/rpc/mutate_v2_admin_provider_residency")) { payload=JSON.parse(String(init?.body)); return Response.json({ provider_slug: "openai-eu" }); }
      return Response.json([]);
    }));
    const policy={ residency_mode: "provider_managed", default_execution_regions: ["eu"], default_data_regions: ["eu"] };
    const response=await app.request("https://phaseo.app/api/account/models/catalog/providers/openai-eu/residency", { method: "PUT", headers: { authorization: "Bearer session-token", "content-type": "application/json" }, body: JSON.stringify(policy) }, { ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" });
    expect(response.status).toBe(role === "admin" ? 200 : role === "user" ? 403 : 401);
    if (role === "admin") expect(payload).toMatchObject({ p_provider_slug: "openai-eu", p_policy: policy });
    else expect(payload).toBeUndefined();
  });
});


describe("admin stealth routes", () => {
  it.each([true, false, undefined])("preserves explicit or omitted stealth flag: %s", async (stealth) => {
    let payload: any;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/user")) return Response.json({ id: "00000000-0000-4000-8000-000000000001" });
      if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
      if (url.includes("/rpc/mutate_v2_admin_provider_route")) payload = JSON.parse(String(init?.body));
      return Response.json({});
    }));
    const response = await app.request("https://phaseo.app/api/account/models/stealth%2Fpreview/provider-routes", {
      method: "PUT", headers: { authorization: "Bearer session-token", "content-type": "application/json" },
      body: JSON.stringify({ provider_slug: "test", provider_model_slug: "private-upstream", is_stealth: stealth }),
    }, { ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" });
    expect(response.status).toBe(200);
    expect(payload.p_route.is_stealth).toBe(stealth);
    expect(Object.hasOwn(payload.p_route, "is_stealth")).toBe(stealth !== undefined);
  });
});

it.each([false, true])("manual model announcement sends only after its card is ready (ready=%s)", async (ready) => {
	const card = "https://phaseo.app/og/models/lab/model";
	const webhook = "https://discord.com/api/webhooks/123/test-token";
	const requests: string[] = [];
	let sentBody: BodyInit | null | undefined;
	let webhookCalled = false;
	const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII="), c => c.charCodeAt(0));
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		requests.push(url);
		if (url.includes("/auth/v1/user")) return Response.json({ id: "user-1" });
		if (url.includes("/rest/v1/users")) return Response.json({ role: "admin" });
		if (url.includes("/rest/v1/v2_models")) return Response.json([{ model_slug: "lab/model", hidden: false, status: "active", catalogue_status: "available" }]);
		if (url === card) return ready ? new Response(png, { headers: { "content-type": "image/png" } }) : new Response("not ready", { status: 503 });
		if (url === webhook) { webhookCalled = true; sentBody = init?.body; return new Response(null, { status: 204 }); }
		if (url.includes("/rest/v1/model_discovery_public_announcements")) return new Response(null, { status: 201 });
		throw new Error("Unexpected request " + url);
	}));
	const payload = { modelId: "lab/model", payload: { username: "Phaseo", content: "", allowed_mentions: { parse: [], roles: [], users: [] }, embeds: [{ title: "Model", image: { url: card } }] } };
	const response = await app.request("https://phaseo.app/api/account/models/catalog/model-announcements",
		{ method: "POST", headers: { authorization: "Bearer session-token", "content-type": "application/json" }, body: JSON.stringify(payload) },
		{ ENV: "development", SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-role-key", DISCORD_WEBHOOK_NEW_MODELS_PUBLIC: webhook });
	expect(response.status).toBe(ready ? 200 : 503);
	expect(webhookCalled).toBe(ready);
	expect(requests.some(url => url.includes("/rest/v1/model_discovery_public_announcements"))).toBe(ready);
	if (ready) {
		expect(sentBody).toBeInstanceOf(FormData);
		const embed = JSON.parse((sentBody as FormData).get("payload_json") as string).embeds[0];
		expect(embed.image.url).toBe("attachment://model-0.png");
	}
});
