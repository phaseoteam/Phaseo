import { describe, expect, it, vi } from "vitest";
import { modelFacetSources } from "./modelFacetSources";

const active = {
	statuses: true,
	endpoints: false,
	inputModalities: false,
	outputModalities: false,
	features: false,
	tiers: false,
	supportedParameters: false,
	providers: true,
	regions: false,
	creators: false,
	licenses: false,
	weights: false,
	years: false,
};

describe("modelFacetSources", () => {
	it("keeps other filters and search when counting alternatives", () => {
		const models = ["active-a", "inactive-a", "active-b", "inactive-b", "hidden"];
		const source = modelFacetSources(models, (model, options) =>
			model !== "hidden" &&
			(options?.exclude === "statuses" || model.startsWith("active")) &&
			(options?.exclude === "providers" || model.endsWith("a")), active, ["active-a"]);

		expect(source("statuses")).toEqual(["active-a", "inactive-a"]);
		expect(source("features")).toEqual(["active-a"]);
		expect(source("providers")).toEqual(["active-a", "active-b"]);
		expect(source("years")).toEqual(["active-a"]);
	});

	it("reuses catalogue matches without rescanning inactive facets", () => {
		const matches = vi.fn(() => false);
		const results = [3, 1];
		const source = modelFacetSources([3, 2, 1], matches, active, results);
		expect(source("features")).toBe(results);
		expect(source("years")).toBe(results);
		expect(matches).not.toHaveBeenCalled();
	});
});
