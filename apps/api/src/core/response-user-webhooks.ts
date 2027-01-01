// Purpose: Customer webhooks for background Responses (POST /v1/responses with background: true).
// Why: A background response finishes minutes or hours after submission; a webhook saves the
//      customer polling GET /v1/responses/{id}.
// How: The same async notification machinery as video and batch (kind "response"). The
//      gateway_async_operations outbox trigger enqueues each event when the job's status is
//      written; this sends it straight away from wherever the status was written (GET, cancel,
//      the reconciler). Delivery keys match the trigger's, so each event is sent once per job.
//      Events: response.status_changed, response.completed (completed or incomplete),
//      response.failed, response.cancelled.

import { dispatchAsyncWebhookEventInBackground, type ResponseNotificationPhase } from "@core/async-notifications";
import type { AsyncOperationRecord } from "@core/async-operations";

/** The terminal event a response status sends, or null while it is still running. */
export function terminalResponseWebhookPhase(status: unknown): Exclude<ResponseNotificationPhase, "status_changed"> | null {
	const normalized = typeof status === "string" ? status.trim().toLowerCase() : "";
	if (normalized === "completed" || normalized === "incomplete") return "completed";
	if (normalized === "failed") return "failed";
	if (normalized === "cancelled" || normalized === "canceled") return "cancelled";
	return null;
}

function hasWebhook(meta: Record<string, unknown> | null | undefined): boolean {
	const webhook = meta?.webhook;
	return Boolean(webhook) && typeof webhook === "object" && !Array.isArray(webhook);
}

function alreadyDelivered(meta: Record<string, unknown> | null | undefined, deliveryKey: string): boolean {
	const deliveries = meta?.webhookDeliveries;
	return Boolean(deliveries && typeof deliveries === "object" && (deliveries as Record<string, unknown>)[deliveryKey]);
}

/**
 * Sends the events for a background response whose status was just written: a status change
 * (when it moved) and the terminal event (when it finished). `record` is the job as it was before
 * the write; jobs submitted without a webhook send nothing.
 */
export function dispatchBackgroundResponseWebhooks(args: {
	record: Pick<AsyncOperationRecord, "workspaceId" | "internalId" | "status" | "meta">;
	status: string | null | undefined;
	baseUrl?: string | null;
}): void {
	const { record } = args;
	if (!hasWebhook(record.meta)) return;
	const previous = String(record.status ?? "").trim().toLowerCase();
	const current = String(args.status ?? "").trim().toLowerCase();
	if (!current) return;
	if (previous !== current) {
		const deliveryKey = `response.status_changed:${previous || "unknown"}:${current}`;
		if (!alreadyDelivered(record.meta, deliveryKey)) {
			dispatchAsyncWebhookEventInBackground({
				workspaceId: record.workspaceId,
				kind: "response",
				internalId: record.internalId,
				phase: "status_changed",
				previousStatus: previous || null,
				currentStatus: current,
				deliveryKey,
				baseUrl: args.baseUrl ?? null,
			});
		}
	}
	const terminal = terminalResponseWebhookPhase(current);
	if (terminal && !alreadyDelivered(record.meta, `response.${terminal}`)) {
		dispatchAsyncWebhookEventInBackground({
			workspaceId: record.workspaceId,
			kind: "response",
			internalId: record.internalId,
			phase: terminal,
			previousStatus: previous || null,
			currentStatus: current,
			baseUrl: args.baseUrl ?? null,
		});
	}
}
