import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Account, AgentActivity, Task } from "../shared/workspace";
import type { PhaseoConnectionsState } from "../shared/phaseoConnections";
import { PhaseoAdapter } from "./phaseoAdapter";
import { WorkspaceStore } from "./workspaceStore";

const task: Task = { id: "chat", title: "Bugs", harness: "phaseo", mode: "chat", model: "owned/model", status: "idle", pinned: false, archived: false, queue: [], messages: [], createdAt: "", updatedAt: "", phaseoConnections: { handles: ["linear"] } };
const account: Account = { id: "api", name: "Phaseo", harness: "phaseo", kind: "api", configured: true, endpoint: "https://api.example/v1" };
const linear = { id: "c1", handle: "linear", display_name: "Linear", server_url: "https://mcp.linear.app/mcp", status: "active" as const };
const chatAnswer = () => new Response("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n");
const responsesAnswer = () => new Response(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Hi" })}\n\ndata: ${JSON.stringify({ type: "response.completed", response: {} })}\n\n`);

async function turn(state: PhaseoConnectionsState, chat: Task = task) {
	const root = mkdtempSync(path.join(tmpdir(), "phaseo-chat-connections-")), store = new WorkspaceStore(path.join(root, "state.sqlite"));
	try {
		const fetcher = vi.fn(async (url: string) => url.endsWith("/responses") ? responsesAnswer() : chatAnswer());
		const activities: AgentActivity[] = [];
		await new PhaseoAdapter(() => "owned", fetcher as unknown as typeof fetch, undefined, store, [], { connections: async () => state }).run(chat, root, "Hello", { onDelta: () => {}, onSession: () => {}, onApproval: async () => "accept", onActivity: activity => activities.push(activity) }, account);
		return { urls: fetcher.mock.calls.map(call => String(call[0])), activities };
	} finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

describe("Phaseo Chat's connections in a turn", () => {
	it("uses the Responses API when the chat has connections and the key may use them", async () => {
		const { urls, activities } = await turn({ enabled: true, connections: [linear], scopeGranted: true });
		expect(urls).toEqual(["https://api.example/v1/responses"]);
		expect(activities.some(activity => activity.id === "connections-left-out")).toBe(false);
	});

	it("runs without them, and says to sign in again, when the key lacks connections:use", async () => {
		const { urls, activities } = await turn({ enabled: true, connections: [linear], scopeGranted: false });
		expect(urls).toEqual(["https://api.example/v1/chat/completions"]);
		expect(activities).toContainEqual(expect.objectContaining({ id: "connections-left-out", status: "failed", text: expect.stringContaining("Sign in to Phaseo again") }));
	});

	it("leaves Chat as it was without a choice, or when the deployment has no Connections", async () => {
		expect((await turn({ enabled: true, connections: [linear], scopeGranted: true }, { ...task, phaseoConnections: undefined })).urls).toEqual(["https://api.example/v1/chat/completions"]);
		const off = await turn({ enabled: false, connections: [], scopeGranted: true });
		expect(off.urls).toEqual(["https://api.example/v1/chat/completions"]);
		expect(off.activities.some(activity => activity.id === "connections-left-out")).toBe(false);
	});
});
