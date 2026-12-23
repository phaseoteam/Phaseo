import type { Env } from "@/env";
import type { Change, Scheduled } from "./provider-hub-price-schema";
export { scheduleSchema, type Change, type Scheduled } from "./provider-hub-price-schema";

export async function scheduleRequest(env: Env, slug: string, actor: string, change?: Change) {
	const ns = env.PROVIDER_SCHEDULES;
	if (!ns || env.PROVIDER_HUB_PUBLISH_ENABLED !== "true") throw Error("disabled");
	const response = await ns.get(ns.idFromName(slug)).fetch("https://schedule.internal/", {
		method: "POST",
		body: JSON.stringify({ slug, actor, change }),
	});
	if (response.status === 409) return null;
	if (!response.ok) throw Error("unavailable");
	return response.json<Scheduled[]>();
}
