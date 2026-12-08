import { EventEmitter } from "node:events";
import type * as ChildProcessModule from "node:child_process";
import { PassThrough, Readable, Writable } from "node:stream";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { agent, ndJsonStream } from "@agentclientprotocol/sdk";
import type { Task } from "../shared/workspace";
const native = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof ChildProcessModule>(), spawn: native.spawn }));
import { AcpAdapter } from "./acpAdapter";
import { AgentInputRejectedError } from "./agentAdapter";
import { antigravityToolStatus } from "./antigravityAdapter";

const task: Task = { id: "task", title: "Task", harness: "antigravity", model: "default", mode: "code", status: "idle", pinned: false, archived: false, messages: [], queue: [], createdAt: "", updatedAt: "" };
const callbacks = () => ({ onDelta: vi.fn(), onSession: vi.fn(), onApproval: async () => "decline" as const });
function fakeChild() {
	const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
	native.spawn.mockReturnValue(child);
	return child;
}
const stream = (child: ReturnType<typeof fakeChild>) => ndJsonStream(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin) as ReadableStream<Uint8Array>);

describe("ACP adapter options", () => {
	it("keeps writes and terminals on the agent, accepts protocol 2 and resumes without replay", async () => {
		const child = fakeChild();
		const initialize = vi.fn(), resumed = vi.fn(), loaded = vi.fn();
		const connection = agent({ name: "fixture" })
			.onRequest("initialize", ({ params }) => { initialize(params); return { protocolVersion: 2, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } }; })
			.onRequest("session/resume", ({ params }) => { resumed(params.sessionId); return {}; })
			.onRequest("session/load", () => { loaded(); return {}; })
			.onRequest("session/prompt", () => ({ stopReason: "end_turn" }))
			.connect(stream(child));
		try {
			await new AcpAdapter({ id: "antigravity", name: "Antigravity", executable: "agy", arguments: [] }, [], undefined, { protocolVersions: [1, 2], clientTools: false, resume: "resume" }).run({ ...task, nativeSessionId: "saved" }, tmpdir(), "Hello", callbacks());
			expect(initialize.mock.calls[0][0].clientCapabilities).toMatchObject({ fs: { readTextFile: true, writeTextFile: false }, terminal: false });
			expect(resumed).toHaveBeenCalledWith("saved"); expect(loaded).not.toHaveBeenCalled();
		} finally { connection.close(); }
	});

	it("rejects protocol 2 by default", async () => {
		const child = fakeChild();
		const connection = agent({ name: "fixture" }).onRequest("initialize", () => ({ protocolVersion: 2, agentCapabilities: {} })).connect(stream(child));
		try { await expect(new AcpAdapter({ id: "agent", name: "Agent", executable: "agent", arguments: [] }).run({ ...task, harness: "acp" }, tmpdir(), "Hello", callbacks())).rejects.toThrow("unsupported ACP protocol"); }
		finally { connection.close(); }
	});

	it("runs the start hook before a session opens and lets its rejection through", async () => {
		const child = fakeChild();
		const sessions = vi.fn();
		const connection = agent({ name: "fixture" }).onRequest("initialize", ({ params }) => ({ protocolVersion: params.protocolVersion, agentCapabilities: {} })).onRequest("session/new", () => { sessions(); return { sessionId: "native" }; }).connect(stream(child));
		try {
			await expect(new AcpAdapter({ id: "agent", name: "Agent", executable: "agent", arguments: [] }, [], undefined, { afterInitialize: async () => { throw new AgentInputRejectedError("Sign in first."); } }).run(task, tmpdir(), "Hello", callbacks())).rejects.toThrow("Sign in first.");
			expect(sessions).not.toHaveBeenCalled();
		} finally { connection.close(); }
	});

	it("hands the prompt result to the outcome check, which can fail an end_turn", async () => {
		const child = fakeChild();
		const connection = agent({ name: "fixture" }).onRequest("initialize", ({ params }) => ({ protocolVersion: params.protocolVersion, agentCapabilities: {} })).onRequest("session/new", () => ({ sessionId: "native" })).onRequest("session/prompt", () => ({ stopReason: "end_turn", usage: { totalTokens: 15, inputTokens: 10, outputTokens: 5 } })).connect(stream(child));
		const seen = vi.fn();
		try {
			await expect(new AcpAdapter({ id: "agent", name: "Agent", executable: "agent", arguments: [] }, [], undefined, { promptOutcome: async (sessionId, promptId) => result => { seen(sessionId, typeof promptId, result.usage); throw new Error("Antigravity usage limit reached."); } }).run(task, tmpdir(), "Hello", callbacks())).rejects.toThrow("usage limit reached");
			expect(seen).toHaveBeenCalledWith("native", "string", expect.objectContaining({ inputTokens: 10, outputTokens: 5 }));
		} finally { connection.close(); }
	});

	it("lets Antigravity mark a shell command that exited non-zero as failed, and leaves other agents alone", async () => {
		const run = async (options?: { toolStatus: typeof antigravityToolStatus }) => {
			const child = fakeChild();
			const connection = agent({ name: "fixture" }).onRequest("initialize", ({ params }) => ({ protocolVersion: params.protocolVersion, agentCapabilities: {} })).onRequest("session/new", () => ({ sessionId: "native" }))
				.onRequest("session/prompt", async ({ client }) => {
					await client.notify("session/update", { sessionId: "native", update: { sessionUpdate: "tool_call", toolCallId: "cmd", title: "test -f missing.txt", kind: "execute", status: "in_progress", rawInput: { CommandLine: "test -f missing.txt" } } });
					await client.notify("session/update", { sessionId: "native", update: { sessionUpdate: "tool_call_update", toolCallId: "cmd", status: "completed", rawOutput: { combined_output: "", exit_code: 1 } } });
					// A later update without a status keeps the failure.
					await client.notify("session/update", { sessionId: "native", update: { sessionUpdate: "tool_call_update", toolCallId: "cmd" } });
					return { stopReason: "end_turn" };
				}).connect(stream(child));
			const onActivity = vi.fn();
			try { await new AcpAdapter({ id: "agent", name: "Agent", executable: "agent", arguments: [] }, [], undefined, options).run(task, tmpdir(), "Hello", { ...callbacks(), onActivity }); }
			finally { connection.close(); }
			return onActivity.mock.calls.map(([activity]) => activity.status);
		};
		expect(await run({ toolStatus: antigravityToolStatus })).toEqual(["running", "failed", "failed"]);
		expect(await run()).toEqual(["running", "completed", "completed"]);
	});
	it("fails only completed shell commands with a non-zero numeric exit code", () => {
		const command = { toolCallId: "cmd", kind: "execute" as const, status: "completed" as const };
		expect(antigravityToolStatus({ ...command, rawOutput: { exitCode: 2 } })).toBe("failed");
		expect(antigravityToolStatus({ ...command, kind: undefined, rawInput: { command_line: "false" }, rawOutput: { exit_code: 1 } })).toBe("failed");
		expect(antigravityToolStatus({ ...command, rawOutput: { exit_code: 0 } })).toBe("completed");
		expect(antigravityToolStatus({ ...command, rawOutput: { combined_output: "done" } })).toBe("completed");
		expect(antigravityToolStatus({ ...command, status: "in_progress", rawOutput: { exit_code: 1 } })).toBe("in_progress");
		expect(antigravityToolStatus({ ...command, kind: "read", rawOutput: { exit_code: 1 } })).toBe("completed");
	});
});
