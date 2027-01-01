import { beforeEach, describe, expect, it, vi } from "vitest";

const { fromMock, rpcMock, updateMock, eqMock } = vi.hoisted(() => ({
	fromMock: vi.fn(),
	rpcMock: vi.fn(),
	updateMock: vi.fn(),
	eqMock: vi.fn(),
}));

vi.mock("@/runtime/env", () => ({
	getSupabaseAdmin: () => ({
		from: fromMock,
		rpc: rpcMock,
	}),
}));

import {
	claimAsyncOperationsForReconciliation,
	claimAsyncWebhookDelivery,
	listPendingAsyncWebhookDeliveries,
	listTeamAsyncOperations,
	recordAsyncWebhookDeliveryResult,
	setAsyncOperationStatus,
	updateAsyncOperationReconciliation,
} from "./async-operations";

describe("async operation reconciliation storage", () => {
	beforeEach(() => {
		fromMock.mockReset();
		rpcMock.mockReset();
		updateMock.mockReset();
		eqMock.mockReset();
	});
	it("excludes internal batch files before pagination while leaving ordinary listings intact", async () => {
		const query: Record<string, any> = {};
		for (const method of ["select", "eq", "order", "not"]) query[method] = vi.fn(() => query);
		query.range = vi.fn(async () => ({ data: [], error: null }));
		fromMock.mockReturnValue(query);
		await listTeamAsyncOperations({ workspaceId: "ws", kind: "batch", excludeBatchFiles: true, offset: 5, limit: 10 });
		expect(query.not).toHaveBeenCalledWith("internal_id", "like", "\\_\\_file\\_\\_:%");
		expect(query.not.mock.invocationCallOrder[0]).toBeLessThan(query.range.mock.invocationCallOrder[0]);
		expect(query.range).toHaveBeenCalledWith(5, 14);
		query.not.mockClear();
		await listTeamAsyncOperations({ workspaceId: "ws", kind: "batch", offset: 5 });
		await listTeamAsyncOperations({ workspaceId: "ws", kind: "video", excludeBatchFiles: true, offset: 5 });
		expect(query.not).not.toHaveBeenCalled();
	});

	it("discovers due pending deliveries and expired first-attempt claims", async () => {
		const query: Record<string, any> = {};
		for (const method of ["select", "or", "in", "not", "neq", "order"]) query[method] = vi.fn(() => query);
		query.limit = vi.fn(async () => ({ data: [{ workspace_id: "ws", kind: "batch", internal_id: "b", delivery_key: "batch.completed", event_type: "batch.completed", phase: "completed" }], error: null }));
		fromMock.mockReturnValue(query);
		const records = await listPendingAsyncWebhookDeliveries();
		expect(records).toHaveLength(1);
		const filter = query.or.mock.calls[0][0] as string;
		expect(filter).toContain("and(status.eq.pending,next_attempt_at.lte.");
		expect(filter).toContain("and(status.eq.claimed,claimed_at.lte.");
		const cutoff = filter.split("claimed_at.lte.")[1].slice(0, -1);
		expect(Date.now() - Date.parse(cutoff)).toBeGreaterThanOrEqual(300_000);
		expect(Date.now() - Date.parse(cutoff)).toBeLessThan(301_000);
	});

	it("persists first-attempt identity and fences result writes with the claim token", async () => {
		rpcMock.mockResolvedValue({ data: true, error: null });
		const identity = { workspaceId: "ws", kind: "video" as const, internalId: "v", deliveryKey: "video.progress:50", claimToken: "owner" };
		await claimAsyncWebhookDelivery({ ...identity, eventType: "video.progress", phase: "progress", progress: 50 });
		expect(rpcMock).toHaveBeenLastCalledWith("claim_gateway_async_webhook_delivery", expect.objectContaining({ p_event_type: "video.progress", p_phase: "progress", p_progress: 50, p_claim_token: "owner" }));
		await recordAsyncWebhookDeliveryResult({ ...identity, attempt: { status: "delivered" } });
		expect(rpcMock).toHaveBeenLastCalledWith("record_gateway_async_webhook_result", expect.objectContaining({ p_claim_token: "owner" }));
	});

	it("claims due operations through the private reconciliation RPC", async () => {
		rpcMock.mockResolvedValueOnce({
			data: [
				{
					workspace_id: "team_1",
					kind: "video",
					internal_id: "vid_1",
					request_id: "req_1",
					session_id: null,
					app_id: null,
					provider: "openai",
					native_id: "native_vid_1",
					model: "sora-2",
					status: "in_progress",
					meta: { provider: "openai" },
					billed_at: null,
					next_reconcile_at: "2026-06-17T10:00:00.000Z",
					reconcile_attempts: 2,
					reconcile_locked_at: "2026-06-17T10:00:01.000Z",
					reconcile_locked_by: "worker-1",
					last_reconcile_error: null,
					created_at: "2026-06-17T09:59:00.000Z",
					updated_at: "2026-06-17T10:00:01.000Z",
				},
			],
			error: null,
		});

		const records = await claimAsyncOperationsForReconciliation({
			kind: "video",
			limit: 5000,
			statuses: [null, "in_progress", "in_progress"],
			workerId: "worker-1",
			leaseSeconds: 5,
			shardCount: 999,
			shardIndex: 500,
		});

		expect(rpcMock).toHaveBeenCalledWith("claim_gateway_async_operations_for_reconciliation", {
			p_kind: "video",
			p_limit: 2000,
			p_statuses: ["", "in_progress"],
			p_worker_id: "worker-1",
			p_lease_seconds: 30,
			p_shard_count: 256,
			p_shard_index: 255,
		});
		expect(records).toEqual([
			expect.objectContaining({
				workspaceId: "team_1",
				internalId: "vid_1",
				nextReconcileAt: "2026-06-17T10:00:00.000Z",
				reconcileAttempts: 2,
				reconcileLockedBy: "worker-1",
			}),
		]);
	});

	it("keeps the status RPC from resetting terminal retry backoff", async () => {
		rpcMock.mockResolvedValueOnce({ error: null });
		await setAsyncOperationStatus({ workspaceId: "ws", kind: "video", internalId: "vid", status: "completed" });
		expect(rpcMock).toHaveBeenCalledWith("gateway_set_async_operation_status", expect.objectContaining({
			p_update_next_reconcile: false,
		}));
	});

	it.each([
		["another worker", "worker-2", 2],
		["the same worker reclaiming", "worker-1", 3],
		["billing clearing the lease", null, 2],
	] as const)("ignores a stale retry after %s", async (_, owner, attempts) => {
		const row: Record<string, unknown> = {
			workspace_id: "ws", kind: "video", internal_id: "vid",
			reconcile_locked_by: owner, reconcile_attempts: attempts,
			next_reconcile_at: owner ? "2026-06-17T11:00:00Z" : null,
			last_reconcile_error: owner ? "pricing_error" : null,
		};
		const before = { ...row };
		let affected = 0;
		const filters = new Map<string, unknown>();
		fromMock.mockReturnValue({
			update: (patch: Record<string, unknown>) => ({
				eq(column: string, value: unknown) {
					filters.set(column, value);
					return this;
				},
				then(resolve: (result: { error: null }) => void) {
					if ([...filters].every(([key, value]) => row[key] === value)) {
						Object.assign(row, patch);
						affected++;
					}
					resolve({ error: null });
				},
			}),
		});
		await updateAsyncOperationReconciliation({
			workspaceId: "ws", kind: "video", internalId: "vid",
			claim: { reconcileLockedBy: "worker-1", reconcileAttempts: 2 },
			nextReconcileAt: null, lastError: "stale",
		});
		expect(affected).toBe(0);
		expect(row).toEqual(before);
	});

	it("releases a reconciliation lease and schedules the next attempt", async () => {
		eqMock.mockReturnThis();
		updateMock.mockReturnValue({ eq: eqMock });
		fromMock.mockReturnValue({ update: updateMock });

		await updateAsyncOperationReconciliation({
			claim: { reconcileLockedBy: "worker-1", reconcileAttempts: 2 },
			workspaceId: "team_1",
			kind: "batch",
			internalId: "batch_1",
			nextReconcileAt: "2026-06-17T10:05:00.000Z",
			lastError: null,
		});

		expect(fromMock).toHaveBeenCalledWith("gateway_async_operations");
		expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({
			next_reconcile_at: "2026-06-17T10:05:00.000Z",
			reconcile_locked_at: null,
			reconcile_locked_by: null,
			last_reconcile_error: null,
		}));
		expect(eqMock).toHaveBeenCalledWith("workspace_id", "team_1");
		expect(eqMock).toHaveBeenCalledWith("kind", "batch");
		expect(eqMock).toHaveBeenCalledWith("reconcile_locked_by", "worker-1");
		expect(eqMock).toHaveBeenCalledWith("reconcile_attempts", 2);
		expect(eqMock).toHaveBeenCalledWith("internal_id", "batch_1");
	});
});
