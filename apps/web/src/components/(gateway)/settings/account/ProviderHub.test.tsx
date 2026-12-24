// @vitest-environment jsdom
import { publishSchema } from "../../../../../../web-api/src/routes/account/provider-hub-price-schema";
import { experimentSchema } from "../../../../../../web-api/src/routes/account/provider-hub-experiment-schema";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AppIntlProvider } from "@/i18n/react";
import messages from "../../../../../messages/en-GB/settings-ui.json";
import { HubDashboard } from "@/features/settings/provider/section/ProviderHub";
import type { Tier } from "@/features/settings/provider/section/providerSimulation";

const { invalidate, publish, change } = vi.hoisted(() => ({ invalidate: vi.fn(), publish: vi.fn(), change: vi.fn() }));
vi.mock("@/components/(gateway)/settings/PrivateSettingsQuery", () => ({ PrivateSettingsQuery: () => null, useInvalidatePrivateSettings: () => invalidate }));
vi.mock("@/features/settings/account/providers/actions", () => ({ publishProviderRates: publish, changeProviderExperiment: change }));
vi.mock("@/components/ui/dialog", () => ({
	Dialog: ({ open, children }: any) => open ? children : null, DialogContent: "div", DialogDescription: "p",
	DialogTitle: "h2", DialogHeader: "header", DialogFooter: "footer",
}));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

const rates = { input: 2, output: 4, cache: 0.5 };
const signal = { speed: 50, ttft: 500, failure: 0, capacity: 0 };
const hours = Array.from({ length: 48 }, (_, i) => ({
	start: i * 3600000, requests: 8, completed: i % 8, eligible: 10, succeeded: 8,
	unreachable: 0, capacity: 1, errors: 1, limited: 0,
}));
const tier: Tier = {
	tier: "standard", recent:null, demand: 125, inputTokens: 160000, outputTokens: 38000, cachedTokens: 40000, p95: 920, active: true, textActive: true, rates, signal, hours, mix: null, cachePct1h: null,
	speed: 50, ttft: 500, share: 0.8, completed: 100, peers: [{ ...signal, rates }], poolSize: 2,
};

function render(row: Tier, controls = false, running = false, unavailable = false) {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	const stats = { streams: 0, ttft: null, cancelled: 0, sessions: 0, assigned: 0, completed: 0, successes: 0, limited: 0, speed: null, p95: null };
	const report = { experimentUnavailable: unavailable, publication: { version: "2026-12-01T00:00:00Z", remote: true },
		experiment: unavailable ? undefined : { status: running ? "running" as const : "ready" as const, control: "first", challenger: "second", revision: "new", started: running ? 10 : null, pct: running ? 5 : null, a: stats,
			b: running ? { ...stats, streams: 14, assigned: 18, completed: 15, cancelled: 2, ttft: 175 } : stats, canPromote: false },
		end: 48 * 3600000, asOf: 48 * 3600000, tiers: [row] };
	act(() => root.render(<AppIntlProvider locale="en-GB" messages={{ SettingsUI: messages }}>
		<HubDashboard offer={controls ? { slug: "sample", model: "lab/test" } : undefined} report={report} tier={row} onTier={vi.fn()} />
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
	const input = container.querySelector("#pricing-simulator input")!;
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
	expect(container.querySelector("#pricing-simulator input")).toBeNull();
	act(() => root.unmount());
});

it("requires review and publishes only changed prices, without the workload", async () => {
	const { container, root } = render(tier, true);
	const button = (name: string) => [...container.querySelectorAll("button")].find(el => el.textContent === name)!;
	expect(button("Review price change").disabled).toBe(true);
	const field = container.querySelector<HTMLInputElement>('#pricing-simulator input[step="0.01"]')!;
	const discount = (value: string) => act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	discount("105");
	expect(button("Review price change").disabled).toBe(true);
	discount("10");
	discount("12.5");
	act(() => button("Review price change").click());
	expect(container.textContent).toContain("override your feed");
	expect(publish).not.toHaveBeenCalled();
	act(() => button("Cancel").click());
	expect(publish).not.toHaveBeenCalled();
	act(() => button("Review price change").click());
	publish.mockResolvedValue("applied");
	await act(async () => button("Publish prices").click());
	const { slug, ...payload } = publish.mock.calls[0][0].data;
	expect(slug).toBe("sample");
	expect(publishSchema.parse(payload)).toEqual(payload);
	expect(publish).toHaveBeenCalledExactlyOnceWith({ data: {
		slug: "sample", model: "lab/test", tier: "standard", version: "2026-12-01T00:00:00Z",
		before: rates, after: { input: 1.75, output: 3.5, cache: 0.4375 },
	} });
	act(() => root.unmount());
});

it("only submits a versioned allocation after a separate traffic confirmation", async () => {
	const { container, root } = render(tier, true);
	const button = (name: string) => [...container.querySelectorAll("button")].find(el => el.textContent === name)!;
	act(() => button("10%").click());
	act(() => button("Start test").click());
	expect(change).not.toHaveBeenCalled();
	change.mockRejectedValue(new Error("conflict"));
	await act(async () => button("Confirm traffic change").click());
	const payload = change.mock.calls[0][0].data.edit;
	expect(experimentSchema.parse(payload)).toEqual(payload);
	expect(change).toHaveBeenCalledExactlyOnceWith({ data: { slug: "sample", edit: { model: "lab/test", revision: "new", pct: 10, action: "start" } } });
	act(() => root.unmount());
});

it("shows stream outcomes, first token latency and coverage without treating cancellations as missing", () => {
	const { container, root } = render(tier, true, true);
	const values = (label: string) => [...container.querySelectorAll("tr")].find(row => row.firstChild?.textContent === label);
	expect(values("Streaming requests")?.lastChild?.textContent).toBe("14");
	expect(values("Client cancellations")?.lastChild?.textContent).toBe("2");
	expect(values("Median stream TTFT (ms)")?.lastChild?.textContent).toBe("175");
	expect(values("Results / assigned requests")?.lastChild?.textContent).toBe("17 / 18");
	expect(container.querySelector('[role="combobox"]')?.getAttribute("aria-label")).toBeTruthy();
	act(() => root.unmount());
});

it("keeps the simulator usable without offering unsafe writes if the controller is down", () => {
	const { container, root } = render(tier, true, false, true);
	const copy = messages.providerDashboard.hub;
	expect(container.textContent).toContain(copy.simulationOnly);
	expect(container.textContent).toContain(copy.experimentUnavailable);
	expect(container.textContent).not.toContain(copy.unregistered);
	expect(container.textContent).not.toContain(copy.review);
	expect(container.textContent).not.toContain(copy.start);
	expect(container.querySelector("#pricing-simulator input")).not.toBeNull();
	act(() => root.unmount());
});
