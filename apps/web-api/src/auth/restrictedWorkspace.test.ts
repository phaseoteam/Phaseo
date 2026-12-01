import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import app from "@/index";
import { isRestrictedRevocationRequest, WORKSPACE_RESTRICTED_MESSAGE } from "./restrictedWorkspace";

// Workspace restricted mode in web-api: every write to a restricted workspace is refused with one 403, from the
// shared workspace guard (requireAccountWorkspace, and the credits routes' requireWorkspace). Supabase is faked
// at the fetch boundary.

const env = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service" } as Env;
const executionCtx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never;
const USER = "70000000-0000-4000-8000-000000000001";
const RESTRICTED = "10000000-0000-4000-8000-000000000001";
const OPEN = "10000000-0000-4000-8000-000000000002";

function token() {
	const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: USER, aal: "aal1" })}.signature`;
}

type Workspace = { id: string; restricted_at: string | null };
let workspaces: Workspace[];
let calls: Array<{ method: string; path: string; query: string }>;

beforeEach(() => {
	calls = [];
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(String(input), init);
		const url = new URL(request.url);
		calls.push({ method: request.method, path: url.pathname, query: url.searchParams.toString() });
		if (url.pathname === "/auth/v1/user") {
			return Response.json({ id: USER, email: "person@example.com", created_at: "2026-12-01T00:00:00Z", app_metadata: {}, user_metadata: {}, factors: [] });
		}
		const single = (request.headers.get("accept") ?? "").includes("vnd.pgrst.object");
		const answer = (rows: unknown[]) => single ? (rows.length ? Response.json(rows[0]) : new Response(null, { status: 406 })) : Response.json(rows);
		if (url.pathname === "/rest/v1/workspace_members") {
			const select = url.searchParams.get("select") ?? "";
			const workspaceFilter = url.searchParams.get("workspace_id")?.replace(/^eq\./, "");
			const rows = workspaces.filter((workspace) => !workspaceFilter || workspace.id === workspaceFilter);
			if (select.includes("workspaces")) return answer(rows.map((workspace) => ({ workspace_id: workspace.id, workspaces: { restricted_at: workspace.restricted_at } })));
			return answer(rows.map((workspace) => ({ role: "owner", workspace_id: workspace.id })));
		}
		if (url.pathname === "/rest/v1/workspaces" && request.method === "GET") {
			const id = url.searchParams.get("id")?.replace(/^eq\./, "");
			const owner = url.searchParams.get("owner_user_id");
			const rows = workspaces.filter((workspace) => (id ? workspace.id === id : Boolean(owner)));
			return answer(rows.map((workspace) => ({ id: workspace.id, owner_user_id: USER, slug: "personal", name: "Personal", logo_url: null, restricted_at: workspace.restricted_at })));
		}
		if (url.pathname === "/rest/v1/management_keys" && request.method === "GET") {
			return answer([{ id: "mk_1", workspace_id: RESTRICTED, name: "ci key", prefix: "mk_" }]);
		}
		// Anything a handler reaches beyond the guard: an empty answer.
		return answer([]);
	}));
});
afterEach(() => vi.unstubAllGlobals());

async function send(method: string, path: string, body: unknown = {}) {
	const response = await app.request(`https://phaseo.app${path}`, {
		method,
		headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
		...(method === "GET" ? {} : { body: JSON.stringify(body) }),
	}, env, executionCtx);
	return { status: response.status, body: await response.json().catch(() => null) as Record<string, unknown> | null };
}

const refusal = { error: "workspace_restricted", reason: "workspace_restricted", message: WORKSPACE_RESTRICTED_MESSAGE };
const restrictedRoutes: Array<[method: string, path: string, body: Record<string, unknown>, label: string]> = [
	["POST", "/api/account/settings/keys", { workspaceId: RESTRICTED, name: "bot key" }, "create an API key"],
	["POST", "/api/account/settings/management-keys", { workspaceId: RESTRICTED, template: "read_only" }, "create a management key"],
	["POST", "/api/account/settings/byok", { workspaceId: RESTRICTED, providerId: "openai", name: "mine", value: "sk-test" }, "add a BYOK key"],
	["POST", `/api/account/settings/teams/${RESTRICTED}/invites`, { role: "member" }, "invite someone"],
	["PUT", "/api/account/credits/auto-top-up", { workspaceId: RESTRICTED, enabled: true }, "turn on auto top-up"],
];

describe("restricted mode in web-api", () => {
	it.each(restrictedRoutes)("refuses %s %s (%s) for a restricted workspace before it changes anything", async (method, path, body) => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }, { id: OPEN, restricted_at: null }];
		const { status, body: payload } = await send(method, path, body);
		expect(status).toBe(403);
		expect(payload).toEqual(refusal);
		// Only reads happened: the session, the membership and the workspace row.
		expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
	});

	it("refuses creating an OAuth app in a restricted workspace", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		const response = await app.request("https://phaseo.app/api/account/settings/oauth-apps", {
			method: "POST",
			headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
			body: JSON.stringify({ workspace_id: RESTRICTED, name: "Bot app", redirect_uris: ["https://example.com/callback"] }),
		}, { ...env, PHASEO_THIRD_PARTY_OAUTH_ENABLED: "true" } as Env, executionCtx);
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual(refusal);
		expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
	});

	it.each(restrictedRoutes)("lets %s %s (%s) through for an unrestricted workspace", async (method, path, body) => {
		workspaces = [{ id: RESTRICTED, restricted_at: null }];
		expect((await send(method, path, body)).body).not.toEqual(refusal);
	});

	it("still lets a restricted workspace revoke an existing management key", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		const { status, body } = await send("DELETE", "/api/account/settings/management-keys/mk_1");
		expect(body).not.toEqual(refusal);
		expect(status).toBe(200);
		expect(calls).toContainEqual(expect.objectContaining({ method: "DELETE", path: "/rest/v1/management_keys" }));
	});

	it("treats only credential revocations as allowed writes", () => {
		const request = (method: string, path: string) => new Request(`https://phaseo.app${path}`, { method });
		for (const path of [
			"/api/account/settings/keys/k1",
			"/api/account/settings/management-keys/mk1",
			"/api/account/settings/byok/b1",
			"/api/account/settings/oauth-apps/c1",
			`/api/account/settings/teams/${RESTRICTED}/scim/tokens/t1`,
			"/api/account/settings/trusted-workloads/policies/p1",
		]) expect(isRestrictedRevocationRequest(request("DELETE", path))).toBe(true);
		for (const [method, path] of [
			["POST", "/api/account/settings/keys"],
			["PATCH", "/api/account/settings/keys/k1"],
			["POST", "/api/account/settings/keys/k1/rotate"],
			["POST", "/api/account/settings/oauth-apps/c1/regenerate-secret"],
			["POST", `/api/account/settings/teams/${RESTRICTED}/scim/tokens`],
			["DELETE", `/api/account/settings/teams/${RESTRICTED}`],
			["DELETE", "/api/account/settings/teams/invites/i1"],
			["DELETE", "/api/account/settings/data-contribution/classifiers/c1"],
		] as const) expect(isRestrictedRevocationRequest(request(method, path))).toBe(false);
	});

	it("still lets members read a restricted workspace", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		expect((await send("GET", `/api/account/settings/keys?workspaceId=${RESTRICTED}`)).body).not.toEqual(refusal);
	});

	it("reports whether the workspace the dashboard would open is restricted", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }, { id: OPEN, restricted_at: null }];
		expect((await send("GET", `/api/account/auth/restriction?requested=${RESTRICTED}`)).body).toEqual({ signedIn: true, workspaceId: RESTRICTED, restricted: true });
		expect((await send("GET", `/api/account/auth/restriction?requested=${OPEN}`)).body).toEqual({ signedIn: true, workspaceId: OPEN, restricted: false });
		// A workspace the person can't access is ignored.
		expect((await send("GET", "/api/account/auth/restriction?requested=10000000-0000-4000-8000-0000000000ff")).body?.workspaceId).toBe(RESTRICTED);
	});
});
