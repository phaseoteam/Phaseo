import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AsyncOperationRecord } from "@core/async-operations";
import type { PriceCard } from "@pipeline/pricing/types";

const dispatchMock = vi.fn();
const settleMock = vi.fn();
const releaseMock = vi.fn();
const callUpstreamMock = vi.fn();
const updateReconciliationMock = vi.fn();
const markBilledMock = vi.fn();
let store: AsyncOperationRecord | null = null;

vi.mock("@core/async-notifications", () => ({
	dispatchAsyncWebhookEventInBackground: (...args: unknown[]) => dispatchMock(...args),
}));
vi.mock("@core/async-operations", () => ({
	getAsyncOperation: async () => (store ? structuredClone(store) : null),
	upsertAsyncOperation: async (args: Record<string, unknown>) => {
		store = { ...store!, status: args.status as string, meta: args.meta as Record<string, unknown> };
	},
	isAsyncOperationBilled: async () => Boolean(store?.billedAt),
	markAsyncOperationBilled: async (...args: unknown[]) => {
		markBilledMock(...args);
		if (store) store = { ...store, billedAt: "2026-11-19T10:00:00.000Z" };
		return true;
	},
	claimAsyncOperationsForReconciliation: async () => (store ? [structuredClone(store)] : []),
	updateAsyncOperationReconciliation: (...args: unknown[]) => updateReconciliationMock(...args),
}));
vi.mock("@core/background-responses", async (importOriginal) => ({
	...(await importOriginal<typeof import("@core/background-responses")>()),
	callUpstreamResponse: (...args: unknown[]) => callUpstreamMock(...args),
}));
vi.mock("@core/wallet-reservations", () => ({
	reserveWalletCredits: vi.fn(),
	settleWalletReservation: (...args: unknown[]) => settleMock(...args),
	releaseWalletReservation: (...args: unknown[]) => releaseMock(...args),
}));
vi.mock("@pipeline/pricing/loader", () => ({
	loadPriceCard: async () => ({
		provider: "openai", model: "openai/gpt-6.2-sol", endpoint: "text.generate", effective_from: null, effective_to: null,
		currency: "USD", version: null,
		rules: [
			{ pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "5", currency: "USD", match: [], priority: 0 },
			{ pricing_plan: "standard", meter: "output_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "30", currency: "USD", match: [], priority: 0 },
		],
	} as unknown as PriceCard),
}));
vi.mock("@pipeline/pricing/persist", () => ({ recordUsageAndCharge: vi.fn() }));
vi.mock("@pipeline/pricing/byok-fee", () => ({
	applyByokServiceFee: async (args: { baseCostNanos: number; pricedUsage: unknown }) => ({ pricedUsage: args.pricedUsage, totalNanos: args.baseCostNanos }),
}));
vi.mock("@core/workspace-usage-rollups", () => ({ syncWorkspaceUsageRollupForRequest: vi.fn() }));
vi.mock("@/runtime/env", () => ({
	getBindings: () => ({}),
	getSupabaseAdmin: () => ({
		from: () => {
			const chain: any = {
				select: () => chain,
				eq: () => chain,
				order: () => chain,
				limit: async () => ({ data: [{ id: "row_1", created_at: "2026-11-19T00:00:00Z", usage: {}, pricing_lines: [] }], error: null }),
				update: () => {
					const updateChain: any = { eq: () => updateChain, select: async () => ({ data: [{ id: "row_1" }], error: null }) };
					return updateChain;
				},
			};
			return chain;
		},
	}),
}));

import { dispatchBackgroundResponseWebhooks, terminalResponseWebhookPhase } from "./response-user-webhooks";
import { finalizeBackgroundResponse } from "./response-finalization";
import { runResponseReconciliationJob } from "@pipeline/response-reconciliation";

function job(status: string, meta: Record<string, unknown> = {}): AsyncOperationRecord {
	return {
		workspaceId: "ws_1", kind: "response", internalId: "req_bg", requestId: "req_bg", sessionId: null, appId: null,
		provider: "openai", nativeId: "resp_native", model: "openai/gpt-6.2-sol", status,
		meta: {
			completionWindow: null, apiModelId: "openai/gpt-6.2-sol", providerModelSlug: "gpt-6.2-sol", gatewayModel: "openai/gpt-6.2-sol",
			capability: "text.generate", keySource: "gateway", byokKeyId: null, keyId: null,
			reservationId: "response_hold:req_bg", reservedNanos: 900_000_000, reservationStatus: "held", estimate: null, createdAt: Date.now(),
			webhook: { endpointId: "we_1", events: [] },
			...meta,
		},
		billedAt: null, nextReconcileAt: null, reconcileAttempts: 0, reconcileLockedAt: null, reconcileLockedBy: null,
		lastReconcileError: null, createdAt: null, updatedAt: null,
	};
}

const usage = { input_tokens: 1_000, output_tokens: 100, total_tokens: 1_100 };
const upstream = (status: number, body: Record<string, unknown>) =>
	({ ok: true, response: new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }) });
const events = () => dispatchMock.mock.calls.map(([args]) => {
	const call = args as Record<string, unknown>;
	return [call.phase, call.deliveryKey ?? null, call.previousStatus, call.currentStatus];
});

beforeEach(() => {
	vi.clearAllMocks();
	store = null;
	settleMock.mockImplementation(async (args: { actualNanos: number }) => ({ applied: true, alreadyApplied: false, status: "captured", amountNanos: args.actualNanos }));
	releaseMock.mockResolvedValue({ applied: true, alreadyApplied: false, status: "released" });
	updateReconciliationMock.mockResolvedValue(undefined);
});

describe("terminalResponseWebhookPhase", () => {
	it("maps response statuses to the terminal events", () => {
		expect(terminalResponseWebhookPhase("completed")).toBe("completed");
		expect(terminalResponseWebhookPhase("incomplete")).toBe("completed");
		expect(terminalResponseWebhookPhase("failed")).toBe("failed");
		expect(terminalResponseWebhookPhase("cancelled")).toBe("cancelled");
		expect(terminalResponseWebhookPhase("canceled")).toBe("cancelled");
		expect(terminalResponseWebhookPhase("queued")).toBeNull();
		expect(terminalResponseWebhookPhase("in_progress")).toBeNull();
	});
});

describe("dispatchBackgroundResponseWebhooks", () => {
	it("sends nothing for a job submitted without a webhook", () => {
		dispatchBackgroundResponseWebhooks({ record: job("queued", { webhook: undefined }), status: "completed" });
		expect(dispatchMock).not.toHaveBeenCalled();
	});

	it("skips events already delivered", () => {
		dispatchBackgroundResponseWebhooks({
			record: job("in_progress", { webhookDeliveries: { "response.status_changed:in_progress:failed": "x", "response.failed": "x" } }),
			status: "failed",
		});
		expect(dispatchMock).not.toHaveBeenCalled();
	});

	it("sends only the terminal event when the status did not move", () => {
		dispatchBackgroundResponseWebhooks({ record: job("cancelled"), status: "cancelled" });
		expect(events()).toEqual([["cancelled", null, "cancelled", "cancelled"]]);
	});
});

describe("background response webhooks from finalization", () => {
	it("sends response.status_changed when a read sees the job start", async () => {
		store = job("queued");
		await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: { id: "resp_native", status: "in_progress" } });
		expect(events()).toEqual([["status_changed", "response.status_changed:queued:in_progress", "queued", "in_progress"]]);
		expect(dispatchMock.mock.calls[0]![0]).toMatchObject({ workspaceId: "ws_1", kind: "response", internalId: "req_bg" });

		// The same status again is not a change.
		dispatchMock.mockClear();
		await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: { id: "resp_native", status: "in_progress" } });
		expect(dispatchMock).not.toHaveBeenCalled();
	});

	it("sends response.failed and response.cancelled for those terminal statuses", async () => {
		store = job("in_progress");
		await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: { id: "resp_native", status: "failed", usage: null } });
		expect(events()).toEqual([
			["status_changed", "response.status_changed:in_progress:failed", "in_progress", "failed"],
			["failed", null, "in_progress", "failed"],
		]);

		dispatchMock.mockClear();
		store = job("queued");
		await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: { id: "resp_native", status: "cancelled", usage: null } });
		expect(events()).toEqual([
			["status_changed", "response.status_changed:queued:cancelled", "queued", "cancelled"],
			["cancelled", null, "queued", "cancelled"],
		]);
	});
});

describe("background response webhooks from the reconciler", () => {
	it("sends response.completed once, after the job is billed", async () => {
		store = job("in_progress");
		callUpstreamMock.mockResolvedValue(upstream(200, { id: "resp_native", status: "completed", service_tier: "default", usage }));

		const summary = await runResponseReconciliationJob();

		expect(summary).toMatchObject({ jobsPolled: 1, jobsFinalized: 1, jobsCharged: 1 });
		expect(events()).toEqual([
			["status_changed", "response.status_changed:in_progress:completed", "in_progress", "completed"],
			["completed", null, "in_progress", "completed"],
		]);
		expect(settleMock.mock.invocationCallOrder[0]).toBeLessThan(dispatchMock.mock.invocationCallOrder[0]!);
		expect(markBilledMock.mock.invocationCallOrder[0]).toBeLessThan(dispatchMock.mock.invocationCallOrder[0]!);

		// Once the event is recorded as delivered, a later read (GET) of the finished job sends nothing.
		dispatchMock.mockClear();
		store = { ...store!, meta: { ...store!.meta, webhookDeliveries: { "response.completed": "2026-11-19T10:00:00.000Z" } } };
		await finalizeBackgroundResponse({
			workspaceId: "ws_1", responseId: "req_bg",
			upstream: { id: "resp_native", status: "completed", service_tier: "default", usage },
		});
		expect(dispatchMock).not.toHaveBeenCalled();
		expect(settleMock).toHaveBeenCalledTimes(1);
	});

	it("sends response.completed for an incomplete job", async () => {
		store = job("in_progress");
		callUpstreamMock.mockResolvedValue(upstream(200, { id: "resp_native", status: "incomplete", service_tier: "default", usage }));
		await runResponseReconciliationJob();
		expect(events()).toEqual([
			["status_changed", "response.status_changed:in_progress:incomplete", "in_progress", "incomplete"],
			["completed", null, "in_progress", "incomplete"],
		]);
	});

	it("sends response.failed for a job the provider no longer has", async () => {
		store = job("queued");
		callUpstreamMock.mockResolvedValue(upstream(404, { error: { message: "not found" } }));
		const summary = await runResponseReconciliationJob();
		expect(summary.jobsClosedMissing).toBe(1);
		expect(store!.status).toBe("failed");
		expect(events()).toEqual([
			["status_changed", "response.status_changed:queued:failed", "queued", "failed"],
			["failed", null, "queued", "failed"],
		]);
	});
});
