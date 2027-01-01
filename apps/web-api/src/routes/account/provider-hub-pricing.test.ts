import { it, expect } from "vitest";
import { patchPrices } from "./provider-hub-price-patch";
import { publishSchema } from "./provider-hub-price-schema";

const before = { input: 1.2, output: 4, cache: null };
const change = { model: "lab/model", tier: "fast", version: "2026-01-01T00:00:00Z", before, after: { ...before, input: 0.29, output: 0 } };
const pricing = [
	{ meter_key: "input_text_tokens", unit: "token", unit_quantity: 1000, price_nanos: 1200000 },
	{ meter_key: "output_text_tokens", unit: "token", unit_quantity: 1000000, price_nanos: 4000000000 },
	{ meter_key: "image", unit: "image", unit_quantity: 1, price_nanos: 100 },
];
const catalog = { data: [{ id: change.model, service_tiers: ["standard", "fast"].map(service_tier => ({ service_tier, pricing: structuredClone(pricing) })) }] };

it("preserves every other tier and meter and calculates exact nanos, including free prices", () => {
	const tiers = patchPrices(catalog, change)!.data[0].service_tiers!;
	expect(tiers[0].pricing).toEqual(pricing);
	expect(tiers[1].pricing.map(row => row.price_nanos)).toEqual([290000, 0, 100]);
	expect(catalog.data[0].service_tiers[1].pricing).toEqual(pricing);
});
it("rejects stale rates, unknown offers, unsupported cache creation, and fractional nanos", () => {
	for (const update of [{ before: { ...before, input: 1.1 } }, { tier: "batch" }, { model: "other" },
		{ after: { ...before, cache: 0 } }, { after: { ...before, input: 1e-9 } }]) {
		expect(patchPrices(catalog, { ...change, ...update })).toBeNull();
	}
});
it("never accepts workload settings, arm-specific prices or a missing version", () => {
	expect(publishSchema.safeParse(change).success).toBe(true);
	for (const extra of [{ speed: 10 }, { arm: "b" }, { version: null }, { after: { ...before, input: -1 } }]) {
		expect(publishSchema.safeParse({ ...change, ...extra }).success).toBe(false);
	}
});

it("rejects an ambiguous tier instead of repricing the first copy", () => {
	const duplicate = structuredClone(catalog);
	duplicate.data[0].service_tiers.push(duplicate.data[0].service_tiers[1]);
	expect(patchPrices(duplicate, change)).toBeNull();
});
