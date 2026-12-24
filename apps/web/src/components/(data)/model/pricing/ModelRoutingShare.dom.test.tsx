/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppIntlProvider } from "@/i18n/react";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import { mapRpcRuntimeStatsRows } from "@/lib/fetchers/models/getModelProviderRuntimeStats";
import catalogue from "../../../../../messages/en-GB/catalogue.json";
import { RoutingExplanation, RoutingShareCell, routingShares } from "./ModelRoutingShare";
import { mergeProviderPricingOffers } from "@/lib/providers/providerFamilyGroups";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const providers = ["Alpha", "Beta", "Gamma", "Internal", "Preview"].map((name) => ({
	provider: { api_provider_id: name, api_provider_name: name },
	provider_models: [{
		api_provider_id: name,
		endpoint: "responses",
		access_scope: name === "Internal" ? "internal" : "public",
		is_unreleased: name === "Preview",
	}],
	pricing_rules: [],
})) as ProviderPricing[];

function shares(rows: [string, string, number | null][], catalogueProviders = providers) {
	const stats = mapRpcRuntimeStatsRows({
		providerIds: catalogueProviders.map((item) => item.provider.api_provider_id),
		rows: rows.map(([provider_id, service_tier, success_requests]) => ({
			provider_id, service_tier, success_requests, requests: 98231, buckets: [],
		})) as Parameters<typeof mapRpcRuntimeStatsRows>[0]["rows"],
		attemptHealthRows: [{ provider_id: "Gamma", uptime_pct: 0 }],
	});
	return routingShares(catalogueProviders, mergeProviderPricingOffers(catalogueProviders), stats);
}

it("uses one model-wide denominator for all published tiers and ignores attempts and non-public routes", () => {
	const share = shares([
		["Alpha", "standard", 2000], ["Alpha", "priority", 1000], ["Alpha", "fast", 3000],
		["Beta", "standard", 4000], ["Beta", "priority", 0], ["Gamma", "standard", null],
		["Internal", "standard", 8000], ["Preview", "standard", 8000], ["Unknown", "standard", 8000],
	]);
	expect(share?.("Alpha", "standard")).toBe(0.2);
	expect(share?.("Alpha", "priority")).toBe(0.4);
	expect(share?.("Beta", "standard")).toBe(0.4);
	expect(share?.("Beta", "priority")).toBe(0);
	expect(share?.("Gamma", "standard")).toBeNull();
});

it("maps a merged fast sibling to its displayed priority tier exactly once", () => {
	const sibling = {
		...providers[0]!,
		provider: { api_provider_id: "Alpha-fast", api_provider_name: "Alpha Fast", provider_family_id: "Alpha", offer_label: "priority" },
		provider_models: providers[0]!.provider_models.map(model => ({ ...model, api_provider_id: "Alpha-fast" })),
	};
	const share = shares([["Alpha", "standard", 50], ["Alpha", "priority", 15], ["Alpha-fast", "standard", 35]], [...providers, sibling]);
	expect(share?.("Alpha", "priority")).toBe(0.5);
	expect(share?.("Alpha-fast", "standard")).toBeNull();
});

it("omits the column without usable outcomes or competing providers", () => {
	expect(shares([])).toBeNull();
	expect(shares([["Alpha", "standard", 0], ["Beta", "standard", -1]])).toBeNull();
	expect(shares([["Alpha", "standard", 1]], providers.slice(0, 1))).toBeNull();
});

it("renders small shares, a true zero and missing data distinctly, with an accessible explanation", () => {
	act(() => root.render(
		<AppIntlProvider timeZone="UTC" locale="en-GB" messages={{ Catalogue: catalogue }}>
			<RoutingExplanation />
			<table><tbody><tr>
				<RoutingShareCell share={0.9999} />
				<RoutingShareCell share={0.0001} />
				<RoutingShareCell share={0} />
				<RoutingShareCell share={null} />
				<RoutingShareCell />
			</tr></tbody></table>
		</AppIntlProvider>,
	));
	expect(container.querySelectorAll("td")).toHaveLength(4);
	expect(Array.from(container.querySelectorAll("bdi"), el => el.textContent)).toEqual([">99.9%", "<0.1%", "0%"]);
	expect(container.querySelector("td:last-child")!.textContent).toBe("—");
	act(() => container.querySelector("summary")!.click());
	expect(container.querySelector("details")?.open).toBe(true);
});
