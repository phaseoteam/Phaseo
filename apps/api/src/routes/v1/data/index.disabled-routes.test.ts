import { describe, expect, it } from "vitest";

import { inferenceRouter } from "./index";

const testEnv = {
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
	KEY_PEPPER_ACTIVE: "test-pepper",
	OPENAI_API_KEY: "test-openai-key",
	VIDEO_API_ENABLED: "true",
	GATEWAY_CACHE: {
		get: async () => null,
		put: async () => undefined,
		delete: async () => undefined,
	},
} as any;

const testExecutionContext = {
	waitUntil: () => undefined,
	passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

function request(url: string, init?: RequestInit): Promise<Response> {
	return inferenceRouter.fetch(new Request(url, init), testEnv, testExecutionContext);
}

describe("inferenceRouter staged feature mounts", () => {
	it.each(["completions", "ocr", "rerank", "embeddings", "moderations", "images/generations", "audio/speech", "audio/transcriptions", "audio/translations"])("mounts authenticated /%s inference", async (path) => {
		const response = await request(`https://example.com/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
		expect(response.status).toBe(401);
	});

	it("mounts the authenticated video router instead of the permanent shim", async () => {
		const response = await request("https://example.com/videos");

		expect(response.status).toBe(401);
		expect(await response.json()).not.toMatchObject({ feature: "videos" });
	});

	it("mounts public batch, file, and music routes", async () => {
		const capabilitiesResponse = await request("https://example.com/batches/capabilities");
		const batchResponse = await request("https://example.com/batches/batch_123");
		const batchAliasResponse = await request("https://example.com/batch", {
			method: "POST",
		});
		const batchFileResponse = await request("https://example.com/batches/files/file_123/content");
		const fileResponse = await request("https://example.com/files/file_123/content");
		const musicResponse = await request("https://example.com/music/generate", {
			method: "POST",
		});

		expect(capabilitiesResponse.status).not.toBe(501);
		expect(batchResponse.status).not.toBe(501);
		expect(batchAliasResponse.status).not.toBe(501);
		expect(batchFileResponse.status).not.toBe(501);
		expect(fileResponse.status).not.toBe(501);

		expect(await batchResponse.json()).not.toMatchObject({ feature: "batches" });
		expect(await batchAliasResponse.json()).not.toMatchObject({ feature: "batches" });
		expect(await batchFileResponse.json()).not.toMatchObject({ feature: "files" });
		expect(await fileResponse.json()).not.toMatchObject({ feature: "files" });

		expect(musicResponse.status).toBe(401);
		expect(await musicResponse.json()).not.toMatchObject({
			code: "not_implemented",
			feature: "music",
		});
	});
});
