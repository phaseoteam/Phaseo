import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentInputRejectedError, type AgentAdapter } from "./agentAdapter";
import { WorkspaceRuntime } from "./workspaceRuntime";

describe("Claude chats whose saved conversation is gone", () => {
	it("answer the message once in a fresh session with the conversation's files, and keep a returned message for the next turn", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "phaseo-claude-runtime-"));
		const seen: { session?: string; text: string; files: string[] }[] = [];
		let reject = false;
		const adapter: AgentAdapter = { cancel: async () => {}, run: async (task, _cwd, text, callbacks, _account, attachments = []) => {
			const entry = { session: task.nativeSessionId, text, files: attachments.map(value => value.id) }; seen.push(entry);
			if (!task.nativeSessionId) { callbacks.onSession("dead"); callbacks.onDelta("first", "First answer"); return; }
			// The adapter found the saved conversation gone.
			entry.files = (await callbacks.onSessionReset!()).map(value => value.id);
			if (reject) throw new AgentInputRejectedError("The saved Claude conversation no longer exists.");
			callbacks.onSession("fresh"); callbacks.onDelta("second", "Second answer");
		} };
		const runtime = new WorkspaceRuntime(root, () => adapter);
		try {
			const id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "chat" })).tasks[0].id;
			const file = path.join(root, "notes.txt"); writeFileSync(file, "Notes");
			const attachment = await runtime.attachments.import(id, file);
			await runtime.command({ type: "send", id, text: "Hello", attachments: [attachment.id] });
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			await runtime.command({ type: "send", id, text: "Again" });
			await vi.waitFor(() => expect(seen).toHaveLength(2));
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			let task = runtime.store.getTask(id);
			expect(task.nativeSessionId).toBe("fresh"); expect(task.handoffFrom).toBe("claude");
			// The fresh session gets the earlier message's file, as a handoff does.
			expect(seen[1].files).toEqual([attachment.id]);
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
	it("let a queued message start the fresh session after an automatic /compact finds the conversation gone", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "phaseo-claude-compact-"));
		const seen: { session?: string; text: string }[] = [];
		const adapter: AgentAdapter = { cancel: async () => {}, run: async (task, _cwd, text, callbacks) => {
			seen.push({ session: task.nativeSessionId, text });
			// As ClaudeAdapter does for /compact on a missing session: clear it and end quietly.
			if (text === "/compact") { await callbacks.onSessionReset!(); return; }
			callbacks.onSession("fresh"); callbacks.onDelta("reply", "Answer");
		} };
		const runtime = new WorkspaceRuntime(root, () => adapter);
		try {
			const id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "chat" })).tasks[0].id;
			const task = runtime.store.getTask(id); task.nativeSessionId = "dead"; task.status = "completed"; task.messages = [{ id: "m0", role: "user", text: "x".repeat(150_000), createdAt: "" }, { id: "m1", role: "user", text: "Earlier", createdAt: "" }, { id: "m1:a", role: "assistant", text: "Earlier answer", createdAt: "" }]; task.queue = [{ id: "c", text: "/compact", createdAt: "" }, { id: "q", text: "Next", createdAt: "" }]; runtime.store.saveTask(task);
			await runtime.command({ type: "send", id, text: "Later" });
			await vi.waitFor(() => expect(seen).toHaveLength(3));
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			expect(seen[0]).toEqual({ session: "dead", text: "/compact" });
			// The next message starts fresh, with the most recent conversation that fits the handoff limit.
			expect(seen[1].session).toBeUndefined(); expect(seen[1].text).toContain("assistant: Earlier answer"); expect(seen[1].text).toContain("the 1 earliest were left out to fit"); expect(seen[1].text).not.toContain("xxxx"); expect(seen[1].text.endsWith("Current request:\nNext")).toBe(true);
			expect(runtime.store.getTask(id).nativeSessionId).toBe("fresh"); expect(runtime.store.getTask(id).sessionLost).toBeUndefined();
			// Once a new session is saved, the next turn resumes it with no handoff.
			expect(seen[2].text).toBe("Later");
		} finally { await runtime.close(); rmSync(root, { recursive: true, force: true }); }
	});
	it("carry this request's files first, then the most recent older files that fit the cap, skipping ones that don't", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "phaseo-claude-files-"));
		const seen: string[][] = [];
		const adapter: AgentAdapter = { cancel: async () => {}, run: async (task, _cwd, _text, callbacks) => {
			if (task.nativeSessionId) seen.push((await callbacks.onSessionReset!()).map(value => value.id));
			callbacks.onSession("fresh"); callbacks.onDelta("reply", "Answer");
		} };
		const runtime = new WorkspaceRuntime(root, () => adapter);
		try {
			const id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "chat" })).tasks[0].id;
			const file = (name: string) => { const value = path.join(root, name); writeFileSync(value, name); return runtime.attachments.import(id, value); };
			const [oldest, first, second, current] = [await file("oldest.txt"), await file("first.txt"), await file("second.txt"), await file("current.txt")];
			// Two earlier files the chat records as 60 MB each: together over the 100 MB cap.
			const large = (attachment: typeof first) => [{ ...attachment, size: 60 * 1024 * 1024 }];
			const task = runtime.store.getTask(id); task.nativeSessionId = "dead"; task.status = "completed";
			task.messages = [{ id: "m0", role: "user", text: "Zero", attachments: [oldest], createdAt: "" }, { id: "m0:a", role: "assistant", text: "Ok", createdAt: "" }, { id: "m1", role: "user", text: "One", attachments: large(first), createdAt: "" }, { id: "m1:a", role: "assistant", text: "Ok", createdAt: "" }, { id: "m2", role: "user", text: "Two", attachments: large(second), createdAt: "" }, { id: "m2:a", role: "assistant", text: "Ok", createdAt: "" }];
			runtime.store.saveTask(task);
			await runtime.command({ type: "send", id, text: "Now", attachments: [current.id] });
			await vi.waitFor(() => expect(runtime.store.getTask(id).messages.at(-1)?.text).toBe("Answer"));
			// The 60 MB first file no longer fits after second, but the small oldest one still does.
			expect(seen).toEqual([[current.id, second.id, oldest.id]]);
		} finally { await runtime.close(); rmSync(root, { recursive: true, force: true }); }
	});
	it("carry only the files after the latest /clear", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "phaseo-claude-clear-"));
		const seen: { text: string; files: string[] }[] = [];
		const adapter: AgentAdapter = { cancel: async () => {}, run: async (task, _cwd, text, callbacks) => {
			if (task.nativeSessionId) seen.push({ text, files: (await callbacks.onSessionReset!()).map(value => value.id) });
			callbacks.onSession("fresh"); callbacks.onDelta("reply", "Answer");
		} };
		const runtime = new WorkspaceRuntime(root, () => adapter);
		try {
			const id = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "chat" })).tasks[0].id;
			const file = (name: string) => { const value = path.join(root, name); writeFileSync(value, name); return runtime.attachments.import(id, value); };
			const [before, after] = [await file("before.txt"), await file("after.txt")];
			const task = runtime.store.getTask(id); task.status = "completed";
			task.messages = [{ id: "m1", role: "user", text: "Before the clear", attachments: [before], createdAt: "" }, { id: "m1:a", role: "assistant", text: "Ok", createdAt: "" }];
			runtime.store.saveTask(task);
			await runtime.command({ type: "clear-context", id });
			const cleared = runtime.store.getTask(id); cleared.nativeSessionId = "dead";
			cleared.messages.push({ id: "m2", role: "user", text: "After the clear", attachments: [after], createdAt: "" }, { id: "m2:a", role: "assistant", text: "Ok", createdAt: "" });
			runtime.store.saveTask(cleared);
			await runtime.command({ type: "send", id, text: "Now" });
			await vi.waitFor(() => expect(runtime.store.getTask(id).messages.at(-1)?.text).toBe("Answer"));
			expect(seen[0].files).toEqual([after.id]);
		} finally { await runtime.close(); rmSync(root, { recursive: true, force: true }); }
	});
});
