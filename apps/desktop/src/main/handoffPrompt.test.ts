import { describe, expect, it } from "vitest";
import { WorkspaceStore } from "./workspaceStore";
import { handoffPrompt } from "./handoffPrompt";
import { validateCommand, type Task } from "../shared/workspace";

describe("cross-harness handoff", () => {
	it("copies visible conversation without carrying account credentials or native session state", () => {
		const store = new WorkspaceStore(":memory:");
		try {
			const source = store.apply({ type: "create-task", harness: "codex", mode: "chat", model: "default" });
			source.messages = [{ id: "message", role: "user", text: "Prior context", createdAt: "" }]; source.nativeSessionId = "native"; source.status = "completed"; store.saveTask(source);
			const handoff = store.apply(validateCommand({ type: "handoff", id: source.id, harness: "claude", mode: "chat", model: "default" }) as { type: "handoff"; id: string; harness: "claude"; mode: "chat"; model: string });
			expect(handoff.messages).toEqual(source.messages); expect(handoff.handoffFrom).toBe("codex"); expect(handoff.parentId).toBe(source.id);
			expect(handoff.nativeSessionId).toBeUndefined(); expect(handoff.nativeForkFrom).toBeUndefined(); expect(handoff.accountId).toBeUndefined();
			handoff.messages.push({ id: "next", role: "user", text: "Continue", createdAt: "" });
			expect(handoffPrompt(handoff, "Continue")).toContain("user: Prior context");
			expect(handoffPrompt({ ...handoff, nativeSessionId: "new-native" }, "Continue")).toBe("Continue");
			expect(handoffPrompt({ ...handoff, harness: "phaseo" }, "Continue")).toBe("Continue");
			expect(store.getTask(source.id).messages).toHaveLength(1);
			source.status = "running"; store.saveTask(source);
			expect(() => store.apply({ type: "handoff", id: source.id, harness: "claude", mode: "chat", model: "default" })).toThrow("Stop");
		} finally { store.close(); }
	});
	it("fits a long conversation only when asked, and says when every earlier message was left out", () => {
		const task = { id: "t", title: "T", harness: "claude", model: "default", mode: "chat", status: "idle", pinned: false, archived: false, queue: [], createdAt: "", updatedAt: "", handoffFrom: "claude", messages: [{ id: "a", role: "user", text: "x".repeat(150_000), createdAt: "" }, { id: "b", role: "user", text: "Now", createdAt: "" }] } as const satisfies Task;
		expect(() => handoffPrompt(task, "Now")).toThrow("too large");
		const fitted = handoffPrompt(task, "Now", { fit: true });
		expect(fitted).toContain("Its 1 earlier message was left out"); expect(fitted).not.toContain("xxxx"); expect(fitted.endsWith("Current request:\nNow")).toBe(true);
	});
	it("hands over only what came after the latest /clear, also when fitting", () => {
		const task = { id: "t", title: "T", harness: "claude", model: "default", mode: "chat", status: "idle", pinned: false, archived: false, queue: [], createdAt: "", updatedAt: "", handoffFrom: "claude", messages: [{ id: "a", role: "user", text: "Before the clear", createdAt: "" }, { id: "c", role: "user", text: "Context cleared", notice: { kind: "context-cleared", summary: "Context cleared", outcome: "updated" }, createdAt: "" }, { id: "d", role: "user", text: "After the clear", createdAt: "" }, { id: "b", role: "user", text: "Now", createdAt: "" }] } as const satisfies Task;
		const fitted = handoffPrompt(task, "Now", { fit: true });
		expect(fitted).toContain("user: After the clear"); expect(fitted).not.toContain("Before the clear");
	});
});
