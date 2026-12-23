import { z } from "zod";
import type { Env } from "@/env";
import { publishSchema } from "./provider-hub-pricing";

const instant = z.number().int().positive().safe();
export const scheduleSchema = z.union([
	z.object({ cancel: z.string().uuid() }).strict(),
	publishSchema.extend({ at: instant, until: instant.optional() }).strict(),
]);
export type Change = z.infer<typeof scheduleSchema>;
export type Scheduled = Exclude<Change, { cancel: string }> & {
	id: string;
	status: "scheduled" | "restoring" | "applied" | "pending" | "cancelled" | "failed" | "restoreFailed";
};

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
