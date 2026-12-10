/** One UTC week of the growth funnel, as returned by /api/internal/growth/funnel. */
export type GrowthWeek = {
	week_start: string;
	week_end: string;
	signups: number;
	new_workspaces: number;
	first_keys: number;
	first_requests: number;
	first_top_ups: number;
	top_ups_usd: number;
	paying_workspaces_30d: number;
	top_ups_30d_usd: number;
	subscriptions_active: number;
	subscriptions_monthly_usd: number;
	mrr_usd: number;
};

export type GrowthFunnel = { weeks: GrowthWeek[]; mrr_target_usd: number };
