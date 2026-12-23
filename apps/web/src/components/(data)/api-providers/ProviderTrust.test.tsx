// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { entityLinkFromTarget } from "@/lib/entityCards/entityLink";
import type { APIProviderHeader } from "@/lib/fetchers/api-providers/types";
import { ProviderLocations, ProviderInfrastructure } from "./ProviderInfrastructure";
import ProviderTrust, { ProviderCardFooter, ProviderPreview } from "./ProviderTrust";

vi.mock("@/i18n/react", () => ({ useLocale: () => "en-GB", useTranslations: () => (key: string) => key }));
vi.mock("@/components/providers/DisplayPreferencesProvider", () => ({
	useDisplayFormatters: () => ({ calendarDate: () => "20 Dec 2026" }),
}));

const header: APIProviderHeader = {
	api_provider_id: "example", api_provider_name: "Example", country_code: null, subdivision_code: null,
};
// jsdom lacks the Web Animations API used by the Base UI scroll viewport.
if (!Element.prototype.getAnimations) {
	Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [] });
	afterAll(() => { Reflect.deleteProperty(Element.prototype, "getAnimations"); });
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
	container = document.body.appendChild(document.createElement("div"));
	root = createRoot(container);
});
afterEach(() => {
	act(() => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

it("omits empty sections and keeps policy links under security", () => {
	act(() => root.render(<ProviderTrust header={{ ...header, coming_soon: true }} />));
	expect(container.childElementCount).toBe(0);
	act(() => root.render(<ProviderTrust header={{ ...header, links: { retentionSource: "https://example.org/retention" } }} />));
	expect(container.querySelector("h2")?.textContent).toBe("trust");
	expect(container.querySelector("a")?.href).toBe("https://example.org/retention");
});

it("shows scope and dated sources inline and in the directory preview", async () => {
	const profile: APIProviderHeader = {
		...header, links: { website: "https://example.org", documentation: "https://example.org/docs" }, formats: ["chat"],
		claims: [{ name: "ISO 27001", kind: "certification", source: "https://example.org/security",
			scope: "Hosted services", evidence: "provider", checked_at: "2026-12-20", expires_at: null }],
	};
	await act(async () => root.render(<ProviderTrust header={profile} />));
	expect(container.querySelectorAll("section")).toHaveLength(2);
	expect(container.querySelector("details")?.textContent).toContain("chat");
	expect(container.querySelector("#security")?.textContent).toContain("Hosted services");
	expect(container.querySelector("#links a")).toBeTruthy();
	await act(async () => root.render(<ProviderPreview provider={profile} />));
	const badge = container.querySelector("button")!;
	expect(badge.textContent).toContain("ISO 27001");
	expect(badge.textContent).toContain("links");
	expect(document.body.textContent).not.toContain("Hosted services");
	await act(async () => badge.click());
	const preview = document.querySelector('[role="dialog"]');
	expect(preview?.querySelector('a[href="https://example.org"]')).toBeTruthy();
	expect(preview?.querySelector('a[href="https://example.org/docs"]')).toBeTruthy();
	expect(document.body.textContent).toContain("ISO 27001 · certification");
	expect(document.body.textContent).toContain("Hosted services");
	expect(document.querySelector('a[href="https://example.org/security"]')?.textContent).toBe("providerSource · 20 Dec 2026");
});

it("shows distinct claim types and exposes direct card links", async () => {
	const claim = { scope: "Hosted", evidence: "provider" as const, source: "https://example.org/security", checked_at: "2026-12-20", expires_at: null };
	const profile: APIProviderHeader = {
		...header,
		links: { website: "https://example.org", documentation: "https://example.org/docs", statusPage: "https://example.org/status" },
		claims: [
			{ ...claim, name: "ISO 27001", kind: "certification" },
			{ ...claim, name: "ISO 27017", kind: "certification" },
			{ ...claim, name: "SOC 2 Type II", kind: "alignment" },
		],
	};
	await act(async () => root.render(<ProviderCardFooter provider={profile} />));
	expect(container.textContent).toBe("ISO 27001SOC 2 Type II+1");
	expect(container.querySelector("a[aria-label=websiteLabel]")?.getAttribute("href")).toBe(profile.links?.website);
	expect(container.querySelector("a[aria-label=documentation]")?.getAttribute("href")).toBe(profile.links?.documentation);
	await act(async () => container.querySelector<HTMLButtonElement>("button[aria-label=links]")!.click());
	expect(document.querySelector('[role="dialog"] a[href="https://example.org/status"]')).toBeTruthy();
	expect(document.querySelector('[role="dialog"]')?.textContent).toContain("ISO 27017");
});

it("omits the card footer for empty profiles and hides unavailable shortcuts", () => {
	act(() => root.render(<ProviderCardFooter provider={header} />));
	expect(container.childElementCount).toBe(0);
	act(() => root.render(<ProviderCardFooter provider={{ ...header, links: { website: "https://example.org" } }} />));
	expect(container.querySelectorAll("a")).toHaveLength(1);
	expect(container.querySelector("button")).toBeNull();
});

it("opens evidence directly from the card badge without the resource list", async () => {
	const provider: APIProviderHeader = {
		...header, links: { website: "https://example.org", trainingSource: "https://example.org/training" },
		claims: [{ name: "ISO 27001", kind: "certification", source: "https://example.org/security",
			scope: "Hosted services", evidence: "provider", checked_at: "2026-12-20", expires_at: null }],
	};
	await act(async () => root.render(<ProviderCardFooter provider={provider} />));
	await act(async () => container.querySelector<HTMLButtonElement>("button[title=trust]")!.click());
	const dialog = document.querySelector('[role="dialog"]');
	const viewport = dialog?.querySelector('[data-slot="scroll-area-viewport"]');
	expect(viewport?.querySelector("h2")?.textContent).toBe("trust");
	expect(viewport?.querySelector('a[href="https://example.org/security"]')).toBeTruthy();
	expect(dialog?.textContent).toContain("Hosted services");
	expect(dialog?.textContent).toContain("trainingSource");
	expect(dialog?.textContent).not.toContain("websiteLabel");
});

it("keeps policy-only sources under Links without a generic card badge", async () => {
	await act(async () => root.render(<ProviderCardFooter provider={{ ...header, links: { retentionSource: "https://example.org/retention" } }} />));
	expect(container.querySelector("button[title=trust]")).toBeNull();
	await act(async () => container.querySelector<HTMLButtonElement>("button[aria-label=links]")!.click());
	expect(document.querySelector('[role="dialog"] a')?.getAttribute("href")).toBe("https://example.org/retention");
});

it("shows three flags and exposes all reported countries with the source", async () => {
	const provider = { api_provider_id: "example", reported_datacenters: {
		country_sources: { CA: "https://example.org/canada" }, countries: ["US", "FR", "CA", "JP"], checked_at: "2026-12-22", source: "https://example.org/regions", scope: "Hosted inference", evidence: "provider" as const,
	} };
	await act(async () => root.render(<ProviderLocations provider={provider} />));
	expect(container.querySelectorAll("img")).toHaveLength(3);
	expect(container.textContent).toContain("+1");
	await act(async () => container.querySelector("button")!.click());
	const panel = document.querySelector('[role="dialog"] [data-slot="scroll-area-viewport"]');
	expect(panel?.textContent).toContain("Canada");
	expect(panel?.textContent).toContain("Japan");
	expect(panel?.textContent).not.toContain("Hosted inference");
	const details = panel!.querySelector("a")!;
	expect(details.getAttribute("href")).toBe("/api-providers/example#infrastructure");
	expect(entityLinkFromTarget(details, "/api-providers")).toBeNull();
	await act(async () => root.render(<ProviderInfrastructure provider={provider} />));
	expect(container.querySelector('a[href="https://example.org/canada"]')?.textContent).toBe("Canada");
	expect(container.textContent).toContain("Hosted inference");
	expect(container.textContent).toContain("reportedNote");
});

it("omits empty infrastructure and distinguishes no training from unknown retention", () => {
	act(() => root.render(<ProviderInfrastructure provider={{ prompt_training_policy: "unknown" }} />));
	expect(container.childElementCount).toBe(0);
	act(() => root.render(<ProviderInfrastructure provider={{ prompt_training_policy: "no_train", default_data_regions: ["DE"] }} />));
	expect(container.textContent).toContain("noTraining");
	expect(container.textContent).toContain("Germany");
	expect(container.textContent).not.toContain("unknown");
	expect(container.querySelectorAll("dt")).toHaveLength(2);
});

it("keeps zero days and an explicit retention guarantee visible", () => {
	act(() => root.render(<ProviderInfrastructure provider={{ data_retention_days: 0, zero_data_retention: true }} />));
	expect(container.querySelectorAll("dt")).toHaveLength(2);
	expect(container.textContent).toContain("retentionDays");
	expect(container.textContent).toContain("yes");
});

it("keeps scoped policy evidence out of the directory summary", async () => {
	await act(async () => root.render(<ProviderLocations provider={{ api_provider_id: "example", privacy_evidence: [{
		scope: "Private endpoint only", verification: "third_party", retention: "zero", summary: false,
		source: "https://example.org/private", checked_at: "2026-12-01",
	}] }} />));
	await act(async () => container.querySelector("button")!.click());
	const panel = document.querySelector('[role="dialog"]');
	expect(panel?.textContent).toContain("thirdPartyReported");
	expect(panel?.textContent).not.toContain("Private endpoint only");
	expect(panel?.textContent).not.toContain("zeroRetention");
	expect(panel?.querySelectorAll("a")).toHaveLength(1);
});

it("displays the applicable deployment beside the evidence source", () => {
	act(() => root.render(<ProviderInfrastructure provider={{ privacy_evidence: [{
		scope: "Private endpoint only", verification: "provider", retention: "zero", summary: false,
		source: "https://example.org/private", checked_at: "2026-12-01",
	}] }} />));
	expect(container.textContent).toContain("Private endpoint only");
	expect(container.textContent).toContain("providerDocumented");
	expect(container.querySelector("a")?.href).toBe("https://example.org/private");
});
