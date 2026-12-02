/** `once` runs a single time at `runAt`, an ISO time in UTC chosen as a local date and time (localDateTime). */
export type MissionSchedule = { type: "interval"; minutes: number } | { type: "daily"; time: string; weekdays: number[] } | { type: "once"; runAt: string };
/** threadTaskId: each run is posted into that chat instead of starting a new one like templateTaskId. missedAt: when a one-off was given up because its time passed longer ago than onceCatchUpMs while Phaseo was closed; saving or turning it on again clears it. */
export type Mission = { id: string; title: string; prompt: string; templateTaskId: string; threadTaskId?: string; schedule: MissionSchedule; enabled: boolean; createdAt: string; updatedAt: string; nextRunAt?: string; lastRunAt?: string; lastTaskId?: string; lastStatus: "never" | "running" | "completed" | "failed" | "interrupted" | "limited"; runCount: number; error?: string; missedAt?: string };
/** In save, threadTaskId null stops posting runs into a chat; omitted keeps the current choice. */
export type MissionCommand = { type: "save"; id?: string; title: string; prompt: string; templateTaskId: string; threadTaskId?: string | null; schedule: MissionSchedule } | { type: "enable"; id: string; enabled: boolean } | { type: "delete" | "run"; id: string };

/**
 * How late a one-off run may still start. Repeating runs skip a time Phaseo missed (closed or asleep), since another comes;
 * a one-off has no other, so it runs when Phaseo is next open within this window, and is marked missed after it.
 */
export const onceCatchUpMs = 12 * 3_600_000;
export const oncePastError = "The run time has passed. Pick a time in the future.";

export function validateMissionCommand(value: unknown): MissionCommand {
	if (!value || typeof value !== "object") throw new Error("Invalid scheduled task request.");
	const input = value as Record<string, unknown>;
	const text = (key: string, max: number) => { if (typeof input[key] !== "string" || !input[key].trim() || input[key].length > max) throw new Error(`Invalid scheduled task ${key}.`); return input[key] as string; };
	if (input.type === "save") {
		const title = text("title", 200); const prompt = text("prompt", 100000); const templateTaskId = text("templateTaskId", 1000); const schedule = validateSchedule(input.schedule);
		const threadTaskId = input.threadTaskId === undefined || input.threadTaskId === null ? input.threadTaskId : text("threadTaskId", 1000);
		return { type: "save", ...(input.id === undefined ? {} : { id: text("id", 1000) }), title, prompt, templateTaskId, ...(threadTaskId !== undefined ? { threadTaskId } : {}), schedule };
	}
	if (input.type === "enable") { const id = text("id", 1000); if (typeof input.enabled !== "boolean") throw new Error("Invalid scheduled task enabled state."); return { type: "enable", id, enabled: input.enabled }; }
	if (input.type === "delete" || input.type === "run") return { type: input.type, id: text("id", 1000) };
	throw new Error("Unknown scheduled task request.");
}

const isoWithOffset = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
/** An ISO date and time with Z or an offset, on a day that exists (Date.parse rolls 30 February into March), between 2000 and 9999. */
export function validRunAt(value: unknown): value is string {
	const match = typeof value === "string" && value.length <= 40 ? isoWithOffset.exec(value) : null;
	if (!match) return false;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
	return year >= 2000 && days !== undefined && day >= 1 && day <= days && Number.isFinite(Date.parse(value as string));
}
export function validateSchedule(value: unknown): MissionSchedule {
	if (!value || typeof value !== "object") throw new Error("Choose when the scheduled task runs."); const schedule = value as Record<string, unknown>;
	if (schedule.type === "interval" && Number.isInteger(schedule.minutes) && Number(schedule.minutes) >= 1 && Number(schedule.minutes) <= 10080) return { type: "interval", minutes: schedule.minutes as number };
	if (schedule.type === "daily" && typeof schedule.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) && Array.isArray(schedule.weekdays) && schedule.weekdays.length <= 7 && schedule.weekdays.every(value => Number.isInteger(value) && value >= 0 && value <= 6)) return { type: "daily", time: schedule.time, weekdays: [...new Set(schedule.weekdays as number[])].sort() };
	if (schedule.type === "once") {
		if (!validRunAt(schedule.runAt)) throw new Error("Choose a valid date and time to run once.");
		return { type: "once", runAt: new Date(schedule.runAt).toISOString() };
	}
	throw new Error("Choose an interval of 1–10080 minutes, a valid local time and weekdays, or a date and time to run once.");
}
/** The next run after `after`. A one-off has one only while its time is still ahead; enabling or saving an enabled one with a past time is refused. */
export function nextMissionRun(schedule: MissionSchedule, after: number): string | undefined {
	if (schedule.type === "once") return Date.parse(schedule.runAt) > after ? schedule.runAt : undefined;
	if (schedule.type === "interval") return new Date(after + schedule.minutes * 60000).toISOString();
	const [hour, minute] = schedule.time.split(":").map(Number);
	for (let day = 0; day <= 7; day++) {
		const candidate = new Date(after); candidate.setDate(candidate.getDate() + day); candidate.setHours(hour, minute, 0, 0);
		if (candidate.getTime() > after && (!schedule.weekdays.length || schedule.weekdays.includes(candidate.getDay()))) return candidate.toISOString();
	}
	throw new Error("This schedule has no next run.");
}
/** The next run for an enabled task, refusing a one-off whose time has passed. */
export function requireNextRun(schedule: MissionSchedule, after: number) {
	const next = nextMissionRun(schedule, after);
	if (!next) throw new Error(oncePastError);
	return next;
}
/** A due one-off at `now`: "due" from its time until onceCatchUpMs later, then "missed". */
export const onceLateness = (runAt: string, now: number): "early" | "due" | "missed" => { const late = now - Date.parse(runAt); return late < 0 ? "early" : late <= onceCatchUpMs ? "due" : "missed"; };
/** A one-off that ran at (or after) its time and has not been given a new one: it shows as done. */
export const onceDone = (mission: Pick<Mission, "schedule" | "enabled" | "lastRunAt">) => mission.schedule.type === "once" && !mission.enabled && !!mission.lastRunAt && Date.parse(mission.lastRunAt) >= Date.parse(mission.schedule.runAt);

/** A local date ("2026-12-02") and time ("09:30") as an ISO time in UTC. A time the clocks skip (spring forward) moves on by the gap; one they repeat (fall back) is its first occurrence. */
export function localDateTime(date: string, time: string): string | undefined {
	const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
	if (!day || !clock) return undefined;
	const value = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), Number(clock[1]), Number(clock[2]));
	// Date rolls 31 April into May; refuse instead.
	if (value.getFullYear() !== Number(day[1]) || value.getMonth() !== Number(day[2]) - 1 || value.getDate() !== Number(day[3])) return undefined;
	return value.toISOString();
}
/** The form's one-off time: the saved one when its date and time fields are unchanged (they drop seconds, and a repeated DST hour reads back ambiguously), else the fields as typed. */
export function onceRunAt(date: string, time: string, saved?: string): string | undefined {
	if (saved) { const parts = localParts(saved); if (parts.date === date && parts.time === time) return saved; }
	return localDateTime(date, time);
}
/** An ISO time as the local date and time fields of the form. */
export function localParts(iso: string) {
	const value = new Date(iso), pad = (number: number) => String(number).padStart(2, "0");
	return { date: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`, time: `${pad(value.getHours())}:${pad(value.getMinutes())}` };
}

const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Every 2 hours", "Weekdays at 09:00", "Mon, Thu at 18:30", "Once on Wed 2 Dec 2026 at 09:30" (local time). */
export function scheduleLabel(schedule: MissionSchedule) {
	if (schedule.type === "once") {
		const value = new Date(schedule.runAt), { time } = localParts(schedule.runAt);
		return `Once on ${weekdayNames[value.getDay()]} ${value.getDate()} ${monthNames[value.getMonth()]} ${value.getFullYear()} at ${time}`;
	}
	if (schedule.type === "interval") {
		const { minutes } = schedule;
		if (minutes % 60) return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
		return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
	}
	const days = schedule.weekdays.join();
	const when = !schedule.weekdays.length || schedule.weekdays.length === 7 ? "Every day" : days === "1,2,3,4,5" ? "Weekdays" : days === "0,6" ? "Weekends" : schedule.weekdays.map(day => weekdayNames[day]).join(", ");
	return `${when} at ${schedule.time}`;
}
