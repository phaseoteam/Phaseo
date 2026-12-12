import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { BrowserBridge, handshake, normalizeCode, type PairedBrowser } from "./browserBridge";

const origin = "chrome-extension://test-extension";
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => T | undefined | false, ms = 5000): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) { const value = read(); if (value) return value; if (Date.now() > deadline) throw new Error("Timed out."); await sleep(20); }
}
let port = 48100 + Math.floor(Math.random() * 400);
const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

function memoryStore(initial: PairedBrowser[] = []) {
	const store = { saved: initial, load: async () => store.saved, save: async (browsers: PairedBrowser[]) => { store.saved = browsers; } };
	return store;
}
async function bridge(store = memoryStore(), ports = [port++, port++]) {
	const value = new BrowserBridge(store, { origins: [origin], ports });
	await value.start();
	closers.push(() => value.close());
	return { bridge: value, store };
}

/** A client that speaks the handshake the way the extension does. */
async function client(target: number, secret: string, mode: "pair" | "key", keyId?: string, headers: Record<string, string> = { origin }) {
	const ws = new WebSocket(`ws://127.0.0.1:${target}/`, { headers });
	closers.push(() => ws.close());
	const messages: Record<string, unknown>[] = [];
	ws.on("message", raw => messages.push(JSON.parse(String(raw))));
	const opened = await new Promise<boolean>(resolve => { ws.once("open", () => resolve(true)); ws.once("error", () => resolve(false)); });
	if (!opened) return { ws, messages, rejected: true };
	const nonce = randomBytes(24).toString("base64");
	ws.send(JSON.stringify({ type: "hello", nonce, mode, browser: "edge", ...(keyId ? { keyId } : {}) }));
	const challenge = await until(() => messages.find(message => message.type === "challenge" || message.type === "error"));
	if (challenge.type === "error") return { ws, messages, error: String(challenge.error) };
	return { ws, messages, nonce, challenge: challenge as { nonce: string; proof: string } };
}

describe("BrowserBridge", () => {
	it("lets a browser that pairs again replace its earlier pairing", async () => {
		const { bridge: value, store } = await bridge();
		const pairOnce = async (replaces?: string) => {
			const secret = normalizeCode(value.pair().code);
			const ws = new WebSocket(`ws://127.0.0.1:${value.port}/`, { headers: { origin } });
			closers.push(() => ws.close());
			const messages: Record<string, unknown>[] = [];
			ws.on("message", raw => messages.push(JSON.parse(String(raw))));
			await new Promise(resolve => ws.once("open", resolve));
			const nonce = randomBytes(24).toString("base64");
			ws.send(JSON.stringify({ type: "hello", nonce, mode: "pair", browser: "edge", ...(replaces ? { replaces } : {}) }));
			const challenge = await until(() => messages.find(message => message.type === "challenge")) as { nonce: string };
			ws.send(JSON.stringify({ type: "auth", proof: handshake.clientProof(secret, nonce, challenge.nonce) }));
			return await until(() => messages.find(message => message.type === "ready")) as { keyId: string; name: string };
		};
		const first = await pairOnce();
		const other = await pairOnce();
		expect([first.name, other.name]).toEqual(["edge", "edge-2"]);
		const again = await pairOnce(first.keyId);
		expect(again.name).toBe("edge");
		expect(store.saved.map(item => item.name).sort()).toEqual(["edge", "edge-2"]);
		expect(store.saved.some(item => item.keyId === first.keyId)).toBe(false);
	});

	it("refuses connections from any other origin", async () => {
		const { bridge: value } = await bridge();
		const result = await client(value.port!, "x", "key", undefined, { origin: "https://evil.test" });
		expect(result.rejected).toBe(true);
	});

	it("pairs with a code, proving itself first, and both sides derive the same key", async () => {
		const { bridge: value, store } = await bridge();
		expect(value.hasPaired()).toBe(false);
		const { code } = value.pair();
		const secret = normalizeCode(code);
		const result = await client(value.port!, secret, "pair");
		// Phaseo proves it knows the code before the extension says anything that depends on it.
		expect(result.challenge!.proof).toBe(handshake.serverProof(secret, result.nonce!, result.challenge!.nonce));
		result.ws.send(JSON.stringify({ type: "auth", proof: handshake.clientProof(secret, result.nonce!, result.challenge!.nonce) }));
		const ready = await until(() => result.messages.find(message => message.type === "ready")) as { keyId: string; name: string };
		expect(ready.name).toBe("edge");
		expect(store.saved).toHaveLength(1);
		expect(store.saved[0]!.key).toBe(handshake.pairedKey(code, result.nonce!, result.challenge!.nonce));
		expect(value.status().pairing).toBeUndefined();
		expect(value.status().browsers).toEqual([{ keyId: ready.keyId, name: "edge", connected: true, pairedAt: expect.any(Number) }]);
		expect(value.hasPaired()).toBe(true);
	});

	it("closes pairing after one wrong code", async () => {
		const { bridge: value } = await bridge();
		value.pair();
		const result = await client(value.port!, "WRONGCODE1", "pair");
		result.ws.send(JSON.stringify({ type: "auth", proof: handshake.clientProof("WRONGCODE1", result.nonce!, result.challenge!.nonce) }));
		await until(() => result.messages.find(message => message.type === "error"));
		expect(value.status().pairing).toBeUndefined();
		const again = await client(value.port!, "x", "pair");
		expect(again.error).toContain("Pairing is not open");
	});

	it("reconnects with the stored key, and refuses a wrong one", async () => {
		const store = memoryStore([{ keyId: "k1", key: "secret-key", name: "chrome", pairedAt: 1 }]);
		const { bridge: value } = await bridge(store);
		// A browser paired before counts from the start, connected or not.
		expect(value.hasPaired()).toBe(true);
		const bad = await client(value.port!, "secret-key", "key", "k1");
		bad.ws.send(JSON.stringify({ type: "auth", proof: "nope" }));
		await until(() => bad.messages.find(message => message.type === "error"));
		const good = await client(value.port!, "secret-key", "key", "k1");
		good.ws.send(JSON.stringify({ type: "auth", proof: handshake.clientProof("secret-key", good.nonce!, good.challenge!.nonce) }));
		await until(() => good.messages.find(message => message.type === "ready"));
		// Requests go out with ids; answers resolve them, and events reach onEvent.
		const events: unknown[] = [];
		value.onEvent = (_connection, message) => events.push(message);
		good.ws.on("message", raw => { const message = JSON.parse(String(raw)); if (message.op === "tabs") good.ws.send(JSON.stringify({ id: message.id, ok: true, result: [{ id: 7 }] })); });
		expect(await value.connection("chrome").request("tabs")).toEqual([{ id: 7 }]);
		good.ws.send(JSON.stringify({ event: "closed", tabId: 7 }));
		await until(() => events.length);
		expect(events).toEqual([{ event: "closed", tabId: 7 }]);
		await value.forget("k1");
		expect(store.saved).toEqual([]);
		expect(value.hasPaired()).toBe(false);
	});

	it("moves to the next port when one is taken", async () => {
		const taken = port++, free = port++;
		const squatter = new WebSocketServer({ host: "127.0.0.1", port: taken });
		await new Promise(resolve => squatter.once("listening", resolve));
		closers.push(() => squatter.close());
		const { bridge: value } = await bridge(memoryStore(), [taken, free]);
		expect(value.port).toBe(free);
	});
});

/** Just enough of Chrome's extension APIs to run background.js. */
function fakeChrome() {
	const local: Record<string, unknown> = {}, session: Record<string, unknown> = {};
	const listeners: Record<string, ((...args: unknown[]) => unknown)[]> = {};
	const on = (name: string) => ({ addListener: (listener: (...args: unknown[]) => unknown) => { (listeners[name] ??= []).push(listener); } });
	const area = (data: Record<string, unknown>) => ({
		get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in data).map(key => [key, structuredClone(data[key])])),
		set: async (values: Record<string, unknown>) => { Object.assign(data, structuredClone(values)); },
		remove: async (key: string) => { delete data[key]; },
	});
	const tabs = new Map<number, { id: number; windowId: number; url: string; title: string; active: boolean; incognito: boolean; groupId?: number }>();
	let nextTab = 100;
	const commands: { tabId: number; method: string; params: unknown }[] = [];
	const chrome = {
		storage: { local: area(local), session: area(session) },
		alarms: { create: () => undefined, onAlarm: on("alarm") },
		action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
		debugger: { attach: async () => undefined, detach: async () => undefined, sendCommand: async (target: { tabId: number }, method: string, params: unknown) => { commands.push({ tabId: target.tabId, method, params }); return method === "Runtime.evaluate" ? { result: { value: 2 } } : {}; }, onEvent: on("debuggerEvent"), onDetach: on("debuggerDetach") },
		tabs: {
			create: async ({ url, active }: { url: string; active: boolean }) => { const tab = { id: nextTab++, windowId: 1, url, title: "", active, incognito: false }; tabs.set(tab.id, tab); return tab; },
			get: async (id: number) => { const tab = tabs.get(id); if (!tab) throw new Error("No tab."); return tab; },
			remove: async (id: number) => { tabs.delete(id); for (const listener of listeners.removed ?? []) await listener(id); },
			update: async () => undefined, group: async () => 9, query: async () => [],
			onRemoved: on("removed"), onUpdated: on("updated"), onCreated: on("created"), onActivated: on("activated"),
		},
		tabGroups: { query: async () => [], update: async () => undefined },
		webNavigation: { onCreatedNavigationTarget: on("navigationTarget"), onDOMContentLoaded: on("domContentLoaded") },
		windows: { getLastFocused: async () => ({ id: 1, incognito: false }) },
		runtime: { id: "test", getURL: (file: string) => `chrome-extension://test/${file}`, getManifest: () => ({ version: "0.2.0" }), onMessage: on("message") },
	};
	/** Sends a message as the popup would and waits for the reply. */
	const popup = (message: unknown) => new Promise(resolve => { for (const listener of listeners.message ?? []) listener(message, { id: "test", url: "chrome-extension://test/popup.html" }, resolve); });
	return { chrome, local, session, tabs, commands, popup, listeners };
}

describe("the extension's background.js against the bridge", () => {
	it("pairs from the popup, then carries out operations only on its own tabs", async () => {
		const ports = [port++, port++];
		const { bridge: value } = await bridge(memoryStore(), ports);
		const fake = fakeChrome();
		const source = readFileSync(path.join(__dirname, "..", "..", "browser-extension", "background.js"), "utf8").replace("const PORTS = [47819, 47820, 47821, 47822, 47823];", `const PORTS = ${JSON.stringify(ports)};`);
		class OriginWebSocket extends WebSocket { constructor(url: string) { super(url, { headers: { origin } }); } }
		runInNewContext(source, { chrome: fake.chrome, WebSocket: OriginWebSocket, crypto: globalThis.crypto, TextEncoder, btoa, navigator: { userAgentData: { brands: [{ brand: "Microsoft Edge" }] } }, setTimeout, clearTimeout, console, URL, structuredClone });
		const { code } = value.pair();
		expect(await fake.popup({ type: "pair", code: code.toLowerCase() })).toEqual({ ok: true, name: "edge" });
		expect((fake.local.pairing as { keyId: string }).keyId).toBeTruthy();
		await until(() => value.status().browsers[0]?.connected);
		const edge = value.connection("edge");

		const opened = await edge.request("open", { url: "https://example.com/", chat: "chat-1", group: "Phaseo: Test", allowed: [], collapse: true }) as { id: number; lent: boolean; chat: string };
		expect(opened).toMatchObject({ lent: false, chat: "chat-1" });
		expect(await edge.request("tabs")).toEqual([expect.objectContaining({ id: opened.id, chat: "chat-1", lent: false })]);
		// Two chats opening tabs at once both keep theirs.
		const [second, third] = await Promise.all([edge.request("open", { url: "https://example.com/a", chat: "chat-2", allowed: [] }), edge.request("open", { url: "https://example.com/b", chat: "chat-3", allowed: [] })]) as { id: number }[];
		expect(Object.keys(fake.session.agentTabs as object).map(Number)).toEqual(expect.arrayContaining([opened.id, second.id, third.id]));
		for (const tab of [second, third]) await edge.request("close", { tabId: tab.id });
		await expect(edge.request("open", { url: "https://other.test/", chat: "chat-1", allowed: ["example.com"] })).rejects.toThrow("allowed sites");

		// DevTools commands reach the agent's own tab; other tabs and blocked methods are refused.
		await edge.request("cdp", { tabId: opened.id, method: "Runtime.evaluate", params: { expression: "1+1" } });
		expect(fake.commands.at(-1)).toMatchObject({ tabId: opened.id, method: "Runtime.evaluate" });
		const personal = await fake.chrome.tabs.create({ url: "https://bank.test/", active: true });
		await expect(edge.request("cdp", { tabId: personal.id, method: "Runtime.evaluate", params: {} })).rejects.toThrow("not one Phaseo opened");
		await expect(edge.request("cdp", { tabId: opened.id, method: "Network.getAllCookies" })).rejects.toThrow("not allowed");
		await expect(edge.request("cdp", { tabId: opened.id, method: "Page.navigate", params: { url: "javascript:alert(1)" } })).rejects.toThrow("Only http and https");

		// Lending a tab from the popup offers it; taking it back withdraws it.
		const events: Record<string, unknown>[] = [];
		value.onEvent = (_connection, message) => events.push(message);
		expect(await fake.popup({ type: "lend", tabId: personal.id })).toEqual({ ok: true });
		await until(() => events.find(event => event.event === "lent"));
		await edge.request("cdp", { tabId: personal.id, method: "Runtime.evaluate", params: {} });

		// A handoff waits for Continue from the popup (a real click in extension UI).
		await edge.request("handoff", { tabId: personal.id, reason: "Sign in" });
		expect(await fake.popup({ type: "status", tabId: personal.id })).toMatchObject({ connected: true, tab: { lent: true, handoff: "Sign in" } });
		expect(await fake.popup({ type: "handoff", tabId: personal.id, outcome: "continued" })).toEqual({ ok: true });
		await until(() => events.find(event => event.event === "handoff"));
		expect(events.find(event => event.event === "handoff")).toEqual({ event: "handoff", tabId: personal.id, outcome: "continued" });

		expect(await fake.popup({ type: "takeBack", tabId: personal.id })).toEqual({ ok: true });
		await expect(edge.request("cdp", { tabId: personal.id, method: "Runtime.evaluate", params: {} })).rejects.toThrow("not one Phaseo opened");

		// Closing an agent tab closes it in the browser.
		expect(await edge.request("close", { tabId: opened.id })).toEqual({ closed: true });
		expect(fake.tabs.has(opened.id)).toBe(false);
		await fake.popup({ type: "unpair" });
	});

	it("does not pair with a server that cannot prove the code", async () => {
		const ports = [port++];
		const impostor = new WebSocketServer({ host: "127.0.0.1", port: ports[0] });
		await new Promise(resolve => impostor.once("listening", resolve));
		closers.push(() => impostor.close());
		let sawAuth = false;
		impostor.on("connection", socket => socket.on("message", raw => { const message = JSON.parse(String(raw)); if (message.type === "hello") socket.send(JSON.stringify({ type: "challenge", nonce: "n".repeat(24), proof: "forged" })); if (message.type === "auth") sawAuth = true; }));
		const fake = fakeChrome();
		const source = readFileSync(path.join(__dirname, "..", "..", "browser-extension", "background.js"), "utf8").replace("const PORTS = [47819, 47820, 47821, 47822, 47823];", `const PORTS = ${JSON.stringify(ports)};`);
		runInNewContext(source, { chrome: fake.chrome, WebSocket, crypto: globalThis.crypto, TextEncoder, btoa, navigator: {}, setTimeout, clearTimeout, console, URL, structuredClone });
		expect(await fake.popup({ type: "pair", code: "ABCDE-FGHJK" })).toEqual({ ok: false, error: "Something else is using Phaseo's port." });
		expect(sawAuth).toBe(false);
		expect(fake.local.pairing).toBeUndefined();
	});
});
