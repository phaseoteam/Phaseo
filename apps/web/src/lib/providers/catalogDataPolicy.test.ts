import { describe, it, expect } from "vitest";
import { currentCatalogDataPolicy, resolveRouteContract } from "./catalogDataPolicy";

describe("cached catalog privacy policy", () => {
	it("expires a previously positive declaration without falling back to the provider default", () => {
		expect(currentCatalogDataPolicy({ catalogManaged: true, validUntil: "2000-01-01T00:00:00Z", zeroDataRetention: true }))
			.toMatchObject({ zeroDataRetention: false, zdrEligibility: "ineligible", tier: "unknown" });
	});
	it("preserves manual guarantees and current declarations", () => {
		const manual = { zeroDataRetention: true };
		expect(currentCatalogDataPolicy(manual)).toBe(manual);
		const current = { catalogManaged: true, validUntil: "2999-01-01T00:00:00Z", zeroDataRetention: true };
		expect(currentCatalogDataPolicy(current)).toBe(current);
	});
});

describe("route contract", () => {
	const provider = { contractMode: "customer", contractNotes: "Needs a signed customer agreement." };
	it("uses the route's own contract and drops notes about the provider's", () => {
		expect(resolveRouteContract({ contractMode: "none" }, provider)).toEqual({ contractMode: "none", contractNotes: null });
		expect(resolveRouteContract({ requirements: { contract_mode: "none" } }, provider)).toEqual({ contractMode: "none", contractNotes: null });
	});
	it("falls back to the provider when the route names no contract or the same one", () => {
		expect(resolveRouteContract(null, provider)).toEqual(provider);
		expect(resolveRouteContract({ contractMode: "customer" }, provider)).toEqual(provider);
	});
});
