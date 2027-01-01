import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { boundedValue, keyPress, selectScript, snapshotScript, targetScript, waitScript } from "./browserAgent";
import { overlayControllerScript, overlayCursorScript, overlayZoomScript } from "./browserOverlay";

type FakeElement = { tagName: string; type?: string; id?: string; value?: string; checked?: boolean; disabled?: boolean; isContentEditable?: boolean; innerText?: string; attributes?: Record<string, string>; parentElement?: FakeElement | null; nodeType: 1; rect?: { left: number; top: number; width: number; height: number }; shadowRoot?: FakeRoot; contentDocument?: FakeRoot };
/** A document or shadow root: selectors map to fixed elements; "*" lists every element (so hosts and frames are found). */
type FakeRoot = { nodeType: 9 | 11; querySelectorAll: (selector: string) => FakeElement[]; documentElement?: unknown; body?: { innerText: string }; host?: FakeElement; defaultView?: { frameElement: FakeElement | null; parent?: unknown } };
function root(matches: Record<string, FakeElement[]>, all: FakeElement[] = [], text = "", kind: { host?: FakeElement; frame?: FakeElement } = {}): FakeRoot {
	const node: FakeRoot = kind.host ? { nodeType: 11, host: kind.host, querySelectorAll: () => [] } : { nodeType: 9, documentElement: { tagName: "HTML", nodeType: 1 }, body: { innerText: text }, defaultView: { frameElement: kind.frame ?? null }, querySelectorAll: () => [] };
	const everything = [...new Set([...Object.values(matches).flat(), ...all])];
	for (const element of everything) Object.assign(element, {
		getAttribute: (name: string) => element.attributes?.[name] ?? null, scrollIntoView: () => undefined, focus: () => undefined, getRootNode: () => node,
		getBoundingClientRect: () => element.rect ?? { left: 10, top: 20, width: 100, height: 40 }, parentElement: element.parentElement ?? null, labels: [], clientLeft: 0, clientTop: 0,
	});
	// Shadow content belongs to its host's document, as in a browser.
	for (const element of everything) Object.defineProperty(element, "ownerDocument", { configurable: true, get: () => kind.host ? (kind.host as { ownerDocument?: unknown }).ownerDocument : node });
	node.querySelectorAll = (selector: string) => { if (selector === "!!") throw new SyntaxError("bad"); if (selector === "*") return everything; if (selector.startsWith("a[href],button")) return all; return matches[selector] ?? []; };
	return node;
}
/** Just enough DOM to run the agent's page scripts. */
function page(matches: Record<string, FakeElement[]>, all: FakeElement[] = [], text = "") {
	const document = root(matches, all, text);
	return { document, location: { href: "https://example.test/" }, URL, CSS: { escape: (value: string) => value }, getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }), requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0), setTimeout, getSelection: () => undefined };
}
const run = (code: string, context: object) => runInNewContext(code, context) as unknown;

describe("agent page scripts", () => {
	it("finds the one element a selector matches and returns its centre", async () => {
		const input: FakeElement = { tagName: "INPUT", type: "text", nodeType: 1, rect: { left: 10, top: 20, width: 100, height: 40 } };
		expect(await run(targetScript("#q"), page({ "#q": [input] }))).toEqual({ x: 60, y: 40, editable: true });
		const button: FakeElement = { tagName: "BUTTON", nodeType: 1 };
		expect(await run(targetScript("button"), page({ button: [button] }))).toMatchObject({ editable: false });
	});
	it("explains a selector that matches nothing, several elements, or is not CSS", async () => {
		expect(await run(targetScript("#missing"), page({}))).toMatchObject({ error: expect.stringContaining("No element matches") });
		const item = (): FakeElement => ({ tagName: "LI", nodeType: 1 });
		expect(await run(targetScript("li"), page({ li: [item(), item()] }))).toMatchObject({ error: expect.stringContaining("2 elements match") });
		expect(await run(targetScript("!!"), page({}))).toMatchObject({ error: "That selector is not valid CSS." });
		expect(await run(targetScript("#off"), page({ "#off": [{ tagName: "DIV", nodeType: 1, rect: { left: 0, top: 0, width: 0, height: 0 } }] }))).toMatchObject({ error: "That element is not visible." });
		expect(await run(targetScript("#x"), page({ "#x": [{ tagName: "BUTTON", nodeType: 1, disabled: true }] }))).toMatchObject({ error: "That element is disabled." });
	});
	it("keeps selectors from an agent as data, never code", async () => {
		const hostile = "\"); globalThis.hacked = true; (\"";
		const context = { ...page({}), hacked: false };
		await run(targetScript(hostile), context);
		expect(context.hacked).toBe(false);
		expect(targetScript(hostile)).toContain(JSON.stringify(hostile));
	});
	it("reads text and elements, never password values", () => {
		const password: FakeElement = { tagName: "INPUT", type: "password", value: "hunter2", id: "pw", nodeType: 1, attributes: { "aria-label": "Password" } };
		const email: FakeElement = { tagName: "INPUT", type: "email", value: "a@b.test", id: "email", nodeType: 1, attributes: { placeholder: "Email" } };
		const link: FakeElement = { tagName: "A", innerText: "  Docs\n home ", id: "docs", nodeType: 1 };
		const result = run(snapshotScript(12, 300), page({ "#pw": [password], "#email": [email], "#docs": [link] }, [password, email, link], "Welcome back\n\n\n\nSign in please")) as { text: string; truncated: boolean; elements: unknown[] };
		expect(result.text).toBe("Welcome back");
		expect(result.truncated).toBe(true);
		expect(result.elements).toEqual([
			{ selector: "#pw", role: "textbox", name: "Password", tag: "input" },
			{ selector: "#email", role: "textbox", name: "Email", tag: "input", value: "a@b.test" },
			{ selector: "#docs", role: "link", name: "Docs home", tag: "a" },
		]);
		expect(JSON.stringify(result)).not.toContain("hunter2");
	});
	it("chooses native select options by value or label and reports a custom dropdown", () => {
		const events: string[] = [];
		const options = [{ value: "r", label: "Red", selected: true }, { value: "g", label: "Green", selected: false }];
		const select = { tagName: "SELECT", nodeType: 1 as const, multiple: false, options, dispatchEvent: (event: { type: string }) => events.push(event.type) };
		const context = { ...page({ "#colour": [select as unknown as FakeElement], "#fake": [{ tagName: "DIV", nodeType: 1 }] }), Event: class { constructor(readonly type: string) {} } };
		expect(run(selectScript("#colour", ["Green"]), context)).toEqual({ selected: ["g"] });
		expect(options.map(option => option.selected)).toEqual([false, true]);
		expect(events).toEqual(["input", "change"]);
		expect(run(selectScript("#colour", ["r", "g"]), context)).toEqual({ error: "This <select> takes exactly one value." });
		expect(run(selectScript("#colour", ["Blue"]), context)).toMatchObject({ error: expect.stringContaining("No option") });
		expect(run(selectScript("#fake", ["x"]), context)).toMatchObject({ error: expect.stringContaining("not a native <select>") });
	});
	it("reaches into open shadow roots and same-origin frames, and names cross-origin frames", async () => {
		// <checkout-form> with a shadow root holding the email field; a same-origin frame holding a Pay button; a cross-origin card frame.
		const host: FakeElement = { tagName: "CHECKOUT-FORM", id: "checkout", nodeType: 1 };
		const email: FakeElement = { tagName: "INPUT", type: "email", id: "email", nodeType: 1, attributes: { "aria-label": "Email" }, rect: { left: 5, top: 5, width: 50, height: 10 } };
		host.shadowRoot = root({ "#email": [email] }, [email], "", { host });
		const frame: FakeElement = { tagName: "IFRAME", id: "pay", nodeType: 1, rect: { left: 100, top: 200, width: 300, height: 100 } };
		const pay: FakeElement = { tagName: "BUTTON", id: "go", innerText: "Pay", nodeType: 1, rect: { left: 10, top: 10, width: 40, height: 20 } };
		const frameDocument = root({ "#go": [pay] }, [pay], "Pay now", { frame });
		frame.contentDocument = frameDocument;
		(frameDocument.defaultView as { parent?: unknown }).parent = { frameElement: null };
		const card = { tagName: "IFRAME", id: "card", nodeType: 1, src: "https://js.stripe.test/card" } as FakeElement & { src: string };
		const context = page({ "#checkout": [host], "#pay": [frame], "#card": [card] }, [], "Checkout");
		const main = context.document;
		const base = main.querySelectorAll;
		main.querySelectorAll = (selector: string) => selector === "*" ? [host, frame, card] : selector === "iframe, frame" ? [frame, card] : base(selector);
		const result = run(snapshotScript(2000, 300), context) as { text: string; elements: { selector: string; name: string }[] };
		expect(result.elements).toEqual(expect.arrayContaining([expect.objectContaining({ selector: "#checkout >>> #email", name: "Email" }), expect.objectContaining({ selector: "#pay >>> #go", name: "Pay" })]));
		expect(result.text).toContain("[Frame]\nPay now");
		expect(result.text).toContain("Embedded page from js.stripe.test");
		// A frame's element is clicked at its centre in the tab: the frame's offset plus the element's own.
		expect(await run(targetScript("#pay >>> #go"), context)).toEqual({ x: 130, y: 220, editable: false });
		expect(await run(targetScript("#checkout >>> #email"), context)).toEqual({ x: 30, y: 10, editable: true });
		expect(await run(targetScript("#checkout >>> #missing"), context)).toMatchObject({ error: expect.stringContaining("No element matches") });
		expect(await run(targetScript("#card >>> button"), context)).toMatchObject({ error: expect.stringContaining("Nothing to look inside") });
	});
	it("reports which wait condition is still missing", () => {
		const spinner: FakeElement = { tagName: "DIV", nodeType: 1 };
		expect(run(waitScript(".spinner", "hidden", undefined), page({ ".spinner": [spinner] }))).toEqual({ selector: false });
		expect(run(waitScript(".spinner", "hidden", undefined), page({}))).toEqual({ done: true });
		expect(run(waitScript(undefined, "visible", "Saved"), page({}, [], "Saving"))).toEqual({ text: false });
		expect(run(waitScript(".spinner", "visible", "Saved"), page({ ".spinner": [spinner] }, [], "All Saved"))).toEqual({ done: true });
	});
	it("builds key presses with text only when they type", () => {
		expect(keyPress("a")).toEqual([{ type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 0, text: "a", unmodifiedText: "a" }, { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 0 }]);
		expect(keyPress("a", ["Control"])[0]).toEqual({ type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
		expect(keyPress("Enter")[0]).toMatchObject({ type: "keyDown", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
		expect(keyPress("ArrowDown", ["Shift"])[0]).toMatchObject({ type: "rawKeyDown", windowsVirtualKeyCode: 40, modifiers: 8 });
		expect(keyPress("F5")[0]).toMatchObject({ key: "F5", windowsVirtualKeyCode: 116 });
	});
	it("returns page values whole up to the limit, then as cut JSON text", () => {
		expect(boundedValue(undefined, 10)).toEqual({ value: null });
		expect(boundedValue({ a: 1 }, 10)).toEqual({ value: { a: 1 } });
		expect(boundedValue("x".repeat(20), 10)).toEqual({ value: "\"xxxxxxxxx", truncated: true });
		expect(boundedValue("€€€€", 6).value).toBe("\"€");
	});
	it("builds overlay calls from numbers and quoted names only", () => {
		expect(overlayCursorScript(Number.NaN, 4, "click", 2)).toMatch(/\.cursor\(0, 4, "click", 2\)$/);
		expect(overlayZoomScript(1.25)).toMatch(/\.zoom\(1\.25\)$/);
		const hostile = "human\"); x(\"";
		expect(overlayControllerScript(hostile)).toBe(`window.__phaseoOverlay?.controller(${JSON.stringify(hostile)})`);
	});
});
