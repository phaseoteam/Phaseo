import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AsyncOperationRecord } from "@core/async-operations";
import type { PriceCard } from "@pipeline/pricing/types";

const getAsyncOperationMock = vi.fn();
const upsertAsyncOperationMock = vi.fn();
const isAsyncOperationBilledMock = vi.fn();
const markAsyncOperationBilledMock = vi.fn();
const settleWalletReservationMock = vi.fn();
const releaseWalletReservationMock = vi.fn();
const loadPriceCardMock = vi.fn();
const recordUsageAndChargeMock = vi.fn();
const syncRollupMock = vi.fn();
const requestUpdates: Array<Record<string, unknown>> = [];
const recordFactMock = vi.fn();

vi.mock("@core/async-operations", () => ({
	getAsyncOperation: (...args: unknown[]) => getAsyncOperationMock(...args),
	upsertAsyncOperation: (...args: unknown[]) => upsertAsyncOperationMock(...args),
	isAsyncOperationBilled: (...args: unknown[]) => isAsyncOperationBilledMock(...args),
	markAsyncOperationBilled: (...args: unknown[]) => markAsyncOperationBilledMock(...args),
}));
vi.mock("@core/async-job-facts", async (importOriginal) => ({
	...(await importOriginal<typeof import("@core/async-job-facts")>()),
	recordAsyncJobFact: (...args: unknown[]) => recordFactMock(...args),
}));
vi.mock("@core/wallet-reservations", () => ({
	reserveWalletCredits: vi.fn(),
	settleWalletReservation: (...args: unknown[]) => settleWalletReservationMock(...args),
	releaseWalletReservation: (...args: unknown[]) => releaseWalletReservationMock(...args),
}));
vi.mock("@pipeline/pricing/loader", () => ({ loadPriceCard: (...args: unknown[]) => loadPriceCardMock(...args) }));
vi.mock("@pipeline/pricing/persist", () => ({ recordUsageAndCharge: (...args: unknown[]) => recordUsageAndChargeMock(...args) }));
vi.mock("@pipeline/pricing/byok-fee", () => ({
	applyByokServiceFee: async (args: { isByok: boolean; baseCostNanos: number; pricedUsage: unknown }) => ({
		pricedUsage: args.pricedUsage,
		totalNanos: args.isByok ? Math.round(args.baseCostNanos * 0.025) : args.baseCostNanos,
	}),
}));
vi.mock("@core/workspace-usage-rollups", () => ({ syncWorkspaceUsageRollupForRequest: (...args: unknown[]) => syncRollupMock(...args) }));
vi.mock("@/runtime/env", () => ({
	getBindings: () => ({}),
	getSupabaseAdmin: () => ({
		from: () => {
			const chain: any = {
				select: () => chain,
				eq: () => chain,
				order: () => chain,
				limit: async () => ({ data: [{ id: "row_1", created_at: "2026-11-19T00:00:00Z", usage: {}, pricing_lines: [] }], error: null }),
				update: (patch: Record<string, unknown>) => {
					requestUpdates.push(patch);
					const updateChain: any = { eq: () => updateChain, select: async () => ({ data: [{ id: "row_1" }], error: null }) };
					return updateChain;
				},
			};
			return chain;
		},
	}),
}));

import { finalizeBackgroundResponse } from "./response-finalization";
import { computeBill } from "@pipeline/pricing/engine";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";

const card = {
	provider: "openai",
	model: "openai/gpt-6.2-astra",
	endpoint: "text.generate",
	effective_from: null,
	effective_to: null,
	currency: "USD",
	version: null,
	rules: [
		{ pricing_plan: "standard", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "5", currency: "USD", match: [], priority: 0 },
		{ pricing_plan: "standard", meter: "cached_read_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "0.5", currency: "USD", match: [], priority: 0 },
		{ pricing_plan: "standard", meter: "output_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "30", currency: "USD", match: [], priority: 0 },
		{ pricing_plan: "priority", meter: "input_text_tokens", unit: "token", unit_size: 1_000_000, price_per_unit: "10", currency: "USD", match: [], priority: 0 },
	],
} as unknown as PriceCard;

const usage = { input_tokens: 100_000, input_tokens_details: { cached_tokens: 20_000 }, output_tokens: 10_000, output_tokens_details: { reasoning_tokens: 4_000 }, total_tokens: 110_000 };
const standardNanos = Number(computeBill(normalizeTextUsageForPricing(usage)!, card, { pricing_plan: "standard" }, "standard").pricing.total_nanos);

function record(meta: Record<string, unknown> = {}, extra: Partial<AsyncOperationRecord> = {}): AsyncOperationRecord {
	return {
		workspaceId: "ws_1", kind: "response", internalId: "req_bg", requestId: "req_bg", sessionId: null, appId: null,
		provider: "openai", nativeId: "resp_native", model: "openai/gpt-6.2-astra", status: "queued",
		meta: {
			completionWindow: "8h", apiModelId: "openai/gpt-6.2-astra", providerModelSlug: "gpt-6.2-astra", gatewayModel: "openai/gpt-6.2-astra",
			capability: "text.generate", keySource: "gateway", byokKeyId: null, keyId: "11111111-1111-4111-8111-111111111111",
			reservationId: "response_hold:req_bg", reservedNanos: 900_000_000, reservationStatus: "held", estimate: null, createdAt: 1,
			...meta,
		},
		billedAt: null, nextReconcileAt: null, reconcileAttempts: 0, reconcileLockedAt: null, reconcileLockedBy: null,
		lastReconcileError: null, createdAt: null, updatedAt: null,
		...extra,
	};
}

const completed = (serviceTier = "default") => ({ id: "resp_native", object: "response", status: "completed", background: true, service_tier: serviceTier, output: [], usage });

beforeEach(() => {
	vi.clearAllMocks();
	requestUpdates.length = 0;
	recordFactMock.mockResolvedValue(true);
	isAsyncOperationBilledMock.mockResolvedValue(false);
	markAsyncOperationBilledMock.mockResolvedValue(true);
	loadPriceCardMock.mockResolvedValue(card);
	settleWalletReservationMock.mockImplementation(async (args: { actualNanos: number }) => ({ applied: true, alreadyApplied: false, status: "captured", amountNanos: args.actualNanos }));
	releaseWalletReservationMock.mockResolvedValue({ applied: true, alreadyApplied: false, status: "released", amountNanos: 0 });
});

describe("finalizeBackgroundResponse", () => {
	it("records the job's time to result once it finishes, from the provider's timestamps", async () => {
		getAsyncOperationMock.mockResolvedValue(record());
		await finalizeBackgroundResponse({
			workspaceId: "ws_1", responseId: "req_bg",
			upstream: { ...completed("default"), created_at: 1_763_546_400, completed_at: 1_763_546_400 + 3 * 3600 },
		});
		expect(recordFactMock).toHaveBeenCalledTimes(1);
		expect(recordFactMock.mock.calls[0][0]).toMatchObject({
			workspace_id: "ws_1", kind: "response", internal_id: "req_bg", provider_slug: "openai",
			model_slug: "openai/gpt-6.2-astra", api_model_id: "openai/gpt-6.2-astra", async_tier: "background_8h",
			outcome: "completed", turnaround_ms: 3 * 3600 * 1000, timing_source: "upstream", within_window: true,
		});

		// A job still running records nothing; a billed job is not recorded again.
		recordFactMock.mockClear();
		getAsyncOperationMock.mockResolvedValue(record());
		await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: { ...completed(), status: "in_progress" } });
		getAsyncOperationMock.mockResolvedValue(record({}, { status: "completed", billedAt: "2026-11-19T01:00:00Z" }));
		await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed() });
		expect(recordFactMock).not.toHaveBeenCalled();
	});


	it("defers billed_at until the fact exists and retries the same capture", async () => {
		getAsyncOperationMock.mockResolvedValue(record());
		syncRollupMock.mockRejectedValueOnce(new Error("request fact pending"));
		const args = { workspaceId: "ws_1", responseId: "req_bg", upstream: completed() };
		const first = await finalizeBackgroundResponse(args);
		expect(syncRollupMock).toHaveBeenCalledWith(expect.objectContaining({ requireFact: true }));
		expect(markAsyncOperationBilledMock).not.toHaveBeenCalled();
		getAsyncOperationMock.mockResolvedValue(record({ charged: true, costNanos: first.costNanos, finalizedAt: "2026-11-19T01:00:00Z" }));
		settleWalletReservationMock.mockResolvedValueOnce({ status: "captured", alreadyApplied: true });
		await finalizeBackgroundResponse(args);
		expect(settleWalletReservationMock.mock.calls[1]).toEqual(settleWalletReservationMock.mock.calls[0]);
		expect(markAsyncOperationBilledMock).toHaveBeenCalledTimes(1);
	});

	it("bills an 8h job at 0.6x Standard when the provider ran it on Standard processing, once", async () => {
		getAsyncOperationMock.mockResolvedValue(record());
		const result = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("default") });
		// 80k uncached input at $5/M + 20k cached at $0.50/M + 10k output at $30/M = $0.71.
		expect(standardNanos).toBe(710_000_000);
		expect(result).toMatchObject({ status: "completed", charged: true, costNanos: Math.round(standardNanos * 0.6), reason: "captured" });
		expect(settleWalletReservationMock).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_1", reservationId: "response_hold:req_bg", actualNanos: Math.round(standardNanos * 0.6),
		}));
		expect(requestUpdates[0]).toMatchObject({ cost_nanos: Math.round(standardNanos * 0.6), billing_request_id: null });
		expect(markAsyncOperationBilledMock).toHaveBeenCalledWith("ws_1", "response", "req_bg");
		expect(upsertAsyncOperationMock).toHaveBeenLastCalledWith(expect.objectContaining({
			kind: "response", internalId: "req_bg", status: "completed", requestId: "req_bg", nativeId: "resp_native",
			meta: expect.objectContaining({ pricingPlan: "background_8h", charged: true }),
		}));

		// A second read of the finished job does not bill again.
		vi.clearAllMocks();
		getAsyncOperationMock.mockResolvedValue(record({ charged: true, costNanos: Math.round(standardNanos * 0.6) }, { status: "completed", billedAt: "2026-11-19T01:00:00Z" }));
		const again = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("default") });
		expect(again).toMatchObject({ reason: "already_billed", charged: true });
		expect(settleWalletReservationMock).not.toHaveBeenCalled();
		expect(recordUsageAndChargeMock).not.toHaveBeenCalled();
		expect(markAsyncOperationBilledMock).not.toHaveBeenCalled();
	});

	it("bills Standard when the provider did not run the window on Standard processing", async () => {
		getAsyncOperationMock.mockResolvedValue(record());
		const result = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("flex") });
		expect(result).toMatchObject({ charged: true, costNanos: standardNanos });
		expect(upsertAsyncOperationMock).toHaveBeenLastCalledWith(expect.objectContaining({ meta: expect.objectContaining({ pricingPlan: "standard" }) }));
	});

	it("settles the full reported usage when it exceeds the estimated hold", async () => {
		getAsyncOperationMock.mockResolvedValue(record({ completionWindow: null, reservedNanos: 1_000_000 }));
		const result = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("default") });
		expect(result).toMatchObject({ charged: true, costNanos: standardNanos, reason: "captured" });
		expect(settleWalletReservationMock).toHaveBeenCalledWith(expect.objectContaining({ actualNanos: standardNanos }));
	});

	it("bills a 2h job at 0.7x", async () => {
		getAsyncOperationMock.mockResolvedValue(record({ completionWindow: "2h" }));
		const result = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("default") });
		expect(result.costNanos).toBe(Math.round(standardNanos * 0.7));
	});

	it("settles the amount computed the first time on a retry", async () => {
		getAsyncOperationMock.mockResolvedValue(record({ finalizedAt: "2026-11-19T01:00:00Z", costNanos: 123_456 }, { status: "completed" }));
		const result = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("default") });
		expect(result.costNanos).toBe(123_456);
		expect(settleWalletReservationMock).toHaveBeenCalledWith(expect.objectContaining({ actualNanos: 123_456 }));
	});

	it("charges directly under its own charge ID when no credit was held", async () => {
		getAsyncOperationMock.mockResolvedValue(record({ completionWindow: null, reservationId: null, reservedNanos: 0 }));
		const result = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("default") });
		expect(result).toMatchObject({ charged: true, costNanos: standardNanos, reason: "charged_without_reservation" });
		expect(recordUsageAndChargeMock).toHaveBeenCalledWith({
			requestId: "response_capture:req_bg", workspaceId: "ws_1", cost_nanos: standardNanos, keyId: "11111111-1111-4111-8111-111111111111",
		});
		expect(requestUpdates[0]).toMatchObject({ billing_request_id: "response_capture:req_bg" });
	});

	it("releases the hold for a cancelled job with no usage", async () => {
		getAsyncOperationMock.mockResolvedValue(record());
		const result = await finalizeBackgroundResponse({
			workspaceId: "ws_1", responseId: "req_bg",
			upstream: { id: "resp_native", status: "cancelled", background: true, output: [], usage: null },
		});
		expect(result).toMatchObject({ status: "cancelled", charged: false, costNanos: 0, reason: "released" });
		expect(releaseWalletReservationMock).toHaveBeenCalledWith(expect.objectContaining({ reservationId: "response_hold:req_bg" }));
		expect(settleWalletReservationMock).not.toHaveBeenCalled();
		expect(markAsyncOperationBilledMock).toHaveBeenCalled();
	});

	it("only records progress for a job still running", async () => {
		getAsyncOperationMock.mockResolvedValue(record());
		const result = await finalizeBackgroundResponse({
			workspaceId: "ws_1", responseId: "req_bg",
			upstream: { id: "resp_native", status: "in_progress", background: true, output: [], usage: null },
		});
		expect(result).toMatchObject({ status: "in_progress", reason: "not_terminal" });
		expect(upsertAsyncOperationMock).toHaveBeenCalledWith(expect.objectContaining({ status: "in_progress" }));
		expect(settleWalletReservationMock).not.toHaveBeenCalled();
		expect(markAsyncOperationBilledMock).not.toHaveBeenCalled();
	});

	it("keeps the hold when the price card is missing", async () => {
		getAsyncOperationMock.mockResolvedValue(record());
		loadPriceCardMock.mockResolvedValue(null);
		const result = await finalizeBackgroundResponse({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed("default") });
		expect(result).toMatchObject({ charged: false, reason: "price_card_missing" });
		expect(settleWalletReservationMock).not.toHaveBeenCalled();
		expect(releaseWalletReservationMock).not.toHaveBeenCalled();
		expect(markAsyncOperationBilledMock).not.toHaveBeenCalled();
	});
});
