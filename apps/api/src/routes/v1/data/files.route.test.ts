import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	authResult: {
		ok: true as const,
		workspaceId: "ws_files_test",
		apiKeyId: "key_files_test",
		apiKeyRef: "kid_files_test",
		apiKeyKid: "files_test_kid",
		userId: null,
		internal: false,
	},
	fileMeta: new Map<string, Record<string, unknown>>(),
	uploadClaim: { ok: true, reason: null as string | null },
	finishClaimError: null as Error | null,
	fallbackClaimUpdates: [] as Array<Record<string, unknown>>,
	batchApiEnabled: true,
	fetchCalls: [] as Array<{
		url: string;
		method: string;
		headers: Record<string, string>;
	}>,
}));

function resetState() {
	state.authResult.workspaceId = "ws_files_test";
	state.fileMeta.clear();
	state.uploadClaim = { ok: true, reason: null };
	state.finishClaimError = null;
	state.fallbackClaimUpdates = [];
	state.batchApiEnabled = true;
	state.fetchCalls = [];
}

function fileKey(workspaceId: string, fileId: string) {
	return `${workspaceId}:${fileId}`;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			...headers,
		},
	});
}

vi.mock("@pipeline/before/auth", () => ({
	authenticate: vi.fn(async () => state.authResult),
}));

vi.mock("@core/feature-flags", () => ({
	getBatchApiFeatureGateName: () => "gateway_batch_api",
	isBatchApiAccessEnabled: vi.fn(async () => state.batchApiEnabled),
}));

vi.mock("@/runtime/env", () => ({
	getBindings: () => ({
		OPENAI_API_KEY: "test-openai-key",
		OPENAI_BASE_URL: "https://api.openai.example/v1",
		MOONSHOT_API_KEY: "test-moonshot-key",
		MOONSHOT_AI_BASE_URL: "https://api.moonshot.example",
		BATCH_API_PREVIEW_PROVIDERS: "openai,anthropic,google-ai-studio,mistral,moonshotai,x-ai,groq,together",
	}),
	getSupabaseAdmin: () => ({
		rpc: vi.fn(async (name: string) => {
			if (name === "gateway_finish_batch_file_upload" && state.finishClaimError) {
				return { data: null, error: state.finishClaimError };
			}
			return {
				data: name === "gateway_claim_batch_file_upload" ? [state.uploadClaim] : null,
				error: null,
			};
		}),
		from: vi.fn(() => ({
			// Credential-mode and BYOK lookups: no route rows, no BYOK keys.
			select: () => {
				const chain: Record<string, unknown> = {
					eq: () => chain,
					limit: async () => ({ data: [], error: null }),
					maybeSingle: async () => ({ data: null, error: null }),
					then: (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null }),
				};
				return chain;
			},
			update: (patch: Record<string, unknown>) => ({
				eq: (workspaceColumn: string, workspaceId: string) => ({
					eq: async (uploadColumn: string, uploadId: string) => {
						state.fallbackClaimUpdates.push({ patch, workspaceColumn, workspaceId, uploadColumn, uploadId });
						return { error: null };
					},
				}),
			}),
		})),
	}),
}));

vi.mock("@providers/keys", () => ({
	resolveProviderKey: vi.fn(() => ({ key: "test-openai-key" })),
}));

vi.mock("@core/batch-jobs", () => ({
	getBatchFileMeta: vi.fn(async (workspaceId: string, fileId: string) => {
		return state.fileMeta.get(fileKey(workspaceId, fileId)) ?? null;
	}),
	saveBatchFileMeta: vi.fn(async (workspaceId: string, fileId: string, meta: Record<string, unknown>) => {
		state.fileMeta.set(fileKey(workspaceId, fileId), { ...meta });
	}),
}));

vi.mock("../../utils", () => ({
	withRuntime: (handler: (req: Request) => Promise<Response>) => async (c: any) => handler(c.req.raw),
}));

describe("filesRoutes", () => {
	beforeEach(() => {
		resetState();
		vi.resetModules();
		vi.unstubAllGlobals();
	});

	it.each(["image", "video"])("uploads Moonshot %s without batch access", async (purpose) => {
		state.batchApiEnabled = false;
		const fetchMock = vi.fn(async () => jsonResponse({ id: "kimi-file" }));
		vi.stubGlobal("fetch", fetchMock);
		const { filesRoutes } = await import("./files");
		const form = new FormData();
		form.set("purpose", purpose);
		form.set("file", new File(["abc"], purpose === "image" ? "img.png" : "clip.mp4", { type: purpose === "image" ? "image/png" : "video/mp4" }));
		const response = await filesRoutes.request("https://example.com/?provider=moonshotai", { method: "POST", body: form });
		expect(response.status).toBe(200);
		expect(state.fileMeta.get(fileKey("ws_files_test", "kimi-file"))).toMatchObject({ purpose, provider: "moonshotai", keySource: "gateway" });
	});

	it.each(["mismatch", "duplicate", "svg"])("rejects invalid Kimi media uploads (%s) before forwarding", async (kind) => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const { filesRoutes } = await import("./files");
		const form = new FormData();
		form.set("purpose", kind === "mismatch" ? "video" : "image");
		if (kind === "duplicate") form.append("purpose", "batch");
		form.set("file", new File(["abc"], kind === "svg" ? "file.svg" : "file.png", { type: "image/png" }));
		const response = await filesRoutes.request("https://example.com/?provider=moonshotai", { method: "POST", body: form });
		expect(response.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("allows workspace-owned OpenAI user data uploads when Batch is disabled", async () => {
		state.batchApiEnabled = false;
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === "https://api.openai.example/v1/files" && init?.method === "POST") return jsonResponse({ id: "file-audio", purpose: "user_data", status: "processed", bytes: 3 });
			throw new Error("Unexpected upstream request");
		});
		vi.stubGlobal("fetch", fetchMock);
		const { filesRoutes } = await import("./files");
		const form = new FormData();
		form.set("purpose", "user_data");
		form.set("file", new File(["abc"], "clip.mp3", { type: "audio/mpeg" }));
		const response = await filesRoutes.request("https://example.com/?provider=openai", { method: "POST", body: form });
		expect(response.status).toBe(200);
		expect(state.fileMeta.get(fileKey("ws_files_test", "file-audio"))).toMatchObject({ purpose: "user_data", provider: "openai", keySource: "gateway" });
	});

	it("deletes only workspace-owned user data files", async () => {
		state.batchApiEnabled = false;
		state.fileMeta.set(fileKey("ws_files_test", "file-audio"), { provider: "openai", purpose: "user_data", keySource: "gateway", status: "processed" });
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === "https://api.openai.example/v1/files/file-audio" && init?.method === "DELETE") return jsonResponse({ id: "file-audio", deleted: true });
			throw new Error("Unexpected upstream request");
		});
		vi.stubGlobal("fetch", fetchMock);
		const { filesRoutes } = await import("./files");
		const response = await filesRoutes.request("https://example.com/file-audio", { method: "DELETE" });
		expect(response.status).toBe(200);
		expect(state.fileMeta.get(fileKey("ws_files_test", "file-audio"))?.status).toBe("deleted");
		state.authResult.workspaceId = "other_workspace";
		expect((await filesRoutes.request("https://example.com/file-audio", { method: "DELETE" })).status).toBe(404);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("retrieves a workspace-owned user data file when Batch is disabled", async () => {
		state.batchApiEnabled = false;
		state.fileMeta.set(fileKey("ws_files_test", "file-audio"), { provider: "openai", purpose: "user_data", keySource: "gateway", status: "processed" });
		vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ id: "file-audio", purpose: "user_data", status: "processed" })));
		const { filesRoutes } = await import("./files");
		expect((await filesRoutes.request("https://example.com/file-audio")).status).toBe(200);
		state.authResult.workspaceId = "other_workspace";
		expect((await filesRoutes.request("https://example.com/file-audio")).status).toBe(403);
	});

	it("rejects provider file uploads before upstream work when the Statsig gate is disabled", async () => {
		state.batchApiEnabled = false;
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const { filesRoutes } = await import("./files");
		const response = await filesRoutes.request("https://example.com/?provider=openai", {
			method: "POST",
			body: "{\"custom_id\":\"one\"}\n",
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			reason: "batch_api_feature_flag_disabled",
			feature_gate: "gateway_batch_api",
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("stops reading streamed uploads as soon as the byte limit is crossed", async () => {
		const { readRequestBodyWithLimit } = await import("./files");
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3, 4]));
				controller.enqueue(new Uint8Array([5, 6, 7, 8]));
				controller.close();
			},
		});
		await expect(readRequestBodyWithLimit(stream, 5)).rejects.toThrow("batch_file_too_large");
	});

	it("enforces the workspace upload limit before reading or contacting the provider", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const { filesRoutes } = await import("./files");
		const response = await filesRoutes.request("https://example.com/?provider=moonshotai", {
			method: "POST",
			headers: { "content-length": String(20 * 1024 * 1024 + 1) },
			body: "{}",
		});
		expect(response.status).toBe(413);
		await expect(response.json()).resolves.toMatchObject({
			code: "validation_error",
			error: {
				code: "validation_error",
				message: "The upload exceeds the 20971520-byte workspace limit.",
				type: "invalid_request_error",
				param: null,
				reason: "file_too_large",
				metadata: { reason: "file_too_large" },
			},
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("falls back to a scoped update when upload-claim finalization RPC fails", async () => {
		state.finishClaimError = new Error("rpc unavailable");
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input) === "https://api.openai.example/v1/files") {
				return jsonResponse({ id: "file_fallback_123", purpose: "batch", status: "uploaded" });
			}
			throw new Error(`Unexpected fetch ${String(input)}`);
		}));
		const { filesRoutes } = await import("./files");
		const response = await filesRoutes.request("https://example.com/?provider=openai", {
			method: "POST",
			body: new Blob(['{"ok":true}\n'], { type: "application/jsonl" }),
		});
		expect(response.status).toBe(200);
		expect(state.fallbackClaimUpdates).toEqual([expect.objectContaining({
			workspaceColumn: "workspace_id",
			workspaceId: "ws_files_test",
			uploadColumn: "upload_id",
			patch: expect.objectContaining({ status: "completed", provider_file_id: "file_fallback_123" }),
		})]);
	});

	it("rejects workspace upload quota exhaustion before shared provider storage is used", async () => {
		state.uploadClaim = { ok: false, reason: "batch_file_hourly_quota_exceeded" };
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const { filesRoutes } = await import("./files");
		const response = await filesRoutes.request("https://example.com/?provider=openai", {
			method: "POST",
			headers: { "Content-Type": "application/jsonl" },
			body: '{"custom_id":"one"}\n',
		});
		expect(response.status).toBe(429);
		expect(await response.json()).toMatchObject({ error: { reason: "batch_file_hourly_quota_exceeded" } });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects a successful provider response that does not identify an uploaded file", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response("not-json", {
			status: 200,
			headers: { "Content-Type": "text/plain" },
		})));
		const { filesRoutes } = await import("./files");
		const response = await filesRoutes.request("https://example.com/?provider=openai", {
			method: "POST",
			headers: { "Content-Type": "application/jsonl" },
			body: '{"custom_id":"one"}\n',
		});

		expect(response.status).toBe(502);
		await expect(response.json()).resolves.toMatchObject({
			error: { reason: "batch_file_upload_invalid_response" },
		});
		expect(state.fileMeta.size).toBe(0);
	});

	it("stores ownership on upload, allows owned retrieval and proxies content, while listing stays unsupported", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = String(init?.method ?? "GET").toUpperCase();
				state.fetchCalls.push({
					url,
					method,
					headers: Object.fromEntries(new Headers(init?.headers).entries()),
				});

				if (url === "https://api.openai.example/v1/files" && method === "POST") {
					return jsonResponse({
						id: "file_123",
						object: "file",
						purpose: "batch",
						filename: "batch-input.jsonl",
						status: "uploaded",
						bytes: 17,
					});
				}

				if (url === "https://api.openai.example/v1/files/file_123" && method === "GET") {
					return jsonResponse({
						id: "file_123",
						object: "file",
						purpose: "batch",
						filename: "batch-input.jsonl",
						status: "processed",
						bytes: 23,
					});
				}

				if (url === "https://api.openai.example/v1/files/file_123/content" && method === "GET") {
					return new Response('{"ok":true}\n', {
						status: 200,
						headers: {
							"Content-Type": "application/jsonl",
							"Content-Disposition": 'attachment; filename="batch-output.jsonl"',
							"openai-organization": "org-provider-secret",
							"openai-project": "proj_provider_secret",
							"Set-Cookie": "__cf_bm=provider-cookie; Path=/",
						},
					});
				}

				throw new Error(`Unexpected fetch: ${method} ${url}`);
			}),
		);

		const { filesRoutes } = await import("./files");

		const uploadBody = new FormData();
		uploadBody.set("purpose", "batch");
		uploadBody.set("file", new Blob(['{"ok":true}\n'], { type: "application/jsonl" }), "batch-input.jsonl");

		const uploadResponse = await filesRoutes.request("https://example.com/", {
			method: "POST",
			body: uploadBody,
		});

		expect(uploadResponse.status).toBe(200);
		expect(await uploadResponse.json()).toMatchObject({
			id: "file_123",
			purpose: "batch",
			status: "uploaded",
		});
		expect(state.fileMeta.get(fileKey("ws_files_test", "file_123"))).toMatchObject({
			provider: "openai",
			status: "uploaded",
			purpose: "batch",
			filename: "batch-input.jsonl",
			bytes: 17,
		});

		const listResponse = await filesRoutes.request("https://example.com/", {
			method: "GET",
		});

		expect(listResponse.status).toBe(400);
		expect(await listResponse.json()).toMatchObject({
			code: "not_supported",
			reason: "file_list_not_supported_with_shared_gateway_key",
		});

		const retrieveResponse = await filesRoutes.request("https://example.com/file_123", {
			method: "GET",
		});

		expect(retrieveResponse.status).toBe(200);
		expect(await retrieveResponse.json()).toMatchObject({
			id: "file_123",
			status: "processed",
			bytes: 23,
		});
		expect(state.fileMeta.get(fileKey("ws_files_test", "file_123"))).toMatchObject({
			provider: "openai",
			status: "processed",
			purpose: "batch",
			filename: "batch-input.jsonl",
			bytes: 23,
		});

		const contentResponse = await filesRoutes.request("https://example.com/file_123/content", {
			method: "GET",
		});

		expect(contentResponse.status).toBe(200);
		expect(contentResponse.headers.get("content-type")).toBe("application/jsonl");
		expect(contentResponse.headers.get("content-disposition")).toBe('attachment; filename="batch-output.jsonl"');
		expect(contentResponse.headers.get("x-content-type-options")).toBe("nosniff");
		expect(contentResponse.headers.get("cache-control")).toBe("private, no-store");
		for (const leaked of ["openai-organization", "openai-project", "set-cookie"]) {
			expect(contentResponse.headers.get(leaked)).toBeNull();
		}
		expect(await contentResponse.text()).toBe('{"ok":true}\n');
		expect(state.fetchCalls.map((call) => `${call.method} ${call.url}`)).toEqual([
			"POST https://api.openai.example/v1/files",
			"GET https://api.openai.example/v1/files/file_123",
			"GET https://api.openai.example/v1/files/file_123/content",
		]);
	});

	it("rejects retrieval for files that are not owned by the workspace", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("Upstream fetch should not be called");
			}),
		);

		const { filesRoutes } = await import("./files");

		const retrieveResponse = await filesRoutes.request("https://example.com/file_missing_123", {
			method: "GET",
		});

		expect(retrieveResponse.status).toBe(404);
		expect(await retrieveResponse.json()).toMatchObject({
			code: "not_found",
			reason: "file_not_found_or_not_owned",
			file_id: "file_missing_123",
		});

		const contentResponse = await filesRoutes.request("https://example.com/file_missing_123/content", {
			method: "GET",
		});

		expect(contentResponse.status).toBe(404);
		expect(await contentResponse.json()).toMatchObject({
			code: "not_found",
			reason: "file_not_found_or_not_owned",
			file_id: "file_missing_123",
		});
		expect(state.fetchCalls).toEqual([]);
	});

	it("uploads and retrieves files through the provider inferred from the model", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = String(init?.method ?? "GET").toUpperCase();
				state.fetchCalls.push({
					url,
					method,
					headers: Object.fromEntries(new Headers(init?.headers).entries()),
				});

				if (url === "https://api.mistral.ai/v1/files" && method === "POST") {
					return jsonResponse({
						id: "file_mistral_123",
						object: "file",
						purpose: "batch",
						filename: "mistral-batch.jsonl",
						status: "uploaded",
					});
				}

				if (url === "https://api.mistral.ai/v1/files/file_mistral_123/content" && method === "GET") {
					// A provider-chosen type that a browser would render.
					return new Response('{"ok":true}\n', {
						status: 200,
						headers: {
							"Content-Type": "text/html; charset=utf-8",
						},
					});
				}

				throw new Error(`Unexpected fetch: ${method} ${url}`);
			}),
		);

		const { filesRoutes } = await import("./files");

		const uploadBody = new FormData();
		uploadBody.set("purpose", "batch");
		uploadBody.set("file", new Blob(['{"ok":true}\n'], { type: "application/jsonl" }), "mistral-batch.jsonl");

		const uploadResponse = await filesRoutes.request("https://example.com/?model=mistral/mistral-large-latest", {
			method: "POST",
			body: uploadBody,
		});

		expect(uploadResponse.status).toBe(200);
		expect(state.fileMeta.get(fileKey("ws_files_test", "file_mistral_123"))).toMatchObject({
			provider: "mistral",
			status: "uploaded",
			filename: "mistral-batch.jsonl",
		});

		const contentResponse = await filesRoutes.request("https://example.com/file_mistral_123/content", {
			method: "GET",
		});

		expect(contentResponse.status).toBe(200);
		expect(contentResponse.headers.get("content-type")).toBe("application/octet-stream");
		expect(contentResponse.headers.get("content-disposition")).toBe("attachment");
		expect(contentResponse.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await contentResponse.text()).toBe('{"ok":true}\n');
		expect(state.fetchCalls.map((call) => `${call.method} ${call.url}`)).toEqual([
			"POST https://api.mistral.ai/v1/files",
			"GET https://api.mistral.ai/v1/files/file_mistral_123/content",
		]);
	});

	it("rejects file uploads when the model resolves to a requests-only batch provider", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("fetch should not be called");
			}),
		);

		const { filesRoutes } = await import("./files");

		const uploadBody = new FormData();
		uploadBody.set("purpose", "batch");
		uploadBody.set("file", new Blob(['{"ok":true}\n'], { type: "application/jsonl" }), "claude-batch.jsonl");

		const response = await filesRoutes.request("https://example.com/?model=claude-sonnet-4", {
			method: "POST",
			body: uploadBody,
		});

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toMatchObject({
			error: {
				reason: "batch_input_mode_not_supported",
				input_mode: "file",
				requested_providers: ["anthropic"],
			},
		});
		expect(state.fetchCalls).toEqual([]);
	});

	it("rejects ambiguous user data purposes before forwarding an upload", async () => {
		const { filesRoutes } = await import("./files");
		const body = new FormData();
		body.append("purpose", "user_data");
		body.append("purpose", "batch");
		body.set("file", new Blob(["audio"]), "audio.wav");
		const response = await filesRoutes.request("https://example.com/", { method: "POST", body });
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { reason: "ambiguous_file_purpose" } });
		expect(state.fetchCalls).toEqual([]);
	});

	it("rejects user data uploads whose model selects another provider", async () => {
		const { filesRoutes } = await import("./files");
		const body = new FormData();
		body.set("purpose", "user_data");
		body.set("file", new Blob(["audio"]), "audio.wav");
		const response = await filesRoutes.request("https://example.com/?model=mistral/mistral-large-latest", { method: "POST", body });
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { reason: "unsupported_user_data_provider" } });
		expect(state.fetchCalls).toEqual([]);
	});

	it("keeps file ownership scoped to the authenticated workspace", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = String(init?.method ?? "GET").toUpperCase();
				state.fetchCalls.push({
					url,
					method,
					headers: Object.fromEntries(new Headers(init?.headers).entries()),
				});
				if (url === "https://api.openai.example/v1/files" && method === "POST") {
					return jsonResponse({
						id: "file_workspace_123",
						object: "file",
						purpose: "batch",
						status: "uploaded",
					});
				}
				throw new Error(`Unexpected fetch: ${method} ${url}`);
			}),
		);

		const { filesRoutes } = await import("./files");
		const uploadBody = new FormData();
		uploadBody.set("purpose", "batch");
		uploadBody.set("file", new Blob(['{"ok":true}\n'], { type: "application/jsonl" }), "batch-input.jsonl");

		const uploadResponse = await filesRoutes.request("https://example.com/", {
			method: "POST",
			body: uploadBody,
		});
		expect(uploadResponse.status).toBe(200);
		expect(state.fileMeta.get(fileKey("ws_files_test", "file_workspace_123"))).toMatchObject({
			provider: "openai",
		});

		state.authResult.workspaceId = "ws_other_test";
		const retrieveResponse = await filesRoutes.request("https://example.com/file_workspace_123", {
			method: "GET",
		});
		expect(retrieveResponse.status).toBe(404);
		expect(await retrieveResponse.json()).toMatchObject({
			code: "not_found",
			reason: "file_not_found_or_not_owned",
			file_id: "file_workspace_123",
		});
		expect(state.fetchCalls.map((call) => `${call.method} ${call.url}`)).toEqual([
			"POST https://api.openai.example/v1/files",
		]);
	});
});
