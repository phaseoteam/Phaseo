import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

export const FREE_ROUTER_MODEL_ID = "phaseo/free";

type VisibilityRow = { model_slug?: unknown; hidden?: unknown; status?: unknown };

function slug(value: unknown): string | null {
	const id = String(value ?? "").trim();
	return id.length > 0 ? id : null;
}

/**
 * The model a public per-model section may describe. An enabled alias resolves
 * first; the model must then be neither hidden nor disabled. Null otherwise.
 *
 * Not shared through the Cache API: a model unhidden at launch must show on the
 * next edge miss. Admin previews of hidden models read
 * /api/account/models/:id/source instead.
 */
export async function resolvePublicModelId(env: Env, modelId: string): Promise<string | null> {
	const requested = modelId.trim().toLowerCase();
	if (!requested || requested.length > 500) return null;
	if (requested === FREE_ROUTER_MODEL_ID) return FREE_ROUTER_MODEL_ID;
	const client = getDataClient(env);
	const [aliasResult, modelResult] = await Promise.all([
		client.from("v2_model_aliases").select("model_slug").eq("alias_slug", requested).eq("enabled", true).maybeSingle(),
		client.from("v2_models").select("model_slug,hidden,status").eq("model_slug", requested).maybeSingle(),
	]);
	if (aliasResult.error) throw aliasResult.error;
	if (modelResult.error) throw modelResult.error;
	const aliasTarget = slug(aliasResult.data?.model_slug);
	let model = modelResult.data as VisibilityRow | null;
	if (aliasTarget && aliasTarget !== requested) {
		const targetResult = await client.from("v2_models").select("model_slug,hidden,status").eq("model_slug", aliasTarget).maybeSingle();
		if (targetResult.error) throw targetResult.error;
		model = targetResult.data as VisibilityRow | null;
	}
	if (!model || model.hidden !== false) return null;
	if (String(model.status ?? "").trim().toLowerCase() === "disabled") return null;
	return slug(model.model_slug);
}
