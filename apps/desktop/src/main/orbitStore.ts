import type { DatabaseSync } from "node:sqlite";
import type { Orbit } from "../shared/orbits";

/** Orbits, one JSON row each, beside the chats in the workspace database. */
export class OrbitStore {
	constructor(private readonly db: DatabaseSync) {
		db.exec("CREATE TABLE IF NOT EXISTS orbits (id TEXT PRIMARY KEY, home_task_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL)");
	}
	list(): Orbit[] {
		return this.db.prepare("SELECT data FROM orbits").all().map(row => JSON.parse(row.data as string) as Orbit).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	}
	get(id: string): Orbit {
		const row = this.db.prepare("SELECT data FROM orbits WHERE id=?").get(id);
		if (!row) throw new Error("This Orbit no longer exists.");
		return JSON.parse(row.data as string) as Orbit;
	}
	/** The Orbit whose home chat this is, if any. */
	forTask(taskId: string): Orbit | undefined {
		const row = this.db.prepare("SELECT data FROM orbits WHERE home_task_id=?").get(taskId);
		return row ? JSON.parse(row.data as string) as Orbit : undefined;
	}
	put(orbit: Orbit) {
		this.db.prepare("INSERT INTO orbits (id, home_task_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET home_task_id=excluded.home_task_id, data=excluded.data").run(orbit.id, orbit.homeTaskId, JSON.stringify(orbit));
	}
	/** Reads, changes and writes one Orbit in a single transaction, so tool calls and the person's edits never overwrite each other. */
	update<T>(id: string, change: (orbit: Orbit) => T): { orbit: Orbit; result: T } {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const orbit = this.get(id), result = change(orbit);
			orbit.updatedAt = new Date().toISOString(); this.put(orbit);
			this.db.exec("COMMIT");
			return { orbit, result };
		} catch (error) { this.db.exec("ROLLBACK"); throw error; }
	}
}
