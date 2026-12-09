import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	beforeRequest: vi.fn(),
	doRequestWithIR: vi.fn(),
	createImageJob: vi.fn(async () => undefined),
	releaseSpend: vi.fn(),
}));

vi.mock("@pipeline/before", () => ({ beforeRequest: mocks.beforeRequest }));
vi.mock("@pipeline/execute", () => ({ doRequestWithIR: mocks.doRequestWithIR }));
vi.mock("@core/spend-limits", () => ({ releaseSpend: mocks.releaseSpend }));
vi.mock("@core/error-handler", () => ({
	handleError: vi.fn(async ({ res }: { res: Response }) => res),
}));
vi.mock("@core/image-jobs", async (importOriginal) => ({
	...(await importOriginal<typeof import("@core/image-jobs")>()),
	createImageJob: mocks.createImageJob,
}));

import { submitImageJob } from "./images-jobs";
import { filterImageJobCandidates } from "@pipeline/execute/image-jobs";

function ctx(overrides: Record<string, unknown> = {}) {
	return {
		requestId: "req_1",
		workspaceId: "ws_1",
		model: "tencent/hy-image-v3.5-preview",
		capability: "image.generate",
		keyId: "key_1",
		body: { model: "tencent/hy-image-v3.5-preview", prompt: "A lighthouse", size: "1024x1024" },
		rawBody: { model: "tencent/hy-image-v3.5-preview", prompt: "A lighthouse", size: "1024x1024" },
		meta: { appId: null },
		providers: [{ providerId: "gmicloud", providerModelSlug: "hy-image-v3.5-preview", apiModelId: "tencent/hy-image-v3.5-preview" }],
		spendAdmission: { id: "spend_1" },
		...overrides,
	};
}

function submit(body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) {
	return submitImageJob(new Request("https://api.phaseo.app/v1/images/jobs", {
		method: "POST",
		headers: { authorization: "Bearer sk-test", ...headers },
		body: typeof body === "string" ? body : JSON.stringify(body),
	}));
}

describe("POST /v1/images/jobs", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("submits to the provider's job and returns 202 with a polling URL", async () => {
		const context = ctx();
		mocks.beforeRequest.mockResolvedValue({ ok: true, ctx: context });
		mocks.doRequestWithIR.mockResolvedValue({
			ok: true,
			result: {
				kind: "completed",
				provider: "gmicloud",
				providerModelSlug: "hy-image-v3.5-preview",
				apiModelId: "tencent/hy-image-v3.5-preview",
				keySource: "gateway",
				byokKeyId: null,
				ir: { nativeId: "gmi_req_1", data: [] },
				bill: { cost_cents: 0, currency: "USD" },
			},
		});

		const res = await submit({ model: "tencent/hy-image-v3.5-preview", prompt: "A lighthouse" });
		expect(res.status).toBe(202);
		const body = await res.json() as Record<string, any>;
		expect(body).toMatchObject({ object: "image.job", status: "queued", model: "tencent/hy-image-v3.5-preview" });
		expect(body.id).toMatch(/^imgjob_/);
		expect(body.polling_url).toBe(`https://api.phaseo.app/v1/images/jobs/${body.id}`);
		expect(typeof body.created_at).toBe("number");

		expect((context as Record<string, unknown>).imageJob).toBe(true);
		expect(mocks.beforeRequest.mock.calls[0][1]).toBe("images.generations");
		expect(mocks.createImageJob).toHaveBeenCalledWith(expect.objectContaining({
			workspaceId: "ws_1",
			jobId: body.id,
			nativeId: "gmi_req_1",
			meta: expect.objectContaining({
				provider: "gmicloud",
				providerModelSlug: "hy-image-v3.5-preview",
				keySource: "gateway",
				pricingRequest: { size: "1024x1024" },
			}),
		}));
		// Nothing is charged or held at submit; the job is billed when it completes.
		expect(mocks.releaseSpend).toHaveBeenCalledWith({ id: "spend_1" });
	});

	it("rejects zero data retention requests with 400", async () => {
		mocks.beforeRequest.mockResolvedValue({ ok: true, ctx: ctx({ zeroDataRetention: true }) });
		const res = await submit({ model: "tencent/hy-image-v3.5-preview", prompt: "A lighthouse" });
		expect(res.status).toBe(400);
		const body = await res.json() as Record<string, any>;
		expect(body.reason).toBe("image_jobs_zero_data_retention_unsupported");
		expect(mocks.doRequestWithIR).not.toHaveBeenCalled();
		expect(mocks.createImageJob).not.toHaveBeenCalled();
	});

	it("rejects streaming and partial images before admission", async () => {
		const streamed = await submit({ model: "m", prompt: "p", stream: true });
		expect(streamed.status).toBe(400);
		const partial = await submit({ model: "m", prompt: "p", partial_images: 2 });
		expect(partial.status).toBe(400);
		expect(mocks.beforeRequest).not.toHaveBeenCalled();
	});

	it("rejects multipart bodies (edits with uploads)", async () => {
		const res = await submit("--x", { "content-type": "multipart/form-data; boundary=x" });
		expect(res.status).toBe(400);
		expect(((await res.json()) as Record<string, any>).reason).toBe("image_jobs_json_only");
	});

	it("passes through the 400 for a model without a native job route", async () => {
		mocks.beforeRequest.mockResolvedValue({ ok: true, ctx: ctx({ model: "openai/gpt-image-2" }) });
		mocks.doRequestWithIR.mockImplementation(async (context: any) =>
			filterImageJobCandidates(context, [{ providerId: "openai", providerModelSlug: "gpt-image-2" } as any]));
		const res = await submit({ model: "openai/gpt-image-2", prompt: "A lighthouse" });
		expect(res.status).toBe(400);
		const body = await res.json() as Record<string, any>;
		expect(body.error).toBe("unsupported_model_or_endpoint");
		expect(body.reason).toBe("image_jobs_model_unsupported");
		expect(body.message).toContain("Beta");
		expect(mocks.createImageJob).not.toHaveBeenCalled();
	});
});

describe("filterImageJobCandidates", () => {
	it("keeps only routes with a native image job executor", () => {
		const routes = filterImageJobCandidates({ model: "tencent/hy-image-v3.5-preview", requestId: "req_1" }, [
			{ providerId: "gmicloud", providerModelSlug: "hy-image-v3.5-preview" } as any,
			{ providerId: "gmicloud", providerModelSlug: "some-other-model" } as any,
			{ providerId: "openai", providerModelSlug: "gpt-image-2" } as any,
		]);
		expect(Array.isArray(routes)).toBe(true);
		expect((routes as any[]).map((route) => `${route.providerId}:${route.providerModelSlug}`))
			.toEqual(["gmicloud:hy-image-v3.5-preview"]);
	});

	it("answers 400 when no route can run the job", async () => {
		const res = filterImageJobCandidates({ model: "openai/gpt-image-2", requestId: "req_1" }, [
			{ providerId: "openai", providerModelSlug: "gpt-image-2" } as any,
		]);
		expect(res).toBeInstanceOf(Response);
		expect((res as Response).status).toBe(400);
	});
});
