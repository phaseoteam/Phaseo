import { beforeEach, describe, expect, it, vi } from "vitest";

// Restricted mode on the control plane: management keys and dashboard sessions of a restricted
// workspace can still read, but every write gets 403 workspace_restricted (Codex review on #3877:
// an existing management key could otherwise still create API keys).

const state = vi.hoisted(() => ({
	restrictedAt: null as string | null,
	lookupError: null as { message: string } | null,
	throwOnLookup: false,
	lookups: 0,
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

async function expectRestricted(response: Response) {
	expect(response.status).toBe(403);
	const payload = await response.json();
	expect(payload).toMatchObject({ reason: "workspace_restricted", error: { code: "workspace_restricted", type: "permission_error" }, workspace_id: "ws_restricted" });
}

beforeEach(() => {
	state.restrictedAt = "2026-12-01T10:00:00Z";
	state.lookupError = null;
	state.lookups = 0;
	state.management = { ok: true, workspaceId: "ws_restricted", apiKeyId: "mk_1", apiKeyRef: "ref", apiKeyKid: "kid", internal: false };
});

describe("guardManagementAuth for a restricted workspace", () => {
	it.each(["POST", "PUT", "PATCH", "DELETE"])("refuses %s with 403 workspace_restricted", async (method) => {
		const result = await guardManagementAuth(request(method), { useKvCache: false });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		await expectRestricted(result.response);
	});

	it("still lets reads through without a lookup", async () => {
		const result = await guardManagementAuth(request("GET"), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(0);
	});

	it("lets writes through once unrestricted", async () => {
		state.restrictedAt = null;
		const result = await guardManagementAuth(request("POST"), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(1);
	});

	it("does not check gateway-internal callers", async () => {
		state.management = { ...state.management, internal: true };
		const result = await guardManagementAuth(request("POST"), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(0);
	});

	it("fails closed with a retryable 503 when the lookup fails on a write", async () => {
		state.lookupError = { message: "timeout" };
		const result = await guardManagementAuth(request("PATCH"), { useKvCache: false });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(503);
		expect(result.response.headers.get("retry-after")).toBe("1");
		expect(await result.response.json()).toMatchObject({ error: { code: "workspace_status_unavailable" }, retryable: true, workspace_id: "ws_restricted" });
	});

	it("fails closed when the lookup throws", async () => {
		state.lookupError = null;
		const original = state.lookups;
		state.throwOnLookup = true;
		const result = await guardManagementAuth(request("POST"), { useKvCache: false });
		state.throwOnLookup = false;
		expect(state.lookups).toBe(original + 1);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.response.status).toBe(503);
	});

	it("keeps reads open when the lookup would fail", async () => {
		state.lookupError = { message: "timeout" };
		const result = await guardManagementAuth(request("GET"), { useKvCache: false });
		expect(result.ok).toBe(true);
	});

	it.each([
		["DELETE", "/v1/keys/key_1"],
		["POST", "/v1/keys/key_1/invalidate"],
		["DELETE", "/v1/management-keys/mk_2"],
		["DELETE", "/v1/byok/byok_1"],
		["DELETE", "/v1/identity/scim/tokens/tok_1"],
		["DELETE", "/v1/oauth-clients/client_1"],
		["DELETE", "/v1/workload-identity/policies/pol_1"],
		["DELETE", "/v1/me/authorized-apps/auth_1"],
	])("lets a restricted workspace revoke credentials: %s %s", async (method, path) => {
		const result = await guardManagementAuth(request(method, {}, path), { useKvCache: false });
		expect(result.ok).toBe(true);
		expect(state.lookups).toBe(0);
	});

	it.each([
		["POST", "/v1/keys"],
		["PATCH", "/v1/keys/key_1"],
		["POST", "/v1/keys/key_1/rotate"],
		["POST", "/v1/identity/scim/tokens"],
		["POST", "/v1/oauth-clients/client_1/regenerate-secret"],
		["DELETE", "/v1/presets/preset_1"],
		["DELETE", "/v1/workspaces/ws_restricted"],
		["DELETE", "/v1/keys/key_1/extra"],
	])("still refuses other writes: %s %s", async (method, path) => {
		const result = await guardManagementAuth(request(method, {}, path), { useKvCache: false });
		expect(result.ok).toBe(false);
		if (result.ok) return;
		await expectRestricted(result.response);
	});
});

describe("authenticateDashboardSession for a restricted workspace", () => {
	it.each(["POST", "PUT", "DELETE"])("refuses %s with 403 workspace_restricted", async (method) => {
		const session = await authenticateDashboardSession(dashboardRequest(method), ["settings:write"]);
		expect(session).toBeInstanceOf(Response);
		await expectRestricted(session as Response);
	});

	it("still returns the session for reads", async () => {
		const session = await authenticateDashboardSession(dashboardRequest("GET"), ["settings:read"]);
		expect(session).not.toBeInstanceOf(Response);
		expect(session).toMatchObject({ role: "owner", auth: { workspaceId: "ws_restricted" } });
	});

	it("lets a dashboard session delete a trusted-workload policy", async () => {
		const session = await authenticateDashboardSession(dashboardRequest("DELETE", "/v1/workload-identity/policies/pol_1"), ["settings:write"]);
		expect(session).toMatchObject({ role: "owner" });
	});

	it("returns the session for writes once unrestricted", async () => {
		state.restrictedAt = null;
		const session = await authenticateDashboardSession(dashboardRequest("POST"), ["settings:write"]);
		expect(session).toMatchObject({ role: "owner" });
	});
});
