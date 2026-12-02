import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Account } from "../shared/workspace";
import type { AgentAdapter } from "./agentAdapter";
import { WorkspaceRuntime } from "./workspaceRuntime";

describe("Antigravity chats in the runtime", () => {
	it("keeps the profile a chat started without an account first ran on", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "phaseo-antigravity-runtime-"));
		const used: (string | undefined)[] = [];
		const adapter: AgentAdapter = { run: async (_task, _cwd, _text, callbacks, account?: Account) => { used.push(account?.id); callbacks.onDelta("assistant", "Done"); }, cancel: async () => {} };
		const runtime = new WorkspaceRuntime(root, () => adapter);
		try {
			let state = await runtime.command({ type: "add-account", name: "First", harness: "antigravity", kind: "native" });
			state = await runtime.command({ type: "add-account", name: "Second", harness: "antigravity", kind: "native" });
			for (const account of state.accounts) runtime.store.saveAccount({ ...account, configured: true });
			const first = runtime.store.getAccounts().find(account => account.name === "First")!;
			const id = (await runtime.command({ type: "create-task", harness: "antigravity", model: "default", mode: "code" })).tasks[0].id;
			await runtime.command({ type: "send", id, text: "Hello" });
			await vi.waitFor(() => expect(runtime.store.getTask(id).status).toBe("completed"));
			expect(runtime.store.getTask(id).accountId).toBe(first.id);
			// Signed out later: the chat stays on its profile rather than resuming in another one.
			runtime.store.saveAccount({ ...first, configured: false });
			await runtime.command({ type: "send", id, text: "Again" });
			await vi.waitFor(() => expect(used).toHaveLength(2));
			expect(used).toEqual([first.id, first.id]);
		} finally { await runtime.close(); rmSync(root, { recursive: true, force: true }); }
	});
});
