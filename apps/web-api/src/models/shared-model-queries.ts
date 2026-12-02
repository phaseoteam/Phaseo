import { sharedPayload } from "@/cache/sharedPayload";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

/**
 * Database reads that several model page sections repeat for the same model. One page view loads
 * about 20 section endpoints: pricing ran 3–4 times (pricing, pricing source, gateway metadata),
 * stealth providers 4 times and provider attempt health twice. Each is shared per colo for a
 * minute, well inside the sections' own edge TTLs, so it adds at most a minute of staleness.
 * Errors are thrown, never cached.
 */
const SHARED_MODEL_QUERY_TTL_SECONDS = 60;

function sharedModelQuery<T>(kind: string, parts: Array<string | number | null>, load: () => Promise<T>): Promise<T> {
	const key = parts.map((part) => encodeURIComponent(String(part ?? ""))).join("/");
	return sharedPayload(`model-query/v1/${kind}/${key}`, SHARED_MODEL_QUERY_TTL_SECONDS, load);
}

/**
 * get_v2_model_pricing rows for one model, region and service tier. External providers are
 * catalogue listings that Phaseo cannot route to, so only the model page's provider table asks
 * for them.
 */
export function sharedModelPricingRows(
	env: Env,
	modelId: string,
	region: string | null,
	serviceTier: string | null,
	includeExternal = false,
): Promise<Array<Record<string, unknown>>> {
	return sharedModelQuery("pricing", includeExternal ? [modelId, region, serviceTier, "external"] : [modelId, region, serviceTier], async () => {
		const { data, error } = await getDataClient(env).rpc("get_v2_model_pricing", {
			p_model_slug: modelId,
			p_region: region,
			p_service_tier: serviceTier,
			...(includeExternal ? { p_include_external: true } : {}),
		});
		if (error) throw error;
		if (!Array.isArray(data)) throw new Error("V2 pricing query returned an invalid payload");
		return data as Array<Record<string, unknown>>;
	});
}

/** Providers that serve the model through a stealth route, whose names must stay hidden. */
export async function sharedStealthProviderIds(env: Env, modelId: string): Promise<Set<string>> {
	const ids = await sharedModelQuery("stealth-providers", [modelId], async () => {
		const { data, error } = await getDataClient(env)
			.from("v2_model_provider_routes")
			.select("provider_slug")
			.eq("model_slug", modelId)
			.eq("is_stealth", true);
		if (error) throw error;
		return [...new Set((data ?? []).map((row) => String(row.provider_slug ?? "").trim()).filter(Boolean))];
	});
	return new Set(ids);
}

/** Raw get_v2_model_provider_attempt_health rows for one model and window. */
export function sharedProviderAttemptHealthRows(env: Env, modelId: string, windowDays: number): Promise<unknown> {
	return sharedModelQuery("attempt-health", [modelId, windowDays], async () => {
		const { data, error } = await getDataClient(env).rpc("get_v2_model_provider_attempt_health", {
			p_model_slug: modelId,
			p_window_days: windowDays,
		});
		if (error) throw error;
		return data ?? [];
	});
}
