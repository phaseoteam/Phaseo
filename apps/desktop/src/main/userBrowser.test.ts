import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { userBrowserApproval, userBrowserSite, validateUserBrowserRun } from "../shared/userBrowser";
import { defaultYourBrowserPreferences, type YourBrowserPreferences } from "../shared/yourBrowser";
import { UserBrowser } from "./userBrowser";

type Call = { op: string; fields: Record<string, unknown> };
/** A connected browser as the extension behaves: its tabs, and page scripts answered by what they look like. */
type FakeElement = { selector: string; role: string; name: string; tag: string; value?: string; chrome?: boolean };
function fakeBrowser(options: { visible?: boolean; elements?: FakeElement[]; text?: string; fileAccess?: boolean; clickBlocks?: boolean; textTarget?: { selector: string; name: string } } = {}) {
	const calls: Call[] = [];
	const tabs = new Map<number, { id: number; title: string; url: string; active: boolean; lent: boolean; chat?: string }>();
	let next = 1;
	const connection = {
		name: "chrome", browser: "chrome",
		request: async (op: string, fields: Record<string, unknown> = {}) => {
			calls.push({ op, fields });
			const tab = tabs.get(Number(fields.tabId));
			switch (op) {
				case "tabs": return [...tabs.values()];
				case "open": { const id = next++; tabs.set(id, { id, title: "", url: String(fields.url), active: false, lent: false, chat: String(fields.chat) }); return { id, lent: false, chat: fields.chat }; }
				case "claim": if (tab) tab.chat = String(fields.chat); return true;
				case "close": if (tab?.lent) return { returned: true }; tabs.delete(Number(fields.tabId)); return { closed: true };
				case "cdp": {
					const method = String(fields.method), params = (fields.params ?? {}) as Record<string, unknown>;
					if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame" } } };
					if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
					if (method === "Runtime.evaluate" && params.contextId) {
						const script = String(params.expression);
						if (script === "document.readyState") return { result: { value: "complete" } };
						if (script === "document.visibilityState") return { result: { value: options.visible ? "visible" : "hidden" } };
						if (script.includes("location.href, title")) return { result: { value: { url: tab?.url ?? "", title: "Page" } } };
						if (script.includes("const roles")) return { result: { value: { url: tab?.url ?? "", page: { text: options.text ?? "Hello", truncated: false, elements: options.elements ?? [{ selector: "#save", role: "button", name: "Save", tag: "button" }, { selector: "input#q", role: "textbox", name: "Search", tag: "input", value: "x" }] } } } };
						// A click that opens a dialog: the page stops until it's answered.
						if (options.clickBlocks && script.includes('__pointer(found.element, "click")')) return new Promise(() => undefined);
						// The text search for a name no listed element has.
						if (script.includes("const __textTarget = true")) return { result: { value: options.textTarget ?? { count: 0 } } };
						if (params.returnByValue === false) return { result: { objectId: "file-input-1" } };
						if (script.includes("scrollIntoView")) return { result: { value: { x: 5, y: 6, editable: true } } };
						return { result: { value: "" } };
					}
					if (method === "Runtime.evaluate") return { result: { value: 42 } };
					if (method === "DOM.setFileInputFiles" && !options.fileAccess) throw new Error("Not allowed");
					if (method === "Page.navigate" && tab) tab.url = String(params.url);
					return {};
				}
				default: return true;
			}
		},
	};
	const bridge = { connected: () => [connection], connection: (name?: string) => { if (name && name !== "chrome") throw new Error(`${name} is not connected`); return connection; } };
	return { connection, bridge, calls, tabs };
}
function setup(options: { visible?: boolean; preferences?: Partial<YourBrowserPreferences>; elements?: FakeElement[]; text?: string; fileAccess?: boolean; clickBlocks?: boolean; textTarget?: { selector: string; name: string } } = {}) {
	const browser = fakeBrowser(options);
	let now = 1_000_000;
	const preferences = { ...defaultYourBrowserPreferences, ...options.preferences };
	const user = new UserBrowser({ bridge: browser.bridge as never, preferences: () => preferences, chatTitle: () => "Fix the login bug", now: () => now });
	return { ...browser, user, advance: (ms: number) => { now += ms; } };
}
const cdpCalls = (calls: Call[], method: string) => calls.filter(call => call.op === "cdp" && call.fields.method === method).map(call => call.fields.params as Record<string, unknown>);

const form = [
	{ selector: "#email", role: "textbox", name: "Email", tag: "input" },
	{ selector: "#message", role: "textbox", name: "Message", tag: "textarea" },
	{ selector: "#plan", role: "combobox", name: "Plan", tag: "select" },
	{ selector: "#send", role: "button", name: "Send", tag: "button" },
	{ selector: "#send-later", role: "button", name: "Send later", tag: "button" },
	{ selector: "#help", role: "link", name: "Send", tag: "a" },
];

describe("UserBrowser", () => {
	it("runs several steps in one call, naming elements as a snapshot does", async () => {
		const { user, calls } = setup({ elements: form });
		const tools = user.forChat("chat");
		const result = await tools.run(validateUserBrowserRun({ steps: [
			{ action: "open", url: "https://shop.test/contact" },
			{ action: "type", name: "email", text: "a@b.test" },
			{ action: "type", name: "Message", text: "Hello" },
			{ action: "select", name: "Plan", values: ["Pro"] },
			{ action: "click", name: "Send", role: "button" },
		] }));
		expect(result).toMatchObject({ tabId: "chrome:1", completed: 5, snapshot: { elements: expect.any(Array) } });
		expect(result.steps.map(step => step.ok && "ref" in step ? step.ref : step.action)).toEqual(["open", "e1", "e2", "e3", "e4"]);
		const scripts = cdpCalls(calls, "Runtime.evaluate").map(params => String(params.expression));
		expect(scripts.some(script => script.includes('"#send"') && script.includes('__pointer(found.element, "click")'))).toBe(true);
		// The toolbar trail names each action, never the text typed.
		expect(calls.filter(call => call.op === "activity" && call.fields.label).map(call => call.fields.label)).toEqual(["opening shop.test", "typing into “Email”", "typing into “Message”", "choosing “Pro” in “Plan”", "clicking “Send”"]);
	});

	const terms = Array.from({ length: 8 }, (_, i) => `\nTerms of travel, part ${i + 1}: bookings can be changed until the day before.`).join("");
	it("answers a run with only what changed on a page the agent has seen, and keeps refs while elements stay", async () => {
		const page: { elements: FakeElement[]; text: string } = { elements: [{ selector: "#city", role: "combobox", name: "Choose a city", tag: "div" }, { selector: "#n", role: "textbox", name: "Travellers", tag: "input", value: "1" }, { selector: "#book", role: "button", name: "Book", tag: "button" }], text: `Book a trip\nChoose a city\nTravellers\nBook${terms}` };
		const { user } = setup(page);
		const tools = user.forChat("chat");
		const first = await tools.run(validateUserBrowserRun({ steps: [{ action: "open", url: "https://trips.test/book" }] }));
		expect(first.snapshot).toEqual({ text: page.text, truncated: false, elements: ['e1 combobox "Choose a city"', 'e2 textbox "Travellers" = "1"', 'e3 button "Book"'] });
		expect(first.steps).toEqual([{ action: "open", ok: true, url: "https://trips.test/book" }]);
		// The dropdown opens: its options are new, the rest keep their refs.
		page.elements.splice(1, 0, { selector: "#o1", role: "option", name: "Lisbon", tag: "li" }, { selector: "#o2", role: "option", name: "Oslo", tag: "li" });
		page.text = `Book a trip\nChoose a city\nLisbon\nOslo\nTravellers\nBook${terms}`;
		const opened = await tools.run(validateUserBrowserRun({ steps: [{ action: "click", ref: "e1" }] }));
		expect(opened).toMatchObject({ changes: { added: ["Lisbon", "Oslo"], elements: ['e4 option "Lisbon"', 'e5 option "Oslo"'] } });
		expect(opened.snapshot).toBeUndefined();
		expect(opened.steps).toEqual([{ action: "click", ok: true, ref: "e1" }]);
		// Choosing one closes the list and names the city; the travellers field keeps e2.
		page.elements = [{ selector: "#city", role: "combobox", name: "Lisbon", tag: "div" }, { selector: "#n", role: "textbox", name: "Travellers", tag: "input", value: "3" }, { selector: "#book", role: "button", name: "Book", tag: "button" }];
		page.text = `Book a trip\nLisbon\nTravellers\nBook\nBooked. Reference BK-1.${terms}`;
		const booked = await tools.run(validateUserBrowserRun({ steps: [{ action: "click", ref: "e4" }, { action: "type", ref: "e2", text: "3", clear: true }, { action: "click", name: "Book" }] }));
		expect(booked.changes).toEqual({ added: ["Booked. Reference BK-1."], removed: ["Choose a city", "Oslo"], elements: ['e1 combobox "Lisbon"', 'e2 textbox "Travellers" = "3"'], gone: ["e4", "e5"] });
		// Nothing moved: a failed step costs no page.
		const failed = await tools.run(validateUserBrowserRun({ steps: [{ action: "click", name: "Pay" }] }));
		expect(failed).toMatchObject({ completed: 0, unchanged: true });
		// Asking for a snapshot always gives the whole page.
		expect((await tools.snapshot({ maxCharacters: 1000 })).elements).toEqual(['e1 combobox "Lisbon"', 'e2 textbox "Travellers" = "3"', 'e3 button "Book"']);
		// Another page of the same site: what it shares with the last page is left out, and those elements keep their refs.
		page.elements = [...page.elements, { selector: "#print", role: "button", name: "Print ticket", tag: "button" }];
		page.text = `Book a trip\nYour trip is booked${terms}`;
		await tools.open({ url: "https://trips.test/done", timeoutMs: 0 });
		const done = await tools.run(validateUserBrowserRun({ steps: [{ action: "scroll", deltaY: 100 }] }));
		expect(done.snapshot).toEqual({ text: "Book a trip\nYour trip is booked\n[8 lines as on the last page]", truncated: false, elements: ['e6 button "Print ticket"'], kept: 3 });
		// Another site: the whole page, refs from e1.
		await tools.open({ url: "https://maps.test/", timeoutMs: 0 });
		const other = await tools.run(validateUserBrowserRun({ steps: [{ action: "scroll", deltaY: 100 }] }));
		expect(other.snapshot).toMatchObject({ text: page.text, elements: ['e1 combobox "Lisbon"', 'e2 textbox "Travellers" = "3"', 'e3 button "Book"', 'e4 button "Print ticket"'] });
		expect(other.snapshot?.kept).toBeUndefined();
	});

	it("masks secrets in the page address it reports", async () => {
		const { user } = setup({ elements: form });
		const page = await user.forChat("chat").open({ url: "https://shop.test/callback?token=abc123&q=shoes", timeoutMs: 0 });
		expect(page.url).toBe("https://shop.test/callback?token=redacted&q=shoes");
	});

	it("stops a run at the first step that fails and says why", async () => {
		const { user } = setup({ elements: form });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://shop.test/", timeoutMs: 0 });
		const result = await tools.run(validateUserBrowserRun({ steps: [{ action: "click", name: "Send" }, { action: "type", name: "Email", text: "x" }], snapshot: false }));
		expect(result.completed).toBe(0);
		expect(result.steps).toEqual([{ action: "click", ok: false, error: expect.stringMatching(/2 elements are named “Send”: e4 \(button “Send”\), e6 \(link “Send”\)\. Pass role/) }]);
		expect(result.snapshot).toBeUndefined();
		const missing = await tools.run(validateUserBrowserRun({ steps: [{ action: "click", name: "Checkout" }] }));
		expect(missing.steps[0]).toMatchObject({ ok: false, error: expect.stringContaining("No element is named “Checkout”") });
	});

	it("keeps a run to the sites it was approved for", async () => {
		const { user } = setup({ elements: form });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://shop.test/", timeoutMs: 0 });
		expect(await tools.sites("user_browser_run", { steps: [{ action: "click", name: "Send" }] })).toEqual(["shop.test"]);
		expect(await tools.sites("user_browser_run", { steps: [{ action: "open", url: "https://www.Bank.test/x" }, { action: "click", name: "Send" }] })).toEqual(["bank.test"]);
		expect(await tools.sites("user_browser_run", { steps: [{ action: "click", name: "Send" }, { action: "open", url: "https://bank.test/" }] })).toEqual(["shop.test", "bank.test"]);
		expect(await tools.sites("user_browser_click", { ref: "e1" })).toEqual(["shop.test"]);
		expect(await tools.sites("user_browser_open", { url: "http://localhost:3000/" })).toEqual(["localhost:3000"]);
		// A click that lands on another site stops the steps after it.
		const result = await tools.run(validateUserBrowserRun({ steps: [{ action: "click", name: "Send", role: "button" }, { action: "click", name: "Send", role: "button" }] }));
		expect(result.completed).toBe(2);
		const user2 = setup({ elements: form });
		const second = user2.user.forChat("chat");
		await second.open({ url: "https://shop.test/", timeoutMs: 0 });
		const steps = validateUserBrowserRun({ steps: [{ action: "type", name: "Email", text: "x" }, { action: "click", name: "Send", role: "button" }] });
		const navigate = second.type;
		second.type = async request => { const page = await navigate(request); user2.tabs.get(1)!.url = "https://evil.test/"; return page; };
		const stopped = await second.run(steps);
		expect(stopped.steps).toEqual([{ action: "type", ok: true, ref: "e1" }, { action: "click", ok: false, error: expect.stringContaining("now on evil.test, which this run was not approved for") }]);
	});

	it("offers allow on this site, and honours it for later actions there", async () => {
		const { user } = setup({ elements: form });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://shop.test/", timeoutMs: 0 });
		const rules = new Set<string>();
		const first = await userBrowserApproval(tools, "user_browser_click", { ref: "e1" }, rule => rules.has(rule));
		expect(first).toEqual({ always: { label: "Allow actions on shop.test in your browser for the rest of this chat", rule: "user_browser_site:shop.test" } });
		rules.add(first.always!.rule);
		expect(await userBrowserApproval(tools, "user_browser_type", { ref: "e1", text: "x" }, rule => rules.has(rule))).toEqual({ approve: true });
		expect(await userBrowserApproval(tools, "user_browser_open", { url: "https://shop.test/cart" }, rule => rules.has(rule))).toEqual({ approve: true });
		// Another site, scripts and uploads still ask; reading never asked.
		expect(await userBrowserApproval(tools, "user_browser_open", { url: "https://bank.test/" }, rule => rules.has(rule))).toMatchObject({ always: { rule: "user_browser_site:bank.test" } });
		expect(await userBrowserApproval(tools, "user_browser_evaluate", { expression: "1" }, rule => rules.has(rule))).toEqual({});
		expect(await userBrowserApproval(tools, "user_browser_upload", { paths: ["C:/x"] }, rule => rules.has(rule))).toEqual({});
		// A run over two sites gets no lasting choice.
		expect(await userBrowserApproval(tools, "user_browser_run", { steps: [{ action: "click", name: "Send" }, { action: "open", url: "https://bank.test/" }] }, () => false)).toEqual({});
		expect(userBrowserSite("https://www.github.com/x")).toBe("github.com");
	});

	it("doesn't ask about a call to a site the person doesn't allow, and refuses it whole", async () => {
		const { user, calls } = setup({ elements: form, preferences: { allowedSites: ["shop.test"] } });
		const tools = user.forChat("chat");
		expect(await userBrowserApproval(tools, "user_browser_open", { url: "https://bank.test/" }, () => false)).toEqual({ approve: true });
		expect(await userBrowserApproval(tools, "user_browser_open", { url: "https://shop.test/" }, () => false)).toMatchObject({ always: { rule: "user_browser_site:shop.test" } });
		await tools.open({ url: "https://shop.test/", timeoutMs: 0 });
		const steps = { steps: [{ action: "click", name: "Send", role: "button" }, { action: "open", url: "https://bank.test/" }] };
		expect(await userBrowserApproval(tools, "user_browser_run", steps, () => false)).toEqual({ approve: true });
		const before = calls.length;
		await expect(tools.run(validateUserBrowserRun(steps))).rejects.toThrow("not on an allowed site");
		// Not even the click before it ran.
		expect(calls.slice(before).some(call => call.op === "cdp")).toBe(false);
		expect(userBrowserSite("file:///etc/passwd")).toBeUndefined();
	});

	it("attaches files through DevTools, or as bytes when the extension can't read files", async () => {
		const folder = mkdtempSync(path.join(tmpdir(), "phaseo-upload-")), file = path.join(folder, "receipt.pdf");
		writeFileSync(file, "%PDF-1.4 receipt");
		const direct = setup({ fileAccess: true, elements: form });
		await direct.user.forChat("chat").open({ url: "https://shop.test/", timeoutMs: 0 });
		expect(await direct.user.forChat("chat").upload({ selector: "input[type=file]", paths: [file], timeoutMs: 0 })).toMatchObject({ files: ["receipt.pdf"] });
		expect(cdpCalls(direct.calls, "DOM.setFileInputFiles")).toEqual([{ objectId: "file-input-1", files: [file] }]);

		const fallback = setup({ elements: form });
		await fallback.user.forChat("chat").open({ url: "https://shop.test/", timeoutMs: 0 });
		await fallback.user.forChat("chat").upload({ selector: "input[type=file]", paths: [file], timeoutMs: 0 });
		const script = cdpCalls(fallback.calls, "Runtime.evaluate").map(params => String(params.expression)).find(text => text.includes("new DataTransfer()") && text.includes("receipt.pdf"))!;
		expect(script).toContain(Buffer.from("%PDF-1.4 receipt").toString("base64"));
		expect(script).toContain('"application/pdf"');
		await expect(fallback.user.forChat("chat").upload({ selector: "input[type=file]", paths: ["relative.txt"], timeoutMs: 0 })).rejects.toThrow("not an absolute path");
		await expect(fallback.user.forChat("chat").upload({ selector: "input[type=file]", paths: [folder], timeoutMs: 0 })).rejects.toThrow("is not a file");
	});

	it("drags with the mouse in a visible tab and with drag events in the background", async () => {
		const visible = setup({ visible: true, elements: form });
		const tools = visible.user.forChat("chat");
		await tools.open({ url: "https://board.test/", timeoutMs: 0 });
		await tools.snapshot({ maxCharacters: 100 });
		await tools.act({ action: "drag", ref: "e1", targetRef: "e4", timeoutMs: 0 });
		const moves = cdpCalls(visible.calls, "Input.dispatchMouseEvent").map(params => params.type);
		expect(moves[0]).toBe("mouseMoved"); expect(moves[1]).toBe("mousePressed"); expect(moves.at(-1)).toBe("mouseReleased");
		// A tab the person sees shows what the agent does: a strip and a ring, ignored by the pointer.
		const marks = cdpCalls(visible.calls, "Runtime.evaluate").map(params => String(params.expression)).filter(text => text.includes("phaseo-agent"));
		expect(marks.at(-1)).toContain("Phaseo agent: dragging “Email” onto “Send”");
		expect(marks.at(-1)).toContain("pointer-events: none");

		const hidden = setup({ elements: form });
		const background = hidden.user.forChat("chat");
		await background.open({ url: "https://board.test/", timeoutMs: 0 });
		await background.snapshot({ maxCharacters: 100 });
		await background.act({ action: "drag", selector: "#email", targetSelector: "#send", timeoutMs: 0 });
		const scripts = cdpCalls(hidden.calls, "Runtime.evaluate").map(params => String(params.expression));
		expect(scripts.some(text => text.includes('"dragstart"') && text.includes('"#email"') && text.includes('"#send"'))).toBe(true);
		expect(scripts.some(text => text.includes("phaseo-agent"))).toBe(false);
	});

	it("lists a chat's downloads with where they were saved", async () => {
		const { user, connection } = setup();
		const tools = user.forChat("chat");
		await tools.open({ url: "https://bank.test/statements", timeoutMs: 0 });
		user.handleEvent(connection, { event: "download", tabId: 1, guid: "g1", url: "https://bank.test/s.pdf?token=abc", filename: "s.pdf", state: "in_progress" });
		expect((await tools.downloads({})).downloads).toEqual([{ tabId: "chrome:1", url: "https://bank.test/s.pdf?token=redacted", filename: "s.pdf", state: "in_progress", at: expect.any(Number) }]);
		user.handleEvent(connection, { event: "download", tabId: 1, guid: "g1", state: "completed", receivedBytes: 10, totalBytes: 10, path: "C:\\Users\\me\\Downloads\\s.pdf" });
		expect((await tools.downloads({ tabId: "chrome:1" })).downloads).toEqual([expect.objectContaining({ state: "completed", path: "C:\\Users\\me\\Downloads\\s.pdf", receivedBytes: 10, filename: "s.pdf" })]);
		// Another chat, and tabs no chat owns, see nothing.
		expect((await user.forChat("other").downloads({})).downloads).toEqual([]);
		user.handleEvent(connection, { event: "download", tabId: 99, guid: "g2", url: "https://x.test/a", filename: "a", state: "in_progress" });
		expect((await tools.downloads({})).downloads).toHaveLength(1);
	});

	it("opens background tabs in the chat's group and keeps them to that chat", async () => {
		const { user, calls } = setup();
		const page = await user.forChat("chat-a").open({ url: "https://example.com/", timeoutMs: 1000 });
		expect(page).toMatchObject({ tabId: "chrome:1", browser: "chrome", url: "https://example.com/" });
		expect(calls.find(call => call.op === "open")!.fields).toMatchObject({ chat: "chat-a", group: "Phaseo: Fix the login bug", collapse: true, allowed: [] });
		expect(await user.forChat("chat-a").tabs()).toEqual([expect.objectContaining({ tabId: "chrome:1", lent: false })]);
		expect(await user.forChat("chat-b").tabs()).toEqual([]);
		await expect(user.forChat("chat-b").snapshot({ tabId: "chrome:1", maxCharacters: 100 })).rejects.toThrow("another chat");
	});

	it("refuses sites the person did not allow", async () => {
		const { user, calls } = setup({ preferences: { allowedSites: ["github.com"] } });
		await expect(user.forChat("chat").open({ url: "https://bank.test/", timeoutMs: 0 })).rejects.toThrow("not on an allowed site");
		expect(calls.some(call => call.op === "open")).toBe(false);
		await user.forChat("chat").open({ url: "https://gist.github.com/", timeoutMs: 0 });
		expect(calls.find(call => call.op === "open")!.fields.allowed).toEqual(["github.com"]);
	});

	it("names elements by ref and clicks through the DOM in a background tab", async () => {
		const { user, calls } = setup();
		const tools = user.forChat("chat");
		await tools.open({ url: "https://example.com/", timeoutMs: 0 });
		const snapshot = await tools.snapshot({ maxCharacters: 1000 });
		expect(snapshot.elements).toEqual(['e1 button "Save"', 'e2 textbox "Search" = "x"']);
		await tools.click({ ref: "e1", timeoutMs: 0 });
		const scripts = cdpCalls(calls, "Runtime.evaluate").map(params => String(params.expression));
		expect(scripts.some(script => script.includes('"#save"') && script.includes('__pointer(found.element, "click")'))).toBe(true);
		expect(cdpCalls(calls, "Input.dispatchMouseEvent")).toEqual([]);
		await expect(tools.click({ ref: "e9", timeoutMs: 0 })).rejects.toThrow("Unknown ref e9");
		// The toolbar shows RUN while the agent acts.
		expect(calls.filter(call => call.op === "activity").map(call => call.fields.running)).toContain(true);
	});

	it("double-clicks and right-clicks, with real input when the tab is seen and pointer events through the DOM when not", async () => {
		const seen = setup({ visible: true });
		const tools = seen.user.forChat("chat");
		await tools.open({ url: "https://example.com/", timeoutMs: 0 });
		await tools.snapshot({ maxCharacters: 1000 });
		await tools.click({ ref: "e1", clicks: 2, timeoutMs: 0 });
		expect(cdpCalls(seen.calls, "Input.dispatchMouseEvent").map(params => `${params.type}:${params.clickCount ?? ""}`)).toEqual(["mouseMoved:", "mousePressed:1", "mouseReleased:1", "mousePressed:2", "mouseReleased:2"]);
		await tools.click({ ref: "e1", button: "right", timeoutMs: 0 });
		expect(cdpCalls(seen.calls, "Input.dispatchMouseEvent").slice(5).map(params => `${params.type}:${params.button ?? ""}`)).toEqual(["mouseMoved:", "mousePressed:right", "mouseReleased:right"]);
		const hidden = setup();
		const background = hidden.user.forChat("chat");
		await background.open({ url: "https://example.com/", timeoutMs: 0 });
		await background.snapshot({ maxCharacters: 1000 });
		await background.click({ ref: "e1", clicks: 2, timeoutMs: 0 });
		await background.act({ action: "hover", ref: "e1", timeoutMs: 0 });
		const scripts = cdpCalls(hidden.calls, "Runtime.evaluate").map(params => String(params.expression));
		expect(scripts.some(script => script.includes('"#save"') && script.includes('__pointer(found.element, "double")'))).toBe(true);
		expect(scripts.some(script => script.includes('"#save"') && script.includes('__pointer(found.element, "hover")'))).toBe(true);
		expect(cdpCalls(hidden.calls, "Input.dispatchMouseEvent")).toEqual([]);
	});

	it("finds an element the snapshot doesn't list by the text the page shows, and gives it a ref", async () => {
		const { user, calls } = setup({ elements: form, textTarget: { selector: "#more-label", name: "More actions ▾" } });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://shop.test/", timeoutMs: 0 });
		const result = await tools.run(validateUserBrowserRun({ steps: [{ action: "hover", name: "More actions" }, { action: "click", name: "More actions" }], snapshot: false }));
		expect(result.steps).toEqual([{ action: "hover", ok: true, ref: "e7" }, { action: "click", ok: true, ref: "e7" }]);
		const scripts = cdpCalls(calls, "Runtime.evaluate").map(params => String(params.expression));
		expect(scripts.some(script => script.includes('"#more-label"') && script.includes('__pointer(found.element, "click")'))).toBe(true);
		// With a role, only listed elements count.
		const roled = await tools.run(validateUserBrowserRun({ steps: [{ action: "click", name: "More actions", role: "button" }], snapshot: false }));
		expect(roled.steps[0]).toMatchObject({ ok: false, error: expect.stringContaining("No element is named") });
	});

	it("says once which tab a click opened, so the agent can carry on in the popup", async () => {
		const { user, connection, tabs } = setup();
		const tools = user.forChat("chat");
		const page = await tools.open({ url: "https://desk.test/t/1", timeoutMs: 0 });
		await tools.snapshot({ maxCharacters: 1000 });
		tabs.set(7, { id: 7, title: "Refund", url: "https://desk.test/refund", active: false, lent: false, chat: "chat" });
		user.handleEvent(connection, { event: "popup", tabId: 7, openerTabId: Number(page.tabId.split(":")[1]), chat: "chat" });
		const clicked = await tools.click({ ref: "e1", timeoutMs: 0 });
		expect(clicked.opened).toEqual([{ tabId: "chrome:7", url: "https://desk.test/refund", title: "Page" }]);
		expect((await tools.click({ ref: "e1", timeoutMs: 0 })).opened).toBeUndefined();
		expect((await tools.tabs()).map(tab => tab.tabId)).toContain("chrome:7");
	});

	it("reads one part of a long page with find", async () => {
		const text = ["Django 6.1.3", "Release history", ...Array.from({ length: 50 }, (_, i) => `5.${i}.0`), "4.2.30", "Apr 7, 2026", "4.2.29", "Mar 3, 2026"].join("\n");
		const { user } = setup({ text, elements: [{ selector: "#v1", role: "link", name: "4.2.30", tag: "a" }, { selector: "#v2", role: "link", name: "5.0.0", tag: "a" }] });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://pypi.test/", timeoutMs: 0 });
		const found = await tools.snapshot({ maxCharacters: 1000, find: "4.2." });
		expect(found.matches).toBe(2);
		expect(found.text).toBe("5.49.0\n4.2.30\nApr 7, 2026\n4.2.29\nMar 3, 2026");
		expect(found.elements).toEqual(['e1 link "4.2.30"']);
	});

	it("uses trusted input in a tab the person can see", async () => {
		const { user, calls } = setup({ visible: true });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://example.com/", timeoutMs: 0 });
		await tools.snapshot({ maxCharacters: 1000 });
		await tools.type({ ref: "e2", text: "hello", clear: false, submit: true, timeoutMs: 0 });
		expect(cdpCalls(calls, "Input.dispatchMouseEvent").map(params => params.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
		expect(cdpCalls(calls, "Input.insertText")).toEqual([{ text: "hello" }]);
		expect(cdpCalls(calls, "Input.dispatchKeyEvent").map(params => params.key)).toEqual(["Enter", "Enter"]);
	});

	it("lets the first chat to use a lent tab claim it", async () => {
		const { user, connection, tabs, calls } = setup();
		tabs.set(50, { id: 50, title: "Mail", url: "https://mail.test/inbox", active: true, lent: true });
		user.handleEvent(connection, { event: "lent", tab: tabs.get(50) });
		expect(await user.forChat("chat-a").tabs()).toEqual([expect.objectContaining({ tabId: "chrome:50", lent: true })]);
		expect(await user.forChat("chat-b").tabs()).toEqual([expect.objectContaining({ tabId: "chrome:50" })]);
		await user.forChat("chat-a").snapshot({ tabId: "chrome:50", maxCharacters: 100 });
		expect(calls.find(call => call.op === "claim")!.fields).toEqual({ tabId: 50, chat: "chat-a" });
		expect(await user.forChat("chat-b").tabs()).toEqual([]);
		// Lending it again frees it for whichever chat uses it next (the extension forgets the claim).
		const relend = () => { delete tabs.get(50)!.chat; user.handleEvent(connection, { event: "lent", tab: tabs.get(50) }); };
		relend();
		expect(await user.forChat("chat-b").tabs()).toEqual([expect.objectContaining({ tabId: "chrome:50", lent: true })]);
		await user.forChat("chat-b").snapshot({ tabId: "chrome:50", maxCharacters: 100 });
		expect(calls.filter(call => call.op === "claim").at(-1)!.fields).toEqual({ tabId: 50, chat: "chat-b" });
		expect(await user.forChat("chat-a").tabs()).toEqual([]);
		relend();
		await user.forChat("chat-a").snapshot({ tabId: "chrome:50", maxCharacters: 100 });
		// Closing a lent tab gives it back instead.
		expect(await user.forChat("chat-a").close({ tabId: "chrome:50" })).toEqual({ tabId: "chrome:50", returned: true });
		user.handleEvent(connection, { event: "returned", tabId: 50 });
		await expect(user.forChat("chat-a").snapshot({ tabId: "chrome:50", maxCharacters: 100 })).rejects.toThrow("not one this chat opened");
	});

	it("waits for the person on a handoff, and ends it when the turn stops", async () => {
		const { user, connection, calls } = setup();
		const tools = user.forChat("chat");
		await tools.open({ url: "https://example.com/login", timeoutMs: 0 });
		const waiting = tools.handoff({ reason: "Sign in" });
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(calls.find(call => call.op === "handoff")!.fields).toEqual({ tabId: 1, reason: "Sign in" });
		await expect(tools.click({ selector: "#x", timeoutMs: 0 })).rejects.toThrow("waiting for the person");
		user.handleEvent(connection, { event: "handoff", tabId: 1, outcome: "continued" });
		expect(await waiting).toMatchObject({ outcome: "continued", tabId: "chrome:1" });

		const controller = new AbortController();
		const stopped = tools.handoff({ reason: "Pay" }, controller.signal);
		await new Promise(resolve => setTimeout(resolve, 10));
		controller.abort();
		await expect(stopped).rejects.toThrow("Stopped");
		expect(calls.some(call => call.op === "handoffEnd")).toBe(true);
	});

	it("answers waiting when a call may only wait so long, and keeps the same card for the next call", async () => {
		const { user, connection, calls } = setup();
		const tools = user.forChat("chat", { handoffWaitMs: 20 });
		await tools.open({ url: "https://example.com/login", timeoutMs: 0 });
		const first = new AbortController();
		expect(await tools.handoff({ reason: "Sign in" }, first.signal)).toMatchObject({ outcome: "waiting", handoff: "Sign in", tabId: "chrome:1" });
		// The app's request ends after the answer; that must not take the card down.
		first.abort();
		expect(await tools.handoff({ reason: "Sign in again" })).toMatchObject({ outcome: "waiting", handoff: "Sign in" });
		expect(calls.filter(call => call.op === "handoff")).toHaveLength(1);
		expect(calls.some(call => call.op === "handoffEnd")).toBe(false);
		// The person continues while no call is waiting: the next call hears it at once.
		user.handleEvent(connection, { event: "handoff", tabId: 1, outcome: "continued" });
		expect(await tools.handoff({ reason: "Sign in" })).toMatchObject({ outcome: "continued" });
		await expect(tools.click({ selector: "#x", timeoutMs: 0 })).resolves.toMatchObject({ tabId: "chrome:1" });
	});

	it("opens a new tab rather than take the one waiting for the person", async () => {
		const { user, tabs } = setup();
		const tools = user.forChat("chat", { handoffWaitMs: 20 });
		await tools.open({ url: "https://trains.test/results", timeoutMs: 0 });
		expect(await tools.handoff({ reason: "Solve the puzzle" })).toMatchObject({ outcome: "waiting" });
		// The next task starts with an open and no tabId: it gets a tab of its own, and the person's stays as it was.
		expect(await tools.run(validateUserBrowserRun({ steps: [{ action: "open", url: "https://homes.test/" }], snapshot: false }))).toMatchObject({ tabId: "chrome:2", completed: 1 });
		expect(await tools.open({ url: "https://homes.test/rent", timeoutMs: 0 })).toMatchObject({ tabId: "chrome:2" });
		expect(tabs.get(1)!.url).toBe("https://trains.test/results");
	});

	it("keeps a snapshot within maxCharacters, leaving out the site's header and footer first", async () => {
		const nav = Array.from({ length: 40 }, (_, i) => ({ selector: `#nav${i}`, role: "link", name: `Department ${i}`, tag: "a", chrome: true }));
		const results = Array.from({ length: 10 }, (_, i) => ({ selector: `#r${i}`, role: "link", name: `Result ${i}`, tag: "a" }));
		const { user } = setup({ elements: [...nav, ...results], text: "Results\n".repeat(600) });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://shop.test/", timeoutMs: 0 });
		const snapshot = await tools.snapshot({ maxCharacters: 1000 });
		expect(snapshot.text.length + snapshot.elements.reduce((total, line) => total + line.length + 3, 0)).toBeLessThanOrEqual(1000);
		expect(snapshot.elements.slice(-10)).toEqual(results.map((_, i) => `e${41 + i} link "Result ${i}"`));
		expect(snapshot.elements[0]).toBe('e1 link "Department 0"');
		expect(snapshot).toMatchObject({ truncated: true, moreElements: 50 - snapshot.elements.length });
		// A ref left out for room still works.
		await expect(tools.click({ ref: "e40", timeoutMs: 0 })).resolves.toMatchObject({ tabId: "chrome:1" });
	});

	it("keeps console messages and requests, with secrets masked", async () => {
		const { user, connection } = setup();
		const tools = user.forChat("chat");
		await tools.open({ url: "https://example.com/", timeoutMs: 0 });
		user.handleEvent(connection, { event: "cdp", tabId: 1, method: "Runtime.consoleAPICalled", params: { type: "error", text: "Boom" } });
		user.handleEvent(connection, { event: "cdp", tabId: 1, method: "Network.requestWillBeSent", params: { requestId: "r1", url: "https://api.test/x?token=abc", method: "POST", type: "Fetch" } });
		user.handleEvent(connection, { event: "cdp", tabId: 1, method: "Network.responseReceived", params: { requestId: "r1", status: 401 } });
		user.handleEvent(connection, { event: "blocked", tabId: 1, url: "https://evil.test/" });
		expect((await tools.console({ clear: true })).entries.map(entry => [entry.level, entry.text])).toEqual([["error", "Boom"], ["phaseo", "Blocked https://evil.test/: not an allowed site (Settings → Browser)."]]);
		expect((await tools.console({ clear: false })).entries).toEqual([]);
		expect((await tools.network({ clear: false, filter: "api.test" })).requests).toEqual([{ method: "POST", url: "https://api.test/x?token=redacted", type: "Fetch", status: 401, at: expect.any(Number) }]);
	});

	it("reports a page dialog and answers it", async () => {
		const { user, connection, calls } = setup();
		const tools = user.forChat("chat");
		await tools.open({ url: "https://example.com/", timeoutMs: 0 });
		user.handleEvent(connection, { event: "cdp", tabId: 1, method: "Page.javascriptDialogOpening", params: { type: "confirm", message: "Delete?" } });
		await expect(tools.snapshot({ maxCharacters: 100 })).rejects.toThrow("confirm dialog");
		await tools.act({ action: "dialog", accept: false, timeoutMs: 0 });
		expect(cdpCalls(calls, "Page.handleJavaScriptDialog")).toEqual([{ accept: false }]);
	});

	it("answers at once when an action opens a dialog, instead of waiting on the stopped page", async () => {
		const { user, connection } = setup({ clickBlocks: true });
		const tools = user.forChat("chat");
		await tools.open({ url: "https://example.com/", timeoutMs: 0 });
		await tools.snapshot({ maxCharacters: 100 });
		setTimeout(() => user.handleEvent(connection, { event: "cdp", tabId: 1, method: "Page.javascriptDialogOpening", params: { type: "confirm", message: "Deactivate?" } }), 50);
		const started = Date.now();
		const clicked = await tools.click({ ref: "e1", timeoutMs: 15_000 });
		expect(Date.now() - started).toBeLessThan(2000);
		expect(clicked).toMatchObject({ url: "https://example.com/", dialog: { type: "confirm", message: "Deactivate?" } });
		const run = await tools.run(validateUserBrowserRun({ steps: [{ action: "type", ref: "e2", text: "x" }] }));
		expect(run.steps[0]).toMatchObject({ ok: false, error: expect.stringContaining("confirm dialog") });
	});

	it("closes idle agent tabs but never lent ones", async () => {
		const { user, connection, tabs, calls, advance } = setup({ preferences: { idleCloseMinutes: 5 } });
		await user.forChat("chat").open({ url: "https://example.com/", timeoutMs: 0 });
		tabs.set(50, { id: 50, title: "Mail", url: "https://mail.test/", active: false, lent: true });
		user.handleEvent(connection, { event: "lent", tab: tabs.get(50) });
		await user.forChat("chat").snapshot({ tabId: "chrome:50", maxCharacters: 100 });
		advance(2 * 60_000);
		await user.sweep();
		expect(calls.filter(call => call.op === "detach").map(call => call.fields.tabId).sort()).toEqual([1, 50]);
		expect(calls.some(call => call.op === "close")).toBe(false);
		advance(4 * 60_000);
		await user.sweep();
		expect(calls.filter(call => call.op === "close").map(call => call.fields.tabId)).toEqual([1]);
	});

	it("keeps an idle agent tab open while the person is looking at it", async () => {
		const { user, tabs, calls, advance } = setup({ preferences: { idleCloseMinutes: 5 } });
		await user.forChat("chat").open({ url: "https://example.com/", timeoutMs: 0 });
		tabs.get(1)!.active = true;
		advance(6 * 60_000);
		await user.sweep();
		expect(calls.some(call => call.op === "close")).toBe(false);
		// They move on: the tab closes once it has been idle the full time since.
		tabs.get(1)!.active = false;
		advance(4 * 60_000);
		await user.sweep();
		expect(calls.some(call => call.op === "close")).toBe(false);
		advance(2 * 60_000);
		await user.sweep();
		expect(calls.filter(call => call.op === "close").map(call => call.fields.tabId)).toEqual([1]);
	});
});
