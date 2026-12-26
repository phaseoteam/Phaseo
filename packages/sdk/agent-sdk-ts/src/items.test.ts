import { expect, it } from "vitest";
import { normalizeAgentItems } from "./items.js";

it("preserves ordered reasoning parts when no summary text is available", () => {
	const parts = [{ text: "First" }, { parts: [{ text: "Second" }] }];
	for (const summary of [undefined, []]) {
		expect(normalizeAgentItems({ type: "reasoning", summary, parts })).toMatchObject([
			{ type: "reasoning", text: "First\nSecond" },
		]);
	}
});

it("prefers a nonempty summary over parts", () => {
	expect(normalizeAgentItems({ type: "reasoning", summary: [{ text: "Summary" }], parts: ["Detail"] }))
		.toMatchObject([{ type: "reasoning", text: "Summary" }]);
});
