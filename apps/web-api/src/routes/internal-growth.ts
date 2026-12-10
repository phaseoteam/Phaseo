import { Hono } from "hono";
import { requireUser } from "@/auth/requireUser";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";

// The internal Growth page (PHA-613): the weekly funnel from sign-up to first paid top-up,
// and monthly recurring revenue measured as paid top-ups over the last 30 days plus active
// subscriptions. public.internal_growth_funnel does every count and sum in the database and
// leaves out Phaseo's own workspaces; this route only converts units for the page.

const DEFAULT_WEEKS = 12;
const MAX_WEEKS = 104;
/** The Q1 2027 target: $100 of monthly recurring revenue from real customers. */
export const MRR_TARGET_USD = 100;

type FunnelRow = {
	week_start: string;
	week_end: string;
	signups: number;
	new_workspaces: number;
	first_keys: number;
	first_requests: number;
	first_top_ups: number;
	top_up_nanos: number | string;
	paying_workspaces_30d: number;
	top_up_nanos_30d: number | string;
	subscriptions_active: number;
	subscription_monthly_cents: number | string;
};

const usdFromNanos = (value: number | string) => Math.round((Number(value) || 0) / 1e7) / 100;
const usdFromCents = (value: number | string) => Math.round(Number(value) || 0) / 100;

export const internalGrowthRouter = new Hono<{ Bindings: Env }>();

internalGrowthRouter.use("/growth/*", async (c, next) => {
	if (c.req.header("sec-fetch-site") === "cross-site") return c.json({ error: "cross_site_request_blocked" }, 403, PRIVATE_NO_STORE_HEADERS);
	const user = await requireUser(c.req.raw, c.env);
	const role = user ? await getDataClient(c.env).from("users").select("role").eq("user_id", user.id).maybeSingle() : null;
	if (!user || role?.error || String(role?.data?.role).toLowerCase() !== "admin") {
		console.warn("internal_growth_access_denied", { actorId: user?.id ?? null });
		return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	}
	for (const [key, value] of Object.entries(PRIVATE_NO_STORE_HEADERS)) c.header(key, value);
	await next();
});

internalGrowthRouter.get("/growth/funnel", async (c) => {
	const weeks = Math.min(MAX_WEEKS, Math.max(1, Math.floor(Number(c.req.query("weeks")) || DEFAULT_WEEKS)));
	const { data, error } = await getDataClient(c.env).rpc("internal_growth_funnel", { p_weeks: weeks });
	if (error) {
		console.error("[growth] funnel unavailable", { message: error.message });
		return c.json({ error: "growth_funnel_unavailable" }, 503);
	}
	const rows = ((data ?? []) as FunnelRow[]).map((row) => {
		const topUps30dUsd = usdFromNanos(row.top_up_nanos_30d);
		const subscriptionsUsd = usdFromCents(row.subscription_monthly_cents);
		return {
			week_start: row.week_start,
			week_end: row.week_end,
			signups: Number(row.signups) || 0,
			new_workspaces: Number(row.new_workspaces) || 0,
			first_keys: Number(row.first_keys) || 0,
			first_requests: Number(row.first_requests) || 0,
			first_top_ups: Number(row.first_top_ups) || 0,
			top_ups_usd: usdFromNanos(row.top_up_nanos),
			paying_workspaces_30d: Number(row.paying_workspaces_30d) || 0,
			top_ups_30d_usd: topUps30dUsd,
			subscriptions_active: Number(row.subscriptions_active) || 0,
			subscriptions_monthly_usd: subscriptionsUsd,
			mrr_usd: Math.round((topUps30dUsd + subscriptionsUsd) * 100) / 100,
		};
	});
	return c.json({ weeks: rows, mrr_target_usd: MRR_TARGET_USD });
});
