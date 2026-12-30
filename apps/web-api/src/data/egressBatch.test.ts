import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { EgressBatch } from "./egressBatch";
import { writeEgress } from "./supabase";

vi.mock("./supabase", () => ({ writeEgress: vi.fn() }));

it("merges isolates by route, target and method and drains each row once", async () => {
	const db = new DatabaseSync(":memory:");
	let alarm: number | null = null;
	const ctx = {
		blockConcurrencyWhile: (fn: () => unknown) => fn(),
		storage: {
			transactionSync: (fn: () => unknown) => fn(),
			getAlarm: () => alarm,
			setAlarm: vi.fn((at: number) => { alarm = at; }),
			sql: { exec(query: string, ...args: string[]) {
				const stmt = db.prepare(query);
				if (query.startsWith("SELECT")) return { toArray: () => stmt.all() };
				stmt.run(...args);
			} },
		},
	};
	const env = { ENV: "development" as const };
	const meter = new EgressBatch(ctx as unknown as DurableObjectState, env);
	const row = { route: "models", target: "models", method: "GET", calls: 2, bytes: 4 };
	const send = (rows: typeof row[]) => meter.fetch(new Request("https://meter.internal/batch", { method: "POST", body: JSON.stringify(rows) }));
	await send([row]);
	await send([row, { ...row, method: "POST" }]);
	expect(ctx.storage.setAlarm).toHaveBeenCalledTimes(1);
	await meter.alarm();
	await meter.alarm();
	expect(writeEgress).toHaveBeenCalledTimes(1);
	expect(writeEgress).toHaveBeenCalledWith(env, expect.arrayContaining([{ ...row, calls: 4, bytes: 8 }, { ...row, method: "POST" }]));
	db.close();
});
