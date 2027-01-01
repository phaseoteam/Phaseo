import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	required: true as unknown,
	requiredError: null as unknown,
	grant: false,
	calls: [] as Array<{ name: string; args: Record<string, unknown> }>,
}));
vi.mock("@/utils/supabase/admin", () => ({
	createAdminClient: () => ({
		rpc: async (name: string, args: Record<string, unknown>) => {
			db.calls.push({ name, args });
			if (name === "step_up_required") return { data: db.required, error: db.requiredError };
			if (name === "step_up_grant_active") return { data: db.grant, error: null };
			return { data: null, error: null };
		},
	}),
}));

import { checkActionStepUp } from "./actionStepUp";

const SESSION = "33333333-3333-4333-8333-333333333333";
const now = () => Math.floor(Date.now() / 1000);

function supabase(options: { totp?: boolean; totpAddedAt?: string; amr?: unknown[] } = {}) {
	return {
		auth: {
			getClaims: async () => ({ data: { claims: { session_id: SESSION, amr: options.amr ?? [] } }, error: null }),
			mfa: { listFactors: async () => ({ data: { totp: options.totp ? [{ id: "f", status: "verified", created_at: options.totpAddedAt ?? "2026-01-01T00:00:00Z" }] : [] }, error: null }) },
		},
	} as never;
}

const check = (client = supabase()) => checkActionStepUp({ supabase: client, userId: "user-1", workspaceId: "ws-1", action: "payment_methods" });

beforeEach(() => {
	db.required = true;
	db.requiredError = null;
	db.grant = false;
	db.calls.length = 0;
});

describe("checkActionStepUp", () => {
	it("goes ahead when the settings don't ask", async () => {
		db.required = false;
		expect(await check()).toBeNull();
		expect(db.calls).toEqual([{ name: "step_up_required", args: { p_user_id: "user-1", p_workspace_id: "ws-1", p_action: "payment_methods" } }]);
	});

	it("asks by email, then accepts an emailed code from this session", async () => {
		expect(await check()).toMatchObject({ error: "step_up_required", action: "payment_methods", methods: ["email"] });
		db.grant = true;
		expect(await check()).toBeNull();
		expect(db.calls.at(-1)).toEqual({ name: "step_up_grant_active", args: { p_user_id: "user-1", p_session_id: SESSION, p_purpose: "action", p_assessment_id: null } });
	});

	it("asks authenticator users for their app only, and accepts a code from the last 10 minutes", async () => {
		db.grant = true;
		expect(await check(supabase({ totp: true }))).toMatchObject({ methods: ["totp"] });
		expect(await check(supabase({ totp: true, amr: [{ method: "totp", timestamp: now() - 11 * 60 }] }))).toMatchObject({ methods: ["totp"] });
		expect(await check(supabase({ totp: true, amr: [{ method: "totp", timestamp: now() - 60 }] }))).toBeNull();
	});

	it("asks by email while the authenticator is under a day old, and ignores its codes", async () => {
		const added = new Date(Date.now() - 3_600_000).toISOString();
		expect(await check(supabase({ totp: true, totpAddedAt: added, amr: [{ method: "totp", timestamp: now() - 60 }] }))).toMatchObject({ methods: ["email"] });
		db.grant = true;
		expect(await check(supabase({ totp: true, totpAddedAt: added }))).toBeNull();
	});

	it("asks (and logs) when the settings can't be read", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		db.requiredError = { message: "timeout" };
		expect(await check()).toMatchObject({ error: "step_up_required", methods: ["email"] });
		db.grant = true;
		expect(await check()).toBeNull();
		expect(log).toHaveBeenCalledWith(expect.stringContaining("asking"), expect.anything());
	});
});
