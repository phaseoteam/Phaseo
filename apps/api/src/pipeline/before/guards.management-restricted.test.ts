import { beforeEach, describe, expect, it, vi } from "vitest";

// Restricted mode on the control plane is a denylist: management keys and dashboard sessions of a
// restricted workspace can read and change almost everything (keys, settings, deletions), but the
// writes that bring money in or send requests or email somewhere the account chooses (top-ups,
// invites, OAuth clients, webhooks, observability and notification destinations) get 403
// workspace_restricted, and fail closed with a 503 when the status can't be read.

const state = vi.hoisted(() => ({
	restrictedAt: null as string | null,
	lookupError: null as { message: string } | null,
	throwOnLookup: false,
	lookups: 0,
	lookedUpIds: [] as string[],
	lookedUpColumns: [] as Array<[string, string[]]>,
	pathWorkspaceRestricted: false,
	ownerUserId: "user_owner",
	management: { ok: true, workspaceId: "ws_restricted", apiKeyId: "mk_1", apiKeyRef: "ref", apiKeyKid: "kid", internal: false } as Record<string, unknown>,
}));

vi.mock("@/runtime/env", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/runtime/env")>()),
	getSupabaseAdmin: () => ({
		from: (table: string) => {
			const query = {
				select: () => query,
				eq: () => query,
				in: async (column: string, ids: string[]) => {
					state.lookups += 1;
					state.lookedUpIds = ids;
					state.lookedUpColumns.push([column, ids]);
					if (state.throwOnLookup) throw new Error("network down");
					if (state.lookupError) return { data: null, error: state.lookupError };
					const restrictedAt = (id: string) => {
						if (id === "ws_restricted") return state.restrictedAt;
						if (id === "ws_other" && state.pathWorkspaceRestricted) return "2026-12-01T10:00:00Z";
						return null;
					};
					return { data: ids.map((id) => ({ id, restricted_at: restrictedAt(id) })), error: null };
				},
				maybeSingle: async () => {
					if (table === "workspaces") {
						state.lookups += 1;
						if (state.throwOnLookup) throw new Error("network down");
						if (state.lookupError) return { data: null, error: state.lookupError };
						return { data: { owner_user_id: state.ownerUserId, restricted_at: state.restrictedAt }, error: null };
					}
					return { data: { role: "admin" }, error: null };
				},
			};
			return query;
		},
	}),
}));

vi.mock("./auth", async (importOriginal) => ({
	...(await importOriginal<typeof import("./auth")>()),
	authenticateManagement: vi.fn(async () => state.management),
}));

vi.mock("@/lib/oauth/service", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/oauth/service")>()),
	getSupabaseActor: vi.fn(async () => ({ userId: "user_owner", clientId: null })),
}));

import { guardManagementAuth } from "./guards";
import { authenticateDashboardSession } from "@/routes/v1/control/dashboard-session";

const request = (method: string, headers: Record<string, string> = {}, path = "/v1/keys") =>
	new Request(`https://api.phaseo.test${path}`, { method, headers: { authorization: "Bearer mk_test", ...headers } });

const dashboardRequest = (method: string, path?: string) => request(method, {
	authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyX293bmVyIn0.c2ln",
	"x-phaseo-workspace-id": "ws_restricted",
}, path);

async function expectRestricted(response: Response, workspaceId = "ws_restricted") {
	expect(response.status).toBe(403);
	const payload = await response.json();
	expect(payload).toMatchObject({ reason: "workspace_restricted", error: { code: "workspace_restricted", type: "permission_error" }, workspace_id: workspaceId });
}

const BLOCKED: Array<[string, string]> = [
	["POST", "/v1/credits/topups"],
	["POST", "/v1/workspaces/ws_restricted/invites"],
	["POST", "/v1/workspaces/ws_restricted/join-requests/req_1/approve"],
	["POST", "/v1/workspaces/ws_restricted/members/add"],
	["POST", "/v1/oauth-clients"],
	["PATCH", "/v1/oauth-clients/client_1"],
	["POST", "/v1/webhook-endpoints"],
	["PATCH", "/v1/webhook-endpoints/wh_1"],
	["POST", "/v1/webhook-endpoints/wh_1/test"],
	["POST", "/v1/observability/destinations"],
	["PATCH", "/v1/observability/destinations/dest_1"],
	["POST", "/v1/observability/destinations/test"],
	["POST", "/v1/observability/destinations/dest_1/test"],
	["POST", "/v1/observability/destinations/dest_1/sample"],
	["POST", "/v1/notifications/destinations"],
	["POST", "/v1/notifications/destinations/test"],
	["POST", "/v1/notifications/destinations/dest_1/test"],
	["POST", "/v1/spend-rules/rule_1/test"],
];

const ALLOWED: Array<[string, string]> = [
	["POST", "/v1/keys"],
	["PATCH", "/v1/keys/key_1"],
	["POST", "/v1/keys/key_1/rotate"],
	["DELETE", "/v1/keys/key_1"],
	["POST", "/v1/management-keys"],
	["DELETE", "/v1/management-keys/mk_2"],
	["POST", "/v1/byok"],
	["DELETE", "/v1/byok/byok_1"],
	["PATCH", "/v1/settings"],
	["PATCH", "/v1/notifications/settings"],
	["PATCH", "/v1/me/profile"],
	["POST", "/v1/presets"],
	["DELETE", "/v1/presets/preset_1"],
	["POST", "/v1/identity/scim/tokens"],
	["DELETE", "/v1/oauth-clients/client_1"],
	["POST", "/v1/oauth-clients/client_1/regenerate-secret"],
	["DELETE", "/v1/webhook-endpoints/wh_1"],
	["DELETE", "/v1/observability/destinations/dest_1"],
	["DELETE", "/v1/workspaces/ws_restricted/invites/inv_1"],
	["POST", "/v1/workspaces/ws_restricted/join-requests/req_1/reject"],
	["POST", "/v1/spend-rules"],
];

beforeEach(() => {
	state.restrictedAt = "2026-12-01T10:00:00Z";
	state.lookupError = null;
	state.lookups = 0;
	state.lookedUpIds = [];
	state.lookedUpColumns = [];
	state.pathWorkspaceRestricted = false;
	state.management = { ok: true, workspaceId: "ws_restricted", apiKeyId: "mk_1", apiKeyRef: "ref", apiKeyKid: "kid", internal: false };
});

describe("guardManagementAuth for a restricted workspace", () => {
	it.each(BLOCKED)("refuses %s %s with 403 workspace_restricted", async (method, path) => {
		const result = await guardManagementAuth(request(method, {}, path), { useKvCache: false });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		await expectRestricted(result.response);
	});

	it.each(ALLOWED)("lets %s %s through without a lookup", async (method, path) => {
		const result = await guardManagementAuth(request(method, {}, path), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(0);
	});

	it("lets reads through without a lookup", async () => {
		const result = await guardManagementAuth(request("GET", {}, "/v1/logs"), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(0);
	});

	it("lets refused actions through once unrestricted", async () => {
		state.restrictedAt = null;
		const result = await guardManagementAuth(request("POST", {}, "/v1/oauth-clients"), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(1);
	});

	it("checks the workspace named in the path as well as the caller's", async () => {
		state.restrictedAt = null;
		state.pathWorkspaceRestricted = true;
		state.management = { ...state.management, workspaceId: "ws_open" };
		const result = await guardManagementAuth(request("POST", {}, "/v1/workspaces/ws_other/invites"), { useKvCache: false });
		expect(state.lookedUpIds).toEqual(["ws_open", "ws_other"]);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		await expectRestricted(result.response, "ws_other");
	});

	it("looks up a workspace slug in the path by slug, not by the uuid id column", async () => {
		const callerId = "10000000-0000-4000-8000-000000000001";
		state.management = { ...state.management, workspaceId: callerId };
		const result = await guardManagementAuth(request("POST", {}, "/v1/workspaces/My-Team/invites"), { useKvCache: false });
		expect(state.lookedUpColumns).toEqual([["id", [callerId]], ["slug", ["my-team"]]]);
		expect(result.ok).toBe(true);
	});

	it("does not check gateway-internal callers", async () => {
		state.management = { ...state.management, internal: true };
		const result = await guardManagementAuth(request("POST", {}, "/v1/credits/topups"), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(0);
	});

	it("fails closed with a retryable 503 when the lookup fails on a refused action", async () => {
		state.lookupError = { message: "timeout" };
		const result = await guardManagementAuth(request("POST", {}, "/v1/workspaces/ws_restricted/invites"), { useKvCache: false });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(503);
		expect(result.response.headers.get("retry-after")).toBe("1");
		expect(await result.response.json()).toMatchObject({ error: { code: "workspace_status_unavailable" }, retryable: true, workspace_id: "ws_restricted" });
	});

	it("fails closed when the lookup throws", async () => {
		state.throwOnLookup = true;
		const result = await guardManagementAuth(request("POST", {}, "/v1/credits/topups"), { useKvCache: false });
		state.throwOnLookup = false;
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(503);
	});

	it("keeps allowed writes open when the lookup would fail", async () => {
		state.lookupError = { message: "timeout" };
		const result = await guardManagementAuth(request("POST", {}, "/v1/keys"), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(0);
	});
});

describe("authenticateDashboardSession for a restricted workspace", () => {
	it.each(BLOCKED)("refuses %s %s with 403 workspace_restricted", async (method, path) => {
		const session = await authenticateDashboardSession(dashboardRequest(method, path), ["settings:write"]);
		expect(session).toBeInstanceOf(Response);
		await expectRestricted(session as Response);
	});

	it.each(ALLOWED)("returns the session for %s %s", async (method, path) => {
		const session = await authenticateDashboardSession(dashboardRequest(method, path), ["settings:write"]);
		expect(session).not.toBeInstanceOf(Response);
		expect(session).toMatchObject({ role: "owner", auth: { workspaceId: "ws_restricted" } });
	});

	it("still returns the session for reads", async () => {
		const session = await authenticateDashboardSession(dashboardRequest("GET"), ["settings:read"]);
		expect(session).toMatchObject({ role: "owner", auth: { workspaceId: "ws_restricted" } });
	});

	it("returns the session for refused actions once unrestricted", async () => {
		state.restrictedAt = null;
		const session = await authenticateDashboardSession(dashboardRequest("POST", "/v1/webhook-endpoints"), ["settings:write"]);
		expect(session).toMatchObject({ role: "owner" });
	});
});
