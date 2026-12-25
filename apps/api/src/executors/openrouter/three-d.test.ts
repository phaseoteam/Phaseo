import { afterEach, expect, test, vi } from "vitest";
import { ThreeDGenerationSchema } from "@core/three-d-schema";
import { pollThreeD, threeDDownload } from "@providers/openrouter/three-d";
import { executor, quoteThreeD } from "./three-d";
import type { PriceCard } from "@pipeline/pricing/types";

const mocks = vi.hoisted(() => ({
	save: vi.fn(), release: vi.fn(), reserve: vi.fn(), mark: vi.fn(),
}));
vi.mock("@/runtime/env", () => ({ getBindings: () => ({ OPENROUTER_API_KEY: "test" }) }));
vi.mock("@core/wallet-reservations", () => ({
	reserveWalletCredits: mocks.reserve, releaseWalletReservation: mocks.release,
}));
vi.mock("@core/async-operations", () => ({
	upsertAsyncOperation: mocks.save, markAsyncOperationBilled: mocks.mark,
}));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

const model = "tencent/hy-3d-3.6";
const image_url = "https://assets.example.com/front.png";
const view = { role: "left_view" as const, url: image_url };
const ir = { model, prompt: "A teapot" };

function card(...meters: string[]) {
	return { currency: "USD", rules: meters.map(meter => ({
		meter, unit: "request", unit_size: 1, price_per_unit: "0.25", currency: "USD",
		pricing_plan: "standard", priority: 1, match: [],
	})) } as PriceCard;
}

test("validates inputs and additional views", () => {
	for (const fields of [{}, { prompt: " " }, { prompt: "tea", image_url }, { image_url: "http://localhost" },
		{ image_url, images: [view, view] }, { prompt: "a", images: [view] }, { image_url, face_count: 2999 },
		{ image_url: "data:image/png;base64," + "AAAA".repeat(1398102) }]) {
		expect(ThreeDGenerationSchema.safeParse({ model, ...fields }).success).toBe(false);
	}
	expect(ThreeDGenerationSchema.parse({ model, image_url, images: [view] }).images).toEqual([view]);
});

test("prices every view and refuses partial coverage", () => {
	const request = { model, image_url, images: [view, { ...view, role: "back_view" as const }], enable_pbr: true };
	expect(quoteThreeD(request, card("image_to_3d", "additional_views"))).toBeNull();
	expect(quoteThreeD(request, card("image_to_3d", "additional_views", "pbr_materials"))?.amount).toBe(1e9);
});

test("never follows redirects or accepts a different job", async () => {
	const fetch = vi.fn()
		.mockResolvedValueOnce(Response.json({ id: "3d-wrong", status: "completed" }))
		.mockResolvedValueOnce(Response.redirect("https://127.0.0.1/file"))
		.mockResolvedValueOnce(Response.redirect(image_url));
	vi.stubGlobal("fetch", fetch);
	await expect(pollThreeD("3d-test")).rejects.toThrow();
	await expect(threeDDownload("3d-test")).rejects.toThrow();
	expect(await (await threeDDownload("3d-test")).json()).toEqual({ format: "glb", url: image_url });
	expect(fetch).toHaveBeenCalledTimes(3);
	expect(fetch.mock.calls[2][1].redirect).toBe("manual");
});

test.each([202, 429])("submission with status %i reserves once and never replays", async status => {
	const fetch = vi.fn().mockResolvedValue(Response.json({ id: "3d-test" }, { status }));
	vi.stubGlobal("fetch", fetch);
	mocks.reserve.mockResolvedValue({ applied: true, status: "held" });
	mocks.release.mockResolvedValue({ applied: true, status: "released" });
	mocks.mark.mockResolvedValue(true);
	mocks.save.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error()).mockResolvedValue(true);
	const result = await executor({ ir, workspaceId: "w", requestId: "r", providerId: "openrouter",
		providerModelSlug: model, byokMeta: [], pricingCard: card("text_to_3d") } as unknown as Parameters<typeof executor>[0]);
	expect(result.upstream.status).toBe(status);
	expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(ir);
	if (status === 202) {
		const job = await result.upstream.json();
		expect(job).toEqual({ id: expect.stringMatching(/^3d_[a-f0-9-]{36}$/), model, status: "queued" });
		expect(mocks.save).toHaveBeenCalledTimes(3);
	}
	expect(mocks.reserve).toHaveBeenCalledTimes(1);
	expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ reservationId: "3d_hold:r", holdRefId: "r" }));
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(mocks.release).toHaveBeenCalledTimes(status === 202 ? 0 : 1);
	expect(JSON.stringify(mocks.save.mock.calls)).not.toContain(ir.prompt);
});
