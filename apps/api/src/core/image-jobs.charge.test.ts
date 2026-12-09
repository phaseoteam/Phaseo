import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	loadPriceCard: vi.fn(),
	calculatePricing: vi.fn(),
	applyByokServiceFee: vi.fn(),
	recordUsageAndCharge: vi.fn(async () => ({})),
}));

vi.mock("@core/async-operations", () => ({
	setAsyncOperationStatus: vi.fn(),
	markAsyncOperationBilled: vi.fn(),
	upsertAsyncOperation: vi.fn(),
	getAsyncOperation: vi.fn(),
}));
vi.mock("@pipeline/pricing/loader", () => ({ loadPriceCard: mocks.loadPriceCard }));
vi.mock("@pipeline/after/pricing", () => ({ calculatePricing: mocks.calculatePricing }));
vi.mock("@pipeline/pricing/byok-fee", () => ({ applyByokServiceFee: mocks.applyByokServiceFee }));
vi.mock("@pipeline/pricing/persist", () => ({ recordUsageAndCharge: mocks.recordUsageAndCharge }));

import { chargeImageJob, type ImageJobMeta } from "./image-jobs";

const meta: ImageJobMeta = {
	status: "completed",
	model: "tencent/hy-image-v3.5-preview",
	provider: "gmicloud",
	providerModelSlug: "hy-image-v3.5-preview",
	apiModelId: "tencent/hy-image-v3.5-preview",
	capability: "image.generate",
	internalRoute: false,
	keySource: "gateway",
	byokKeyId: null,
	apiKeyId: "key_1",
	pricingRequest: { size: "1024x1024" },
	createdAt: 0,
};

describe("chargeImageJob", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.loadPriceCard.mockResolvedValue({ provider: "gmicloud", rules: [] });
		mocks.calculatePricing.mockReturnValue({ pricedUsage: { pricing: { total_nanos: 40_000_000 } }, totalNanos: 40_000_000, totalCents: 4, currency: "USD" });
		mocks.applyByokServiceFee.mockImplementation(async (args: any) => ({ totalNanos: args.baseCostNanos, pricedUsage: args.pricedUsage }));
	});

	it("prices with the route's card and charges under the job's stable request id", async () => {
		const cost = await chargeImageJob({ workspaceId: "ws_1", jobId: "imgjob_abc", meta, usage: { requests: 1, output_image: 1 } });
		expect(cost).toEqual({ total_nanos: 40_000_000, currency: "USD" });
		expect(mocks.loadPriceCard).toHaveBeenCalledWith("gmicloud", "tencent/hy-image-v3.5-preview", "image.generate", "hy-image-v3.5-preview", false);
		expect(mocks.calculatePricing).toHaveBeenCalledWith({ requests: 1, output_image: 1 }, expect.anything(), { size: "1024x1024" });
		expect(mocks.recordUsageAndCharge).toHaveBeenCalledWith({
			requestId: "image_job:imgjob_abc",
			workspaceId: "ws_1",
			cost_nanos: 40_000_000,
			keyId: "key_1",
		});
	});

	it("refuses to settle without a price card", async () => {
		mocks.loadPriceCard.mockResolvedValue(null);
		await expect(chargeImageJob({ workspaceId: "ws_1", jobId: "imgjob_abc", meta, usage: { requests: 1 } }))
			.rejects.toThrow("image_job_price_card_missing");
		expect(mocks.recordUsageAndCharge).not.toHaveBeenCalled();
	});
});
