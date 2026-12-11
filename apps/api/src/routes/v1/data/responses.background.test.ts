import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AsyncOperationRecord } from "@core/async-operations";

const getAsyncOperationMock = vi.fn();
const finalizeMock = vi.fn();
const loadByokKeyMock = vi.fn();
const fetchMock = vi.fn();

vi.mock("@pipeline/before/guards", () => ({
	guardAuth: async (req: Request) => ({
		ok: true,
		value: { requestId: "req_poll", workspaceId: req.headers.get("x-test-workspace") ?? "ws_1", apiKeyId: "key_1", apiKeyRef: null, apiKeyKid: null },
	}),
}));
vi.mock("@core/async-operations", () => ({
	getAsyncOperation: (...args: unknown[]) => getAsyncOperationMock(...args),
	upsertAsyncOperation: vi.fn(),
}));
vi.mock("@core/response-finalization", () => ({ finalizeBackgroundResponse: (...args: unknown[]) => finalizeMock(...args) }));
vi.mock("@providers/byok", () => ({ loadByokKey: (...args: unknown[]) => loadByokKeyMock(...args) }));
vi.mock("@/runtime/env", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/runtime/env")>()),
	getBindings: () => ({ OPENAI_API_KEY: "sk-gateway" }),
}));

import { cancelBackgroundResponseHandler, getBackgroundResponseHandler } from "./responses.background";

function job(meta: Record<string, unknown> = {}): AsyncOperationRecord {
	return {
		workspaceId: "ws_1", kind: "response", internalId: "req_bg", requestId: "req_bg", sessionId: null, appId: null,
		provider: "openai", nativeId: "resp_native", model: "openai/gpt-6.2-astra", status: "queued",
		meta: { completionWindow: "8h", keySource: "gateway", byokKeyId: null, apiModelId: "openai/gpt-6.2-astra", ...meta },
		billedAt: null, nextReconcileAt: null, reconcileAttempts: 0, reconcileLockedAt: null, reconcileLockedBy: null,
		lastReconcileError: null, createdAt: null, updatedAt: null,
	};
}

const completed = {
	id: "resp_native", object: "response", created_at: 1_763_500_000, completed_at: 1_763_500_300, status: "completed", background: true,
	model: "gpt-6.2-astra-2026-11-01", service_tier: "default", billing: { payer: "openai" },
	output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done.", annotations: [] }] }],
	usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 120 },
};

function request(path: string, method = "GET", workspace = "ws_1") {
	return new Request(`https://api.phaseo.app${path}`, { method, headers: { "x-test-workspace": workspace } });
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("fetch", fetchMock);
	getAsyncOperationMock.mockImplementation(async (workspaceId: string, kind: string, id: string) =>
		workspaceId === "ws_1" && kind === "response" && id === "req_bg" ? job() : null);
	finalizeMock.mockResolvedValue({ status: "completed", charged: true, costNanos: 1, reason: "captured" });
	fetchMock.mockImplementation(async () => new Response(JSON.stringify(completed), { status: 200, headers: { "content-type": "application/json" } }));
});
afterEach(() => vi.unstubAllGlobals());

describe("GET /v1/responses/:id", () => {
	it("is 404 for another workspace's response, without calling the provider", async () => {
		const response = await getBackgroundResponseHandler(request("/v1/responses/req_bg", "GET", "ws_other"));
		expect(response.status).toBe(404);
		expect(getAsyncOperationMock).toHaveBeenCalledWith("ws_other", "response", "req_bg", undefined);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(finalizeMock).not.toHaveBeenCalled();
	});

	it("is 404 for an unknown ID", async () => {
		const response = await getBackgroundResponseHandler(request("/v1/responses/req_missing"));
		expect(response.status).toBe(404);
	});

	it("returns a finished job in the POST shape and bills it from the provider's object", async () => {
		const response = await getBackgroundResponseHandler(request("/v1/responses/req_bg"));
		expect(response.status).toBe(200);
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(String(url)).toBe("https://api.openai.com/v1/responses/resp_native");
		expect(init).toMatchObject({ method: "GET", headers: expect.objectContaining({ Authorization: "Bearer sk-gateway" }) });
		expect(finalizeMock).toHaveBeenCalledWith({ workspaceId: "ws_1", responseId: "req_bg", upstream: completed });
		const body = await response.json() as Record<string, any>;
		expect(body).toMatchObject({
			id: "req_bg", nativeResponseId: "resp_native", object: "response", status: "completed", background: true,
			model: "openai/gpt-6.2-astra", service_tier: "default", completed_at: 1_763_500_300,
			usage: expect.objectContaining({ input_tokens: 100, output_tokens: 20 }),
		});
		expect(body.output[0]).toMatchObject({ type: "message", content: [expect.objectContaining({ type: "output_text", text: "Done." })] });
	});

	it("returns a running job as in_progress with no usage", async () => {
		fetchMock.mockResolvedValue(new Response(JSON.stringify({ ...completed, status: "in_progress", output: [], usage: null }), { status: 200 }));
		const body = await (await getBackgroundResponseHandler(request("/v1/responses/req_bg"))).json() as Record<string, any>;
		expect(body).toMatchObject({ id: "req_bg", status: "in_progress", output: [], usage: null, background: true });
	});

	it("uses the workspace's BYOK key for a job submitted with it", async () => {
		getAsyncOperationMock.mockResolvedValue(job({ keySource: "byok", byokKeyId: "byok_1" }));
		loadByokKeyMock.mockResolvedValue({ key: "sk-customer" });
		await getBackgroundResponseHandler(request("/v1/responses/req_bg"));
		expect(loadByokKeyMock).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "ws_1", providerId: "openai" }));
		expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ headers: expect.objectContaining({ Authorization: "Bearer sk-customer" }) });
	});

	it("maps a provider error without billing", async () => {
		fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: "No response found", type: "invalid_request_error", code: "not_found" } }), { status: 404, headers: { "content-type": "application/json" } }));
		const response = await getBackgroundResponseHandler(request("/v1/responses/req_bg"));
		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(finalizeMock).not.toHaveBeenCalled();
	});
});

describe("POST /v1/responses/:id/cancel", () => {
	it("cancels upstream, finalizes the cancelled job, and returns it as cancelled", async () => {
		fetchMock.mockResolvedValue(new Response(JSON.stringify({ ...completed, status: "cancelled", output: [], usage: null }), { status: 200 }));
		const response = await cancelBackgroundResponseHandler(request("/v1/responses/req_bg/cancel", "POST"));
		expect(response.status).toBe(200);
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(String(url)).toBe("https://api.openai.com/v1/responses/resp_native/cancel");
		expect(init).toMatchObject({ method: "POST" });
		expect(finalizeMock).toHaveBeenCalledWith(expect.objectContaining({ responseId: "req_bg", upstream: expect.objectContaining({ status: "cancelled" }) }));
		expect(await response.json()).toMatchObject({ id: "req_bg", status: "cancelled", background: true });
	});

	it("is 404 for another workspace's response", async () => {
		const response = await cancelBackgroundResponseHandler(request("/v1/responses/req_bg/cancel", "POST", "ws_other"));
		expect(response.status).toBe(404);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
