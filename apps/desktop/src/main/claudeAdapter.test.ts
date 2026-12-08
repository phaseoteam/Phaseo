import { describe, expect, it, vi } from "vitest";
import type { Task } from "../shared/workspace";
const sdk = vi.hoisted(() => ({ query: vi.fn() }));
import { BackgroundWork } from "./backgroundWork";
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: sdk.query }));
vi.mock("./nativeProcess", () => ({ resolveNativeCommand: async () => ({ executable: "claude", prefix: [] }) }));
import { ClaudeAdapter, claudeQuestions } from "./claudeAdapter";
import { AgentInputRejectedError } from "./agentAdapter";
import { nativeMcpName, type McpConnection } from "../shared/mcp";
import { orchestrationInstructions } from "../shared/orchestration";

const task: Task = { id: "task", title: "Task", harness: "claude", model: "default", mode: "chat", status: "idle", pinned: false, archived: false, messages: [], queue: [], createdAt: "", updatedAt: "" };
describe("Claude SDK integration", () => {
	it("observes native agents without treating background shell jobs as agents", async () => {
		sdk.query.mockReturnValue(Object.assign((async function* () {
			yield { type: "system", subtype: "task_started", task_id: "bash", task_type: "local_bash", description: "Build" };
			yield { type: "system", subtype: "task_notification", task_id: "bash", status: "completed", summary: "Built" };
			yield { type: "system", subtype: "task_started", task_id: "agent", task_type: "local_agent", description: "Review" };
			yield { type: "system", subtype: "task_progress", task_id: "agent", description: "Review", summary: "Reading" };
			yield { type: "system", subtype: "task_notification", task_id: "agent", status: "completed", summary: "Findings" };
			yield { type: "result", subtype: "success", is_error: false, result: "Done" };
		})(), { close: vi.fn() }));
		const onActivity = vi.fn();
		await new ClaudeAdapter().run({ ...task, mode: "code" }, ".", "Review", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "accept", onActivity });
		expect(onActivity.mock.calls.map(([activity]) => activity.nativeAgent)).toEqual([{ id: "agent", status: "running" }, { id: "agent", status: "running" }, { id: "agent", status: "completed" }]);
	});
 it.each(["assistant", "local", "result"])("gates an explicit command until approval and refresh, retaining %s output", async output => {
  const order: string[] = []; const inputs: unknown[] = []; const close = vi.fn(); sdk.query.mockImplementation(({ prompt }) => { const admitted = prompt[Symbol.asyncIterator]().next().then((value: IteratorResult<unknown>) => { if (!value.done) { order.push("prompt"); inputs.push(value.value); } return value; }); return Object.assign((async function* () { await admitted; if (output === "assistant") yield { type: "assistant", parent_tool_use_id: null, session_id: "native", message: { id: "answer", content: [{ type: "text", text: "Owned reply" }] } }; if (output === "local") yield { type: "system", subtype: "local_command_output", uuid: "local", session_id: "native", content: "Owned local result" }; yield { type: "result", subtype: "success", is_error: false, result: "Owned result", uuid: "result", session_id: "native" }; })(), { supportedCommands: async () => { order.push("catalog"); return [{ name: "review" }]; }, reinitialize: async () => { order.push("refresh"); return { commands: [{ name: "review" }] }; }, close }); });
  const onDelta = vi.fn(), onActivity = vi.fn(); await new ClaudeAdapter().run(task, "/project", "handoff wrapper", { onDelta, onActivity, onSession: vi.fn(), onApproval: async () => { expect(inputs).toEqual([]); order.push("approval"); return "accept"; } }, undefined, [], { kind: "command", id: "review", name: "review", arguments: "target" });
  expect(order).toEqual(["catalog", "approval", "refresh", "prompt"]); expect(inputs[0]).toMatchObject({ message: { content: [{ type: "text", text: "/review target" }] } }); expect(close).toHaveBeenCalledOnce(); if (output === "assistant") { expect(onDelta).toHaveBeenCalledWith("answer", "Owned reply"); expect(onActivity).not.toHaveBeenCalled(); } else expect(onActivity).toHaveBeenCalledWith(expect.objectContaining({ title: "Native command result", text: output === "local" ? "Owned local result" : "Owned result" }));
 });
 it.each(["declined", "removed", "cancelled"])("retains native input before submission when a command is %s", async condition => {
  const inputs: unknown[] = []; const close = vi.fn(); let admitted!: Promise<IteratorResult<unknown>>; sdk.query.mockImplementation(({ prompt }) => { admitted = prompt[Symbol.asyncIterator]().next(); void admitted.then(value => { if (!value.done) inputs.push(value.value); }); return { supportedCommands: async () => [{ name: "review" }], reinitialize: async () => ({ commands: [] }), close }; }); const adapter = new ClaudeAdapter();
  await expect(adapter.run(task, "/project", "/review target", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => { if (condition === "cancelled") await adapter.cancel(); return condition === "declined" ? "decline" : "accept"; } }, undefined, [], { kind: "command", id: "review", name: "review", arguments: "target" })).rejects.toBeInstanceOf(AgentInputRejectedError); await admitted; expect(inputs).toEqual([]); expect(close).toHaveBeenCalledOnce();
 });

	it.each([[true, ["user"]], [undefined, ["user", "project", "local"]]] as const)("loads the repository's own settings, hooks and MCP servers only for a checkout the person opened (untrusted: %s)", async (untrustedCheckout, sources) => {
		sdk.query.mockReturnValue(Object.assign((async function* () { yield { type: "result", subtype: "success", is_error: false, result: "Done" }; })(), { close: vi.fn() }));
		await new ClaudeAdapter().run({ ...task, mode: "code", permissionMode: "full-access", ...(untrustedCheckout ? { untrustedCheckout } : {}) }, "/project", "Review", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "accept" });
		expect(sdk.query.mock.lastCall?.[0].options).toMatchObject({ settingSources: sources, permissionMode: "bypassPermissions" });
	});

	it("publishes todo progress only after successful foreground tool results", async () => {
		sdk.query.mockReturnValue(Object.assign((async function* () {
			for (const [id, parent, failed] of [["success", null, false], ["failure", null, true], ["child", "delegate", false]] as const) {
				yield { type: "assistant", parent_tool_use_id: parent, session_id: "native", message: { id, content: [{ type: "tool_use", id, name: "TodoWrite", input: { todos: [{ content: "Inspect", status: "completed" }, { content: "Verify", status: "pending" }] } }] } };
				yield { type: "user", parent_tool_use_id: parent, session_id: "native", message: { content: [{ type: "tool_result", tool_use_id: id, content: "Result", is_error: failed }] } };
			}
			yield { type: "result", subtype: "success", is_error: false, result: "Done" };
		})(), { close: vi.fn() }));
		const onActivity = vi.fn();
		await new ClaudeAdapter().run({ ...task, mode: "code" }, ".", "Plan", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "accept", onActivity });
		const plans = onActivity.mock.calls.map(([activity]) => activity).filter(activity => activity.type === "plan");
		expect(plans).toEqual([expect.objectContaining({ id: "todo-plan", steps: [{ text: "Inspect", status: "completed" }, { text: "Verify", status: "pending" }] })]);
	});

	it.each(["chat", "code"] as const)("routes MCP user forms through the SDK callback (%s)", async mode => {
		const onForm = vi.fn().mockResolvedValue({ name: "Small" });
		sdk.query.mockImplementation(({ options }) => Object.assign((async function* () {
			const result = await options.onElicitation({ serverName: "Fixture", message: "Scope", mode: "form", requestedSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } }, { signal: new AbortController().signal, requestId: "native-request" });
			expect(result).toEqual(mode === "chat" ? { action: "decline" } : { action: "accept", content: { name: "Small" } });
			yield { type: "result", subtype: "success", is_error: false, result: "Done" };
		})(), { close: vi.fn() }));
		await new ClaudeAdapter().run({ ...task, mode }, ".", "Start", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline", onForm });
		expect(onForm).toHaveBeenCalledTimes(mode === "chat" ? 0 : 1);
	});
	it.each(["chat", "code"] as const)("applies managed MCP connections with native tool permissions (%s)", async mode => {
		const server: McpConnection = { id: "00000000-0000-4000-8000-000000000001", name: "Fixture", enabled: true, transport: "stdio", executable: process.execPath, arguments: ["fixture.mjs"] }; const onApproval = vi.fn(async () => "decline" as const);
		sdk.query.mockImplementation(({ prompt, options }) => Object.assign((async function* () { if (typeof prompt !== "string") for await (const message of prompt) expect(message.message.content).toEqual([{type:"text",text:"Use tools"}]); expect(options.mcpServers).toEqual(mode === "chat" ? {} : { [nativeMcpName(server)]: { command: process.execPath, args: ["fixture.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } } }); const decision = await options.canUseTool(`mcp__${nativeMcpName(server)}__fixture`, {}); expect(decision.behavior).toBe("deny"); if (mode === "chat") { expect(options.strictMcpConfig).toBe(true); expect(onApproval).not.toHaveBeenCalled(); } else expect(onApproval).toHaveBeenCalledOnce(); yield {type:"result",subtype:"success",is_error:false,result:"Done"}; })(), { close: vi.fn(), mcpServerStatus: async () => [{ name: nativeMcpName(server), status: "connected" }] }));
		await new ClaudeAdapter([server]).run({ ...task, mode }, ".", "Use tools", { onDelta: vi.fn(), onSession: vi.fn(), onApproval });
	});
	it.each(["chat", "code"] as const)("admits the orchestration server with shared guidance and its own approvals (%s)", async mode => {
		const user: McpConnection = { id: "00000000-0000-4000-8000-000000000001", name: "Fixture", enabled: true, transport: "http", url: "https://example.invalid/mcp" };
		const orchestration: McpConnection = { id: "00000000-0000-4000-8000-000000000002", name: "Phaseo orchestration", enabled: true, orchestration: true, transport: "http", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer owned" } };
		const onApproval = vi.fn(async () => "decline" as const);
		sdk.query.mockImplementation(({ prompt, options }) => Object.assign((async function* () {
			if (typeof prompt !== "string") for await (const message of prompt) void message;
			expect(Object.keys(options.mcpServers)).toEqual(mode === "chat" ? [nativeMcpName(orchestration)] : [nativeMcpName(user), nativeMcpName(orchestration)]);
			expect(options.systemPrompt).toContain(orchestrationInstructions);
			if (mode === "chat") expect(options).toMatchObject({ tools: ["AskUserQuestion"], strictMcpConfig: true });
			expect((await options.canUseTool(`mcp__${nativeMcpName(orchestration)}__delegate_task`, { prompt: "Inspect" })).behavior).toBe("allow");
			expect((await options.canUseTool("Bash", { command: "ls" })).behavior).toBe("deny");
			expect(onApproval).toHaveBeenCalledTimes(mode === "chat" ? 0 : 1);
			yield { type: "result", subtype: "success", is_error: false, result: "Done" };
		})(), { close: vi.fn(), mcpServerStatus: async () => [user, orchestration].map(server => ({ name: nativeMcpName(server), status: "connected" })) }));
		await new ClaudeAdapter([user, orchestration]).run({ ...task, mode }, ".", "Delegate", { onDelta: vi.fn(), onSession: vi.fn(), onApproval });
	});
	it("does not submit a prompt when managed MCP setup fails", async () => {
		const server: McpConnection = { id: "00000000-0000-4000-8000-000000000001", name: "Fixture", enabled: true, transport: "http", url: "https://example.invalid/mcp" }; let input: AsyncIterable<unknown> | undefined; const close=vi.fn();
		sdk.query.mockImplementation(({prompt})=>{input=prompt;return Object.assign((async function*(){yield {type:"result",subtype:"success",is_error:false,result:"Unexpected"};})(),{close,mcpServerStatus:async()=>[{name:nativeMcpName(server),status:"failed",error:"token=secret"}]});});
		await expect(new ClaudeAdapter([server]).run({...task,mode:"code"},".","Do not send",{onDelta:vi.fn(),onSession:vi.fn(),onApproval:async()=>"decline"})).rejects.toThrow("could not connect"); expect(close).toHaveBeenCalled(); const submitted=[]; for await(const message of input!) submitted.push(message); expect(submitted).toEqual([]);
	});
	it("passes image bytes through a structured native user message", async () => {
		const received: unknown[] = [];
		sdk.query.mockImplementation(({ prompt }) => Object.assign((async function* () { for await (const message of prompt) received.push(message); yield { type: "result", subtype: "success", is_error: false, result: "Done" }; })(), { close: vi.fn() }));
		await new ClaudeAdapter().run(task, ".", "Describe", { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" }, undefined, [{ id: "image", taskId: "task", name: "image.png", kind: "image", mimeType: "image/png", size: 3, filePath: "/image", dataUrl: "data:image/png;base64,YWJj" }]);
		expect(received).toEqual([expect.objectContaining({ type: "user", message: { role: "user", content: [{ type: "text", text: "Describe" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } }] } })]);
	});
	it("returns question answers through the SDK permission seam", async () => {
		sdk.query.mockImplementation(({ options }) => Object.assign((async function* () {
			const decision = await options.canUseTool("AskUserQuestion", { questions: [{ header: "Scope", question: "Which scope?", options: [{ label: "Small", description: "One file" }], multiSelect: false }] });
			expect(decision.updatedInput.answers).toEqual({ "Which scope?": "Small" });
			yield { type: "result", subtype: "success", is_error: false, result: "Done" };
		})(), { close: vi.fn() }));
		const onQuestion = vi.fn(async () => ({ "0": ["Small"] }));
		await new ClaudeAdapter().run({ ...task, mode: "plan" }, ".", "Plan", { onDelta: () => {}, onSession: () => {}, onApproval: async () => "decline", onQuestion });
		expect(onQuestion).toHaveBeenCalledWith([expect.objectContaining({ id: "0", question: "Which scope?", isOther: true })]);
	});
	it("maps AskUserQuestion explicitly, keeping previews and skipping malformed entries", () => {
		expect(claudeQuestions([{ header: "", question: "Which?", options: [{ label: "A", description: "First", preview: "# A" }, { label: " " }], multiSelect: true }, { question: " " }, null])).toEqual([
			{ id: "0", header: "Question 1", question: "Which?", options: [{ label: "A", description: "First", preview: "# A" }], isOther: true, multiSelect: true },
		]);
	});
	it.each(["accept", "revise", "decline"] as const)("turns ExitPlanMode into a proposed plan (%s)", async outcome => {
		const onApproval = vi.fn(async () => "accept" as const);
		const onPlan = vi.fn(async () => outcome === "accept" ? { decision: "accept" as const } : { decision: "decline" as const, ...(outcome === "revise" ? { feedback: "Add tests first." } : {}) });
		sdk.query.mockImplementation(({ options }) => Object.assign((async function* () {
			expect(options.permissionMode).toBe("plan");
			const decision = await options.canUseTool("ExitPlanMode", { plan: "# Plan\n\n1. Build it" });
			if (outcome === "accept") expect(decision).toEqual({ behavior: "allow", updatedInput: { plan: "# Plan\n\n1. Build it" }, updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }] });
			else expect(decision).toEqual({ behavior: "deny", message: outcome === "revise" ? expect.stringContaining("Add tests first.") : expect.stringContaining("did not approve") });
			yield { type: "result", subtype: "success", is_error: false, result: "Done" };
		})(), { close: vi.fn() }));
		await new ClaudeAdapter().run({ ...task, mode: "plan", permissionMode: "full-access" }, ".", "Plan", { onDelta: vi.fn(), onSession: vi.fn(), onApproval, onPlan });
		expect(onPlan).toHaveBeenCalledExactlyOnceWith("# Plan\n\n1. Build it"); expect(onApproval).not.toHaveBeenCalled();
	});
	it("streams text once and preserves native session identity", async () => {
		const close = vi.fn();
		const execution = Object.assign((async function* () {
			yield { type: "stream_event", session_id: "native", parent_tool_use_id: null, event: { type: "message_start", message: { id: "response" } } };
			yield { type: "stream_event", session_id: "native", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } } };
			yield { type: "assistant", session_id: "native", parent_tool_use_id: null, message: { id: "response", content: [{ type: "text", text: "Hello" }] } };
			yield { type: "result", subtype: "success", is_error: false, result: "Hello" };
		})(), { close });
		sdk.query.mockReturnValue(execution);
		const onDelta = vi.fn(); const onSession = vi.fn();
		await new ClaudeAdapter().run(task, ".", "Hi", { onDelta, onSession, onApproval: async () => "decline" });
		expect(onDelta).toHaveBeenCalledExactlyOnceWith("response", "Hello"); expect(onSession).toHaveBeenCalledWith("native"); expect(close).toHaveBeenCalled();
		expect(sdk.query.mock.lastCall![0].options.tools).toEqual(["AskUserQuestion"]);
	});
	it("surfaces provider failures instead of claiming completion", async () => {
		sdk.query.mockReturnValue(Object.assign((async function* () { yield { type: "result", subtype: "error_during_execution", errors: ["Failed"] }; })(), { close: vi.fn() }));
		await expect(new ClaudeAdapter().run(task, ".", "Hi", { onDelta: () => {}, onSession: () => {}, onApproval: async () => "decline" })).rejects.toThrow("Failed");
	});
	it("passes per-model settings: effort, fast mode, the 1M context suffix and Ultrathink", async () => {
		const calls: { prompt: unknown; options: Record<string, unknown> }[] = [];
		sdk.query.mockImplementation(({ prompt, options }) => { calls.push({ prompt, options }); return Object.assign((async function* () { yield { type: "result", subtype: "success", is_error: false, result: "Done" }; })(), { close: vi.fn() }); });
		const callbacks = { onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" as const };
		await new ClaudeAdapter().run({ ...task, model: "claude-opus-5-5", modelOptions: { effort: "high", fastMode: true } }, ".", "Plan it", callbacks);
		expect(calls[0].options).toMatchObject({ model: "claude-opus-5-5[1m]", effort: "high", settings: { fastMode: true } });
		await new ClaudeAdapter().run({ ...task, model: "claude-fable-5-1", modelOptions: { effort: "ultrathink", contextWindow: "200k" } }, ".", "Plan it", callbacks);
		expect(calls[1].options).toMatchObject({ model: "claude-fable-5-1" });
		expect(calls[1].options.effort).toBeUndefined();
		expect(calls[1].prompt).toBe("Ultrathink:\nPlan it");
	});
	it("keeps its input open while a background task it waits on runs, and takes the answer it gives when the task ends", async () => {
		const orchestration: McpConnection = { id: "00000000-0000-4000-8000-000000000002", name: "Phaseo orchestration", enabled: true, orchestration: true, transport: "http", url: "http://127.0.0.1:1/mcp" };
		const background = new BackgroundWork(), events: string[] = [];
		sdk.query.mockImplementation(({ prompt }) => Object.assign((async function* () {
			const input = prompt[Symbol.asyncIterator]();
			await input.next();
			const closed = input.next().then(() => events.push("input closed"));
			yield { type: "system", subtype: "task_started", task_id: "build", task_type: "local_bash", description: "Build" };
			expect(background.wait(["build", "other"])).toEqual({ matched: ["build"], unmatched: ["other"] });
			yield { type: "result", subtype: "success", is_error: false, result: "Started the build" };
			await new Promise(resolve => setTimeout(resolve, 0));
			events.push("after first result");
			yield { type: "system", subtype: "task_notification", task_id: "build", status: "completed", summary: "Built" };
			yield { type: "assistant", parent_tool_use_id: null, session_id: "native", message: { id: "late", content: [{ type: "text", text: "The build passed." }] } };
			yield { type: "result", subtype: "success", is_error: false, result: "The build passed." };
			await closed;
		})(), { close: vi.fn(), mcpServerStatus: async () => [{ name: nativeMcpName(orchestration), status: "connected" }] }));
		const onDelta = vi.fn();
		await new ClaudeAdapter([orchestration]).run({ ...task, mode: "code" }, ".", "Build it", { onDelta, onSession: vi.fn(), onApproval: async () => "accept", background });
		expect(events).toEqual(["after first result", "input closed"]);
		expect(onDelta).toHaveBeenCalledWith("late", "The build passed.");
	});

	describe("when the saved conversation no longer exists", () => {
		const history: Task["messages"] = [{ id: "m1", role: "user", text: "Earlier question", createdAt: "" }, { id: "m1:a", role: "assistant", text: "Earlier answer", createdAt: "" }, { id: "m2", role: "user", text: "Next step", createdAt: "" }];
		const resumed: Task = { ...task, nativeSessionId: "dead", messages: history };
		const missingResult = { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: "replacement", errors: ["No conversation found with session ID: dead"] };
		const answered = (id: string) => Object.assign((async function* () {
			yield { type: "system", subtype: "init", session_id: id };
			yield { type: "assistant", session_id: id, parent_tool_use_id: null, message: { id: "reply", content: [{ type: "text", text: "Carrying on" }] } };
			yield { type: "result", subtype: "success", is_error: false, result: "Carrying on", session_id: id };
		})(), { close: vi.fn() });
		it.each(["result", "stderr"])("sends the same message once to a fresh session with the conversation so far (%s)", async via => {
			sdk.query.mockReset();
			sdk.query.mockImplementationOnce(({ options }) => Object.assign((async function* () {
				if (via === "result") { yield missingResult; return; }
				options.stderr("No conversation found with session ID: dead\n"); throw new Error("Claude Code process exited with code 1");
			})(), { close: vi.fn() }));
			sdk.query.mockImplementationOnce(() => answered("fresh"));
			const onDelta = vi.fn(), onSession = vi.fn(), onSessionReset = vi.fn();
			await new ClaudeAdapter().run(resumed, ".", "Next step", { onDelta, onSession, onSessionReset, onApproval: async () => "decline" });
			expect(sdk.query).toHaveBeenCalledTimes(2);
			expect(sdk.query.mock.calls[0][0].options.resume).toBe("dead");
			const retry = sdk.query.mock.calls[1][0];
			expect(retry.options.resume).toBeUndefined();
			expect(retry.prompt).toContain("<prior-conversation>\nuser: Earlier question\n\nassistant: Earlier answer\n</prior-conversation>");
			expect(retry.prompt.split("Next step")).toHaveLength(2);
			expect(retry.prompt.endsWith("Current request:\nNext step")).toBe(true);
			// The dead session id is dropped, never replaced by the failed resume's, and the fresh one is kept.
			expect(onSessionReset).toHaveBeenCalledOnce();
			expect(onSession.mock.calls.flat()).toEqual(["fresh", "fresh", "fresh"]);
			expect(onDelta).toHaveBeenCalledExactlyOnceWith("reply", "Carrying on");
		});
		it("returns a native action to the queue instead of running it again", async () => {
			sdk.query.mockReset();
			sdk.query.mockReturnValue(Object.assign((async function* () { yield missingResult; })(), { supportedCommands: async () => [{ name: "review" }], reinitialize: async () => ({ commands: [{ name: "review" }] }), close: vi.fn() }));
			const onSessionReset = vi.fn();
			await expect(new ClaudeAdapter().run(resumed, ".", "/review target", { onDelta: vi.fn(), onSession: vi.fn(), onSessionReset, onApproval: async () => "accept" }, undefined, [], { kind: "command", id: "review", name: "review", arguments: "target" })).rejects.toBeInstanceOf(AgentInputRejectedError);
			expect(sdk.query).toHaveBeenCalledOnce(); expect(onSessionReset).toHaveBeenCalledOnce();
		});
		it("drops a fresh session whose CLI stopped before init during recovery, but leaves ordinary first-turn failures alone", async () => {
			const unwritten = () => Object.assign((async function* () { yield { type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: "unwritten", errors: ["Startup failed"] }; })(), { close: vi.fn() });
			sdk.query.mockReset();
			sdk.query.mockReturnValueOnce(unwritten());
			const onSessionReset = vi.fn(async () => []);
			await expect(new ClaudeAdapter().run(task, ".", "Hi", { onDelta: vi.fn(), onSession: vi.fn(), onSessionReset, onApproval: async () => "decline" })).rejects.toThrow("Startup failed");
			expect(onSessionReset).not.toHaveBeenCalled();
			sdk.query.mockReturnValueOnce(Object.assign((async function* () { yield missingResult; })(), { close: vi.fn() })).mockReturnValueOnce(unwritten());
			await expect(new ClaudeAdapter().run(resumed, ".", "Next step", { onDelta: vi.fn(), onSession: vi.fn(), onSessionReset, onApproval: async () => "decline" })).rejects.toThrow("Startup failed");
			// Once for the missing conversation, once for the fresh session that was never written.
			expect(onSessionReset).toHaveBeenCalledTimes(2);
		});
		it("ends a /compact quietly, with nothing to compact, so the queued message starts the fresh session", async () => {
			sdk.query.mockReset();
			sdk.query.mockReturnValue(Object.assign((async function* () { yield missingResult; })(), { close: vi.fn() }));
			const onSessionReset = vi.fn(async () => []), onActivity = vi.fn();
			await new ClaudeAdapter().run(resumed, ".", "/compact", { onDelta: vi.fn(), onSession: vi.fn(), onSessionReset, onActivity, onApproval: async () => "decline" });
			expect(sdk.query).toHaveBeenCalledOnce(); expect(onSessionReset).toHaveBeenCalledOnce();
			expect(onActivity).toHaveBeenCalledWith(expect.objectContaining({ type: "compaction", title: "Nothing to compact", status: "completed" }));
		});
		it("hands over the most recent messages that fit when the conversation is over the handoff limit", async () => {
			sdk.query.mockReset();
			sdk.query.mockReturnValueOnce(Object.assign((async function* () { yield missingResult; })(), { close: vi.fn() })).mockReturnValueOnce(answered("fresh"));
			const long: Task = { ...resumed, messages: [{ id: "old", role: "user", text: "x".repeat(150_000), createdAt: "" }, ...history] };
			await new ClaudeAdapter().run(long, ".", "Next step", { onDelta: vi.fn(), onSession: vi.fn(), onSessionReset: async () => [], onApproval: async () => "decline" });
			const prompt = sdk.query.mock.calls[1][0].prompt as string;
			expect(prompt).not.toContain("xxxx"); expect(prompt).toContain("the 1 earliest were left out to fit");
			expect(prompt).toContain("assistant: Earlier answer"); expect(prompt.endsWith("Current request:\nNext step")).toBe(true);
		});
		it("sends the conversation's files to the fresh session", async () => {
			sdk.query.mockReset();
			const inputs: unknown[] = [];
			sdk.query.mockReturnValueOnce(Object.assign((async function* () { yield missingResult; })(), { close: vi.fn() }));
			sdk.query.mockImplementationOnce(({ prompt }) => Object.assign((async function* () { for await (const value of prompt) { inputs.push(value); break; } yield* answered("fresh"); })(), { close: vi.fn() }));
			const earlier = { id: "image", taskId: "task", name: "image.png", kind: "image" as const, mimeType: "image/png", size: 3, filePath: "/image", dataUrl: "data:image/png;base64,YWJj" };
			await new ClaudeAdapter().run(resumed, ".", "Next step", { onDelta: vi.fn(), onSession: vi.fn(), onSessionReset: async () => [earlier], onApproval: async () => "decline" });
			expect(inputs[0]).toMatchObject({ message: { content: [{ type: "text" }, { type: "image", source: { data: "YWJj" } }] } });
		});
	});
});
