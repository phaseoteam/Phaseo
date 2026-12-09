import { answerMcpApproval, getPendingMcpApproval, requestMcpApproval } from "./mcpApprovals";

const calls = [{ id: "c1", name: "linear__create_issue" }, { id: "c2", name: "linear__delete_issue" }];

describe("waiting for approval", () => {
  test("the card's answer settles the wait; calls it leaves out are declined", async () => {
    const waiting = requestMcpApproval("m1", calls);
    expect(getPendingMcpApproval("m1")).toEqual(calls);
    expect(answerMcpApproval("m1", [{ callId: "c1", approve: true, always: true }])).toBe(true);
    await expect(waiting).resolves.toEqual([{ callId: "c1", approve: true, always: true }, { callId: "c2", approve: false }]);
    expect(getPendingMcpApproval("m1")).toBeNull();
    expect(answerMcpApproval("m1", [])).toBe(false);
  });

  test("Stop declines everything, and a newer wait on the same answer replaces the old one", async () => {
    const controller = new AbortController();
    const stopped = requestMcpApproval("m2", calls, controller.signal);
    controller.abort();
    await expect(stopped).resolves.toEqual([{ callId: "c1", approve: false }, { callId: "c2", approve: false }]);
    expect(getPendingMcpApproval("m2")).toBeNull();

    const first = requestMcpApproval("m3", [calls[0]!]);
    const second = requestMcpApproval("m3", [calls[1]!]);
    await expect(first).resolves.toEqual([{ callId: "c1", approve: false }]);
    answerMcpApproval("m3", [{ callId: "c2", approve: true }]);
    await expect(second).resolves.toEqual([{ callId: "c2", approve: true }]);
    await expect(requestMcpApproval("m4", calls, AbortSignal.abort())).resolves.toHaveLength(2);
  });
});
