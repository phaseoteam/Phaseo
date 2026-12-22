/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppIntlProvider } from "@/i18n/react";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import { mapRpcRuntimeStatsRows } from "@/lib/fetchers/models/getModelProviderRuntimeStats";
import catalogue from "../../../../../messages/en-GB/catalogue.json";
import { ModelRoutingShare } from "./ModelRoutingShare";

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
		endpoint: "responses",
		access_scope: name === "Internal" ? "internal" : "public",
		is_unreleased: name === "Preview",
	}],
	pricing_rules: [],
})) as ProviderPricing[];

function render(rows: [string, string, number | null][], unavailable = false, catalogueProviders = providers) {
	const stats = mapRpcRuntimeStatsRows({
		providerIds: catalogueProviders.map((item) => item.provider.api_provider_id),
		rows: rows.map(([provider_id, service_tier, success_requests]) => ({
			provider_id, service_tier, success_requests, requests: 98231, buckets: [],
		})) as Parameters<typeof mapRpcRuntimeStatsRows>[0]["rows"],
		attemptHealthRows: [{ provider_id: "Gamma", uptime_pct: 0 }],
	});
	act(() => root.render(
		<AppIntlProvider timeZone="UTC" locale="en-GB" messages={{ Catalogue: catalogue }}>
			<ModelRoutingShare providers={catalogueProviders} stats={stats} unavailable={unavailable} />
		</AppIntlProvider>,
	));
}

const labels = () => Array.from(container.querySelectorAll("li"), (item) => item.textContent);

it("ranks successful final providers, merges tier aliases and recalculates within a tier", () => {
	render([
		["Alpha", "standard", 2000], ["Alpha", "priority", 1000], ["Alpha", "fast", 3000],
		["Beta", "standard", 4000], ["Beta", "priority", 0], ["Gamma", "standard", null],
		["Internal", "standard", 8000], ["Preview", "standard", 8000], ["Unknown", "standard", 8000],
	]);
	expect(labels()).toEqual(["Alpha60%", "Beta40%"]);
	expect(container.querySelector("ol")!.innerHTML).not.toMatch(/98231|2000|3000|4000|8000/);
	const select = container.querySelector("select")!;
	expect(select.getAttribute("aria-label")).toBe("Tier");
	act(() => {
		select.value = "priority";
		select.dispatchEvent(new Event("change", { bubbles: true }));
	});
	expect(labels()).toEqual(["Alpha100%", "Beta0%"]);
	act(() => container.querySelector("summary")!.click());
	expect(container.querySelector("details")?.open).toBe(true);
});

it("distinguishes a missing or failed feed from zero traffic and retains usable data on refresh errors", () => {
	render([["Alpha", "standard", 0], ["Beta", "standard", -1]]);
	expect(labels()).toEqual([]);
	expect(container.textContent).toContain("Too little public data");
	render([], true);
	expect(container.textContent).toContain("temporarily unavailable");
	render([["Alpha", "standard", 1], ["Beta", "standard", 9999]], true);
	expect(labels()).toEqual(["Beta>99.9%", "Alpha<0.1%"]);
	render([], false, providers.slice(0, 1));
	expect(container.children).toHaveLength(0);
});
