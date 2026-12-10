import { describe, it, expect } from "vitest";
import { getSettingsSections } from "@/components/(gateway)/settings/Sidebar.config";
import { searchSettingsPages } from "@/components/(gateway)/settings/Sidebar.search";

describe("settings menu search", () => {
	const sections = getSettingsSections({ showEnterprise: false, showAutoRouting: false, showClassifiers: true });
	const hrefs = (query: string, translate?: Parameters<typeof searchSettingsPages>[2]) => searchSettingsPages(sections, query, translate).map((hit) => hit.item.href);

	it("finds pages in any section and names the section", () => {
		const [hit] = searchSettingsPages(sections, "payment methods");
		expect(hit.item.href).toBe("/settings/payment-methods");
		expect(hit.section.id).toBe("billing");
		expect(searchSettingsPages(sections, "notifications")[0].section.id).toBe("workspace");
	});

	it("finds Classifiers in English and in translation", () => {
		expect(hrefs("classifiers")).toEqual(["/settings/classifiers"]);
		expect(hrefs("klassifikatoren", {
			page: (item) => item.label === "Classifiers" ? "Klassifikatoren" : item.label,
			section: (section) => section.label,
			heading: (key) => key,
		})).toEqual(["/settings/classifiers"]);
	});

	it("matches a section or group name to all of its pages", () => {
		expect(hrefs("billing")).toEqual(["/settings/credits", "/settings/credits/transactions", "/settings/payment-methods", "/settings/budgets", "/settings/usage/alerts"]);
		expect(hrefs("logs")).toHaveLength(6);
	});

	it("respects feature gates and handles empty searches", () => {
		expect(hrefs("SCIM")).toEqual([]);
		expect(hrefs("no such setting")).toEqual([]);
		expect(hrefs("   ")).toEqual([]);
	});
});
