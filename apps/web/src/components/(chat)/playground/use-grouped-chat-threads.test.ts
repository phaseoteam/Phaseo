import { describe, it, expect } from "vitest";
import { getChatThreadActivityTime } from "./use-grouped-chat-threads";
import type { ChatThread } from "@/lib/indexeddb/chats";

function createThread(messages: ChatThread["messages"]): ChatThread {
	return {
		id: "thread-1",
		title: "Thread",
		modelId: "openai/gpt-5.6-luna",
		createdAt: "2026-07-11T09:00:00.000Z",
		updatedAt: "2026-07-11T09:00:00.000Z",
		messages,
		settings: {
			temperature: null,
			maxOutputTokens: null,
			systemPrompt: "",
			stream: true,
		},
	};
}

describe("getChatThreadActivityTime", () => {
	it("uses the newest message timestamp when messages are present", () => {
		const thread = createThread([
			{
				id: "message-1",
				role: "user",
				content: "First",
				createdAt: "2026-07-11T09:15:00.000Z",
			},
			{
				id: "message-2",
				role: "assistant",
				content: "Second",
				createdAt: "2026-07-11T09:30:00.000Z",
			},
		]);

		expect(getChatThreadActivityTime(thread)).toBe(
			Date.parse("2026-07-11T09:30:00.000Z"),
		);
	});

	it("ignores invalid dates and finds the latest activity even out of order", () => {
		const latest = "2026-07-11T11:00:00+01:00";
		const thread = createThread(
			["invalid", latest, "2026-07-11T09:59:00Z"].map((createdAt, index) => ({
				id: String(index),
				role: "user",
				content: "",
				createdAt,
			})),
		);
		expect(getChatThreadActivityTime(thread)).toBe(Date.parse(latest));
	});

	it("falls back to thread dates only when no message date is valid", () => {
		const thread = createThread([
			{ id: "1", role: "user", content: "", createdAt: "invalid" },
		]);
		thread.createdAt = "invalid";
		expect(getChatThreadActivityTime(thread)).toBe(Date.parse(thread.updatedAt));
		thread.updatedAt = "invalid";
		expect(getChatThreadActivityTime(thread)).toBeNull();
	});

	it("handles histories larger than the function argument limit", () => {
		const message = {
			id: "1",
			role: "user" as const,
			content: "",
			createdAt: "1969-12-31T23:59:59Z",
		};
		const thread = createThread(Array(200_000).fill(message));
		expect(getChatThreadActivityTime(thread)).toBe(-1000);
	});

	it("uses the creation time for an empty thread", () => {
		expect(getChatThreadActivityTime(createThread([]))).toBe(
			Date.parse("2026-07-11T09:00:00.000Z"),
		);
	});
});
