import { z } from "zod";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { alertsConfigured, fingerprint, queueAlert } from "./alerts";

const sessions = z.array(z.object({
	id: z.string(),
	created_at: z.string(),
	country: z.string().nullable(),
}));

async function checkCountries(env: Env, client: ReturnType<typeof getDataClient>, userId: string, at: number) {
	const { data, error } = await client.rpc("list_user_sessions", { p_user_id: userId });
	if (error) throw new Error("Sessions unavailable");
	const history = sessions.parse(data).filter(s => s.country && /^[A-Z]{2}$/.test(s.country) && s.country !== "XX")
		.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
	const known = new Set<string | null>();
	for (const session of history) {
		const age = at - Date.parse(session.created_at);
		if (age >= 0 && age < 3600000 && known.size && !known.has(session.country)) {
			const ref = (await fingerprint(userId)).slice(0, 16);
			await queueAlert(env, "country/" + session.id,
				"Recent admin session from a country absent from older active sessions. Account reference " + ref +
				". Review Supabase Auth sessions and check for travel or VPN use.", 86400);
		}
		known.add(session.country);
	}
}

export async function monitorAdmins(event: ScheduledController, env: Env) {
	const at = event.scheduledTime;
	const ns = env.SECURITY_ALERTS;
	if (!ns || !alertsConfigured(env) || new Date(at).getUTCMinutes() % 5 !== 0) return;
	try {
		const client = getDataClient(env);
		const { data, error, count } = await client.from("users").select("user_id", { count: "exact" }).eq("role", "admin").limit(21);
		if (error || !data || count !== data.length || count > 20) throw new Error("Incomplete roster");
		const refs = await Promise.all(data.map(async row => (await fingerprint(row.user_id)).slice(0, 16)));
		const result = await ns.get(ns.idFromName("platform-admin-roster")).fetch("https://security.internal/roster", {
			method: "POST", body: JSON.stringify({ at, refs: refs.sort() }),
		});
		if (!result.ok) throw new Error("Roster unavailable");
		const checks = await Promise.allSettled(data.map(row => checkCountries(env, client, row.user_id, at)));
		if (checks.some(check => check.status === "rejected")) throw new Error("Session check failed");
	} catch {
		console.error("security_admin_monitor_failed");
		try {
			await queueAlert(env, "admin-monitor-failed", "Admin access monitoring incomplete. Check roster size, Supabase and Worker logs.", 3600);
		} catch {
			console.error("security_admin_monitor_alert_failed");
		}
	}
}
