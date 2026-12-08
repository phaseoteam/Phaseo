import { describe, expect, it } from "vitest";
import type { DesktopFrame } from "@phaseo/phone-protocol";
import type { Orbit, OrbitCommand } from "../../shared/orbits";
import { fakePhoneHost } from "./fakePhoneHost";
import { phoneOrbits } from "./phoneOrbits";
import { PhoneHub } from "./phoneSession";

const at = "2026-12-08T09:00:00.000Z";
const orbit = (change: Partial<Orbit> & Pick<Orbit, "id" | "name" | "homeTaskId">): Orbit => ({ goal: "Look after my inbox", instructions: "", plan: [], memory: [], requests: [], createdAt: at, updatedAt: at, ...change });

/** A stand-in OrbitService: commands change the list as the real one does for these four. */
function fakeOrbits(initial: Orbit[]) {
	let orbits = initial;
	const commands: OrbitCommand[] = [];
	let changed = () => {};
	return {
		commands, onChange: (listener: () => void) => { changed = listener; },
		set: (next: Orbit[]) => { orbits = next; changed(); },
		host: {
			list: () => orbits,
			command: async (command: OrbitCommand) => {
				commands.push(command);
				orbits = orbits.map(value => {
					if (value.id !== ("id" in command ? command.id : "")) return value;
					if (command.type === "answer") return { ...value, requests: value.requests.map(request => request.id === command.requestId ? { ...request, status: "answered" as const, answer: command.answer } : request) };
					if (command.type === "pause") return { ...value, paused: true };
					if (command.type === "resume") return { ...value, paused: false };
					return value;
				});
				changed();
				return { orbits };
			},
		},
	};
}

describe("Orbits on the phone", () => {
	it("lists Orbits with their picture, status, plan and open requests", () => {
		const app = fakePhoneHost();
		app.addTask({ id: "home-1", title: "Postie", status: "running" });
		const rows = phoneOrbits([
			orbit({ id: "o1", name: "Postie", homeTaskId: "home-1", avatar: { kind: "emoji", emoji: "📬", color: "blue" }, plan: [{ id: "p1", title: "Read mail", status: "done", updatedAt: at }, { id: "p2", title: "Reply to Dana", status: "doing", updatedAt: at }, { id: "p3", title: "Old", status: "dropped", updatedAt: at }] }),
			orbit({ id: "o2", name: "Atlas", homeTaskId: "home-2", primary: true, requests: [
				{ id: "r1", kind: "decision", title: "Pay now?", options: ["Pay now", "Next week"], recommended: "Pay now", status: "open", createdAt: at },
				{ id: "r2", kind: "fyi", title: "Later", status: "open", snoozedUntil: "2099-01-01T00:00:00.000Z", createdAt: at },
				{ id: "r3", kind: "fyi", title: "Done", status: "answered", createdAt: at },
			] }),
			orbit({ id: "o3", name: "Gone", homeTaskId: "home-3", archived: true }),
		], app.host.overview(), Date.parse(at));
		expect(rows.map(row => row.name)).toEqual(["Atlas", "Postie"]);
		expect(rows[0]).toMatchObject({ primary: true, status: "needs-you", picture: { kind: "icon", icon: "orbit", color: "#2f7cf6" }, requests: [{ id: "r1", options: ["Pay now", "Next week"], recommended: "Pay now" }] });
		expect(rows[0].requests).toHaveLength(1);
		expect(rows[1]).toMatchObject({ status: "working", chatId: "home-1", picture: { kind: "emoji", emoji: "📬" }, plan: { done: 1, total: 2, current: "Reply to Dana" } });
	});

	it("answers and pauses from the phone, sends changes to phones that listed them, and raises new requests", async () => {
		const app = fakePhoneHost();
		app.addTask({ id: "home-1", title: "Postie", status: "completed" });
		const orbits = fakeOrbits([orbit({ id: "o1", name: "Postie", homeTaskId: "home-1", requests: [{ id: "old", kind: "fyi", title: "Old news", status: "open", createdAt: at }] })]);
		const host = { ...app.host, orbits: () => orbits.host };
		const hub = new PhoneHub(host), frames: DesktopFrame[] = [], offline: string[] = [];
		hub.onAttention = event => offline.push(event.summary);
		orbits.onChange(() => hub.orbitsChanged());
		hub.orbitsChanged();
		const session = hub.open({ id: "dev", name: "Pixel" }, frame => frames.push(frame));
		const answer = async (frame: object) => { frames.length = 0; await session.receive(JSON.stringify(frame)); return frames.find(value => "ok" in value) as Extract<DesktopFrame, { ok: boolean }>; };

		const listed = await answer({ id: "1", type: "list_orbits" });
		expect(listed).toMatchObject({ ok: true, result: { orbits: [{ id: "o1", status: "needs-you", requests: [{ id: "old" }] }] } });
		// A request already open when the phone link started isn't raised again.
		expect(offline).toEqual([]);

		orbits.set([{ ...orbits.host.list()[0], requests: [...orbits.host.list()[0].requests, { id: "new", kind: "decision", title: "Pay now or next week?", options: ["Pay now", "Next week"], status: "open", createdAt: at }] }]);
		expect(offline).toEqual(["Postie needs you: Pay now or next week?"]);
		expect(frames).toContainEqual({ type: "attention", chatId: "home-1", kind: "question", summary: "Postie needs you: Pay now or next week?" });
		expect(frames.some(frame => frame.type === "orbits_changed")).toBe(true);

		const answered = await answer({ id: "2", type: "orbit_action", orbitId: "o1", action: "answer", requestId: "new", answer: "Pay now" });
		expect(orbits.commands.at(-1)).toEqual({ type: "answer", id: "o1", requestId: "new", answer: "Pay now" });
		expect(answered).toMatchObject({ ok: true, result: { orbit: { requests: [{ id: "old" }] } } });
		const paused = await answer({ id: "3", type: "orbit_action", orbitId: "o1", action: "pause" });
		expect(paused).toMatchObject({ ok: true, result: { orbit: { status: "paused" } } });
		expect(await answer({ id: "4", type: "orbit_action", orbitId: "nope", action: "resume" })).toMatchObject({ ok: false, error: { code: "not_found" } });
	});

	it("tells a phone when the computer has no Orbits running", async () => {
		const app = fakePhoneHost();
		const hub = new PhoneHub(app.host), frames: DesktopFrame[] = [];
		const session = hub.open({ id: "dev", name: "Pixel" }, frame => frames.push(frame));
		await session.receive(JSON.stringify({ id: "1", type: "list_orbits" }));
		expect(frames[0]).toMatchObject({ ok: false, error: { code: "not_found", message: "Orbits aren't running on this computer." } });
	});
});
