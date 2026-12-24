import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";

import type { ExperimentEdit, ExperimentReport } from "./provider-hub-experiment-schema";

export async function experimentRequest(env: Env, provider: string, model: string, command:
	{ action: "read" } | { action: "reprice"; actor: string } | (ExperimentEdit & { actor: string })) {
	const namespace = env.PROVIDER_EXPERIMENTS;
	if (!namespace) {
		if (command.action === "reprice") throw new Error("experiment_unavailable");
		return null;
	}
	const stub = namespace.get(namespace.idFromName(JSON.stringify([provider, model])));
	const response = await stub.fetch("https://experiment.internal/", {
		method: "POST", body: JSON.stringify({ provider, model, command }), signal: AbortSignal.timeout(3000),
	});
	if (!response.ok) throw new Error("experiment_unavailable");
	return response.json<ExperimentReport | { conflict: true } | null>();
}

export async function editExperiment(env: Env, provider: string, actor: string, edit: ExperimentEdit) {
	const pair = await experimentRequest(env, provider, edit.model, { action: "read" });
	if (!pair || "conflict" in pair || pair.revision !== edit.revision) return null;
	if (edit.action !== "stop") {
		const client = getDataClient(env);
		const pricing = await client.rpc("get_v2_model_pricing", { p_model_slug: edit.model, p_region: null, p_service_tier: "standard" });
		if (pricing.error) throw pricing.error;
		const offer = pricing.data?.find((row: any) => row.provider?.api_provider_id === provider);
		if (!offer?.provider_models?.some((row: any) => row.provider_model_slug === pair.control && row.is_active_gateway === true
			&& row.endpoint === "text.generate" && row.capability_status === "active" && row.service_tier === "standard")) return null;
	}
	const result = await experimentRequest(env, provider, edit.model, { ...edit, actor });
	return result && !("conflict" in result) ? result : null;
}
