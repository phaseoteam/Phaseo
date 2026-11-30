import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { browserAgentDefaults } from "../shared/browserAgent";
import { redactUrl, siteAllowed, userBrowserDefaults, userBrowserSite, type UserBrowserAct, type UserBrowserChanges, type UserBrowserConsoleEntry, type UserBrowserDialog, type UserBrowserDownload, type UserBrowserElement, type UserBrowserPage, type UserBrowserRequest, type UserBrowserStepResult, type UserBrowserTab, type UserBrowserTools, type YourBrowserPreferences } from "../shared/userBrowser";
import { boundedValue, domPointerScript, domTypeScript, focusScript, keyPress, pageHelpers, scrollScript, selectContentsScript, selectScript, snapshotScript, targetScript, textTargetScript, waitScript, type PointerKind } from "./browserAgent";
import type { BridgeConnection, BrowserBridge } from "./browserBridge";
import { javascriptLiteral } from "./javascriptLiteral";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** How long Phaseo stays attached to an idle tab; the browser shows its "debugging this browser" bar meanwhile. */
const detachAfterMs = 60_000;
const worldName = "phaseo-agent";
type Bridge = Pick<BrowserBridge, "connected" | "connection">;
type Evaluated = { result?: { value?: unknown; description?: string; type?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
type ExtensionTab = { id: number; title: string; url: string; active: boolean; lent: boolean; chat?: string };
type Network = { order: string[]; byId: Map<string, UserBrowserRequest> };
/** What a ref stands for: the element's selector, and its role and name for run steps and the action trail. */
type Ref = { selector: string; role: string; name: string };
type Snapshot = { url: string; text: string; truncated: boolean; elements: UserBrowserElement[]; moreElements?: number };
type Seen = { url: string; lines: string[]; elements: Map<string, string> };
type HandoffOutcome = "continued" | "cancelled";
type Handoff = { reason: string; waiters: number; done: Promise<HandoffOutcome>; end: (value: HandoffOutcome | Error) => void };
/** Files larger than this go to the page only through DevTools, never as bytes inside a page script. */
const pageUploadBytes = 8 * 1024 * 1024;
const mimeTypes: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json", ".html": "text/html", ".zip": "application/zip", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".mp4": "video/mp4", ".mp3": "audio/mpeg" };
const origin = (url: string) => { try { return new URL(url).origin; } catch { return url; } };
const quoted = (text: string) => `“${text.replace(/\s+/g, " ").trim().slice(0, 60)}”`;

/** The page scripts' messages name the built-in browser's tools; here they name these. */
const renamed = (message: string) => message.replaceAll("browser_snapshot", "user_browser_snapshot").replaceAll("browser_click", "user_browser_click");
/** Submits the form of the focused element (or presses Enter on it) without input events, for tabs in the background. */
const domSubmitScript = (selector: string) => `(() => { ${pageHelpers}
	const found = __find(${javascriptLiteral(selector)}); if (found.error) return found.error;
	const element = found.element, form = element.form || element.closest("form");
	const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
	const proceed = element.dispatchEvent(new KeyboardEvent("keydown", init)); element.dispatchEvent(new KeyboardEvent("keyup", init));
	if (proceed && form) { if (typeof form.requestSubmit === "function") form.requestSubmit(); else form.submit(); }
	return "";
})()`;
/**
 * A key press in a background tab, where input events can't be sent. Key events a script makes do nothing by
 * themselves, so unless the page cancels the keydown, this does what the browser would: types the character at the
 * caret, deletes, selects all, moves or extends the selection (arrows, Home, End, with Shift and Ctrl), formats with
 * Ctrl+B/I/U in a rich-text editor, undoes, starts a new paragraph, submits a form or activates a link or button,
 * moves focus with Tab, and scrolls the page when nothing editable has focus. The focused element is found inside
 * open shadow roots and same-origin frames.
 */
const domKeyScript = (key: string, modifiers: string[]) => `(() => {
	let target = document.activeElement || document.body;
	for (let depth = 0; depth < 20; depth++) {
		if (target.shadowRoot && target.shadowRoot.activeElement) { target = target.shadowRoot.activeElement; continue; }
		let inner = null; if (target.tagName === "IFRAME" || target.tagName === "FRAME") { try { inner = target.contentDocument && target.contentDocument.activeElement; } catch { /* Cross-origin. */ } }
		if (inner) { target = inner; continue; }
		break;
	}
	const doc = target.ownerDocument, view = doc.defaultView, key = ${javascriptLiteral(key)}, held = ${javascriptLiteral(modifiers)};
	const ctrl = held.includes("Control") || held.includes("Meta"), shift = held.includes("Shift"), alt = held.includes("Alt");
	const init = { key: key === "Space" ? " " : key, bubbles: true, cancelable: true, composed: true, altKey: alt, ctrlKey: held.includes("Control"), metaKey: held.includes("Meta"), shiftKey: shift };
	const proceed = target.dispatchEvent(new KeyboardEvent("keydown", init));
	if (proceed) {
		const exec = (command, value) => doc.execCommand(command, false, value);
		const editable = target.isContentEditable;
		let field = false; try { field = (target.tagName === "TEXTAREA" || target.tagName === "INPUT") && typeof target.selectionStart === "number"; } catch { /* Not a text field. */ }
		const char = key === "Space" ? " " : [...key].length === 1 ? key : null, lower = char ? char.toLowerCase() : "";
		const activates = target.matches && target.matches("a[href],button,summary,input[type=button],input[type=submit],input[type=reset],input[type=checkbox],input[type=radio],[role=button],[role=link],[role=menuitem],[role=tab],[role=option],[role=checkbox],[role=switch]");
		const arrows = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];
		if (char && !ctrl && !alt && (editable || field || (char === " " && activates))) {
			if (char === " " && activates && !field) target.click();
			else if ((editable || field) && target.dispatchEvent(new KeyboardEvent("keypress", init)) && !exec("insertText", char) && field) { target.value += char; target.dispatchEvent(new Event("input", { bubbles: true })); }
		} else if (ctrl && !alt && lower === "a") { if (field) target.select(); else exec("selectAll"); }
		else if (ctrl && !alt && editable && ["b", "i", "u"].includes(lower)) exec({ b: "bold", i: "italic", u: "underline" }[lower]);
		else if (ctrl && !alt && (lower === "z" || lower === "y")) exec(lower === "y" || shift ? "redo" : "undo");
		else if (key === "Backspace" || key === "Delete") {
			if (ctrl && !field) doc.getSelection().modify("extend", key === "Backspace" ? "backward" : "forward", "word");
			if (editable || field) exec(key === "Backspace" ? "delete" : "forwardDelete");
		} else if (key === "Enter") {
			if (editable) exec(shift ? "insertLineBreak" : "insertParagraph");
			else if (target.tagName === "TEXTAREA") exec("insertText", "\\n");
			else if (target.form && target.tagName === "INPUT") { if (typeof target.form.requestSubmit === "function") target.form.requestSubmit(); else target.form.submit(); }
			else if (activates) target.click();
		} else if (key === "Tab") {
			const tabbable = Array.from(doc.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex],[contenteditable='true'],[contenteditable='']")).filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length);
			const next = tabbable[(tabbable.indexOf(target) + (shift ? -1 : 1) + tabbable.length) % tabbable.length]; if (next) next.focus();
		} else if (arrows.includes(key) && field) {
			const value = target.value, start = target.selectionStart, end = target.selectionEnd, backward = target.selectionDirection === "backward";
			const anchor = backward ? end : start, focus = backward ? start : end, multiline = target.tagName === "TEXTAREA";
			const wordLeft = at => { let index = at; while (index > 0 && /\\s/.test(value[index - 1])) index--; while (index > 0 && !/\\s/.test(value[index - 1])) index--; return index; };
			const wordRight = at => { let index = at; while (index < value.length && /\\s/.test(value[index])) index++; while (index < value.length && !/\\s/.test(value[index])) index++; return index; };
			const lineStart = at => multiline && !ctrl ? value.lastIndexOf("\\n", at - 1) + 1 : 0, lineEnd = at => { if (!multiline || ctrl) return value.length; const index = value.indexOf("\\n", at); return index < 0 ? value.length : index; };
			let next = focus;
			if (key === "ArrowLeft") next = !shift && start !== end ? start : ctrl ? wordLeft(focus) : Math.max(0, focus - 1);
			else if (key === "ArrowRight") next = !shift && start !== end ? end : ctrl ? wordRight(focus) : Math.min(value.length, focus + 1);
			else if (key === "Home" || key === "ArrowUp" || key === "PageUp") next = key === "Home" ? lineStart(focus) : multiline ? Math.max(0, lineStart(focus) - 1) : 0;
			else next = key === "End" ? lineEnd(focus) : multiline ? Math.min(value.length, lineEnd(focus) + 1) : value.length;
			if (shift) target.setSelectionRange(Math.min(anchor, next), Math.max(anchor, next), next < anchor ? "backward" : "forward"); else target.setSelectionRange(next, next);
		} else if (arrows.includes(key) && editable) {
			const unit = { ArrowLeft: ctrl ? "word" : "character", ArrowRight: ctrl ? "word" : "character", ArrowUp: "line", ArrowDown: "line", Home: ctrl ? "documentboundary" : "lineboundary", End: ctrl ? "documentboundary" : "lineboundary", PageUp: "documentboundary", PageDown: "documentboundary" }[key];
			doc.getSelection().modify(shift ? "extend" : "move", ["ArrowLeft", "ArrowUp", "Home", "PageUp"].includes(key) ? "backward" : "forward", unit);
		} else if (arrows.includes(key) || char === " ") {
			const page = view.innerHeight * 0.9, by = { ArrowUp: -40, ArrowDown: 40, PageUp: -page, PageDown: page, " ": shift ? -page : page }[char === " " ? " " : key];
			if (by !== undefined) view.scrollBy(0, by); else if (key === "Home") view.scrollTo(0, 0); else if (key === "End") view.scrollTo(0, doc.documentElement.scrollHeight);
			else if (key === "ArrowLeft" || key === "ArrowRight") view.scrollBy(key === "ArrowLeft" ? -40 : 40, 0);
		}
	}
	target.dispatchEvent(new KeyboardEvent("keyup", init));
	return "";
})()`;

/** Drags one element onto another with drag-and-drop and pointer events, for tabs in the background (no input events there). */
const domDragScript = (from: string, to: string) => `(() => { ${pageHelpers}
	const source = __find(${javascriptLiteral(from)}); if (source.error) return source.error;
	const target = __find(${javascriptLiteral(to)}); if (target.error) return "Drop target: " + target.error;
	const a = __centre(source.element), b = __centre(target.element), data = new DataTransfer();
	const mouse = (element, type, point, buttons) => element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, buttons }));
	const pointer = (element, type, point, buttons) => element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, buttons, pointerId: 1, isPrimary: true }));
	const drag = (element, type, point) => element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, dataTransfer: data }));
	pointer(source.element, "pointerdown", a, 1); mouse(source.element, "mousedown", a, 1);
	drag(source.element, "dragstart", a); drag(target.element, "dragenter", b); drag(target.element, "dragover", b);
	pointer(target.element, "pointermove", b, 1); mouse(target.element, "mousemove", b, 1);
	drag(target.element, "drop", b); drag(source.element, "dragend", b);
	pointer(target.element, "pointerup", b, 0); mouse(target.element, "mouseup", b, 0);
	return "";
})()`;
/** Puts files (sent as base64) into a file input, as choosing them in the file picker would. */
const attachScript = (selector: string, files: { name: string; type: string; data: string }[]) => `(() => { ${pageHelpers}
	const found = __find(${javascriptLiteral(selector)}); if (found.error) return found.error;
	const input = found.element, files = ${javascriptLiteral(files)};
	if (input.tagName !== "INPUT" || input.type !== "file") return "That element is not a file input. Pass the <input type=file> (it may be hidden: try the selector input[type=file]).";
	if (!input.multiple && files.length > 1) return "This file input takes one file.";
	const data = new DataTransfer();
	for (const file of files) { const binary = atob(file.data), bytes = new Uint8Array(binary.length); for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index); data.items.add(new File([bytes], file.name, { type: file.type })); }
	input.files = data.files;
	input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
	return "";
})()`;
const fileInputScript = (selector: string) => `(() => { ${pageHelpers}
	const found = __find(${javascriptLiteral(selector)}); if (found.error) throw new Error(found.error);
	if (found.element.tagName !== "INPUT" || found.element.type !== "file") throw new Error("That element is not a file input. Pass the <input type=file> (it may be hidden: try the selector input[type=file]).");
	return found.element;
})()`;
/**
 * What the person sees while an agent acts in a tab they can see: a strip naming the action and a ring around the element.
 * Both ignore the pointer (clicks pass straight through), live in a closed shadow root and fade a few seconds later.
 */
const markScript = (selector: string | undefined, label: string) => `(() => { ${pageHelpers}
	const state = window.__phaseoMark || (window.__phaseoMark = {});
	if (!state.host || !state.host.isConnected) {
		const host = document.createElement("phaseo-agent"), root = host.attachShadow({ mode: "closed" });
		root.innerHTML = '<style>:host { all: initial; } .bar, .ring { position: fixed; z-index: 2147483647; pointer-events: none; transition: opacity .3s; opacity: 0; } .bar { top: 8px; left: 50%; transform: translateX(-50%); max-width: 70vw; font: 12px/1.4 system-ui, sans-serif; color: #fafafa; background: #1d4ed8; border-radius: 6px; padding: 4px 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 2px 10px rgba(0,0,0,.25); } .ring { border: 2px solid #2563eb; border-radius: 4px; box-shadow: 0 0 0 4px rgba(37,99,235,.25); }</style><div class="bar"></div><div class="ring"></div>';
		document.documentElement.appendChild(host);
		state.host = host; state.bar = root.querySelector(".bar"); state.ring = root.querySelector(".ring");
	}
	state.bar.textContent = ${javascriptLiteral(label)}; state.bar.style.opacity = "1"; state.ring.style.opacity = "0";
	const selector = ${javascriptLiteral(selector ?? null)};
	if (selector !== null) { const found = __find(selector); if (found.element) { const box = __centre(found.element); Object.assign(state.ring.style, { left: (box.x - box.width / 2 - 3) + "px", top: (box.y - box.height / 2 - 3) + "px", width: (box.width + 2) + "px", height: (box.height + 2) + "px", opacity: "1" }); } }
	clearTimeout(state.timer); state.timer = setTimeout(() => { state.bar.style.opacity = "0"; state.ring.style.opacity = "0"; }, 4000);
	return "";
})()`;

/**
 * Agent tools in the person's own browser, over Phaseo's extension (browserBridge.ts). A chat may use the tabs it opened
 * and the tabs the person lent (a lent tab becomes the first chat's to use it). Page scripts are the built-in browser's
 * (browserAgent.ts), run in an isolated world the page cannot see. In a tab the person can see, clicks and typing are
 * trusted input events sent to that tab alone; a tab in the background gets no input events, so there they go through the
 * DOM. Either way the person's mouse, keyboard and other tabs are untouched, and agent tabs never come to the front.
 */
export class UserBrowser {
	private readonly owners = new Map<string, string>();
	private readonly lent = new Set<string>();
	private readonly opened = new Set<string>();
	/** Tabs each tab opened that the agent hasn't been told about yet. */
	private readonly popups = new Map<string, string[]>();
	private readonly lastTab = new Map<string, string>();
	private readonly lastUsed = new Map<string, number>();
	private readonly refs = new Map<string, Map<string, Ref>>();
	/** Per tab: the ref each element's selector has on the current page, so an element keeps its ref across snapshots. */
	private readonly refIds = new Map<string, { site: string; bySelector: Map<string, string>; next: number }>();
	/** Per tab: the page as the agent last saw it, so a run can answer with only what changed since. */
	private readonly seen = new Map<string, Seen>();
	/** Downloads by chat, newest last, keyed by the browser's download id. */
	private readonly downloads = new Map<string, Map<string, UserBrowserDownload>>();
	private readonly consoles = new Map<string, UserBrowserConsoleEntry[]>();
	private readonly networks = new Map<string, Network>();
	private readonly dialogs = new Map<string, UserBrowserDialog>();
	/** Handoffs the person hasn't finished: the card's reason, how many tool calls wait on it, and its outcome to come. */
	private readonly handoffs = new Map<string, Handoff>();
	/** How handoffs ended while no call was waiting on them, kept for the agent's next call. */
	private readonly handoffsEnded = new Map<string, HandoffOutcome | Error>();
	private readonly enabled = new Set<string>();
	private readonly attachedTabs = new Set<string>();
	private readonly worlds = new Map<string, number>();
	private sweeper?: NodeJS.Timeout;

	constructor(private readonly options: { bridge: Bridge; preferences: () => YourBrowserPreferences; chatTitle: (chatId: string) => string; now?: () => number }) {}
	private now() { return this.options.now?.() ?? Date.now(); }

	/** Starts closing idle agent tabs and letting go of idle ones (so the browser's debugging bar goes away). */
	start() { this.sweeper ??= setInterval(() => void this.sweep(), 30_000); this.sweeper.unref?.(); }
	stop() { if (this.sweeper) clearInterval(this.sweeper); this.sweeper = undefined; }
	async sweep() {
		const idleMinutes = this.options.preferences().idleCloseMinutes, now = this.now();
		const due = (tab: string, used: number) => Boolean(idleMinutes) && this.opened.has(tab) && !this.handoffs.has(tab) && now - used > idleMinutes * 60_000;
		// Agent tabs never come to the front by themselves, so one in front is one the person is looking at. It stays, and
		// its idle time starts again once they move on. A browser that can't say which tabs are in front closes none.
		const { answered, front } = [...this.lastUsed].some(([tab, used]) => due(tab, used)) ? await this.inFront() : { answered: new Set<string>(), front: new Set<string>() };
		for (const [tab, used] of this.lastUsed) {
			if (this.handoffs.has(tab)) continue;
			if (due(tab, used)) {
				if (front.has(tab)) { this.lastUsed.set(tab, now); continue; }
				if (!answered.has(tab.slice(0, tab.lastIndexOf(":")))) continue;
				await this.request(tab, "close").catch(() => undefined); this.forget(tab); continue;
			}
			if (this.attachedTabs.has(tab) && now - used > detachAfterMs) { await this.request(tab, "detach").catch(() => undefined); this.detached(tab); }
		}
	}

	/** What the extension reports: tabs after a reconnect, closed and returned tabs, popups, handoffs and page events. */
	handleEvent(connection: Pick<BridgeConnection, "name">, message: Record<string, unknown>) {
		const key = (id: unknown) => `${connection.name}:${Number(id)}`;
		switch (message.event) {
			case "tabs": for (const tab of Array.isArray(message.tabs) ? message.tabs as ExtensionTab[] : []) this.adopt(key(tab.id), tab); break;
			// Lending (again) starts fresh: the next chat to use the tab claims it, even if another chat had it before.
			case "lent": { const tab = message.tab as ExtensionTab | undefined; if (tab) { this.owners.delete(key(tab.id)); this.opened.delete(key(tab.id)); this.adopt(key(tab.id), { ...tab, lent: true, chat: undefined }); } break; }
			case "popup": if (typeof message.chat === "string") {
				const tab = key(message.tabId), opener = key(message.openerTabId);
				this.owners.set(tab, message.chat); this.opened.add(tab); this.lastUsed.set(tab, this.now());
				this.popups.set(opener, [...this.popups.get(opener) ?? [], tab]);
			} break;
			case "closed": case "returned": this.forget(key(message.tabId)); break;
			case "detached": this.detached(key(message.tabId)); break;
			case "blocked": this.log(key(message.tabId), { level: "phaseo", text: `Blocked ${redactUrl(String(message.url ?? ""))}: not an allowed site (Settings → Browser).`, at: this.now() }); break;
			case "handoff": this.handoffs.get(key(message.tabId))?.end(message.outcome === "cancelled" ? "cancelled" : "continued"); break;
			case "cdp": this.pageEvent(key(message.tabId), String(message.method ?? ""), (message.params ?? {}) as Record<string, unknown>); break;
			case "download": this.download(key(message.tabId), message); break;
		}
	}
	private adopt(tab: string, info: ExtensionTab) {
		if (info.lent) { this.lent.add(tab); if (info.chat) this.owners.set(tab, info.chat); }
		else if (info.chat) { this.owners.set(tab, info.chat); this.opened.add(tab); }
		this.lastUsed.set(tab, this.lastUsed.get(tab) ?? this.now());
	}
	private forget(tab: string) {
		for (const map of [this.owners, this.lastUsed, this.refs, this.refIds, this.seen, this.consoles, this.networks, this.dialogs, this.worlds, this.popups] as Map<string, unknown>[]) map.delete(tab);
		this.lent.delete(tab); this.opened.delete(tab); this.enabled.delete(tab); this.attachedTabs.delete(tab);
		this.handoffs.get(tab)?.end("cancelled"); this.handoffsEnded.delete(tab);
		for (const [chat, last] of this.lastTab) if (last === tab) this.lastTab.delete(chat);
	}
	private download(tab: string, message: Record<string, unknown>) {
		const chat = this.owners.get(tab), id = String(message.guid ?? "");
		if (!chat || !id) return;
		const list = this.downloads.get(chat) ?? new Map<string, UserBrowserDownload>();
		this.downloads.set(chat, list);
		const known = list.get(id), number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
		const state = message.state === "completed" || message.state === "canceled" ? message.state : "in_progress";
		const entry: UserBrowserDownload = { tabId: tab, url: redactUrl(String(message.url ?? known?.url ?? "")), filename: String(message.filename ?? known?.filename ?? "").slice(0, 500), state, at: known?.at ?? this.now() };
		const filePath = typeof message.path === "string" && message.path ? message.path : known?.path, received = number(message.receivedBytes) ?? known?.receivedBytes, total = number(message.totalBytes) ?? known?.totalBytes;
		list.set(id, { ...entry, ...(filePath ? { path: filePath } : {}), ...(received !== undefined ? { receivedBytes: received } : {}), ...(total !== undefined ? { totalBytes: total } : {}) });
		while (list.size > userBrowserDefaults.downloads) list.delete(list.keys().next().value!);
	}
	private detached(tab: string) { this.enabled.delete(tab); this.attachedTabs.delete(tab); this.worlds.delete(tab); }
	private log(tab: string, entry: UserBrowserConsoleEntry) {
		const list = this.consoles.get(tab) ?? [];
		list.push(entry); if (list.length > userBrowserDefaults.consoleEntries) list.splice(0, list.length - userBrowserDefaults.consoleEntries);
		this.consoles.set(tab, list);
	}
	private pageEvent(tab: string, method: string, params: Record<string, unknown>) {
		const text = (value: unknown) => String(value ?? "").slice(0, 2000);
		if (method === "Runtime.consoleAPICalled") this.log(tab, { level: text(params.type) || "log", text: text(params.text), at: this.now() });
		else if (method === "Runtime.exceptionThrown") this.log(tab, { level: "exception", text: text(params.text), at: this.now() });
		else if (method === "Page.javascriptDialogOpening") this.dialogs.set(tab, { type: text(params.type) || "alert", message: text(params.message), ...(params.type === "prompt" ? { defaultPrompt: text(params.defaultPrompt) } : {}) });
		else if (method === "Page.javascriptDialogClosed") this.dialogs.delete(tab);
		else if (method.startsWith("Network.")) {
			const network: Network = this.networks.get(tab) ?? { order: [], byId: new Map() };
			this.networks.set(tab, network);
			const id = text(params.requestId);
			if (method === "Network.requestWillBeSent") {
				network.byId.set(id, { method: text(params.method) || "GET", url: redactUrl(text(params.url)), ...(params.type ? { type: text(params.type) } : {}), at: this.now() });
				network.order.push(id);
				while (network.order.length > userBrowserDefaults.networkEntries) network.byId.delete(network.order.shift()!);
			} else {
				const entry = network.byId.get(id);
				if (entry && method === "Network.responseReceived" && typeof params.status === "number") entry.status = params.status;
				if (entry && method === "Network.loadingFailed") entry.failed = params.canceled ? "canceled" : text(params.errorText) || "failed";
			}
		}
	}

	private split(tab: string) {
		const at = tab.lastIndexOf(":");
		return { connection: this.options.bridge.connection(tab.slice(0, at)), id: Number(tab.slice(at + 1)) };
	}
	private request(tab: string, op: string, fields: Record<string, unknown> = {}, timeoutMs?: number) {
		const { connection, id } = this.split(tab);
		return connection.request(op, { tabId: id, ...fields }, timeoutMs);
	}
	private async cdp<T = unknown>(tab: string, method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
		this.attachedTabs.add(tab);
		return await this.request(tab, "cdp", { method, params }, timeoutMs) as T;
	}
	/**
	 * Shows the handoff card on a tab. It ends when the person clicks Continue or Stop, the tab goes, the chat stops, or
	 * after 15 minutes; an ending no call is waiting for is kept for the agent's next call.
	 */
	private handOff(tab: string, reason: string) {
		let resolve!: (value: HandoffOutcome) => void, reject!: (error: Error) => void;
		const done = new Promise<HandoffOutcome>((ok, no) => { resolve = ok; reject = no; });
		done.catch(() => undefined);
		const handoff: Handoff = { reason, waiters: 0, done, end: value => {
			if (this.handoffs.get(tab) !== handoff) return;
			clearTimeout(timer); this.handoffs.delete(tab);
			if (!handoff.waiters) this.handoffsEnded.set(tab, value);
			if (value instanceof Error) { void this.request(tab, "handoffEnd").catch(() => undefined); reject(value); } else resolve(value);
		} };
		const timer = setTimeout(() => handoff.end(new Error("The person did not continue within 15 minutes. Ask them in the chat what to do.")), userBrowserDefaults.handoffTimeoutMs);
		timer.unref?.();
		this.handoffs.set(tab, handoff);
		this.request(tab, "handoff", { reason }).catch(error => handoff.end(error instanceof Error ? error : new Error("The browser refused.")));
		return handoff;
	}
	/** Console and network capture, and page dialogs, start the first time a chat uses a tab (and again after a detach). */
	private async enable(tab: string) {
		if (this.enabled.has(tab)) return;
		this.enabled.add(tab);
		await Promise.all([this.cdp(tab, "Runtime.enable"), this.cdp(tab, "Network.enable"), this.cdp(tab, "Page.enable")]).catch(() => this.enabled.delete(tab));
		// A page that thinks it has focus keeps drawing and running timers in the background, so screenshots of it work.
		await this.cdp(tab, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
	}
	/** Runs a page script in Phaseo's isolated world; a world lost to a navigation is made again once. */
	private async run(tab: string, script: string, timeoutMs = 15_000): Promise<unknown> {
		for (let attempt = 0; attempt < 2; attempt++) {
			let contextId = this.worlds.get(tab);
			if (!contextId) {
				const { frameTree } = await this.cdp<{ frameTree: { frame: { id: string } } }>(tab, "Page.getFrameTree");
				contextId = (await this.cdp<{ executionContextId: number }>(tab, "Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName })).executionContextId;
				this.worlds.set(tab, contextId);
			}
			try {
				// As a user gesture, so a click a script makes can open popups and pickers the way a real click would.
				const result = await this.cdp<Evaluated>(tab, "Runtime.evaluate", { expression: script, contextId, awaitPromise: true, returnByValue: true, userGesture: true }, timeoutMs);
				if (result.exceptionDetails) throw new Error(`The page script failed: ${(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "error").slice(0, 500)}`);
				return result.result?.value;
			} catch (error) {
				this.worlds.delete(tab);
				if (attempt || !/context|Cannot find|not found|destroyed/i.test(error instanceof Error ? error.message : "")) throw error;
			}
		}
		return undefined;
	}
	private async element(tab: string, script: string) {
		const result = await this.run(tab, script);
		if (typeof result === "string" && result) throw new Error(renamed(result));
		if (result && typeof result === "object" && "error" in result) throw new Error(renamed(String((result as { error: unknown }).error)));
		return result;
	}
	private async page(tab: string): Promise<UserBrowserPage> {
		const { connection, id } = this.split(tab);
		const dialog = this.dialogs.get(tab), handoff = this.handoffs.get(tab)?.reason;
		// A page showing a dialog runs no scripts until it's answered, so then the extension says where the tab is.
		const info = dialog ? (await connection.request("tabs", {}, 5000).catch(() => []) as ExtensionTab[]).find(item => item.id === id)
			: await this.run(tab, "({ url: location.href, title: document.title })", 5000).catch(() => undefined) as { url?: string; title?: string } | undefined;
		// Tabs this one opened (a popup, a link to a new tab) are said once, so the agent knows where the page went on.
		const popups = this.popups.get(tab);
		let opened: NonNullable<UserBrowserPage["opened"]> | undefined;
		if (popups?.length) {
			this.popups.delete(tab);
			opened = [];
			for (const popup of popups) { const shown = await this.run(popup, "({ url: location.href, title: document.title })", 3000).catch(() => undefined) as { url?: string; title?: string } | undefined; opened.push({ tabId: popup, url: redactUrl(String(shown?.url ?? "")), title: String(shown?.title ?? "") }); }
		}
		return { tabId: tab, browser: connection.browser, url: redactUrl(String(info?.url ?? "")), title: String(info?.title ?? ""), ...(dialog ? { dialog } : {}), ...(handoff ? { handoff } : {}), ...(opened ? { opened } : {}) };
	}
	/** Waits until the page has loaded (or the timeout passes; it may keep loading after). */
	private async settle(tab: string, timeoutMs: number, startWithin = 0) {
		if (startWithin) await sleep(startWithin);
		const deadline = this.now() + timeoutMs;
		while (this.now() < deadline && !this.dialogs.has(tab)) {
			const state = await this.run(tab, "document.readyState", 3000).catch(() => "loading");
			if (state === "complete" || (state === "interactive" && this.now() > deadline - timeoutMs / 2)) return;
			await sleep(150);
		}
	}
	/**
	 * Waits for an action, unless the page opens a dialog (alert, confirm, prompt) meanwhile: the page then stops until
	 * the dialog is answered, so this returns true at once and the action finishes when the agent answers it.
	 */
	private async orDialog(tab: string, work: Promise<unknown>) {
		let watching = true;
		const done = work.then(() => false);
		done.catch(() => undefined);
		const dialog = (async () => { while (watching) { if (this.dialogs.has(tab)) return true; await sleep(100); } return false; })();
		try { return await Promise.race([done, dialog]); } finally { watching = false; }
	}
	private async visible(tab: string) { return await this.run(tab, "document.visibilityState", 3000).catch(() => "hidden") === "visible"; }
	private selector(tab: string, target: { ref?: string; selector?: string }) {
		if (target.selector) return target.selector;
		const found = this.refs.get(tab)?.get(target.ref!);
		if (!found) throw new Error(`Unknown ref ${target.ref}; that element is no longer on the page, so take a new user_browser_snapshot.`);
		return found.selector;
	}
	/** How the trail and the page strip name an element: its accessible name, else its selector. */
	private describe(tab: string, target: { ref?: string; selector?: string }) {
		const found = target.ref ? this.refs.get(tab)?.get(target.ref) : undefined;
		return quoted(found?.name || found?.role || target.selector || target.ref || "element");
	}
	/** The address a tab shows now, from the extension (empty when it cannot tell). */
	private async tabUrl(tab: string) {
		try {
			const { connection, id } = this.split(tab);
			const list = await connection.request("tabs", {}, 5000) as ExtensionTab[];
			return list.find(item => item.id === id)?.url ?? "";
		} catch { return ""; }
	}
	/** Runs a page script in Phaseo's world and returns a handle to the element it returns, for DevTools commands. */
	private async objectFor(tab: string, script: string) {
		if (!this.worlds.get(tab)) await this.run(tab, "0");
		const result = await this.cdp<Evaluated & { result?: { objectId?: string } }>(tab, "Runtime.evaluate", { expression: script, contextId: this.worlds.get(tab), returnByValue: false });
		if (result.exceptionDetails) throw new Error(renamed(String(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "The page script failed.").replace(/^Error: /, "").split("\n")[0]!));
		if (!result.result?.objectId) throw new Error("The page did not answer.");
		return result.result.objectId;
	}
	private async point(tab: string, selector: string) {
		const result = await this.run(tab, targetScript(selector)) as { error?: string; x?: number; y?: number; editable?: boolean } | null;
		if (!result || result.error) throw new Error(renamed(result?.error ?? "The page did not answer."));
		return { x: Number(result.x) || 0, y: Number(result.y) || 0, editable: Boolean(result.editable) };
	}
	private async mouse(tab: string, type: string, point: { x: number; y: number }, extra: Record<string, unknown> = {}) {
		await this.cdp(tab, "Input.dispatchMouseEvent", { type, x: point.x, y: point.y, ...extra });
	}
	/** A real click with the mouse: a double click presses twice (the second with clickCount 2); a right click opens the page's context menu. */
	private async click(tab: string, point: { x: number; y: number }, kind: Exclude<PointerKind, "hover"> = "click") {
		const button = kind === "right" ? "right" : "left", buttons = kind === "right" ? 2 : 1;
		await this.mouse(tab, "mouseMoved", point);
		for (const clickCount of kind === "double" ? [1, 2] : [1]) {
			await this.mouse(tab, "mousePressed", point, { button, buttons, clickCount });
			await this.mouse(tab, "mouseReleased", point, { button, buttons: 0, clickCount });
		}
	}
	private async press(tab: string, key: string, modifiers: string[] = []) { for (const event of keyPress(key, modifiers)) await this.cdp(tab, "Input.dispatchKeyEvent", event); }

	/** Which of Phaseo's tabs are in front in their windows, and which browsers answered the question. */
	private async inFront() {
		const answered = new Set<string>(), front = new Set<string>();
		await Promise.all(this.options.bridge.connected().map(async connection => {
			const tabs = await connection.request("tabs").catch(() => undefined) as ExtensionTab[] | undefined;
			if (!tabs) return;
			answered.add(connection.name);
			for (const tab of tabs) if (tab.active) front.add(`${connection.name}:${tab.id}`);
		}));
		return { answered, front };
	}
	/** The tabs a chat may use: its own and unclaimed lent ones, in every connected browser. */
	private async tabs(chatId: string): Promise<UserBrowserTab[]> {
		const lists = await Promise.all(this.options.bridge.connected().map(async connection => {
			const tabs = await connection.request("tabs").catch(() => []) as ExtensionTab[];
			return tabs.map(tab => { const key = `${connection.name}:${tab.id}`; this.adopt(key, tab); return { key, tab, browser: connection.browser }; });
		}));
		return lists.flat().filter(({ key }) => this.owners.get(key) === chatId || (this.lent.has(key) && !this.owners.has(key)))
			.map(({ key, tab, browser }) => ({ tabId: key, browser, url: redactUrl(tab.url), title: tab.title, lent: tab.lent, active: tab.active }));
	}
	/** A tab this chat may use (the one named, else the one it used last), claiming a lent tab for it on first use. */
	private async target(chatId: string, requested?: string, allowDialog = false, allowHandoff = false) {
		const tab = requested ?? this.lastTab.get(chatId) ?? [...this.owners].find(([, owner]) => owner === chatId)?.[0];
		if (!tab) throw new Error("This chat has no tab in your browser yet. Open one with user_browser_open, or ask the person to lend one with the Phaseo toolbar button.");
		const owner = this.owners.get(tab);
		if (owner && owner !== chatId) throw new Error("That tab belongs to another chat.");
		if (!owner) {
			if (!this.lent.has(tab)) throw new Error("That tab is not one this chat opened or the person lent; see user_browser_tabs.");
			await this.request(tab, "claim", { chat: chatId });
			this.owners.set(tab, chatId);
		}
		this.lastTab.set(chatId, tab); this.lastUsed.set(tab, this.now());
		await this.enable(tab);
		const dialog = this.dialogs.get(tab);
		if (dialog && !allowDialog) throw new Error(`The page is showing a ${dialog.type} dialog ("${dialog.message.slice(0, 200)}"). Answer it with user_browser_act action dialog first.`);
		if (this.handoffs.has(tab) && !allowHandoff) throw new Error("That tab is waiting for the person. Call user_browser_handoff again with this tabId to wait for them.");
		return tab;
	}
	/**
	 * Runs an action with the toolbar showing RUN on the tab and the action added to the tab's trail (the toolbar popup
	 * lists it). In a tab the person can see, the page also shows a strip naming the action and a ring around the element.
	 */
	private async acting<T>(tab: string, label: string, work: () => Promise<T>, selector?: string) {
		await this.request(tab, "activity", { running: true, label }).catch(() => undefined);
		if (await this.visible(tab)) await this.run(tab, markScript(selector, `Phaseo agent: ${label}`), 3000).catch(() => undefined);
		try { return await work(); } finally { this.lastUsed.set(tab, this.now()); await this.request(tab, "activity", { running: false }).catch(() => undefined); }
	}
	/**
	 * Refs for a snapshot's elements, kept for the tab until its next snapshot. On the same page an element keeps its ref
	 * (by its selector), so what changed between two snapshots can be told by ref.
	 */
	private async snapshotOf(tab: string, maxCharacters: number): Promise<Snapshot> {
		const result = await this.run(tab, `({ url: location.href, page: ${snapshotScript(maxCharacters, userBrowserDefaults.snapshotElementsFound, true)} })`) as { url?: string; page?: { text?: string; truncated?: boolean; elements?: { selector: string; role: string; name: string; value?: string; disabled?: boolean; chrome?: boolean }[] } };
		const url = String(result?.url ?? ""), page = result?.page;
		// Refs carry over between pages of one site, so the header and footer keep theirs.
		const site = origin(url);
		let ids = this.refIds.get(tab);
		if (!ids || ids.site !== site) { ids = { site, bySelector: new Map(), next: 1 }; this.refIds.set(tab, ids); }
		const refs = new Map<string, Ref>(), listed: { line: UserBrowserElement; chrome: boolean }[] = [];
		for (const item of Array.isArray(page?.elements) ? page.elements : []) {
			let ref = ids.bySelector.get(item.selector);
			if (!ref || refs.has(ref)) { ref = `e${ids.next++}`; ids.bySelector.set(item.selector, ref); }
			const role = String(item.role ?? ""), name = String(item.name ?? "");
			refs.set(ref, { selector: item.selector, role, name });
			listed.push({ line: `${ref} ${role} ${JSON.stringify(name)}${item.value === "checked" || item.value === "unchecked" ? ` ${item.value}` : item.value !== undefined ? ` = ${JSON.stringify(item.value)}` : ""}${item.disabled ? " disabled" : ""}`, chrome: Boolean(item.chrome) });
		}
		this.refs.set(tab, refs);
		// maxCharacters covers the text and the elements together. The elements get what the text leaves, and at least half;
		// when they don't all fit, the site's header, menus, sidebar and footer go first, then those last on the page. Every
		// element keeps its ref, so a step can still name one that was left out.
		const text = String(page?.text ?? ""), size = (line: string) => line.length + 3;
		const room = Math.max(maxCharacters - text.length, Math.floor(maxCharacters / 2));
		let used = listed.reduce((total, item) => total + size(item.line), 0);
		const dropped = new Set<number>();
		for (const chromeOnly of [true, false]) for (let index = listed.length - 1; index >= 0 && used > room; index--) {
			if (dropped.has(index) || (chromeOnly && !listed[index]!.chrome)) continue;
			dropped.add(index); used -= size(listed[index]!.line);
		}
		const shown = text.slice(0, Math.max(0, maxCharacters - used));
		return { url, text: shown, truncated: Boolean(page?.truncated) || shown.length < text.length, elements: listed.filter((_, index) => !dropped.has(index)).map(item => item.line), ...(dropped.size ? { moreElements: dropped.size } : {}) };
	}
	/** Records a snapshot as what the agent now knows of the page. */
	private saw(tab: string, snapshot: Snapshot) {
		this.seen.set(tab, { url: snapshot.url, lines: snapshot.text.split("\n"), elements: new Map(snapshot.elements.map(line => [line.slice(0, line.indexOf(" ")), line])) });
	}
	/**
	 * What changed since the agent last saw this page: undefined when it hasn't seen it (another address), or when the
	 * changes would say about as much as the page itself.
	 */
	private changes(tab: string, snapshot: Snapshot): UserBrowserChanges | undefined {
		const before = this.seen.get(tab);
		if (!before || before.url !== snapshot.url) return undefined;
		const pool = new Map<string, number>();
		for (const line of before.lines) pool.set(line, (pool.get(line) ?? 0) + 1);
		const added: string[] = [];
		for (const line of snapshot.text.split("\n")) { const left = pool.get(line) ?? 0; if (left) pool.set(line, left - 1); else if (line.trim()) added.push(line); }
		const removed = before.lines.filter(line => { const left = pool.get(line) ?? 0; if (!left || !line.trim()) return false; pool.set(line, left - 1); return true; });
		const now = new Set<string>();
		const elements = snapshot.elements.filter(line => { const ref = line.slice(0, line.indexOf(" ")); now.add(ref); return before.elements.get(ref) !== line; });
		// An element left out of this answer for room is still on the page (it still has a ref), so it isn't gone.
		const present = this.refs.get(tab);
		const gone = [...before.elements.keys()].filter(ref => !now.has(ref) && !present?.has(ref));
		const changes: UserBrowserChanges = { ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}), ...(elements.length ? { elements } : {}), ...(gone.length ? { gone } : {}) };
		return JSON.stringify(changes).length > JSON.stringify({ text: snapshot.text, elements: snapshot.elements }).length * 0.7 ? undefined : changes;
	}
	/**
	 * Another page of the site the agent last saw: the page without what it shares with that one. Each run of three or
	 * more lines the last page had too, in the same order (the header, menus, the footer), becomes one line saying how
	 * many, and elements it saw there (same ref, role, name and value) are counted in kept. Undefined when that leaves
	 * out too little to matter.
	 */
	private samePageParts(tab: string, snapshot: Snapshot) {
		const before = this.seen.get(tab);
		if (!before || before.url === snapshot.url || origin(before.url) !== origin(snapshot.url)) return undefined;
		const lines = snapshot.text.split("\n"), at = new Map<string, number[]>();
		for (const [index, line] of before.lines.entries()) { const list = at.get(line) ?? []; if (list.length < 50) list.push(index); at.set(line, list); }
		const out: string[] = [];
		for (let index = 0; index < lines.length;) {
			let run = 0;
			for (const start of at.get(lines[index]!) ?? []) { let length = 0; while (index + length < lines.length && start + length < before.lines.length && lines[index + length] === before.lines[start + length]) length++; run = Math.max(run, length); }
			if (run >= 3 && lines.slice(index, index + run).join("").length >= 60) { out.push(`[${run} lines as on the last page]`); index += run; }
			else out.push(lines[index++]!);
		}
		const text = out.join("\n");
		const elements = snapshot.elements.filter(line => before.elements.get(line.slice(0, line.indexOf(" "))) !== line);
		const parts = { text, truncated: snapshot.truncated, elements, kept: snapshot.elements.length - elements.length, ...(snapshot.moreElements ? { moreElements: snapshot.moreElements } : {}) };
		return JSON.stringify(parts).length > JSON.stringify({ text: snapshot.text, elements: snapshot.elements }).length * 0.7 ? undefined : parts;
	}
	/**
	 * Lets the page catch up after an action, so the agent sees its result. A tab in the background draws a frame only
	 * when asked, and scroll-triggered loading and observers wait for one, so two tiny captures ask (focus emulation
	 * makes such a tab say it is visible, so this can't tell). Then the page's own requests since the action get up to
	 * 2.5 s to finish, and if there were any, the page up to 1.5 s more to show what they brought.
	 */
	private async catchUp(tab: string, since: number) {
		if (this.dialogs.has(tab)) return;
		for (const delay of [0, 200]) void sleep(delay).then(() => this.cdp(tab, "Page.captureScreenshot", { format: "jpeg", quality: 1 }, 1500)).catch(() => undefined);
		const requests = () => { const network = this.networks.get(tab); return network ? network.order.map(id => network.byId.get(id)!).filter(item => item && item.at >= since && (item.type === "Fetch" || item.type === "XHR")) : []; };
		// Counted in 100 ms polls rather than by the clock, which tests hold still.
		for (let poll = 0, quiet = 0; poll < 25 && quiet < 4 && !this.dialogs.has(tab); poll++) {
			quiet = requests().some(item => item.status === undefined && !item.failed) ? 0 : quiet + 1;
			if (quiet < 4) await sleep(100);
		}
		if (requests().length && !this.dialogs.has(tab)) await this.run(tab, "new Promise(done => { let timer; const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(() => { observer.disconnect(); done(true); }, 200); }); observer.observe(document, { subtree: true, childList: true, characterData: true }); setTimeout(() => { observer.disconnect(); done(false); }, 1500); })", 3000).catch(() => undefined);
	}
	/** The ref of the one element with this name (and role): exact names first, then names that contain it. Looks again after a fresh snapshot. */
	private async named(tab: string, name: string, role: string | undefined) {
		const lower = name.toLowerCase(), wanted = role?.toLowerCase();
		const find = () => {
			const entries = [...this.refs.get(tab) ?? []].filter(([, item]) => !wanted || item.role.toLowerCase() === wanted);
			const exact = entries.filter(([, item]) => item.name.toLowerCase() === lower);
			return exact.length ? exact : entries.filter(([, item]) => item.name.toLowerCase().includes(lower));
		};
		let matches = find();
		if (matches.length !== 1) { await this.snapshotOf(tab, 100); matches = find(); }
		if (matches.length === 1) return matches[0]![0];
		// No listed element has the name: the one element on the page showing that text (a menu label made of a plain
		// span, say) gets a ref of its own.
		if (!matches.length && !role) {
			const shown = await this.element(tab, textTargetScript(name)).catch(() => undefined) as { selector?: string; name?: string; count?: number } | string | undefined;
			if (shown && typeof shown === "object" && shown.selector) {
				const ids = this.refIds.get(tab), refs = this.refs.get(tab);
				if (ids && refs) {
					let ref = ids.bySelector.get(shown.selector);
					if (!ref) { ref = `e${ids.next++}`; ids.bySelector.set(shown.selector, ref); }
					refs.set(ref, { selector: shown.selector, role: "text", name: shown.name ?? name });
					return ref;
				}
			}
			if (shown && typeof shown === "object" && (shown.count ?? 0) > 1) throw new Error(`No element is named ${quoted(name)}, and ${shown.count} places on the page show that text. Take a user_browser_snapshot and use a ref or selector.`);
		}
		if (!matches.length) throw new Error(`No element is named ${quoted(name)}${role ? ` with role ${role}` : ""}. Take a user_browser_snapshot to see the names.`);
		throw new Error(`${matches.length} elements are named ${quoted(name)}: ${matches.slice(0, 5).map(([ref, item]) => `${ref} (${item.role} ${quoted(item.name)})`).join(", ")}. Pass role, or a ref.`);
	}
	private allowed(url: string) {
		const sites = this.options.preferences().allowedSites;
		if (!siteAllowed(url, sites)) throw new Error(`That address is not on an allowed site. The person allows: ${sites.join(", ")} (Settings → Browser → Your browser).`);
		return sites;
	}

	private actLabel(tab: string, request: UserBrowserAct) {
		const element = request.ref || request.selector ? ` ${this.describe(tab, request)}` : "";
		switch (request.action) {
			case "hover": return `hovering over${element}`;
			case "select": return `choosing ${request.values!.map(quoted).join(", ")} in${element}`;
			case "press": return `pressing ${[...request.modifiers ?? [], request.key].join("+")}`;
			case "scroll": return "scrolling";
			case "drag": return `dragging${element} onto ${this.describe(tab, { ref: request.targetRef, selector: request.targetSelector })}`;
			case "dialog": return request.accept ? "accepting the page's dialog" : "dismissing the page's dialog";
		}
	}

	/**
	 * The tools for one chat. handoffWaitMs caps how long one user_browser_handoff call waits (it then answers "waiting"
	 * and the next call waits on the same card), for apps whose tool calls time out sooner than people sign in.
	 */
	forChat(chatId: string, options: { handoffWaitMs?: number } = {}): UserBrowserTools {
		const tools: UserBrowserTools = {
			tabs: async () => this.tabs(chatId),
			open: async request => {
				const sites = this.allowed(request.url);
				// Without a tabId it goes to the chat's last tab, unless that tab is waiting for the person (it's theirs until they
				// finish): then it opens a new one.
				const last = this.lastTab.get(chatId), existing = request.newTab ? undefined : request.tabId ?? (last && !this.handoffs.has(last) ? last : undefined);
				if (existing) {
					const tab = await this.target(chatId, existing);
					return this.acting(tab, `opening ${userBrowserSite(request.url) ?? request.url}`, async () => {
						this.refs.delete(tab); this.worlds.delete(tab);
						const since = this.now();
						await this.cdp(tab, "Page.navigate", { url: request.url });
						await this.settle(tab, request.timeoutMs, 300);
						await this.catchUp(tab, since);
						return this.page(tab);
					});
				}
				const connection = this.options.bridge.connection(request.browser);
				const preferences = this.options.preferences(), title = this.options.chatTitle(chatId).replace(/\s+/g, " ").trim().slice(0, 40) || "Agent";
				const since = this.now();
				const opened = await connection.request("open", { url: request.url, chat: chatId, group: `Phaseo: ${title}`, allowed: sites, collapse: preferences.collapseGroups }) as ExtensionTab;
				const tab = `${connection.name}:${opened.id}`;
				this.owners.set(tab, chatId); this.opened.add(tab); this.lastTab.set(chatId, tab); this.lastUsed.set(tab, this.now());
				await this.enable(tab);
				return this.acting(tab, `opening ${userBrowserSite(request.url) ?? request.url}`, async () => { await this.settle(tab, request.timeoutMs, 300); await this.catchUp(tab, since); return this.page(tab); });
			},
			snapshot: async request => {
				const tab = await this.target(chatId, request.tabId);
				// find: only the lines that contain the text (with the line either side) and the elements whose line does, from
				// the whole page, so one part of a long page can be read without the rest.
				if (request.find) {
					const { text, elements } = await this.snapshotOf(tab, 1_000_000), needle = request.find.toLowerCase();
					const lines = text.split("\n"), keep = new Set<number>();
					lines.forEach((line, index) => { if (line.toLowerCase().includes(needle)) for (const near of [index - 1, index, index + 1]) if (near >= 0 && near < lines.length) keep.add(near); });
					const parts: string[] = []; let last = -2;
					for (const index of [...keep].sort((a, b) => a - b)) { if (index > last + 1 && parts.length) parts.push("…"); parts.push(lines[index]!); last = index; }
					const found = parts.join("\n"), matching = elements.filter(line => line.toLowerCase().includes(needle));
					return { ...await this.page(tab), find: request.find, matches: lines.filter(line => line.toLowerCase().includes(needle)).length, text: found.slice(0, request.maxCharacters), truncated: found.length > request.maxCharacters, elements: matching };
				}
				const { url, ...snapshot } = await this.snapshotOf(tab, request.maxCharacters);
				this.saw(tab, { url, ...snapshot });
				return { ...await this.page(tab), ...snapshot };
			},
			click: async request => {
				const tab = await this.target(chatId, request.tabId), selector = this.selector(tab, request);
				const kind = request.button === "right" ? "right" : request.clicks === 2 ? "double" : "click";
				return this.acting(tab, `${kind === "double" ? "double-clicking" : kind === "right" ? "right-clicking" : "clicking"} ${this.describe(tab, request)}`, async () => {
					const point = await this.point(tab, selector), since = this.now();
					if (await this.orDialog(tab, await this.visible(tab) ? this.click(tab, point, kind) : this.element(tab, domPointerScript(selector, kind)))) return this.page(tab);
					await this.settle(tab, request.timeoutMs, 300);
					await this.catchUp(tab, since);
					return this.page(tab);
				}, selector);
			},
			type: async request => {
				const tab = await this.target(chatId, request.tabId), selector = this.selector(tab, request);
				return this.acting(tab, `typing into ${this.describe(tab, request)}`, async () => {
					const point = await this.point(tab, selector), since = this.now();
					if (!point.editable) throw new Error("That element does not take text. Use user_browser_click for buttons, links, checkboxes and menus.");
					const visible = await this.visible(tab);
					if (await this.orDialog(tab, (async () => {
						if (visible) {
							await this.click(tab, point);
							if (request.clear) await this.run(tab, selectContentsScript(selector));
							if (request.text) await this.cdp(tab, "Input.insertText", { text: request.text });
							if (request.submit) await this.press(tab, "Enter");
						} else {
							await this.element(tab, domTypeScript(selector, request.text, request.clear));
							if (request.submit) await this.element(tab, domSubmitScript(selector));
						}
					})())) return this.page(tab);
					await this.settle(tab, request.timeoutMs, request.submit ? 500 : 0);
					if (request.submit) await this.catchUp(tab, since);
					return this.page(tab);
				}, selector);
			},
			act: async request => {
				const tab = await this.target(chatId, request.tabId, request.action === "dialog");
				const selector = request.ref || request.selector ? this.selector(tab, request) : undefined;
				return this.acting(tab, this.actLabel(tab, request), async () => {
					let selected: string[] | undefined;
					const since = this.now();
					const visible = request.action === "dialog" ? false : await this.visible(tab);
					const perform = (async () => {
						switch (request.action) {
							case "hover": { const selector = this.selector(tab, request); if (visible) await this.mouse(tab, "mouseMoved", await this.point(tab, selector)); else await this.element(tab, domPointerScript(selector, "hover")); break; }
							case "select": selected = (await this.element(tab, selectScript(this.selector(tab, request), request.values!)) as { selected: string[] }).selected; break;
							case "press": {
								if (request.ref || request.selector) await this.element(tab, focusScript(this.selector(tab, request)));
								if (visible) await this.press(tab, request.key!, request.modifiers); else await this.element(tab, domKeyScript(request.key!, request.modifiers ?? []));
								break;
							}
							case "scroll": await this.element(tab, scrollScript(request.ref || request.selector ? this.selector(tab, request) : undefined, request.deltaX ?? 0, request.deltaY ?? 0)); break;
							case "drag": {
								const from = this.selector(tab, request), to = this.selector(tab, { ref: request.targetRef, selector: request.targetSelector });
								if (visible) {
									const start = await this.point(tab, from), end = await this.point(tab, to);
									await this.mouse(tab, "mouseMoved", start); await this.mouse(tab, "mousePressed", start, { button: "left", buttons: 1, clickCount: 1 });
									for (let step = 1; step <= 10; step++) await this.mouse(tab, "mouseMoved", { x: Math.round(start.x + (end.x - start.x) * step / 10), y: Math.round(start.y + (end.y - start.y) * step / 10) }, { button: "left", buttons: 1 });
									await this.mouse(tab, "mouseReleased", end, { button: "left", buttons: 0, clickCount: 1 });
								} else await this.element(tab, domDragScript(from, to));
								break;
							}
							case "dialog": {
								if (!this.dialogs.has(tab)) throw new Error("The page is not showing a dialog.");
								await this.cdp(tab, "Page.handleJavaScriptDialog", { accept: request.accept, ...(request.promptText !== undefined ? { promptText: request.promptText } : {}) });
								this.dialogs.delete(tab);
								break;
							}
						}
					})();
					// Answering a dialog is the one action that starts with one showing.
					if (request.action === "dialog") await perform;
					else if (await this.orDialog(tab, perform)) return this.page(tab);
					await this.settle(tab, request.timeoutMs, request.action === "press" ? 300 : 0);
					if (request.action === "press" || request.action === "scroll" || request.action === "select" || request.action === "dialog") await this.catchUp(tab, since);
					return { ...await this.page(tab), ...(selected ? { selected } : {}) };
				}, selector);
			},
			waitFor: async request => {
				const tab = await this.target(chatId, request.tabId);
				const selector = request.ref || request.selector ? this.selector(tab, request) : undefined;
				const deadline = this.now() + request.timeoutMs;
				let missing: string;
				for (;;) {
					const url = request.url ? String(await this.run(tab, "location.href", 3000).catch(() => "")) : "";
					missing = request.url && !url.includes(request.url) ? "url" : "";
					if (!missing && (selector || request.text)) {
						const result = await this.element(tab, waitScript(selector, request.state, request.text)).catch(error => { if (error instanceof Error && error.message.includes("not valid CSS")) throw error; return { navigating: true }; }) as Record<string, unknown>;
						missing = result.selector === false ? "selector" : result.text === false ? "text" : result.navigating ? "page" : "";
					}
					if (!missing || this.now() >= deadline) break;
					await sleep(150);
				}
				if (missing) throw new Error(`Timed out after ${request.timeoutMs} ms waiting for ${missing === "url" ? `the address to contain ${JSON.stringify(request.url)}` : missing === "selector" ? `the element to be ${request.state}` : missing === "text" ? `the text ${JSON.stringify(request.text)}` : "the page to load"}.`);
				return this.page(tab);
			},
			evaluate: async request => {
				const tab = await this.target(chatId, request.tabId);
				return this.acting(tab, "running a script", async () => {
					// replMode allows statements and top-level await; DevTools evaluation is not subject to the page's script policy.
					const result = await this.cdp<Evaluated>(tab, "Runtime.evaluate", { expression: request.expression, replMode: true, awaitPromise: true, returnByValue: true, userGesture: true, timeout: request.timeoutMs }, request.timeoutMs + 2000);
					if (result.exceptionDetails) throw new Error(`The page threw: ${(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "an error").slice(0, 2000)}`);
					const value = result.result && "value" in result.result ? result.result.value : result.result?.type === "undefined" ? null : result.result?.description ?? null;
					return { ...await this.page(tab), ...boundedValue(value, browserAgentDefaults.evaluateBytes) };
				});
			},
			screenshot: async request => {
				const tab = await this.target(chatId, request.tabId, true);
				let shot: { data: string };
				// A tab in the background may not draw a frame until asked again, so tiny captures nudge it while this one waits.
				let done = false;
				void (async () => {
					for (const delay of [500, 1000, 1500, 2000, 3000]) {
						await sleep(delay);
						if (done) return;
						void this.cdp(tab, "Page.captureScreenshot", { format: "jpeg", quality: 1 }, 5000).catch(() => undefined);
					}
				})();
				try { shot = await this.cdp<{ data: string }>(tab, "Page.captureScreenshot", { format: "jpeg", quality: 70, fromSurface: true }, 15_000); }
				catch { throw new Error("The browser did not capture the tab. Use user_browser_snapshot to read it."); }
				finally { done = true; }
				return { ...await this.page(tab), image: { mimeType: "image/jpeg" as const, data: shot.data } };
			},
			console: async request => {
				const tab = await this.target(chatId, request.tabId, true);
				const entries = (this.consoles.get(tab) ?? []).slice(-userBrowserDefaults.returnedEntries);
				if (request.clear) this.consoles.delete(tab);
				return { ...await this.page(tab), entries };
			},
			network: async request => {
				const tab = await this.target(chatId, request.tabId, true);
				const network = this.networks.get(tab), filter = request.filter?.toLowerCase();
				const requests = (network ? network.order.map(id => network.byId.get(id)!).filter(Boolean) : []).filter(item => !filter || item.url.toLowerCase().includes(filter)).slice(-userBrowserDefaults.returnedEntries);
				if (request.clear) this.networks.delete(tab);
				return { ...await this.page(tab), requests };
			},
			handoff: async (request, signal) => {
				const tab = await this.target(chatId, request.tabId, true, true);
				// The handoff may have ended between two calls; otherwise wait on the card already showing, or show one.
				const ended = this.handoffsEnded.get(tab);
				this.handoffsEnded.delete(tab);
				if (ended instanceof Error) throw ended;
				const handoff = ended ? undefined : this.handoffs.get(tab) ?? this.handOff(tab, request.reason);
				let outcome: HandoffOutcome | "waiting" = ended ?? "waiting";
				if (handoff) {
					handoff.waiters++;
					try {
						outcome = await new Promise<HandoffOutcome | "waiting">((resolve, reject) => {
							// Stopping the chat ends the handoff; a call that stops waiting ("waiting") leaves it up.
							const abort = () => handoff.end(new Error("Stopped."));
							const settle = (finish: () => void) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); finish(); };
							const timer = options.handoffWaitMs ? setTimeout(() => settle(() => resolve("waiting")), options.handoffWaitMs) : undefined;
							signal?.addEventListener("abort", abort, { once: true });
							handoff.done.then(value => settle(() => resolve(value)), (error: unknown) => settle(() => reject(error)));
						});
					} finally { handoff.waiters--; }
				}
				this.lastUsed.set(tab, this.now());
				if (outcome === "waiting") return { ...await this.page(tab), outcome, note: "The person hasn't finished yet. Call user_browser_handoff again with this tabId to keep waiting; the card stays up." };
				this.refs.delete(tab); this.worlds.delete(tab);
				return { ...await this.page(tab), outcome };
			},
			close: async request => {
				const owner = this.owners.get(request.tabId);
				if (owner !== chatId) throw new Error("This chat has no tab with that id; see user_browser_tabs.");
				const result = await this.request(request.tabId, "close") as { returned?: boolean };
				this.forget(request.tabId);
				return result?.returned ? { tabId: request.tabId, returned: true as const } : { tabId: request.tabId, closed: true as const };
			},
			upload: async request => {
				const tab = await this.target(chatId, request.tabId), selector = this.selector(tab, request);
				let total = 0;
				const files = await Promise.all(request.paths.map(async file => {
					if (!path.isAbsolute(file)) throw new Error(`${file} is not an absolute path.`);
					const info = await stat(file).catch(() => undefined);
					if (!info?.isFile()) throw new Error(`${file} is not a file.`);
					total += info.size;
					return file;
				}));
				if (total > userBrowserDefaults.uploadBytes) throw new Error(`Those files are ${Math.ceil(total / 1024 / 1024)} MB; upload up to ${userBrowserDefaults.uploadBytes / 1024 / 1024} MB at a time.`);
				return this.acting(tab, `attaching ${files.map(file => quoted(path.basename(file))).join(", ")} to ${this.describe(tab, request)}`, async () => {
					// DevTools hands the browser the paths (it needs "Allow access to file URLs" on the extension); otherwise the
					// files' bytes go into the page, as if chosen in the file picker.
					let direct = false;
					try { await this.cdp(tab, "DOM.setFileInputFiles", { objectId: await this.objectFor(tab, fileInputScript(selector)), files }); direct = true; }
					catch (error) { if (error instanceof Error && /not a file input|selector|No element|elements match/.test(error.message)) throw error; }
					if (!direct) {
						if (total > pageUploadBytes) throw new Error(`Files over ${pageUploadBytes / 1024 / 1024} MB need "Allow access to file URLs" turned on for the Phaseo extension (the browser's extension details page).`);
						const payload = await Promise.all(files.map(async file => ({ name: path.basename(file), type: mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream", data: (await readFile(file)).toString("base64") })));
						await this.element(tab, attachScript(selector, payload));
					}
					await this.settle(tab, request.timeoutMs, 200);
					return { ...await this.page(tab), files: files.map(file => path.basename(file)) };
				}, selector);
			},
			downloads: async request => {
				if (request.tabId) await this.target(chatId, request.tabId, true);
				const all = [...this.downloads.get(chatId)?.values() ?? []];
				return { downloads: request.tabId ? all.filter(item => item.tabId === request.tabId) : all };
			},
			sites: async (tool, raw) => {
				const input = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}, sites = new Set<string>();
				const add = (url: unknown) => { const site = typeof url === "string" ? userBrowserSite(url) : undefined; if (site) sites.add(site); };
				const current = async () => { const tab = typeof input.tabId === "string" ? input.tabId : this.lastTab.get(chatId); if (tab) add(await this.tabUrl(tab)); };
				if (tool === "user_browser_open") add(input.url);
				else if (tool === "user_browser_run") {
					const steps = Array.isArray(input.steps) ? input.steps as Record<string, unknown>[] : [];
					// Steps before the first open act on the tab as it is now; each open adds the site it goes to.
					if (!steps.length || steps[0]?.action !== "open") await current();
					for (const step of steps) if (step?.action === "open") add(step.url);
				} else await current();
				return [...sites];
			},
			blocked: (tool, raw) => {
				const sites = this.options.preferences().allowedSites, input = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
				const urls = tool === "user_browser_open" ? [input.url] : tool === "user_browser_run" && Array.isArray(input.steps) ? (input.steps as Record<string, unknown>[]).filter(step => step?.action === "open").map(step => step.url) : [];
				return sites.length > 0 && urls.some(url => typeof url === "string" && !siteAllowed(url, sites));
			},
			run: async request => {
				// Refused whole, before any step, if it would open a site the person doesn't allow.
				for (const step of request.steps) if (step.action === "open") this.allowed(String(step.url));
				// The run acts only on the sites it was approved for: a step that finds the page moved to another site stops it.
				const approved = new Set(await tools.sites("user_browser_run", request));
				let tab = request.tabId ?? this.lastTab.get(chatId);
				const results: UserBrowserStepResult[] = [];
				// A step names the address it ends on only when it moved there.
				let lastUrl = tab ? this.seen.get(tab)?.url ?? await this.tabUrl(tab) : undefined;
				for (const step of request.steps) {
					const action = step.action, fields = { ...step } as Record<string, unknown>;
					delete fields.action; delete fields.name; delete fields.role; delete fields.targetName;
					try {
						if (action !== "open") {
							if (!tab) throw new Error("There is no tab yet: start with an open step, or pass tabId.");
							const site = userBrowserSite(await this.tabUrl(tab));
							if (site && approved.size && !approved.has(site)) throw new Error(`The page is now on ${site}, which this run was not approved for. Continue with another user_browser_run from there.`);
							tab = await this.target(chatId, tab);
						}
						const onTab = tab ? { tabId: tab } : {};
						if (step.name) fields.ref = await this.named(tab!, step.name, step.role);
						if (step.targetName) fields.targetRef = await this.named(tab!, step.targetName, undefined);
						let result: UserBrowserPage & { selected?: string[] };
						switch (action) {
							// An open on the tab the run fell back to, while it waits for the person, opens a new tab instead.
							case "open": result = await tools.open({ ...fields, ...(tab && !(tab !== request.tabId && this.handoffs.has(tab)) ? onTab : {}) } as Parameters<UserBrowserTools["open"]>[0]); tab = result.tabId; break;
							case "click": result = await tools.click({ ...fields, ...onTab } as Parameters<UserBrowserTools["click"]>[0]); break;
							case "type": result = await tools.type({ ...fields, ...onTab } as Parameters<UserBrowserTools["type"]>[0]); break;
							case "wait_for": result = await tools.waitFor({ ...fields, ...onTab } as Parameters<UserBrowserTools["waitFor"]>[0]); break;
							// Only refreshes the refs: the run's answer carries the page as it ends.
							case "snapshot": await this.snapshotOf(tab!, Number(fields.maxCharacters) || browserAgentDefaults.snapshotCharacters); result = await this.page(tab!); break;
							default: result = await tools.act({ ...fields, action, ...onTab } as Parameters<UserBrowserTools["act"]>[0]);
						}
						const moved = result.url !== lastUrl;
						lastUrl = result.url;
						results.push({ action, ok: true, ...(fields.ref ? { ref: String(fields.ref) } : {}), ...(moved ? { url: result.url } : {}), ...(result.selected ? { selected: result.selected } : {}) });
					} catch (error) {
						results.push({ action, ok: false, error: error instanceof Error ? error.message : "Failed." });
						break;
					}
				}
				const completed = results.filter(item => item.ok).length;
				if (!tab) return { tabId: "", browser: "", url: "", title: "", completed, steps: results };
				const page = await this.page(tab);
				if (!request.snapshot || this.dialogs.has(tab) || this.handoffs.has(tab)) return { ...page, completed, steps: results };
				const { url, ...snapshot } = await this.snapshotOf(tab, request.maxCharacters);
				const changes = this.changes(tab, { url, ...snapshot }), parts = changes ? undefined : this.samePageParts(tab, { url, ...snapshot });
				this.saw(tab, { url, ...snapshot });
				if (!changes) return { ...page, completed, steps: results, snapshot: parts ?? snapshot };
				return Object.keys(changes).length ? { ...page, completed, steps: results, changes } : { ...page, completed, steps: results, unchanged: true as const };
			},
		};
		return tools;
	}
}
