import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { WorkspaceStore } from "./workspaceStore";
import { validateCommand } from "../shared/workspace";

describe("existing conversation settings", () => {
	it("persists initial effort through creation, handoff, import and database reopening", () => {
		const directory=mkdtempSync(path.join(tmpdir(),"phaseo-initial-effort-")),filename=path.join(directory,"workspace.sqlite");let store=new WorkspaceStore(filename);
		try {
			const source=store.apply({type:"create-task",harness:"codex",model:"native",mode:"plan",reasoningEffort:"high"});
			const destination=store.apply({type:"handoff",id:source.id,harness:"codex",model:"other",mode:"code",reasoningEffort:"low"});
			const imported=store.importTask({type:"create-task",harness:"codex",model:"native",mode:"chat",reasoningEffort:"medium"},{title:"Imported",messages:[],createdAt:"2026-10-04T00:00:00Z"},[]);
			store.close();store=new WorkspaceStore(filename);
			expect(store.getTask(source.id).reasoningEffort).toBe("high");expect(store.getTask(destination.id)).toMatchObject({reasoningEffort:"low",parentId:source.id});expect(store.getTask(imported.id).reasoningEffort).toBe("medium");
			expect(store.apply({type:"create-task",harness:"codex",model:"custom",mode:"code"}).reasoningEffort).toBeUndefined();
		} finally {store.close();rmSync(directory,{recursive:true,force:true});}
	});
	it("rejects malformed initial effort and unsupported harnesses before creating tasks", () => {
		const store=new WorkspaceStore(":memory:");try {
			for(const type of ["create-task","handoff"])for(const reasoningEffort of [42,"bad\0value","x".repeat(101)])expect(()=>validateCommand({type,id:"source",harness:"codex",model:"native",mode:"plan",reasoningEffort})).toThrow("reasoning effort");
			expect(()=>store.apply({type:"create-task",harness:"claude",model:"default",mode:"code",reasoningEffort:"high"})).toThrow("initial reasoning");expect(store.getOverview().tasks).toHaveLength(0);
		}finally{store.close();}
	});
	it("passes initial reasoning effort to the first native turn", async () => {
		const directory=mkdtempSync(path.join(tmpdir(),"phaseo-effort-turn-")),run=vi.fn(async()=>{}),runtime=new WorkspaceRuntime(directory,()=>({run,cancel:async()=>{}}));
		try {const created=await runtime.command({type:"create-task",harness:"codex",model:"native",mode:"plan",reasoningEffort:"high"});await runtime.command({type:"send",id:created.tasks[0].id,text:"Plan"});await vi.waitFor(()=>expect(run).toHaveBeenCalledOnce());expect(run.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({reasoningEffort:"high",model:"native",mode:"plan"})]));}
		finally{await runtime.close();rmSync(directory,{recursive:true,force:true});}
	});

	it("persists ACP mode selections and rejects unsupported harnesses and malformed IPC", () => {
		const store = new WorkspaceStore(":memory:");
		try {
			store.saveAgent({ id: "agent", name: "Fixture", executable: "/fixture", arguments: [] });
			const task = store.apply({ type: "create-task", harness: "acp", agentId: "agent", model: "default", mode: "plan" });
			store.apply({ type: "update-task", id: task.id, nativeMode: "analysis" }); expect(store.getTask(task.id)).toMatchObject({ nativeMode: "analysis", mode: "plan" }); expect(store.apply({ type: "fork", id: task.id }).nativeMode).toBe("analysis");
			const codex = store.apply({ type: "create-task", harness: "codex", model: "default", mode: "code" }); expect(() => store.apply({ type: "update-task", id: codex.id, nativeMode: "analysis" })).toThrow("ACP");
			for (const nativeMode of [42, "bad\0mode", "x".repeat(1001)]) expect(() => validateCommand({ type: "update-task", id: task.id, nativeMode })).toThrow("native mode");
		} finally { store.close(); }
	});
	it("resets model-specific effort when models change and rejects unsupported harnesses", () => {
		const store = new WorkspaceStore(":memory:"); try {
			const task = store.apply({ type: "create-task", harness: "codex", model: "first", mode: "chat" }); store.apply({ type: "update-task", id: task.id, reasoningEffort: "high" }); expect(store.getTask(task.id).reasoningEffort).toBe("high");
			store.apply({ type: "update-task", id: task.id, model: "second" }); expect(store.getTask(task.id).reasoningEffort).toBe(""); const fork=store.apply({type:"fork",id:task.id}); expect(fork.reasoningEffort).toBe("");
			const claude=store.apply({type:"create-task",harness:"claude",model:"default",mode:"chat"}); expect(()=>store.apply({type:"update-task",id:claude.id,reasoningEffort:"high"})).toThrow("does not offer");
			for(const reasoningEffort of [42,"x".repeat(101),"bad\0value"]) expect(()=>validateCommand({type:"update-task",id:task.id,reasoningEffort})).toThrow();
		} finally { store.close(); }
	});
	it("allows only advertised ACP reasoning choices and resets them when models change", () => {
		const store = new WorkspaceStore(":memory:");
		try {
			store.saveAgent({ id: "agent", name: "Fixture", executable: "/fixture", arguments: [] });
			const task = store.apply({ type: "create-task", harness: "acp", agentId: "agent", model: "default", mode: "plan" });
			expect(() => store.apply({ type: "update-task", id: task.id, reasoningEffort: "low" })).toThrow("does not offer");
			task.nativeModels = [{ id: "first", name: "First", default: true, reasoningEfforts: [{ id: "low", description: "Low" }] }, { id: "second", name: "Second" }]; store.saveTask(task);
			store.apply({ type: "update-task", id: task.id, reasoningEffort: "low" }); expect(store.getTask(task.id).reasoningEffort).toBe("low");
			expect(() => store.apply({ type: "update-task", id: task.id, model: "second", reasoningEffort: "low" })).toThrow("does not offer");
			store.apply({ type: "update-task", id: task.id, model: "second" }); expect(store.getTask(task.id).reasoningEffort).toBeUndefined();
		} finally { store.close(); }
	});
	it("uses changed settings on the next turn while preserving native identity and blocking active changes", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-task-settings-")); let release!: () => void; const turn = new Promise<void>(resolve => { release = resolve; });
		const run = vi.fn(async () => { await turn; }); const runtime = new WorkspaceRuntime(directory, () => ({ run, cancel: async () => { release(); } }));
		try {
			const created = await runtime.command({ type: "create-task", harness: "codex", model: "default", mode: "plan" }); const task = runtime.store.getTask(created.tasks[0].id); task.nativeSessionId = "native-session"; task.messages = [{ id: "history", role: "user", text: "Previous", createdAt: "" }]; runtime.store.saveTask(task);
			await runtime.command({ type: "update-task", id: task.id, model: "new-model", mode: "code" }); await runtime.command({ type: "send", id: task.id, text: "Implement" }); await vi.waitFor(() => expect(run).toHaveBeenCalled());
			expect(run.mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ model: "new-model", mode: "code", nativeSessionId: "native-session", messages: expect.arrayContaining([expect.objectContaining({ id: "history" })]) })]));
			await expect(runtime.command({ type: "update-task", id: task.id, model: "other" })).rejects.toThrow("stop"); expect(runtime.store.getTask(task.id).model).toBe("new-model"); release(); await vi.waitFor(() => expect(runtime.store.getTask(task.id).status).toBe("completed"));
		} finally { release(); await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});
	it("validates settings and rejects archived edits and implicit Phaseo models", () => {
		for (const update of [{ model: "" }, { model: 42 }, { mode: "unsafe" }]) expect(() => validateCommand({ type: "update-task", id: "task", ...update })).toThrow();
		const store = new WorkspaceStore(":memory:"); try {
			const task = store.apply({ type: "create-task", harness: "codex", model: "default", mode: "chat" }); store.apply({ type: "update-task", id: task.id, archived: true }); expect(() => store.apply({ type: "update-task", id: task.id, mode: "code" })).toThrow("Restore");
			task.harness = "phaseo"; task.archived = false; store.saveTask(task); expect(() => store.apply({ type: "update-task", id: task.id, model: "default" })).toThrow("Choose a model");
		} finally { store.close(); }
	});
});

describe("project agents", () => {
	it("refuses to start or hand off a chat on an agent its project turned off", () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-project-agents-")), store = new WorkspaceStore(path.join(directory, "workspace.sqlite"));
		try {
			const project = store.addProject(directory);
			store.saveProject({ ...project, settings: { disabledHarnesses: ["codex"] } });
			expect(() => store.apply({ type: "create-task", projectId: project.id, harness: "codex", model: "native", mode: "code" })).toThrow("turned off for this project");
			const source = store.apply({ type: "create-task", projectId: project.id, harness: "claude", model: "default", mode: "code" });
			expect(() => store.apply({ type: "handoff", id: source.id, projectId: project.id, harness: "codex", model: "native", mode: "code" })).toThrow("turned off for this project");
			expect(store.apply({ type: "create-task", harness: "codex", model: "native", mode: "chat" }).harness).toBe("codex");
		} finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
	});
});

describe("Antigravity", () => {
	it("accepts chats, handoffs and native profiles", () => {
		expect(() => validateCommand({ type: "create-task", harness: "antigravity", model: "default", mode: "code" })).not.toThrow();
		expect(() => validateCommand({ type: "handoff", id: "source", harness: "antigravity", model: "default", mode: "code" })).not.toThrow();
		expect(() => validateCommand({ type: "add-account", name: "Personal", harness: "antigravity", kind: "native" })).not.toThrow();
		expect(() => validateCommand({ type: "add-account", name: "Key", harness: "antigravity", kind: "api", apiKey: "k" })).toThrow("Invalid account type");
	});
});
