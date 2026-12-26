/* global chrome, WebSocket, TextEncoder, btoa, crypto, navigator, setTimeout, clearTimeout, URL */
// Phaseo for Chrome, Edge and Brave: lets Phaseo agents use this browser with your logins.
//
// Phaseo listens on 127.0.0.1 (one of PORTS). This worker connects, proves it holds the key made when you paired, checks
// that Phaseo proves it too, and then carries out tab operations and DevTools commands, but only on:
// - agent tabs: tabs Phaseo opened, in the background, in a tab group of the chat's own; and
// - lent tabs: tabs you handed over with the toolbar button (click again to take one back).
// The rest of your browsing is never listed or touched. When an agent needs you (a login, a code sent to your phone, card details it wasn't given) it hands the tab
// back: a card in the page and the toolbar wait for a real click on Continue, which a page cannot fake.

const PORTS = [47819, 47820, 47821, 47822, 47823];
/** DevTools commands an agent never needs: closing the browser, other targets, clearing or reading every cookie. */
const BLOCKED_METHODS = [/^Browser\./, /^Target\./, /^SystemInfo\./, /^Tracing\./, /^Storage\.(clear|get|set)/, /^Network\.(clearBrowserCookies|clearBrowserCache|getAllCookies|deleteCookies|setCookies?)$/, /^Page\.(close|crash|setDownloadBehavior)$/];
/** Events Phaseo records for the agent: console output, requests (without headers or bodies) and page dialogs. */
const FORWARDED_EVENTS = new Set(["Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Network.requestWillBeSent", "Network.responseReceived", "Network.loadingFailed", "Page.javascriptDialogOpening", "Page.javascriptDialogClosed"]);
/** How many of an agent's latest actions the toolbar popup lists for a tab. */
const TRAIL_LENGTH = 20;
const HANDOFF_WORLD = "phaseo-handoff";
const DOT_WORLD = "phaseo-dot";

let socket;
let connecting;
let retryMs = 2000;
const attached = new Set();
const encoder = new TextEncoder();

// ---- Stored state: the pairing key (local) and the tabs agents may use (session, survives this worker sleeping). ----
const getLocal = async key => (await chrome.storage.local.get(key))[key];
async function state() {
	const saved = await chrome.storage.session.get(["agentTabs", "lentTabs", "handoffs", "trails"]);
	return { agentTabs: saved.agentTabs ?? {}, lentTabs: saved.lentTabs ?? {}, handoffs: saved.handoffs ?? {}, trails: saved.trails ?? {} };
}
// Changes run one at a time, so two that overlap (two chats opening tabs, Take back during an action) can't undo each other.
let updates = Promise.resolve();
function update(change) {
	const run = updates.then(async () => { const current = await state(); change(current); await chrome.storage.session.set(current); return current; });
	updates = run.catch(() => undefined);
	return run;
}
async function allowedTab(tabId) { const { agentTabs, lentTabs } = await state(); return Boolean(agentTabs[tabId] || lentTabs[tabId]); }

// ---- Handshake: the same HMACs as browserBridge.ts. ----
const base64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const normalizeCode = code => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
async function hmac(secret, ...parts) {
	const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return base64(await crypto.subtle.sign("HMAC", key, encoder.encode(parts.join("|"))));
}
function browserName() {
	const brands = (navigator.userAgentData?.brands ?? []).map(brand => brand.brand).join(" ");
	if (/Edge/.test(brands)) return "edge";
	if (/Brave/.test(brands)) return "brave";
	if (/Opera/.test(brands)) return "opera";
	if (/Vivaldi/.test(brands)) return "vivaldi";
	return "chrome";
}
const send = message => { try { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); } catch { /* Gone; connect() tries again. */ } };

/**
 * Connects to Phaseo, trying each port. With a code, pairs (and stores the key both sides derive); without one, uses the
 * stored key. A server that cannot prove the secret is not Phaseo, so the next port is tried and nothing is sent to it.
 */
async function connectTo(port, { code, keyId, key, replaces }) {
	return new Promise(resolve => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
		const nonce = base64(crypto.getRandomValues(new Uint8Array(24)));
		const secret = code ? normalizeCode(code) : key;
		let serverNonce, done = false;
		const finish = (result, error) => { if (done) return; done = true; if (!result) { try { ws.close(); } catch { /* Closed. */ } } resolve(result ? { ws, ...result } : { error }); };
		const timer = setTimeout(() => finish(undefined, "Phaseo did not answer."), 8000);
		ws.onopen = () => ws.send(JSON.stringify({ type: "hello", nonce, mode: code ? "pair" : "key", browser: browserName(), version: chrome.runtime.getManifest().version, ...(code ? (replaces ? { replaces } : {}) : { keyId }) }));
		ws.onerror = () => { clearTimeout(timer); finish(undefined, "Phaseo is not running."); };
		ws.onclose = () => { clearTimeout(timer); finish(undefined, "Phaseo closed the connection."); };
		ws.onmessage = async event => {
			let message; try { message = JSON.parse(event.data); } catch { return finish(undefined, "Unreadable answer."); }
			if (message.type === "error") { clearTimeout(timer); return finish(undefined, String(message.error ?? "Phaseo refused.").slice(0, 300)); }
			if (message.type === "challenge") {
				serverNonce = String(message.nonce ?? "");
				if (message.proof !== await hmac(secret, "phaseo-server", nonce, serverNonce)) { clearTimeout(timer); return finish(undefined, "Something else is using Phaseo's port."); }
				ws.send(JSON.stringify({ type: "auth", proof: await hmac(secret, "phaseo-client", nonce, serverNonce) }));
				return;
			}
			if (message.type === "ready" && serverNonce) {
				clearTimeout(timer);
				const pairedKey = code ? await hmac(normalizeCode(code), "phaseo-key", nonce, serverNonce) : key;
				finish({ keyId: String(message.keyId), key: pairedKey, name: String(message.name ?? browserName()) });
			}
		};
	});
}

async function connect(code) {
	if (socket?.readyState === WebSocket.OPEN && !code) return { ok: true };
	if (connecting && !code) return connecting;
	const run = (async () => {
		const pairing = await getLocal("pairing");
		if (!code && !pairing) return { ok: false, error: "Not paired yet." };
		let lastError = "Phaseo is not running.";
		for (const port of PORTS) {
			// Pairing again replaces this browser's earlier pairing rather than adding a second one.
			const result = await connectTo(port, code ? { code, replaces: pairing?.keyId } : pairing);
			if (result.error) { lastError = result.error; if (/code is wrong|not paired|no longer matches|Pairing is not open/.test(lastError)) break; continue; }
			if (code) await chrome.storage.local.set({ pairing: { keyId: result.keyId, key: result.key, name: result.name } });
			adopt(result.ws);
			return { ok: true, name: result.name };
		}
		return { ok: false, error: lastError };
	})();
	connecting = run;
	try { return await run; } finally { if (connecting === run) connecting = undefined; }
}

function adopt(ws) {
	try { socket?.close(); } catch { /* Old socket. */ }
	socket = ws; retryMs = 2000;
	ws.onmessage = async event => {
		let message; try { message = JSON.parse(event.data); } catch { return; }
		const operation = operations[message?.op];
		if (!operation) { send({ id: message?.id, ok: false, error: `Unknown operation ${message?.op}.` }); return; }
		try { send({ id: message.id, ok: true, result: await operation(message) }); }
		catch (error) { send({ id: message.id, ok: false, error: String(error?.message ?? error).slice(0, 1000) }); }
	};
	ws.onclose = () => {
		if (socket !== ws) return;
		socket = undefined;
		for (const tabId of attached) chrome.debugger.detach({ tabId }).catch(() => undefined);
		attached.clear();
		void refreshBadges();
		setTimeout(() => void connect(), retryMs);
		retryMs = Math.min(retryMs * 2, 60_000);
	};
	void refreshBadges();
	void announceTabs();
}
/** After a reconnect Phaseo learns which tabs it still has (the worker keeps them while the browser runs). */
async function announceTabs() { send({ event: "tabs", tabs: await listTabs() }); }

// ---- Tabs ----
/** entry is the agent tab's record; without one the tab is lent, and lentEntry says which chat (if any) claimed it. */
const tabView = (tab, entry, lentEntry) => ({ id: tab.id, windowId: tab.windowId, title: tab.title ?? "", url: tab.url || tab.pendingUrl || "", active: Boolean(tab.active), lent: !entry, chat: entry?.chat ?? lentEntry?.chat });
async function listTabs() {
	const { agentTabs, lentTabs } = await state();
	const ids = [...new Set([...Object.keys(agentTabs), ...Object.keys(lentTabs)])].map(Number);
	const tabs = [];
	for (const id of ids) {
		const tab = await chrome.tabs.get(id).catch(() => undefined);
		if (!tab) { await update(current => { delete current.agentTabs[id]; delete current.lentTabs[id]; }); continue; }
		if (tab.incognito) continue;
		tabs.push(tabView(tab, agentTabs[id], lentTabs[id]));
	}
	return tabs;
}
/** Puts a tab in the chat's tab group in its window, made or found by title, collapsed when the person prefers. */
async function group(tabId, title, collapse) {
	if (!title) return;
	const tab = await chrome.tabs.get(tabId);
	const [existing] = await chrome.tabGroups.query({ title, windowId: tab.windowId });
	const groupId = await chrome.tabs.group({ tabIds: [tabId], ...(existing ? { groupId: existing.id } : { createProperties: { windowId: tab.windowId } }) });
	if (!existing) await chrome.tabGroups.update(groupId, { title, color: "blue", collapsed: Boolean(collapse) });
}
function siteAllowed(url, sites) {
	let parsed; try { parsed = new URL(url); } catch { return false; }
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url === "about:blank";
	if (!sites?.length) return true;
	const host = parsed.hostname.toLowerCase(), hostPort = parsed.port ? `${host}:${parsed.port}` : host;
	return sites.some(site => site.includes(":") && !site.startsWith("[") ? hostPort === site : host === site || host.endsWith(`.${site}`));
}
async function attach(tabId) {
	if (attached.has(tabId)) return;
	try { await chrome.debugger.attach({ tabId }, "1.3"); }
	catch (error) { if (!/already attached/i.test(String(error?.message))) throw error; }
	attached.add(tabId);
}
const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

// ---- Badges: ON for a lent tab, RUN while an agent acts, WAIT while it waits for you. ----
const running = new Map();
async function badge(tabId) {
	const { agentTabs, lentTabs, handoffs } = await state();
	const text = handoffs[tabId] ? "WAIT" : running.has(tabId) ? "RUN" : lentTabs[tabId] ? "ON" : "";
	const color = handoffs[tabId] ? "#d97706" : running.has(tabId) ? "#2563eb" : "#16a34a";
	await chrome.action.setBadgeText({ tabId, text: socket || handoffs[tabId] ? text : (lentTabs[tabId] || agentTabs[tabId] ? "OFF" : "") }).catch(() => undefined);
	await chrome.action.setBadgeBackgroundColor({ tabId, color: socket ? color : "#71717a" }).catch(() => undefined);
	await dot(tabId, handoffs[tabId] ? "wait" : agentTabs[tabId] || lentTabs[tabId] ? "on" : null);
}

// ---- The dot on the tab: agents' tabs show their own icon with a green dot (amber while the agent waits for you). ----
/** Runs in an isolated world. Draws the page's icon with the dot cut into its corner, or puts the page's own icons back. */
const dotScript = (kind, shown) => `(() => {
	const root = document.documentElement, at = () => document.head || root;
	const ours = () => document.querySelector("link[data-phaseo-dot]");
	const hide = () => { for (const link of document.querySelectorAll('link[rel~="icon"]:not([data-phaseo-dot])')) { link.dataset.phaseoRel = link.rel; link.rel = "phaseo-hidden-icon"; } };
	// The dot is remembered on <html>, so it comes back when a page rewrites its <head>.
	const show = () => {
		hide();
		const link = ours() || Object.assign(document.createElement("link"), { rel: "icon", type: "image/png" });
		link.dataset.phaseoDot = "";
		if (link.href !== root.dataset.phaseoDot) link.href = root.dataset.phaseoDot;
		if (link.parentNode !== at() || link.nextElementSibling) at().append(link);
	};
	const put = href => { root.dataset.phaseoDot = href; root.dataset.phaseoDotKind = ${JSON.stringify(kind)}; root.dataset.phaseoDotSource = source; show(); };
	// Each draw owns the dot until a newer draw or a removal starts; late image events from older draws are ignored.
	const request = String(Date.now()) + Math.random();
	root.dataset.phaseoDotRequest = request;
	const current = () => root.dataset.phaseoDotRequest === request;
	if (${JSON.stringify(kind)} === null) {
		delete root.dataset.phaseoDot; delete root.dataset.phaseoDotKind; delete root.dataset.phaseoDotSource; delete root.dataset.phaseoDotRequest;
		ours()?.remove();
		// Put the page's icons back. The browser keeps an icon it has already shown, so each comes back under a fresh address.
		const own = [...document.querySelectorAll("link[data-phaseo-rel]")];
		// Without an icon at a real address (none, or an empty data: one), the browser would keep showing the dot, so the site's /favicon.ico is offered too.
		const back = own.some(link => /^https?:/.test(link.href)) ? own : [...own, Object.assign(document.createElement("link"), { rel: "icon", href: new URL("/favicon.ico", location.href).href })];
		for (const link of back) {
			if (link.dataset.phaseoRel) { link.rel = link.dataset.phaseoRel; delete link.dataset.phaseoRel; }
			const address = new URL(link.href); address.hash = "phaseo-" + Date.now(); link.href = address.href;
			at().append(link);
		}
		// If that /favicon.ico doesn't exist either, a blank icon replaces the dot (what the site showed before).
		const offered = back.find(link => !own.includes(link));
		if (offered) {
			const probe = new Image();
			probe.onerror = () => { if (!root.dataset.phaseoDot && offered.isConnected) offered.href = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=#phaseo-" + Date.now(); };
			probe.src = offered.href;
		}
		return "off";
	}
	if (!root.dataset.phaseoDotWatch) {
		root.dataset.phaseoDotWatch = "1";
		new MutationObserver(() => {
			if (!root.dataset.phaseoDot) return;
			const link = ours();
			if (!link || link.href !== root.dataset.phaseoDot || document.querySelector('link[rel~="icon"]:not([data-phaseo-dot])')) show();
		}).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["rel", "href"] });
	}
	// The icon the browser would pick: one for the current colour scheme, preferring SVG, then the largest PNG.
	const score = link => {
		if (link.media && !matchMedia(link.media).matches) return -1;
		if (/svg/.test(link.type) || /\\.svg(\\?|$)/.test(link.href)) return 1000;
		const size = Math.max(0, ...String(link.sizes?.value ?? "").split(/\\s+/).map(value => parseInt(value, 10) || 0));
		return size >= 32 ? 500 - Math.abs(size - 64) : /ico/.test(link.type) || /\\.ico(\\?|$)/.test(link.href) ? 50 : 100 + size;
	};
	const icons = [...document.querySelectorAll('link[data-phaseo-rel], link[rel~="icon"]:not([data-phaseo-dot])')].filter(link => score(link) >= 0).sort((a, b) => score(b) - score(a));
	// The icon the tab shows now (the dot's own source once it is on), else the page's best icon.
	const source = root.dataset.phaseoDotSource || ${JSON.stringify(shown ?? "")} || icons[0]?.href || new URL("/favicon.ico", location.href).href;
	const draw = image => {
		const canvas = document.createElement("canvas"); canvas.width = canvas.height = 32;
		const g = canvas.getContext("2d");
		if (image) g.drawImage(image, 0, 0, 32, 32);
		else {
			g.fillStyle = "#71717a"; g.beginPath(); g.roundRect(0, 0, 32, 32, 7); g.fill();
			g.fillStyle = "#fff"; g.font = "600 19px system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
			g.fillText((location.hostname.replace(/^www\\./, "")[0] || "?").toUpperCase(), 16, 17);
		}
		g.globalCompositeOperation = "destination-out"; g.beginPath(); g.arc(25, 25, 8.5, 0, Math.PI * 2); g.fill();
		g.globalCompositeOperation = "source-over"; g.fillStyle = ${JSON.stringify(kind === "wait" ? "#f59e0b" : "#22c55e")};
		g.beginPath(); g.arc(25, 25, 6, 0, Math.PI * 2); g.fill();
		return canvas.toDataURL("image/png");
	};
	return new Promise(resolve => {
		let done = false;
		const finish = () => { clearTimeout(timer); if (!done) { done = true; resolve("on"); } };
		const fallback = () => { if (!current()) return; try { put(draw(null)); } catch { /* Leave the page's icon. */ } };
		const image = new Image();
		image.crossOrigin = "anonymous";
		// The site's icon replaces the letter whenever it arrives, as long as this draw still owns the dot.
		image.onload = () => { if (current()) { try { put(draw(image)); } catch { fallback(); } } finish(); };
		image.onerror = () => { if (!done) fallback(); finish(); };
		const timer = setTimeout(() => { fallback(); if (!done) { done = true; resolve("on"); } }, 2000);
		image.src = source;
	});
})()`;
/** What each tab's dot is: "on", "wait", or "unsure" after a draw or removal that didn't finish (so the next call always retries). */
const dots = new Map();
/** How many agent commands each tab has had, so a draw's temporary attach is undone only if no agent started on that tab meanwhile. */
const cdpUses = new Map();
/** Each tab's draws run one at a time, so one draw's detach never cuts off another's commands. */
const dotQueue = new Map();
/** How many unfinished draws in a row each tab has had. */
const dotRetries = new Map();
/** Shows ("on", "wait") or removes (null) the dot. A tab that isn't attached is attached just long enough to draw it. */
function dot(tabId, kind, again = false) {
	const run = (dotQueue.get(tabId) ?? Promise.resolve()).then(() => drawDot(tabId, kind, again));
	const tail = run.catch(() => undefined);
	dotQueue.set(tabId, tail);
	tail.then(() => { if (dotQueue.get(tabId) === tail) dotQueue.delete(tabId); });
	return run;
}
async function drawDot(tabId, kind, again) {
	if (!again && (dots.get(tabId) ?? null) === kind) return;
	const tab = await chrome.tabs.get(tabId).catch(() => undefined);
	if (!tab || tab.incognito || !/^https?:/.test(tab.url ?? "")) { dots.delete(tabId); return; }
	const wasAttached = attached.has(tabId), uses = cdpUses.get(tabId) ?? 0;
	let drawn = false;
	try {
		const draw = async () => {
			await attach(tabId);
			const { frameTree } = await cdp(tabId, "Page.getFrameTree");
			const { executionContextId } = await cdp(tabId, "Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: DOT_WORLD });
			await cdp(tabId, "Runtime.evaluate", { contextId: executionContextId, expression: dotScript(kind, /^https?:/.test(tab.favIconUrl ?? "") ? tab.favIconUrl : ""), awaitPromise: true });
			return true;
		};
		// A page still busy loading may not answer yet; its DOMContentLoaded draws the dot then.
		drawn = await Promise.race([draw(), new Promise(resolve => setTimeout(() => resolve(false), 8000))]);
	} catch { /* The badge still shows the tab's state. */ }
	finally {
		if (drawn && kind) dots.set(tabId, kind);
		else if (drawn) dots.delete(tabId);
		else dots.set(tabId, "unsure");
		// A background tab can be slow to answer for a while, so an unfinished draw is tried again a few times from the tab's state then.
		const tries = drawn ? 0 : (dotRetries.get(tabId) ?? 0) + 1;
		if (tries && tries <= 3) setTimeout(() => { if (dots.get(tabId) === "unsure") badge(tabId).catch(() => undefined); }, 3000 * tries);
		if (tries) dotRetries.set(tabId, tries); else dotRetries.delete(tabId);
		// Detach again unless an agent started using this tab meanwhile.
		if (!wasAttached && uses === (cdpUses.get(tabId) ?? 0) && attached.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => undefined);
	}
}
async function refreshBadges() { const { agentTabs, lentTabs } = await state(); for (const id of new Set([...Object.keys(agentTabs), ...Object.keys(lentTabs)])) await badge(Number(id)); }

// ---- Handoff ----
const cardScript = (reason, origin) => `(() => {
	document.querySelectorAll("phaseo-handoff").forEach(node => node.remove());
	const host = document.createElement("phaseo-handoff");
	const root = host.attachShadow({ mode: "closed" });
	root.innerHTML = \`<style>
		:host { all: initial; position: fixed; z-index: 2147483647; right: 16px; bottom: 16px; }
		.card { font: 13px/1.45 system-ui, sans-serif; width: 320px; padding: 14px; border-radius: 8px; background: #18181b; color: #fafafa; box-shadow: 0 8px 30px rgba(0,0,0,.35); border: 1px solid #3f3f46; }
		.title { font-weight: 600; margin-bottom: 4px; } .origin { color: #a1a1aa; font-size: 12px; margin-bottom: 8px; word-break: break-all; }
		.reason { margin-bottom: 12px; white-space: pre-wrap; } .row { display: flex; gap: 8px; justify-content: flex-end; }
		button { font: inherit; border-radius: 6px; padding: 6px 12px; border: 1px solid #3f3f46; background: transparent; color: inherit; cursor: pointer; }
		button.primary { background: #fafafa; color: #18181b; border-color: #fafafa; }
	</style><div class="card" role="dialog" aria-label="Phaseo needs you"><div class="title">Phaseo needs you</div><div class="origin"></div><div class="reason"></div>
	<div class="row"><button class="stop">Stop agent</button><button class="primary go">Continue</button></div></div>\`;
	root.querySelector(".origin").textContent = ${JSON.stringify(origin)};
	root.querySelector(".reason").textContent = ${JSON.stringify(reason)} + "\\nDo this yourself, then click Continue.";
	const answer = outcome => event => { if (!event.isTrusted) return; host.remove(); phaseoHandoff(outcome); };
	root.querySelector(".go").addEventListener("click", answer("continued"));
	root.querySelector(".stop").addEventListener("click", answer("cancelled"));
	document.documentElement.appendChild(host);
})()`;
/** The card lives in an isolated world with a binding only that world can call, so the page can neither see nor press it. */
async function showCard(tabId) {
	const { handoffs } = await state();
	const reason = handoffs[tabId];
	if (!reason) return;
	try {
		await attach(tabId);
		await cdp(tabId, "Runtime.enable");
		await cdp(tabId, "Runtime.addBinding", { name: "phaseoHandoff", executionContextName: HANDOFF_WORLD }).catch(() => undefined);
		const { frameTree } = await cdp(tabId, "Page.getFrameTree");
		const { executionContextId } = await cdp(tabId, "Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: HANDOFF_WORLD });
		let origin = ""; try { origin = new URL(frameTree.frame.url).origin; } catch { /* about:blank */ }
		await cdp(tabId, "Runtime.evaluate", { contextId: executionContextId, expression: cardScript(reason, origin) });
	} catch { /* The toolbar still offers Continue. */ }
}
async function endHandoff(tabId, outcome) {
	const { handoffs } = await state();
	if (!handoffs[tabId]) return false;
	await update(current => { delete current.handoffs[tabId]; });
	if (attached.has(tabId)) await cdp(tabId, "Runtime.evaluate", { expression: "document.querySelectorAll('phaseo-handoff').forEach(n => n.remove())" }).catch(() => undefined);
	send({ event: "handoff", tabId, outcome });
	await badge(tabId);
	return true;
}

// ---- Operations Phaseo asks for ----
async function requireTab(tabId) { if (!await allowedTab(tabId)) throw new Error("That tab is not one Phaseo opened or you lent."); }
const operations = {
	async hello() { return { browser: browserName(), version: chrome.runtime.getManifest().version }; },
	async tabs() { return listTabs(); },
	async open({ url, chat, group: title, allowed, collapse }) {
		if (!siteAllowed(url, allowed)) throw new Error("That site is not in the allowed sites.");
		const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined);
		const tab = await chrome.tabs.create({ url, active: false, ...(window && !window.incognito ? { windowId: window.id } : {}) });
		await update(current => { current.agentTabs[tab.id] = { chat, title, allowed: allowed ?? [], last: url, collapse: Boolean(collapse) }; });
		await group(tab.id, title, collapse).catch(() => undefined);
		return tabView(tab, { chat });
	},
	async claim({ tabId, chat }) { await requireTab(tabId); await update(current => { if (current.lentTabs[tabId]) current.lentTabs[tabId] = { chat }; }); return true; },
	async close({ tabId }) {
		const { agentTabs } = await state();
		if (agentTabs[tabId]) { await chrome.tabs.remove(tabId).catch(() => undefined); return { closed: true }; }
		await operations.release({ tabId });
		return { returned: true };
	},
	async release({ tabId }) {
		await update(current => { delete current.lentTabs[tabId]; delete current.handoffs[tabId]; });
		await badge(tabId);
		if (attached.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => undefined);
		return true;
	},
	async cdp({ tabId, method, params }) {
		await requireTab(tabId);
		if (typeof method !== "string" || BLOCKED_METHODS.some(pattern => pattern.test(method))) throw new Error(`${method} is not allowed.`);
		if (method === "Page.navigate" && !/^https?:\/\//i.test(String(params?.url ?? ""))) throw new Error("Only http and https pages open.");
		if (method === "Network.getCookies" && params?.urls) throw new Error("Cookies are read for the tab's own page only.");
		cdpUses.set(tabId, (cdpUses.get(tabId) ?? 0) + 1);
		await attach(tabId);
		return cdp(tabId, method, params ?? {});
	},
	async detach({ tabId }) { if (attached.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => undefined); return true; },
	async activity({ tabId, running: on, label }) {
		if (on) running.set(tabId, Date.now()); else running.delete(tabId);
		// The trail: what agents did in this tab, newest first, for the toolbar popup.
		if (on && typeof label === "string" && label && await allowedTab(tabId)) await update(current => { current.trails[tabId] = [{ at: Date.now(), label: label.slice(0, 200) }, ...(current.trails[tabId] ?? [])].slice(0, TRAIL_LENGTH); });
		await badge(tabId);
		return true;
	},
	async handoff({ tabId, reason }) {
		await requireTab(tabId);
		await update(current => { current.handoffs[tabId] = String(reason).slice(0, 300); });
		await badge(tabId);
		await showCard(tabId);
		return true;
	},
	async handoffEnd({ tabId }) { const { handoffs } = await state(); if (handoffs[tabId]) { await update(current => { delete current.handoffs[tabId]; }); await badge(tabId); } return true; },
};

// ---- Browser events ----
// Downloads an agent tab starts: the page reports them; the downloads list says where the file went.
const downloads = new Map();
async function savedPath(url) {
	const [item] = await chrome.downloads.search({ url, orderBy: ["-startTime"], limit: 1 }).catch(() => []);
	return item?.filename || undefined;
}
async function downloadEvent(tabId, method, params) {
	if (method === "Page.downloadWillBegin") {
		downloads.set(params.guid, { url: String(params.url ?? "").slice(0, 2000), filename: String(params.suggestedFilename ?? "").slice(0, 500) });
		send({ event: "download", tabId, guid: params.guid, ...downloads.get(params.guid), state: "in_progress" });
		return;
	}
	const known = downloads.get(params.guid);
	if (!known) return;
	if (params.state === "inProgress") return;
	downloads.delete(params.guid);
	const state = params.state === "completed" ? "completed" : "canceled";
	send({ event: "download", tabId, guid: params.guid, ...known, state, receivedBytes: params.receivedBytes, totalBytes: params.totalBytes, ...(state === "completed" ? { path: await savedPath(known.url) } : {}) });
}
chrome.debugger.onEvent.addListener((source, method, params) => {
	const tabId = source.tabId;
	if (method === "Runtime.bindingCalled" && params?.name === "phaseoHandoff") { void endHandoff(tabId, params.payload === "cancelled" ? "cancelled" : "continued"); return; }
	if (method === "Page.downloadWillBegin" || method === "Page.downloadProgress") { void downloadEvent(tabId, method, params ?? {}); return; }
	if (!FORWARDED_EVENTS.has(method)) return;
	let trimmed;
	if (method === "Runtime.consoleAPICalled") trimmed = { type: params.type, text: (params.args ?? []).map(arg => arg.value ?? arg.description ?? arg.type).join(" ").slice(0, 2000) };
	else if (method === "Runtime.exceptionThrown") trimmed = { text: String(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "Error").slice(0, 2000) };
	else if (method === "Network.requestWillBeSent") trimmed = { requestId: params.requestId, url: String(params.request?.url ?? "").slice(0, 2000), method: params.request?.method, type: params.type };
	else if (method === "Network.responseReceived") trimmed = { requestId: params.requestId, status: params.response?.status, type: params.type };
	else if (method === "Network.loadingFailed") trimmed = { requestId: params.requestId, errorText: params.errorText, canceled: params.canceled };
	else if (method === "Page.javascriptDialogOpening") trimmed = { type: params.type, message: String(params.message ?? "").slice(0, 2000), defaultPrompt: params.defaultPrompt };
	else trimmed = {};
	send({ event: "cdp", tabId, method, params: trimmed });
});
chrome.debugger.onDetach.addListener(async (source, reason) => {
	const tabId = source.tabId;
	attached.delete(tabId);
	// Cancel on the "is debugging this browser" bar takes the tab back from the agent.
	if (reason === "canceled_by_user") {
		// Cancel stops DevTools use, so the dot stays drawn until the page next loads.
		dots.delete(tabId);
		await update(current => { delete current.lentTabs[tabId]; delete current.agentTabs[tabId]; delete current.handoffs[tabId]; });
		send({ event: "returned", tabId });
		await badge(tabId);
	} else send({ event: "detached", tabId, reason });
});
chrome.tabs.onRemoved.addListener(async tabId => {
	attached.delete(tabId); running.delete(tabId); dots.delete(tabId); cdpUses.delete(tabId); dotRetries.delete(tabId);
	const { agentTabs, lentTabs, handoffs } = await state();
	if (!agentTabs[tabId] && !lentTabs[tabId]) return;
	if (handoffs[tabId]) send({ event: "handoff", tabId, outcome: "cancelled" });
	await update(current => { delete current.agentTabs[tabId]; delete current.lentTabs[tabId]; delete current.handoffs[tabId]; delete current.trails[tabId]; });
	send({ event: "closed", tabId });
});
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
	const { agentTabs, handoffs } = await state();
	const entry = agentTabs[tabId];
	// An agent tab stays on the allowed sites: anywhere else it is sent back to the last allowed page.
	if (entry && change.url) {
		if (!siteAllowed(change.url, entry.allowed)) {
			send({ event: "blocked", tabId, url: change.url.slice(0, 2000) });
			await chrome.tabs.update(tabId, { url: entry.last && siteAllowed(entry.last, entry.allowed) ? entry.last : "about:blank" }).catch(() => undefined);
		} else await update(current => { if (current.agentTabs[tabId]) current.agentTabs[tabId].last = change.url; });
	}
	if (handoffs[tabId] && change.status === "complete") await showCard(tabId);
});
// A new page has the site's own icon again: draw the dot on it once its head is parsed (background tabs can stay
// "loading" for a long time, so this doesn't wait for the load to finish).
chrome.webNavigation.onDOMContentLoaded.addListener(async ({ tabId, frameId }) => {
	if (frameId !== 0) return;
	const { agentTabs, lentTabs, handoffs } = await state();
	if (agentTabs[tabId] || lentTabs[tabId]) await dot(tabId, handoffs[tabId] ? "wait" : "on", true);
});
// The tabs the person looked at most recently, per window, so a popup an agent opens can hand the view straight back.
const recentlyActive = new Map();
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
	const list = (recentlyActive.get(windowId) ?? []).filter(id => id !== tabId);
	list.unshift(tabId);
	recentlyActive.set(windowId, list.slice(0, 10));
});
// Popups and links an agent tab opens become agent tabs of the same chat, in the same group. The browser names the
// opening tab here (a new tab's openerTabId is the tab that was in front, not the background agent tab). Agent tabs never
// come to the front: if the popup did, the person's last tab comes back.
chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({ sourceTabId, tabId, url }) => {
	const { agentTabs } = await state();
	const opener = agentTabs[sourceTabId];
	if (!opener) return;
	await update(current => { current.agentTabs[tabId] = { ...opener, last: url || "" }; });
	await group(tabId, opener.title, opener.collapse).catch(() => undefined);
	send({ event: "popup", tabId, openerTabId: sourceTabId, chat: opener.chat });
	const tab = await chrome.tabs.get(tabId).catch(() => undefined);
	if (!tab?.active) return;
	const { agentTabs: now } = await state();
	const previous = (recentlyActive.get(tab.windowId) ?? []).find(id => id !== tabId && !now[id]);
	if (previous !== undefined) await chrome.tabs.update(previous, { active: true }).catch(() => undefined);
});

// ---- The toolbar popup ----
chrome.runtime.onMessage.addListener((message, sender, reply) => {
	if (sender.id !== chrome.runtime.id || !String(sender.url ?? "").startsWith(chrome.runtime.getURL(""))) return false;
	(async () => {
		const tabId = message.tabId;
		switch (message.type) {
			case "status": {
				const pairing = await getLocal("pairing");
				const { agentTabs, lentTabs, handoffs, trails } = await state();
				return { paired: Boolean(pairing), name: pairing?.name, connected: socket?.readyState === WebSocket.OPEN, tab: tabId === undefined ? undefined : { agent: Boolean(agentTabs[tabId]), lent: Boolean(lentTabs[tabId]), handoff: handoffs[tabId], trail: trails[tabId] ?? [] } };
			}
			case "pair": return connect(String(message.code ?? ""));
			case "unpair": {
				await chrome.storage.local.remove("pairing");
				try { socket?.close(); } catch { /* Closed. */ }
				socket = undefined;
				return { ok: true };
			}
			case "reconnect": return connect();
			case "lend": {
				const tab = await chrome.tabs.get(tabId);
				if (tab.incognito || !/^https?:/.test(tab.url ?? "")) return { ok: false, error: "Only http and https tabs can be lent." };
				await update(current => { current.lentTabs[tabId] = {}; });
				send({ event: "lent", tab: tabView(tab) });
				await badge(tabId);
				return { ok: true };
			}
			case "takeBack": {
				const { handoffs } = await state();
				if (handoffs[tabId]) await endHandoff(tabId, "cancelled");
				await operations.release({ tabId });
				await update(current => { delete current.agentTabs[tabId]; });
				await badge(tabId);
				send({ event: "returned", tabId });
				return { ok: true };
			}
			case "handoff": return { ok: await endHandoff(tabId, message.outcome === "cancelled" ? "cancelled" : "continued") };
			default: return { ok: false, error: "Unknown request." };
		}
	})().then(reply, error => reply({ ok: false, error: String(error?.message ?? error) }));
	return true;
});

// The browser may stop this worker; an alarm wakes it to reconnect, and traffic keeps an open socket alive.
chrome.alarms.create("reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => { if (socket?.readyState === WebSocket.OPEN) send({ keepalive: true }); else void connect(); });
void connect();
