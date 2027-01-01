import { describe, expect, it } from "vitest";
import { nextInSidebar } from "./sidebarOrder";

describe("send and go to the next chat", () => {
	it("opens the chat below the one you sent from, or a new chat after the last", () => {
		const order = ["a", "b", "c"];
		expect(nextInSidebar(order, "a")).toBe("b");
		expect(nextInSidebar(order, "b")).toBe("c");
		expect(nextInSidebar(order, "c")).toBeUndefined();
		// A chat the sidebar doesn't show (filtered out, or a side chat) goes on to a new chat.
		expect(nextInSidebar(order, "z")).toBeUndefined();
		expect(nextInSidebar([], "a")).toBeUndefined();
	});
});
