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
vi.mock("./ModelTryForm", () => ({ default: () => <div>Batch form</div> }));

it("switches between Text and Batch without a portalled listbox in the mobile sheet", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	const model = "example/model";
	try {
		await act(async () => root.render(
			<AppIntlProvider locale="en-GB" messages={{ Catalogue: catalogue }}>
				<ModelTryLayout enabled model={model} modelName="Example" options={[{ mode: "text.generate", model }, { mode: "batch", model }]}>
					<ModelTryButton />
				</ModelTryLayout>
			</AppIntlProvider>,
		));
		await act(async () => container.querySelector("button")!.click());
		const picker = document.querySelector<HTMLSelectElement>('[role="dialog"] select')!;
		expect(Array.from(picker.options, option => option.text)).toEqual(["Text", "Batch"]);
		for (const mode of ["batch", "text.generate"]) {
			await act(async () => {
				picker.value = mode;
				picker.dispatchEvent(new Event("change", { bubbles: true }));
			});
			expect(document.body.textContent?.includes("Batch form")).toBe(mode === "batch");
			expect(document.querySelector('[role="listbox"]')).toBeNull();
		}
	} finally {
		await act(async () => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
});
