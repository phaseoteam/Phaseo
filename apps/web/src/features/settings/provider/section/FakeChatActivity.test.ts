import { expect, it } from "vitest";
import { summarizeChatSamples } from "./FakeChatActivity";

it("includes errors and cancellations in the denominator and measures only completed text streams", () => {
	const row = {
		operation: "responses", model: "lab/atlas", stream: true, cancelled: false, status: 200,
		started: 1, firstMs: 100, durationMs: 1100, outputTokens: 11,
	};
	expect(summarizeChatSamples([
		row, { ...row, firstMs: 300, durationMs: 1300, outputTokens: 21 },
		{ ...row, stream: false }, { ...row, status: 429 }, { ...row, cancelled: true },
	])).toEqual({ rate: 0.6, first: 200, tps: 15 });
	expect(summarizeChatSamples([])).toEqual({ rate: null, first: null, tps: null });
});
