import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";

type Client = ReturnType<typeof getDataClient>;
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const WEEKS = 12;

function monday(time: number) {
	const day = Math.floor(time / DAY);
	return (day - (day + 3) % 7) * DAY;
}

const date = (time: number) => new Date(time).toISOString().slice(0, 10);

async function pages<T>(read: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
	const rows: T[] = [];
	for (;;) {
		const { data, error } = await read(rows.length, rows.length + 499);
		if (error || !data) throw new Error("growth_read_failed");
		if (!data.length) return rows;
		rows.push(...data);
	}
}

// Skip the rest of each workspace's requests using the (workspace_id, created_at)
// index. Daily rollups omit some historical workspaces, so cannot establish first use.
async function firstRequests(db: Client) {
	const first = new Map<string, number>();
	let cursor = "";
	for (;;) {
		let query = db.from("gateway_requests").select("workspace_id,created_at")
			.is("success", true).not("workspace_id", "is", null)
			.or("provider.is.null,provider.neq.fake-provider")
			.order("workspace_id").order("created_at").limit(100);
		if (cursor) query = query.gt("workspace_id", cursor);
		const { data, error } = await query;
		if (error || !data) throw new Error("growth_requests_failed");
		if (!data.length) return first;
		if (data[0].workspace_id <= cursor) throw new Error("growth_cursor_stalled");
		for (const row of data) {
			if (!first.has(row.workspace_id)) first.set(row.workspace_id, Date.parse(row.created_at));
			cursor = row.workspace_id;
		}
	}
}

async function readGrowth(db: Client, now: number) {
	const since = date(monday(now) - WEEKS * WEEK);
	const [users, workspaces, keys, requests, payments, activity, subscriptions, quotes] = await Promise.all([
		pages((a, b) => db.from("users").select("user_id,created_at").eq("role", "user").order("user_id").range(a, b)),
		pages((a, b) => db.from("workspaces").select("id,owner_user_id,created_at").order("id").range(a, b)),
		pages((a, b) => db.from("keys").select("workspace_id,created_at").eq("key_kind", "standard")
			.not("name", "in", "(__chat_route_managed_key__,__slack_agent_managed_key__)").order("id").range(a, b)),
		firstRequests(db),
		pages((a, b) => db.from("credit_ledger").select("workspace_id,event_time,created_at,amount_nanos,status")
			.eq("ref_type", "Stripe_Payment_Intent").in("kind", ["top_up", "top_up_one_off", "auto_top_up"])
			.gt("amount_nanos", 0).order("id").range(a, b)),
		pages((a, b) => db.from("v2_private_usage_daily").select("workspace_id,usage_date")
			.gte("usage_date", since).gt("successful_requests", 0).or("provider_model_id.is.null,provider_model_id.not.like.fake-provider:*")
			.order("rollup_id").range(a, b)),
		pages((a, b) => db.from("workspace_addon_subscriptions").select("workspace_id,quote_id")
			.eq("status", "active").not("provider_subscription_id", "is", null)
			.or("metadata->>demo.is.null,metadata->>demo.neq.true").order("id").range(a, b)),
		pages((a, b) => db.from("workspace_enterprise_quotes").select("id,monthly_price_cents").order("id").range(a, b)),
	]);
	return { users, workspaces, keys, requests, payments, activity, subscriptions, quotes };
}

export function growthRows(data: Awaited<ReturnType<typeof readGrowth>>, now: number, excluded: Set<string>) {
	const people = new Set(data.users.map(u => u.user_id));
	const workspaces = data.workspaces.filter(w => people.has(w.owner_user_id) && !excluded.has(w.id));
	const ids = new Set(workspaces.map(w => w.id));
	const payments = data.payments.filter(p => ids.has(p.workspace_id) && ["paid", "succeeded"].includes(p.status?.toLowerCase()))
		.map(p => ({ id: p.workspace_id, time: Date.parse(p.event_time ?? p.created_at), nanos: BigInt(p.amount_nanos) }));
	const keys = new Map<string, number>();
	const paid = new Map<string, number>();
	for (const k of data.keys) keys.set(k.workspace_id, Math.min(keys.get(k.workspace_id) ?? Infinity, Date.parse(k.created_at)));
	for (const p of payments) paid.set(p.id, Math.min(paid.get(p.id) ?? Infinity, p.time));
	const active = (start: number) => new Set(data.activity.filter(r => ids.has(r.workspace_id) &&
		monday(Date.parse(r.usage_date)) === start).map(r => r.workspace_id));
	const prices = new Map(data.quotes.map(q => [q.id, q.monthly_price_cents]));
	const subscriptions = data.subscriptions.filter(s => ids.has(s.workspace_id)).map(s => prices.get(s.quote_id));
	return Array.from({ length: WEEKS }, (_, index) => {
		const start = monday(now) - index * WEEK;
		const end = Math.min(start + WEEK, now);
		const within = (t = Infinity) => t >= start && t < end;
		const cohort = workspaces.filter(w => within(Date.parse(w.created_at)));
		const current = active(start);
		const previous = active(start - WEEK);
		const recent = payments.filter(p => p.time >= end - 30 * DAY && p.time < end);
		const usd = (rows: typeof payments) => Number(rows.reduce((sum, p) => sum + p.nanos, 0n)) / 1e9;
		return {
			week_start: date(start),
			signups: data.users.filter(u => within(Date.parse(u.created_at))).length,
			new_workspaces: cohort.length,
			first_keys: workspaces.filter(w => within(keys.get(w.id))).length,
			first_requests: workspaces.filter(w => within(data.requests.get(w.id))).length,
			first_topups: workspaces.filter(w => within(paid.get(w.id))).length,
			activated_same_week: cohort.filter(w => within(data.requests.get(w.id))).length,
			paid_same_week: cohort.filter(w => within(paid.get(w.id))).length,
			topups_usd: usd(payments.filter(p => within(p.time))),
			topups_30d_usd: usd(recent),
			payers_30d: new Set(recent.map(p => p.id)).size,
			active_workspaces: current.size,
			previous_active: previous.size,
			returning_workspaces: [...previous].filter(id => current.has(id)).length,
			// Current state cannot reconstruct historical cancellations.
			...(index === 0 ? {
				mrr_usd: subscriptions.reduce((sum, price) => sum + (price ?? 0), 0) / 100,
				unpriced_subscriptions: subscriptions.filter(price => price == null).length,
			} : {}),
		};
	});
}

export async function handleGrowthScheduledEvent(event: ScheduledController, env: Env) {
	const time = new Date(event.scheduledTime);
	if (env.ENV !== "production" || time.getUTCHours() !== 3 || time.getUTCMinutes() !== 37) return;
	try {
		const apiKey = env.POSTHOG_PROJECT_API_KEY?.trim();
		if (!apiKey) throw new Error("growth_missing_key");
		const excluded = new Set(env.GROWTH_EXCLUDED_WORKSPACE_IDS?.split(", ").map(id => id.trim()));
		const rows = growthRows(await readGrowth(getDataClient(env), event.scheduledTime), event.scheduledTime, excluded);
		const batch = rows.map((row, i) => ({
			event: "phaseo_growth_weekly",
			timestamp: new Date(event.scheduledTime - i).toISOString(),
			properties: { ...row, distinct_id: "phaseo-growth-aggregate", $process_person_profile: false,
				$geoip_disable: true, source: "phaseo-server", current_week: i === 0 },
		}));
		const host = (env.POSTHOG_HOST?.trim() || "https://eu.i.posthog.com").replace(/\/+$/, "");
		const result = await fetch(host + "/batch/", {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ api_key: apiKey, batch }), signal: AbortSignal.timeout(10_000),
		});
		if (!result.ok) throw new Error("growth_publish_failed");
	} catch (error) {
		console.error("growth_refresh_failed", error instanceof Error && /^growth_\w+$/.test(error.message) ? error.message : "unexpected");
	}
}
