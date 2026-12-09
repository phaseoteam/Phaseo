import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExecutorExecuteArgs } from "@executors/types";
import { setupTestRuntime, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { execute, imageJobExecutor } from ".";

function args(image?: Array<string | Blob>): ExecutorExecuteArgs {
	return {
		ir: { model: "tencent/hy-image-v3.5-preview:free", prompt: "A blue mug", size: "2048x2048", ...(image ? { image } : {}) },
		requestId: "req_hy_image_test", workspaceId: "team_test", providerId: "gmicloud",
		endpoint: image ? "images.edits" : "images.generations", capability: image ? "image.edit" : "image.generate",
		protocol: "gmicloud.native", providerModelSlug: "hy-image-v3.5-preview",
		capabilityParams: null, byokMeta: [], pricingCard: null, meta: {},
	} as ExecutorExecuteArgs;
}

beforeAll(() => setupTestRuntime());
afterAll(() => teardownTestRuntime());

describe("GMI Cloud Hy Image 3.5", () => {
	it("generates through the request queue and returns an image URL", async () => {
		let body: any;
		const mock = installFetchMock([{
			match: (url, init) => url.endsWith("/api/v1/ie/requestqueue/apikey/requests") && init?.method === "POST",
			response: jsonResponse({ request_id: "hy_req_1", status: "success", outcome: { image_url: "https://gmi.example/image.png" } }),
			onRequest: (call) => { body = call.bodyJson; },
		}]);
		try {
			const request = args();
			request.meta.returnUpstreamRequest = true;
			const result = await execute(request);
			expect(body).toEqual({ model: "hy-image-v3.5-preview", payload: { prompt: "A blue mug", size: "2048x2048", generate_max_pixels: 4194304 } });
			expect((result.ir as any)?.data).toEqual([{ url: "https://gmi.example/image.png", b64Json: null, revisedPrompt: null }]);
			expect(JSON.parse(result.mappedRequest ?? "{}")).toEqual(body);
		} finally { mock.restore(); }
	});

	it("passes up to five reference URLs for editing", async () => {
		let body: any;
		const mock = installFetchMock([{
			match: (url, init) => url.endsWith("/api/v1/ie/requestqueue/apikey/requests") && init?.method === "POST",
			response: jsonResponse({ request_id: "hy_req_2", status: "success", outcome: { media_urls: [{ url: "https://gmi.example/edit.png" }] } }),
			onRequest: (call) => { body = call.bodyJson; },
		}]);
		try {
			const result = await execute(args(["https://example.com/mug.png"]));
			expect(body.payload.image).toEqual(["https://example.com/mug.png"]);
			expect((result.ir as any)?.data[0].url).toBe("https://gmi.example/edit.png");
		} finally { mock.restore(); }
	});

	it("encodes an uploaded reference image for editing", async () => {
		let body: any;
		const mock = installFetchMock([{
			match: (url, init) => url.endsWith("/api/v1/ie/requestqueue/apikey/requests") && init?.method === "POST",
			response: jsonResponse({ request_id: "hy_req_upload", status: "success", outcome: { media_urls: [{ url: "https://gmi.example/edit.png" }] } }),
			onRequest: (call) => { body = call.bodyJson; },
		}]);
		try {
			const upload = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
			const result = await execute(args([upload]));
			expect(body.payload.image[0]).toMatch(/^data:image\/png;base64,/);
			expect((result.ir as any)?.data[0].url).toBe("https://gmi.example/edit.png");
		} finally { mock.restore(); }
	});

	it("rejects more than five references before submitting", async () => {
		const result = await execute(args(Array(6).fill("https://example.com/mug.png")));
		expect(result.upstream.status).toBe(400);
		expect(result.kind === "completed" && result.terminal).toBe(true);
		expect(result.kind === "completed" && result.localClientError).toBe(true);
	});

	it("rejects combined uploads above 20 MiB before conversion", async () => {
		const upload = new Blob([new Uint8Array(7 * 1024 * 1024)], { type: "image/png" });
		const result = await execute(args([upload, upload, upload]));
		expect(result.upstream.status).toBe(400);
		expect(result.kind === "completed" && result.localClientError).toBe(true);
	});

	it("rejects either output dimension above 2K", async () => {
		const request = args();
		(request.ir as any).size = "8192x256";
		const result = await execute(request);
		expect(result.upstream.status).toBe(400);
	});

	it("does not retry a queue request accepted before a polling failure", async () => {
		const mock = installFetchMock([
			{ match: (url, init) => url.endsWith("/api/v1/ie/requestqueue/apikey/requests") && init?.method === "POST", response: jsonResponse({ request_id: "hy_req_poll", status: "processing" }) },
			{ match: (url) => url.endsWith("/api/v1/ie/requestqueue/apikey/requests/hy_req_poll"), response: jsonResponse({ error: "unavailable" }, { status: 503 }) },
		]);
		try {
			const result = await execute(args());
			expect(result.upstream.status).toBe(503);
			expect(result.kind === "completed" && result.terminal).toBe(true);
		} finally { mock.restore(); }
	});
});

describe("GMI Cloud Hy Image 3.5 image jobs", () => {
	const queueUrl = "/api/v1/ie/requestqueue/apikey/requests";

	it("submits without waiting and returns GMI's request id", async () => {
		const mock = installFetchMock([{
			match: (url, init) => url.endsWith(queueUrl) && init?.method === "POST",
			response: jsonResponse({ request_id: "hy_job_1", status: "queued" }),
		}]);
		try {
			const result = await imageJobExecutor.submit(args());
			expect(mock.calls).toHaveLength(1);
			expect(result.kind).toBe("completed");
			expect(result.upstream.ok).toBe(true);
			expect((result.ir as any)?.nativeId).toBe("hy_job_1");
			expect((result.ir as any)?.data).toEqual([]);
			expect(result.bill.cost_cents).toBe(0);
			expect(result.keySource).toBe("gateway");
		} finally { mock.restore(); }
	});

	it("does not submit an invalid request", async () => {
		const mock = installFetchMock([]);
		try {
			const request = args();
			request.ir.n = 2;
			const result = await imageJobExecutor.submit(request);
			expect(result.upstream.status).toBe(400);
			expect(mock.calls).toHaveLength(0);
		} finally { mock.restore(); }
	});

	it("reads a running job", async () => {
		const mock = installFetchMock([{
			match: (url) => url.endsWith(`${queueUrl}/hy_job_1`),
			response: jsonResponse({ request_id: "hy_job_1", status: "processing" }),
		}]);
		try {
			const result = await imageJobExecutor.poll({ nativeId: "hy_job_1", providerModelSlug: "hy-image-v3.5-preview", key: "k" });
			expect(result).toEqual({ status: "in_progress" });
			expect(mock.calls[0]?.headers?.authorization ?? mock.calls[0]?.headers?.Authorization).toBe("Bearer k");
		} finally { mock.restore(); }
	});

	it("reads a completed job with its image and usage", async () => {
		const mock = installFetchMock([{
			match: (url) => url.endsWith(`${queueUrl}/hy_job_1`),
			response: jsonResponse({ request_id: "hy_job_1", status: "success", outcome: { image_url: "https://gmi.example/image.png" } }),
		}]);
		try {
			const result = await imageJobExecutor.poll({ nativeId: "hy_job_1", providerModelSlug: "hy-image-v3.5-preview", key: "k" });
			expect(result.status).toBe("completed");
			expect(result.data).toEqual([{ url: "https://gmi.example/image.png", b64Json: null, revisedPrompt: null }]);
			expect(result.usage).toMatchObject({ requests: 1, output_image: 1 });
		} finally { mock.restore(); }
	});

	it("reports a failed job without provider text", async () => {
		const mock = installFetchMock([{
			match: (url) => url.endsWith(`${queueUrl}/hy_job_1`),
			response: jsonResponse({ request_id: "hy_job_1", status: "failed", error: "prompt echoed here" }),
		}]);
		try {
			const result = await imageJobExecutor.poll({ nativeId: "hy_job_1", providerModelSlug: null, key: "k" });
			expect(result.status).toBe("failed");
			expect(result.error?.code).toBe("provider_job_failed");
			expect(JSON.stringify(result)).not.toContain("prompt echoed");
		} finally { mock.restore(); }
	});
});
