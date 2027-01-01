import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	auth: {
		ok: true as const,
		value: {
			requestId: "req_video_collection_test",
			workspaceId: "ws_video_collection_test",
			apiKeyId: "key_video_collection_test",
			apiKeyRef: null,
			apiKeyKid: null,
			internal: false,
		},
	},
	records: [
		{
			videoId: "video_1",
			status: "completed",
			provider: "openai",
			model: "openai/sora",
			createdAt: "2026-05-05T00:00:00.000Z",
			updatedAt: "2026-05-05T00:01:00.000Z",
			meta: {},
		},
	],
	catalogue: [
		{
			model_id: "openai/sora",
			name: "Sora",
			status: "active",
			input_types: ["text"],
			output_types: ["video"],
			supported_params: ["duration"],
			supported_params_detail: {
				duration: {
					supported: true,
					values: [4, 8, 12],
					providers: ["openai"],
				},
			},
			providers: [
				{
					api_provider_id: "openai",
					params: ["duration"],
					params_detail: {
						duration: {
							supported: true,
							values: [4, 8, 12],
						},
					},
				},
			],
			pricing: {
				unit: "second",
			},
		},
	],
}));

vi.mock("@pipeline/before/guards", () => ({
	guardAuth: vi.fn(async () => state.auth),
}));

vi.mock("@core/feature-flags", () => ({
	getVideoApiFeatureGateName: () => "gateway_video_api",
	isVideoApiAccessEnabled: vi.fn(async () => true),
}));

vi.mock("../../utils", () => ({
	withRuntime:
		(handler: (req: Request) => Promise<Response>) =>
		async (c: { req: { raw: Request } }) =>
			handler(c.req.raw),
}));

vi.mock("./videos.get-by-id", () => ({
	getVideoByIdHandler: vi.fn(),
}));

vi.mock("./videos.get-content", () => ({
	getVideoContentHandler: vi.fn(),
}));

vi.mock("@core/video-jobs", async () => {
	const actual = await vi.importActual<typeof import("@core/video-jobs")>("@core/video-jobs");
	return {
		...actual,
		getVideoJobRecord: vi.fn(async (_workspaceId: string, videoId: string) =>
			state.records.find((record) => record.videoId === videoId) ?? null,
		),
		listTeamVideoJobs: vi.fn(async (args: { limit?: number; offset?: number; after?: { videoId: string } }) => {
			const cursorIndex = args.after
				? state.records.findIndex((record) => record.videoId === args.after?.videoId) + 1
				: 0;
			const start = cursorIndex + (args.offset ?? 0);
			return state.records.slice(start, start + (args.limit ?? state.records.length));
		}),
		setVideoJobStatus: vi.fn(),
	};
});

vi.mock("../control/models.catalogue", () => ({
	fetchCatalogue: vi.fn(async () => state.catalogue),
}));

vi.mock("./videos.helpers", async () => {
	const actual = await vi.importActual<typeof import("./videos.helpers")>("./videos.helpers");
	return {
		...actual,
		toPublicVideoResponse: vi.fn(async ({ id, payload }: any) => ({
			id,
			object: "video",
			status: payload.status,
			provider: payload.provider,
			model: payload.model,
		})),
	};
});

import { getVideoJobRecord, listTeamVideoJobs } from "@core/video-jobs";
import { fetchCatalogue } from "../control/models.catalogue";
import { videosRoutes } from "./videos";

describe("videosRoutes collection endpoints", () => {
	beforeEach(() => {
		state.auth = {
			ok: true,
			value: {
				requestId: "req_video_collection_test",
				workspaceId: "ws_video_collection_test",
				apiKeyId: "key_video_collection_test",
				apiKeyRef: null,
				apiKeyKid: null,
				internal: false,
			},
		};
		state.records = [
			{
				videoId: "video_1",
				status: "completed",
				provider: "openai",
				model: "openai/sora",
				createdAt: "2026-05-05T00:00:00.000Z",
				updatedAt: "2026-05-05T00:01:00.000Z",
				meta: {},
			},
		];
		state.catalogue = [
			{
				model_id: "openai/sora",
				name: "Sora",
				status: "active",
				input_types: ["text"],
				output_types: ["video"],
				supported_params: ["duration", "resolution"],
				supported_params_detail: {
					duration: {
						supported: true,
						values: [4, 8, 12],
						aliases: ["duration_seconds"],
						providers: ["openai", "bytedance-seed"],
					},
					resolution: {
						supported: true,
						type: "enum",
						values: ["720p", "1080p"],
						default: "720p",
						aliases: ["size"],
						providers: ["openai", "bytedance-seed"],
					},
				},
				providers: [
					{
						api_provider_id: "openai",
						params: ["duration", "resolution"],
						params_detail: {
							duration: {
								supported: true,
								values: [4, 8, 12],
								aliases: ["duration_seconds"],
							},
							resolution: {
								supported: true,
								type: "enum",
								values: ["720p", "1080p"],
								default: "720p",
								aliases: ["size"],
							},
						},
					},
					{
						api_provider_id: "bytedance-seed",
						params: ["duration", "resolution"],
						params_detail: {
							duration: {
								supported: true,
								values: [5, 10],
								providers: ["bytedance-seed"],
							},
							resolution: {
								supported: true,
								type: "enum",
								values: ["480p", "720p"],
								default: "720p",
								providers: ["bytedance-seed"],
							},
						},
					},
				],
				pricing: {
					unit: "second",
				},
			},
		];
		vi.clearAllMocks();
	});

	it("lists owned videos using parsed limit and status filters", async () => {
		const response = await videosRoutes.request(
			"https://example.com/?limit=2&status=completed&status=failed",
			{
				method: "GET",
			},
			{
				VIDEO_API_ENABLED: "true",
			},
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			object: "list",
			data: [
				{
					id: "video_1",
					object: "video",
					status: "completed",
					provider: "openai",
					model: "openai/sora",
				},
			],
			first_id: "video_1",
			last_id: "video_1",
			has_more: false,
		});
		expect(listTeamVideoJobs).toHaveBeenCalledWith({
			workspaceId: "ws_video_collection_test",
			limit: 3,
			offset: 0,
			order: "desc",
			statuses: ["completed", "complete", "success", "succeeded", "failed", "error"],
		});
	});

	it("accepts comma-separated video status filters", async () => {
		const response = await videosRoutes.request(
			"https://example.com/?limit=3&status=completed,canceled,expired",
			{
				method: "GET",
			},
			{
				VIDEO_API_ENABLED: "true",
			},
		);

		expect(response.status).toBe(200);
		expect(listTeamVideoJobs).toHaveBeenCalledWith({
			workspaceId: "ws_video_collection_test",
			limit: 4,
			offset: 0,
			order: "desc",
			statuses: [
				"completed",
				"complete",
				"success",
				"succeeded",
				"cancelled",
				"canceled",
				"expired",
			],
		});
	});

	it("paginates videos with offset and reports another page", async () => {
		state.records = [
			...state.records,
			{ ...state.records[0], videoId: "video_2", createdAt: "2026-05-06T00:00:00.000Z" },
			{ ...state.records[0], videoId: "video_3", createdAt: "2026-05-07T00:00:00.000Z" },
		];

		const response = await videosRoutes.request(
			"https://example.com/?limit=1&offset=1&order=asc",
			{ method: "GET" },
			{ VIDEO_API_ENABLED: "true" },
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			data: [{ id: "video_2" }],
			first_id: "video_2",
			last_id: "video_2",
			has_more: true,
		});
		expect(listTeamVideoJobs).toHaveBeenCalledWith({
			workspaceId: "ws_video_collection_test",
			limit: 2,
			offset: 1,
			order: "asc",
			statuses: undefined,
		});
	});

	it("rejects offsets beyond the supported window", async () => {
		const response = await videosRoutes.request(
			"https://example.com/?offset=10001",
			{ method: "GET" },
			{ VIDEO_API_ENABLED: "true" },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			code: "validation_error",
			reason: "offset_too_large",
			max_offset: 10_000,
		});
		expect(listTeamVideoJobs).not.toHaveBeenCalled();
	});

	it("continues after a video cursor before applying offset", async () => {
		state.records = [
			...state.records,
			{ ...state.records[0], videoId: "video_2", createdAt: "2026-05-06T00:00:00.000Z" },
			{ ...state.records[0], videoId: "video_3", createdAt: "2026-05-07T00:00:00.000Z" },
		];

		const response = await videosRoutes.request(
			"https://example.com/?limit=1&after=video_1&offset=1&order=asc",
			{ method: "GET" },
			{ VIDEO_API_ENABLED: "true" },
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ data: [{ id: "video_3" }], has_more: false });
		expect(getVideoJobRecord).toHaveBeenCalledWith("ws_video_collection_test", "video_1");
		expect(listTeamVideoJobs).toHaveBeenCalledOnce();
		expect(listTeamVideoJobs).toHaveBeenCalledWith(expect.objectContaining({
			limit: 2,
			offset: 1,
			order: "asc",
			after: { createdAt: "2026-05-05T00:00:00.000Z", videoId: "video_1" },
		}));
	});

	it("rejects a video cursor outside the workspace", async () => {
		const response = await videosRoutes.request(
			"https://example.com/?after=video_missing",
			{ method: "GET" },
			{ VIDEO_API_ENABLED: "true" },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ code: "validation_error", reason: "invalid_after_cursor" });
		expect(listTeamVideoJobs).not.toHaveBeenCalled();
	});

	it("lists active video model capabilities", async () => {
		const response = await videosRoutes.request(
			"https://example.com/models",
			{
				method: "GET",
			},
			{
				VIDEO_API_ENABLED: "true",
			},
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			object: "list",
			data: [
				{
					model: "openai/sora",
					name: "Sora",
					status: "active",
					input_types: ["text"],
					output_types: ["video"],
					input_modalities: ["text"],
					output_modalities: ["video"],
					supported_params: ["duration", "resolution"],
					supported_parameters: ["duration", "resolution"],
					supported_params_detail: {
						duration: {
							supported: true,
							values: [4, 8, 12],
							aliases: ["duration_seconds"],
							providers: ["openai", "byteplus"],
						},
						resolution: {
							supported: true,
							type: "enum",
							values: ["720p", "1080p"],
							default: "720p",
							aliases: ["size"],
							providers: ["openai", "byteplus"],
						},
					},
					supported_parameters_detail: {
						duration: {
							supported: true,
							values: [4, 8, 12],
							aliases: ["duration_seconds"],
							providers: ["openai", "byteplus"],
						},
						resolution: {
							supported: true,
							type: "enum",
							values: ["720p", "1080p"],
							default: "720p",
							aliases: ["size"],
							providers: ["openai", "byteplus"],
						},
					},
					parameter_specs: {
						duration: { supported: true, type: "integer", values: [4, 8, 12], aliases: ["duration_seconds"] },
						resolution: { supported: true, type: "string", values: ["720p", "1080p"], default: "720p", aliases: ["size"] },
					},
					providers: [
						{
							id: "openai",
							input_modalities: ["text"],
							output_modalities: ["video"],
							supported_params: ["duration", "resolution"],
							supported_parameters: ["duration", "resolution"],
							supported_params_detail: {
								duration: {
									supported: true,
									values: [4, 8, 12],
									aliases: ["duration_seconds"],
								},
								resolution: {
									supported: true,
									type: "enum",
									values: ["720p", "1080p"],
									default: "720p",
									aliases: ["size"],
								},
							},
							supported_parameters_detail: {
								duration: {
									supported: true,
									values: [4, 8, 12],
									aliases: ["duration_seconds"],
								},
								resolution: {
									supported: true,
									type: "enum",
									values: ["720p", "1080p"],
									default: "720p",
									aliases: ["size"],
								},
							},
							parameter_specs: {
								duration: { supported: true, type: "integer", values: [4, 8, 12], aliases: ["duration_seconds"] },
								resolution: { supported: true, type: "string", values: ["720p", "1080p"], default: "720p", aliases: ["size"] },
							},
						},
						{
							id: "byteplus",
							input_modalities: ["text"],
							output_modalities: ["video"],
							supported_params: ["duration", "resolution"],
							supported_parameters: ["duration", "resolution"],
							supported_params_detail: {
								duration: {
									supported: true,
									values: [5, 10],
									providers: ["byteplus"],
								},
								resolution: {
									supported: true,
									type: "enum",
									values: ["480p", "720p"],
									default: "720p",
									providers: ["byteplus"],
								},
							},
							supported_parameters_detail: {
								duration: {
									supported: true,
									values: [5, 10],
									providers: ["byteplus"],
								},
								resolution: {
									supported: true,
									type: "enum",
									values: ["480p", "720p"],
									default: "720p",
									providers: ["byteplus"],
								},
							},
							parameter_specs: {
								duration: { supported: true, type: "integer", values: [5, 10] },
								resolution: { supported: true, type: "string", values: ["480p", "720p"], default: "720p" },
							},
						},
					],
					pricing: {
						unit: "second",
					},
				},
			],
		});
		expect(fetchCatalogue).toHaveBeenCalledWith({
			endpoints: ["video.generation"],
			params: [],
			statuses: ["active"],
		});
	});

	it("passes supported parameter filters through to video model catalogue lookups", async () => {
		const response = await videosRoutes.request(
			"https://example.com/models?params=size,duration_seconds&params=quality",
			{
				method: "GET",
			},
			{
				VIDEO_API_ENABLED: "true",
			},
		);

		expect(response.status).toBe(200);
		expect(fetchCatalogue).toHaveBeenCalledWith({
			endpoints: ["video.generation"],
			params: ["size", "duration_seconds", "quality"],
			statuses: ["active"],
		});
	});
});
