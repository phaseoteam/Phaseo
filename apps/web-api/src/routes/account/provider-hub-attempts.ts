import type { getDataClient } from "@/data/supabase";
import type { TierAttemptCounts } from "./provider-hub-report";

export async function recentAttempts(
	client: ReturnType<typeof getDataClient>,
	slug: string,
	model: string,
	now: number,
): Promise<TierAttemptCounts[]> {
	const { data, error } = await client.rpc("get_v2_provider_hub_recent_attempts", {
		p_provider_slug: slug,
		p_model_slug: model,
		p_as_of: new Date(now).toISOString(),
	});
	return error || !Array.isArray(data) ? [] : data;
}
