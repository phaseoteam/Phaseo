// @vitest-environment jsdom
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HomeOpenSourceSection from "./HomeOpenSourceSection";

const highlight = vi.hoisted(() => vi.fn(async () => []));
vi.mock("@/components/(data)/model/quickstart/shiki", () => ({ codeToTokensBoth: highlight }));
vi.mock("@/i18n/react", () => ({
	useLocale: () => "en-GB",
	useTranslations: () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock("@/components/navigation/IntentLink", () => ({ IntentLink: "a" }));
vi.mock("@/components/Logo", () => ({ Logo: () => null }));
vi.mock("@/components/image", () => ({ default: () => null }));

let root: Root;
beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	highlight.mockClear();
});
afterEach(() => {
	act(() => root.unmount());
	vi.unstubAllGlobals();
});

it("keeps the server snippet interactive and highlights the latest selection on approach", async () => {
	const container = document.createElement("div");
	const disconnect = vi.fn();
	let notify!: (entries: { isIntersecting: boolean }[]) => void;
	vi.stubGlobal("IntersectionObserver", class {
		constructor(callback: typeof notify) { notify = callback; }
		observe() {}
		disconnect = disconnect;
	});
	container.innerHTML = renderToString(<HomeOpenSourceSection />);
	expect(container.querySelector("code")?.textContent).toContain("curl https://api.phaseo.app");
	await act(async () => { root = hydrateRoot(container, <HomeOpenSourceSection />); });
	const typescript = Array.from(container.querySelectorAll("button")).find(button => button.textContent === "TypeScript");
	await act(async () => {
		notify([{ isIntersecting: false }]);
		typescript!.click();
	});
	expect(container.querySelector("code")?.textContent).toContain("await fetch");
	expect(highlight).not.toHaveBeenCalled();
	await act(async () => {
		notify([{ isIntersecting: true }]);
	});
	await vi.waitFor(() => expect(highlight).toHaveBeenCalledWith(expect.stringContaining("await fetch"), "ts"));
	expect(disconnect).toHaveBeenCalled();
});

it("highlights immediately without IntersectionObserver", async () => {
	vi.stubGlobal("IntersectionObserver", undefined);
	root = createRoot(document.createElement("div"));
	await act(async () => root.render(<HomeOpenSourceSection variant="beta" />));
	await vi.waitFor(() => expect(highlight).toHaveBeenCalledWith(expect.stringContaining("curl "), "bash"));
});
