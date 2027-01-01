import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { UserBrowserTools } from "../shared/userBrowser";
import type { BrowserAgentTools } from "../shared/browserAgent";
import { WorkspaceRuntime } from "./workspaceRuntime";

describe("which browsers a chat gets by default", () => {
	it("gives Your browser to API-model chats once a browser is paired, and keeps it from Claude and Codex unless allowed", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-your-browser-"));
		const runtime = new WorkspaceRuntime(directory);
		let paired = false;
		runtime.browserTools = () => ({}) as BrowserAgentTools;
		runtime.userBrowserTools = () => ({}) as UserBrowserTools;
		runtime.userBrowserPaired = () => paired;
		try {
			// An API-model chat needs an account to be created, so it starts as a Codex chat and moves to Phaseo's own agent.
			const create = async (harness: "phaseo" | "claude" | "codex") => {
				const before = new Set(runtime.store.getOverview().tasks.map(task => task.id));
				const { tasks } = await runtime.command({ type: "create-task", harness: harness === "phaseo" ? "codex" : harness, model: "model", mode: "code" });
				const id = tasks.find(task => !before.has(task.id))!.id;
				if (harness === "phaseo") { const task = runtime.store.getTask(id); task.harness = "phaseo"; runtime.store.saveTask(task); }
				return id;
			};
			const save = (browser: Partial<ReturnType<typeof runtime.store.getPreferences>["browser"]>) => { const preferences = runtime.store.getPreferences(); runtime.store.savePreferences({ ...preferences, browser: { ...preferences.browser, ...browser } }); };
			const offered = (id: string) => { const tools = runtime.threadTools(id); return { builtin: Boolean(tools.browser), yours: Boolean(tools.userBrowser) }; };
			const api = await create("phaseo"), claude = await create("claude"), codex = await create("codex");
			// Nothing paired yet: Phaseo's browser only, so chats don't carry tools they can't use.
			expect(offered(api)).toEqual({ builtin: true, yours: false });
			paired = true;
			expect(offered(api)).toEqual({ builtin: true, yours: true });
			expect(offered(claude)).toEqual({ builtin: true, yours: false });
			expect(offered(codex)).toEqual({ builtin: true, yours: false });
			save({ yourBrowser: { ...runtime.store.getPreferences().browser.yourBrowser, nativeAgents: true } });
			expect(offered(claude)).toEqual({ builtin: true, yours: true });
			// Your browser alone keeps its tools before pairing: they tell the agent how to pair one.
			paired = false;
			save({ agentBrowser: "yours" });
			expect(offered(api)).toEqual({ builtin: false, yours: true });
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
	}, 30000);
});
