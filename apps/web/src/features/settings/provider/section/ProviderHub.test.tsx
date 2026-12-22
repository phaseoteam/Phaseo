// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AppIntlProvider } from "@/i18n/react";
import messages from "../../../../../messages/en-GB/settings-ui.json";
import { HubDashboard } from "./ProviderHub";
import type { Tier } from "./providerSimulation";

vi.mock("@/components/(gateway)/settings/PrivateSettingsQuery", () => ({ PrivateSettingsQuery: () => null }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

const rates = { input: 2, output: 4, cache: 0.5 };
const signal = { speed: 50, ttft: 500, failure: 0, capacity: 0 };
const hours = Array.from({ length: 48 }, (_, i) => ({
	start: i * 3600000, requests: 8, completed: i % 8, eligible: 10, succeeded: 8,
	unreachable: 0, capacity: 1, errors: 1, limited: 0,
}));
const tier: Tier = {
	tier: "standard", active: true, textActive: true, rates, signal, hours, mix: null, cachePct1h: null,
	speed: 50, ttft: 500, share: 0.8, completed: 100, peers: [{ ...signal, rates }], poolSize: 2,
};

function render(row: Tier) {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	const report = { end: 48 * 3600000, asOf: 48 * 3600000, tiers: [row] };
	act(() => root.render(<AppIntlProvider locale="en-GB" messages={{ SettingsUI: messages }}>
		<HubDashboard report={report} tier={row} onTier={vi.fn()} />
	</AppIntlProvider>));
	return { container, root };
}
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("compares complete hours and updates a price locally, then restores the baseline", () => {
	const { container, root } = render(tier);
	const click = (name: string) => act(() => [...container.querySelectorAll("button")].find(button => button.textContent === name)!.click());
	expect(container.querySelectorAll("button[aria-label*=UTC]")).toHaveLength(24);
	click("6 h");
	expect(container.querySelectorAll("button[aria-label*=UTC]")).toHaveLength(6);
	const estimate = container.querySelector("[aria-live]")!;
	expect(estimate.textContent).toContain("50%");
	const input = container.querySelector("input")!;
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "12");
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	expect(estimate.textContent).toContain("50.00");
	click("Reset");
	expect(input.value).toBe("2");
	click("-20%");
	expect(input.value).toBe("1.6");
	expect(estimate.textContent).not.toContain("50.00");
	act(() => root.unmount());
});

it("withholds missing observations and prevents simulating an unpriced route", () => {
	const { container, root } = render({ ...tier, rates: null, signal: null, share: null });
	expect(container.textContent).toContain("—");
	expect(container.textContent).toContain(messages.providerDashboard.hub.noRates);
	expect(container.querySelector("input")).toBeNull();
	act(() => root.unmount());
});
