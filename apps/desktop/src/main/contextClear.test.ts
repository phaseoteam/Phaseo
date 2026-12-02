import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { clearConversationContext } from "./taskRewind";
import { handoffPrompt } from "./handoffPrompt";
import { autopilotBrief } from "./autopilot";
import { phaseoConversationMessages } from "./attachmentPrompt";
import { isClearCommand, isContextCleared, messagesSinceClear } from "../shared/contextClear";
import { validateCommand, type AgentActivity, type Message, type Task } from "../shared/workspace";
import { latestTurnUsage } from "../renderer/lib/turnUsage";

const at = "2026-12-02T10:00:00.000Z";
const message = (id: string, role: Message["role"], text: string): Message => ({ id, role, text, createdAt: at });
const chat = (overrides: Partial<Task> = {}) => ({ id: "chat", harness: "claude", status: "completed", messages: [message("u1", "user", "First"), message("a1", "assistant", "Answer 1")], queue: [], nativeSessionId: "session-1", ...overrides }) as Task;

describe("/clear", () => {
	it("drops the native session and handoff, keeps the messages and adds a marker", () => {
		const task = chat({ nativeForkFrom: "fork", handoffFrom: "codex", approvals: [{ id: "a", method: "Run", description: "x" }], questions: [{ id: "q", questions: [], responseMode: "message" }] } as Partial<Task>);
		const marker = clearConversationContext(task, new Date(at));
		expect(task.messages.map(value => value.id)).toEqual(["u1", "a1", marker.id]);
		expect(isContextCleared(marker)).toBe(true);
		expect(marker).toMatchObject({ role: "user", notice: { kind: "context-cleared", summary: "Context cleared" }, createdAt: at });
		expect(task.nativeSessionId).toBeUndefined(); expect(task.nativeForkFrom).toBeUndefined(); expect(task.handoffFrom).toBeUndefined();
		expect(task.approvals).toEqual([]); expect(task.questions).toEqual([]);
	});

	it("refuses while the chat works, when archived, when empty, or twice in a row", () => {
		expect(() => clearConversationContext(chat({ status: "running" }))).toThrow("Stop this chat");
		expect(() => clearConversationContext(chat({ status: "waiting" }))).toThrow("Stop this chat");
		expect(() => clearConversationContext(chat({ archived: true }))).toThrow("Restore this chat");
		expect(() => clearConversationContext(chat({ messages: [] }))).toThrow("already clear");
		const task = chat(); clearConversationContext(task);
		expect(() => clearConversationContext(task)).toThrow("already clear");
	});

	it("gives the agent only what came after the latest marker", () => {
		const task = chat(); clearConversationContext(task);
		task.messages.push(message("u2", "user", "Second"), message("a2", "assistant", "Answer 2"), message("u3", "user", "Third"));
		expect(messagesSinceClear(task.messages).map(value => value.id)).toEqual(["u2", "a2", "u3"]);
		expect(messagesSinceClear([message("x", "user", "x")]).map(value => value.id)).toEqual(["x"]);
		// Phaseo's own agent rebuilds its context from the transcript.
		expect(phaseoConversationMessages(messagesSinceClear(task.messages), "Third", [])).toEqual([{ role: "user", content: "Second" }, { role: "assistant", content: "Answer 2" }, { role: "user", content: "Third" }]);
		// A later handoff or rewind seeds the new session with the same slice.
		const prompt = handoffPrompt({ ...task, handoffFrom: "claude", nativeSessionId: undefined, messages: task.messages } as Task, "Third");
		expect(prompt).toContain("user: Second\n\nassistant: Answer 2"); expect(prompt).not.toContain("First"); expect(prompt).not.toContain("Context cleared");
	});

	it("gives Autopilot the goal and turns from after the marker", () => {
		const task = chat({ title: "T" }); clearConversationContext(task);
		task.messages.push(message("u2", "user", "New goal"), message("a2", "assistant", "Working on it"));
		const brief = autopilotBrief(task);
		expect(brief.goal).toBe("New goal");
		expect(JSON.stringify(brief.recent)).not.toContain("First");
	});

	it("resets the context meter: usage from before the marker no longer counts", () => {
		const usage = (id: string): AgentActivity => ({ id: `${id}:usage`, type: "usage", title: "Usage", text: JSON.stringify({ input_tokens: 150_000, contextTokens: 200_000 }) });
		const messages = [message("u1", "user", "First"), message("a1", "assistant", "Answer")];
		expect(latestTurnUsage(messages, [usage("u1")])).toHaveLength(1);
		const task = chat({ messages: [...messages] }); clearConversationContext(task);
		expect(latestTurnUsage(task.messages, [usage("u1")])).toEqual([]);
		task.messages.push(message("u2", "user", "Second"));
		expect(latestTurnUsage(task.messages, [usage("u1"), usage("u2")]).map(value => value.id)).toEqual(["u2:usage"]);
	});

	it("is a valid command, and only `/clear` on its own is the command", () => {
		expect(validateCommand({ type: "clear-context", id: "chat" })).toEqual({ type: "clear-context", id: "chat" });
		expect(() => validateCommand({ type: "clear-context" })).toThrow("Invalid id.");
		expect(isClearCommand(" /clear ")).toBe(true);
		expect(isClearCommand("/clear the cache please")).toBe(false);
		expect(isClearCommand("/clearer")).toBe(false);
	});

	it("starts the next turn on a fresh native session that sees none of the earlier turns, and survives a restart", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-clear-context-"));
		const prompts: string[] = [], sessions: (string | undefined)[] = [];
		const adapter = () => ({ run: async (task: Task, _cwd: string, text: string, callbacks: { onSession: (id: string) => void; onDelta: (id: string, text: string) => void }) => { prompts.push(text); sessions.push(task.nativeSessionId); callbacks.onSession(`session-${prompts.length}`); callbacks.onDelta("answer", `Answer ${prompts.length}`); }, cancel: async () => {} });
		let runtime = new WorkspaceRuntime(directory, adapter as never);
		let id = "";
		try {
			id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "chat" })).tasks[0].id;
			await runtime.command({ type: "send", id, text: "First" }); await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			expect(runtime.store.getTask(id).nativeSessionId).toBe("session-1");
			await runtime.command({ type: "clear-context", id });
			expect(runtime.store.getTask(id).nativeSessionId).toBeUndefined();
			await expect(runtime.command({ type: "clear-context", id })).rejects.toThrow("already clear");
			await runtime.command({ type: "send", id, text: "Second" }); await vi.waitFor(() => expect(prompts).toHaveLength(2)); await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			expect(sessions[1]).toBeUndefined();
			expect(prompts[1]).toBe("Second");
			expect(runtime.store.getTask(id).nativeSessionId).toBe("session-2");
			// Edit from here after a clear seeds the fresh session with what came after the marker only.
			await runtime.command({ type: "send", id, text: "Third" }); await vi.waitFor(() => expect(prompts).toHaveLength(3)); await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			const third = runtime.store.getTask(id).messages.findLast(value => value.role === "user")!;
			await runtime.command({ type: "rewind", id, messageId: third.id, resend: true });
			await vi.waitFor(() => expect(prompts).toHaveLength(4)); await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			expect(prompts[3]).toContain("user: Second\n\nassistant: Answer 2"); expect(prompts[3]).not.toContain("First");
		} finally { await runtime.close(); }
		runtime = new WorkspaceRuntime(directory, adapter as never);
		try {
			expect(runtime.store.getTask(id).messages.map(value => value.notice?.kind ?? value.text)).toEqual(["First", "Answer 1", "context-cleared", "Second", "Answer 2", "Third", "Answer 4"]);
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});
});
