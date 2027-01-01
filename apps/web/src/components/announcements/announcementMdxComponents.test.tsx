/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { announcementMdxComponents } from "./announcementMdxComponents";

const { Callout, p: Paragraph } = announcementMdxComponents;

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

it("renders a post's callout as the shared Callout, with its tone and title", () => {
	act(() =>
		root.render(
			<Callout title="Status" tone="warning">
				<Paragraph>Rotate your production keys first.</Paragraph>
				<Paragraph>Then the rest.</Paragraph>
			</Callout>,
		),
	);
	const alert = container.querySelector<HTMLElement>("[data-slot=alert]")!;
	expect(alert.getAttribute("role")).toBe("note");
	expect(alert.className).toContain("my-6");
	expect(alert.className).toContain("bg-amber-50");
	expect(alert.querySelector("[data-slot=alert-title]")?.textContent).toBe("Status");
	expect(alert.querySelectorAll("p")).toHaveLength(2);
	// The post's paragraph spacing is reset inside the callout, so it doesn't add to the callout's own.
	expect(alert.querySelector("[data-slot=alert-description] > div")?.className).toContain("[&_p]:mt-0");
});

it("leaves the title out when a callout has none, and defaults to info", () => {
	act(() => root.render(<Callout>Just a note.</Callout>));
	const alert = container.querySelector<HTMLElement>("[data-slot=alert]")!;
	expect(alert.querySelector("[data-slot=alert-title]")).toBeNull();
	expect(alert.className).toContain("bg-sky-50");
	expect(alert.textContent).toBe("Just a note.");
});
