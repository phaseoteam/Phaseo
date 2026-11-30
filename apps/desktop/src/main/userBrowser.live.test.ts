import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { BrowserBridge, extensionId, type PairedBrowser } from "./browserBridge";
import { UserBrowser } from "./userBrowser";
import { validateUserBrowserRun } from "../shared/userBrowser";

/**
 * Opt-in check against a real browser: start Chrome, Edge or Brave with this folder's browser-extension loaded unpacked
 * (--load-extension=<path>), a throwaway --user-data-dir and --remote-debugging-port=<port>, then run with
 * PHASEO_BROWSER_LIVE_CDP=<port>. Nothing else may be listening on Phaseo's bridge ports. The browser's DevTools port
 * is used only to type the pairing code into the extension's popup and to look at pages from outside.
 */
const cdpPort = process.env.PHASEO_BROWSER_LIVE_CDP;
const pagePort = 47850;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, ms = 15_000): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) { const value = await read(); if (value) return value; if (Date.now() > deadline) throw new Error("Timed out."); await sleep(100); }
}
/** One DevTools session on a browser page, for looking from outside. */
async function devtools(url: string) {
	const ws = new WebSocket(url);
	await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
	let next = 0;
	const pending = new Map<number, (value: { result?: { result?: { value?: unknown } }; error?: unknown }) => void>();
	ws.on("message", raw => { const message = JSON.parse(String(raw)), resolve = typeof message.id === "number" ? pending.get(message.id) : undefined; if (typeof resolve !== "function") return; pending.delete(message.id); resolve(message); });
	const send = (method: string, params: Record<string, unknown> = {}) => new Promise<{ result?: { result?: { value?: unknown } }; error?: unknown }>(resolve => { const id = ++next; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
	const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
	return { send, evaluate, close: () => ws.close() };
}
const targets = async () => await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json() as { id: string; type: string; url: string; title: string; webSocketDebuggerUrl: string }[];

describe.skipIf(!cdpPort)("Your browser against a real browser", () => {
	let server: Server, bridge: BrowserBridge, user: UserBrowser, popup: Awaited<ReturnType<typeof devtools>>, name: string;
	afterAll(() => { popup?.close(); user?.stop(); bridge?.close(); server?.close(); });

	it("pairs, works in background tabs, captures console and network, lends a tab and hands back", async () => {
		server = createServer((request, response) => {
			const url = request.url ?? "/";
			if (url === "/report.csv") { response.writeHead(200, { "content-type": "text/csv", "content-disposition": "attachment; filename=report.csv" }); response.end("a,b\n1,2\n"); return; }
			if (url.startsWith("/api")) { response.writeHead(200, { "content-type": "application/json" }); response.end("{\"ok\":true}"); return; }
			response.writeHead(200, { "content-type": "text/html" });
			if (url === "/user") { response.end("<title>Your page</title><p>Your own tab</p>"); return; }
			if (url === "/popup") { response.end("<title>Popup</title><p>Opened from the agent tab</p>"); return; }
			if (url === "/frame") { response.end("<p>Inside the frame</p><label>Coupon <input id=\"coupon\"></label>"); return; }
			if (url === "/card") { response.end("<p>Card number</p><input id=\"card\">"); return; }
			if (url === "/advanced") {
				response.end(`<title>Advanced</title>
				<checkout-form></checkout-form>
				<script>customElements.define("checkout-form", class extends HTMLElement { connectedCallback() { const root = this.attachShadow({ mode: "open" }); root.innerHTML = '<label>Email <input id="email"></label><button id="place">Place order</button>'; root.querySelector("#place").addEventListener("click", () => { document.title = "Ordered " + root.querySelector("#email").value; }); } });</script>
				<iframe id="promo" src="/frame" style="width:300px;height:80px"></iframe>
				<iframe id="payment" src="http://localhost:${pagePort}/card" style="width:300px;height:80px"></iframe>
				<ul><li id="card-a" draggable="true">Task A</li></ul><div id="done" style="width:200px;height:60px;border:1px solid">Done</div>
				<script>document.getElementById("card-a").addEventListener("dragstart", event => event.dataTransfer.setData("text/plain", "card-a")); const done = document.getElementById("done"); done.addEventListener("dragover", event => event.preventDefault()); done.addEventListener("drop", event => { event.preventDefault(); document.title = "Dropped " + (event.dataTransfer.getData("text/plain") || "something"); });</script>
				<label>Receipt <input type="file" id="receipt"></label>
				<script>document.getElementById("receipt").addEventListener("change", event => { const file = event.target.files[0]; file.text().then(text => { document.title = "Uploaded " + file.name + " " + file.size + " " + text.slice(0, 8); }); });</script>
				<a id="download" href="/report.csv">Download report</a>`);
				return;
			}
			response.end(`<title>Form</title><label>Name <input id="name"></label><select id="colour"><option value="red">Red</option><option value="blue">Blue</option></select>
				<button id="go" onclick="document.title='Clicked '+document.getElementById('name').value+' '+document.getElementById('colour').value; console.log('clicked', document.visibilityState); fetch('/api?token=s3cret&page=1')">Go</button>
				<a id="pop" href="/popup" target="_blank">Open popup</a>`);
		});
		await new Promise<void>(resolve => server.listen(pagePort, "127.0.0.1", resolve));
		let saved: PairedBrowser[] = [];
		bridge = new BrowserBridge({ load: async () => saved, save: async browsers => { saved = browsers; } });
		await bridge.start();
		expect(bridge.port).toBe(47819);
		user = new UserBrowser({ bridge, preferences: () => ({ allowedSites: [], idleCloseMinutes: 10, collapseGroups: true, otherApps: "off", nativeAgents: false }), chatTitle: () => "Live check" });
		bridge.onEvent = (connection, message) => user.handleEvent(connection, message);

		// Pair: open the extension's popup as a tab and type the code, as a person would.
		const { code } = bridge.pair();
		await fetch(`http://127.0.0.1:${cdpPort}/json/new?chrome-extension://${extensionId}/popup.html`, { method: "PUT" });
		const popupTarget = await until(async () => (await targets()).find(target => target.url.startsWith(`chrome-extension://${extensionId}/popup.html`)));
		popup = await devtools(popupTarget.webSocketDebuggerUrl);
		await until(async () => await popup.evaluate("document.readyState") === "complete");
		await popup.evaluate(`document.getElementById("code").value = ${JSON.stringify(code)}; document.getElementById("pairForm").requestSubmit(); true`);
		await until(() => bridge.status().browsers[0]?.connected, 20_000);
		name = bridge.status().browsers[0]!.name;
		console.log("paired as", name, "status text:", await until(async () => { const text = await popup.evaluate("document.getElementById('status').textContent") as string; return text.includes("Connected") && text; }));

		const tools = user.forChat("chat-live");
		// Tabs from an earlier run in this browser come back to their chat after a reconnect; close them for a clean start.
		for (const tab of await tools.tabs()) await tools.close({ tabId: tab.tabId });
		expect(await tools.tabs()).toEqual([]);
		const opened = await tools.open({ url: `http://127.0.0.1:${pagePort}/`, timeoutMs: 10_000 });
		expect(opened.title).toBe("Form");
		const listed = await tools.tabs();
		expect(listed).toEqual([expect.objectContaining({ tabId: opened.tabId, lent: false, active: false })]);
		console.log("agent tab opened in the background:", listed[0]);

		const snapshot = await tools.snapshot({ maxCharacters: 2000 });
		console.log("snapshot elements:", snapshot.elements);
		const ref = (role: string, name: string) => snapshot.elements.find(line => line.split(" ")[1] === role && line.slice(line.indexOf("\"")).includes(name))!.split(" ")[0]!;
		await tools.type({ ref: ref("textbox", "Name"), text: "Ada", clear: true, submit: false, timeoutMs: 2000 });
		expect((await tools.act({ action: "select", ref: ref("combobox", ""), values: ["Blue"], timeoutMs: 2000 })).selected).toEqual(["blue"]);
		const clicked = await tools.click({ ref: ref("button", "Go"), timeoutMs: 2000 });
		expect(clicked.title).toBe("Clicked Ada blue");
		await sleep(500);
		const consoleEntries = (await tools.console({ clear: false })).entries;
		console.log("console:", consoleEntries);
		expect(consoleEntries.some(entry => entry.text.startsWith("clicked"))).toBe(true);
		const requests = (await tools.network({ clear: false, filter: "/api" })).requests;
		console.log("network:", requests);
		expect(requests[0]).toMatchObject({ method: "GET", url: `http://127.0.0.1:${pagePort}/api?token=redacted&page=1`, status: 200 });
		expect((await tools.evaluate({ expression: "document.querySelector('#name').value", timeoutMs: 2000 })).value).toBe("Ada");

		// A link the agent tab opens becomes the chat's tab too.
		await tools.click({ ref: ref("link", "popup"), timeoutMs: 2000 });
		// It never comes to the front: the person's tab is shown again.
		const withPopup = await until(async () => { const tabs = await tools.tabs(); return tabs.length === 2 && tabs.every(tab => !tab.active) && tabs; });
		console.log("after popup:", withPopup.map(tab => [tab.tabId, tab.url, tab.active]));

		// The person lends their own tab from the toolbar popup; the chat can then use it.
		const userTab = await popup.evaluate(`chrome.tabs.query({ url: "http://127.0.0.1:${pagePort}/user" }).then(tabs => tabs[0]?.id)`) as number;
		// The browser opened it before this test's page server was up, so it is loaded again first.
		await popup.evaluate(`chrome.tabs.reload(${userTab}).then(() => true)`);
		await until(async () => await popup.evaluate(`chrome.tabs.get(${userTab}).then(tab => tab.status === "complete" && tab.title === "Your page")`));
		expect(await popup.evaluate(`chrome.runtime.sendMessage({ type: "lend", tabId: ${userTab} })`)).toEqual({ ok: true });
		const lentId = `${name}:${userTab}`;
		await until(async () => (await tools.tabs()).some(tab => tab.tabId === lentId && tab.lent));
		expect((await tools.snapshot({ tabId: lentId, maxCharacters: 500 })).text).toContain("Your own tab");
		expect(await user.forChat("another-chat").tabs()).toEqual([]);

		// Handoff: the card appears in the page (its buttons are in a closed shadow root the page can't reach), and Continue in the popup ends it.
		const handoff = tools.handoff({ tabId: opened.tabId, reason: "Sign in, then click Continue" });
		const agentTarget = await until(async () => (await targets()).find(target => target.url === `http://127.0.0.1:${pagePort}/` && target.type === "page"));
		const page = await devtools(agentTarget.webSocketDebuggerUrl);
		expect(await until(async () => await page.evaluate("Boolean(document.querySelector('phaseo-handoff'))"))).toBe(true);
		expect(await page.evaluate("document.querySelector('phaseo-handoff').shadowRoot")).toBeNull();
		const agentTabId = Number(opened.tabId.split(":")[1]);
		expect(await popup.evaluate(`chrome.runtime.sendMessage({ type: "status", tabId: ${agentTabId} })`)).toMatchObject({ tab: { handoff: "Sign in, then click Continue" } });
		expect(await popup.evaluate(`chrome.runtime.sendMessage({ type: "handoff", tabId: ${agentTabId}, outcome: "continued" })`)).toEqual({ ok: true });
		expect((await handoff).outcome).toBe("continued");
		expect(await page.evaluate("Boolean(document.querySelector('phaseo-handoff'))")).toBe(false);
		page.close();

		const shot = await tools.screenshot({ tabId: opened.tabId }).then(result => `captured ${result.image.data.length} base64 characters`, (error: Error) => `refused: ${error.message}`);
		console.log("background screenshot:", shot);

		// Closing: the agent's tabs close; the lent tab goes back to the person, still open.
		for (const tab of await tools.tabs()) console.log("close", tab.tabId, await tools.close({ tabId: tab.tabId }));
		expect(await popup.evaluate(`chrome.tabs.get(${userTab}).then(tab => tab.url)`)).toBe(`http://127.0.0.1:${pagePort}/user`);
	}, 120_000);

	it("reaches into web components and frames, runs steps, drags, uploads, downloads and shows the person what it does", async () => {
		const tools = user.forChat("chat-advanced");
		const opened = await tools.open({ url: `http://127.0.0.1:${pagePort}/advanced`, timeoutMs: 10_000 });
		await sleep(500);
		const snapshot = await tools.snapshot({ maxCharacters: 4000 });
		console.log("advanced snapshot:", snapshot.elements, "\n", snapshot.text);
		// Inside the shadow root and the same-origin frame; the cross-origin frame is only named.
		expect(snapshot.elements).toEqual(expect.arrayContaining([expect.stringMatching(/^e\d+ textbox "Email"/), expect.stringMatching(/^e\d+ button "Place order"/), expect.stringMatching(/^e\d+ textbox "Coupon/)]));
		expect(snapshot.text).toContain("Inside the frame");
		expect(snapshot.text).toContain("Place order");
		expect(snapshot.text).toContain(`Embedded page from localhost:${pagePort}`);
		expect(snapshot.text).not.toContain("Card number");

		// One run fills the shadow-DOM form and the frame's field, and places the order.
		const run = await tools.run(validateUserBrowserRun({ steps: [
			{ action: "type", name: "Email", text: "ada@example.test" },
			{ action: "type", name: "Coupon", text: "SAVE10" },
			{ action: "click", name: "Place order", role: "button" },
		], snapshot: false }));
		console.log("run:", run.steps, run.title);
		expect(run.completed).toBe(3);
		expect(run.title).toBe("Ordered ada@example.test");
		expect((await tools.evaluate({ expression: "document.getElementById('promo').contentDocument.getElementById('coupon').value", timeoutMs: 2000 })).value).toBe("SAVE10");

		// Drag in the background (drag events) onto the drop zone.
		await tools.snapshot({ maxCharacters: 100 });
		const dragged = await tools.act({ action: "drag", selector: "#card-a", targetSelector: "#done", timeoutMs: 2000 });
		console.log("drag:", dragged.title);
		expect(dragged.title).toBe("Dropped card-a");

		// Upload a file into the file input.
		const folder = mkdtempSync(path.join(tmpdir(), "phaseo-live-upload-")), file = path.join(folder, "receipt.txt");
		writeFileSync(file, "RECEIPT-42 total 12.50");
		const uploaded = await tools.upload({ selector: "#receipt", paths: [file], timeoutMs: 3000 });
		await until(async () => (await tools.evaluate({ expression: "document.title", timeoutMs: 2000 })).value !== "Dropped card-a");
		const title = (await tools.evaluate({ expression: "document.title", timeoutMs: 2000 })).value;
		console.log("upload:", uploaded.files, title);
		expect(title).toBe("Uploaded receipt.txt 22 RECEIPT-");

		// A download the agent tab starts is listed with where it was saved. Edge asks what to do with each download by
		// default; the test saves them straight to a folder of its own, as a person who turned that off would.
		const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json() as { webSocketDebuggerUrl: string };
		const browserSession = await devtools(version.webSocketDebuggerUrl);
		const downloadFolder = mkdtempSync(path.join(tmpdir(), "phaseo-live-downloads-"));
		await browserSession.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadFolder });
		await tools.click({ selector: "#download", timeoutMs: 3000 });
		const download = await until(async () => (await tools.downloads({})).downloads.find(item => item.state === "completed"), 20_000).catch(async error => { console.log("downloads so far:", (await tools.downloads({})).downloads); throw error; });
		browserSession.close();
		console.log("download:", download);
		expect(download).toMatchObject({ filename: "report.csv", state: "completed" });
		expect(download.path).toBe(path.join(downloadFolder, "report.csv"));

		// In a tab the person can see (a lent tab in front), the page shows a strip and a ring for each action.
		const userTab = await popup.evaluate(`chrome.tabs.create({ url: "http://127.0.0.1:${pagePort}/advanced", active: true }).then(tab => tab.id)`) as number;
		await until(async () => await popup.evaluate(`chrome.tabs.get(${userTab}).then(tab => tab.status === "complete")`));
		expect(await popup.evaluate(`chrome.runtime.sendMessage({ type: "lend", tabId: ${userTab} })`)).toEqual({ ok: true });
		const lent = `${name}:${userTab}`;
		await until(async () => (await tools.tabs()).some(tab => tab.tabId === lent));
		await tools.snapshot({ tabId: lent, maxCharacters: 200 });
		await tools.run(validateUserBrowserRun({ tabId: lent, steps: [{ action: "type", name: "Email", text: "grace@example.test" }, { action: "click", name: "Place order", role: "button" }], snapshot: false }));
		const target = await until(async () => (await targets()).find(item => item.url === `http://127.0.0.1:${pagePort}/advanced` && item.title.startsWith("Ordered grace")));
		const page = await devtools(target.webSocketDebuggerUrl);
		expect(await page.evaluate("document.visibilityState")).toBe("visible");
		expect(await page.evaluate("Boolean(document.querySelector('phaseo-agent'))")).toBe(true);
		expect(await page.evaluate("document.querySelector('phaseo-agent').shadowRoot")).toBeNull();
		page.close();
		// The toolbar popup lists what the agent did in that tab, newest first.
		const status = await popup.evaluate(`chrome.runtime.sendMessage({ type: "status", tabId: ${userTab} })`) as { tab: { trail: { label: string }[] } };
		console.log("trail:", status.tab.trail);
		expect(status.tab.trail.map(entry => entry.label)).toEqual(["clicking “Place order”", "typing into “Email”"]);

		for (const tab of await tools.tabs()) await tools.close({ tabId: tab.tabId });
		expect(opened.title).toBe("Advanced");
	}, 120_000);
});
