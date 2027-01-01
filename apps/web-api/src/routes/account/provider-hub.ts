import { recentAttempts } from "./provider-hub-attempts";
import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";
import { sharedProviderAttemptHealthRows } from "@/models/shared-model-queries";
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
	const [pricing, health, attempts, source, recent] = await Promise.all([
		// A price review must use current rates alongside the catalogue version.
		// The public model page can reuse a pricing digest for up to a minute.
		client.rpc("get_v2_model_pricing", { p_model_slug: model, p_region: null, p_service_tier: null }),
		client.rpc("get_v2_model_provider_tier_health_metrics", { p_model_slug: model, p_window_days: 3, p_percentile: 0.5 }),
		sharedProviderAttemptHealthRows(env, model, 3),
		client.from("provider_catalog_sources").select("management_mode,catalog_updated_at,managed_updated_at,updated_at").eq("provider_slug", slug).maybeSingle(),
		recentAttempts(client, slug, model, now).catch(() => []),
	]);
	if (pricing.error || !Array.isArray(pricing.data)) throw new Error("provider_pricing_unavailable");
	if (health.error || !Array.isArray(health.data) || !Array.isArray(attempts)) throw new Error("provider_metrics_unavailable");
	const remote = source.data?.management_mode === "remote";
	const version = source.error || env.PROVIDER_HUB_PUBLISH_ENABLED !== "true" ? null : (remote ? source.data?.catalog_updated_at : source.data?.managed_updated_at) ?? source.data?.updated_at;
	return { ...hubReport(slug, pricing.data, health.data, attempts, now, recent), publication: version ? { version, remote } : null };
}
