import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { DeploymentExperiment } from "../../../../api/src/core/provider-experiments";
import * as shared from "@/models/shared-model-queries";
import * as sync from "./provider-catalog-sync";
import app from "@/index";
import { normalizeProviderCatalog } from "./provider-catalog";
import { normalizedCatalogDocument } from "./provider-catalog-overrides";

const env = {
	ENV: "development" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_ANON_KEY: "anon-key",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

describe("provider catalog management API", () => {
	afterEach(() => vi.unstubAllGlobals());

	function stubEditorRead(options: {
		role?: string;
		linkRole?: string;
		providerMetadata?: Record<string, unknown>;
		applicationStatus?: string;
		applicationType?: "new" | "claim";
		submittedBy?: string;
		linkStatus?: "pending" | "active";
		linkedBy?: string;
	} = {}) {
		const {
			role = "user",
			providerMetadata = {},
			applicationStatus,
			applicationType = "new",
			submittedBy = "provider-user",
			linkStatus = "active",
			linkedBy = "provider-user",
		} = options;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "provider-user", email: "provider@example.com" }), { status: 200 });
			if (url.includes("/rest/v1/users")) return new Response(JSON.stringify([{ role }]), { status: 200 });
			if (url.includes("/rest/v1/workspace_members")) return new Response(JSON.stringify([{ workspace_id: "workspace-1" }]), { status: 200 });
			if (url.includes("/rest/v1/workspaces")) return new Response(JSON.stringify([]), { status: 200 });
			if (url.includes("/rest/v1/provider_account_links")) return new Response(JSON.stringify([{ provider_slug: "synthetic", workspace_id: "workspace-1", role: options.linkRole ?? "editor", status: linkStatus, linked_by: linkedBy }]), { status: 200 });
			if (url.includes("/rest/v1/v2_providers")) return new Response(JSON.stringify([{ provider_slug: "synthetic", name: "Synthetic", status: "disabled", metadata: providerMetadata }]), { status: 200 });
			if (url.includes("/rest/v1/provider_onboarding_submissions")) return new Response(JSON.stringify(applicationStatus ? [{ application_type: applicationType, submitted_by: submittedBy, provider_review_status: applicationStatus }] : []), { status: 200 });
			if (url.includes("/rest/v1/provider_catalog_sources")) return new Response(JSON.stringify([{ provider_slug: "synthetic", catalog_url: "https://provider.example/catalog.json", management_mode: "managed", managed_catalog: { data: [{ id: "synthetic/model-a", name: "Model A", provider_model_slug: "model-a", input_modalities: ["text"], output_modalities: ["text"], availability: "not_ready", capabilities: [{ id: "chat.completions", parameters: [] }], pricing: [] }] }, managed_updated_at: "2026-09-10T12:00:00Z", updated_at: "2026-09-10T12:00:00Z", last_success_at: "2026-09-10T12:00:00Z", last_error: null, last_polled_at: null }]), { status: 200 });
			if (url.includes("/rest/v1/provider_catalog_sync_runs")) return new Response(JSON.stringify([]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
	}
	it("validates a managed draft without saving it or triggering a sync",async()=>{
		stubEditorRead();
		const path="https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic";
		const check=(catalog:unknown)=>app.request(path,{
			method:"PUT",headers:{authorization:"Bearer session-token","content-type":"application/json"},
			body:JSON.stringify({catalog,validateOnly:true}),
		},env);
		const result=await check({data:[{id:"synthetic/new",name:"synthetic/new",provider_model_slug:"new",availability:"not_ready",
			input_modalities:["text"],output_modalities:["text"],capabilities:[{id:"text.generate",parameters:[]}],pricing:[]}]});
		expect(await result.json()).toMatchObject({ok:true,issues:[]});
		expect((await check({mode:"remote"})).status).toBe(400);
		expect((await check({refresh:true})).status).toBe(400);
		expect(vi.mocked(fetch).mock.calls.some(([input])=>String(input instanceof Request ? input.url:input).includes("/rpc/save"))).toBe(false);
	});
	it("filters model search and prevents disabled scheduling",async()=>{
		stubEditorRead();
		const path="https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic/hub/";
		const headers={authorization:"Bearer session-token"};
		const result=await app.request(path+"options?q=lab%2Fmodel",{headers},env);
		expect(result.status).toBe(200);
		const urls=vi.mocked(fetch).mock.calls.map(([input])=>new URL(input instanceof Request?input.url:String(input)));
		const query=urls.find(url=>url.pathname.endsWith("/v2_models"))!.searchParams;
		expect(query.get("hidden")).toBe("eq.false");
		expect(query.get("catalogue_status")).toBe("in.(available,preview,limited_access)");
		expect(query.get("retired_at")).toBe("is.null");
		expect((await app.request(path+"schedule",{headers,method:"POST",body:JSON.stringify({cancel:crypto.randomUUID()})},env)).status).toBe(403);
	});

	it("gates hub metrics by active provider membership, approval and public model ownership", async () => {
		const path = "https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic/hub";
		const auth = { headers: { authorization: "Bearer session-token" } };
		expect((await app.request(path, {}, env)).status).toBe(401);
		stubEditorRead({ linkStatus: "pending" });
		expect((await app.request(path, auth, env)).status).toBe(403);
		stubEditorRead({ applicationStatus: "rejected" });
		expect((await app.request(path, auth, env)).status).toBe(403);
		stubEditorRead();
		expect((await app.request(path + "?model=", auth, env)).status).toBe(400);
		const response = await app.request(path + "?model=other%2Fprivate", auth, env);
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toContain("no-store");
		const urls = vi.mocked(fetch).mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input)));
		const route = urls.find(url => url.pathname.endsWith("/v2_model_provider_routes"))!;
		expect(route.searchParams.get("provider_slug")).toBe("eq.synthetic");
		expect(route.searchParams.get("access_scope")).toBe("eq.public");
		expect(route.searchParams.get("is_stealth")).toBe("eq.false");
		expect(route.searchParams.get("v2_models.hidden")).toBe("eq.false");
		expect(urls.some(url => url.pathname.includes("/rpc/"))).toBe(false);
		const list = await app.request(path, auth, env);
		expect(await list.json()).toEqual({ models: [] });
		expect(list.headers.get("cache-control")).toContain("no-store");
	});

	it("serves an authenticated report with public aggregates only, and fails closed on query errors", async () => {
		const path = "https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic/hub?model=lab%2Fmodel";
		const auth = { headers: { authorization: "Bearer session-token" } };
		stubEditorRead();
		const fallback = vi.mocked(fetch).getMockImplementation()!;
		let unavailable = false;
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.pathname.endsWith("/v2_model_provider_routes")) return Response.json([{ model_slug: "lab/model" }]);
			if (url.pathname.endsWith("/get_v2_model_pricing")) return Response.json([{
				provider: { api_provider_id: "synthetic" }, provider_models: [{ service_tier: "standard" }], pricing_rules: [],
			}]);
			if (url.pathname.endsWith("/get_v2_provider_hub_recent_attempts")) {
				return Response.json([
					{ service_tier: "priority", first_attempts: 11, first_successes: 11, retries: 0, retry_successes: 0 },
					{ service_tier: "standard", first_attempts: 8, first_successes: 4, retries: 4, retry_successes: 2 },
				]);
			}
			if (url.pathname.endsWith("/get_v2_model_provider_tier_health_metrics")) {
				if (unavailable) return Response.json({ message: "private error" }, { status: 400 });
				return Response.json([{ provider_id: "synthetic", service_tier: "standard", success_requests: 5, error_code_counts: { secret: 1 } }]);
			}
			return fallback(input, init);
		});
		const result = await app.request(path, auth, env);
		expect(result.status).toBe(200);
		expect(result.headers.get("cache-control")).toContain("no-store");
		const report = await result.json();
		expect(report).toMatchObject({ tiers: [{
			tier: "standard", completed: 5, share: 1,
			recent: { first: 8, firstOk: 4, retries: 4, retryOk: 2 },
		}] });
		expect(JSON.stringify(report)).not.toContain("secret");
		expect(report).toMatchObject({ publication: null, experimentUnavailable: true });
		const enabled = await app.request(path, auth, { ...env, PROVIDER_HUB_PUBLISH_ENABLED: "true" });
		expect(await enabled.json()).toMatchObject({ publication: { version: "2026-09-10T12:00:00Z", remote: false } });
		unavailable = true;
		const failure = await app.request(path, auth, env);
		expect(failure.status).toBe(503);
		expect(await failure.text()).not.toContain("private error");
	});

	it("requires an active link for publishing, owner access for experiments and rejects price overrides on arms", async () => {
		const path = "https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic/hub/";
		const post = (resource: string, data: object, enabled = true) => app.request(path + resource, {
			method: "POST", body: JSON.stringify(data), headers: { authorization: "Bearer session-token" },
		}, { ...env, PROVIDER_HUB_PUBLISH_ENABLED: String(enabled) });
		const experiment = { model: "lab/model", action: "start", pct: 10, revision: "new" };
		const rates = { input: 1, output: 2, cache: null };
		const price = { model: experiment.model, tier: "standard", before: rates, after: { ...rates, input: 2 }, version: "2026-01-01T00:00:00Z" };
		expect((await app.request(path + "pricing", { method: "POST" }, env)).status).toBe(401);
		stubEditorRead({ linkStatus: "pending" });
		expect((await post("pricing", price)).status).toBe(403);
		stubEditorRead();
		expect((await post("experiment", experiment)).status).toBe(403);
		stubEditorRead({ role: "admin" });
		expect((await post("pricing", price, false)).status).toBe(403);
		expect((await post("experiment", { ...experiment, rates })).status).toBe(400);
		expect((await post("experiment", { ...experiment, challenger: "another-model" })).status).toBe(400);
		expect((await post("pricing", { ...price, arm: "B" })).status).toBe(400);
		expect((await post("experiment", experiment)).status).toBe(409);
	});

	it("only starts the verified active standard route for a linked owner", async () => {
		stubEditorRead({ linkRole: "owner" });
		const fallback = vi.mocked(fetch).getMockImplementation()!;
		let control = "old";
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.pathname.endsWith("/get_v2_model_pricing")) return Response.json([{
				provider: { api_provider_id: "synthetic" }, provider_models: [{ provider_model_slug: control,
					is_active_gateway: true, endpoint: "text.generate", capability_status: "active", service_tier: "standard" }],
			}]);
			return fallback(input, init);
		});
		const commands: unknown[] = [];
		const binding = { idFromName: String, get: () => ({ fetch: async (_url: string, init: RequestInit) => {
			const { command } = JSON.parse(String(init.body));
			commands.push(command);
			return Response.json({ control: "a", challenger: "b", revision: "v1:new", status: command.action === "start" ? "running" : "ready" });
		} }) };
		const edit = { model: "lab/model", action: "start", pct: 5, revision: "v1:new" };
		const launch = () => app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic/hub/experiment", {
			method: "POST", body: JSON.stringify(edit), headers: { authorization: "Bearer session-token" },
		}, { ...env, PROVIDER_EXPERIMENTS: binding });
		expect((await launch()).status).toBe(409);
		control = "a";
		const result = await launch();
		expect(result.status).toBe(200);
		expect(result.headers.get("cache-control")).toContain("no-store");
		expect(commands).toEqual([{ action: "read" }, { action: "read" }, { ...edit, actor: "provider-user" }]);
	});

	it("runs a linked owner's experiment through the gateway controller and stops it on a published discount", async () => {
		stubEditorRead({ linkRole: "owner" });
		const model = "lab/model";
		const pair = { provider: "synthetic", model, control: "atlas-a", challenger: "atlas-b", revision: "v1" };
		const db = new DatabaseSync(":memory:");
		const controller = new DeploymentExperiment({ exec(query: string, ...args: string[]) {
			const rows = db.prepare(query).all(...args);
			return { toArray: () => rows, one: () => rows[0] };
		} } as unknown as SqlStorage);
		const binding = { idFromName: String, get: () => ({ fetch: async (_url: string, init: RequestInit) => {
			const { provider, model: name, command } = JSON.parse(String(init.body));
			expect([provider, name]).toEqual([pair.provider, model]);
			return Response.json(controller.handle(pair, command));
		} }) };
		const version = "2026-09-10T12:00:00Z";
		let current = version;
		const before = { input: 2, output: 4, cache: 0.5 };
		const after = { input: 1.75, output: 3.5, cache: 0.4375 };
		const pricing = Object.entries(before).map(([key, amount]) => ({
			meter_key: (key === "cache" ? "cached_read" : key) + "_text_tokens", modality: "text",
			unit: "token", unit_quantity: 1000000, direction: key === "output" ? "output" : "input",
			price_nanos: amount * 1e9, display_label: key, display_unit: "1M tokens",
		}));
		let document = { data: [{ id: model, name: "Atlas", provider_model_slug: pair.control, availability: "ready",
			input_modalities: ["text"], output_modalities: ["text"], capabilities: [{ id: "text.generate", parameters: [] }], pricing }] };
		const fallback = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const { pathname } = new URL(input instanceof Request ? input.url : String(input));
			if (pathname.endsWith("/provider_catalog_sources")) return Response.json([{
				provider_slug: pair.provider, management_mode: "managed", managed_catalog: document, managed_updated_at: current,
			}]);
			if (pathname.endsWith("/v2_meter_definitions")) return Response.json(pricing);
			if (pathname.endsWith("/v2_model_provider_routes")) return Response.json([{ model_slug: model }]);
			if (pathname.endsWith("/get_v2_model_pricing")) return Response.json([{
				provider: { api_provider_id: pair.provider },
				provider_models: [{ provider_model_slug: pair.control, is_active_gateway: true, endpoint: "text.generate",
					capability_status: "active", service_tier: "standard" }],
				pricing_rules: document.data[0].pricing.map(p => ({ capability_id: "text.generate", meter: p.meter_key,
					currency: "USD", unit_size: p.unit_quantity, unit: p.unit, price_per_unit: p.price_nanos / 1e9 })),
			}]);
			if (pathname.endsWith("/save_provider_managed_catalog")) {
				const payload = JSON.parse(String(init?.body));
				expect(payload).toMatchObject({ p_actor_kind: "provider", p_actor_id: "provider-user", p_expected_version: current });
				document = payload.p_document;
				current = "2026-09-11T12:00:00Z";
				return Response.json({});
			}
			return fallback(input, init);
		});
		// Simulate a stale public cache for the duration of the publication.
		const cached = vi.spyOn(shared, "sharedModelPricingRows").mockResolvedValue([]);
		const synced = vi.spyOn(sync, "syncProviderCatalog").mockResolvedValue({ status: "applied" });
		const path = "https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic/hub";
		const headers = { authorization: "Bearer session-token" };
		const config = { ...env, PROVIDER_EXPERIMENTS: binding, PROVIDER_HUB_PUBLISH_ENABLED: "true" };
		const post = (route: string, body: unknown) => app.request(path + "/" + route,
			{ method: "POST", body: JSON.stringify(body), headers }, config, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as any);
		const report = async () => (await app.request(path + "?model=lab%2Fmodel", { headers }, config)).json() as Promise<any>;
		try {
			const initial = await report();
			expect(initial).toMatchObject({ experiment: { status: "ready" }, tiers: [{ rates: before }] });
			const start = { action: "start", model, revision: initial.experiment.revision, pct: 10 };
			expect(await (await post("experiment", start)).json()).toMatchObject({ status: "running", pct: 10 });
			expect((await post("experiment", start)).status).toBe(409);
			const change = { model, tier: "standard", before, after, version: initial.publication.version };
			const schedules = { idFromName: String, get: () => ({ fetch: async () => Response.json([{ status: "restoring" }]) }) };
			const blocked = await app.request(path + "/pricing", { method: "POST", body: JSON.stringify(change), headers },
				{ ...config, PROVIDER_SCHEDULES: schedules });
			expect(blocked.status).toBe(409);
			expect((await report()).experiment.status).toBe("running");
			expect(synced).not.toHaveBeenCalled();
			expect(await (await post("pricing", change)).json()).toMatchObject({ status: "applied" });
			expect((await post("pricing", change)).status).toBe(409);
			expect(synced).toHaveBeenCalledTimes(1);
			expect(await report()).toMatchObject({ experiment: { status: "repriced" }, tiers: [{ rates: after }] });
		} finally {
			cached.mockRestore();
			synced.mockRestore();
			db.close();
		}
	});

	it("does not expose a provider catalog to signed-out callers", async () => {
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {}, env);

		expect(response.status).toBe(401);
		expect(response.headers.get("cache-control")).toContain("no-store");
	});
	it("ignores unchanged polls when reading the latest catalog revision", async () => {
		stubEditorRead();
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", { headers: { authorization: "Bearer session-token" } }, env);
		expect(response.status).toBe(200);
		const urls = vi.mocked(fetch).mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input)));
		const latest = urls.find(url => url.pathname.endsWith("/provider_catalog_sync_runs"));
		expect(latest?.searchParams.get("status")).toBe("neq.not_modified");
	});

	it("keeps the lightweight revision check private and returns the managed document version", async () => {
		const path = "https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic/version";
		expect((await app.request(path, {}, env)).status).toBe(401);
		stubEditorRead();
		const response = await app.request(path, { headers: { authorization: "Bearer session-token" } }, env);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({ ok: true, catalog_version: "2026-09-10T12:00:00Z" });
		expect(response.headers.get("cache-control")).toContain("no-store");
	});

	it("does not allow signed-out catalog writes", async () => {
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ catalog: { data: [] } }),
		}, env);

		expect(response.status).toBe(401);
		expect(response.headers.get("cache-control")).toContain("no-store");
	});

	it("keeps provider catalog editing closed until the application is approved", async () => {
		stubEditorRead({ providerMetadata: { self_serve: { provider_review_status: "awaiting_approval" } } });
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			method: "PUT",
			headers: { authorization: "Bearer session-token", "content-type": "application/json" },
			body: JSON.stringify({ catalog: { data: [] } }),
		}, env);

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toMatchObject({ error: "provider_application_not_approved" });
		expect(vi.mocked(fetch).mock.calls.some(([input, init]) => {
			const url = input instanceof Request ? input.url : String(input);
			return url.includes("/rest/v1/rpc/restore_provider_catalog_feed") && (input instanceof Request ? input.method : init?.method) === "POST";
		})).toBe(false);
	});

	it("keeps a legacy provider claim locked without self-serve metadata", async () => {
		stubEditorRead({
			providerMetadata: { website_url: "https://provider.example" },
			applicationStatus: "awaiting_approval",
			applicationType: "claim",
			linkStatus: "pending",
		});
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			method: "PUT",
			headers: { authorization: "Bearer session-token", "content-type": "application/json" },
			body: JSON.stringify({ catalog: { data: [] } }),
		}, env);

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toMatchObject({ error: "provider_application_not_approved" });
		expect(vi.mocked(fetch).mock.calls.some(([input, init]) => {
			const url = input instanceof Request ? input.url : String(input);
			return url.includes("/rest/v1/rpc/restore_provider_catalog_feed") && (input instanceof Request ? input.method : init?.method) === "POST";
		})).toBe(false);
	});

	it("keeps the incumbent provider owner able to edit while another workspace claim is pending", async () => {
		stubEditorRead({
			providerMetadata: { website_url: "https://provider.example" },
			applicationStatus: "awaiting_approval",
			applicationType: "claim",
			submittedBy: "claimant-user",
			linkStatus: "active",
			linkedBy: "provider-user",
		});
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			method: "PUT",
			headers: { authorization: "Bearer session-token", "content-type": "application/json" },
			body: JSON.stringify({ catalog: { mode: "remote" } }),
		}, env);

		expect(response.status).toBe(200);
		expect(vi.mocked(fetch).mock.calls.some(([input, init]) => {
			const url = input instanceof Request ? input.url : String(input);
			return url.includes("/rest/v1/rpc/restore_provider_catalog_feed") && (input instanceof Request ? input.method : init?.method) === "POST";
		})).toBe(true);
	});

	it("allows a linked provider editor to read its own catalog", async () => {
		stubEditorRead();
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			headers: { authorization: "Bearer session-token" },
		}, env);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			source: { management_mode: "managed" },
			models: [expect.objectContaining({ id: "synthetic/model-a", availability: "not_ready" })],
		});
	});

	it("denies a provider user from reading another provider catalog", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "provider-user", email: "provider@example.com" }), { status: 200 });
			if (url.includes("/rest/v1/users")) return new Response(JSON.stringify([{ role: "user" }]), { status: 200 });
			if (url.includes("/rest/v1/workspace_members")) return new Response(JSON.stringify([{ workspace_id: "workspace-1" }]), { status: 200 });
			if (url.includes("/rest/v1/workspaces")) return new Response(JSON.stringify([]), { status: 200 });
			if (url.includes("/rest/v1/provider_account_links")) return new Response(JSON.stringify([]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/other-provider", {
			headers: { authorization: "Bearer session-token" },
		}, env);

		expect(response.status).toBe(403);
		expect(response.headers.get("cache-control")).toContain("no-store");
	});

	it("authorizes a database-backed admin without requiring a provider link", async () => {
		stubEditorRead({ role: "admin" });
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", { headers: { authorization: "Bearer session-token" } }, env);
		expect(response.status).toBe(200);
		expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes("provider_account_links"))).toBe(false);
	});

	it("compares the document revision rather than the background sync timestamp", async () => {
		stubEditorRead();
		const original = vi.mocked(fetch).getMockImplementation()!;
		let payload: Record<string, unknown> = {};
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("rpc/restore_provider_catalog_feed") && init?.method === "POST") {
				payload = JSON.parse(String(init.body));
				return Response.json({ message: "provider_catalog_version_conflict" }, { status: 409 });
			}
			return original(input, init);
		});
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			method: "PUT", headers: { authorization: "Bearer session-token", "content-type": "application/json" },
			body: JSON.stringify({ catalog: { mode: "remote" }, expectedUpdatedAt: "2026-09-10T12:00:00Z" }),
		}, env);
		expect(response.status).toBe(409);
		expect(payload.p_expected_version).toBe("2026-09-10T12:00:00Z");
		expect(payload.p_actor_id).toBe("provider-user");
		expect(payload.p_actor_kind).toBe("provider");
	});

	it("accepts the wrapped remote-mode payload used by the settings action", async () => {
		stubEditorRead();
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			method: "PUT",
			headers: { authorization: "Bearer session-token", "content-type": "application/json" },
			body: JSON.stringify({ catalog: { mode: "remote" } }),
		}, env);

		expect(response.status).toBe(200);
	});
	it.each(["admin", "user"])("allows description edits only for Phaseo admins (%s)", async (role) => {
		stubEditorRead({ role });
		const original = vi.mocked(fetch).getMockImplementation()!;
		const feed = normalizeProviderCatalog({ data: [{ id: "synthetic/model-a", name: "Feed name", provider_model_slug: "native", availability: "not_ready", capabilities: ["chat.completions"] }] }).allModels;
		let saved: Record<string, unknown> = {};
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("/rest/v1/provider_catalog_sources") && (!init?.method || init.method === "GET")) return Response.json([{ provider_slug: "synthetic", management_mode: "remote", status: "active", catalog_url: "https://provider.example/catalog.json", feed_models: feed, catalog_overrides: { "synthetic/model-a": { name: { value: "Pinned", actor_id: "previous-operator", actor_kind: "phaseo", edited_at: "2026-10-07T00:00:00Z" } } }, updated_at: "2026-10-07T00:00:00Z" }]);
			if (url.includes("/rpc/save_provider_catalog_overrides")) { saved = JSON.parse(String(init?.body)); return new Response(null, { status: 204 }); }
			return original(input, init);
		});
		const response = await app.request("https://phaseo.app/api/account/settings/provider-onboarding/catalog/synthetic", {
			method: "PUT", headers: { authorization: "Bearer session-token", "content-type": "application/json" },
			body: JSON.stringify({ expectedUpdatedAt: "2026-10-07T00:00:00Z", actor_id: "forged", actor_kind: "phaseo", catalog: normalizedCatalogDocument([{ ...feed[0], name: "Pinned", description: "Editorial correction" }]) }),
		}, env);
		if (role !== "admin") {
			expect(response.status).toBe(403);
			expect(saved).toEqual({});
			return;
		}
		expect(response.status).toBe(200);
		expect(saved.p_actor_id).toBe("provider-user");
		expect(saved.p_actor_kind).toBe("phaseo");
		expect(saved.p_changes).toEqual([{ model_id: "synthetic/model-a", field: "description", value: "Editorial correction" }]);
		expect((await response.json()).source.management_mode).toBe("remote");
	});
});
