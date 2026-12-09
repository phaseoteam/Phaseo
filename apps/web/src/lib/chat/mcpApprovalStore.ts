// Approvals Chat is waiting for: the send that got calls handed back waits on a
// promise here, and the approval card in the conversation answers it.
// One entry per assistant message; held in memory, so a reload drops it and the
// calls stay unrun.
import { useSyncExternalStore } from "react";
import type { McpApprovalDecision, McpToolCallLike } from "./mcpConnections";

type PendingApproval = {
	calls: McpToolCallLike[];
	resolve: (decisions: McpApprovalDecision[]) => void;
};

const pending = new Map<string, PendingApproval>();
const listeners = new Set<() => void>();

function notify() {
	for (const listener of listeners) listener();
}

/** Every call declined: what an approval that can't be answered any more resolves to. */
function declineAll(calls: McpToolCallLike[]): McpApprovalDecision[] {
	return calls.map((call) => ({ callId: call.id, approve: false }));
}

/**
 * Waits for the person to answer the calls of one assistant message. Resolves
 * with every call declined when the signal aborts (Stop) or a newer request for
 * the same message replaces it.
 */
export function requestMcpApproval(messageId: string, calls: McpToolCallLike[], signal?: AbortSignal): Promise<McpApprovalDecision[]> {
	pending.get(messageId)?.resolve(declineAll(pending.get(messageId)!.calls));
	return new Promise((resolve) => {
		const finish = (decisions: McpApprovalDecision[]) => {
			if (pending.get(messageId)?.resolve !== finish) return;
			pending.delete(messageId);
			signal?.removeEventListener("abort", onAbort);
			notify();
			resolve(decisions);
		};
		const onAbort = () => finish(declineAll(calls));
		if (signal?.aborted) {
			resolve(declineAll(calls));
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		pending.set(messageId, { calls, resolve: finish });
		notify();
	});
}

/** The card's answer. Calls it leaves out are declined. Returns false when nothing was waiting. */
export function answerMcpApproval(messageId: string, decisions: McpApprovalDecision[]): boolean {
	const entry = pending.get(messageId);
	if (!entry) return false;
	const byId = new Map(decisions.map((decision) => [decision.callId, decision]));
	entry.resolve(entry.calls.map((call) => byId.get(call.id) ?? { callId: call.id, approve: false }));
	return true;
}

/** The calls waiting for approval on a message, or null. */
export function getPendingMcpApproval(messageId: string): McpToolCallLike[] | null {
	return pending.get(messageId)?.calls ?? null;
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function usePendingMcpApproval(messageId: string): McpToolCallLike[] | null {
	const read = () => getPendingMcpApproval(messageId);
	// The store only fills in the browser, so the server reads it empty too.
	return useSyncExternalStore(subscribe, read, read);
}
