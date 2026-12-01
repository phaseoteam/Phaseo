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
			expect(home.messages[0].text).toContain("You are now the Orbit \"Checkout\"");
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
});
