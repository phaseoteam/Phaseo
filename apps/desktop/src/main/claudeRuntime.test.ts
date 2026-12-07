import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentInputRejectedError, type AgentAdapter } from "./agentAdapter";
import { WorkspaceRuntime } from "./workspaceRuntime";

describe("Claude chats whose saved conversation is gone", () => {
	it("answer the message once in a fresh session, and keep a returned message for the next turn", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "phaseo-claude-runtime-"));
		const seen: { session?: string; text: string }[] = [];
		let reject = false;
		const adapter: AgentAdapter = { cancel: async () => {}, run: async (task, _cwd, text, callbacks) => {
			seen.push({ session: task.nativeSessionId, text });
			if (!task.nativeSessionId) { callbacks.onSession("dead"); callbacks.onDelta("first", "First answer"); return; }
			// The adapter found the saved conversation gone.
			callbacks.onSessionReset?.();
			if (reject) throw new AgentInputRejectedError("The saved Claude conversation no longer exists.");
			callbacks.onSession("fresh"); callbacks.onDelta("second", "Second answer");
		} };
		const runtime = new WorkspaceRuntime(root, () => adapter);
		try {
			const id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "chat" })).tasks[0].id;
			await runtime.command({ type: "send", id, text: "Hello" });
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			await runtime.command({ type: "send", id, text: "Again" });
			await vi.waitFor(() => expect(seen).toHaveLength(2));
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			let task = runtime.store.getTask(id);
			expect(task.nativeSessionId).toBe("fresh"); expect(task.handoffFrom).toBe("claude");
			expect(task.messages.map(message => [message.role, message.text])).toEqual([["user", "Hello"], ["assistant", "First answer"], ["user", "Again"], ["assistant", "Second answer"]]);
			// A message the adapter hands back (a native action) returns to the queue, with no empty turn, and the next turn starts fresh.
			const saved = runtime.store.getTask(id); saved.nativeSessionId = "dead"; runtime.store.saveTask(saved);
			reject = true;
			await runtime.command({ type: "send", id, text: "Third" });
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("failed"));
			task = runtime.store.getTask(id);
			expect(task.nativeSessionId).toBeUndefined();
			expect(task.messages.map(message => message.text)).toEqual(["Hello", "First answer", "Again", "Second answer"]);
			expect(task.queue.map(message => message.text)).toEqual(["Third"]);
		} finally { await runtime.close(); rmSync(root, { recursive: true, force: true }); }
	});
});
