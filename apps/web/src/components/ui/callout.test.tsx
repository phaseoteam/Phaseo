/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Callout } from "@/components/ui/callout";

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

function render(node: ReactNode) {
	act(() => root.render(node));
	return container.querySelector<HTMLElement>("[data-slot=alert]")!;
}

it("renders the title and the message, as a note by default", () => {
	const alert = render(<Callout title="Heads up">Something to know.</Callout>);
	expect(alert.getAttribute("role")).toBe("note");
	expect(alert.querySelector("[data-slot=alert-title]")?.textContent).toBe("Heads up");
	expect(alert.querySelector("[data-slot=alert-description]")?.textContent).toBe("Something to know.");
	expect(alert.querySelector("[data-slot=alert-action]")).toBeNull();
});

it("uses the role it is given", () => {
	expect(render(<Callout tone="critical" role="alert">Failed.</Callout>).getAttribute("role")).toBe("alert");
	expect(render(<Callout tone="success" role="status">Saved.</Callout>).getAttribute("role")).toBe("status");
});

it("renders the action in the alert's action slot", () => {
	const alert = render(
		<Callout tone="warning" title="Unsaved" action={<button type="button">Save</button>}>
			You have changes.
		</Callout>,
	);
	const action = alert.querySelector("[data-slot=alert-action]");
	expect(action?.querySelector("button")?.textContent).toBe("Save");
	// The slot is a grid cell, not the alert's absolutely placed corner.
	expect(action?.className).toContain("static");
	expect(action?.className).not.toContain("absolute");
	expect(alert.className).not.toContain("pr-18");
});

it("leaves the box unchanged without an action", () => {
	const alert = render(<Callout title="Heads up">Something to know.</Callout>);
	expect(alert.className).not.toContain("grid-cols-[auto_1fr_auto]");
});
