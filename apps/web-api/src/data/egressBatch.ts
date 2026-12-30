import type { Env } from "@/env";
import type { Totals } from "./egressMeter";
import { writeEgress } from "./supabase";

/** Private binding only. Keep unflushed totals through isolate eviction. */
export class EgressBatch {
	constructor(private ctx: DurableObjectState, private env: Env) {
		ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS pending (
			route TEXT, target TEXT, method TEXT, calls INTEGER, bytes INTEGER,
			PRIMARY KEY (route, target, method)
		)`);
	}

	async fetch(request: Request) {
		const rows = await request.json<Totals[]>();
		const storage = this.ctx.storage;
		await this.ctx.blockConcurrencyWhile(async () => {
			if (await storage.getAlarm() === null) await storage.setAlarm(Date.now() + 60_000);
			storage.transactionSync(() => {
				for (const row of rows) {
					storage.sql.exec(`INSERT INTO pending VALUES (?, ?, ?, ?, ?)
						ON CONFLICT (route, target, method) DO UPDATE
						SET calls = calls + excluded.calls, bytes = bytes + excluded.bytes`,
						row.route, row.target, row.method, row.calls, row.bytes);
				}
			});
		});
		return new Response(null, { status: 204 });
	}

	async alarm() {
		// Claim before sending. An ambiguous network failure must not double-count
		// the additive RPC. As with the isolate meter, delivery is best effort.
		const { storage } = this.ctx;
		const batch = storage.transactionSync(() => {
			const rows = storage.sql.exec<Totals>("SELECT * FROM pending").toArray();
			storage.sql.exec("DELETE FROM pending");
			return rows;
		});
		for (let i = 0; i < batch.length; i += 1000) {
			await writeEgress(this.env, batch.slice(i, i + 1000));
		}
	}
}
