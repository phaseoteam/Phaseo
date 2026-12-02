import type { WorkspaceRuntime } from "./workspaceRuntime";
import type { MissionCommand } from "../shared/missions";
import { nextMissionRun, onceLateness, requireNextRun, type Mission } from "../shared/missions";
import type { WorkspaceOverview } from "../shared/workspaceOverview";

export class MissionService {
	private timer?: ReturnType<typeof setInterval>;
	private closed = false;
	onChange: () => void = () => {};
	constructor(private readonly runtime: WorkspaceRuntime, private readonly clock = Date.now) {
		const now = this.clock();
		for (const mission of runtime.store.missions.list()) {
			if (mission.lastStatus === "running" && mission.lastTaskId) {
				const task = runtime.store.getTask(mission.lastTaskId);
				if (task.status === "idle") { task.status = "interrupted"; task.error = "Phaseo closed before this scheduled task began. Review before retrying."; runtime.store.saveTask(task); }
			}
			// A repeating run Phaseo was closed for is skipped; a one-off still runs if it is not too late (tick), else it is missed.
			if (mission.enabled && mission.nextRunAt && Date.parse(mission.nextRunAt) <= now) {
				if (mission.schedule.type !== "once") { mission.nextRunAt = nextMissionRun(mission.schedule, now); runtime.store.missions.put(mission); }
				else if (onceLateness(mission.schedule.runAt, now) === "missed") this.miss(mission, now);
			}
		}
		this.observe(runtime.store.getOverview());
		// The scheduled-task orchestration tools go through the same commands as the Missions page.
		runtime.missionCommand = this.bound;
	}
	private readonly bound = (command: MissionCommand) => this.command(command);
	start() { if (!this.closed && !this.timer) { this.timer = setInterval(() => this.tick(), 1000); this.timer.unref(); } }
	close() { this.closed = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; if (this.runtime.missionCommand === this.bound) this.runtime.missionCommand = undefined; }
	command(command: MissionCommand) {
		if (this.closed) throw new Error("The workspace is shutting down."); const store = this.runtime.store.missions; const now = this.clock();
		if (command.type === "save") { const template = this.runtime.store.getTask(command.templateTaskId); if (template.archived) throw new Error("Choose an active template task."); if (command.threadTaskId && this.runtime.store.getTask(command.threadTaskId).archived) throw new Error("Choose an active chat to post runs in."); store.save(command, now); }
		else if (command.type === "delete") store.delete(command.id);
		else if (command.type === "enable") { const mission = store.get(command.id); mission.nextRunAt = command.enabled ? requireNextRun(mission.schedule, now) : undefined; mission.enabled = command.enabled; mission.error = undefined; if (command.enabled) mission.missedAt = undefined; mission.updatedAt = new Date(now).toISOString(); store.put(mission); }
		else this.runtime.startMission(command.id, now);
		this.onChange(); return store.list();
	}
	observe(workspace: WorkspaceOverview) {
		if (this.closed) return; let changed = false;
		for (const mission of this.runtime.store.missions.list()) {
			if (!mission.lastTaskId) continue;
			const task = workspace.tasks.find(value => value.id === mission.lastTaskId);
			// A chat that runs posts in is also the person's: only the run admitted marks it running, not their own turns there.
			if (task && (task.status === "running" || task.status === "waiting") && mission.lastStatus !== "running" && !mission.threadTaskId) { mission.lastStatus = "running"; mission.error = undefined; this.runtime.store.missions.put(mission); changed = true; continue; }
			if (mission.lastStatus !== "running") continue;
			if (!task || !["completed", "failed", "interrupted", "limited"].includes(task.status)) continue;
			mission.lastStatus = task.status as "completed" | "failed" | "interrupted" | "limited"; mission.error = task.status === "completed" ? undefined : this.runtime.store.getTask(task.id).error; mission.updatedAt = new Date(this.clock()).toISOString();
			if (task.status !== "completed") { mission.enabled = false; mission.nextRunAt = undefined; }
			this.runtime.store.missions.put(mission); changed = true;
		}
		if (changed) this.onChange();
	}
	/** Gives up a one-off whose time passed too long ago: it turns off, and the page says it was missed. */
	private miss(mission: Mission, now: number) { mission.enabled = false; mission.nextRunAt = undefined; mission.missedAt = new Date(now).toISOString(); mission.updatedAt = mission.missedAt; this.runtime.store.missions.put(mission); }
	tick() {
		if (this.closed) return;
		try {
			const workspace = this.runtime.store.getOverview(); this.observe(workspace); const now = this.clock();
			for (const mission of this.runtime.store.missions.list()) {
				if (!mission.enabled || !mission.nextRunAt || Date.parse(mission.nextRunAt) > now) continue;
				const busy = mission.lastStatus === "running" || workspace.tasks.some(task => (task.missionId === mission.id || task.id === mission.threadTaskId) && (task.status === "running" || task.status === "waiting"));
				// A one-off waits out a busy chat or a sleeping computer until it is too late, then is missed.
				if (mission.schedule.type === "once") {
					if (onceLateness(mission.schedule.runAt, now) === "missed") { this.miss(mission, now); this.onChange(); continue; }
					if (busy) continue;
				}
				else if (busy || now - Date.parse(mission.nextRunAt) > 60000) { mission.nextRunAt = nextMissionRun(mission.schedule, now); this.runtime.store.missions.put(mission); this.onChange(); continue; }
				try { this.runtime.startMission(mission.id, now); }
				catch (error) { const current = this.runtime.store.missions.get(mission.id); current.enabled = false; current.nextRunAt = undefined; current.lastStatus = "failed"; current.error = error instanceof Error ? error.message : "The scheduled task could not start."; this.runtime.store.missions.put(current); }
				this.onChange();
			}
		} catch { /* A scheduler failure must never cause untracked replay or interrupt other tasks. */ }
	}
}
