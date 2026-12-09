import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import { requireStepUp } from "@/auth/stepUp";

// "Confirm it's you" before key changes: when the person's settings or the workspace's policy ask,
// creating, rotating or deleting a key is refused until they confirm, before anything is written.

const mocks = vi.hoisted(() => {
	const state = { required: true, grant: false, user: {} as Record<string, unknown> };
	const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
	const writes: string[] = [];
	const key = { id: "key-1", workspace_id: "workspace-1", name: "Production", status: "active" };
	const client = {
		rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
			rpcCalls.push({ name, args });
			if (name === "step_up_required") return { data: state.required, error: null };
			if (name === "step_up_grant_active") return { data: state.grant, error: null };
			writes.push(`rpc ${name}`);
			return { data: null, error: { message: "unexpected" } };
		}),
		from: vi.fn((table: string) => ({
			select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: key, error: null }) }) }),
			insert: () => { writes.push(`insert ${table}`); return { select: () => ({ maybeSingle: async () => ({ data: null, error: { message: "unexpected" } }) }) }; },
			update: () => { writes.push(`update ${table}`); return { eq: () => ({ eq: async () => ({ error: null }) }) }; },
			delete: () => { writes.push(`delete ${table}`); return { eq: () => ({ eq: async () => ({ error: null }) }) }; },
		})),
	};
	return { state, rpcCalls, writes, client };
});

vi.mock("@/auth/requireUser", () => ({ requireUser: async () => ({ id: "user-1", factors: [], ...mocks.state.user }) }));
vi.mock("@/data/supabase", () => ({ getDataClient: () => mocks.client }));
vi.mock("./context", () => ({ requireAccountWorkspace: async () => ({ workspaceId: "workspace-1", role: "owner", client: mocks.client }) }));
vi.mock("@/lib/audit/workspaceAudit", () => ({ recordWorkspaceAuditEvent: vi.fn() }));

import { accountSettingsKeysRouter } from "./settings-keys";
const app = new Hono<{ Bindings: Env }>().route("/", accountSettingsKeysRouter);
const env = { KEY_PEPPER_ACTIVE: "pepper" } as unknown as Env;
const SESSION = "44444444-4444-4444-8444-444444444444";
const now = () => Math.floor(Date.now() / 1000);

function call(method: string, path: string, body?: unknown) {
	return app.request(`https://example.com${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }, env);
}

beforeEach(() => {
	mocks.state.required = true;
	mocks.state.grant = false;
	mocks.state.user = { sessionId: SESSION };
	mocks.rpcCalls.length = 0;
	mocks.writes.length = 0;
	vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
});

describe("key routes when the person asked to confirm first", () => {
	it.each([
		["creating a key", "POST", "/keys", { workspaceId: "workspace-1", name: "New" }, "api_keys"],
		["rotating a key", "POST", "/keys/key-1/rotate", {}, "api_keys"],
		["deleting a key", "DELETE", "/keys/key-1", undefined, "deletions"],
		["creating a management key", "POST", "/management-keys", { workspaceId: "workspace-1", name: "Ops", template: "read-only" }, "api_keys"],
		["widening a management key", "PUT", "/management-keys/key-1", { template: "full-control" }, "api_keys"],
		["deleting a management key", "DELETE", "/management-keys/key-1", undefined, "deletions"],
		["turning a paused key back on", "PUT", "/keys/key-1", { paused: false }, "api_keys"],
		["changing a key's limits", "PUT", "/keys/key-1", { limits: { dailyCostNanos: null } }, "api_keys"],
		["changing a key's IP allowlist", "PUT", "/keys/key-1", { ipAllowlist: [] }, "api_keys"],
		["changing limits on their own route", "PUT", "/keys/key-1/limits", { dailyCostNanos: 0 }, "api_keys"],
	])("refuses %s until they confirm, and writes nothing", async (_label, method, path, body, action) => {
		const response = await call(method, path, body);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "step_up_required", action, methods: ["email"] });
		expect(mocks.writes).toEqual([]);
		expect(mocks.rpcCalls[0]).toEqual({ name: "step_up_required", args: { p_user_id: "user-1", p_workspace_id: "workspace-1", p_action: action } });
	});

	it("doesn't ask to rename or pause a key: both only make it safer", async () => {
		for (const body of [{ name: "Renamed" }, { paused: true }]) {
			mocks.rpcCalls.length = 0;
			await call("PUT", "/keys/key-1", body);
			expect(mocks.rpcCalls.map((entry) => entry.name)).not.toContain("step_up_required");
		}
	});

	it("asks accounts with an authenticator app for it, and never checks an emailed code", async () => {
		mocks.state.user = { sessionId: SESSION, factors: [{ id: "f", factor_type: "totp", status: "verified", created_at: "2026-01-01T00:00:00Z" }] };
		mocks.state.grant = true;
		const response = await call("DELETE", "/keys/key-1");
		expect(await response.json()).toMatchObject({ error: "step_up_required", methods: ["totp"] });
		expect(mocks.rpcCalls.map((entry) => entry.name)).toEqual(["step_up_required"]);
	});

	it("goes ahead after an emailed code in this session", async () => {
		mocks.state.grant = true;
		const response = await call("DELETE", "/management-keys/key-1");
		expect(response.status).toBe(200);
		expect(mocks.rpcCalls[1]).toEqual({ name: "step_up_grant_active", args: { p_user_id: "user-1", p_session_id: SESSION, p_purpose: "action", p_assessment_id: null } });
		expect(mocks.writes).toEqual(["delete management_keys"]);
	});

	it("doesn't ask when neither the person nor the workspace chose it", async () => {
		mocks.state.required = false;
		const response = await call("DELETE", "/management-keys/key-1");
		expect(response.status).toBe(200);
		expect(mocks.rpcCalls.map((entry) => entry.name)).toEqual(["step_up_required"]);
	});
});

describe("requireStepUp", () => {
	const user = (extra: Record<string, unknown> = {}) => ({ id: "user-1", email: null, createdAt: "", appMetadata: {}, userMetadata: {}, factors: [], sessionId: SESSION, ...extra });
	const client = (required: unknown, grant = false, error: unknown = null) => ({
		rpc: async (name: string) => name === "step_up_required" ? { data: required, error } : { data: grant, error: null },
	});
	const totp = [{ id: "f", factor_type: "totp", status: "verified", created_at: "2026-01-01T00:00:00Z" }];

	it("accepts an authenticator code from the last 10 minutes, not older", async () => {
		expect(await requireStepUp({ client: client(true), user: user({ factors: totp, latestTotpAt: now() - 9 * 60 }), workspaceId: "w", action: "api_keys" })).toBeNull();
		expect(await requireStepUp({ client: client(true), user: user({ factors: totp, latestTotpAt: now() - 11 * 60 }), workspaceId: "w", action: "api_keys" })).toMatchObject({ methods: ["totp"] });
	});

	it("asks by email while the authenticator is under a day old, and ignores its codes", async () => {
		const added = [{ id: "f", factor_type: "totp", status: "verified", created_at: new Date(Date.now() - 3_600_000).toISOString() }];
		expect(await requireStepUp({ client: client(true), user: user({ factors: added, latestTotpAt: now() - 60 }), workspaceId: "w", action: "api_keys" })).toMatchObject({ methods: ["email"] });
		expect(await requireStepUp({ client: client(true, true), user: user({ factors: added }), workspaceId: "w", action: "api_keys" })).toBeNull();
		// A second, new authenticator on an account with an old one: the same.
		expect(await requireStepUp({ client: client(true), user: user({ factors: [...totp, ...added], latestTotpAt: now() - 60 }), workspaceId: "w", action: "api_keys" })).toMatchObject({ methods: ["email"] });
	});

	it("needs a session to accept an emailed code", async () => {
		expect(await requireStepUp({ client: client(true, true), user: user({ sessionId: null }), workspaceId: "w", action: "members" })).toMatchObject({ error: "step_up_required", action: "members" });
	});

	it("asks (and logs) when the settings can't be read", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(await requireStepUp({ client: client(null, false, { message: "timeout" }), user: user(), workspaceId: "w", action: "api_keys" })).toMatchObject({ error: "step_up_required", methods: ["email"] });
		// A recent confirmation still counts.
		expect(await requireStepUp({ client: client(null, true, { message: "timeout" }), user: user(), workspaceId: "w", action: "api_keys" })).toBeNull();
		expect(log).toHaveBeenCalledWith(expect.stringContaining("asking"), expect.anything());
		log.mockRestore();
	});
});
