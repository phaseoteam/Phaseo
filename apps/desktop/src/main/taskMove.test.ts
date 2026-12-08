import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { validateCommand } from "../shared/workspace";

/** A runtime in a temporary folder with two project folders and a fake agent that records each turn. */
function setup(options: { hold?: boolean } = {}) {
	const directory = mkdtempSync(path.join(tmpdir(), "phaseo-move-chat-"));
	const turns: { session?: string; cwd: string; prompt: string }[] = [];
	let release: (() => void) | undefined;
	const runtime = new WorkspaceRuntime(directory, () => ({
		run: async (task, cwd, text, callbacks) => {
			turns.push({ session: task.nativeSessionId, cwd, prompt: text });
			if (options.hold) await new Promise<void>(resolve => { release = resolve; });
			callbacks.onSession(`session-${turns.length}`); callbacks.onDelta("answer", `Answer ${turns.length}`);
		},
		cancel: async () => { release?.(); },
	}));
	const folder = (name: string) => { const value = path.join(directory, name); mkdirSync(value, { recursive: true }); return value; };
	const first = runtime.store.addProject(folder("first")), second = runtime.store.addProject(folder("second"));
	const create = async (projectId?: string) => { const before = new Set(runtime.store.getOverview().tasks.map(task => task.id)); return (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "code", ...projectId ? { projectId } : {} })).tasks.find(task => !before.has(task.id))!.id; };
	const settled = (id: string) => vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
	return { directory, runtime, turns, first, second, folder, create, settled, release: () => release?.(), done: async () => { await runtime.close(); rmSync(directory, { recursive: true, force: true }); } };
}

describe("move-task-project", () => {
	it("validates the command", () => {
		expect(validateCommand({ type: "move-task-project", id: "a", projectId: null })).toEqual({ type: "move-task-project", id: "a", projectId: null });
		expect(validateCommand({ type: "move-task-project", id: "a", projectId: "b" })).toMatchObject({ projectId: "b" });
		for (const projectId of [undefined, 42, "", "x".repeat(201)]) expect(() => validateCommand({ type: "move-task-project", id: "a", projectId })).toThrow();
	});

	it("refuses while the chat is running, has pending requests, is archived or an agent's, and checks the destination", async () => {
		const test = setup({ hold: true });
		try {
			const { runtime, first, second } = test;
			const id = await test.create(first.id);
			await runtime.command({ type: "send", id, text: "Start" }); await vi.waitFor(() => expect(test.turns).toHaveLength(1));
			await expect(runtime.command({ type: "move-task-project", id, projectId: second.id })).rejects.toThrow("Stop this chat");
			await runtime.command({ type: "cancel", id });
			await vi.waitFor(() => expect((runtime as unknown as { executions: Map<string, unknown> }).executions.has(id)).toBe(false));

			const task = runtime.store.getTask(id); task.status = "completed"; task.approvals = [{ id: "approval", method: "tool", description: "Run it" }]; runtime.store.saveTask(task);
			await expect(runtime.command({ type: "move-task-project", id, projectId: second.id })).rejects.toThrow("pending requests");
			task.approvals = []; task.archived = true; runtime.store.saveTask(task);
			await expect(runtime.command({ type: "move-task-project", id, projectId: second.id })).rejects.toThrow("Restore this chat");
			task.archived = false; task.delegation = { parentTaskId: "parent", requestId: "request" } as never; runtime.store.saveTask(task);
			await expect(runtime.command({ type: "move-task-project", id, projectId: second.id })).rejects.toThrow("agent's chat");
			task.delegation = undefined; runtime.store.saveTask(task);

			await expect(runtime.command({ type: "move-task-project", id, projectId: first.id })).rejects.toThrow("already in that project");
			await expect(runtime.command({ type: "move-task-project", id, projectId: "missing" })).rejects.toThrow("no longer exists");
			runtime.store.saveProject({ ...second, settings: { disabledHarnesses: ["claude"] } });
			await expect(runtime.command({ type: "move-task-project", id, projectId: second.id })).rejects.toThrow("turned off for that project");
			runtime.store.saveProject({ ...second, settings: undefined, archived: true });
			await expect(runtime.command({ type: "move-task-project", id, projectId: second.id })).rejects.toThrow("Unarchive");
			runtime.store.saveProject({ ...second, archived: undefined });
			rmSync(second.directory, { recursive: true });
			await expect(runtime.command({ type: "move-task-project", id, projectId: second.id })).rejects.toThrow("folder is missing");
			expect(runtime.store.getTask(id).projectId).toBe(first.id);
		} finally { await test.done(); }
	});

	it("detaches the old worktree without deleting it, clears its checkout state and notes the move", async () => {
		const test = setup();
		try {
			const { runtime, first, second } = test;
			const tree = runtime.store.addProject(test.folder("tree"));
			runtime.store.saveProject({ ...tree, name: "First · feature", worktree: { sourceProjectId: first.id, branch: "feature", baseCommit: "abc" } });
			const id = await test.create(tree.id);
			const task = runtime.store.getTask(id);
			task.status = "completed"; task.nativeSessionId = "native"; task.nativeForkFrom = "fork";
			task.worktreeSetup = { base: "main", branch: "feature", startedAt: "2026-12-01T00:00:00.000Z", finishedAt: "2026-12-01T00:00:01.000Z", stages: [] };
			task.messages = [{ id: "user", role: "user", text: "Hi", createdAt: "2026-12-01T00:00:00.000Z", checkpoint: { before: "aaa", after: "bbb" } }, { id: "answer", role: "assistant", text: "Hello", createdAt: "2026-12-01T00:00:01.000Z" }];
			runtime.store.saveTask(task);

			await runtime.command({ type: "move-task-project", id, projectId: second.id });
			const moved = runtime.store.getTask(id);
			expect(moved).toMatchObject({ projectId: second.id, handoffFrom: "claude" });
			expect(moved.nativeSessionId).toBeUndefined(); expect(moved.nativeForkFrom).toBeUndefined(); expect(moved.worktreeSetup).toBeUndefined();
			expect(moved.messages[0].checkpoint).toBeUndefined();
			const notice = moved.messages.at(-1)!;
			expect(notice.notice).toMatchObject({ kind: "moved", summary: "Moved to second" });
			expect(notice.text).toContain("detached from this chat, not deleted"); expect(notice.text).toContain(tree.directory);
			// The worktree's folder and its project entry are untouched.
			expect(existsSync(tree.directory)).toBe(true);
			expect(runtime.store.getProjects().find(project => project.id === tree.id)?.worktree?.removedAt).toBeUndefined();

			// A snapshot still being taken in the old folder when the chat moved is not written back.
			const record = (runtime as unknown as { recordCheckpoint: (id: string, messageId: string, before: Promise<string | undefined>, directory: string) => Promise<void> }).recordCheckpoint.bind(runtime);
			await record(id, "user", Promise.resolve("late"), tree.directory);
			expect(runtime.store.getTask(id).messages[0].checkpoint).toBeUndefined();
			await record(id, "user", Promise.resolve("current"), second.directory);
			expect(runtime.store.getTask(id).messages[0].checkpoint).toEqual({ before: "current" });

			await runtime.command({ type: "move-task-project", id, projectId: null });
			expect(runtime.store.getTask(id).projectId).toBeUndefined();
			expect(runtime.store.getTask(id).messages.at(-1)?.notice?.summary).toBe("Moved to No project");
		} finally { await test.done(); }
	});

	it("starts the next turn in a fresh native session in the new folder, with the conversation carried over", async () => {
		const test = setup();
		try {
			const { runtime, first, second } = test;
			const id = await test.create(first.id);
			await runtime.command({ type: "send", id, text: "First question" }); await test.settled(id);
			expect(runtime.store.getTask(id).nativeSessionId).toBe("session-1");
			await runtime.command({ type: "move-task-project", id, projectId: second.id });
			await runtime.command({ type: "send", id, text: "Second question" }); await vi.waitFor(() => expect(test.turns).toHaveLength(2)); await test.settled(id);
			const [before, after] = test.turns;
			expect(before).toMatchObject({ session: undefined, cwd: first.directory, prompt: "First question" });
			expect(after.session).toBeUndefined(); expect(after.cwd).toBe(second.directory);
			expect(after.prompt).toContain("user: First question\n\nassistant: Answer 1");
			expect(after.prompt).toContain("This chat moved from first");
			expect(after.prompt).toMatch(/Second question$/);
			expect(runtime.store.getTask(id).nativeSessionId).toBe("session-2");
		} finally { await test.done(); }
	});
});

describe("relinking a project whose folder is missing", () => {
	it("checks the folder, then points the project at it and starts its chats fresh", async () => {
		const test = setup();
		try {
			const { runtime, first, second } = test;
			const id = await test.create(first.id);
			const task = runtime.store.getTask(id); task.status = "completed"; task.nativeSessionId = "native";
			task.messages = [{ id: "user", role: "user", text: "Hi", createdAt: "2026-12-01T00:00:00.000Z", checkpoint: { before: "aaa", after: "bbb" } }]; runtime.store.saveTask(task);
			expect(runtime.projectFolderState(first.id)).toBe("present");
			expect(() => runtime.relinkProject(first.id, second.directory)).toThrow("still there");

			rmSync(first.directory, { recursive: true });
			expect(runtime.projectFolderState(first.id)).toBe("missing");
			expect(() => runtime.relinkProject(first.id, path.join(test.directory, "nowhere"))).toThrow("exists");
			const file = path.join(test.directory, "file.txt"); writeFileSync(file, "not a folder");
			expect(() => runtime.relinkProject(first.id, file)).toThrow("exists");
			expect(() => runtime.relinkProject(first.id, "relative/folder")).toThrow("on this computer");
			expect(() => runtime.relinkProject(first.id, second.directory)).toThrow("Another project");

			const moved = test.folder("moved");
			runtime.relinkProject(first.id, moved);
			expect(runtime.store.getProjects().find(project => project.id === first.id)?.directory).toBe(realpathSync(moved));
			expect(runtime.projectFolderState(first.id)).toBe("present");
			expect(runtime.store.getTask(id)).toMatchObject({ handoffFrom: "claude" });
			expect(runtime.store.getTask(id).nativeSessionId).toBeUndefined();
			// Nothing proves the chosen folder is the same checkout, so its snapshots go.
			expect(runtime.store.getTask(id).messages[0].checkpoint).toBeUndefined();

			const tree = runtime.store.addProject(path.join(test.directory, "gone-tree"));
			runtime.store.saveProject({ ...tree, worktree: { sourceProjectId: first.id, branch: "feature", baseCommit: "abc" } });
			expect(() => runtime.relinkProject(tree.id, moved)).toThrow("worktree");
			runtime.store.saveProject({ ...tree, worktree: { sourceProjectId: first.id, branch: "feature", baseCommit: "abc", removedAt: "2026-12-01T00:00:00.000Z" } });
			expect(runtime.projectFolderState(tree.id)).toBe("removed");
		} finally { await test.done(); }
	});
});
