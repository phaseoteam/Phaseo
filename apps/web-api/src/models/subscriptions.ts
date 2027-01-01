import type { SupabaseClient } from "@supabase/supabase-js";
import { digestValidatedPayload } from "@/cache/digestPayload";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

type Row = Record<string, any>;

/**
 * Public plan catalogue reads, shared until their content changes. A model's plans carry every
 * model each plan covers, so a read averages ~60 kB (the whole catalogue is ~1.4 MB), and crawls
 * repeated it ~20k times a day. The revision covers both plan data and measured usage.
 */
/** Carries a catalogue whose usage read failed past the shared cache, so it is served but never stored. */
class DegradedSubscriptionCatalogue extends Error {
	constructor(readonly rows: Row[]) {
		super("subscription_usage_unavailable");
	}
}

export async function sharedSubscriptionCatalogue(env: Env, planId?: string, modelSlug?: string): Promise<Row[]> {
	try {
		return await digestValidatedPayload(env, "subscription_catalogue",
			{ plan_id: planId ?? null, model_slug: modelSlug ?? null, include_hidden: false },
			async () => {
				const { rows, usageAvailable } = await loadSubscriptionCatalogue(getDataClient(env), planId, modelSlug);
				if (!usageAvailable) throw new DegradedSubscriptionCatalogue(rows);
				return rows;
			});
	} catch (error) {
		if (error instanceof DegradedSubscriptionCatalogue) return error.rows;
		throw error;
	}
}

/** Keep the existing price envelope while sourcing every value from offers. */
export function subscriptionPayload(row: Row, modelSlug?: string): Row {
	const offers: Row[] = row.offers ?? [];
	const prices = offers.map((offer) => {
		const components: Row[] = offer.components ?? [];
		const base = components.find((component) => component.component_key === "base") ?? components[0];
		const pricingType = base?.pricing_type ?? "unknown";
		const frequency = pricingType === "custom" ? "custom" : pricingType === "usage_based" ? "usage" :
			offer.billing_interval === "month" && offer.billing_interval_count === 3 ? "quarterly" :
			({ day: "daily", week: "weekly", month: "monthly", year: "yearly" } as Record<string, string>)[offer.billing_interval] ?? "unknown";
		return { plan_uuid: row.plan_uuid, offer_uuid: offer.offer_uuid, price: base?.amount ?? null,
			currency: offer.currency, frequency, pricing_type: pricingType, charge_basis: base?.charge_basis,
			billing_interval: offer.billing_interval, billing_interval_count: offer.billing_interval_count,
			components, minimum_seats: offer.minimum_seats, region_code: offer.region_code, tax_treatment: offer.tax_treatment };
	});
	const model = (row.models ?? []).find((entry: Row) => entry.model_id === modelSlug);
	return { ...row, prices, ...(modelSlug ? { model_info: model ? {
		model_info: model.model_info, rate_limit: model.rate_limit, other_info: model.other_info,
		access_mode: model.access_mode, access_channel: model.access_channel, mapping_status: model.mapping_status,
		conditions: model.conditions,
	} : null } : {}) };
}

export async function fetchSubscriptionCatalogue(client: SupabaseClient, planId?: string, modelSlug?: string, includeHidden = false) {
	return (await loadSubscriptionCatalogue(client, planId, modelSlug, includeHidden)).rows;
}

async function loadSubscriptionCatalogue(client: SupabaseClient, planId?: string, modelSlug?: string, includeHidden = false) {
	const [catalogue, usage] = await Promise.all([
		client.rpc("get_v2_subscription_catalogue", { p_plan_id: planId ?? null, p_model_slug: modelSlug ?? null, p_include_hidden: includeHidden }),
		fetchSubscriptionUsage(client, planId, modelSlug),
	]);
	const { data, error } = catalogue;
	if (error) throw error;
	if (!Array.isArray(data)) throw new Error("Invalid subscription catalogue payload");
	const usageByPlan = groupUsageByPlan(usage ?? []);
	return {
		rows: data.map((row) => ({ ...subscriptionPayload(row, modelSlug), usage: usageByPlan.get(String(row.plan_uuid)) ?? [] })),
		usageAvailable: usage !== null,
	};
}

const USAGE_FIELDS = ["model_slug", "model_name", "scenario", "monthly_price_usd", "monthly_tokens", "effective_usd_per_mtok",
	"api_equivalent_usd_per_mtok", "share_of_api_price", "workload", "basis", "confidence", "source_name", "source_url", "measured_on", "promo_until"] as const;
const USAGE_NUMBERS = new Set(["monthly_price_usd", "monthly_tokens", "effective_usd_per_mtok", "api_equivalent_usd_per_mtok", "share_of_api_price"]);

/**
 * Measured monthly token volume per plan and model. Usage is extra detail, so
 * a failed read leaves plans without it instead of failing the catalogue.
 */
async function fetchSubscriptionUsage(client: SupabaseClient, planId?: string, modelSlug?: string): Promise<Row[] | null> {
	const { data, error } = await client.rpc("get_v2_subscription_model_usage", { p_model_slug: modelSlug ?? null, p_plan_id: planId ?? null });
	if (error || !Array.isArray(data)) {
		console.warn("[web-api/subscriptions] usage unavailable", error?.message ?? "invalid payload");
		return null;
	}
	return data;
}

/**
 * The lab's other active plans, for the plan page's comparison table: name,
 * current monthly USD price and the usage headline. Reads plan rows, the
 * database's per-plan monthly prices and usage, not the full catalogue.
 */
export async function fetchRelatedPlans(client: SupabaseClient, plan: Row): Promise<Row[]> {
	const labSlug = plan.organisation_id ?? plan.lab_slug;
	if (!labSlug) return [];
	const now = new Date().toISOString();
	const [plans, usage, prices] = await Promise.all([
		client.from("v2_subscription_plans").select("plan_uuid, plan_id, name")
			.eq("lab_slug", labSlug).eq("status", "active").lte("effective_from", now).or(`effective_to.is.null,effective_to.gt.${now}`),
		// Filter to the lab in the database, before any response row limit applies.
		client.rpc("get_v2_subscription_model_usage", { p_model_slug: null, p_plan_id: null }).eq("lab_slug", labSlug),
		// Live monthly offer prices, aggregated in the database; the plan row's price columns are historical.
		client.rpc("get_v2_subscription_monthly_price_details", { p_lab_slug: labSlug }),
	]);
	if (plans.error || !Array.isArray(plans.data)) {
		console.warn("[web-api/subscriptions] related plans unavailable", plans.error?.message);
		return [];
	}
	if (prices.error) console.warn("[web-api/subscriptions] related plan prices unavailable", prices.error.message);
	const priceByPlan = new Map<string, { total: number; account: number; seat: number }>();
	for (const row of (Array.isArray(prices.data) ? prices.data : []) as Row[]) {
		if (row.monthly_price_usd == null) continue;
		priceByPlan.set(String(row.plan_uuid), { total: Number(row.monthly_price_usd), account: Number(row.account_usd ?? 0), seat: Number(row.seat_usd ?? 0) });
	}
	const usageByPlan = groupUsageByPlan(Array.isArray(usage.data) ? usage.data.filter((row: Row) => row.lab_slug === labSlug) : []);
	return plans.data.map((row) => ({
		plan_id: row.plan_id,
		name: row.name,
		// One account plus one seat, for sorting. The page shows the account and per-seat parts separately.
		monthly_price_usd: priceByPlan.get(String(row.plan_uuid))?.total ?? null,
		account_price_usd: priceByPlan.get(String(row.plan_uuid))?.account ?? null,
		seat_price_usd: priceByPlan.get(String(row.plan_uuid))?.seat ?? null,
		usage: (usageByPlan.get(String(row.plan_uuid)) ?? []).filter((entry) => entry.scenario === "standard"),
	})).sort((a, b) => (a.monthly_price_usd ?? Infinity) - (b.monthly_price_usd ?? Infinity) || String(a.name).localeCompare(String(b.name)));
}

export function groupUsageByPlan(rows: Row[]): Map<string, Row[]> {
	const grouped = new Map<string, Row[]>();
	for (const row of rows) {
		const entry: Row = {};
		for (const field of USAGE_FIELDS) {
			const value = row[field] ?? null;
			entry[field] = USAGE_NUMBERS.has(field) && value != null ? Number(value) : value;
		}
		const key = String(row.plan_uuid);
		grouped.set(key, [...(grouped.get(key) ?? []), entry]);
	}
	return grouped;
}

/**
 * The plans that include any of these models, in the catalogue's own order.
 * The whole catalogue is about 1 MB, so read each model's plans instead.
 */
export async function fetchSubscriptionPlansForModels(client: SupabaseClient, modelSlugs: string[]) {
	const lists = await Promise.all(modelSlugs.map((modelSlug) => fetchSubscriptionCatalogue(client, undefined, modelSlug)));
	return mergeOrderedPlanLists(lists);
}

/**
 * Merges plan lists that are each in the catalogue's order into one list,
 * without duplicates, that keeps every input list's order. Callers read one
 * model's plans at a time, so each model still sees its plans in order.
 */
export function mergeOrderedPlanLists(lists: Row[][]): Row[] {
	const rows = new Map<string, Row>();
	const next = new Map<string, Set<string>>();
	const waitingOn = new Map<string, number>();
	for (const list of lists) {
		list.forEach((row, index) => {
			const key = String(row.plan_uuid);
			if (!rows.has(key)) {
				rows.set(key, row);
				next.set(key, new Set());
				waitingOn.set(key, 0);
			}
			if (index === 0) return;
			const previous = String(list[index - 1].plan_uuid);
			const followers = next.get(previous)!;
			if (previous === key || followers.has(key)) return;
			followers.add(key);
			waitingOn.set(key, waitingOn.get(key)! + 1);
		});
	}
	const ready = [...rows.keys()].filter((key) => waitingOn.get(key) === 0);
	const merged: Row[] = [];
	while (ready.length) {
		const key = ready.shift()!;
		merged.push(rows.get(key)!);
		for (const follower of next.get(key)!) {
			const remaining = waitingOn.get(follower)! - 1;
			waitingOn.set(follower, remaining);
			if (remaining === 0) ready.push(follower);
		}
	}
	// A rename between cached reads can introduce a cycle. In that case,
	// preserve every plan once in first-seen order.
	return merged.length === rows.size ? merged : [...rows.values()];
}
