/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppIntlProvider } from "@/i18n/react";
import catalogue from "../../../../../messages/en-GB/catalogue.json";
import ModelStatusBanner from "./ModelStatusBanner";

vi.mock("@/components/link", () => ({
	default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
		<a href={href} className={className}>{children}</a>
	),
}));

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

function render(byokOnly: boolean) {
	act(() => root.render(
		<AppIntlProvider timeZone="UTC" locale="en-GB" messages={{ Catalogue: catalogue }}>
			<ModelStatusBanner status="Limited Access" byokOnly={byokOnly} />
		</AppIntlProvider>,
	));
}

it("tells approved organisations they can use a BYOK-only model with their own key", () => {
	render(true);
	expect(container.textContent).toContain(catalogue.models.detail.statusBanner.byokOnlyTitle);
	expect(container.querySelector("a")?.getAttribute("href")).toBe("/settings/byok");
	expect(container.textContent).not.toContain(catalogue.models.detail.statusBanner.limitedAccessTitle);
});

it("keeps the plain limited-access banner for models Phaseo cannot route", () => {
	render(false);
	expect(container.textContent).toContain(catalogue.models.detail.statusBanner.limitedAccessTitle);
	expect(container.querySelector("a")).toBeNull();
});
