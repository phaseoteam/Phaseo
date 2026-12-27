import type { InfrastructureReport } from "./infrastructure";

type Snapshot = { at: number; supabase: InfrastructureReport["supabase"]; seen: string[] };

export async function recordInfrastructure(ctx: DurableObjectState, report: InfrastructureReport,
	notify: (key: string, message: string, ttl: number) => Promise<boolean>) {
	await ctx.blockConcurrencyWhile(async () => {
		const prior = await ctx.storage.get<Snapshot>("infrastructure");
		if (prior && prior.at >= report.at) return;
		const send = async (key: string, message: string, ttl = 86400) => {
			if (!await notify("infra/" + key, message, ttl)) throw new Error("No alert delivery");
		};
		const { at, cloudflare, supabase } = report;
		if (!supabase) await send("membership-failure", "Supabase organisation membership monitoring failed. Check the access monitor workflow.", 3600);
		else if (JSON.stringify(prior?.supabase) !== JSON.stringify(supabase)) {
			const summary = supabase.map(m => m.ref + " " + m.role + (m.mfa ? " MFA enabled" : " MFA DISABLED")).join("\n");
			await send("members/" + at, (prior?.supabase ? "Supabase membership, role or MFA changed." : "Verify initial Supabase organisation access.") +
				" Review the current members in Supabase.\n" + summary);
		}
		if (!cloudflare || cloudflare.overflow) {
			await send("audit-failure", "Cloudflare audit coverage incomplete. Review the audit log and access monitor workflow.", 3600);
		}
		const events = cloudflare?.events ?? [];
		const fresh = events.filter(e => !prior?.seen.includes(e.ref));
		if (fresh.length) {
			const counts = [...new Set(fresh.map(e => e.kind))].map(kind => [kind, fresh.filter(e => e.kind === kind).length] as const)
				.filter(([, count]) => count).map(([kind, count]) => kind + " " + count);
			const latest = Math.max(...fresh.map(e => e.at));
			await send("events/" + at, "Cloudflare audit activity. " + counts.join(", ") +
				". Latest event " + new Date(latest).toISOString() + ". Review the account audit log.");
		}
		await ctx.storage.transaction(async tx => {
			await tx.put("infrastructure", {
				at, supabase: supabase ?? prior?.supabase ?? null,
				seen: cloudflare ? events.map(e => e.ref) : prior?.seen ?? [],
			});
			await tx.setAlarm(Date.now() + 7200000);
		});
	});
}
