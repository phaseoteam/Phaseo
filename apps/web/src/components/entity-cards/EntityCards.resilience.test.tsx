/** @vitest-environment jsdom */
// Entity cards are mounted in the root document, so anything they throw would
// reach the root error page and take the whole site down. These tests pin that a
// missing card chunk (a tab opened before a deploy) and a card that throws while
// rendering leave the page alone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const popupBehaviour = vi.hoisted(() => ({ throwOnRender: false }));
vi.mock("./EntityCardPopup", () => ({
	default: () => {
		if (popupBehaviour.throwOnRender) throw new Error("card render failed");
		return <div data-slot="entity-card">card</div>;
	},
}));
vi.mock("./entityCardData", () => ({
	cachedEntityCard: () => undefined,
	loadEntityCard: () => Promise.resolve(null),
}));

import { EntityCardsController, loadPopupSafely, OPEN_DELAY_MS } from "./EntityCards";

describe("loadPopupSafely", () => {
	const Popup = () => null;
	const module = { default: Popup } as unknown as typeof import("./EntityCardPopup");
	const chunkError = () => new TypeError("Failed to fetch dynamically imported module: /assets/EntityCardPopup-old.js");

	it("returns the card UI when the chunk loads", async () => {
		await expect(loadPopupSafely(() => Promise.resolve(module))).resolves.toEqual({ default: Popup });
	});

	it("retries a chunk that fails once", async () => {
		const load = vi.fn().mockRejectedValueOnce(chunkError()).mockResolvedValueOnce(module);
		await expect(loadPopupSafely(load)).resolves.toEqual({ default: Popup });
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("falls back to no card instead of throwing when the chunk is gone", async () => {
		const load = vi.fn().mockRejectedValue(chunkError());
		const result = await loadPopupSafely(load);
		expect(load).toHaveBeenCalledTimes(2);
		expect(result.default).not.toBe(Popup);
		expect(result.default({} as never)).toBeNull();
	});
});

describe("EntityCards error boundary", () => {
	let root: Root;
	let container: HTMLDivElement;

	beforeEach(() => {
		vi.useFakeTimers();
		Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		popupBehaviour.throwOnRender = false;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function hover(target: Element) {
		const event = new MouseEvent("pointerover", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "pointerType", { value: "mouse" });
		act(() => {
			target.dispatchEvent(event);
		});
	}

	it("keeps the page when a card throws while rendering, and tries again on the next hover", async () => {
		popupBehaviour.throwOnRender = true;
		act(() => root.render(
			<>
				<main>
					<a id="first" href="/organisations/acme">Acme</a>
					<a id="second" href="/models/acme/rocket-2">Rocket 2</a>
				</main>
				<EntityCardsController pathname="/rankings" />
			</>,
		));

		hover(container.querySelector("#first")!);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS + 50);
		});
		expect(container.querySelector("main")).not.toBeNull();
		expect(document.querySelector("[data-slot=entity-card]")).toBeNull();

		popupBehaviour.throwOnRender = false;
		hover(container.querySelector("#second")!);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS + 50);
		});
		expect(container.querySelector("main")).not.toBeNull();
		expect(document.querySelector("[data-slot=entity-card]")).not.toBeNull();
	});
});
