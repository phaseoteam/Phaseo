import { expect, test, vi } from "vitest";
import { fetchPublicWebApi } from "@/lib/web-api/client";
import { getCatalogPricingSummariesCached } from "./getCatalogPricingSummaries";

vi.mock("@/lib/web-api/client", () => ({ fetchPublicWebApi: vi.fn() }));

test("3D catalog summaries show the lowest complete generation without optional fees", async () => {
	const rule = (meter: string, price: number) => ({
		model_key: "fal:tencent/hy-3d-3.6", pricing_plan: "standard", meter,
		unit: "generation", unit_size: 1, price_per_unit: price,
	});
	vi.mocked(fetchPublicWebApi).mockResolvedValueOnce({ rules: [
		rule("additional_views", 0.4), rule("image_to_3d", 1.3), rule("text_to_3d", 1.4),
		{ ...rule("custom_face_count", 0.7), model_key: "openrouter:tencent/hy-3d-3.6:3d.generate" },
	] });
	const result = await getCatalogPricingSummariesCached();
	expect(result["tencent/hy-3d-3.6"]).toMatchObject({
		lowestFromPrice: 1.3, lowestFromPriceUnit: "generation", lowestStandardOutputPrice: 1.3,
		pricingDetailRows: [
			{ label: "Image to 3D", value: expect.stringMatching(/^\$1\.30? \/ generation$/) },
			{ label: "Text to 3D", value: expect.stringMatching(/^\$1\.40? \/ generation$/) },
		],
	});
});
