import { getSupabaseAdmin } from "@/runtime/env";
import { pollThreeD } from "@providers/openrouter/three-d";
import { claimAsyncOperationsForReconciliation, getAsyncOperation, markAsyncOperationBilled,
	updateAsyncOperationReconciliation, type AsyncOperationRecord } from "./async-operations";
import { captureWalletReservation, releaseWalletReservation } from "./wallet-reservations";
import { syncWorkspaceUsageRollupForRequest } from "./workspace-usage-rollups";
import type { ThreeDJob } from "./three-d-schema";

export function publicThreeDJob(record: AsyncOperationRecord): ThreeDJob {
	const expires = typeof record.meta.expiresAt === "string" ? record.meta.expiresAt : undefined;
	const status = record.status === "completed" && expires && Date.parse(expires) <= Date.now()
		? "expired" : record.status;
	return {
		id: record.internalId, model: record.model!,
		status: status === "in_progress" || status === "completed" || status === "failed" || status === "expired" ? status : "queued",
		...(expires && { expires_at: expires }),
		...(status === "failed" && { error: "3D generation failed." }),
	};
}

// Store the terminal result before touching the wallet. Concurrent client and
// scheduled polls can repeat the same reservation operation but never invert it.
async function settle(record: AsyncOperationRecord) {
	const { workspaceId, internalId, meta } = record;
	const completed = record.status === "completed";
	const keyId = typeof meta.keyId === "string" ? meta.keyId : null;
	if (typeof meta.reservationId !== "string" || !Number.isSafeInteger(meta.amount)) throw new Error("invalid_3d_hold");
	const hold = { workspaceId, keyId, reservationId: meta.reservationId };
	const result = completed
		? await captureWalletReservation({ ...hold, captureRefId: internalId })
		: await releaseWalletReservation({ ...hold, releaseRefId: internalId });
	if ((!result.applied && !result.alreadyApplied) || result.status !== (completed ? "captured" : "released")) {
		throw new Error("3d_settlement_pending");
	}
	if (record.nativeId) {
		const amount = completed ? Number(meta.amount) : 0;
		const { data, error } = await getSupabaseAdmin().from("gateway_requests")
			.update({ cost_nanos: amount, pricing_lines: completed ? meta.lines : [],
				usage: { ...(completed ? meta.meters as object : {}), job_status: record.status, cost_usd: amount / 1e9 } })
			.eq("workspace_id", workspaceId).eq("request_id", record.requestId).eq("endpoint", "3d.generate")
			.select("id,created_at").maybeSingle();
		if (error || !data) throw new Error("3d_audit_pending");
		await syncWorkspaceUsageRollupForRequest({ workspaceId, requestRowId: data.id,
			requestCreatedAt: data.created_at, context: "3d_finalization", requireFact: true });
	}
	await markAsyncOperationBilled(workspaceId, "3d", internalId);
}

export async function refreshThreeD(record: AsyncOperationRecord, pollingEnabled = true): Promise<AsyncOperationRecord> {
	if (record.kind !== "3d" || record.provider !== "openrouter") throw new Error("invalid_3d_record");
	if (record.billedAt) return record;
	const { workspaceId, internalId, status } = record;
	if (status === "queued" || status === "in_progress" || status === "submitting") {
		const age = record.createdAt ? Date.now() - Date.parse(record.createdAt) : 0;
		if (!record.nativeId && age < 180000) return record;
		// A provider outage must not strand the customer's credits indefinitely.
		// Allow a full day for finalization beyond the normal generation window.
		const pollId = age < 24 * 60 * 60 * 1000 ? record.nativeId : null;
		if (pollId && !pollingEnabled) return record;
		const next = pollId
			? await pollThreeD(pollId)
			: { status: "failed" as const, expires_at: null };
		if (next.status === status || (status === "in_progress" && next.status === "queued")) return record;
		const { error } = await getSupabaseAdmin().from("gateway_async_operations")
			.update({ status: next.status, updated_at: new Date().toISOString(),
				meta: { ...record.meta, expiresAt: next.expires_at ?? null } })
			.eq("workspace_id", workspaceId).eq("kind", "3d").eq("internal_id", internalId)
			.eq("status", status).is("billed_at", null);
		if (error) throw new Error("3d_status_write_failed");
		const stored = await getAsyncOperation(workspaceId, "3d", internalId, { fresh: true });
		if (!stored) throw new Error("3d_status_missing");
		record = stored;
	}
	if (!record.billedAt && ["completed", "expired", "failed"].includes(record.status ?? "")) {
		await settle(record);
	}
	return record;
}

export async function reconcileThreeD(pollingEnabled: boolean) {
	const records = await claimAsyncOperationsForReconciliation({ kind: "3d", limit: 24, workerId: "scheduled:3d" });
	for (let start = 0; start < records.length; start += 6) {
		await Promise.all(records.slice(start, start + 6).map(async record => {
			let lastError: string | null = null;
			try {
				const current = await refreshThreeD(record, pollingEnabled);
				if (["completed", "failed", "expired"].includes(current.status ?? "")) return;
			} catch {
				lastError = "3d_reconciliation_pending";
			}
			await updateAsyncOperationReconciliation({ claim: record, workspaceId: record.workspaceId, kind: "3d",
				internalId: record.internalId, lastError, clearLease: true,
				nextReconcileAt: new Date(Date.now() + (lastError ? 60000 : 15000)).toISOString() });
		}));
	}
}
