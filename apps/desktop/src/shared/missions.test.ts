import { afterEach, describe, expect, it } from "vitest";
import { localDateTime, localParts, onceRunAt, nextMissionRun, onceCatchUpMs, onceDone, onceLateness, requireNextRun, scheduleLabel, validateMissionCommand, validateSchedule, validRunAt } from "./missions";

const zone = process.env.TZ;
/** Node reads TZ again when it changes, so each case pins the zone it tests. */
const inZone = (value: string) => { process.env.TZ = value; };
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

describe("one-off schedules", () => {
	it("accepts an ISO time with Z or an offset on a real day, and stores it in UTC", () => {
		expect(validateSchedule({ type: "once", runAt: "2026-12-24T09:00:00+01:00" })).toEqual({ type: "once", runAt: "2026-12-24T08:00:00.000Z" });
		expect(validateSchedule({ type: "once", runAt: "2028-02-29T23:30Z" })).toEqual({ type: "once", runAt: "2028-02-29T23:30:00.000Z" });
		for (const runAt of ["2026-02-30T09:00:00Z", "2027-02-29T09:00:00Z", "2026-04-31T09:00Z", "2026-12-24T09:00:00", "2026-12-24", "2026-12-24T24:00Z", "2026-13-01T09:00Z", "1999-12-31T23:59Z", "tomorrow", 1767000000000, undefined])
			expect(() => validateSchedule({ type: "once", runAt }), String(runAt)).toThrow("Choose a valid date and time to run once.");
		expect(validRunAt("2026-12-24T09:00:00.123-05:30")).toBe(true);
		expect(() => validateMissionCommand({ type: "save", title: "T", prompt: "P", templateTaskId: "t", schedule: { type: "once", runAt: "2026-02-30T09:00Z" } })).toThrow("valid date and time");
		expect(validateMissionCommand({ type: "save", title: "T", prompt: "P", templateTaskId: "t", schedule: { type: "once", runAt: "2026-12-24T09:00:00Z" } })).toMatchObject({ schedule: { type: "once", runAt: "2026-12-24T09:00:00.000Z" } });
	});

	it("has a next run only while its time is ahead, and is due for 12 hours after it", () => {
		const schedule = { type: "once" as const, runAt: "2026-12-24T09:00:00.000Z" }, at = Date.parse(schedule.runAt);
		expect(nextMissionRun(schedule, at - 1)).toBe(schedule.runAt);
		expect(nextMissionRun(schedule, at)).toBeUndefined();
		expect(() => requireNextRun(schedule, at + 1)).toThrow("The run time has passed. Pick a time in the future.");
		expect(onceLateness(schedule.runAt, at - 1)).toBe("early");
		expect(onceLateness(schedule.runAt, at)).toBe("due");
		expect(onceLateness(schedule.runAt, at + onceCatchUpMs)).toBe("due");
		expect(onceLateness(schedule.runAt, at + onceCatchUpMs + 1)).toBe("missed");
		expect(onceDone({ schedule, enabled: false, lastRunAt: "2026-12-24T09:00:01.000Z" })).toBe(true);
		expect(onceDone({ schedule, enabled: false, lastRunAt: "2026-12-24T08:00:00.000Z" })).toBe(false);
		expect(onceDone({ schedule, enabled: true, lastRunAt: "2026-12-24T09:00:01.000Z" })).toBe(false);
		expect(onceDone({ schedule, enabled: false })).toBe(false);
	});

	it("turns the form's local date and time into UTC in the computer's zone, across DST", () => {
		inZone("Europe/London");
		expect(localDateTime("2026-12-24", "09:00")).toBe("2026-12-24T09:00:00.000Z");
		expect(localDateTime("2026-07-01", "09:00")).toBe("2026-07-01T08:00:00.000Z");
		// 01:30 on 29 March doesn't exist in London: it moves on by the hour the clocks skip.
		expect(localDateTime("2026-03-29", "01:30")).toBe("2026-03-29T01:30:00.000Z");
		// 01:30 on 25 October happens twice: the first, still in summer time.
		expect(localDateTime("2026-10-25", "01:30")).toBe("2026-10-25T00:30:00.000Z");
		expect(localParts("2026-07-01T08:00:00.000Z")).toEqual({ date: "2026-07-01", time: "09:00" });
		inZone("America/New_York");
		expect(localDateTime("2026-03-08", "02:30")).toBe("2026-03-08T07:30:00.000Z");
		expect(localDateTime("2026-12-24", "09:00")).toBe("2026-12-24T14:00:00.000Z");
		expect(localParts("2026-12-24T14:00:00.000Z")).toEqual({ date: "2026-12-24", time: "09:00" });
		inZone("Asia/Kolkata");
		expect(localDateTime("2026-12-24", "09:00")).toBe("2026-12-24T03:30:00.000Z");
		for (const [date, time] of [["2026-04-31", "09:00"], ["2026-02-29", "09:00"], ["2026-12-24", "24:00"], ["24/12/2026", "09:00"], ["2026-12-24", "9:00"]]) expect(localDateTime(date, time)).toBeUndefined();
	});

	it("keeps a saved time when the form's date and time are unchanged, even in a repeated DST hour", () => {
		inZone("America/New_York");
		// 01:30:45 on 7 Nov 2027 is the second 01:30, in standard time.
		const saved = new Date("2027-11-07T01:30:45-05:00").toISOString();
		expect(localParts(saved)).toEqual({ date: "2027-11-07", time: "01:30" });
		expect(onceRunAt("2027-11-07", "01:30", saved)).toBe("2027-11-07T06:30:45.000Z");
		expect(localDateTime("2027-11-07", "01:30")).toBe("2027-11-07T05:30:00.000Z");
		expect(onceRunAt("2027-11-07", "02:00", saved)).toBe("2027-11-07T07:00:00.000Z");
		expect(onceRunAt("2027-11-08", "01:30")).toBe("2027-11-08T06:30:00.000Z");
	});

	it("labels a one-off with its local date and time", () => {
		inZone("America/New_York");
		expect(scheduleLabel({ type: "once", runAt: "2026-12-24T14:00:00.000Z" })).toBe("Once on Thu 24 Dec 2026 at 09:00");
		inZone("Asia/Tokyo");
		expect(scheduleLabel({ type: "once", runAt: "2026-12-24T14:00:00.000Z" })).toBe("Once on Thu 24 Dec 2026 at 23:00");
		expect(scheduleLabel({ type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] })).toBe("Weekdays at 09:00");
	});

	it("keeps daily runs at their local time across a DST change", () => {
		inZone("Europe/London");
		const before = Date.parse("2026-03-28T12:00:00.000Z");
		expect(nextMissionRun({ type: "daily", time: "09:00", weekdays: [] }, before)).toBe("2026-03-29T08:00:00.000Z");
	});
});
