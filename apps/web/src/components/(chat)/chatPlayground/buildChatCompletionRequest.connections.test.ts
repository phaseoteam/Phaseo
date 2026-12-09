import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/components/(chat)/playground/chat-playground-core";
import { buildMcpConnectionTools } from "@/lib/chat/mcpConnections";
import type { ChatThread } from "@/lib/indexeddb/chats";
import { buildChatCompletionRequest } from "./buildChatCompletionRequest";

function thread(settings: Partial<ChatThread["settings"]> = {}): ChatThread {
	return {
		id: "t1",
		title: "Chat",
		modelId: "openai/gpt-5.6-luna",
		createdAt: "2026-12-09T00:00:00Z",
		updatedAt: "2026-12-09T00:00:00Z",
		messages: [],
		settings: { ...DEFAULT_SETTINGS, ...settings },
	};
}

function build(chat: ChatThread, mcpTools: Array<Record<string, unknown>>) {
	return buildChatCompletionRequest({
		thread: chat,
		contextMessages: [{ id: "u1", role: "user", content: "File a bug", createdAt: "2026-12-09T00:00:00Z" }],
		sendPayload: undefined,
		preparedAttachments: [],
		compareGroupId: undefined,
		requestModelId: undefined,
		personalization: { name: "", role: "", notes: "", accentColor: "" },
		apiTarget: "default",
		baseUrl: "",
		models: [],
		isUnified: true,
		isProviderSupportedForModel: () => false,
		resolveRequestModelIdForProvider: (modelId) => modelId,
		mcpTools,
	});
}

describe("a chat request with connections", () => {
	it("sends the conversation's connections by handle, next to the other server tools", () => {
		const settings = { handles: ["linear"], alwaysAllow: { linear: ["create_issue"] } };
		const { requestBody } = build(thread({ mcpConnections: settings }), buildMcpConnectionTools(["linear"], settings));
		const tools = requestBody.tools as Array<Record<string, unknown>>;
		expect(tools.filter((tool) => tool.type === "phaseo:mcp")).toEqual([
			{ type: "phaseo:mcp", server: "linear", require_approval: { mode: "unless_read_only", never: { tool_names: ["create_issue"] } } },
		]);
		expect(tools.length).toBeGreaterThan(1);
	});

	it("sends them even with the other server tools off", () => {
		const { requestBody } = build(thread({ apiServerToolsEnabled: false }), buildMcpConnectionTools(["linear"], undefined));
		expect(requestBody.tools).toEqual([{ type: "phaseo:mcp", server: "linear", require_approval: { mode: "unless_read_only" } }]);
	});

	it("leaves the request as before without connections", () => {
		const withNone = build(thread(), []);
		expect((withNone.requestBody.tools as Array<Record<string, unknown>> | undefined)?.some((tool) => tool.type === "phaseo:mcp") ?? false).toBe(false);
	});
});
