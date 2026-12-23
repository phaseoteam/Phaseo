/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AppIntlProvider } from "@/i18n/react";
import catalogue from "../../../../messages/en-GB/catalogue.json";
import { ModelTryButton, ModelTryLayout } from "./ModelTryPanel";

vi.mock("@/lib/productAnalytics", () => ({ captureProductEvent: vi.fn() }));
vi.mock("@/utils/supabase/client", () => ({
	createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));
vi.mock("./ModelTryForm", () => ({ default: () => <div>Image form</div> }));

it("switches between Text and image generation without a portalled listbox on the mobile screen", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
	const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
	vi.stubGlobal("visualViewport", viewport);
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	const model = "example/model";
	try {
		await act(async () => root.render(
			<AppIntlProvider locale="en-GB" messages={{ Catalogue: catalogue }}>
				<ModelTryLayout enabled model={model} modelName="Example" options={[{ mode: "text.generate", model }, { mode: "image.generate", model }]}>
					<ModelTryButton />
				</ModelTryLayout>
			</AppIntlProvider>,
		));
		await act(async () => container.querySelector("button")!.click());
		const screen = document.querySelector<HTMLElement>('[role="dialog"]')!;
		expect(screen.hasAttribute("data-model-try-screen")).toBe(true);
		expect(screen.querySelector("header")?.textContent).toContain("Example");
		expect(screen.style.height).toBe("800px");
		viewport.height = 430;
		viewport.offsetTop = 12;
		viewport.dispatchEvent(new Event("resize"));
		expect(screen.style.height).toBe("430px");
		expect(screen.style.top).toBe("12px");
		const picker = document.querySelector<HTMLSelectElement>('[role="dialog"] select')!;
		expect(Array.from(picker.options, option => option.text)).toEqual(["Text", "Generate image"]);
		for (const mode of ["image.generate", "text.generate"]) {
			await act(async () => {
				picker.value = mode;
				picker.dispatchEvent(new Event("change", { bubbles: true }));
			});
			expect(document.body.textContent?.includes("Image form")).toBe(mode === "image.generate");
			expect(document.querySelector('[role="listbox"]')).toBeNull();
		}
		const input = screen.querySelector("textarea")!;
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Saved draft");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => screen.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click());
		expect(container.querySelector("button")?.getAttribute("aria-pressed")).toBe("false");
		await act(async () => container.querySelector("button")!.click());
		expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.value).toBe("Saved draft");
	} finally {
		await act(async () => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
});
