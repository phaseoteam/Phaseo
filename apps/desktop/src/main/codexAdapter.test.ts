import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { Task } from "../shared/workspace";

const native = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("./nativeProcess", () => ({ spawnNative: native.spawn }));
import { CodexAdapter, codexAsyncQuestions, codexQuestions } from "./codexAdapter";
import { AgentInputRejectedError } from "./agentAdapter";
import { nativeMcpName, type McpConnection } from "../shared/mcp";
import { orchestrationInstructions } from "../shared/orchestration";

function fixture(onRequest: (packet: { id: number; method: string; params: Record<string, unknown> }, send: (value: unknown) => void) => void) {
	const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
	let buffer = "";
	child.stdin.on("data", chunk => {
		buffer += chunk.toString();
		let index: number;
		while ((index = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
			const packet = JSON.parse(line);
			onRequest(packet, value => child.stdout.write(`${JSON.stringify(value)}\n`));
		}
	});
	native.spawn.mockResolvedValue(child); return child;
}
const task: Task = { id: "task", title: "Task", harness: "codex", model: "default", mode: "code", status: "idle", pinned: false, archived: false, messages: [], queue: [], createdAt: "", updatedAt: "" };

describe("Codex native integration", () => {
	it("sends only a catalog-advertised speed and explicitly resets default speed", async () => {
		for (const serviceTier of ["fast", ""]) {
			let tier: unknown;
			fixture((packet, send) => {
				if (packet.method === "initialize") send({ id: packet.id, result: {} });
				if (packet.method === "model/list") send({ id: packet.id, result: { data: [{ model: "default", displayName: "Default", isDefault: true, serviceTiers: [{ id: "fast", name: "Fast", description: "Fast responses" }] }], nextCursor: null } });
				if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
				if (packet.method === "turn/start") { tier = packet.params.serviceTier; send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
			});
			await new CodexAdapter().run({ ...task, serviceTier }, ".", "Hello", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" });
			expect(tier).toBe(serviceTier || "default");
		}
	});
	it("rejects a speed removed from the native catalog before starting a turn", async () => {
		const requests: string[] = [];
		fixture((packet, send) => { requests.push(packet.method); if (packet.method === "initialize") send({ id: packet.id, result: {} }); if (packet.method === "model/list") send({ id: packet.id, result: { data: [{ model: "default", isDefault: true }], nextCursor: null } }); });
		await expect(new CodexAdapter().run({ ...task, serviceTier: "fast" }, ".", "Hello", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" })).rejects.toThrow("no longer offers");
		expect(requests).not.toContain("turn/start");
	});

	it("admits native skills with fresh catalog checks and structured native input", async () => {
		const cwd = process.cwd(), skillPath = `${cwd}/SKILL.md`, requests: string[] = []; let input: unknown;
		fixture((packet, send) => {
			requests.push(packet.method);
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "skills/list") send({ id: packet.id, result: { data: [{ cwd, errors: [], skills: [{ name: "review", path: skillPath, enabled: true, description: "Review" }] }] } });
			if (packet.method === "turn/start") { input = packet.params.input; send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
		});
		await new CodexAdapter().run(task, cwd, "/skill:review target", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => { requests.push("approval"); return "accept"; } }, undefined, [], { kind: "skill", name: "review", id: skillPath, arguments: "target" });
		expect(requests.filter(value => ["skills/list", "approval", "turn/start"].includes(value))).toEqual(["skills/list", "approval", "skills/list", "turn/start"]);
		expect(input).toEqual([{ type: "skill", name: "review", path: skillPath }, { type: "text", text: "target", text_elements: [] }]);
	});
	it("retains input when an approved native skill disappears", async () => {
		const cwd = process.cwd(), skillPath = `${cwd}/SKILL.md`; let checks = 0; const turns: unknown[] = [];
		const child = fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "skills/list") send({ id: packet.id, result: { data: [{ cwd, errors: [], skills: checks++ ? [] : [{ name: "review", path: skillPath, enabled: true }] }] } });
			if (packet.method === "turn/start") turns.push(packet);
		});
		await expect(new CodexAdapter().run(task, cwd, "target", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "accept" }, undefined, [], { kind: "skill", name: "review", id: skillPath, arguments: "target" })).rejects.toBeInstanceOf(AgentInputRejectedError);
		expect(turns).toEqual([]); expect(child.kill).toHaveBeenCalled();
	});
	it("retains structured native plan updates and ignores other threads and turns", async () => {
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "turn/start") {
				send({ method: "turn/started", params: { threadId: "native", turn: { id: "turn" } } });
				for (const [threadId, turnId] of [["foreign", "turn"], ["native", "old"], ["native", "turn"]]) send({ method: "turn/plan/updated", params: { threadId, turnId, explanation: "Plan", plan: [{ step: "Inspect", status: "inProgress" }] } });
				send({ id: packet.id, result: { turn: { id: "turn" } } });
				send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } });
			}
		});
		const onActivity = vi.fn();
		await new CodexAdapter().run(task, ".", "Plan", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline", onActivity });
		expect(onActivity).toHaveBeenCalledTimes(1);
		expect(onActivity).toHaveBeenCalledWith(expect.objectContaining({ id: "plan", explanation: "Plan", steps: [{ text: "Inspect", status: "in_progress" }] }));
	});

	it("answers MCP forms for the exact native thread and rejects foreign requests", async () => {
		let finish: (() => void) | undefined; const replies: unknown[] = [];
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "turn/start") {
				send({ id: packet.id, result: { turn: { id: "turn" } } });
				for (const threadId of ["native", "foreign"]) send({ id: threadId, method: "mcpServer/elicitation/request", params: { threadId, serverName: "Fixture", message: "Scope", mode: "form", requestedSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } });
				finish = () => send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } });
			}
			if (["native", "foreign"].includes(String(packet.id))) replies.push(packet);
		});
		const onForm = vi.fn().mockResolvedValue({ name: "Small" }); const execution = new CodexAdapter().run(task, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline", onForm });
		await vi.waitFor(() => expect(replies).toHaveLength(2));
		expect(replies).toContainEqual(expect.objectContaining({ id: "native", result: { action: "accept", content: { name: "Small" }, _meta: null } }));
		expect(replies).toContainEqual(expect.objectContaining({ id: "foreign", error: expect.objectContaining({ message: "MCP request belongs to another task." }) }));
		expect(onForm).toHaveBeenCalledOnce(); finish!(); await execution;
	});
	it("maps request_user_input fields explicitly, including own and secret answers", () => {
		expect(codexQuestions([{ id: "token", header: "", question: "API token?", isSecret: true, options: null }, { id: "pick", header: "Pick", question: "Which?", isOther: false, options: [{ label: "A", description: "First" }, { label: " " }], extra: true }])).toEqual([
			{ id: "token", header: "Question 1", question: "API token?", options: [], isOther: true, isSecret: true },
			{ id: "pick", header: "Pick", question: "Which?", options: [{ label: "A", description: "First" }], isOther: false, isSecret: false },
		]);
		expect(() => codexQuestions([{ header: "No id", question: "?" }])).toThrow();
		expect(codexAsyncQuestions({ type: "agentMessage", delivery: "async", questions: [{ title: "Ship now?", options: ["Yes", "No"] }, { title: " " }] })).toEqual([{ id: "0", header: "Question", question: "Ship now?", options: [{ label: "Yes" }, { label: "No" }], isOther: true }]);
		expect(codexAsyncQuestions({ type: "agentMessage", questions: [{ title: "Ship now?" }] })).toBeUndefined();
	});
	it("asks async questions once, to be answered by message, and puts tool-call approvals on the approval card", async () => {
		const replies: unknown[] = [];
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "turn/start") {
				send({ method: "turn/started", params: { threadId: "native", turn: { id: "turn" } } });
				send({ id: packet.id, result: { turn: { id: "turn" } } });
				const item = { id: "ask", type: "agentMessage", text: "Two questions", delivery: "async", questions: [{ title: "Ship now?", options: ["Yes", "No"] }] };
				for (const method of ["item/started", "item/completed", "item/completed"]) send({ method, params: { threadId: "native", turnId: "turn", item } });
				send({ id: "approval", method: "mcpServer/elicitation/request", params: { threadId: "native", serverName: "github", message: "Allow GitHub?", mode: "form", requestedSchema: { type: "object", properties: {} }, _meta: { codex_approval_kind: "mcp_tool_call", persist: "always" } } });
			}
			if (String(packet.id) === "approval") { replies.push(packet); send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
		});
		const onQuestion = vi.fn(async () => ({})); const onApproval = vi.fn(async () => "always" as const); const onForm = vi.fn();
		await new CodexAdapter().run(task, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval, onQuestion, onForm });
		expect(onQuestion).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ question: "Ship now?" })], { responseMode: "message" });
		expect(onApproval).toHaveBeenCalledWith("Allow github?", "Allow GitHub?", { always: "Always allow" }); expect(onForm).not.toHaveBeenCalled();
		expect(replies).toEqual([expect.objectContaining({ result: { action: "accept", content: {}, _meta: { persist: "always" } } })]);
	});
	it.each(["start", "resume", "fork"])("configures MCP before submitting a %s turn", async operation => {
		const connection: McpConnection = { id: "12345678-1234-1234-1234-123456789abc", name: "Fixture", enabled: true, transport: "http", url: "https://example.com/mcp" }; const methods: string[] = [];
		fixture((packet, send) => {
			methods.push(packet.method);
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === `thread/${operation}`) { expect(packet.params.config).toEqual({ [`mcp_servers.${nativeMcpName(connection)}`]: { url: connection.url, enabled: true } }); send({ id: packet.id, result: { thread: { id: "native" } } }); }
			if (packet.method === "mcpServerStatus/list") { expect(packet.params.threadId).toBe("native"); expect(methods).not.toContain("turn/start"); send({ id: packet.id, result: { data: [{ name: nativeMcpName(connection), runtimeStatus: "connected" }], nextCursor: null } }); }
			if (packet.method === "turn/start") { send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
		});
		await new CodexAdapter([connection]).run({ ...task, ...(operation === "resume" ? { nativeSessionId: "source" } : operation === "fork" ? { nativeForkFrom: "source" } : {}) }, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" });
		expect(methods.indexOf("mcpServerStatus/list")).toBeLessThan(methods.indexOf("turn/start"));
	});
	it("starts only the orchestration server in Chat with the shared developer instructions", async () => {
		const user: McpConnection = { id: "12345678-1234-1234-1234-123456789abc", name: "Fixture", enabled: true, transport: "http", url: "https://example.com/mcp" };
		const orchestration: McpConnection = { id: "12345678-1234-1234-1234-123456789abd", name: "Phaseo orchestration", enabled: true, orchestration: true, transport: "http", url: "http://127.0.0.1:1/mcp" };
		const waited: string[][] = [];
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") { const config = packet.params.config as Record<string, { enabled?: boolean }> & { developer_instructions?: string }; expect(config.developer_instructions).toBe(orchestrationInstructions); expect(config[`mcp_servers.${nativeMcpName(user)}`].enabled).toBe(false); expect(config[`mcp_servers.${nativeMcpName(orchestration)}`].enabled).toBe(true); send({ id: packet.id, result: { thread: { id: "native" } } }); }
			if (packet.method === "mcpServerStatus/list") { waited.push([nativeMcpName(orchestration)]); send({ id: packet.id, result: { data: [{ name: nativeMcpName(orchestration), runtimeStatus: "connected" }], nextCursor: null } }); }
			if (packet.method === "turn/start") { send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
		});
		await new CodexAdapter([user, orchestration]).run({ ...task, mode: "chat" }, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" });
		expect(waited).toHaveLength(1);
	});
	it("reports failed MCP as confirmed rejection without submitting input", async () => {
		const connection: McpConnection = { id: "12345678-1234-1234-1234-123456789abc", name: "Fixture", enabled: true, transport: "http", url: "https://example.com/mcp" }; const methods: string[] = [];
		fixture((packet, send) => { methods.push(packet.method); if (packet.method === "initialize") send({ id: packet.id, result: {} }); if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } }); if (packet.method === "mcpServerStatus/list") send({ id: packet.id, result: { data: [{ name: nativeMcpName(connection), runtimeStatus: "failed" }], nextCursor: null } }); });
		await expect(new CodexAdapter([connection]).run(task, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" })).rejects.toBeInstanceOf(AgentInputRejectedError); expect(methods).not.toContain("turn/start");
	});
	it.each(["supported", "unsupported", ""])("validates model-specific reasoning before execution (%s)", async effort => {
		const methods: string[] = [];
		fixture((packet, send) => { methods.push(packet.method); if(packet.method==="initialize") send({id:packet.id,result:{}}); if(packet.method==="model/list") send({id:packet.id,result:{data:[{model:"default-model",displayName:"Model",isDefault:true,defaultReasoningEffort:"supported",supportedReasoningEfforts:[{reasoningEffort:"supported",description:"Native option"}]}],nextCursor:null}}); if(packet.method==="thread/start") send({id:packet.id,result:{thread:{id:"native"}}}); if(packet.method==="turn/start") {expect(packet.params.effort).toBe("supported");send({id:packet.id,result:{turn:{id:"turn"}}});send({method:"turn/completed",params:{threadId:"native",turn:{id:"turn",status:"completed"}}});} });
		const run=new CodexAdapter().run({...task,reasoningEffort:effort},".","Start",{onDelta:vi.fn(),onSession:vi.fn(),onApproval:async()=>"decline"}); if(effort!=="unsupported") await run; else {await expect(run).rejects.toThrow("does not support");expect(methods).not.toContain("turn/start");expect(methods).not.toContain("thread/start");}
	});
	it("rejects steering precondition errors and approvals for unrelated threads", async () => {
		let complete: (() => void) | undefined; let response: unknown;
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "turn/start") { send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ id: "foreign", method: "item/fileChange/requestApproval", params: { threadId: "other", reason: "Foreign edit" } }); complete = () => send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
			if (packet.method === "turn/steer") send({ id: packet.id, error: { code: -32602, message: "Turn changed" } });
			if (String(packet.id) === "foreign") response = packet;
		});
		const onApproval = vi.fn(); const adapter = new CodexAdapter(); const execution = adapter.run(task, ".", "Start", { onDelta: () => {}, onSession: () => {}, onApproval });
		await vi.waitFor(() => expect(complete).toBeDefined()); await expect(adapter.steer({ id: "instruction", text: "Change direction", createdAt: "" }, [])).rejects.toMatchObject({ constructor: expect.any(Function), message: "Turn changed" });
		await vi.waitFor(() => expect(response).toMatchObject({ error: { message: "Approval belongs to another task." } })); expect(onApproval).not.toHaveBeenCalled(); complete!(); await execution;
	});
	it("names command and file-change approvals by the action, not the protocol method", async () => {
		const answered: string[] = [];
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "turn/start") { send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ id: "command", method: "item/commandExecution/requestApproval", params: { threadId: "native", command: "git status" } }); send({ id: "files", method: "item/fileChange/requestApproval", params: { threadId: "native", reason: "Edit hello.py" } }); }
			if (String(packet.id) === "command" || String(packet.id) === "files") { answered.push(String(packet.id)); if (answered.length === 2) send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
		});
		const onApproval = vi.fn(async () => "accept" as const);
		await new CodexAdapter().run(task, ".", "Start", { onDelta: () => {}, onSession: () => {}, onApproval });
		expect(onApproval).toHaveBeenCalledWith("command", "git status");
		expect(onApproval).toHaveBeenCalledWith("file changes", "Edit hello.py");
	});
	it("steers the exact active turn with a stable client message identity", async () => {
		let complete: (() => void) | undefined;
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "turn/start") { send({ id: packet.id, result: { turn: { id: "turn" } } }); complete = () => send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
			if (packet.method === "turn/steer") { expect(packet.params).toMatchObject({ threadId: "native", expectedTurnId: "turn", clientUserMessageId: "instruction", input: [{ type: "text", text: "Change direction", text_elements: [] }] }); send({ id: packet.id, result: { turnId: "turn" } }); }
		});
		const adapter = new CodexAdapter(); const execution = adapter.run(task, ".", "Start", { onDelta: () => {}, onSession: () => {}, onApproval: async () => "decline" });
		await vi.waitFor(() => expect(complete).toBeDefined()); await adapter.steer({ id: "instruction", text: "Change direction", createdAt: "" }, []);
		complete!(); await execution; await expect(adapter.steer({ id: "late", text: "Late", createdAt: "" }, [])).rejects.toThrow("not ready");
	});
	it("initializes, streams native output, and waits for the completed turn", async () => {
		const methods: string[] = [];
		const child = fixture((packet, send) => {
			methods.push(packet.method);
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/start") send({ id: packet.id, result: { thread: { id: "native" } } });
			if (packet.method === "turn/start") {
				expect(packet.params.input).toEqual([{ type: "text", text: "Hello", text_elements: [] }, { type: "localImage", path: "/image.png" }]);
				send({ id: packet.id, result: { turn: { id: "turn" } } });
				send({ method: "item/agentMessage/delta", params: { threadId: "other", itemId: "a", delta: "Ignored" } });
				send({ method: "item/agentMessage/delta", params: { threadId: "native", itemId: "a", delta: "Hello" } });
				send({ method: "item/completed", params: { threadId: "native", item: { id: "command", type: "commandExecution", command: "git status", aggregatedOutput: "clean", status: "completed" } } });
				send({ method: "item/reasoning/summaryTextDelta", params: { threadId: "native", itemId: "reasoning", delta: "Checking" } });
				send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } });
			}
		});
		const onDelta = vi.fn(); const onSession = vi.fn(); const onActivity = vi.fn();
		await new CodexAdapter().run(task, ".", "Hello", { onDelta, onSession, onActivity, onApproval: async () => "decline" }, undefined, [{ id: "image", taskId: "task", name: "image.png", kind: "image", mimeType: "image/png", size: 3, filePath: "/image.png", dataUrl: "data:image/png;base64,YWJj" }]);
		expect(methods).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
		expect(onDelta).toHaveBeenCalledExactlyOnceWith("a", "Hello");
		expect(onSession).toHaveBeenCalledWith("native"); expect(child.kill).toHaveBeenCalled();
		expect(onActivity).toHaveBeenCalledWith(expect.objectContaining({ title: "git status", text: "clean", status: "completed" }));
		expect(onActivity).toHaveBeenCalledWith(expect.objectContaining({ type: "reasoning", text: "Checking", append: true }));
	});
	it.each([["thread/start", {}], ["thread/resume", { nativeSessionId: "saved" }], ["thread/fork", { nativeForkFrom: "source" }]] as const)("loads the thread at the selected reasoning effort (%s), keeping MCP config", async (load, session) => {
		const connection: McpConnection = { id: "12345678-1234-1234-1234-123456789abc", name: "Fixture", enabled: true, transport: "http", url: "https://example.com/mcp" };
		const configs: Record<string, unknown>[] = [];
		const models = { data: [{ model: "default-model", displayName: "Model", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }, { reasoningEffort: "high", description: "" }] }], nextCursor: null };
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "model/list") send({ id: packet.id, result: models });
			if (packet.method.startsWith("thread/")) { expect(packet.method).toBe(load); configs.push(packet.params.config as Record<string, unknown>); send({ id: packet.id, result: { thread: { id: "native" } } }); }
			if (packet.method === "mcpServerStatus/list") send({ id: packet.id, result: { data: [{ name: nativeMcpName(connection), runtimeStatus: "connected" }], nextCursor: null } });
			if (packet.method === "turn/start") { expect(packet.params.effort).toBe("high"); send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
		});
		await new CodexAdapter([connection]).run({ ...task, ...session, reasoningEffort: "high" }, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" });
		expect(configs[0]).toMatchObject({ model_reasoning_effort: "high", [`mcp_servers.${nativeMcpName(connection)}`]: { enabled: true } });
		// No effort selected leaves the thread's config alone.
		fixture((packet, send) => {
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method.startsWith("thread/")) { configs.push(packet.params.config as Record<string, unknown>); send({ id: packet.id, result: { thread: { id: "native" } } }); }
			if (packet.method === "turn/start") { send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ method: "turn/completed", params: { threadId: "native", turn: { id: "turn", status: "completed" } } }); }
		});
		await new CodexAdapter().run({ ...task, ...session }, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" });
		expect(configs[1]).toBeUndefined();
	});
	it("uses native forks rather than presenting visible history as a resumed session", async () => {
		const methods: string[] = [];
		fixture((packet, send) => {
			methods.push(packet.method);
			if (packet.method === "initialize") send({ id: packet.id, result: {} });
			if (packet.method === "thread/fork") { expect(packet.params.threadId).toBe("source"); send({ id: packet.id, result: { thread: { id: "fork" } } }); }
			if (packet.method === "turn/start") { send({ id: packet.id, result: { turn: { id: "turn" } } }); send({ method: "turn/completed", params: { threadId: "fork", turn: { id: "turn", status: "completed" } } }); }
		});
		await new CodexAdapter().run({ ...task, nativeForkFrom: "source" }, ".", "Continue", { onDelta: () => {}, onSession: () => {}, onApproval: async () => "decline" });
		expect(methods).toContain("thread/fork");
	});
});
