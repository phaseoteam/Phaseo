import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { UserBrowserTools } from "../shared/userBrowser";
import type { YourBrowserOtherApps } from "../shared/yourBrowser";
import { BrowserBridge, handshake, normalizeCode, type PairedBrowser } from "./browserBridge";
import { OtherApps, type OtherApp, userBrowserMcpHandler } from "./userBrowserMcp";
import { userBrowserTools } from "./threadTools";

const origin = "chrome-extension://test-extension";
let port = 48600 + Math.floor(Math.random() * 300);
const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

async function started() {
	const saved: { list: PairedBrowser[] } = { list: [] };
	const bridge = new BrowserBridge({ load: async () => saved.list, save: async list => { saved.list = list; } }, { origins: [origin], ports: [port++] });
	await bridge.start();
	closers.push(() => bridge.close());
	return bridge;
}
/** The MCP server on the bridge's port, with a fake browser whose calls are recorded. */
async function server(mode: YourBrowserOtherApps, given?: OtherApps) {
	const apps = given ?? new OtherApps([], { save: () => {}, changed: () => {} });
	const bridge = await started();
	const state = { mode, calls: [] as string[] };
	const record = (name: string) => async () => { state.calls.push(name); return { tabId: "chrome:1", browser: "chrome", url: "https://example.test/", title: "Example" }; };
	const tools = { tabs: async () => { state.calls.push("tabs"); return []; }, open: record("open"), snapshot: async () => ({ ...await record("snapshot")(), text: "Hi", truncated: false, elements: [] }), evaluate: record("evaluate"), upload: record("upload") } as unknown as UserBrowserTools;
	bridge.onHttp = userBrowserMcpHandler({ tools: () => tools, mode: () => state.mode, apps });
	const token = given ? "" : apps.create().token;
	return { bridge, state, apps, token, url: `http://127.0.0.1:${bridge.port}/mcp` };
}
const rpc = (method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
let bearer = "";
async function call(url: string, body: string, headers: Record<string, string> = {}) {
	const response = await fetch(url, { method: "POST", body, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}`, ...headers } });
	return { status: response.status, json: response.status === 200 ? await response.json() as { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } } : undefined };
}

describe("Your browser for other apps", () => {
	it("lets only Phaseo's own chats fetch a code a site emails the person", async () => {
		const { url, token } = await server("act");
		bearer = token;
		const listed = (await call(url, rpc("tools/list"))).json?.result?.tools as { name: string; description: string }[];
		const external = listed.find(tool => tool.name === "user_browser_type")!.description;
		expect(external).toContain("never one you guessed");
		expect(external).not.toContain("emailed");
		const own = userBrowserTools({} as UserBrowserTools, { images: true, emailCodes: true }).find(tool => tool.id === "user_browser_type")!.description;
		expect(own).toContain("emailed it to them");
	});
	it("gives each app its own token, names it from what it sends when it connects, and removes it on its own", async () => {
		let now = 1_000_000, saved: OtherApp[] = [], changes = 0;
		const apps = new OtherApps([], { save: list => { saved = list; }, changed: () => { changes++; }, now: () => now });
		const { url } = await server("read", apps);
		// No app yet: nothing listens.
		expect((await call(url, rpc("tools/list"))).status).toBe(404);
		const claude = apps.create(); now += 1000;
		const codex = apps.create();
		expect(claude.token).not.toBe(codex.token);
		// Not used yet: listed without a name, newest first, and never with its token.
		expect(apps.list()).toEqual([{ id: codex.id, createdAt: now }, { id: claude.id, createdAt: now - 1000 }]);
		const hello = (token: string, name: string) => { bearer = token; return call(url, rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "2.1.0" } })); };
		expect((await hello("x".repeat(43), "sneaky")).status).toBe(401);
		now += 60_000;
		expect((await hello(claude.token, "claude-code")).status).toBe(200);
		expect(apps.list()).toEqual([{ id: codex.id, createdAt: 1_001_000 }, { id: claude.id, createdAt: 1_000_000, name: "Claude Code", version: "2.1.0", lastUsed: now }]);
		now += 60_000;
		await hello(codex.token, "codex-mcp-client");
		// A later call is put down to the app whose token it carries.
		now += 60_000;
		bearer = claude.token;
		await call(url, rpc("tools/list"));
		expect(apps.list().map(app => [app.name, app.lastUsed])).toEqual([["Claude Code", now], ["Codex", now - 60_000]]);
		expect(saved.every(app => app.token.length >= 32)).toBe(true);
		const before = changes;
		apps.remove(codex.id);
		expect(changes).toBe(before + 1);
		bearer = codex.token;
		expect((await call(url, rpc("tools/list"))).status).toBe(401);
		bearer = claude.token;
		expect((await call(url, rpc("tools/list"))).status).toBe(200);
		// A copied setup nobody used goes after a day; used ones stay.
		const unused = apps.create();
		now += 25 * 60 * 60_000;
		expect(apps.list().map(app => app.id)).toEqual([claude.id]);
		expect(unused.id).not.toBe(claude.id);
	});

	it("is off until the person allows it, and then needs an app's token", async () => {
		const { url, state, token } = await server("off");
		bearer = token;
		expect((await call(url, rpc("tools/list"))).status).toBe(404);
		state.mode = "read";
		expect((await call(url, rpc("tools/list"), { authorization: "Bearer wrong-token!" })).status).toBe(401);
		expect((await call(url, rpc("tools/list"), { authorization: "" })).status).toBe(401);
		// A web page can't use it: browsers send an Origin.
		expect((await call(url, rpc("tools/list"), { origin: "https://evil.test" })).status).toBe(401);
		expect((await call(url, rpc("tools/list"))).status).toBe(200);
	});

	it("offers reading in read mode and acting in act mode, never scripts or uploads", async () => {
		const { url, state, token } = await server("read");
		bearer = token;
		const names = async () => (await call(url, rpc("tools/list"))).json!.result!.tools!.map(tool => tool.name);
		const read = await names();
		expect(read).toEqual(expect.arrayContaining(["user_browser_tabs", "user_browser_snapshot", "user_browser_handoff"]));
		expect(read).not.toContain("user_browser_open");
		const refused = await call(url, rpc("tools/call", { name: "user_browser_open", arguments: { url: "https://example.test/" } }));
		expect(refused.json!.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("doesn't let other apps") }] });
		state.mode = "act";
		const act = await names();
		expect(act).toEqual(expect.arrayContaining(["user_browser_open", "user_browser_click", "user_browser_run"]));
		expect(act).not.toContain("user_browser_evaluate");
		expect(act).not.toContain("user_browser_upload");
		const opened = await call(url, rpc("tools/call", { name: "user_browser_open", arguments: { url: "https://example.test/" } }));
		expect(JSON.parse(opened.json!.result!.content![0]!.text)).toMatchObject({ tabId: "chrome:1" });
		expect(state.calls).toEqual(["open"]);
		// Arguments are checked as in Phaseo.
		const bad = await call(url, rpc("tools/call", { name: "user_browser_open", arguments: { url: "file:///etc/passwd" } }));
		expect(bad.json!.result!.isError).toBe(true);
		expect((await call(url, rpc("tools/call", { name: "user_browser_evaluate", arguments: { expression: "1" } }))).json!.result!.isError).toBe(true);
		expect(state.calls).toEqual(["open"]);
	});

	it("shares its port with the extension's socket, which still needs the extension's origin and reports its version", async () => {
		const bridge = await started();
		const { code } = bridge.pair();
		const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/`, { headers: { origin } });
		closers.push(() => ws.close());
		const messages: Record<string, unknown>[] = [];
		ws.on("message", raw => messages.push(JSON.parse(String(raw))));
		await new Promise(resolve => ws.once("open", resolve));
		const nonce = randomBytes(24).toString("base64"), secret = normalizeCode(code);
		ws.send(JSON.stringify({ type: "hello", nonce, mode: "pair", browser: "edge", version: "0.3.0" }));
		const wait = async (type: string) => { for (let index = 0; index < 250; index++) { const found = messages.find(message => message.type === type); if (found) return found; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error(`No ${type}.`); };
		const challenge = await wait("challenge") as { nonce: string };
		ws.send(JSON.stringify({ type: "auth", proof: handshake.clientProof(secret, nonce, challenge.nonce) }));
		await wait("ready");
		expect(bridge.status().browsers).toEqual([expect.objectContaining({ name: "edge", connected: true, version: "0.3.0" })]);
		// Without a handler, plain HTTP gets nothing.
		expect((await fetch(`http://127.0.0.1:${bridge.port}/mcp`, { method: "POST" })).status).toBe(404);
	});
});
