import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import app from "@/index";
import { isRestrictedSettingsRequest, WORKSPACE_RESTRICTED_MESSAGE } from "./restrictedWorkspace";

// Workspace restricted mode in web-api is a denylist: a restricted workspace can read and change almost
// everything, but money in (redeeming credit, auto top-up) and outbound side effects (invites, OAuth apps,
// webhooks, observability and notification destinations, Slack) are refused with one 403, and fail closed with a
// 503 when the workspace's status can't be read. Supabase is faked at the fetch boundary.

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
let failWorkspaceStatus: boolean;

beforeEach(() => {
	calls = [];
	failWorkspaceStatus = false;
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
			// The restriction check's own lookup (select=restricted_at) failing; the guard's membership read still works.
			if (failWorkspaceStatus && url.searchParams.get("select") === "restricted_at") return Response.json({ message: "timeout" }, { status: 500 });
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
const blockedRoutes: Array<[method: string, path: string, body: Record<string, unknown>, label: string]> = [
	["POST", `/api/account/settings/teams/${RESTRICTED}/invites`, { role: "member" }, "invite someone"],
	["PUT", "/api/account/credits/auto-top-up", { workspaceId: RESTRICTED, enabled: true }, "turn on auto top-up"],
	["POST", "/api/account/credits/redeem", { workspaceId: RESTRICTED, code: "WELCOME10" }, "redeem a credit code"],
	["POST", "/api/account/credits/notification-destinations", { workspaceId: RESTRICTED, name: "Ops", type: "email", target: "ops@example.com" }, "add a notification destination"],
	["POST", "/api/account/credits/notification-destinations/test", { workspaceId: RESTRICTED, type: "email", target: "ops@example.com" }, "send a test notification"],
	["POST", "/api/account/settings/webhooks", { workspaceId: RESTRICTED, url: "https://example.com/hook" }, "add a webhook endpoint"],
	["POST", "/api/account/settings/broadcast", { workspaceId: RESTRICTED, destinationId: "webhook", name: "Logs" }, "add an observability destination"],
];
const allowedRoutes: Array<[method: string, path: string, body: Record<string, unknown>, label: string]> = [
	["POST", "/api/account/settings/keys", { workspaceId: RESTRICTED, name: "bot key" }, "create an API key"],
	["POST", "/api/account/settings/management-keys", { workspaceId: RESTRICTED, template: "read_only" }, "create a management key"],
	["POST", "/api/account/settings/byok", { workspaceId: RESTRICTED, providerId: "openai", name: "mine", value: "sk-test" }, "add a BYOK key"],
	["PUT", `/api/account/settings/teams/${RESTRICTED}`, { name: "Renamed" }, "rename the workspace"],
	["PUT", "/api/account/credits/low-balance-alert", { workspaceId: RESTRICTED, enabled: true, thresholdUsd: 5 }, "change the low-balance alert"],
	["PUT", "/api/account/credits/auto-top-up", { workspaceId: RESTRICTED, enabled: false }, "turn off auto top-up"],
	["POST", "/api/account/settings/usage/actions", { workspaceId: RESTRICTED, operation: "funStats", args: [] }, "read usage"],
];

describe("restricted mode in web-api", () => {
	it.each(blockedRoutes)("refuses %s %s (%s) for a restricted workspace before it changes anything", async (method, path, body) => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }, { id: OPEN, restricted_at: null }];
		const { status, body: payload } = await send(method, path, body);
		expect(status).toBe(403);
		expect(payload).toEqual(refusal);
		// Only reads happened: the session, the membership and the workspace row.
		expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
	});

	it("refuses redeeming a credit code with the restricted message, not the generic redeem error", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		const { status, body } = await send("POST", "/api/account/credits/redeem", { workspaceId: RESTRICTED, code: "WELCOME10" });
		expect(status).toBe(403);
		expect(body?.message).toBe(WORKSPACE_RESTRICTED_MESSAGE);
		expect(calls).not.toContainEqual(expect.objectContaining({ path: "/rest/v1/rpc/redeem_credit_code" }));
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

	it.each(blockedRoutes)("lets %s %s (%s) through for an unrestricted workspace", async (method, path, body) => {
		workspaces = [{ id: RESTRICTED, restricted_at: null }];
		expect((await send(method, path, body)).body).not.toEqual(refusal);
	});

	it.each(allowedRoutes)("lets a restricted workspace %s %s (%s)", async (method, path, body) => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		const { status, body: payload } = await send(method, path, body);
		expect(payload).not.toEqual(refusal);
		expect(status).not.toBe(403);
	});

	it("goes ahead with a new API key for a restricted workspace", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		await send("POST", "/api/account/settings/keys", { workspaceId: RESTRICTED, name: "bot key" });
		expect(calls.some((call) => call.method !== "GET" && call.path !== "/auth/v1/user")).toBe(true);
	});

	it.each([
		["POST", "/api/account/credits/redeem", { workspaceId: RESTRICTED, code: "WELCOME10" }],
		["PUT", "/api/account/credits/auto-top-up", { workspaceId: RESTRICTED, enabled: true }],
		["POST", "/api/account/credits/notification-destinations", { workspaceId: RESTRICTED, name: "Ops", type: "email", target: "ops@example.com" }],
	] as const)("fails closed with a retryable 503 when the status can't be read: %s %s", async (method, path, body) => {
		workspaces = [{ id: RESTRICTED, restricted_at: null }];
		failWorkspaceStatus = true;
		const response = await app.request(`https://phaseo.app${path}`, {
			method,
			headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		}, env, executionCtx);
		expect(response.status).toBe(503);
		expect(response.headers.get("retry-after")).toBe("1");
		expect(await response.json()).toMatchObject({ error: "workspace_status_unavailable", retryable: true });
		expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
	});

	it("never looks the status up for allowed credits routes", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: null }];
		failWorkspaceStatus = true;
		const { status } = await send("PUT", "/api/account/credits/low-balance-alert", { workspaceId: RESTRICTED, enabled: true, thresholdUsd: 5 });
		expect(status).not.toBe(503);
		expect(calls).not.toContainEqual(expect.objectContaining({ path: "/rest/v1/workspaces", query: expect.stringContaining("select=restricted_at") }));
	});

	it("refuses to send a chat message for a restricted workspace, before creating a key or calling the gateway", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		const response = await app.request("https://phaseo.app/api/chat/text", {
			method: "POST",
			headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
			body: JSON.stringify({ requestBody: { model: "openai/gpt-5-nano", input: "hello" } }),
		}, { ...env, CHAT_ROUTE_KEY_SEED: "seed", KEY_PEPPER_ACTIVE: "pepper", AI_STATS_GATEWAY_URL: "https://gateway.phaseo.test" } as Env, executionCtx);
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "workspace_restricted", message: WORKSPACE_RESTRICTED_MESSAGE });
		expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
		expect(calls.some((call) => call.path.startsWith("/v1/") || call.path === "/responses")).toBe(false);
	});

	it("fails chat closed when the workspace status can't be read", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: null }];
		failWorkspaceStatus = true;
		const response = await app.request("https://phaseo.app/api/chat/text", {
			method: "POST",
			headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
			body: JSON.stringify({ requestBody: { model: "openai/gpt-5-nano", input: "hello" } }),
		}, { ...env, CHAT_ROUTE_KEY_SEED: "seed", KEY_PEPPER_ACTIVE: "pepper", AI_STATS_GATEWAY_URL: "https://gateway.phaseo.test" } as Env, executionCtx);
		expect(response.status).toBe(503);
		expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
	});

	it("still lets a restricted workspace revoke an existing management key", async () => {
		workspaces = [{ id: RESTRICTED, restricted_at: "2026-12-01T10:00:00Z" }];
		const { status, body } = await send("DELETE", "/api/account/settings/management-keys/mk_1");
		expect(body).not.toEqual(refusal);
		expect(status).toBe(200);
		expect(calls).toContainEqual(expect.objectContaining({ method: "DELETE", path: "/rest/v1/management_keys" }));
	});

	it("matches only the settings writes with outbound side effects", () => {
		const request = (method: string, path: string) => new Request(`https://phaseo.app${path}`, { method });
		for (const [method, path] of [
			["POST", `/api/account/settings/teams/${RESTRICTED}/invites`],
			["POST", "/api/account/settings/oauth-apps"],
			["PUT", "/api/account/settings/oauth-apps/c1"],
			["POST", "/api/account/settings/webhooks"],
			["PATCH", "/api/account/settings/webhooks/w1"],
			["POST", "/api/account/settings/broadcast"],
			["POST", "/api/account/settings/broadcast/d1/sample"],
			["POST", "/api/account/settings/broadcast/d1/status"],
			["POST", "/api/account/settings/webhooks/w1/test"],
			["POST", "/api/account/settings/broadcast/test-config"],
			["POST", "/api/account/settings/spend-rules/r1/test"],
			["POST", "/api/account/settings/slack/install"],
			["POST", "/api/account/settings/slack/link"],
			["PUT", "/api/account/settings/slack/custom-app"],
		] as const) expect(isRestrictedSettingsRequest(request(method, path))).toBe(true);
		for (const [method, path] of [
			["GET", "/api/account/settings/webhooks"],
			["POST", "/api/account/settings/keys"],
			["PUT", "/api/account/settings/keys/k1"],
			["POST", "/api/account/settings/keys/k1/rotate"],
			["DELETE", "/api/account/settings/keys/k1"],
			["POST", "/api/account/settings/management-keys"],
			["POST", "/api/account/settings/byok"],
			["DELETE", "/api/account/settings/oauth-apps/c1"],
			["POST", "/api/account/settings/oauth-apps/c1/regenerate-secret"],
			["DELETE", "/api/account/settings/webhooks/w1"],
			["DELETE", "/api/account/settings/broadcast/d1"],
			["PUT", "/api/account/settings/preferences"],
			["PUT", "/api/account/settings/account/profile"],
			["DELETE", "/api/account/settings/teams/invites/i1"],
			["POST", "/api/account/settings/usage/actions"],
		] as const) expect(isRestrictedSettingsRequest(request(method, path))).toBe(false);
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
