import { expect, it, vi } from "vitest";
import { createJobObserver } from "@/observability/jobs";
import type { GatewayBindings } from "@/runtime/env";
import { runThreeDReconciliation } from "./three-d";

const mocks = vi.hoisted(() => ({
	logs: vi.fn(), poll: vi.fn(), release: vi.fn(), claim: vi.fn(), retry: vi.fn(),
}));
vi.mock("../../../../packages/shared/observability/index.mjs", () => ({
	emitLogs: mocks.logs, telemetryConfig: () => ({}), safeError: () => ({}),
}));
vi.mock("@/runtime/env", () => ({
	configureRuntime: vi.fn(), clearRuntime: vi.fn(),
	getSupabaseAdmin: () => {
		const query = { update: () => query, eq: () => query, is: () => ({ error: null }) };
		return { from: () => query };
	},
}));
vi.mock("@providers/openrouter/three-d", () => ({ pollThreeD: mocks.poll }));
vi.mock("@core/wallet-reservations", () => ({ releaseWalletReservation: mocks.release }));
vi.mock("@core/workspace-usage-rollups", () => ({}));
vi.mock("@core/async-operations", () => ({
	claimAsyncOperationsForReconciliation: mocks.claim, updateAsyncOperationReconciliation: mocks.retry,
	markAsyncOperationBilled: vi.fn(),
	getAsyncOperation: async () => ({
		status: "failed", workspaceId: "ws", internalId: "abandoned",
		meta: { reservationId: "3d_hold:timeout", amount: 10 },
	}),
}));

it.each([false, true])("reports actual reconciliation with polling enabled = %s", async enabled => {
	vi.clearAllMocks();
	const env = { OPENROUTER_API_KEY: enabled ? "fixture" : undefined } as GatewayBindings;
	const jobs = createJobObserver(env, 1);
	const job = { kind: "3d", provider: "openrouter", workspaceId: "ws", status: "queued", nativeId: "3d-live" };
	mocks.claim.mockResolvedValue([
		job,
		{ ...job, nativeId: null, status: "failed", meta: { reservationId: "3d_hold:x", amount: 10 } },
		{ ...job, nativeId: null, internalId: "abandoned", status: "submitting", createdAt: new Date(0).toISOString() },
	]);
	mocks.poll.mockResolvedValue({ status: "queued" });
	mocks.release.mockResolvedValue({ applied: true, status: "released" });
	await runThreeDReconciliation(env, jobs);
	await jobs.flush();
	expect(mocks.poll).toHaveBeenCalledTimes(enabled ? 1 : 0);
	expect(mocks.release).toHaveBeenCalledTimes(2);
	expect(mocks.release).toHaveBeenCalledWith(expect.objectContaining({ reservationId: "3d_hold:timeout" }));
	expect(mocks.retry).toHaveBeenCalledWith(expect.objectContaining({ claim: job, clearLease: true }));
	const [event] = mocks.logs.mock.calls[0][1];
	expect(event).toMatchObject({ job: "three_d_reconciliation", outcome: "completed" });
	expect(event.reason).toBe(enabled ? undefined : "provider_polling_unavailable");
});
