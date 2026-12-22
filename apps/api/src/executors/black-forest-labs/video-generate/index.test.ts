import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutorExecuteArgs } from "@executors/types";
const mocks = vi.hoisted(() => ({ save: vi.fn(), status: vi.fn(), release: vi.fn(), fetch: vi.fn(), reserve: vi.fn() }));
vi.mock("@core/video-jobs", () => ({ saveVideoJobMeta: mocks.save, setVideoJobStatus: mocks.status }));
vi.mock("@core/wallet-reservations", () => ({ releaseWalletReservation: mocks.release }));
vi.mock("@core/video-reservations", () => ({ reserveVideoGenerationCredits: mocks.reserve }));
vi.mock("@executors/_shared/timing/upstream", () => ({ fetchUpstream: mocks.fetch }));
vi.mock("@providers/keys", () => ({ resolveProviderKey: () => ({ source: "gateway", key: "test", byokId: null }) }));
vi.mock("@/runtime/env", () => ({ getBindings: () => ({}) }));
import { execute } from "./index";

function args(extra: Record<string, unknown> = {}): ExecutorExecuteArgs {
	return { workspaceId: "ws", requestId: "video", providerId: "black-forest-labs", meta: {},
		ir: { model: "black-forest-labs/flux-3-video", prompt: "A landscape", duration: 5, ...extra } } as ExecutorExecuteArgs;
}
beforeEach(() => {
	vi.resetAllMocks();
	mocks.save.mockResolvedValue(undefined);
	mocks.status.mockResolvedValue(undefined);
	mocks.reserve.mockResolvedValue({ held: true, status: "held", reservationId: "hold", amountNanos: 208000000 });
});
describe("Black Forest Labs native video", () => {
	it.each([[0, 3, 2887.5], [1, 5, 4125]])("reserves upscale credits for mode %i", async (creativity, upscale_factor, credits) => {
		const request = args({ inputVideo: "https://example.com/source.mp4", duration: undefined, providerParams: { creativity, upscale_factor } });
		request.providerModelSlug = "flux-tools/video-upscale-v2";
		request.pricingCard = { rules: [{ meter: "bfl_credits", price_per_unit: "0.01" }] } as any;
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://api.bfl.ai/v1/get_result?id=native" }));
		await execute(request);
		expect(mocks.fetch.mock.calls[0][1]).toBe("https://api.bfl.ai/v1/flux-tools/video-upscale-v2");
		expect(JSON.parse(mocks.fetch.mock.calls[0][2].body)).toEqual({ input_video: "https://example.com/source.mp4", prompt: "A landscape", creativity, upscale_factor });
		expect(mocks.reserve.mock.calls[0][0].providerUsageMeters).toEqual({ bfl_credits: credits });
		expect(mocks.save.mock.calls[0][2].seconds).toBeUndefined();
	});
	it("rejects a 5x precise upscale before reserving", async () => {
		const request = args({ inputVideo: "https://example.com/video.mp4", duration: undefined, providerParams: { creativity: 0, upscale_factor: 5 } });
		request.providerModelSlug = "flux-tools/video-upscale-v2";
		expect((await execute(request)).upstream.status).toBe(400);
		expect(mocks.reserve).not.toHaveBeenCalled();
	});
	it("preserves continuation and draft pricing dimensions", async () => {
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://api.bfl.ai/v1/get_result?id=native" }));
		await execute(args({ inputVideo: "https://example.com/source.mp4", providerParams: { draft: true } }));
		expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ requestOptions: expect.objectContaining({ video_params: expect.objectContaining({ mode: "v2v", draft: true, resolution: "hd" }) }) }));
		expect(JSON.parse(mocks.fetch.mock.calls[0][2].body)).toMatchObject({ mode: "v2v", draft: true, start_video: "https://example.com/source.mp4" });
		expect(mocks.save).toHaveBeenLastCalledWith("ws", "video", expect.objectContaining({ bflMode: "v2v", bflDraft: true, bflPollingUrl: "https://api.bfl.ai/v1/get_result?id=native" }), "native", "queued");
	});
	it("retains the hold for an untrusted polling URL", async () => {
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://example.com/steal-key" }));
		expect((await execute(args())).upstream?.status).toBe(502);
		expect(mocks.release).not.toHaveBeenCalled();
	});
	it("journals before submission and preserves the native task ID", async () => {
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://api.bfl.ai/v1/get_result?id=native" }));
		const result = await execute(args({ inputReference: "https://example.com/start.png", lastFrame: "https://example.com/end.png", generateAudio: false }));
		expect(mocks.save.mock.invocationCallOrder[0]).toBeLessThan(mocks.fetch.mock.invocationCallOrder[0]);
		expect(mocks.fetch.mock.calls[0][1]).toBe("https://api.bfl.ai/v1/flux-3-video");
		expect(JSON.parse(mocks.fetch.mock.calls[0][2].body)).toEqual({ mode: "i2v", prompt: "A landscape", keyframes: ["https://example.com/start.png", "https://example.com/end.png"], duration: 5, resolution: "hd", aspect_ratio: "auto", draft: false, generate_audio: false });
		expect(result.ir).toMatchObject({ nativeId: "native", status: "queued" });
		expect(mocks.save).toHaveBeenLastCalledWith("ws", "video", expect.objectContaining({ submissionState: "accepted", providerTaskId: "native" }), "native", "queued");
	});
	it("uses the model-specific text endpoint and numeric duration", async () => {
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://api.bfl.ai/v1/get_result?id=native" }));
		await execute(args());
		expect(mocks.fetch.mock.calls[0][1]).toBe("https://api.bfl.ai/v1/flux-3-video");
		expect(JSON.parse(mocks.fetch.mock.calls[0][2].body)).toEqual({ mode: "t2v", prompt: "A landscape", duration: 5, resolution: "hd", aspect_ratio: "auto", draft: false, generate_audio: true });
	});
	it("sends qhd/uhd, 9:21 and safety_tolerance up to 7 with the matching pricing inputs", async () => {
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://api.bfl.ai/v1/get_result?id=native" }));
		await execute(args({ resolution: "uhd", aspectRatio: "9:21", providerParams: { safety_tolerance: 7 } }));
		expect(JSON.parse(mocks.fetch.mock.calls[0][2].body)).toMatchObject({ resolution: "uhd", aspect_ratio: "9:21", safety_tolerance: 7 });
		expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ seconds: 5, requestOptions: expect.objectContaining({ video_params: expect.objectContaining({ resolution: "uhd", mode: "t2v", draft: false }) }) }));
		mocks.fetch.mockClear();
		await execute(args({ size: "qhd", inputVideo: "https://example.com/source.mp4" }));
		expect(JSON.parse(mocks.fetch.mock.calls[0][2].body)).toMatchObject({ resolution: "qhd", mode: "v2v" });
	});
	it("refuses an unpriced resolution before submission", async () => {
		mocks.reserve.mockResolvedValue({ held: false, status: "skip_missing_seconds_or_pricing", reservationId: "hold", amountNanos: 0 });
		const result = await execute(args({ resolution: "qhd" }));
		expect(result.upstream?.status).toBe(400);
		expect(await result.upstream?.clone().json()).toMatchObject({ error: { message: expect.stringContaining("qhd") } });
		expect(mocks.fetch).not.toHaveBeenCalled();
		expect(mocks.save).not.toHaveBeenCalled();
	});
	it.each([{ duration: 30 }, { resolution: "1080p" }, { resolution: "qhd", providerParams: { draft: true } }, { providerParams: { safety_tolerance: 8 } }, { aspectRatio: "5:2" }, { providerParams: { service_tier: "flex" } }, { sampleCount: 2 }])("rejects unsupported dimensions before reservation", async (options) => {
		expect((await execute(args(options))).upstream?.status).toBe(400);
		expect(mocks.reserve).not.toHaveBeenCalled();
		expect(mocks.fetch).not.toHaveBeenCalled();
	});
	it("retains the hold when a successful response omits its task ID", async () => {
		mocks.fetch.mockResolvedValue(Response.json({}));
		expect((await execute(args())).upstream?.status).toBe(502);
		expect(mocks.release).not.toHaveBeenCalled();
		expect(mocks.status).toHaveBeenCalledWith("ws", "video", "pending", { submissionState: "unknown" });
	});
	it("does not submit if its journal cannot be saved", async () => {
		mocks.save.mockRejectedValue(new Error("database unavailable"));
		await expect(execute(args())).rejects.toThrow("database unavailable");
		expect(mocks.fetch).not.toHaveBeenCalled();
		expect(mocks.release).toHaveBeenCalled();
	});
});

describe("FLUX 3.1 video", () => {
	const model = "black-forest-labs/flux-3.1-video";
	it.each(["key_test", "oauth_test"])("forwards reservation identity for %s", async apiKeyRef => {
		const request = args({ model });
		request.apiKeyId = "identity";
		request.meta.apiKeyRef = apiKeyRef;
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://api.bfl.ai/v1/get_result?id=native" }));
		await execute(request);
		expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ keyId: "identity", apiKeyRef }));
	});
	it.each([
		[{ inputReference: { image_url: "https://example.com/start.jpg" } }, "quality", { start_frame: "https://example.com/start.jpg" }],
		[{ providerParams: { mode: "fast" }, inputReferences: [{ type: "video", url: "https://example.com/a.mp4" }] }, "fast_reference", { references: [{ type: "video", url: "https://example.com/a.mp4" }] }],
	] as const)("uses the same rate at reservation and settlement for %s", async (extra, mode, media) => {
		mocks.fetch.mockResolvedValue(Response.json({ id: "native", polling_url: "https://api.bfl.ai/v1/get_result?id=native" }));
		await execute(args({ model, ...extra }));
		expect(mocks.fetch.mock.calls[0][1]).toBe("https://api.bfl.ai/v1/flux-3.1-video");
		expect(JSON.parse(mocks.fetch.mock.calls[0][2].body)).toEqual({
			prompt: "A landscape", duration: 5, resolution: "hd", aspect_ratio: "auto", mode: mode.split("_")[0], ...media,
		});
		expect(mocks.reserve.mock.calls[0][0].requestOptions.video_params.mode).toBe(mode);
		expect(mocks.save.mock.calls[0][2].bflMode).toBe(mode);
	});
	it.each([{ generateAudio: false }, { providerParams: { draft: true } }, { providerParams: { safety_tolerance: 7 } },
		{ inputReference: "start", inputReferences: [{ type: "audio", url: "https://example.com/a.mp3" }] },
	])("rejects incompatible controls before reserving credits: %s", async extra => {
		expect((await execute(args({ model, ...extra }))).upstream?.status).toBe(400);
		expect(mocks.reserve).not.toHaveBeenCalled();
	});
});
