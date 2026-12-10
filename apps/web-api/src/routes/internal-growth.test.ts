import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";

const mocks = vi.hoisted(() => {
	const state = {
		role: "admin" as string | null,
		rows: [] as Array<Record<string, unknown>>,
		error: null as { message: string } | null,
		rpc: vi.fn(),
	};
	const client = {
		from: () => ({
			select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.role ? { role: state.role } : null, error: null }) }) }),
		}),
		rpc: async (name: string, args: unknown) => {
			state.rpc(name, args);
			return state.error ? { data: null, error: state.error } : { data: state.rows, error: null };
		},
	};
	return { state, client };
});

vi.mock("@/auth/requireUser", () => ({ requireUser: async () => ({ id: "staff-1" }) }));
vi.mock("@/data/supabase", () => ({ getDataClient: () => mocks.client }));

import { internalGrowthRouter, MRR_TARGET_USD } from "./internal-growth";

const app = new Hono<{ Bindings: Env }>().route("/", internalGrowthRouter);
const funnel = (query = "", headers: Record<string, string> = {}) =>
	app.request(`https://example.com/growth/funnel${query}`, { headers }, {} as Env);

function row(overrides: Record<string, unknown> = {}) {
	return {
		week_start: "2026-12-07", week_end: "2026-12-10T12:00:00Z", signups: 4, new_workspaces: 9, first_keys: 3,
		first_requests: 2, first_top_ups: 1, top_up_nanos: "10000000000", paying_workspaces_30d: 2,
		top_up_nanos_30d: "30000000000", subscriptions_active: 1, subscription_monthly_cents: "2900", ...overrides,
	};
}

describe("internal growth funnel", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.state.role = "admin";
		mocks.state.rows = [row()];
		mocks.state.error = null;
	});

	it("returns each week in dollars, with MRR as 30-day top-ups plus subscriptions", async () => {
		const response = await funnel();
		expect(response.status).toBe(200);
		expect(mocks.state.rpc).toHaveBeenCalledWith("internal_growth_funnel", { p_weeks: 12 });
		expect(await response.json()).toEqual({
			mrr_target_usd: MRR_TARGET_USD,
			weeks: [{
				week_start: "2026-12-07", week_end: "2026-12-10T12:00:00Z", signups: 4, new_workspaces: 9, first_keys: 3,
				first_requests: 2, first_top_ups: 1, top_ups_usd: 10, paying_workspaces_30d: 2, top_ups_30d_usd: 30,
				subscriptions_active: 1, subscriptions_monthly_usd: 29, mrr_usd: 59,
			}],
		});
	});

	it("clamps the number of weeks", async () => {
		await funnel("?weeks=500");
		expect(mocks.state.rpc).toHaveBeenLastCalledWith("internal_growth_funnel", { p_weeks: 104 });
		await funnel("?weeks=-3");
		expect(mocks.state.rpc).toHaveBeenLastCalledWith("internal_growth_funnel", { p_weeks: 1 });
		await funnel("?weeks=abc");
		expect(mocks.state.rpc).toHaveBeenLastCalledWith("internal_growth_funnel", { p_weeks: 12 });
	});

	it("is for Phaseo admins only, and refuses cross-site requests", async () => {
		mocks.state.role = "user";
		expect((await funnel()).status).toBe(403);
		mocks.state.role = "admin";
		expect((await funnel("", { "sec-fetch-site": "cross-site" })).status).toBe(403);
		expect(mocks.state.rpc).not.toHaveBeenCalled();
	});

	it("reports the database being unavailable", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		mocks.state.error = { message: "timeout" };
		const response = await funnel();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "growth_funnel_unavailable" });
	});
});
