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

test("reserves each published text option once and rejects missing prices", () => {
	const prices = card("text_to_3d", "pbr_materials", "custom_face_count");
	for (const rule of prices.rules) {
		rule.unit = "generation";
		rule.price_per_unit = rule.meter === "text_to_3d" ? "1.40" : "0.70";
	}
	expect(quoteThreeD(ir, prices)?.amount).toBe(1_400_000_000);
	expect(quoteThreeD({ ...ir, enable_pbr: true }, prices)?.amount).toBe(2_100_000_000);
	expect(quoteThreeD({ ...ir, face_count: 3000 }, prices)?.amount).toBe(2_100_000_000);
	expect(quoteThreeD({ ...ir, face_count: 1500000, enable_pbr: true }, prices)?.amount).toBe(2_800_000_000);
	expect(quoteThreeD({ ...ir, face_count: 3000 }, card("text_to_3d"))).toBeNull();
	expect(quoteThreeD({ ...ir, enable_pbr: true }, card("text_to_3d"))).toBeNull();
	expect(quoteThreeD({ model, image_url }, prices)).toBeNull();
	expect(quoteThreeD({ model, image_url, images: [view] }, card("image_to_3d", "additional_views"))).toBeNull();
});

test("distinguishes a flat multi-view fee from a per-view rate", () => {
	const request = { model, image_url, images: [view, { ...view, role: "back_view" as const }] };
	const prices = card("image_to_3d", "additional_views");
	prices.rules[0].price_per_unit = "1.30";
	prices.rules[1].price_per_unit = "0.40";
	prices.rules[1].unit = "generation";
	expect(quoteThreeD(request, prices)?.amount).toBe(1_700_000_000);
	prices.rules[1].unit = "view";
	expect(quoteThreeD(request, prices)?.amount).toBe(2_100_000_000);
	prices.rules[1].unit = "request";
	expect(quoteThreeD(request, prices)).toBeNull();
});

test("only matching view rates determine the unit and price", () => {
	const request = { model, image_url, images: [view, { ...view, role: "back_view" as const }] };
	const prices = card("image_to_3d", "additional_views");
	prices.rules[0].price_per_unit = "1.30";
	const rate = prices.rules[1];
	rate.unit = "view";
	rate.price_per_unit = "0.40";
	const flat = { ...rate, unit: "generation", price_per_unit: "0.60" };
	prices.rules.push({ ...flat, pricing_plan: "batch" });
	expect(quoteThreeD(request, prices)?.amount).toBe(2_100_000_000);
	prices.rules.push({ ...flat, match: [{ path: "input_type", op: "eq", value: "text", or_group: 1 }] });
	expect(quoteThreeD(request, prices)?.amount).toBe(2_100_000_000);
	prices.rules.push({ ...flat, priority: 100, match: [{ path: "additional_views", op: "gt", value: 1, or_group: 1 }] });
	expect(quoteThreeD(request, prices)?.amount).toBe(2_100_000_000);
	prices.rules[2].pricing_plan = "standard";
	expect(quoteThreeD(request, prices)).toBeNull();
	prices.rules.splice(1, 1);
	expect(quoteThreeD(request, prices)?.amount).toBe(1_900_000_000);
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
