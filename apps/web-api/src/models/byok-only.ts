import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

export type ByokRouteFacts = {
	model_slug: unknown;
	provider_slug: unknown;
	credential_mode: unknown;
	status: unknown;
	access_scope: unknown;
	effective_from?: unknown;
	effective_to?: unknown;
};

const LIVE_ROUTE_STATUSES = new Set(["active", "degraded"]);

/** The routing window: started (or no start) and not yet ended (or no end). */
function inEffectiveWindow(route: ByokRouteFacts, nowMs: number): boolean {
	const from = route.effective_from ? Date.parse(String(route.effective_from)) : Number.NaN;
	const to = route.effective_to ? Date.parse(String(route.effective_to)) : Number.NaN;
	return (Number.isNaN(from) || from <= nowMs) && (Number.isNaN(to) || to > nowMs);
}

/**
 * Models that are callable on Phaseo only with the customer's own provider key:
 * at least one live public route, and every live public route is BYOK-only,
 * either on the route itself or through its provider. `routes` must hold only
 * routing-enabled rows.
 */
export function byokOnlyModelIds(
	routes: ByokRouteFacts[],
	byokOnlyProviders: ReadonlySet<string>,
	nowMs: number = Date.now(),
): Set<string> {
	const modeByModel = new Map<string, boolean>();
	for (const route of routes) {
		const modelId = String(route.model_slug ?? "").trim();
		if (!modelId) continue;
		if (!LIVE_ROUTE_STATUSES.has(String(route.status ?? "").trim().toLowerCase())) continue;
		if (!inEffectiveWindow(route, nowMs)) continue;
		if (String(route.access_scope ?? "public").trim().toLowerCase() !== "public") continue;
		const byokOnly = route.credential_mode === "byok_only"
			|| byokOnlyProviders.has(String(route.provider_slug ?? "").trim().toLowerCase());
		modeByModel.set(modelId, (modeByModel.get(modelId) ?? true) && byokOnly);
	}
	return new Set([...modeByModel].filter(([, byokOnly]) => byokOnly).map(([modelId]) => modelId));
}

/**
 * Loads the BYOK-only model ids. Only models with a BYOK-only route or provider
 * are read in full, so this stays a few small queries rather than a scan of
 * every route.
 */
export async function fetchByokOnlyModelIds(env: Env, signal?: AbortSignal): Promise<Set<string>> {
	const client = getDataClient(env);
	const withSignal = <T>(request: T): T =>
		signal ? (request as { abortSignal: (value: AbortSignal) => T }).abortSignal(signal) : request;

	const providers = await withSignal(
		client.from("v2_providers").select("provider_slug").eq("credential_mode", "byok_only"),
	);
	if (providers.error) throw providers.error;
	const byokOnlyProviders = new Set(
		(providers.data ?? []).map((row) => String(row.provider_slug ?? "").trim().toLowerCase()).filter(Boolean),
	);

	let candidates = client
		.from("v2_model_provider_routes")
		.select("model_slug")
		.eq("routing_enabled", true);
	candidates = byokOnlyProviders.size
		? candidates.or(`credential_mode.eq.byok_only,provider_slug.in.(${[...byokOnlyProviders].join(",")})`)
		: candidates.eq("credential_mode", "byok_only");
	const candidateRows = await withSignal(candidates);
	if (candidateRows.error) throw candidateRows.error;
	const modelIds = [...new Set((candidateRows.data ?? []).map((row) => String(row.model_slug ?? "").trim()).filter(Boolean))];
	if (!modelIds.length) return new Set();

	const routes = await withSignal(
		client
			.from("v2_model_provider_routes")
			.select("model_slug,provider_slug,credential_mode,status,access_scope,effective_from,effective_to")
			.eq("routing_enabled", true)
			.in("model_slug", modelIds),
	);
	if (routes.error) throw routes.error;
	return byokOnlyModelIds(routes.data ?? [], byokOnlyProviders);
}

/** Optional enrichment: a failed lookup leaves the flag off rather than failing the catalogue. */
export async function fetchByokOnlyModelIdsSafely(env: Env, signal?: AbortSignal): Promise<Set<string>> {
	try {
		return await fetchByokOnlyModelIds(env, signal);
	} catch (error) {
		console.error("[web-api/models] BYOK-only lookup failed", error);
		return new Set();
	}
}
