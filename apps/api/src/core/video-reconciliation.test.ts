import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VideoJobRecord } from "@core/video-jobs";

const getBindingsMock = vi.fn();
const loadByokKeyMock = vi.fn();
const openAICompatHeadersMock = vi.fn();
const openAICompatUrlMock = vi.fn();
const resolveOpenAICompatConfigMock = vi.fn();
const isOpenAICompatProviderMock = vi.fn();

vi.mock("@/runtime/env", () => ({
	getBindings: () => getBindingsMock(),
}));

vi.mock("@providers/byok", () => ({
	loadByokKey: (...args: unknown[]) => loadByokKeyMock(...args),
}));

vi.mock("@providers/openai-compatible/config", () => ({
	openAICompatHeaders: (...args: unknown[]) => openAICompatHeadersMock(...args),
	openAICompatUrl: (...args: unknown[]) => openAICompatUrlMock(...args),
	resolveOpenAICompatConfig: (...args: unknown[]) => resolveOpenAICompatConfigMock(...args),
	isOpenAICompatProvider: (...args: unknown[]) => isOpenAICompatProviderMock(...args),
}));

import { fetchVideoProviderStatus, resolveDashscopeAutoDurationSeconds } from "./video-reconciliation";

function encodePrefixedId(prefix: string, value: string): string {
	const b64 = Buffer.from(value, "utf8")
		.toString("base64")
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/g, "");
	return `${prefix}${b64}`;
}

function makeBaseJob(overrides: Partial<VideoJobRecord>): VideoJobRecord {
	return {
		workspaceId: "team_1",
		videoId: "vid_1",
		nativeId: null,
		provider: null,
		model: null,
		status: "in_progress",
		billedAt: null,
		meta: null,
		updatedAt: null,
		createdAt: null,
		...overrides,
	};
}

describe("video-reconciliation provider polling", () => {
	beforeEach(() => {
		getBindingsMock.mockReset();
		loadByokKeyMock.mockReset();
		openAICompatHeadersMock.mockReset();
		openAICompatUrlMock.mockReset();
		resolveOpenAICompatConfigMock.mockReset();
		isOpenAICompatProviderMock.mockReset();
		vi.restoreAllMocks();

		getBindingsMock.mockReturnValue({
			OPENAI_API_KEY: "gateway-openai-key",
			X_AI_API_KEY: "gateway-xai-key",
			MINIMAX_API_KEY: "gateway-minimax-key",
			MINIMAX_BASE_URL: "https://api.minimax.io",
			ALIBABA_CLOUD_API_KEY: "test-alibaba-cloud-key",
			ALIBABA_BASE_URL: "https://dashscope-intl.aliyuncs.com",
			BYTEPLUS_API_KEY: "gateway-byteplus-key",
			BYTEPLUS_BASE_URL: "https://ark.ap-southeast.bytepluses.com",
			RUNWAY_API_KEY: "gateway-runway-key",
			RUNWAY_BASE_URL: "https://api.dev.runwayml.com",
			NOVITA_API_KEY: "gateway-novita-key",
			ATLAS_CLOUD_API_KEY: "gateway-atlas-key",
			FAL_KEY: "gateway-fal-key",
			FAL_QUEUE_BASE_URL: "https://queue.fal.run",
			GOOGLE_VERTEX_ACCESS_TOKEN: "gateway-vertex-token",
			GOOGLE_VERTEX_BASE_URL: "https://api.vertex.example",
			GOOGLE_VERTEX_PROJECT: "test-project",
			GOOGLE_VERTEX_LOCATION: "us-east5",
			BYTEDANCE_SEED_API_KEY: "gateway-bytedance-key",
			BYTEDANCE_SEED_BASE_URL: "https://ark.byteplus.example",
		});
		openAICompatHeadersMock.mockImplementation((_providerId: string, key: string) => ({
			Authorization: `Bearer ${key}`,
		}));
		openAICompatUrlMock.mockImplementation((providerId: string, path: string) => `https://${providerId}.example${path}`);
		resolveOpenAICompatConfigMock.mockImplementation((providerId: string) => ({
			apiKeyEnv:
				providerId === "novita" || providerId === "novitaai"
					? "NOVITA_API_KEY"
					: providerId === "atlascloud" || providerId === "atlas-cloud"
						? "ATLAS_CLOUD_API_KEY"
						: providerId === "x-ai" || providerId === "xai"
							? "X_AI_API_KEY"
							: "OPENAI_API_KEY",
		}));
		isOpenAICompatProviderMock.mockImplementation((providerId: string) =>
			new Set(["openai", "x-ai", "xai", "novita", "novitaai", "atlascloud", "atlas-cloud"]).has(providerId),
		);
	});

	it("polls x-ai video status using BYOK key when present", async () => {
		const nativeId = "xai-job-123";
		const job = makeBaseJob({
			videoId: "req_video_xai_1",
			nativeId,
			provider: "spacex-ai",
			model: "x-ai/grok-imagine-video-2026-01-29",
			meta: {
				provider: "spacex-ai",
				keySource: "byok",
				byokKeyId: "byok_xai_1",
				resolution: "720p",
				quality: "standard",
			},
		});

		loadByokKeyMock.mockResolvedValue({ key: "byok-xai-key" });
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					status: "done",
					model: "grok-imagine-video",
					video: { url: "https://vidgen.x.ai/out.mp4", duration: 12 },
				}),
			}),
		);

		const result = await fetchVideoProviderStatus(job);

		expect(loadByokKeyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "team_1",
				providerId: "spacex-ai",
			}),
		);
		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://spacex-ai.example/videos/${encodeURIComponent(nativeId)}`,
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: "Bearer byok-xai-key",
				}),
			}),
		);
		expect(result).toEqual(
			expect.objectContaining({
				status: "completed",
				providerId: "spacex-ai",
				model: "grok-imagine-video",
				seconds: 12,
			}),
		);
	});

	it("polls minimax video status using gateway key when BYOK is absent", async () => {
		const taskId = "minimax-task-456";
		const job = makeBaseJob({
			videoId: "req_video_minimax_1",
			nativeId: taskId,
			provider: "minimax",
			model: "minimax/video-02",
			meta: {
				provider: "minimax",
				keySource: "gateway",
				resolution: "1024x576",
				quality: "high",
			},
		});

		loadByokKeyMock.mockResolvedValue(null);
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					status: "success",
					model: "minimax/video-02",
					duration: 8,
					resolution: "1024x576",
					quality: "high",
				}),
			}),
		);

		const result = await fetchVideoProviderStatus(job);

		expect(loadByokKeyMock).not.toHaveBeenCalled();
		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://api.minimax.io/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`,
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: "Bearer gateway-minimax-key",
				}),
			}),
		);
		expect(result).toEqual(
			expect.objectContaining({
				status: "completed",
				providerId: "minimax",
				model: "minimax/video-02",
				seconds: 8,
			}),
		);
	});

	it.each(["queued", "running", "succeeded", "failed", "cancelled"])("polls MiniMax H3 V2 %s and preserves authoritative reference usage", async (status) => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ task: { status, model: "MiniMax-H3", duration: 6, resolution: "768P", usage: { input_seconds: 12, input_audio_seconds: 3, input_image_count: 7 } } }))));
		const result = await fetchVideoProviderStatus(makeBaseJob({ provider: "minimax", model: "MiniMax-H3", nativeId: "h3_task", meta: { provider: "minimax", inputVideoSeconds: 2 } }));
		expect(globalThis.fetch).toHaveBeenCalledWith("https://api.minimax.io/v2/query/video_generation/h3_task", expect.any(Object));
		expect(result?.status).toBe(({ queued: "queued", running: "in_progress", succeeded: "completed", failed: "failed", cancelled: "cancelled" } as Record<string, string>)[status]);
		expect(result?.requestOptions).toMatchObject({ input_audio_seconds: 3, video_params: { input_video_seconds: 12, input_image_count: 7 } });
		expect(result?.metaPatch).toMatchObject({ inputVideoSeconds: 12 });
	});

	it("polls alibaba/wan status using stored providerTaskId", async () => {
		const taskId = "dashscope-task-123";
		const job = makeBaseJob({
			videoId: "req_video_alibaba_1",
			nativeId: null,
			provider: "alibaba",
			model: "wan2.2-t2v-plus",
			meta: {
				provider: "alibaba",
				providerTaskId: taskId,
				keySource: "gateway",
				resolution: "1280x720",
				quality: "standard",
				inputVideoSeconds: 8,
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					output: {
						task_status: "SUCCEEDED",
						model: "wan2.2-t2v-plus",
						duration: 5,
						size: "1280x720",
						quality: "standard",
					},
				}),
			}),
		);

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://dashscope-intl.aliyuncs.com/api/v1/tasks/${encodeURIComponent(taskId)}`,
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: "Bearer test-alibaba-cloud-key",
				}),
			}),
		);
		expect(result).toEqual(
			expect.objectContaining({
				status: "completed",
				providerId: "alibaba",
				model: "wan2.2-t2v-plus",
				seconds: 5,
				requestOptions: expect.objectContaining({ input_video_seconds: 8 }),
			}),
		);
	});

	it("bills a Wan 3.0 smart-duration job from DashScope's reported output length", async () => {
		const job = makeBaseJob({
			videoId: "req_video_wan30_auto",
			nativeId: null,
			provider: "alibaba-cloud",
			model: "qwen/wan3.0-video",
			meta: { provider: "alibaba-cloud", providerTaskId: "wan30-auto", keySource: "gateway", resolution: "720P", seconds: 30, autoDuration: true, inputVideoSeconds: 15 },
		});
		const respond = (body: unknown) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => body }));

		// usage.duration counts the reference video too, so only output_video_duration is billed.
		respond({ output: { task_status: "SUCCEEDED" }, usage: { duration: 19, input_video_duration: 7, output_video_duration: 12 } });
		expect((await fetchVideoProviderStatus(job))?.seconds).toBe(12);

		// Capped at the reserved maximum.
		respond({ output: { task_status: "SUCCEEDED" }, usage: { output_video_duration: 31 } });
		expect((await fetchVideoProviderStatus(job))?.seconds).toBe(30);

		// Not reported yet: the reserved maximum stands, never zero.
		respond({ output: { task_status: "RUNNING" } });
		expect((await fetchVideoProviderStatus(job))?.seconds).toBe(30);
	});

	it("keeps fixed-duration Alibaba jobs on their existing seconds", () => {
		expect(resolveDashscopeAutoDurationSeconds({ usage: { output_video_duration: 4.9 } }, { seconds: 5 })).toBeUndefined();
		expect(resolveDashscopeAutoDurationSeconds({ usage: { output_video_duration: 0 } }, { seconds: 30, autoDuration: true })).toBeUndefined();
	});

	it("uses BytePlus completion tokens and persisted aspect ratio for settlement", async () => {
		const taskId = "seedance-task-25";
		const job = makeBaseJob({
			videoId: "req_video_seedance_25",
			nativeId: taskId,
			provider: "byteplus",
			model: "bytedance/seedance-2.5",
			meta: {
				provider: "byteplus",
				keySource: "gateway",
				seconds: 8,
				resolution: "720p",
				aspectRatio: "21:9",
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					status: "succeeded",
					model: "dreamina-seedance-2-5-260628",
					duration: 8,
					resolution: "720p",
					usage: { completion_tokens: 345_678 },
				}),
			}),
		);

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks/${encodeURIComponent(taskId)}`,
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({ Authorization: "Bearer gateway-byteplus-key" }),
			}),
		);
		expect(result).toEqual(expect.objectContaining({
			status: "completed",
			providerId: "byteplus",
			requestOptions: expect.objectContaining({
				aspect_ratio: "21:9",
				total_tokens: 345_678,
			}),
		}));
	});

	it("polls google-vertex video status using fetchPredictOperation", async () => {
		const operationName =
			"projects/test-project/locations/us-east5/publishers/google/models/veo-3.1-generate-001/operations/vertex-op-123";
		const job = makeBaseJob({
			videoId: encodePrefixedId("gvtxop_", operationName),
			provider: "google-vertex",
			model: "veo-3.1-generate-001",
			meta: {
				provider: "google-vertex",
				keySource: "gateway",
				resolution: "1080p",
				quality: "standard",
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					name: operationName,
					done: true,
					response: {
						videos: [{ gcsUri: "gs://bucket/output/sample_0.mp4", mimeType: "video/mp4" }],
						videoMetadata: { durationSeconds: 5, resolution: "1080p" },
					},
				}),
			}),
		);

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenCalledWith(
			"https://api.vertex.example/v1/projects/test-project/locations/us-east5/publishers/google/models/veo-3.1-generate-001:fetchPredictOperation",
			expect.objectContaining({
				method: "POST",
				headers: expect.objectContaining({
					Authorization: "Bearer gateway-vertex-token",
					"Content-Type": "application/json",
				}),
				body: JSON.stringify({ operationName }),
			}),
		);
		expect(result).toEqual(
			expect.objectContaining({
				status: "completed",
				providerId: "google-vertex",
				model: "veo-3.1-generate-001",
				seconds: 5,
				metaPatch: expect.objectContaining({
					googleOperationName: operationName,
					googleVideoUri: "gs://bucket/output/sample_0.mp4",
					googleVideoMimeType: "video/mp4",
				}),
			}),
		);
	});

	it.each(["novita/seedance-1", "kling-v3.0-std-t2v", "kling-v3.0-pro-i2v"])("polls Novita's native task-result endpoint for %s", async model => {
		const nativeId = "novita-job-789";
		const job = makeBaseJob({
			videoId: "vid_compat_1",
			nativeId,
			provider: "novita",
			model,
			meta: {
				seconds: 6,
				provider: "novita",
				keySource: "gateway",
				resolution: "720p",
				quality: "standard",
				audio: true,
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					task: { status: "TASK_STATUS_SUCCEED", progress_percent: 100 },
					videos: [{ video_url: "https://example.com/video.mp4" }],
				}),
			}),
		);

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://api.novita.ai/v3/async/task-result?task_id=${encodeURIComponent(nativeId)}`,
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: "Bearer gateway-novita-key",
				}),
			}),
		);
		expect(result).toEqual(
			expect.objectContaining({
				status: "completed",
				providerId: "novita",
				model,
				seconds: 6,
				requestOptions: expect.objectContaining({ audio: true }),
			}),
		);
	});
	it.each([undefined, 17.5])("requires settled BFL upscale credits (%s)", async cost => {
		getBindingsMock.mockReturnValue({ BFL_API_KEY: "test-key" });
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ status: "Ready", cost, result: { sample: "https://example.com/out.mp4" } })));
		const result = await fetchVideoProviderStatus(makeBaseJob({ provider: "black-forest-labs", model: "black-forest-labs/flux-video-upscale-v2", meta: {
			provider: "black-forest-labs", bflPollingUrl: "https://api.bfl.ai/v1/get_result?id=native", bflMode: "upscale",
		} }));
		if (cost === undefined) expect(result).toBeNull();
		else expect(result).toMatchObject({ status: "completed", metaPatch: { bflCredits: cost } });
	});
	it.each([
		["flux-3-video", "v2v", true],
		["flux-3.1-video", "fast_reference", false],
	] as const)("restores %s pricing after a restart", async (model, mode, draft) => {
		getBindingsMock.mockReturnValue({ BFL_API_KEY: "test-bfl-key" });
		const fetchMock = vi.fn().mockResolvedValue(Response.json({ status: "Ready", result: { sample: "https://example.com/video.mp4", duration: 10 } }));
		vi.stubGlobal("fetch", fetchMock);
		const result = await fetchVideoProviderStatus(makeBaseJob({ provider: "black-forest-labs", model: "black-forest-labs/" + model, nativeId: "native", meta: {
			provider: "black-forest-labs", bflPollingUrl: "https://api.eu.bfl.ai/v1/get_result?id=native", bflMode: mode, bflDraft: draft, seconds: 10, resolution: "hd",
		} }));
		expect(fetchMock).toHaveBeenCalledWith("https://api.eu.bfl.ai/v1/get_result?id=native", expect.objectContaining({ headers: { "x-key": "test-bfl-key" }, redirect: "error" }));
		expect(result).toMatchObject({ status: "completed", seconds: 10, metaPatch: { downloadUrl: "https://example.com/video.mp4" }, requestOptions: { video_params: { resolution: "hd", mode, draft } } });
	});

	it("polls atlascloud prediction endpoint with result fallback support", async () => {
		const predictionId = "atlas-pred-321";
		const job = makeBaseJob({
			videoId: predictionId,
			nativeId: null,
			provider: "atlascloud",
			model: "bytedance/seedance-2.0-pro",
			meta: {
				provider: "atlascloud",
				providerTaskId: predictionId,
				keySource: "gateway",
				resolution: "720p",
				quality: "standard",
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					data: {
						id: predictionId,
						status: "completed",
						model: "bytedance/seedance-2.0-pro",
						outputs: ["https://cdn.atlascloud.ai/video/out.mp4"],
						duration: 8,
						size: "720p",
					},
				}),
			}),
		);

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://api.atlascloud.ai/api/v1/model/prediction/${encodeURIComponent(predictionId)}`,
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: "Bearer gateway-atlas-key",
				}),
			}),
		);
		expect(result).toEqual(
			expect.objectContaining({
				status: "completed",
				providerId: "atlascloud",
				model: "bytedance/seedance-2.0-pro",
				seconds: 8,
				metaPatch: expect.objectContaining({
					providerTaskId: predictionId,
					atlasOutputUrl: "https://cdn.atlascloud.ai/video/out.mp4",
				}),
			}),
		);
	});

	it("polls BytePlus with the production BYTEPLUS_API_KEY alias", async () => {
		const taskId = "byteplus-task-123";
		const job = makeBaseJob({
			provider: "byteplus",
			model: "bytedance/seedance-2.0",
			meta: { provider: "byteplus", providerTaskId: taskId, keySource: "gateway", seconds: 6, resolution: "720p" },
		});
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				status: "succeeded",
				model: "dreamina-seedance-2-0-260128",
				duration: 6,
				resolution: "720p",
			}),
		}));

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks/${taskId}`,
			expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer gateway-byteplus-key" }) }),
		);
		expect(result).toEqual(expect.objectContaining({ status: "completed", providerId: "byteplus", seconds: 6 }));
	});

	it("polls Runway with the required API version header", async () => {
		const taskId = "runway-task-123";
		const job = makeBaseJob({
			provider: "runway",
			model: "runway/gen-4.5",
			meta: { provider: "runway", providerTaskId: taskId, keySource: "gateway", seconds: 5, resolution: "720p" },
		});
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ status: "SUCCEEDED", model: "gen4.5", duration: 5, output: ["https://cdn.runway.test/out.mp4"] }),
		}));

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenCalledWith(
			`https://api.dev.runwayml.com/v1/tasks/${taskId}`,
			expect.objectContaining({ headers: expect.objectContaining({
				Authorization: "Bearer gateway-runway-key",
				"X-Runway-Version": "2024-11-06",
			}) }),
		);
		expect(result).toEqual(expect.objectContaining({ status: "completed", providerId: "runway", seconds: 5 }));
	});

	it("polls Fal using constructed queue URLs and returns the generated video", async () => {
		const endpoint = "bytedance/seedance-2.0/text-to-video";
		const requestId = "fal-request-123";
		const nativeId = encodePrefixedId("falvid_", JSON.stringify({
			endpoint,
			requestId,
			statusUrl: "https://attacker.example/status",
			responseUrl: "https://attacker.example/response",
		}));
		const job = makeBaseJob({
			nativeId,
			provider: "fal",
			model: "bytedance/seedance-2.0",
			meta: { provider: "fal", keySource: "gateway", seconds: 5, resolution: "720p" },
		});
		vi.stubGlobal("fetch", vi.fn()
			.mockResolvedValueOnce({ ok: true, json: async () => ({ status: "COMPLETED" }) })
			.mockResolvedValueOnce({ ok: true, json: async () => ({ video: { url: "https://cdn.fal.media/out.mp4" } }) }));

		const result = await fetchVideoProviderStatus(job);

		expect(globalThis.fetch).toHaveBeenNthCalledWith(
			1,
			`https://queue.fal.run/${endpoint}/requests/${requestId}/status`,
			expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Key gateway-fal-key" }) }),
		);
		expect(globalThis.fetch).toHaveBeenNthCalledWith(
			2,
			`https://queue.fal.run/${endpoint}/requests/${requestId}/response`,
			expect.any(Object),
		);
		expect(result).toEqual(expect.objectContaining({
			status: "completed",
			providerId: "fal",
			metaPatch: expect.objectContaining({ downloadUrl: "https://cdn.fal.media/out.mp4" }),
		}));
	});

	it("maps terminal Fal queue failures without fetching a response", async () => {
		const endpoint = "bytedance/seedance-2.0/fast/text-to-video";
		const nativeId = encodePrefixedId("falvid_", JSON.stringify({ endpoint, requestId: "fal-failed-1" }));
		const job = makeBaseJob({ nativeId, provider: "fal", model: "bytedance/seedance-2.0-fast" });
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: "FAILED" }) }));

		await expect(fetchVideoProviderStatus(job)).resolves.toEqual(expect.objectContaining({ status: "failed" }));
		expect(globalThis.fetch).toHaveBeenCalledTimes(1);
	});
});
