import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";
import { providerAccess, catalogEditsBlocked, readProviderCatalog } from "./settings-provider-catalog";
import { publishPrices } from "./provider-hub-pricing";
import type { Change, Scheduled } from "./provider-hub-schedule";

type Job = Scheduled & { actor: string; slug: string };
const active = (job: Job) => job.status === "scheduled" || job.status === "restoring";

// Catalog versions are provider-wide. Allow one outstanding change per provider,
// including a promotion's restoration. Keep a bounded history without caller tokens.
export class ProviderPriceSchedule {
	constructor(
		private ctx: DurableObjectState,
		private env: Env,
	) {}

	private async save(jobs: Job[]) {
		const next = jobs.find(active);
		await this.ctx.storage.transaction(async (tx) => {
			await tx.put("jobs", jobs);
			if (next) await tx.setAlarm(next.at);
			else await tx.deleteAlarm();
		});
	}

	async fetch(request: Request) {
		const { slug, actor, change } = await request.json<{ slug: string; actor: string; change?: Change }>();
		if (this.env.PROVIDER_HUB_PUBLISH_ENABLED !== "true") return new Response(null, { status: 403 });
		return this.ctx.blockConcurrencyWhile(async () => {
			const jobs = (await this.ctx.storage.get<Job[]>("jobs")) ?? [];
			const conflict = () => new Response(null, { status: 409 });
			if (change) {
				if ("restore" in change) {
					const job = jobs.find((j) => j.id === change.restore && j.status === "restoring");
					if (!job) return conflict();
					// Only the stored baseline may be restored. Keep the alarm on a rejected early attempt.
					try {
						const { result } = await this.publish(job, actor);
						job.status = result;
						job.at = Date.now();
					} catch {
						return conflict();
					}
				} else if ("cancel" in change) {
					const job = jobs.find((j) => j.id === change.cancel && j.status === "scheduled");
					if (!job) return conflict();
					job.status = "cancelled";
				} else {
					const now = Date.now();
					if (
						jobs.some(active) ||
						change.at <= now ||
						(change.until != null && change.until <= change.at) ||
						(change.until ?? change.at) > now + 366 * 86400000
					)
						return conflict();
					jobs.unshift({ ...change, slug, actor, id: crypto.randomUUID(), status: "scheduled" });
					jobs.splice(20);
				}
				await this.save(jobs);
			}
			return Response.json(jobs.map(({ actor, slug, ...row }) => row));
		});
	}

	private async publish(job: Job, actor = job.actor) {
		const { slug } = job;
		const client = getDataClient(this.env);
		const access = await providerAccess(client, this.env, { scheduledActor: actor }, slug);
		if (
			!access ||
			(!access.isAdmin && access.linkStatus !== "active") ||
			(await catalogEditsBlocked(client, slug, access, actor))
		)
			throw Error("forbidden");
		const catalog = await readProviderCatalog(client, slug, access.isAdmin);
		if (!catalog || catalog.source.catalog_version !== job.version) throw Error("conflict");
		const result = await publishPrices(this.env, this.ctx, slug, actor, access.isAdmin, catalog, job);
		if (result === "invalid" || result === "conflict") throw Error(result);
		return { result, client, access, slug } as const;
	}

	async alarm() {
		await this.ctx.blockConcurrencyWhile(async () => {
			const jobs = (await this.ctx.storage.get<Job[]>("jobs")) ?? [];
			const job = jobs.find(active);
			if (!job) return;
			if (job.at > Date.now()) return this.save(jobs);
			const restoring = job.status === "restoring";
			try {
				if (this.env.PROVIDER_HUB_PUBLISH_ENABLED !== "true" || (!restoring && job.until && Date.now() >= job.until))
					throw Error("expired");
				const { result, client, access, slug } = await this.publish(job);
				if (!restoring && job.until) {
					job.status = "restoring";
					const updated = await readProviderCatalog(client, slug, access.isAdmin);
					if (!updated || updated.source.catalog_version === job.version) throw Error("version");
					Object.assign(job, {
						version: updated.source.catalog_version,
						at: job.until,
						before: job.after,
						after: job.before,
					});
				} else job.status = result;
			} catch {
				job.status = job.status === "restoring" ? "restoreFailed" : "failed";
			}
			await this.save(jobs);
		});
	}
}
