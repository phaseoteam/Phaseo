// A deployment is an operator-verified upstream alias for the *same* model,
// adapter, region, data policy, token accounting and public standard offer.
export type DeploymentPair = { provider: string; model: string; control: string; challenger: string; revision: string };
export function registeredPair(raw: string | undefined, provider: string, model: string): DeploymentPair | null {
	if (!raw) return null;
	try {
		const entries: DeploymentPair[] = JSON.parse(raw);
		const matches = entries.filter(p => p.provider === provider && p.model === model);
		const pair = matches[0];
		if (matches.length !== 1 || pair.control === pair.challenger || pair.revision.length > 24 ||
			![pair.control, pair.challenger, pair.revision].every(s => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/.test(s) && !s.includes(".."))) return null;
		return { provider, model, control: pair.control, challenger: pair.challenger, revision: pair.revision };
	} catch { return null; }
}

type Arm = "A" | "B";
type Status = "running" | "stopped" | "promoted" | "safety" | "repriced" | "expired" | "reconfigured";
type Summary = ReturnType<DeploymentExperiment["stats"]>;
type Run = {
	summary?: { a: Summary; b: Summary };
	id: string; pair: string; pct: number; status: Status; started: number; revision: string; price: string | null;
};
export type ExperimentCommand =
	| { action: "read" }
	| { action: "start" | "stop" | "promote"; revision: string; pct?: number; actor: string }
	| { action: "reprice"; actor: string }
	| { action: "assign"; pair: string; stream: boolean; price: string; session: string; pinned: boolean; request: string }
	| { action: "record"; request: string; run: string; ok: boolean | null; ttft?: number | null; limited: boolean; ms: number; tokens: number };

// One outcome per independently assigned session, so a long conversation
// cannot dominate the success comparison. Newcombe interval from Wilson bounds.
function successInterval(a: { first: number; wins: number }, b: { first: number; wins: number }) {
	if (a.first < 100 || b.first < 100) return null;
	function bounds({ first: n, wins }: typeof a) {
		const z = 1.96, p = wins / n;
		const centre = (p + z * z / (2 * n)) / (1 + z * z / n);
		const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n);
		return { p, lower: centre - half, upper: centre + half };
	}
	const l = bounds(a), r = bounds(b);
	const delta = r.p - l.p;
	return {
		low: delta - Math.hypot(r.p - r.lower, l.upper - l.p),
		high: delta + Math.hypot(r.upper - r.p, l.p - l.lower),
	};
}

const DAY = 86_400_000;
const live = (run: Run) => run.status === "running" || run.status === "promoted";

// All operations are synchronous inside a transaction in one SQLite object per
// offer. Request and session identifiers are scoped digests, never customer data.
export class DeploymentExperiment {
	constructor(private sql: SqlStorage) {
		sql.exec("CREATE TABLE IF NOT EXISTS runs (seq INTEGER PRIMARY KEY, state TEXT NOT NULL)");
		sql.exec("CREATE TABLE IF NOT EXISTS audit (at INTEGER, actor TEXT, action TEXT, run TEXT)");
		sql.exec("CREATE TABLE IF NOT EXISTS samples (request TEXT PRIMARY KEY, session TEXT, arm TEXT, ok INTEGER, limited INTEGER, ms INTEGER, tokens INTEGER, stream INTEGER DEFAULT 0, cancelled INTEGER DEFAULT 0, ttft INTEGER)");
		// Preserve assignments in objects created by the original buffered pilot.
		const columns = sql.exec<{ name: string }>("PRAGMA table_info(samples)").toArray();
		if (!columns.some(col => col.name === "stream")) sql.exec("ALTER TABLE samples ADD COLUMN stream INTEGER DEFAULT 0");
		if (!columns.some(col => col.name === "cancelled")) sql.exec("ALTER TABLE samples ADD COLUMN cancelled INTEGER DEFAULT 0");
		if (!columns.some(col => col.name === "ttft")) sql.exec("ALTER TABLE samples ADD COLUMN ttft INTEGER");
		sql.exec("CREATE INDEX IF NOT EXISTS sessions ON samples(session)");
		sql.exec("CREATE INDEX IF NOT EXISTS outcomes ON samples(arm) WHERE ok IS NOT NULL");
	}

	stats(arm: Arm) {
		const totals = this.sql.exec<{ sessions: number; streams: number; timed: number; cancelled: number; assigned: number; completed: number; successes: number; limited: number; speed: number | null }>(
			`SELECT count(DISTINCT session) sessions, count(*) assigned, count(ok) completed, coalesce(sum(ok),0) successes,
			 coalesce(sum(stream),0) streams, count(ttft) timed, coalesce(sum(cancelled),0) cancelled,
			 coalesce(sum(limited),0) limited, 1000.0 * sum(tokens * ok) / nullif(sum(ms * ok),0) speed FROM samples WHERE arm=?`, arm).one();
		const p95 = totals.successes ? this.sql.exec<{ ms: number }>(
			"SELECT ms FROM samples WHERE arm=? AND ok=1 ORDER BY ms LIMIT 1 OFFSET ?", arm, Math.ceil(totals.successes * .95) - 1).one().ms : null;
		const ttft = totals.timed ? this.sql.exec<{ median: number }>(
			"SELECT avg(ttft) median FROM (SELECT ttft FROM samples WHERE arm=? AND ttft IS NOT NULL ORDER BY ttft LIMIT ? OFFSET ?)",
			arm, totals.timed % 2 ? 1 : 2, Math.floor((totals.timed - 1) / 2)).one().median : null;
		const sessions = this.sql.exec<{ first: number; wins: number }>(
			"SELECT count(ok) AS first, coalesce(sum(ok),0) AS wins FROM samples WHERE rowid IN (SELECT min(rowid) FROM samples WHERE arm=? GROUP BY session)", arm).one();
		return { ...totals, ...sessions, p95, ttft };
	}

	// Called by the retention alarm. Keep the final report without the digests.
	archive(now = Date.now()) {
		const latest = this.sql.exec<{ seq: number; state: string }>("SELECT seq,state FROM runs ORDER BY seq DESC LIMIT 1").toArray()[0];
		if (!latest) return;
		const run: Run = JSON.parse(latest.state);
		if (run.summary || now - run.started < 14 * DAY) return;
		if (run.status === "running") {
			run.status = "expired";
			run.revision = crypto.randomUUID();
			this.sql.exec("INSERT INTO audit VALUES (?,?,?,?)", now, "gateway", "expired", run.id);
		}
		run.summary = { a: this.stats("A"), b: this.stats("B") };
		this.sql.exec("UPDATE runs SET state=? WHERE seq=?", JSON.stringify(run), latest.seq);
		this.sql.exec("DELETE FROM samples");
	}

	handle(pair: DeploymentPair, cmd: ExperimentCommand, now = Date.now()) {
		const descriptor = JSON.stringify(pair);
		const previous = this.sql.exec<{ seq: number; state: string }>("SELECT seq,state FROM runs ORDER BY seq DESC LIMIT 1").toArray()[0];
		let run: Run | null = previous ? JSON.parse(previous.state) : null;
		let seq = previous?.seq ?? 0;
		const save = (state: Run, status: Status, actor = "gateway") => {
			state.status = status;
			state.revision = crypto.randomUUID();
			this.sql.exec("INSERT OR REPLACE INTO runs(seq,state) VALUES (?,?)", seq, JSON.stringify(state));
			this.sql.exec("INSERT INTO audit VALUES (?,?,?,?)", now, actor, status, state.id);
		};
		if (run && live(run)) {
			if (run.pair !== descriptor) save(run, "reconfigured");
			else if (run.status === "running" && now - run.started >= 7 * DAY) save(run, "expired");
		}
		if (cmd.action === "assign") {
			if (!run || !live(run) || cmd.pair !== descriptor) return null;
			if (run.price && cmd.price !== run.price) {
				save(run, "repriced");
				return null;
			}
			if (run.status === "promoted") return { arm: "B", run: run.id };
			const prior = this.sql.exec<{ arm: Arm }>("SELECT arm FROM samples WHERE session=? LIMIT 1", cmd.session).toArray()[0];
			if (cmd.pinned && !prior) return null;
			if (!run.price) {
				run.price = cmd.price;
				this.sql.exec("UPDATE runs SET state=? WHERE seq=?", JSON.stringify(run), seq);
			}
			// A fresh random assignment per session. Persist before dispatch, including failures.
			const arm = prior?.arm ?? (Math.random() * 100 < run.pct ? "B" : "A");
			this.sql.exec("INSERT OR IGNORE INTO samples(request,session,arm,stream) VALUES (?,?,?,?)", cmd.request, cmd.session, arm, Number(cmd.stream === true));
			return { arm, run: run.id };
		}
		if (cmd.action === "record") {
			if (!run || run.id !== cmd.run || run.status !== "running") return null;
			const updated = this.sql.exec<{ arm: Arm }>(
				// A cancelled request reported back but has no provider outcome.
				"UPDATE samples SET ok=?,limited=?,ms=?,tokens=?,cancelled=?,ttft=CASE WHEN stream=1 THEN ? END WHERE request=? AND ok IS NULL AND cancelled=0 RETURNING arm",
				cmd.ok === null ? null : Number(cmd.ok), Number(cmd.limited), Math.round(cmd.ms), cmd.tokens,
				Number(cmd.ok === null), cmd.ok ? cmd.ttft ?? null : null, cmd.request).toArray()[0];
			if (updated?.arm === "B" && cmd.ok === false) {
				const { failures } = this.sql.exec<{ failures: number }>(
					"SELECT count(*)-sum(ok) failures FROM (SELECT ok FROM samples WHERE arm='B' AND ok IS NOT NULL ORDER BY rowid DESC LIMIT 20)").one();
				if (failures >= 5) save(run, "safety");
			}
			return null;
		}
		if (cmd.action === "reprice") {
			if (run && live(run)) save(run, "repriced", cmd.actor);
			return null;
		}
		const revision = () => pair.revision + ":" + (run?.revision ?? "new");
		if (cmd.action !== "read") {
			if (cmd.revision !== revision()) return { conflict: true };
			if (cmd.action === "start") {
				if ((run && live(run)) || !cmd.pct || ![1, 5, 10, 25, 50].includes(cmd.pct)) return { conflict: true };
				seq++;
				this.sql.exec("DELETE FROM samples");
				run = { id: crypto.randomUUID(), started: now, pct: cmd.pct, pair: descriptor, price: null, revision: "", status: "running" };
				save(run, "running", cmd.actor);
			} else {
				if (!run || !live(run)) return { conflict: true };
				if (cmd.action === "promote") {
					if (run.status !== "running" || !this.canPromote(run.pct)) return { conflict: true };
					save(run, "promoted", cmd.actor);
				} else save(run, "stopped", cmd.actor);
			}
		}
		const { a, b } = run?.summary ?? { a: this.stats("A"), b: this.stats("B") };
		const samePair = run?.pair === descriptor;
		return { control: pair.control, challenger: pair.challenger, revision: revision(),
			status: run && !samePair ? "reconfigured" : run?.status ?? "ready",
			started: samePair ? run.started : null, pct: samePair ? run.pct : null,
			a, b, interval: samePair && this.balanced(run.pct, a.sessions, b.sessions) ? successInterval(a, b) : null,
			canPromote: run?.status === "running" && this.canPromote(run.pct, a, b) };
	}

	private balanced(pct: number, a: number, b: number) {
		const n = a + b, p = pct / 100;
		return Math.abs(b - n * p) <= 3.29 * Math.sqrt(n * p * (1 - p));
	}

	private canPromote(pct: number, a = this.stats("A"), b = this.stats("B")) {
		return this.balanced(pct, a.sessions, b.sessions) && [a, b].every(row => row.first >= 100 && row.completed + row.cancelled >= .99 * row.assigned && row.successes > 0)
			&& b.wins / b.first >= a.wins / a.first - .01
			&& b.successes / b.completed >= a.successes / a.completed - .01
			&& b.p95! <= a.p95! * 1.1;
	}
}
