import { requestRoute } from "@/requestRoute";
import { createClient } from "@supabase/supabase-js";
import { createEgressMeter, type Totals } from "@/data/egressMeter";
import type { Env } from "@/env";

const meter = createEgressMeter(() => requestRoute.getStore() ?? "(none)");

/** Supabase clients' fetch: counts response bytes per route and table or RPC. */
export const meteredSupabaseFetch = meter.fetch;

export function runWithEgressRoute<T>(route: string, fn: () => T): T {
	return requestRoute.run(route, fn);
}

/**
 * Writes this isolate's egress totals when a minute has passed (or when forced). Uses an
 * unmetered client, and never throws: measurement must not affect requests.
 */
export async function flushSupabaseEgress(env: Env, force = false): Promise<void> {
	const rows = meter.takeIfDue(force);
	if (!rows) return;
	try {
		if (!env.EGRESS_BATCHES) return await writeEgress(env, rows);
		const stub = env.EGRESS_BATCHES.get(env.EGRESS_BATCHES.idFromName("web-api"));
		const response = await stub.fetch("https://meter.internal/batch", { method: "POST", body: JSON.stringify(rows) });
		if (!response.ok) console.warn("[web-api/egress-meter] aggregation failed", response.status);
	} catch {
		// A lost reply may already have been counted. Do not retry a non-idempotent write.
		console.warn("[web-api/egress-meter] aggregation unavailable");
	}
}

export async function writeEgress(env: Env, rows: Totals[]) {
	try {
		const url = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
		const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
		if (!url || !serviceRoleKey) return;
		const { error } = await createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
			.rpc("record_supabase_egress", { p_worker: "web-api", p_rows: rows });
		if (error) console.warn("[web-api/egress-meter] flush failed", error.message);
	} catch (error) {
		console.warn("[web-api/egress-meter] flush failed", error instanceof Error ? error.message : String(error));
	}
}

export function getDataClient(env: Env) {
	const url = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
	const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
	if (!url || !serviceRoleKey) {
		throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
	}

	return createClient(url, serviceRoleKey, {
		auth: { persistSession: false, autoRefreshToken: false },
		global: { fetch: meteredSupabaseFetch },
	});
}

export function getAuthenticatedDataClient(env: Env, request: Request) {
	const authorization = request.headers.get("authorization")?.trim();
	const token = authorization?.startsWith("Bearer ")
		? authorization.slice("Bearer ".length).trim()
		: "";
	const url = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
	const anonKey = (env.SUPABASE_ANON_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim();
	if (!url || !anonKey || !token) return null;

	return createClient(url, anonKey, {
		auth: { persistSession: false, autoRefreshToken: false },
		global: { headers: { Authorization: `Bearer ${token}` }, fetch: meteredSupabaseFetch },
	});
}
