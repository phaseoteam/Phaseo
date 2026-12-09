import { beforeEach, describe, expect, it, vi } from "vitest";

const asyncOps = vi.hoisted(() => ({
	setAsyncOperationStatus: vi.fn(async () => undefined),
	markAsyncOperationBilled: vi.fn(async () => true),
	upsertAsyncOperation: vi.fn(async () => undefined),
	getAsyncOperation: vi.fn(),
}));

vi.mock("@core/async-operations", () => asyncOps);

import type { AsyncOperationRecord } from "@core/async-operations";
import {
	imageJobBody,
	imageJobChargeRequestId,
	pricingRequestFrom,
	reconcileImageJob,
	type ImageJobMeta,
} from "./image-jobs";

const baseMeta: ImageJobMeta = {
	status: "queued",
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
	createdAt: 1_765_000_000_000,
};

function record(overrides: Partial<AsyncOperationRecord> = {}, meta: Partial<ImageJobMeta> = {}): AsyncOperationRecord {
	const merged = { ...baseMeta, ...meta };
	return {
		workspaceId: "ws_1",
		kind: "image",
		internalId: "imgjob_abcdefghij12",
		requestId: "req_1",
		sessionId: null,
		appId: null,
		provider: "gmicloud",
		nativeId: "gmi_req_1",
		model: merged.model,
		status: merged.status,
		meta: merged as unknown as Record<string, unknown>,
		billedAt: null,
		nextReconcileAt: null,
		reconcileAttempts: 0,
		reconcileLockedAt: null,
		reconcileLockedBy: null,
		lastReconcileError: null,
		createdAt: null,
		updatedAt: null,
		...overrides,
	};
}

describe("reconcileImageJob", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("records a running job and charges nothing", async () => {
		const poll = vi.fn(async () => ({ status: "in_progress" as const }));
		const charge = vi.fn();
		const meta = await reconcileImageJob(record(), { poll, charge });
		expect(meta.status).toBe("in_progress");
		expect(poll).toHaveBeenCalledTimes(1);
		expect(charge).not.toHaveBeenCalled();
		expect(asyncOps.markAsyncOperationBilled).not.toHaveBeenCalled();
		expect(asyncOps.setAsyncOperationStatus).toHaveBeenCalledWith(expect.objectContaining({
			status: "in_progress",
			kind: "image",
		}));
	});

	it("bills a completed job once and passes the provider's images through", async () => {
		const poll = vi.fn(async () => ({
			status: "completed" as const,
			data: [{ url: "https://cdn.example/image.png", b64Json: null, revisedPrompt: null }],
			usage: { requests: 1, output_image: 1 },
		}));
		const charge = vi.fn(async () => ({ total_nanos: 40_000_000, currency: "USD" }));
		const meta = await reconcileImageJob(record({}, { status: "in_progress" }), { poll, charge });

		expect(meta.status).toBe("completed");
		expect(meta.data).toEqual([{ url: "https://cdn.example/image.png" }]);
		expect(meta.cost).toEqual({ total_nanos: 40_000_000, currency: "USD" });
		expect(charge).toHaveBeenCalledTimes(1);
		expect(charge).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_1",
			jobId: "imgjob_abcdefghij12",
			usage: { requests: 1, output_image: 1 },
		}));
		expect(asyncOps.markAsyncOperationBilled).toHaveBeenCalledTimes(1);
		expect(asyncOps.markAsyncOperationBilled).toHaveBeenCalledWith("ws_1", "image", "imgjob_abcdefghij12");

		const body = imageJobBody("https://api.phaseo.app", "imgjob_abcdefghij12", meta);
		expect(body).toMatchObject({
			object: "image.job",
			status: "completed",
			data: [{ url: "https://cdn.example/image.png" }],
			usage: { requests: 1, output_image: 1 },
			cost: { total_nanos: 40_000_000, total_usd: "0.04", currency: "USD" },
			polling_url: "https://api.phaseo.app/v1/images/jobs/imgjob_abcdefghij12",
		});
	});

	it("does not poll or bill again once a completed job is billed", async () => {
		const poll = vi.fn();
		const charge = vi.fn();
		const completed = record({ billedAt: "2026-12-09T00:00:00Z" }, {
			status: "completed",
			data: [{ url: "https://cdn.example/image.png" }],
			usage: { requests: 1, output_image: 1 },
			cost: { total_nanos: 40_000_000, currency: "USD" },
		});
		const meta = await reconcileImageJob(completed, { poll, charge });
		expect(meta.status).toBe("completed");
		expect(meta.cost?.total_nanos).toBe(40_000_000);
		expect(poll).not.toHaveBeenCalled();
		expect(charge).not.toHaveBeenCalled();
		expect(asyncOps.markAsyncOperationBilled).not.toHaveBeenCalled();
		expect(asyncOps.setAsyncOperationStatus).not.toHaveBeenCalled();
	});

	it("retries only the charge when a completed job was not billed", async () => {
		const poll = vi.fn();
		const charge = vi.fn(async () => ({ total_nanos: 40_000_000, currency: "USD" }));
		const completed = record({}, {
			status: "completed",
			data: [{ url: "https://cdn.example/image.png" }],
			usage: { requests: 1, output_image: 1 },
			billingError: "image_job_price_card_missing",
		});
		await reconcileImageJob(completed, { poll, charge });
		expect(poll).not.toHaveBeenCalled();
		expect(charge).toHaveBeenCalledTimes(1);
		expect(asyncOps.markAsyncOperationBilled).toHaveBeenCalledTimes(1);
	});

	it("keeps a completed job unbilled when its charge fails, so the next poll retries", async () => {
		const poll = vi.fn(async () => ({ status: "completed" as const, data: [{ url: "https://cdn.example/x.png" }], usage: { requests: 1 } }));
		const charge = vi.fn(async () => { throw new Error("charge_rpc_failed"); });
		const meta = await reconcileImageJob(record(), { poll, charge });
		expect(meta.status).toBe("completed");
		expect(meta.billingError).toBe("charge_rpc_failed");
		expect(asyncOps.markAsyncOperationBilled).not.toHaveBeenCalled();
	});

	it("marks a failed job settled without charging it", async () => {
		const poll = vi.fn(async () => ({ status: "failed" as const, error: { code: "provider_job_failed", message: "No image." } }));
		const charge = vi.fn();
		const meta = await reconcileImageJob(record(), { poll, charge });
		expect(meta.status).toBe("failed");
		expect(meta.error?.code).toBe("provider_job_failed");
		expect(charge).not.toHaveBeenCalled();
		expect(asyncOps.markAsyncOperationBilled).toHaveBeenCalledTimes(1);
		expect(imageJobBody("https://api.phaseo.app", "imgjob_abcdefghij12", meta)).toMatchObject({
			status: "failed",
			error: { code: "provider_job_failed" },
		});
	});

	it("leaves the job unchanged when the provider cannot be read", async () => {
		const poll = vi.fn(async () => { throw new Error("network"); });
		const meta = await reconcileImageJob(record(), { poll, charge: vi.fn() });
		expect(meta.status).toBe("queued");
		expect(asyncOps.setAsyncOperationStatus).not.toHaveBeenCalled();
	});
});

describe("image job helpers", () => {
	it("charges under one request id per job", () => {
		expect(imageJobChargeRequestId("imgjob_abc")).toBe("image_job:imgjob_abc");
	});

	it("keeps only price-relevant request fields", () => {
		expect(pricingRequestFrom({ prompt: "secret", image: ["https://x"], size: "1024x1024", quality: "high" }))
			.toEqual({ size: "1024x1024", quality: "high" });
	});
});
