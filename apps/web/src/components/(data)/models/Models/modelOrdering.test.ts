import { describe, it, expect } from "vitest";
import { compareModelsByNewest, firstModelsOfDefaultView, getGatewayStatusBucket } from "./modelOrdering";
import type { ModelsPageModel } from "./modelsDisplay.types";

const model = (model_id: string, gateway_status: string, primary_timestamp: number | null) =>
	({ model_id, gateway_status, primary_timestamp }) as unknown as ModelsPageModel;

describe("firstModelsOfDefaultView", () => {
	const models = [
		model("a", "active", 100),
		model("retired", "retired", 900),
		model("b", "coming_soon", 300),
		model("c", "active", 300),
		model("inactive", "inactive", 800),
		model("d", "deprecated", 700),
		model("e", "active", null),
		model("f", "active", 200),
	];

	it("keeps live and coming-soon models, newest first, payload order on ties", () => {
		expect(firstModelsOfDefaultView(models, 10).map((entry) => entry.model_id)).toEqual(["b", "c", "f", "a", "e"]);
	});

	it("matches the top of the full default view", () => {
		const full = models
			.filter((entry) => ["active", "coming_soon"].includes(getGatewayStatusBucket(entry.gateway_status)))
			.sort(compareModelsByNewest);
		expect(firstModelsOfDefaultView(models, 3)).toEqual(full.slice(0, 3));
	});

	it("does not reorder the catalogue it was given", () => {
		const copy = [...models];
		firstModelsOfDefaultView(models, 2);
		expect(models).toEqual(copy);
	});
});

describe("compareModelsByNewest", () => {
	it("keeps the API availability order when lifecycle dates tie", () => {
		const models = [
			{ model_id: "upstage/solar-mini-4", primary_timestamp: 1_790_035_200_000 },
			{ model_id: "xiaomi/mimo-v2.6-flash", primary_timestamp: 1_789_948_800_000 },
			{ model_id: "spacex-ai/grok-4.7", primary_timestamp: 1_789_948_800_000 },
		] as ModelsPageModel[];

		expect(models.sort(compareModelsByNewest).map((model) => model.model_id)).toEqual([
			"upstage/solar-mini-4",
			"xiaomi/mimo-v2.6-flash",
			"spacex-ai/grok-4.7",
		]);
	});
});
