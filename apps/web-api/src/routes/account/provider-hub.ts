import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";
import { sharedModelPricingRows, sharedProviderAttemptHealthRows } from "@/models/shared-model-queries";
import { hubReport } from "./provider-hub-report";

export async function readProviderHub(env: Env, slug: string, model?: string) {
	const client = getDataClient(env);
	let query = client.from("v2_model_provider_routes")
		.select("model_slug,v2_models!inner(hidden,status)")
		.eq("provider_slug", slug).eq("access_scope", "public").eq("is_stealth", false)
		.eq("v2_models.hidden", false).neq("v2_models.status", "disabled");
	if (model) query = query.eq("model_slug", model);
	const result = await query.order("model_slug").limit(model ? 1 : 1000);
	if (result.error) throw result.error;
	const models = [...new Set((result.data ?? []).map(row => String(row.model_slug)))];
	if (!model) return { models };
	if (!models.includes(model)) return null;
	const now = Date.now();
	const [pricing, health, attempts] = await Promise.all([
		sharedModelPricingRows(env, model, null, null),
		client.rpc("get_v2_model_provider_tier_health_metrics", { p_model_slug: model, p_window_days: 3, p_percentile: 0.5 }),
		sharedProviderAttemptHealthRows(env, model, 3),
	]);
	if (health.error || !Array.isArray(health.data) || !Array.isArray(attempts)) throw new Error("provider_metrics_unavailable");
	return hubReport(slug, pricing, health.data, attempts, now);
}
