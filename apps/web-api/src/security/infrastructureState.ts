import type { InfrastructureReport } from "./infrastructure";

const silence = 7200000;
const repeat = 21600000;
const prefix = "pending/";
type Pending = { message: string; ttl: number };
type Snapshot = { at: number; deadline: number; lastAudit?: number; supabase: InfrastructureReport["supabase"]; seen: string[] };

export async function recordInfrastructure(ctx: DurableObjectState, report: InfrastructureReport) {
	await ctx.storage.transaction(async tx => {
		const prior = await tx.get<Snapshot>("infrastructure");
		if (prior && prior.at >= report.at) return;
		const enqueue = async (key: string, message: string, ttl = 86400) => {
			await tx.put(prefix + key, { message, ttl });
		};
		const { at, cloudflare, supabase } = report;
		if (!supabase) await enqueue("membership-failure", "Supabase organisation membership monitoring failed. Check the access monitor workflow.", 3600);
		else if (JSON.stringify(prior?.supabase) !== JSON.stringify(supabase)) {
			const summary = supabase.map(m => m.ref + " " + m.role + (m.mfa ? " MFA enabled" : " MFA DISABLED")).join("\n");
			await enqueue("members/" + at, (prior?.supabase ? "Supabase membership, role or MFA changed." : "Verify initial Supabase organisation access.") +
				" Review the current members in Supabase.\n" + summary);
		}
		if (!cloudflare || cloudflare.overflow) {
			await enqueue("audit-failure", "Cloudflare audit coverage incomplete. Review the audit log and access monitor workflow.", 3600);
		}
		const complete = cloudflare && !cloudflare.overflow;
		if (complete && prior?.lastAudit && at - prior.lastAudit > 7200000) {
			await enqueue("gap/" + prior.lastAudit, "Cloudflare audit gap. Manually review account audit logs from " +
				new Date(prior.lastAudit).toISOString() + " through " + new Date(at - 7200000).toISOString() + ".");
		}
		const events = cloudflare?.events ?? [];
		const fresh = events.filter(e => !prior?.seen.includes(e.ref));
		if (fresh.length) {
			const counts = [...new Set(fresh.map(e => e.kind))].map(kind => [kind, fresh.filter(e => e.kind === kind).length] as const)
				.filter(([, count]) => count).map(([kind, count]) => kind + " " + count);
			const latest = Math.max(...fresh.map(e => e.at));
			await enqueue("events/" + at, "Cloudflare audit activity. " + counts.join(", ") +
				". Latest event " + new Date(latest).toISOString() + ". Review the account audit log.");
		}
		const deadline = Date.now() + silence;
		await tx.put("infrastructure", {
			at, deadline, lastAudit: complete ? at : prior?.lastAudit, supabase: supabase ?? prior?.supabase ?? null,
			seen: cloudflare ? events.map(e => e.ref) : prior?.seen ?? [],
		});
		await schedule(tx, deadline, 0);
	});
}

async function schedule(tx: DurableObjectTransaction, deadline: number, delay: number) {
	const pending = await tx.list({ prefix, limit: 1 });
	await tx.setAlarm(pending.size ? Math.min(deadline, Date.now() + delay) : deadline);
}

// The report and its pending messages commit together. A retry always uses the
// original key, even if a newer report has arrived or a change was reversed.
export async function dispatchInfrastructure(storage: DurableObjectStorage,
	notify: (key: string, message: string, ttl: number) => Promise<boolean>) {
	const batch = await storage.transaction(async tx => {
		const snapshot = await tx.get<Snapshot>("infrastructure");
		if (!snapshot) return;
		const now = Date.now();
		if (snapshot.deadline <= now) {
			await tx.put(prefix + "missing/" + snapshot.at + "/" + snapshot.deadline, {
				message: "Infrastructure monitor has stopped reporting. Check GitHub Actions and Web API availability.",
				ttl: 21600,
			});
			snapshot.deadline = now + repeat;
			await tx.put("infrastructure", snapshot);
		}
		const items = await tx.list<Pending>({ prefix, limit: 16 });
		await tx.setAlarm(items.size ? Math.min(snapshot.deadline, now + 60000) : snapshot.deadline);
		return items;
	});
	if (!batch?.size) return;
	const results = await Promise.allSettled([...batch].map(async ([key, item]) => {
		if (!await notify("infra/" + key.slice(prefix.length), item.message, item.ttl)) throw new Error("Unavailable");
		return key;
	}));
	await storage.transaction(async tx => {
		for (const result of results) {
			if (result.status === "fulfilled") await tx.delete(result.value);
		}
		const snapshot = await tx.get<Snapshot>("infrastructure");
		if (snapshot) await schedule(tx, snapshot.deadline, 60000);
	});
	if (results.some(result => result.status === "rejected")) console.error("security_infrastructure_enqueue_failed");
}
