import { describe, expect, it } from "vitest";
import { sideChatDraft, withDraft } from "./taskDrafts";

describe("message drafts", () => {
	it("sets, keeps and removes one chat's draft without touching the others", () => {
		const drafts = { a: "first", b: "second" };
		expect(withDraft(drafts, "c", "third")).toEqual({ a: "first", b: "second", c: "third" });
		expect(withDraft(drafts, "a", "first")).toBe(drafts);
		expect(withDraft(drafts, "a", "")).toEqual({ b: "second" });
		expect(withDraft(drafts, "missing", "")).toBe(drafts);
	});

	it("starts a side chat's draft with the passage quoted and an empty line for the question", () => {
		expect(sideChatDraft("Line one\nLine two")).toBe("> Line one\n> Line two\n\n");
		expect(sideChatDraft("  One  ")).toBe("> One\n\n");
	});
});
