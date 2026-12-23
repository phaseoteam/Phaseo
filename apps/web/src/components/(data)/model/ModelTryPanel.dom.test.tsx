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
vi.mock("./ModelTryForm", () => ({ default: () => <div>Decisions form</div> }));

it("switches between Text and Decisions with the Phaseo Select on mobile", async () => {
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
				<ModelTryLayout enabled model={model} modelName="Example" options={[{ mode: "text.generate", model }, { mode: "decisions.make", model }]}>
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
		expect(screen.querySelector("header select")).toBeNull();
		const picker = screen.querySelector<HTMLButtonElement>('header [role="combobox"]')!;
		for (const label of ["Decisions", "Text"]) {
			await act(async () => picker.click());
			const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
			expect(options.map(option => option.textContent)).toEqual(["Text", "Decisions"]);
			const option = options.find(item => item.textContent === label)!;
			await act(async () => {
				option.dispatchEvent(Object.assign(new Event("pointerdown", { bubbles: true }), { pointerType: "touch" }));
				option.click();
			});
			expect(picker.querySelector('[data-slot="select-value"]')?.textContent).toBe(label);
			expect(document.body.textContent?.includes("Decisions form")).toBe(label === "Decisions");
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
