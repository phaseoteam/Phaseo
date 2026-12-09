import { describe, expect, it } from "vitest";
import { answerMcpApproval, getPendingMcpApproval, requestMcpApproval } from "./mcpApprovalStore";

const calls = [
	{ id: "a", name: "linear__create_issue" },
	{ id: "b", name: "linear__delete_issue" },
];

describe("the approval store", () => {
	it("waits for the card's answer and declines calls it left out", async () => {
		const waiting = requestMcpApproval("m1", calls);
		expect(getPendingMcpApproval("m1")).toEqual(calls);
		expect(answerMcpApproval("m1", [{ callId: "a", approve: true, always: true }])).toBe(true);
		await expect(waiting).resolves.toEqual([
			{ callId: "a", approve: true, always: true },
			{ callId: "b", approve: false },
		]);
		expect(getPendingMcpApproval("m1")).toBeNull();
		expect(answerMcpApproval("m1", [])).toBe(false);
	});

	it("declines everything when a newer request replaces it or the signal aborts", async () => {
		const first = requestMcpApproval("m2", calls);
		const second = requestMcpApproval("m2", [calls[0]!]);
		await expect(first).resolves.toEqual([{ callId: "a", approve: false }, { callId: "b", approve: false }]);
		answerMcpApproval("m2", [{ callId: "a", approve: true }]);
		await expect(second).resolves.toEqual([{ callId: "a", approve: true }]);

		const controller = new AbortController();
		const aborted = requestMcpApproval("m3", calls, controller.signal);
		controller.abort();
		await expect(aborted).resolves.toEqual([{ callId: "a", approve: false }, { callId: "b", approve: false }]);
		expect(getPendingMcpApproval("m3")).toBeNull();
	});
});
