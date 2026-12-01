import { beforeEach, describe, expect, it, vi } from "vitest";

// Restricted mode on the control plane: management keys and dashboard sessions of a restricted
// workspace can still read, but every write gets 403 workspace_restricted (Codex review on #3877:
// an existing management key could otherwise still create API keys).

const state = vi.hoisted(() => ({
	restrictedAt: null as string | null,
	lookupError: null as { message: string } | null,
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

const request = (method: string, headers: Record<string, string> = {}) =>
	new Request("https://api.phaseo.test/v1/control/keys", { method, headers: { authorization: "Bearer mk_test", ...headers } });

const dashboardRequest = (method: string) => request(method, {
	authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyX293bmVyIn0.c2ln",
	"x-phaseo-workspace-id": "ws_restricted",
});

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

	it("lets the write reach the database guard when the lookup fails", async () => {
		state.lookupError = { message: "timeout" };
		const result = await guardManagementAuth(request("POST"), { useKvCache: false });
		expect(result.ok).toBe(true);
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

	it("returns the session for writes once unrestricted", async () => {
		state.restrictedAt = null;
		const session = await authenticateDashboardSession(dashboardRequest("POST"), ["settings:write"]);
		expect(session).toMatchObject({ role: "owner" });
	});
});
