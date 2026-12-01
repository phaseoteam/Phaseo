import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { OrbitService } from "./orbitService";
import { threadTools, validateOrbitAsk, validatePlanUpdates } from "./threadTools";
import type { AgentAdapter, AgentCallbacks } from "./agentAdapter";

function fixture() {
	const directory = mkdtempSync(path.join(tmpdir(), "phaseo-orbits-"));
	const calls: { taskId: string; text: string; callbacks: AgentCallbacks }[] = [];
	const run = vi.fn<AgentAdapter["run"]>(async (task, _cwd, text, callbacks) => { calls.push({ taskId: task.id, text, callbacks }); });
	const runtime = new WorkspaceRuntime(directory, () => ({ run, cancel: async () => {} }));
	const service = new OrbitService(runtime);
	const changes = vi.fn(); service.onChange = changes;
	const create = async () => {
		const { homeTaskId } = await service.command({ type: "create", name: "Checkout", goal: "Own checkout and keep it fast.", instructions: "Open draft pull requests.", lead: { harness: "codex", model: "gpt-6.2-codex" }, workers: { harness: "claude", model: "claude-sonnet-5-5" } });
		await vi.waitFor(() => expect(runtime.store.getTask(homeTaskId!).status).toBe("completed"));
		return { orbit: runtime.store.orbits.forTask(homeTaskId!)!, homeTaskId: homeTaskId! };
	};
	return { runtime, service, run, calls, changes, create, close: async () => { service.close(); await runtime.close(); rmSync(directory, { recursive: true, force: true }); } };
}

describe("Orbits", () => {
	it("makes a full-access Code home chat on the chosen harness and starts it with the whole Orbit", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			const home = value.runtime.store.getTask(homeTaskId);
			expect(home).toMatchObject({ title: "Checkout", harness: "codex", model: "gpt-6.2-codex", mode: "code", permissionMode: "full-access", orbitId: orbit.id });
			// A job given up front is sent as the person's first message.
			expect(home.messages[0].text).toBe("Own checkout and keep it fast.");
			expect(orbit).toMatchObject({ primary: true, avatar: { kind: "character", body: "blob", color: "blue" } });
			// The state block reaches the agent but is not what the person sees as their message.
			expect(home.messages[0].text).not.toContain("<orbit");
			expect(value.calls[0].text).toContain("<orbit name=\"Checkout\">");
			expect(value.calls[0].text).toContain("Open draft pull requests.");
			expect(value.calls[0].text).toContain("harness claude, model claude-sonnet-5-5");
			expect(value.changes).toHaveBeenCalled();
		} finally { await value.close(); }
	});

	it("gives only the home chat the Orbit tools, and they change its plan, memory and requests", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			const tools = value.calls[0].callbacks.threads!.orbit!;
			expect(tools).toBeDefined();
			const other = value.runtime.store.apply({ type: "create-task", harness: "codex", model: "default", mode: "code" });
			expect(value.runtime.threadTools(other.id).orbit).toBeUndefined();
			expect(threadTools(value.runtime.threadTools(homeTaskId)).map(tool => tool.id)).toEqual(expect.arrayContaining(["orbit_read", "orbit_update_plan", "orbit_remember", "orbit_forget", "orbit_ask", "orbit_resolve"]));
			expect(threadTools(value.runtime.threadTools(other.id)).some(tool => tool.id.startsWith("orbit_"))).toBe(false);

			const { plan } = tools.updatePlan([{ title: "Speed up the payment page" }, { title: "Add Apple Pay", status: "doing", threadId: "worker-1" }]);
			expect(plan.map(item => [item.title, item.status])).toEqual([["Speed up the payment page", "todo"], ["Add Apple Pay", "doing"]]);
			tools.updatePlan([{ id: plan[0].id, status: "done", note: "Cut 400 ms" }, { id: plan[1].id, remove: true }]);
			expect(value.runtime.store.orbits.get(orbit.id).plan).toMatchObject([{ status: "done", note: "Cut 400 ms" }]);
			expect(() => tools.updatePlan([{ id: "missing", status: "done" }])).toThrow("No plan item missing");

			const memory = tools.remember("The person wants draft pull requests.");
			expect(tools.remember("The person wants draft pull requests.").id).toBe(memory.id);
			tools.forget(memory.id);
			expect(value.runtime.store.orbits.get(orbit.id).memory).toEqual([]);

			const asked = tools.ask({ kind: "decision", title: "Stripe or Adyen?", options: ["Stripe", "Adyen"], recommended: "Stripe" });
			expect(() => tools.ask({ kind: "decision", title: "Stripe or Adyen?", options: ["Stripe", "Adyen"] })).toThrow("already asked");
			expect(value.runtime.store.orbits.get(orbit.id).requests).toMatchObject([{ id: asked.id, status: "open", recommended: "Stripe" }]);
		} finally { await value.close(); }
	});

	it("delivers the person's answer to the home chat, and a continuing session gets only the state", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			const asked = value.calls[0].callbacks.threads!.orbit!.ask({ kind: "decision", title: "Stripe or Adyen?", options: ["Stripe", "Adyen"] });
			// The harness made a session on the first turn.
			const home = value.runtime.store.getTask(homeTaskId); home.nativeSessionId = "session-1"; value.runtime.store.saveTask(home);
			await value.service.command({ type: "answer", id: orbit.id, requestId: asked.id, answer: "Stripe" });
			await vi.waitFor(() => expect(value.calls).toHaveLength(2));
			expect(value.calls[1].text).toContain("Answer to your decision \"Stripe or Adyen?\"");
			expect(value.calls[1].text).toContain("<orbit_state name=\"Checkout\">");
			expect(value.calls[1].text).not.toContain("Open draft pull requests.");
			expect(value.runtime.store.orbits.get(orbit.id).requests[0]).toMatchObject({ status: "answered", answer: "Stripe" });
			await expect(value.service.command({ type: "answer", id: orbit.id, requestId: asked.id, answer: "Adyen" })).rejects.toThrow("already been answered");
		} finally { await value.close(); }
	});

	it("recycles into a fresh session that starts from the whole Orbit again", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			const home = value.runtime.store.getTask(homeTaskId); home.nativeSessionId = "session-1"; value.runtime.store.saveTask(home);
			await value.service.command({ type: "recycle", id: orbit.id });
			expect(value.runtime.store.getTask(homeTaskId).nativeSessionId).toBeUndefined();
			expect(value.runtime.store.orbits.get(orbit.id).recycledAt).toBeDefined();
			await value.runtime.command({ type: "send", id: homeTaskId, text: "Carry on." });
			await vi.waitFor(() => expect(value.calls).toHaveLength(2));
			expect(value.calls[1].text).toContain("<orbit name=\"Checkout\">");
		} finally { await value.close(); }
	});

	it("tells the Orbit about a new goal, but not while paused unless the person answers", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			await value.service.command({ type: "pause", id: orbit.id });
			await value.service.command({ type: "update", id: orbit.id, goal: "Own checkout and the cart." });
			expect(value.runtime.store.getTask(homeTaskId).queue).toEqual([]);
			expect(value.runtime.store.orbits.get(orbit.id).goal).toBe("Own checkout and the cart.");
			await value.service.command({ type: "resume", id: orbit.id });
			await vi.waitFor(() => expect(value.calls).toHaveLength(2));
			expect(value.calls[1].text).toContain("resumed this Orbit");
		} finally { await value.close(); }
	});

	it("archives the home chat with the Orbit", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			await value.service.command({ type: "archive", id: orbit.id });
			expect(value.runtime.store.getTask(homeTaskId).archived).toBe(true);
			expect(value.runtime.threadTools(homeTaskId).orbit).toBeUndefined();
		} finally { await value.close(); }
	});

	it("waits for its job when created without one, then saves the job it is told", async () => {
		const value = fixture(); try {
			const { homeTaskId } = await value.service.command({ type: "create", name: "Inbox", avatar: { shape: "star", color: "pink" }, lead: { harness: "codex", model: "default" } });
			const orbit = value.runtime.store.orbits.forTask(homeTaskId!)!;
			expect(value.runtime.store.getTask(homeTaskId!).messages).toEqual([]);
			expect(orbit).toMatchObject({ goal: "", avatar: { shape: "star", color: "pink" }, primary: true });
			await value.runtime.command({ type: "send", id: homeTaskId!, text: "Keep my inbox at zero." });
			await vi.waitFor(() => expect(value.calls).toHaveLength(1));
			expect(value.calls[0].text).toContain("(not set yet: learn it from the person");
			value.calls[0].callbacks.threads!.orbit!.setJob("Keep the person's inbox at zero.");
			expect(value.runtime.store.orbits.get(orbit.id).goal).toBe("Keep the person's inbox at zero.");
		} finally { await value.close(); }
	});

	it("keeps one primary Orbit and lets Orbits message each other", async () => {
		const value = fixture(); try {
			const { orbit: first, homeTaskId: firstHome } = await value.create();
			const { homeTaskId: secondHome } = await value.service.command({ type: "create", name: "Releases", goal: "Ship the weekly release.", lead: { harness: "codex", model: "default" } });
			await vi.waitFor(() => expect(value.runtime.store.getTask(secondHome!).status).toBe("completed"));
			const second = value.runtime.store.orbits.forTask(secondHome!)!;
			expect(second.primary).toBeUndefined();
			// The primary Orbit is told it is one, and every Orbit knows its teammates.
			expect(value.calls[0].text).toContain("You are the person's primary Orbit");
			expect(value.calls[1].text).not.toContain("You are the person's primary Orbit");
			expect(value.calls[1].text).toContain("- Checkout (primary): Own checkout and keep it fast.");

			await value.service.command({ type: "make-primary", id: second.id });
			expect(value.runtime.store.orbits.get(first.id).primary).toBeUndefined();
			expect(value.runtime.store.orbits.get(second.id).primary).toBe(true);

			const tools = value.runtime.threadTools(firstHome).orbit!;
			expect(tools.read().teammates).toMatchObject([{ name: "Releases", primary: true, homeThreadId: secondHome }]);
			await expect(tools.message("Nobody", "Hi")).rejects.toThrow("No Orbit named");
			await tools.message("releases", "Hold the release until checkout is fixed.");
			await vi.waitFor(() => expect(value.calls).toHaveLength(3));
			expect(value.calls[2].taskId).toBe(secondHome);
			expect(value.calls[2].text).toContain("Message from the Orbit \"Checkout\"");
		} finally { await value.close(); }
	});

	it("changes itself when the person asks: picture, name, personality, rules, check-in and alerts", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			const tool = threadTools(value.runtime.threadTools(homeTaskId)).find(item => item.id === "orbit_customise")!;
			const result = await tool.execute({ name: "Pit Wall", picture: { kind: "character", body: "ghost", color: "blue", eyes: "visor", accessory: "headphones" }, personality: { tone: "direct", length: "brief", emoji: false, custom: "Talk like a race engineer." }, rules: [{ action: "Merging a pull request", behaviour: "handoff" }], checkIn: { cadence: "weekdays", time: "09:00" }, alerts: false }) as { changed: string[]; next?: string };
			expect(result.changed).toEqual(["name", "picture", "personality", "rules", "checkIn", "alerts"]);
			expect(result.next).toContain("Weekdays at 09:00");
			const saved = value.runtime.store.orbits.get(orbit.id);
			expect(saved).toMatchObject({ name: "Pit Wall", avatar: { kind: "character", body: "ghost", accessory: "headphones" }, personality: { tone: "direct" }, rules: [{ action: "Merging a pull request", behaviour: "handoff" }], checkIn: { cadence: "weekdays" }, notify: false });
			expect(saved.rules![0].id).toBeTruthy();
			expect(value.runtime.store.getTask(homeTaskId).title).toBe("Pit Wall");
			// The Orbit made the change itself, so nothing is queued to tell it about the check-in.
			expect(value.runtime.store.getTask(homeTaskId).queue).toEqual([]);
			await tool.execute({ picture: { kind: "shape", shape: "star", color: "amber" } });
			expect(value.runtime.store.orbits.get(orbit.id).avatar).toEqual({ shape: "star", color: "amber" });
			await expect(tool.execute({ picture: { kind: "character", body: "dragon", color: "blue", eyes: "dots", accessory: "none" } })).rejects.toThrow("Invalid body");
			await expect(tool.execute({})).rejects.toThrow("at least one");
			expect((value.runtime.threadTools(homeTaskId).orbit!.read().profile as { name: string }).name).toBe("Pit Wall");
		} finally { await value.close(); }
	});
});

describe("Orbit tool arguments", () => {
	it("needs a title for a new plan item and a known status", () => {
		expect(() => validatePlanUpdates({ items: [{ status: "todo" }] })).toThrow("needs a title");
		expect(() => validatePlanUpdates({ items: [{ title: "A", status: "maybe" }] })).toThrow("invalid status");
		expect(validatePlanUpdates({ items: [{ id: "p1", status: "done" }] })).toEqual([{ id: "p1", status: "done" }]);
	});
	it("needs options for a decision, and a recommendation among them", () => {
		expect(() => validateOrbitAsk({ kind: "decision", title: "Which?" })).toThrow("needs options");
		expect(() => validateOrbitAsk({ kind: "decision", title: "Which?", options: ["A", "B"], recommended: "C" })).toThrow("one of options");
		expect(validateOrbitAsk({ kind: "fyi", title: "Done" })).toEqual({ kind: "fyi", title: "Done" });
	});

	it("tells the Orbit about a new check-in and alerts the person when it asks, unless muted", async () => {
		const value = fixture(); try {
			const { orbit, homeTaskId } = await value.create();
			const alerts = vi.fn(); value.service.onRequest = alerts;
			await value.service.command({ type: "update", id: orbit.id, checkIn: { cadence: "weekdays", time: "09:00" }, personality: { tone: "calm", length: "brief", emoji: false } });
			await vi.waitFor(() => expect(value.calls).toHaveLength(2));
			expect(value.calls[1].text).toContain("set your regular check-in to: Weekdays at 09:00");
			expect(value.calls[1].text).toContain("calm and reassuring");
			const tools = value.runtime.threadTools(homeTaskId).orbit!;
			tools.ask({ kind: "permission", title: "Can I spend $20 on load tests?" });
			await vi.waitFor(() => expect(alerts).toHaveBeenCalledTimes(1));
			expect(alerts.mock.calls[0][1]).toMatchObject({ title: "Can I spend $20 on load tests?" });
			await value.service.command({ type: "update", id: orbit.id, notify: false });
			tools.ask({ kind: "fyi", title: "Load tests passed" });
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(alerts).toHaveBeenCalledTimes(1);
		} finally { await value.close(); }
	});
});
