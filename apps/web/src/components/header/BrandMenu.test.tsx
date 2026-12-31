// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { BrandMenu } from "./BrandMenu";

const assets = vi.hoisted(() => ({
	requested: vi.fn(),
	ready: Promise.withResolvers<void>(),
}));
vi.mock("./BrandMenuAssets", async (importOriginal) => {
	assets.requested();
	await assets.ready.promise;
	return importOriginal<typeof import("./BrandMenuAssets")>();
});
vi.mock("@/components/theme/ThemeProvider", () => ({
	useTheme: () => ({ resolvedTheme: "dark" }),
}));
vi.mock("@/i18n/react", () => ({
	useTranslations: () => (key: string) => key,
}));

it("keeps the home link and opens the brand menu by keyboard and context click", async () => {
	const menu = <BrandMenu><a href="/">Home</a></BrandMenu>;
	expect(renderToStaticMarkup(menu)).toContain('href="/"');
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		unobserve() {}
		disconnect() {}
	});
	try {
		flushSync(() => root.render(menu));
		const link = host.querySelector("a")!;
		link.focus();
		expect(document.querySelector('[role="menu"]')).toBeNull();
		expect(assets.requested).not.toHaveBeenCalled();
		link.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
		await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeTruthy());
		await vi.waitFor(() => expect(assets.requested).toHaveBeenCalledOnce());
		const popup = document.querySelector('[role="menu"]')!;
		await vi.waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
		const light = popup.querySelector<HTMLButtonElement>('[aria-label="useLightLogo"]')!;
		light.focus();
		light.click();
		assets.ready.resolve();
		await vi.waitFor(() => expect(popup.querySelector('img[src="/logo_light.svg"]')).toBeTruthy());
		expect(document.activeElement).toBe(light);
		document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		await vi.waitFor(() => expect(document.activeElement).toBe(link));
		link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
		await vi.waitFor(() => expect(document.querySelector('img[src="/wordmark_dark.svg"]')).toBeTruthy());
	} finally {
		root.unmount();
		host.remove();
		vi.unstubAllGlobals();
	}
});
