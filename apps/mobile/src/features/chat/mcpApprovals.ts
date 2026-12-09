// Approvals an answer is waiting for: the runner waits on a promise here, and the approval card under the
// answer settles it. One entry per assistant message, in memory only: closing the app drops the wait, and the
// answer ends as stopped with its calls not run. Ported from the website's lib/chat/mcpApprovalStore.ts.
import { useCallback, useSyncExternalStore } from "react";
import type { McpApprovalDecision, McpToolCallLike } from "@phaseo/app-kit/mcp-chat";

type PendingApproval = { calls: McpToolCallLike[]; resolve(decisions: McpApprovalDecision[]): void };

const pending = new Map<string, PendingApproval>();
const listeners = new Set<() => void>();

const notify = () => { for (const listener of listeners) listener(); };
const declineAll = (calls: McpToolCallLike[]): McpApprovalDecision[] => calls.map((call) => ({ callId: call.id, approve: false }));

/**
 * Waits for the person to answer one message's calls. Resolves with every call declined when the signal aborts
 * (Stop), or when a newer request for the same message replaces it.
 */
export function requestMcpApproval(messageId: string, calls: McpToolCallLike[], signal?: AbortSignal): Promise<McpApprovalDecision[]> {
  const previous = pending.get(messageId);
  previous?.resolve(declineAll(previous.calls));
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(declineAll(calls));
      return;
    }
    const finish = (decisions: McpApprovalDecision[]) => {
      if (pending.get(messageId)?.resolve !== finish) return;
      pending.delete(messageId);
      signal?.removeEventListener("abort", onAbort);
      notify();
      resolve(decisions);
    };
    const onAbort = () => finish(declineAll(calls));
    signal?.addEventListener("abort", onAbort, { once: true });
    pending.set(messageId, { calls, resolve: finish });
    notify();
  });
}

/** The card's answer. Calls it leaves out are declined. False when nothing was waiting. */
export function answerMcpApproval(messageId: string, decisions: McpApprovalDecision[]): boolean {
  const entry = pending.get(messageId);
  if (!entry) return false;
  const byId = new Map(decisions.map((decision) => [decision.callId, decision]));
  entry.resolve(entry.calls.map((call) => byId.get(call.id) ?? { callId: call.id, approve: false }));
  return true;
}

export function getPendingMcpApproval(messageId: string): McpToolCallLike[] | null {
  return pending.get(messageId)?.calls ?? null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The calls waiting for approval on a message, or null. */
export function usePendingMcpApproval(messageId: string): McpToolCallLike[] | null {
  const read = useCallback(() => getPendingMcpApproval(messageId), [messageId]);
  return useSyncExternalStore(subscribe, read, read);
}
