import { describe, expect, it } from "vitest";
import {
	buildRoomConversations,
	createRoomConversationId,
	groupConversations,
	safeParsePinned,
	truncateTitle,
} from "./roomConversations";

type Entry = {
	conversationId: string;
	conversationTitle: string;
	createdAt: string;
	mode?: "speech" | "music";
};

function entry(
	conversationId: string,
	conversationTitle: string,
	createdAt: string,
	mode?: Entry["mode"],
): Entry {
	return { conversationId, conversationTitle, createdAt, mode };
}

// Local-time dates, so the buckets do not depend on the machine's time zone.
function localIso(year: number, month: number, day: number, hour = 12): string {
	return new Date(year, month - 1, day, hour).toISOString();
}

describe("truncateTitle", () => {
	it("trims and keeps short titles", () => {
		expect(truncateTitle("  Hello world  ")).toBe("Hello world");
	});

	it("keeps a title exactly at the limit", () => {
		const value = "a".repeat(72);
		expect(truncateTitle(value)).toBe(value);
	});

	it("cuts long titles to the limit with an ellipsis", () => {
		const result = truncateTitle("a".repeat(100));
		expect(result).toBe(`${"a".repeat(69)}...`);
		expect(result).toHaveLength(72);
	});

	it("drops trailing spaces before the ellipsis and honours a custom limit", () => {
		expect(truncateTitle("abcd    efghij", 10)).toBe("abcd...");
	});
});

describe("createRoomConversationId", () => {
	it("prefixes a random UUID", () => {
		expect(createRoomConversationId("embeddings")).toMatch(
			/^embeddings-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		);
	});
});

describe("safeParsePinned", () => {
	it("returns an empty map for null or empty input", () => {
		expect(safeParsePinned(null)).toEqual({});
		expect(safeParsePinned("")).toEqual({});
	});

	it("returns an empty map for bad JSON", () => {
		expect(safeParsePinned("{not json")).toEqual({});
		expect(safeParsePinned("null")).toEqual({});
	});

	it("keeps only ids set to true", () => {
		expect(
			safeParsePinned(JSON.stringify({ a: true, b: false, c: "true", d: 1 })),
		).toEqual({ a: true });
	});
});

describe("buildRoomConversations", () => {
	it("folds entries into conversations, newest first", () => {
		const conversations = buildRoomConversations(
			[
				entry("one", "First", "2026-11-01T10:00:00.000Z"),
				entry("two", "Second", "2026-11-02T10:00:00.000Z"),
				entry("one", "First again", "2026-11-03T10:00:00.000Z"),
			],
			{ two: true },
			{ defaultTitle: "Past embeddings" },
		);
		expect(conversations).toEqual([
			{
				id: "one",
				title: "First",
				updatedAt: "2026-11-03T10:00:00.000Z",
				messageCount: 2,
				pinned: false,
			},
			{
				id: "two",
				title: "Second",
				updatedAt: "2026-11-02T10:00:00.000Z",
				messageCount: 1,
				pinned: true,
			},
		]);
	});

	it("replaces the default or a blank title with a later real title", () => {
		const conversations = buildRoomConversations(
			[
				entry("legacy", "Past embeddings", "2026-11-01T10:00:00.000Z"),
				entry("legacy", "  Real title  ", "2026-11-02T10:00:00.000Z"),
				entry("blank", "   ", "2026-11-01T10:00:00.000Z"),
				entry("blank", "Named", "2026-11-01T09:00:00.000Z"),
				entry("other", "Past conversions", "2026-11-01T08:00:00.000Z"),
				entry("other", "Not used", "2026-11-01T09:00:00.000Z"),
			],
			{},
			{ defaultTitle: "Past embeddings" },
		);
		const titles = Object.fromEntries(
			conversations.map((conversation) => [conversation.id, conversation.title]),
		);
		expect(titles).toEqual({
			legacy: "Real title",
			blank: "Named",
			// Another room's default title is a real title here.
			other: "Past conversions",
		});
	});

	it("keeps room-specific fields from the first entry", () => {
		const conversations = buildRoomConversations(
			[
				entry("one", "Clip", "2026-11-01T10:00:00.000Z", "music"),
				entry("one", "Clip", "2026-11-02T10:00:00.000Z", "speech"),
			],
			{},
			{
				defaultTitle: "Past conversions",
				initExtra: (item) => ({ mode: item.mode ?? "speech" }),
				mergeExtra: (conversation, item) => {
					conversation.mode = conversation.mode ?? item.mode ?? "speech";
				},
			},
		);
		expect(conversations).toEqual([
			{
				id: "one",
				title: "Clip",
				mode: "music",
				updatedAt: "2026-11-02T10:00:00.000Z",
				messageCount: 2,
				pinned: false,
			},
		]);
	});
});

describe("groupConversations", () => {
	it("buckets by local day, Monday-start week and calendar month", () => {
		// Thursday 19 November 2026, 15:00 local time.
		const nowMs = new Date(2026, 10, 19, 15).getTime();
		const conversation = (id: string, updatedAt: string, pinned = false) => ({
			id,
			updatedAt,
			pinned,
		});
		const grouped = groupConversations(
			[
				conversation("pinned-old", localIso(2025, 1, 1), true),
				conversation("today-start", new Date(2026, 10, 19, 0, 0, 0, 0).toISOString()),
				conversation("yesterday-end", new Date(2026, 10, 18, 23, 59, 59, 999).toISOString()),
				conversation("yesterday-start", new Date(2026, 10, 18, 0, 0, 0, 0).toISOString()),
				conversation("monday", new Date(2026, 10, 16, 0, 0, 0, 0).toISOString()),
				conversation("sunday", new Date(2026, 10, 15, 23, 59, 59, 999).toISOString()),
				conversation("month-start", new Date(2026, 10, 1, 0, 0, 0, 0).toISOString()),
				conversation("last-month", new Date(2026, 9, 31, 23, 59, 59, 999).toISOString()),
				conversation("bad-date", "not a date"),
			],
			nowMs,
		);
		const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);
		expect(ids(grouped.pinned)).toEqual(["pinned-old"]);
		expect(ids(grouped.today)).toEqual(["today-start"]);
		expect(ids(grouped.yesterday)).toEqual(["yesterday-end", "yesterday-start"]);
		expect(ids(grouped.week)).toEqual(["monday"]);
		expect(ids(grouped.month)).toEqual(["sunday", "month-start"]);
		expect(ids(grouped.older)).toEqual(["last-month", "bad-date"]);
	});

	it("treats Sunday as the end of the week, not the start", () => {
		// Sunday 22 November 2026: the week began on Monday 16 November.
		const nowMs = new Date(2026, 10, 22, 9).getTime();
		const grouped = groupConversations(
			[
				{ id: "tuesday", updatedAt: localIso(2026, 11, 17), pinned: false },
				{ id: "prev-sunday", updatedAt: localIso(2026, 11, 15), pinned: false },
			],
			nowMs,
		);
		expect(grouped.week.map((item) => item.id)).toEqual(["tuesday"]);
		expect(grouped.month.map((item) => item.id)).toEqual(["prev-sunday"]);
	});

	it("puts everything before today into yesterday or older on the first of the month", () => {
		// Sunday 1 November 2026: yesterday (31 October) is before the month and the week.
		const nowMs = new Date(2026, 10, 1, 9).getTime();
		const grouped = groupConversations(
			[
				{ id: "yesterday", updatedAt: localIso(2026, 10, 31), pinned: false },
				{ id: "earlier", updatedAt: localIso(2026, 10, 28), pinned: false },
			],
			nowMs,
		);
		expect(grouped.yesterday.map((item) => item.id)).toEqual(["yesterday"]);
		// 28 October is in the week that began Monday 26 October.
		expect(grouped.week.map((item) => item.id)).toEqual(["earlier"]);
		expect(grouped.older).toEqual([]);
	});
});
