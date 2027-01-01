import { describe, expect, it } from "vitest";
import type { ByokKeyEntry } from "@/lib/fetchers/internal/settingsTypes";
import { providerGroups } from "./providers";

const base = { id: "wafer", name: "Wafer", label: "Standard", available: true, external: false };
const providers = [
	base,
	{ ...base, id: "wafer-us", regional: true, label: "US" },
	{ ...base, id: "wafer-zdr", name: "Wafer (ZDR)", label: "ZDR" },
	{ ...base, id: "other", name: "Other", available: false, external: true },
];
const keyEntries = ["wafer-us", "wafer-us", "legacy"].map(providerId => ({ providerId }) as ByokKeyEntry);

describe("BYOK provider groups", () => {
	it("keeps multiple regional keys together and old connections accessible", () => {
		const groups = providerGroups({ providers, keyEntries }, "", "en-GB");
		expect(groups.connected.map(p => p.name)).toEqual(["legacy", "Wafer (US)"]);
		expect(groups.keys.get("wafer-us")).toHaveLength(2);
		expect(groups.available.map(p => p.name)).toEqual(["Wafer", "Wafer (ZDR)"]);
		expect(groups.unavailable).toEqual([providers[3]]);
	});
	it("distinguishes an inactive alias without adding a label to the base offer", () => {
		const groups = providerGroups({ providers: [base, { ...base, id: "wafer.ai", available: false }], keyEntries: [] }, "", "en-GB");
		expect(groups.available[0]?.name).toBe("Wafer");
		expect(groups.unavailable[0]?.name).toBe("Wafer (wafer.ai)");
	});
	it("searches names and exact provider IDs across groups", () => {
		expect(providerGroups({ providers, keyEntries }, " WAFER-US ", "en-GB").connected).toHaveLength(1);
		expect(providerGroups({ providers, keyEntries }, "(zdr)", "en-GB").available).toHaveLength(1);
		const groups = providerGroups({ providers, keyEntries }, "other", "en-GB");
		expect(groups.connected).toHaveLength(0);
		expect(groups.unavailable[0]?.external).toBe(true);
	});
	it("allows management when a route is withdrawn without offering a duplicate", () => {
		const groups = providerGroups({ providers: [{ ...base, available: false }], keyEntries: [{ providerId: base.id } as ByokKeyEntry] }, "", "en-GB");
		expect(groups.connected).toHaveLength(1);
		expect(groups.unavailable).toHaveLength(0);
	});
});
