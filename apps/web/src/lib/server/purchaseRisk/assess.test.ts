import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
	calls: [] as Array<{ name: string; args: Record<string, unknown> }>,
	handlers: {} as Record<string, (args: Record<string, unknown>) => { data: unknown; error: unknown }>,
}));
vi.mock("@/utils/supabase/admin", () => ({
	createAdminClient: () => ({
		rpc: async (name: string, args: Record<string, unknown>) => {
			db.calls.push({ name, args });
			return db.handlers[name]?.(args) ?? { data: null, error: null };
		},
	}),
}));

import { assessPurchase } from "./assess";

const USER = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const ASSESSMENT = "44444444-4444-4444-8444-444444444444";
const DEVICE = "abcdefghijklmnopqrstuvwx";

const day = 86_400_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

function features(overrides: Record<string, unknown> = {}) {
	return {
		account_created_at: iso(300 * day),
		email_change_requested_at: null,
		recovery_completed_at: null,
		has_totp: false,
		totp_created_at: null,
		session_created_at: iso(2 * day),
		last_activity_before_session: iso(3 * day),
		paid_count: 3,
		paid_max_cents: 5000,
		paid_median_cents: 2500,
		paid_at: [],
		recent_24h_count: 0,
		recent_24h_cents: 0,
		display_time_zone: null,
		devices: [],
		...overrides,
	};
}

function supabase(amr: unknown[] = []) {
	return { auth: { getClaims: async () => ({ data: { claims: { session_id: SESSION, amr } }, error: null }) } } as never;
}

function run(overrides: Partial<Parameters<typeof assessPurchase>[0]> = {}) {
	return assessPurchase({
		supabase: supabase(),
		userId: USER,
		workspaceId: WORKSPACE,
		flow: "saved_card",
		amountCents: 2500,
		purchaseCountry: "GB",
		request: new Request("https://phaseo.app/", { headers: { "cf-ipcountry": "GB" } }),
		clientSignals: { deviceId: DEVICE, timeZone: "Europe/London" },
		cardCreatedAt: null,
		...overrides,
	});
}

const called = (name: string) => db.calls.filter((call) => call.name === name);

beforeEach(() => {
	db.calls.length = 0;
	db.handlers = {
		purchase_risk_features: () => ({ data: features(), error: null }),
		purchase_risk_record: () => ({ data: ASSESSMENT, error: null }),
		step_up_grant_active: () => ({ data: false, error: null }),
	};
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("assessPurchase", () => {
	it("lets a usual purchase through, records the device and logs it as allowed", async () => {
		expect(await run()).toEqual({ ok: true, assessmentId: ASSESSMENT });
		const seen = called("account_device_seen")[0].args;
		expect(seen).toMatchObject({ p_user_id: USER, p_ip_country: "GB", p_time_zone: "Europe/London" });
		expect(String(seen.p_device_hash)).toMatch(/^[0-9a-f]{64}$/);
		expect(String(seen.p_device_hash)).not.toContain(DEVICE);
		const record = called("purchase_risk_record")[0].args;
		expect(record).toMatchObject({ p_outcome: "allowed", p_band: "allow", p_session_id: SESSION, p_flow: "saved_card" });
		// No IP address or raw user agent is stored.
		expect(JSON.stringify(record.p_context)).not.toMatch(/Mozilla|\d+\.\d+\.\d+\.\d+/);
	});

	it("asks for a session-wide confirmation when the score says confirm", async () => {
		const result = await run({ amountCents: 30_000 });
		expect(result).toEqual({ ok: false, status: 403, body: { error: "step_up_required", assessment_id: ASSESSMENT, methods: ["email"], scope: "session" } });
		expect(called("purchase_risk_record")[0].args).toMatchObject({ p_outcome: "step_up_required", p_band: "confirm" });
	});

	it("asks before a usual purchase when settings say every purchase", async () => {
		db.handlers.step_up_required = (args) => ({ data: args.p_action === "purchases", error: null });
		const result = await run();
		expect(result).toMatchObject({ ok: false, body: { error: "step_up_required", scope: "session" } });
		const record = called("purchase_risk_record")[0].args;
		expect(record).toMatchObject({ p_band: "confirm", p_outcome: "step_up_required" });
		expect(record.p_signals).toContainEqual({ code: "confirm_every_purchase", points: 0 });
		expect(called("step_up_required")[0].args).toEqual({ p_user_id: USER, p_workspace_id: WORKSPACE, p_action: "purchases" });
	});

	it("uses a confirmation from the last 10 minutes for a confirm-level purchase", async () => {
		db.handlers.step_up_grant_active = () => ({ data: true, error: null });
		expect(await run({ amountCents: 30_000 })).toEqual({ ok: true, assessmentId: ASSESSMENT });
		expect(called("step_up_grant_active")[0].args).toMatchObject({ p_assessment_id: null, p_session_id: SESSION });
		expect(called("purchase_risk_confirm")[0].args).toMatchObject({ p_method: "email", p_assessment_id: ASSESSMENT });
	});

	it("asks for the authenticator app, never email, on accounts that have one", async () => {
		db.handlers.purchase_risk_features = () => ({ data: features({ has_totp: true }), error: null });
		db.handlers.step_up_grant_active = () => ({ data: true, error: null });
		const result = await run({ amountCents: 30_000 });
		expect(result).toMatchObject({ ok: false, body: { methods: ["totp"] } });
		expect(called("step_up_grant_active")).toHaveLength(0);
	});

	it("accepts a recent authenticator code for a confirm-level purchase", async () => {
		db.handlers.purchase_risk_features = () => ({ data: features({ has_totp: true }), error: null });
		const result = await run({ amountCents: 30_000, supabase: supabase([{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 120 }]) });
		expect(result).toEqual({ ok: true, assessmentId: ASSESSMENT });
	});

	it("holds a risky purchase after recent sign-in changes when only email could confirm", async () => {
		db.handlers.purchase_risk_features = () => ({ data: features({ email_change_requested_at: iso(day), recovery_completed_at: iso(3_600_000) }), error: null });
		const result = await run({ amountCents: 30_000 });
		expect(result).toMatchObject({ ok: false, status: 403, body: { error: "purchase_held" } });
		expect(called("purchase_risk_record")[0].args).toMatchObject({ p_outcome: "held", p_band: "hold" });
	});

	describe("a retry after confirming", () => {
		const pending = (band: string, createdMsAgo = 60_000, methods = ["email"]) => () => ({
			data: { id: ASSESSMENT, created_at: iso(createdMsAgo), band, score: 70, outcome: "step_up_required", methods },
			error: null,
		});

		it("goes ahead on an email confirmation for that purchase, without scoring again", async () => {
			db.handlers.purchase_risk_confirm = pending("confirm_fresh");
			db.handlers.step_up_grant_active = (args) => ({ data: args.p_assessment_id === ASSESSMENT, error: null });
			expect(await run({ amountCents: 50_000, assessmentId: ASSESSMENT })).toEqual({ ok: true, assessmentId: ASSESSMENT });
			expect(called("purchase_risk_features")).toHaveLength(0);
			expect(called("purchase_risk_confirm").at(-1)!.args).toMatchObject({ p_method: "email", p_amount_cents: 50_000 });
		});

		it("is asked again while nothing confirms it", async () => {
			db.handlers.purchase_risk_confirm = pending("confirm_fresh");
			expect(await run({ amountCents: 50_000, assessmentId: ASSESSMENT })).toMatchObject({ ok: false, body: { error: "step_up_required", assessment_id: ASSESSMENT, scope: "purchase" } });
		});

		it("needs an authenticator code from after the purchase asked", async () => {
			db.handlers.purchase_risk_confirm = pending("confirm_fresh", 60_000, ["totp"]);
			const old = supabase([{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 300 }]);
			expect(await run({ amountCents: 50_000, assessmentId: ASSESSMENT, supabase: old })).toMatchObject({ ok: false });
			const fresh = supabase([{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 5 }]);
			expect(await run({ amountCents: 50_000, assessmentId: ASSESSMENT, supabase: fresh })).toEqual({ ok: true, assessmentId: ASSESSMENT });
		});

		it("is assessed afresh when the assessment no longer matches (other amount, too old)", async () => {
			db.handlers.purchase_risk_confirm = () => ({ data: null, error: null });
			expect(await run({ assessmentId: ASSESSMENT })).toEqual({ ok: true, assessmentId: ASSESSMENT });
			expect(called("purchase_risk_features")).toHaveLength(1);
		});

		it("pays for one purchase only: a used or raced id is scored afresh", async () => {
			db.handlers.purchase_risk_confirm = () => ({ data: { id: ASSESSMENT, created_at: iso(60_000), band: "confirm_fresh", score: 70, outcome: "verified", methods: ["email"] }, error: null });
			await run({ amountCents: 50_000, assessmentId: ASSESSMENT });
			expect(called("purchase_risk_features")).toHaveLength(1);

			db.calls.length = 0;
			db.handlers.purchase_risk_confirm = (args) => (args.p_method ? { data: null, error: null } : pending("confirm_fresh")());
			db.handlers.step_up_grant_active = (args) => ({ data: args.p_assessment_id === ASSESSMENT, error: null });
			await run({ amountCents: 50_000, assessmentId: ASSESSMENT });
			expect(called("purchase_risk_features")).toHaveLength(1);
		});

		it("ignores an assessment id that is not a uuid", async () => {
			await run({ assessmentId: "'; drop table x; --" });
			expect(called("purchase_risk_confirm")).toHaveLength(0);
		});
	});

	it("doesn't charge a purchase the database can't score (and says so in the log)", async () => {
		db.handlers.purchase_risk_features = () => ({ data: null, error: { message: "timeout" } });
		expect(await run({ amountCents: 2500 })).toMatchObject({ ok: false, status: 503, body: { error: "purchase_check_unavailable" } });
		expect(console.error).toHaveBeenCalledWith(expect.stringContaining("refused"), expect.anything());
	});

	it("doesn't charge a flagged purchase it can't tie a confirmation to", async () => {
		db.handlers.purchase_risk_record = () => ({ data: null, error: { message: "timeout" } });
		expect(await run({ amountCents: 30_000 })).toMatchObject({ ok: false, status: 503, body: { error: "purchase_check_unavailable" } });
	});

	it("counts a browser that sends no time zone or device id", async () => {
		await run({ clientSignals: {} });
		expect(called("purchase_risk_record")[0].args.p_signals).toEqual(expect.arrayContaining([{ code: "missing_browser_signals", points: 10 }]));
	});
});
