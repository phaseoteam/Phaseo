import { z } from "zod";
import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";

// Only these aggregate fields can leave the worker. Current subscription state
// is intentionally absent from the preceding eleven weeks.
const count = z.number().int().nonnegative();
const week = z.object({
	week_start: z.iso.date(),
	signups: count,
	new_workspaces: count,
	first_keys: count,
	first_requests: count,
	first_topups: count,
	activated_same_week: count,
	paid_same_week: count,
	topups_usd: z.number().nonnegative(),
	topups_30d_usd: z.number().nonnegative(),
	payers_30d: count,
	active_workspaces: count,
	previous_active: count,
	returning_workspaces: count,
});

const snapshots = z.tuple([week.extend({
	mrr_usd: z.number().nonnegative(),
	unpriced_subscriptions: count,
})], week).refine(rows => rows.length === 12 && rows.every((row, i) =>
	i === 0 || Date.parse(rows[i - 1].week_start) - Date.parse(row.week_start) === 7 * 86_400_000
));

export async function handleGrowthScheduledEvent(event: ScheduledController, env: Env) {
	const time = new Date(event.scheduledTime);
	if (env.ENV !== "production" || time.getUTCHours() !== 3 || time.getUTCMinutes() !== 37) return;
	try {
		const apiKey = env.POSTHOG_PROJECT_API_KEY?.trim();
		if (!apiKey) throw new Error("growth_missing_key");
		const excluded = (env.GROWTH_EXCLUDED_WORKSPACE_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
		const { data, error } = await getDataClient(env).rpc("posthog_growth_weekly", {
			p_as_of: time.toISOString(),
			p_excluded: excluded,
		});
		if (error) throw new Error("growth_read_failed");
		const rows = snapshots.safeParse(data);
		if (!rows.success) throw new Error("growth_invalid_snapshot");
		const batch = rows.data.map((row, i) => ({
			event: "phaseo_growth_weekly",
			timestamp: new Date(event.scheduledTime - i).toISOString(),
			properties: { ...row, distinct_id: "phaseo-growth-aggregate", $process_person_profile: false,
				$geoip_disable: true, source: "phaseo-server", current_week: i === 0 },
		}));
		const host = env.POSTHOG_HOST?.trim() || "https://eu.i.posthog.com";
		const result = await fetch(new URL("/batch/", host).href, {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ api_key: apiKey, batch }), signal: AbortSignal.timeout(10_000),
		});
		if (!result.ok) throw new Error("growth_publish_failed");
	} catch (error) {
		console.error("growth_refresh_failed", error instanceof Error && /^growth_\w+$/.test(error.message) ? error.message : "unexpected");
	}
}
