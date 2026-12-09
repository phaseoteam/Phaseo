import { describe, expect, it } from "vitest";
import { orbitPictureColors, type DesktopFrame } from "@phaseo/phone-protocol";
import { orbitColors, type Orbit, type OrbitCommand } from "../../shared/orbits";
import { fakePhoneHost } from "./fakePhoneHost";
import { phoneOrbits } from "./phoneOrbits";
import { phoneChat } from "./phoneChats";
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
				if (command.type === "create") {
					orbits = [...orbits, orbit({ id: "o-new", name: command.name, homeTaskId: "home-new", goal: command.goal ?? "", ...command.avatar ? { avatar: command.avatar } : {} })];
					changed();
					return { orbits, homeTaskId: "home-new" };
				}
				orbits = orbits.map(value => {
					if (value.id !== ("id" in command ? command.id : "")) return value;
					if (command.type === "answer") return { ...value, requests: value.requests.map(request => request.id === command.requestId ? { ...request, status: "answered" as const, answer: command.answer } : request) };
					if (command.type === "pause") return { ...value, paused: true };
					if (command.type === "resume") return { ...value, paused: false };
					if (command.type === "update") return { ...value, ...command.name ? { name: command.name } : {}, ...command.goal !== undefined ? { goal: command.goal } : {}, ...command.instructions !== undefined ? { instructions: command.instructions } : {}, ...command.notify !== undefined ? { notify: command.notify } : {} };
					if (command.type === "remember") return { ...value, memory: [...value.memory, { id: "m-new", text: command.text, createdAt: at }] };
					if (command.type === "forget") return { ...value, memory: value.memory.filter(item => item.id !== command.memoryId) };
					if (command.type === "unwatch") return { ...value, watches: value.watches?.filter(item => item.id !== command.watchId) };
					if (command.type === "inbox-remove") { const { inbox: _inbox, inboxUrl: _url, ...rest } = value; return rest; }
					if (command.type === "archive") return { ...value, archived: true };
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

	it("makes, reads and changes an Orbit from the phone (protocol 11)", async () => {
		const app = fakePhoneHost();
		app.addTask({ id: "home-1", title: "Postie", status: "completed" });
		const orbits = fakeOrbits([orbit({
			id: "o1", name: "Postie", homeTaskId: "home-1", instructions: "Be brief.", memory: [{ id: "m1", text: "Dana pays on Fridays", createdAt: at }],
			watches: [{ id: "w1", connectionId: "c1", kind: "messages", level: "error", note: "Mail errors", createdAt: at }],
			watchStatus: { c1: { state: "failed", error: "Could not stay connected to Mail: closed." } },
			inbox: { id: "inbox-1", token: "t".repeat(43), createdAt: at, lastAt: at }, inboxUrl: "https://connect.example/v1/inbox/desk/ttt",
		})]);
		const leads: object[] = [];
		const host = { ...app.host, orbits: () => orbits.host, orbitLead: async (input: { model?: string; harness?: string }) => { leads.push(input); return { harness: "codex" as const, model: input.model ?? "gpt-6.1" }; } };
		const session = new PhoneHub(host).open({ id: "dev", name: "Pixel" }, frame => frames.push(frame));
		const frames: DesktopFrame[] = [];
		const answer = async (frame: object) => { frames.length = 0; await session.receive(JSON.stringify(frame)); return frames.find(value => "ok" in value) as Extract<DesktopFrame, { ok: boolean }>; };

		const created = await answer({ id: "1", type: "create_orbit", name: "Scout", picture: { kind: "emoji", emoji: "🔭", color: "teal" }, job: "Watch the competition", harness: "codex", model: "gpt-6.1-mini" });
		expect(created).toMatchObject({ ok: true, result: { orbit: { id: "o-new", name: "Scout", job: "Watch the competition", picture: { kind: "emoji", emoji: "🔭", color: "#1a9e9e" } } } });
		expect(leads).toEqual([expect.objectContaining({ harness: "codex", model: "gpt-6.1-mini" })]);
		expect(orbits.commands.at(-1)).toEqual({ type: "create", name: "Scout", lead: { harness: "codex", model: "gpt-6.1-mini" }, avatar: { kind: "emoji", emoji: "🔭", color: "teal" }, goal: "Watch the competition" });
		expect(await answer({ id: "1b", type: "create_orbit", name: "Elsewhere", projectId: "missing" })).toMatchObject({ ok: false, error: { code: "not_found" } });

		const read = await answer({ id: "2", type: "read_orbit", orbitId: "o1" });
		expect(read).toMatchObject({ ok: true, result: { orbit: {
			instructions: "Be brief.", notify: true, model: { harness: "phaseo" }, memory: [{ id: "m1", text: "Dana pays on Fridays" }],
			watches: [{ id: "w1", label: "A removed server: its errors", note: "Mail errors", problem: "Could not stay connected to Mail: closed." }],
			webhook: { url: "https://connect.example/v1/inbox/desk/ttt", lastAt: at },
		} } });

		const updated = await answer({ id: "3", type: "update_orbit", orbitId: "o1", job: "Inbox and invoices", instructions: "", notify: false });
		expect(orbits.commands.at(-1)).toEqual({ type: "update", id: "o1", goal: "Inbox and invoices", instructions: "", notify: false });
		expect(updated).toMatchObject({ ok: true, result: { orbit: { job: "Inbox and invoices", instructions: "", notify: false } } });

		await answer({ id: "4", type: "orbit_action", orbitId: "o1", action: "remember", text: "Invoices go to Sam" });
		await answer({ id: "5", type: "orbit_action", orbitId: "o1", action: "forget", memoryId: "m1" });
		await answer({ id: "6", type: "orbit_action", orbitId: "o1", action: "unwatch", watchId: "w1" });
		await answer({ id: "7", type: "orbit_action", orbitId: "o1", action: "remove_webhook" });
		expect(orbits.commands.slice(-4)).toEqual([{ type: "remember", id: "o1", text: "Invoices go to Sam" }, { type: "forget", id: "o1", memoryId: "m1" }, { type: "unwatch", id: "o1", watchId: "w1" }, { type: "inbox-remove", id: "o1" }]);
		const detail = (await answer({ id: "8", type: "read_orbit", orbitId: "o1" })) as { result: { orbit: { memory: { text: string }[]; watches: unknown[]; webhook?: unknown } } };
		expect(detail.result.orbit).toMatchObject({ memory: [{ text: "Invoices go to Sam" }], watches: [] });
		expect(detail.result.orbit.webhook).toBeUndefined();

		// Archived, it still answers once, then it's gone for the phone.
		expect(await answer({ id: "9", type: "orbit_action", orbitId: "o1", action: "archive" })).toMatchObject({ ok: true, result: { orbit: { id: "o1" } } });
		expect(await answer({ id: "10", type: "read_orbit", orbitId: "o1" })).toMatchObject({ ok: false, error: { code: "not_found" } });
	});

	it("draws the colours a phone picks as the window does", () => { expect(orbitPictureColors).toEqual(orbitColors); });

	it("marks an Orbit's chat, so a phone keeps it out of Code's threads", () => {
		const app = fakePhoneHost();
		app.addTask({ id: "home-1", title: "Postie" });
		const task = { ...app.host.overview().tasks[0], orbitId: "o1" };
		expect(phoneChat(task, [])).toMatchObject({ id: "home-1", orbitId: "o1" });
	});

	it("tells a phone when the computer has no Orbits running", async () => {
		const app = fakePhoneHost();
		const hub = new PhoneHub(app.host), frames: DesktopFrame[] = [];
		const session = hub.open({ id: "dev", name: "Pixel" }, frame => frames.push(frame));
		await session.receive(JSON.stringify({ id: "1", type: "list_orbits" }));
		expect(frames[0]).toMatchObject({ ok: false, error: { code: "not_found", message: "Orbits aren't running on this computer." } });
	});
});
