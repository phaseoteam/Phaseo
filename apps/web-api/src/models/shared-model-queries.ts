import { digestValidatedPayload } from "@/cache/digestPayload";
import { sharedPayload } from "@/cache/sharedPayload";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { parseBackgroundCompletionWindows, type BackgroundCompletionWindows } from "@/models/background-windows";

/**
 * Database reads that several model page sections repeat for the same model. One page view loads
 * about 20 section endpoints: pricing ran 3–4 times (pricing, pricing source, gateway metadata),
 * stealth providers 4 times and provider attempt health twice. Each is shared per colo through the
 * Cache API. Errors are thrown, never cached.
 */
const SHARED_MODEL_QUERY_TTL_SECONDS = 60;

/**
 * Catalogue reads (stealth routes, the gateway model list) only change when the catalogue revision
 * moves: every table they read bumps it. Keyed by revision they can live for an hour, which bounds
 * only time-based changes (a price window opening without a row edit).
 */
const CATALOGUE_QUERY_TTL_SECONDS = 60 * 60;
const CATALOGUE_REVISION_TTL_SECONDS = 60;

function queryKey(parts: Array<string | number | null>): string {
	return parts.map((part) => encodeURIComponent(String(part ?? ""))).join("/");
}

function sharedModelQuery<T>(kind: string, parts: Array<string | number | null>, load: () => Promise<T>): Promise<T> {
	return sharedPayload(`model-query/v1/${kind}/${queryKey(parts)}`, SHARED_MODEL_QUERY_TTL_SECONDS, load);
}

/** The catalogue revision, shared per colo for a minute. Null when it cannot be read. */
export async function sharedCatalogueRevision(env: Env): Promise<string | null> {
	try {
		return await sharedPayload("catalogue-revision/v1", CATALOGUE_REVISION_TTL_SECONDS, async () => {
			const { data, error } = await getDataClient(env).rpc("gateway_catalogue_revision");
			if (error) throw error;
			const revision = String(data ?? "").trim();
			if (!/^\d+$/.test(revision)) throw new Error("Invalid catalogue revision");
			return revision;
		});
	} catch {
		return null;
	}
}

/** A catalogue read keyed by revision; without a revision it falls back to the one-minute share. */
export async function sharedCatalogueQuery<T>(env: Env, kind: string, parts: Array<string | number | null>, load: () => Promise<T>): Promise<T> {
	const revision = await sharedCatalogueRevision(env);
	if (!revision) return sharedModelQuery(kind, parts, load);
	return sharedPayload(`model-query/v2/${revision}/${kind}/${queryKey(parts)}`, CATALOGUE_QUERY_TTL_SECONDS, load);
}

/**
 * get_v2_model_pricing rows for one model, region and service tier. External providers are
 * catalogue listings that Phaseo cannot route to, so only the model page's provider table asks
 * for them.
 *
 * A pricing read is 10–260 kB and ran ~35k times a day. The catalogue revision moves many times a
 * day (provider feed syncs, benchmark syncs, edits), so a revision-keyed copy rarely survived until
 * the next crawl of the same model. The content digest only changes when this model's pricing does.
 */
export function sharedModelPricingRows(
	env: Env,
	modelId: string,
	region: string | null,
	serviceTier: string | null,
	includeExternal = false,
): Promise<Array<Record<string, unknown>>> {
	const digestArgs = { model_slug: modelId, region, service_tier: serviceTier, include_external: includeExternal };
	return digestValidatedPayload(env, "model_pricing", digestArgs, async () => {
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
	const ids = await sharedCatalogueQuery(env, "stealth-providers", [modelId], async () => {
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

/**
 * Background completion windows on the model's non-stealth routes, keyed by provider model id.
 * Route metadata is catalogue data, so the read is keyed by catalogue revision.
 */
export async function sharedBackgroundCompletionWindows(env: Env, modelId: string): Promise<Map<string, BackgroundCompletionWindows>> {
	const entries = await sharedCatalogueQuery(env, "background-windows", [modelId], async () => {
		const { data, error } = await getDataClient(env)
			.from("v2_model_provider_routes")
			.select("provider_model_id,windows:metadata->background_completion_windows")
			.eq("model_slug", modelId)
			.eq("is_stealth", false)
			.not("metadata->background_completion_windows", "is", null);
		if (error) throw error;
		return ((data ?? []) as Array<{ provider_model_id?: unknown; windows?: unknown }>).flatMap((row) => {
			const routeId = String(row.provider_model_id ?? "").trim();
			const windows = parseBackgroundCompletionWindows(row.windows);
			return routeId && windows ? [[routeId, windows] as const] : [];
		});
	});
	return new Map(entries);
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
