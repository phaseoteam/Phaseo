import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { WorkspaceStore } from "./workspaceStore";
import type { AgentAdapter } from "./agentAdapter";
import { threadTools } from "./threadTools";
import { defaultPreferences } from "../shared/preferences";
import { validateCommand } from "../shared/workspace";

/** Each run blocks until cancelled, so launched chats stay active while the test inspects them. */
function gated(): () => AgentAdapter {
	return () => { let release: (() => void) | undefined; return { run: async () => { await new Promise<void>(resolve => { release = resolve; }); }, cancel: async () => { release?.(); } }; };
}
async function withRuntime(test: (runtime: WorkspaceRuntime) => Promise<void>, groups = true) {
	const directory = mkdtempSync(path.join(tmpdir(), "phaseo-groups-")), runtime = new WorkspaceRuntime(path.join(directory, "workspace"), gated());
	runtime.store.savePreferences({ ...defaultPreferences, threadGroups: groups });
	try { await test(runtime); } finally { await runtime.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
}
const chat = async (runtime: WorkspaceRuntime, title?: string) => {
	const before = new Set(runtime.store.getOverview().tasks.map(task => task.id));
	const id = (await runtime.command({ type: "create-task", harness: "codex", model: "owned", mode: "code", permissionMode: "full-access" })).tasks.find(task => !before.has(task.id))!.id;
	if (title) await runtime.command({ type: "update-task", id, title });
	return id;
};
const groupOf = (runtime: WorkspaceRuntime, id: string) => runtime.store.getTask(id).group;

describe("thread group commands", () => {
	it("validates set-group, rename-group and ungroup", () => {
		expect(validateCommand({ type: "set-group", ids: ["a", "b"], group: { name: "  Launch  " } })).toMatchObject({ group: { name: "Launch" } });
		expect(validateCommand({ type: "set-group", ids: ["a"], group: null, expected: "g-1" })).toMatchObject({ group: null, expected: "g-1" });
		for (const bad of [
			{ type: "set-group", ids: [], group: null },
			{ type: "set-group", ids: ["a", "a"], group: null },
			{ type: "set-group", ids: ["a"], group: {} },
			{ type: "set-group", ids: ["a"], group: { id: "has space" } },
			{ type: "set-group", ids: ["a"], group: { id: "x".repeat(65) } },
			{ type: "set-group", ids: ["a"], group: { name: "" } },
			{ type: "set-group", ids: ["a"], group: { name: "x".repeat(81) } },
			{ type: "set-group", ids: ["a"], group: { name: "Bad\u0007name" } },
			{ type: "set-group", ids: ["a"], group: { name: "A", kind: "other" } },
			{ type: "set-group", ids: ["a"], group: null, expected: "bad id!" },
			{ type: "rename-group", groupId: "g", name: "   " },
			{ type: "ungroup", groupId: "../g" },
		]) expect(() => validateCommand(bad), JSON.stringify(bad)).toThrow();
		expect(validateCommand({ type: "rename-group", groupId: "g_1", name: " New " })).toMatchObject({ name: "New" });
	});

	it("groups, joins by name, renames and ungroups every member at once, without touching activity times", async () => withRuntime(async runtime => {
		const [a, b, c] = [await chat(runtime, "A"), await chat(runtime, "B"), await chat(runtime, "C")];
		const updated = runtime.store.getTask(a).updatedAt;
		await runtime.command({ type: "set-group", ids: [a, b], group: { name: "Launch" } });
		const group = groupOf(runtime, a)!;
		expect(group).toMatchObject({ id: expect.stringMatching(/^[A-Za-z0-9_-]+$/), name: "Launch", since: expect.any(String) });
		expect(groupOf(runtime, b)).toEqual(group);
		expect(runtime.store.getTask(a).updatedAt).toBe(updated);
		expect(runtime.store.getOverview().tasks.find(task => task.id === a)?.group).toEqual(group);
		// Typing an existing name joins that group.
		await runtime.command({ type: "set-group", ids: [c], group: { name: "launch" } });
		expect(groupOf(runtime, c)?.id).toBe(group.id);
		await runtime.command({ type: "rename-group", groupId: group.id, name: "Release" });
		expect([a, b, c].map(id => groupOf(runtime, id)?.name)).toEqual(["Release", "Release", "Release"]);
		await runtime.command({ type: "set-group", ids: [b], group: null });
		expect(groupOf(runtime, b)).toBeUndefined();
		await runtime.command({ type: "ungroup", groupId: group.id });
		expect([a, c].map(id => groupOf(runtime, id))).toEqual([undefined, undefined]);
	}));

	it("fails a racing edit cleanly with the expected group", async () => withRuntime(async runtime => {
		const [a, b] = [await chat(runtime), await chat(runtime)];
		await runtime.command({ type: "set-group", ids: [a], group: { id: "first", name: "First" } });
		await expect(runtime.command({ type: "set-group", ids: [a, b], group: { name: "Second" }, expected: null })).rejects.toThrow("changed meanwhile");
		// Nothing moved: the edit is one transaction.
		expect(groupOf(runtime, a)?.id).toBe("first"); expect(groupOf(runtime, b)).toBeUndefined();
		await runtime.command({ type: "set-group", ids: [a], group: null, expected: "first" });
		expect(groupOf(runtime, a)).toBeUndefined();
	}));

	it("refuses groups while the setting is off, except comparisons", async () => withRuntime(async runtime => {
		const [a, b] = [await chat(runtime), await chat(runtime)];
		await expect(runtime.command({ type: "set-group", ids: [a], group: { name: "Launch" } })).rejects.toThrow("Thread groups");
		await runtime.command({ type: "set-group", ids: [a, b], group: { id: "cmp", name: "Compare", kind: "compare" } });
		expect(groupOf(runtime, a)).toMatchObject({ id: "cmp", kind: "compare" });
		await runtime.command({ type: "ungroup", groupId: "cmp" });
		expect(groupOf(runtime, a)).toBeUndefined();
		// Groups made while it was on stay when it is turned off.
		runtime.store.savePreferences({ ...defaultPreferences, threadGroups: true });
		await runtime.command({ type: "set-group", ids: [a], group: { name: "Kept" } });
		runtime.store.savePreferences({ ...defaultPreferences, threadGroups: false });
		await expect(runtime.command({ type: "set-group", ids: [a], group: null })).rejects.toThrow("Thread groups");
		expect(groupOf(runtime, a)?.name).toBe("Kept");
	}, false));

	it("never lets an agent or side chat join a group", async () => withRuntime(async runtime => {
		const parent = await chat(runtime, "Parent");
		const side = (await runtime.command({ type: "side-chat", id: parent, text: "" })).tasks.find(task => task.delegation?.kind === "side")!;
		await expect(runtime.command({ type: "set-group", ids: [side.id], group: { name: "Nope" } })).rejects.toThrow("can't join groups");
		expect(groupOf(runtime, parent)).toBeUndefined();
	}));
});

describe("automatic groups", () => {
	it("puts launched chats in one group with their launcher, named after it, once", async () => withRuntime(async runtime => {
		const parent = await chat(runtime, "Ship the billing page"), tools = runtime.threadTools(parent);
		const { results } = await tools.launchBatch!([{ requestId: "a", title: "A", prompt: "Work" }, { requestId: "b", title: "B", prompt: "Work" }]);
		const [a, b] = results.map(result => (result as { id: string }).id);
		const group = groupOf(runtime, parent)!;
		expect(group.name).toBe("Ship the billing page");
		expect(groupOf(runtime, a)?.id).toBe(group.id); expect(groupOf(runtime, b)?.id).toBe(group.id);
		// A chat the person took out stays out, even when its launch is retried.
		await runtime.command({ type: "set-group", ids: [a], group: null });
		await tools.launch!({ requestId: "a", title: "A", prompt: "Work" });
		expect(groupOf(runtime, a)).toBeUndefined();
		// A later launch joins the launcher's existing group.
		const c = (await tools.launch!({ requestId: "c", title: "C", prompt: "Work" })).id;
		expect(groupOf(runtime, c)?.id).toBe(group.id);
	}));

	it("joins a launcher that is already grouped, and leaves no group behind when nothing launches", async () => withRuntime(async runtime => {
		const parent = await chat(runtime, "Parent");
		await runtime.command({ type: "set-group", ids: [parent], group: { id: "mine", name: "Mine" } });
		const launched = await runtime.threadTools(parent).launch!({ requestId: "a", title: "A", prompt: "Work" });
		expect(groupOf(runtime, launched.id)).toMatchObject({ id: "mine", name: "Mine" });
		const lonely = await chat(runtime, "Lonely");
		await expect(runtime.threadTools(lonely).launch!({ requestId: "x", title: "X", prompt: "Work", model: "default" })).rejects.toThrow();
		expect(groupOf(runtime, lonely)).toBeUndefined();
	}));

	it("does not group launches or forks while the setting is off, nor delegated agents ever", async () => withRuntime(async runtime => {
		const parent = await chat(runtime, "Parent"), tools = runtime.threadTools(parent);
		const launched = await tools.launch!({ requestId: "a", title: "A", prompt: "Work" });
		await runtime.command({ type: "fork", id: parent });
		expect(runtime.store.getOverview().tasks.filter(task => task.group)).toEqual([]);
		expect(groupOf(runtime, launched.id)).toBeUndefined();
		runtime.store.savePreferences({ ...defaultPreferences, threadGroups: true });
		const child = await runtime.threadTools(parent).delegate({ requestId: "d", title: "D", prompt: "Work" });
		expect(groupOf(runtime, child.id)).toBeUndefined(); expect(groupOf(runtime, parent)).toBeUndefined();
	}, false));

	it("puts the person's fork in its source's group, or both in a new one; agents' forks and side chats stay out", async () => withRuntime(async runtime => {
		const source = await chat(runtime, "Source");
		const before = new Set(runtime.store.getOverview().tasks.map(task => task.id));
		const fork = (await runtime.command({ type: "fork", id: source })).tasks.find(task => !before.has(task.id))!;
		const group = groupOf(runtime, source)!;
		expect(group.name).toBe("Source"); expect(fork.group?.id).toBe(group.id);
		// A fork of a grouped chat joins that group too.
		const known = new Set(runtime.store.getOverview().tasks.map(task => task.id));
		const second = (await runtime.command({ type: "fork", id: fork.id })).tasks.find(task => !known.has(task.id))!;
		expect(second.group?.id).toBe(group.id);
		const agentFork = await runtime.threadTools(source).fork!(source, "agent-fork");
		expect(groupOf(runtime, agentFork.id)).toBeUndefined();
		const side = (await runtime.command({ type: "side-chat", id: source, text: "" })).tasks.find(task => task.delegation?.kind === "side")!;
		expect(side.group).toBeUndefined();
	}));

	it("never groups chats an outside agent launches", () => {
		const store = new WorkspaceStore(":memory:");
		try {
			store.savePreferences({ ...defaultPreferences, threadGroups: true });
			const task = store.createLaunchedTask({ type: "create-task", harness: "codex", model: "m", mode: "code" }, { byTaskId: "outside-agent:token", requestId: "r" }, "Work", "Outside");
			expect(task.group).toBeUndefined();
		} finally { store.close(); }
	});
});

describe("group_thread", () => {
	it("is offered only while Thread groups is on, groups chats and shows groups in list_threads", async () => withRuntime(async runtime => {
		const parent = await chat(runtime, "Parent");
		const tool = threadTools(runtime.threadTools(parent)).find(value => value.id === "group_thread")!;
		expect(tool).toBeDefined();
		const result = await tool.execute({ ids: [parent], name: "Research" }) as { group: { name: string; members: number } };
		expect(result.group).toMatchObject({ name: "Research", members: 1 });
		expect(runtime.threadTools(parent).list().find(task => task.id === parent)?.group?.name).toBe("Research");
		const other = await chat(runtime, "Other");
		await expect(tool.execute({ ids: [other], name: "Research" })).rejects.toThrow("outside");
		await tool.execute({ ids: [parent] });
		expect(groupOf(runtime, parent)).toBeUndefined();
		await tool.execute({ ids: [parent], name: "Research" });
		runtime.store.savePreferences({ ...defaultPreferences, threadGroups: false });
		expect(threadTools(runtime.threadTools(parent)).map(value => value.id)).not.toContain("group_thread");
		expect(runtime.threadTools(parent).list().find(task => task.id === parent)).not.toHaveProperty("group");
		// A turn that started with the setting on is refused once it is off.
		vi.spyOn(runtime.store, "getPreferences").mockReturnValueOnce({ ...defaultPreferences, threadGroups: true });
		const stale = threadTools(runtime.threadTools(parent)).find(value => value.id === "group_thread")!;
		await expect(stale.execute({ ids: [parent] })).rejects.toThrow("Thread groups");
	}));
});
