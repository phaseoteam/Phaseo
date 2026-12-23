import type { getDataClient } from "@/data/supabase";

import type { AttemptSample } from "./provider-hub-report";

// Bounded model sample across all tiers. No request, user, workspace or credential
// identifiers leave Postgres. Exclude private routes and non-reportable requests.
export async function recentAttempts(
	client: ReturnType<typeof getDataClient>,
	slug: string,
	model: string,
	now: number,
): Promise<AttemptSample[]> {
	const end = new Date(now).toISOString();
	const routes = await client
		.from("v2_model_provider_routes")
		.select("provider_model_id,v2_models!inner(hidden,status,released_at)")
		.eq("model_slug", model)
		.eq("provider_slug", slug)
		.eq("access_scope", "public")
		.eq("is_stealth", false)
		.eq("routing_enabled", true)
		.eq("phaseo_status", "enabled")
		.in("status", ["active", "degraded"])
		.in("provider_availability_status", ["available", "preview", "limited_access"])
		.eq("v2_models.hidden", false)
		.eq("v2_models.status", "active")
		.or("released_at.is.null,released_at.lte." + end, { referencedTable: "v2_models" })
		.or("effective_from.is.null,effective_from.lte." + end)
		.or("effective_to.is.null,effective_to.gt." + end)
		.limit(51);
	const ids = (routes.data ?? []).map((row) => row.provider_model_id).filter(Boolean);
	if (routes.error || !ids.length || ids.length > 50) return [];
	const result = await client
		.from("v2_request_attempts")
		.select("attempt_number,success,v2_request_facts!inner(service_tier_slug)")
		.in("provider_model_id", ids)
		.gte("started_at", new Date(now - 3600000).toISOString())
		.lt("started_at", end)
		.eq("v2_request_facts.public_reporting_allowed", true)
		.eq("v2_request_facts.byok", false)
		.eq("safe_metadata->>key_source", "gateway")
		.order("started_at", { ascending: false })
		.limit(500);
	return result.error ? [] : ((result.data ?? []) as unknown as AttemptSample[]);
}
