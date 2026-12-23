import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi, afterEach } from "vitest";
import { DeploymentExperiment, registeredPair, type ExperimentCommand } from "./provider-experiments";

const pair = { provider: "compute", model: "lab/atlas", control: "atlas-a", challenger: "atlas-b", revision: "v1" };
function controller(db = new DatabaseSync(":memory:")) {
	const sql = { exec(query: string, ...args: string[]) {
		const rows = db.prepare(query).all(...args);
		return { toArray: () => rows, one: () => rows[0] };
	} };
	const experiment = new DeploymentExperiment(sql as unknown as SqlStorage);
	return Object.assign((command: ExperimentCommand, now = 100, config = pair) => experiment.handle(config, command, now) as any, { experiment, db });
}
const start = { action: "start", revision: "v1:new", pct: 10, actor: "owner" } as const;
const assign = { action: "assign", stream: false, pair: JSON.stringify(pair), session: "s1", request: "r1", price: "v1", pinned: false } as const;
const read = { action: "read" } as const;

describe("provider experiment controller", () => {
	afterEach(() => vi.restoreAllMocks());
	it("only admits unambiguous operator-registered pairs", () => {
		expect(registeredPair(JSON.stringify([pair]), "compute", "lab/atlas")).toEqual(pair);
		for (const value of [[pair, pair], [{ ...pair, challenger: "https://untrusted" }], [{ ...pair, provider: "other" }]]) {
			expect(registeredPair(JSON.stringify(value), "compute", "lab/atlas")).toBeNull();
		}
	});
	it("serializes launch, keeps conversations together, ignores existing pins and rolls back", () => {
		const send = controller();
		const current = send(start);
		expect(send(start)).toEqual({ conflict: true });
		expect(send({ ...assign, pinned: true })).toBeNull();
		vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValue(.9);
		expect(send(assign).arm).toBe("B");
		expect(send({ ...assign, pinned: true, request: "r2" }).arm).toBe("B");
		expect(send({ ...assign, session: "s2", request: "r3" }).arm).toBe("A");
		expect(send(read).b).toMatchObject({ sessions: 1, assigned: 2 });
		expect(send({ action: "promote", actor: "a", revision: current.revision })).toEqual({ conflict: true });
		expect(send({ action: "stop", actor: "a", revision: current.revision }).status).toBe("stopped");
		expect(send(assign)).toBeNull();
	});
	it("rejects stale launches and assignments when operators change the verified pair", () => {
		const send = controller();
		const next = { ...pair, revision: "v2", challenger: "atlas-c" };
		expect(send(start, 100, next)).toEqual({ conflict: true });
		send(start);
		expect(send({ ...assign, pair: JSON.stringify(next) })).toBeNull();
		expect(send(read, 101, next)).toMatchObject({ status: "reconfigured", started: null });
		expect(send(assign)).toBeNull();
	});
	it("expires idle runs and preserves only summary counts after retention", () => {
		const send = controller();
		send(start);
		send(assign);
		expect(send(assign, 100 + 7 * 86400000)).toBeNull();
		const report = send(read);
		expect(report.status).toBe("expired");
		send.experiment.archive(100 + 14 * 86400000);
		expect(send.db.prepare("SELECT * FROM samples").all()).toEqual([]);
		expect(send(read)).toEqual(report);
	});
	it("blocks promotion on a large allocation imbalance even with perfect results", () => {
		const send = controller();
		const { revision } = send({ ...start, pct: 50 });
		const random = vi.spyOn(Math, "random");
		for (let i = 0; i < 300; i++) {
			random.mockReturnValue(i < 100 ? 0 : .8);
			const request = String(i);
			const { run } = send({ ...assign, request, session: request });
			send({ action: "record", request, run, ok: true, limited: false, ms: 500, tokens: 50 });
		}
		expect(send(read)).toMatchObject({ canPromote: false, interval: null });
		expect(send({ action: "promote", actor: "owner", revision })).toEqual({ conflict: true });
	});
	it("stops on any price revision and never reactivates on rollback", () => {
		const send = controller();
		send(start);
		send(assign);
		expect(send({ ...assign, price: "v2" })).toBeNull();
		expect(send(read).status).toBe("repriced");
		expect(send(assign)).toBeNull();
	});
	it("keeps earlier buffered assignments when adding streaming metrics", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("CREATE TABLE samples (request TEXT PRIMARY KEY, session TEXT, arm TEXT, ok INTEGER, limited INTEGER, ms INTEGER, tokens INTEGER)");
		db.exec("INSERT INTO samples VALUES ('req','session','A',1,0,1000,40)");
		const send = controller(db);
		expect(send(read).a).toMatchObject({ completed: 1, streams: 0, ttft: null, cancelled: 0 });
	});
	it("keeps streaming and buffered turns together and separates cancellations from failures and TTFT", () => {
		const send = controller();
		send(start);
		vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValue(.9);
		const { run } = send(assign);
		for (let i = 0; i < 8; i++) {
			const request = "stream-" + i;
			expect(send({ ...assign, stream: true, request, pinned: true }).arm).toBe("B");
			const outcome = { action: "record", request, run, ms: 500, limited: false, tokens: 10, ttft: i * 10 } as const;
			send({ ...outcome, ok: i < 5 ? null : true });
			send({ ...outcome, ok: false });
		}
		expect(send(read)).toMatchObject({ status: "running", b: { assigned: 9, sessions: 1, streams: 8,
			cancelled: 5, completed: 3, successes: 3, ttft: 60, speed: 20 } });
	});
	it("counts outcomes once and automatically stops after five B failures", () => {
		const send = controller();
		send(start);
		vi.spyOn(Math, "random").mockReturnValue(0);
		for (let i = 0; i < 5; i++) {
			const request = String(i);
			const { run } = send({ ...assign, request });
			const record = { action: "record", run, request, ok: false, limited: true, ms: 20, tokens: 0 } as const;
			send(record);
			send(record);
		}
		expect(send(read)).toMatchObject({ status: "safety", b: { completed: 5, limited: 5 } });
		expect(send(assign)).toBeNull();
	});
	it("allows manual promotion after comparable evidence and honours the kill switch", () => {
		const send = controller();
		const { revision } = send({ ...start, pct: 50 });
		const random = vi.spyOn(Math, "random");
		for (let i = 0; i < 200; i++) {
			random.mockReturnValue(i % 2 ? 0 : .8);
			const request = String(i);
			const { run } = send({ ...assign, request, session: request });
			send({ action: "record", request, run, ok: true, limited: false, ms: 500, tokens: 50 });
		}
		expect(send(read)).toMatchObject({ canPromote: true, b: { p95: 500, speed: 100 } });
		expect(send(read).interval.low).toBeCloseTo(-.037, 3);
		expect(send(read).interval.high).toBeCloseTo(.037, 3);
		const promoted = send({ action: "promote", actor: "owner", revision });
		expect(promoted.status).toBe("promoted");
		expect(send(assign).arm).toBe("B");
		send({ action: "stop", revision: promoted.revision, actor: "owner" });
		expect(send(assign)).toBeNull();
	});
});
