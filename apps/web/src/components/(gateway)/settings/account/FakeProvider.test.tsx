// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { AppIntlProvider } from "@/i18n/react";
import messages from "../../../../../messages/en-GB/settings-ui.json";
import ProviderSettingsContent from "@/features/settings/provider/section/ProviderSettingsContent";

const { live, account, push, locationSearch } = vi.hoisted(() => ({
	locationSearch: vi.fn<() => string>(),
	push: vi.fn<(href: string) => void>(),
	live: vi.fn(() => {
		throw Error("live action");
	}),
	account: { signedIn: true, isAdmin: true, catalogProviders: [] },
}));
vi.mock("nuqs", () => ({ parseAsString: {}, useQueryState: () => ["fake"], useQueryStates: () => [{}] }));
vi.mock("@/components/(gateway)/settings/PrivateSettingsQuery", () => ({
	PrivateSettingsQuery: ({ children }: any) => children(account),
	useInvalidatePrivateSettings: () => live,
}));
vi.mock("@/features/settings/account/providers/actions", () => ({
	rotateProviderCatalogWebhookAction: live,
	providerOptions: live,
	fetchProviderCatalogAction: live,
	fetchProviderCatalogVersionAction: live,
	validateProviderDraft: live,
	updateProviderCatalogAction: live,
	updateProviderRateLimitsAction: live,
	changeProviderExperiment: live,
	publishProviderRates: live,
	scheduleProviderRates: live,
}));
vi.mock("@/i18n/navigation", () => ({ Link: "a", redirect: live, useRouter: () => ({ push }) }));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	useBlocker: vi.fn(),
	useLocation: locationSearch,
}));
vi.mock("@/components/ui/dialog", () => ({
	Dialog: ({ open, children }: any) => (open ? children : null),
	DialogContent: "div",
	DialogDescription: "p",
	DialogTitle: "h2",
	DialogHeader: "header",
	DialogFooter: "footer",
}));
const {
	providerDashboard,
	providerCatalogCopy,
	providerRateLimits,
	providerWebhookCopy,
	identity,
	strings,
	internalMainCopy,
} = messages;
function DemoRoute() {
	const [section, setSection] = useState("hub");
	push.mockImplementation((href) => {
		const url = new URL(href, "https://example.invalid");
		expect(url.searchParams.get("demo")).toBe("fake");
		locationSearch.mockReturnValue(url.search);
		setSection(url.pathname.split("/").at(-1)!);
	});
	return <ProviderSettingsContent section={section} />;
}

async function render(admin: boolean) {
	account.isAdmin = admin;
	locationSearch.mockReturnValue("?demo=fake");
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () =>
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<AppIntlProvider
					locale="en-GB"
					messages={{
						SettingsUI: {
							providerDashboard,
							providerCatalogCopy,
							providerRateLimits,
							providerWebhookCopy,
							identity,
							strings,
							internalMainCopy,
							searchableSelectCopy: messages.searchableSelectCopy,
						},
					}}
				>
					<DemoRoute />
				</AppIntlProvider>
			</QueryClientProvider>,
		),
	);
	const click = async (name: string) => {
		const button = [...container.querySelectorAll("button")].find((el) => el.textContent === name);
		expect(button, name).toBeDefined();
		await act(async () => button!.click());
	};
	return { container, click, root };
}
afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
	expect(live).not.toHaveBeenCalled();
});
it("denies a forged demo URL for a non-admin", async () => {
	const { container, root } = await render(false);
	expect(container.textContent).toBe(providerDashboard.hub.access);
	act(() => root.unmount());
});
it("uses the shared dropdowns for simulated request controls", async () => {
	const { container, root } = await render(true);
	const copy = providerDashboard.hub.requestTest;
	const form = container.querySelector(`section[aria-label="${copy.title}"] form`);
	expect(form).toBeTruthy();
	expect(form!.querySelector("select")).toBeNull();
	const controls = form!.querySelectorAll('[data-slot="select-trigger"] [data-slot="select-value"]');
	expect(Array.from(controls, control => control.textContent)).toEqual([copy.operations.chat_completions, copy.success]);
	act(() => root.unmount());
});
it("opens the selected model from the Hub and skips the add dialog for a saved model", async () => {
	const { container, click, root } = await render(true);
	await click(providerCatalogCopy.addModel);
	expect(push).toHaveBeenLastCalledWith("/settings/provider/models?demo=fake&add=lab%2Fprism");
	const modelInput = () => container.querySelector<HTMLInputElement>('input[placeholder="fake-provider/model"]');
	expect(modelInput()?.value).toBe("lab/prism");
	await act(async () => push("/settings/provider/hub?demo=fake"));
	await act(async () => push("/settings/provider/models?demo=fake&add=lab%2Fatlas"));
	expect(modelInput()).toBeNull();
	act(() => root.unmount());
});
it("allows an admin with no provider to test the hub, pricing, incidents, experiments and catalogue offline", async () => {
	const { container, click, root } = await render(true);
	expect(container.querySelector("a")?.getAttribute("href")).toBe("/settings/provider/hub");
	const headerButtons = [...container.querySelectorAll("header button")].map((button) => button.textContent);
	expect(headerButtons).not.toContain(providerCatalogCopy.models);
	expect(headerButtons).not.toContain(internalMainCopy.integrations);
	await click("-20%");
	await click("Review price change");
	await click("Publish prices");
	expect((container.querySelector("#pricing-simulator input") as HTMLInputElement).value).toBe("1.6");
	await act(async () => push("/settings/provider/review?demo=fake"));
	expect(container.textContent).toContain("https://fake-provider.invalid");
	expect(container.textContent).toContain(identity.reviewStatus.approved);
	expect(container.querySelector("#pricing-simulator")).toBeNull();
	await act(async () => push("/settings/provider/hub?demo=fake"));
	expect((container.querySelector("#pricing-simulator input") as HTMLInputElement).value).toBe("1.6");
	await click("-20%");
	await click("Review price change");
	await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]:not([aria-hidden="true"])')!.click());
	await click("+ 1 h → + 2 h");
	await click("Schedule pricing");
	await click("+ 1 h");
	expect(container.textContent).toContain(providerDashboard.hub.restoring);
	expect(container.textContent).toContain(providerDashboard.hub.scheduleBusy);
	await click(providerDashboard.hub.restoreNow);
	await click(providerDashboard.hub.publish);
	expect((container.querySelector("#pricing-simulator input") as HTMLInputElement).value).toBe("1.6");
	await click("Start test");
	await click("Confirm traffic change");
	await click("Simulate incident");
	expect(container.textContent).toContain(providerDashboard.hub.warning);
	await click("Recover");
	await act(async () => push("/settings/provider/models?demo=fake"));
	await click(providerCatalogCopy.addModel);
	await click("lab/prism");
	await click(providerCatalogCopy.review);
	expect(container.textContent).toContain(providerDashboard.hub.invalidPrice);
	await click(providerCatalogCopy.editor);
	const enter = (field: HTMLInputElement, value: string) =>
		act(() => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
	const prices = container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]');
	enter(prices[0], "2");
	enter(prices[1], "4");
	await click(providerCatalogCopy.review);
	const buttons = [...container.querySelectorAll("button")].filter(
		(b) => b.textContent === providerCatalogCopy.addModel,
	);
	await act(async () => buttons.at(-1)!.click());
	await click(providerCatalogCopy.saveCatalog);
	expect(container.textContent).toContain("lab/prism");
	await click(providerDashboard.hub.validate);
	enter(container.querySelector<HTMLInputElement>('[aria-labelledby="provider-rate-limits-title"] input')!, "500");
	await click(providerRateLimits.save);
	await act(async () => push("/settings/provider/integrations?demo=fake"));
	await click(providerDashboard.refreshNow);
	await click(providerDashboard.webhook);
	await click("Generate secret");
	expect(container.textContent).toContain("example-only-1");
	await click("Reset");
	expect((container.querySelector("#pricing-simulator input") as HTMLInputElement).value).toBe("2");
	act(() => root.unmount());
});
