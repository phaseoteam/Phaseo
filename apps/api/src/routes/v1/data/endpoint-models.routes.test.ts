import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchCatalogueMock = vi.fn();

vi.mock("@pipeline/before/guards", () => ({
	guardAuth: vi.fn(async () => ({ ok: true, value: { workspaceId: "ws_test", apiKeyId: "key_test" } })),
}));

vi.mock("../control/models.catalogue", async () => {
	const actual = await vi.importActual<typeof import("../control/models.catalogue")>("../control/models.catalogue");
	return { ...actual, fetchCatalogue: (...args: any[]) => fetchCatalogueMock(...args) };
});

import { inferenceRouter } from "./index";

const testEnv = {
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
	KEY_PEPPER_ACTIVE: "test-pepper",
	GATEWAY_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined },
} as any;

const testExecutionContext = {
	waitUntil: () => undefined,
	passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

describe("per-endpoint model list mounts", () => {
	beforeEach(() => {
		fetchCatalogueMock.mockReset();
		fetchCatalogueMock.mockResolvedValue([]);
	});

	it.each([
		"embeddings/models",
		"rerank/models",
		"audio/speech/models",
		"audio/transcriptions/models",
		"images/models",
	])("serves GET /%s", async (path) => {
		const response = await inferenceRouter.fetch(new Request(`https://example.com/${path}`), testEnv, testExecutionContext);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ object: "list", data: [] });
		expect(fetchCatalogueMock).toHaveBeenCalledTimes(1);
	});

	it("serves GET /audio/transcriptions/models/{author}/{slug}", async () => {
		const response = await inferenceRouter.fetch(
			new Request("https://example.com/audio/transcriptions/models/openai/whisper-1"),
			testEnv,
			testExecutionContext,
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ error: "not_found" });
	});
});
