import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";

/**
 * Phaseo's end of "Your browser": the Phaseo extension in Chrome, Edge or Brave connects here over a WebSocket on
 * 127.0.0.1, so it works on every platform without a native messaging host. Nothing is trusted for being local:
 * - Only the extension's own origin may connect (a web page cannot open a socket with an extension's Origin).
 * - A browser is paired once with a short code shown in Settings. Both sides prove they know the code before either
 *   trusts the other (Phaseo first, so a program squatting on the port learns nothing), and both derive the same key
 *   from it without sending it. A wrong code ends the pairing, so codes cannot be guessed one try at a time.
 * - Every later connection proves the key both ways again with fresh nonces.
 * After that the extension carries out tab operations and DevTools commands, but only on tabs Phaseo opened or the
 * person lent; userBrowser.ts decides what to do with them.
 */
export const extensionId = "hakpcacofdnnhhfjnlggfagnfijleend";
/**
 * The extension's ids: the one its manifest key gives (loaded unpacked from the app) and, once published, the stores'
 * (a store gives an extension its own id and drops the key). Only these origins may connect.
 */
export const extensionIds: readonly string[] = [
	extensionId,
	// Edge Add-ons (Partner Center product 4bb2056c-9cd5-4aeb-a72f-c24eb8814159).
	"ojegiifhmpflgdoedgoggbkdimlpnmkp",
];
export const bridgePorts = [47819, 47820, 47821, 47822, 47823] as const;
export const pairingLifetimeMs = 10 * 60_000;
const codeAlphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789";

export type PairedBrowser = { keyId: string; key: string; name: string; pairedAt: number };
/** Where paired browsers' keys are kept (the app's credential vault). */
export type PairedBrowserStore = { load: () => Promise<PairedBrowser[]>; save: (browsers: PairedBrowser[]) => Promise<void> };
type Message = { id?: number; ok?: boolean; result?: unknown; error?: string; event?: string; [key: string]: unknown };
/** A plain HTTP request on the bridge's port (anything but the extension's WebSocket), such as other apps' MCP requests. */
export type BridgeHttpHandler = (request: IncomingMessage, response: ServerResponse) => void;

const hmac = (secret: string, ...parts: string[]) => createHmac("sha256", secret).update(parts.join("|")).digest("base64");
const same = (a: unknown, b: string) => typeof a === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** A code reads the same however it is typed: case, spaces and dashes do not matter. */
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
export function newPairingCode() {
	const characters = Array.from({ length: 10 }, () => codeAlphabet[randomInt(codeAlphabet.length)]).join("");
	return `${characters.slice(0, 5)}-${characters.slice(5)}`;
}
/** The handshake both sides run; exported for tests and kept equal to the extension's background.js. */
export const handshake = {
	serverProof: (secret: string, clientNonce: string, serverNonce: string) => hmac(secret, "phaseo-server", clientNonce, serverNonce),
	clientProof: (secret: string, clientNonce: string, serverNonce: string) => hmac(secret, "phaseo-client", clientNonce, serverNonce),
	pairedKey: (code: string, clientNonce: string, serverNonce: string) => hmac(normalizeCode(code), "phaseo-key", clientNonce, serverNonce),
};

/** One authenticated browser connection: requests out, answers and events in. */
export class BridgeConnection {
	private next = 0;
	private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
	constructor(private readonly socket: WebSocket, readonly keyId: string, public key: string, public name: string, readonly browser: string, readonly version = "") {}
	receive(message: Message) {
		if (typeof message.id !== "number") return false;
		const waiting = this.pending.get(message.id);
		if (!waiting) return true;
		this.pending.delete(message.id); clearTimeout(waiting.timer);
		if (message.ok) waiting.resolve(message.result); else waiting.reject(new Error(typeof message.error === "string" ? message.error.slice(0, 1000) : "The browser refused."));
		return true;
	}
	request(op: string, fields: Record<string, unknown> = {}, timeoutMs = 30_000) {
		const id = ++this.next;
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("The browser did not answer in time.")); }, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			this.socket.send(JSON.stringify({ id, op, ...fields }), error => { if (error) { clearTimeout(timer); this.pending.delete(id); reject(new Error("The browser disconnected.")); } });
		});
	}
	closed() { for (const waiting of this.pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error("The browser disconnected.")); } this.pending.clear(); }
	close() { this.socket.close(); }
}

/** The WebSocket server, pairing and the connected browsers. Events from a browser go to onEvent with its connection. */
export class BrowserBridge {
	private server?: WebSocketServer;
	private http?: Server;
	private paired: PairedBrowser[] = [];
	private loaded?: Promise<void>;
	private pairing?: { code: string; expiresAt: number };
	private readonly connections = new Map<string, BridgeConnection>();
	port?: number;
	error?: string;
	onChange?: () => void;
	onEvent?: (connection: BridgeConnection, message: Message) => void;
	onHttp?: BridgeHttpHandler;
	constructor(private readonly store: PairedBrowserStore, private readonly options: { origins?: string[]; ports?: readonly number[]; now?: () => number } = {}) {}

	private now() { return this.options.now?.() ?? Date.now(); }
	private load() { this.loaded ??= this.store.load().then(list => { this.paired = Array.isArray(list) ? list : []; }, () => { this.paired = []; }); return this.loaded; }

	/** Listens on the first free port of bridgePorts; the extension tries them in order. */
	async start() {
		if (this.server) return;
		await this.load();
		for (const port of this.options.ports ?? bridgePorts) {
			const http = createServer((request, response) => { if (this.onHttp) this.onHttp(request, response); else response.writeHead(404).end(); });
			const listening = await new Promise<boolean>(resolve => { http.once("listening", () => resolve(true)); http.once("error", () => resolve(false)); http.listen(port, "127.0.0.1"); });
			if (!listening) { http.close(); continue; }
			const server = new WebSocketServer({ server: http, maxPayload: 32 * 1024 * 1024, verifyClient: (info: { req: IncomingMessage }) => this.origin(info.req) });
			server.on("connection", socket => this.accept(socket));
			server.on("error", () => undefined);
			http.on("error", () => undefined);
			this.server = server; this.http = http; this.port = port; this.error = undefined;
			this.onChange?.();
			return;
		}
		this.error = "Every port Phaseo uses for your browser is taken. Quit other copies of Phaseo and try again.";
		this.onChange?.();
	}
	private origin(request: IncomingMessage) {
		const allowed = this.options.origins ?? extensionIds.map(id => `chrome-extension://${id}`);
		return allowed.includes(String(request.headers.origin ?? ""));
	}

	private accept(socket: WebSocket) {
		let stage: "hello" | "auth" | "ready" = "hello", connection: BridgeConnection | undefined;
		let clientNonce = "", serverNonce = "", secret = "", mode: "pair" | "key" = "key", keyId = "", browser = "browser", version = "", replaces = "";
		const fail = (reason: string) => { try { socket.send(JSON.stringify({ type: "error", error: reason })); } catch { /* Already gone. */ } socket.close(); };
		const timer = setTimeout(() => { if (stage !== "ready") fail("Took too long to connect."); }, 15_000);
		socket.on("message", raw => {
			let message: Message;
			try { message = JSON.parse(String(raw)) as Message; } catch { fail("Unreadable message."); return; }
			if (stage === "ready") { if (!connection!.receive(message) && typeof message.event === "string") this.onEvent?.(connection!, message); return; }
			if (stage === "hello") {
				if (message.type !== "hello" || typeof message.nonce !== "string" || message.nonce.length < 16 || message.nonce.length > 100) { fail("Expected hello."); return; }
				clientNonce = message.nonce; serverNonce = randomBytes(24).toString("base64");
				browser = typeof message.browser === "string" && /^[a-z]{1,20}$/.test(message.browser) ? message.browser : "browser";
				version = typeof message.version === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(message.version) ? message.version : "";
				if (message.mode === "pair") {
					if (!this.pairing || this.pairing.expiresAt < this.now()) { fail("Pairing is not open. In Phaseo, open Settings → Browser and choose Pair a browser."); return; }
					mode = "pair"; secret = normalizeCode(this.pairing.code);
					replaces = typeof message.replaces === "string" ? message.replaces : "";
				} else {
					const known = typeof message.keyId === "string" ? this.paired.find(item => item.keyId === message.keyId) : undefined;
					if (!known) { fail("This browser is not paired with Phaseo. Pair it again from Settings → Browser."); return; }
					mode = "key"; keyId = known.keyId; secret = known.key;
				}
				stage = "auth";
				socket.send(JSON.stringify({ type: "challenge", nonce: serverNonce, proof: handshake.serverProof(secret, clientNonce, serverNonce) }));
				return;
			}
			if (message.type !== "auth" || !same(message.proof, handshake.clientProof(secret, clientNonce, serverNonce))) {
				// A wrong code closes pairing: a new code has to be shown before anyone can try again.
				if (mode === "pair") { this.pairing = undefined; this.onChange?.(); }
				fail(mode === "pair" ? "That code is wrong. Show a new one in Phaseo and try again." : "This browser's key no longer matches. Pair it again.");
				return;
			}
			clearTimeout(timer);
			if (mode === "pair") {
				this.pairing = undefined;
				keyId = randomBytes(9).toString("base64url");
				const key = handshake.pairedKey(secret, clientNonce, serverNonce);
				// A browser pairing again (its extension names its old pairing) takes that one's place and name.
				const earlier = replaces ? this.paired.find(item => item.keyId === replaces) : undefined;
				if (earlier) { this.paired = this.paired.filter(item => item !== earlier); this.connections.get(earlier.keyId)?.close(); }
				const taken = new Set(this.paired.map(item => item.name));
				let name = earlier?.name ?? browser, index = 2;
				while (taken.has(name)) name = `${browser}-${index++}`;
				this.paired = [...this.paired, { keyId, key, name, pairedAt: this.now() }];
				void this.store.save(this.paired).catch(() => undefined);
			}
			const known = this.paired.find(item => item.keyId === keyId)!;
			this.connections.get(keyId)?.close();
			connection = new BridgeConnection(socket, keyId, known.key, known.name, browser, version);
			this.connections.set(keyId, connection);
			stage = "ready";
			socket.send(JSON.stringify({ type: "ready", keyId, name: known.name }));
			this.onChange?.();
		});
		socket.on("close", () => {
			clearTimeout(timer);
			if (connection) { connection.closed(); if (this.connections.get(connection.keyId) === connection) { this.connections.delete(connection.keyId); this.onChange?.(); } }
		});
		socket.on("error", () => socket.close());
	}

	async pairedCount() { await this.load(); return this.paired.length; }
	/** Whether any browser is paired, as far as the saved list has loaded (start() loads it). */
	hasPaired() { return this.paired.length > 0; }
	/** Shows a new pairing code for ten minutes (replacing any earlier one). */
	pair() { this.pairing = { code: newPairingCode(), expiresAt: this.now() + pairingLifetimeMs }; this.onChange?.(); return this.pairing; }
	cancelPairing() { this.pairing = undefined; this.onChange?.(); }
	/** Forgets a paired browser and disconnects it; it has to pair again to come back. */
	async forget(keyId: string) {
		await this.load();
		this.paired = this.paired.filter(item => item.keyId !== keyId);
		this.connections.get(keyId)?.close();
		await this.store.save(this.paired);
		this.onChange?.();
	}
	status() {
		const pairing = this.pairing && this.pairing.expiresAt > this.now() ? this.pairing : undefined;
		return {
			listening: Boolean(this.server), ...(this.port ? { port: this.port } : {}), ...(this.error ? { error: this.error } : {}),
			browsers: this.paired.map(item => { const live = this.connections.get(item.keyId); return { keyId: item.keyId, name: item.name, connected: Boolean(live), pairedAt: item.pairedAt, ...(live?.version ? { version: live.version } : {}) }; }),
			...(pairing ? { pairing } : {}),
		};
	}
	/** Connected browsers, by name (chrome, edge, chrome-2…). */
	connected() { return [...this.connections.values()]; }
	connection(name?: string) {
		const all = this.connected();
		const found = name ? all.find(item => item.name === name) : all[0];
		if (!found) throw new Error(name ? `${name} is not connected to Phaseo. Open it and check the Phaseo extension is on.` : "No browser is connected to Phaseo. Open Chrome, Edge or Brave with the Phaseo extension, or pair one in Settings → Browser.");
		return found;
	}
	close() { for (const connection of this.connections.values()) connection.close(); this.connections.clear(); this.server?.close(); this.http?.close(); this.http?.closeAllConnections(); this.server = undefined; this.http = undefined; this.port = undefined; }
}
