import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

export const FREE_ROUTER_MODEL_ID = "phaseo/free";

// Only overlap calls while the database read is in flight. A subsequent
// request must observe a launch or withdrawal immediately.
const resolving = new Map<string, Promise<string | null>>();

export async function resolvePublicModelId(env: Env, modelId: string): Promise<string | null> {
	const requested = modelId.trim().toLowerCase();
	if (!requested || requested.length > 500) return null;
	if (requested === FREE_ROUTER_MODEL_ID) return FREE_ROUTER_MODEL_ID;
	const key = JSON.stringify([env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL, requested]);
	const pending = resolving.get(key);
	if (pending) return pending;
	const read = (async () => {
		const { data, error } = await getDataClient(env).rpc("resolve_visible_model", { p_slug: requested });
		if (error) throw error;
		return typeof data === "string" && data.trim() ? data.trim() : null;
	})();
	resolving.set(key, read);
	try {
		return await read;
	} finally {
		resolving.delete(key);
	}
}
