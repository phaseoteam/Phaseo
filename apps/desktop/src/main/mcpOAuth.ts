import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { McpConnection, McpOAuthSettings, McpOAuthStatus } from "../shared/mcp";
import type { SecretVault } from "./secretVault";

/**
 * OAuth sign-in for HTTP MCP servers, as the MCP authorization spec describes it: a 401's WWW-Authenticate points at the
 * server's protected-resource metadata (RFC 9728), that names an authorization server whose metadata (RFC 8414) gives
 * the endpoints; a client registers itself (RFC 7591) or is one the person registered; then an authorization-code flow
 * with PKCE (S256) in the system browser, back to a loopback address on 127.0.0.1. Tokens live in the vault only; turns
 * get them as an Authorization header (resolve), refreshed when they are about to expire.
 */

type Vault = Pick<SecretVault, "available" | "get" | "set" | "remove">;
type Fetch = typeof fetch;
export type ProtectedResource = { resource: string; authorization_servers?: string[]; scopes_supported?: string[] };
export type AuthorizationServer = { issuer: string; authorization_endpoint: string; token_endpoint: string; registration_endpoint?: string; revocation_endpoint?: string; code_challenge_methods_supported?: string[]; token_endpoint_auth_methods_supported?: string[]; scopes_supported?: string[] };
type AuthMethod = "none" | "client_secret_basic" | "client_secret_post";
type Client = { clientId: string; clientSecret?: string; authMethod: AuthMethod };
/**
 * A sign-in: its tokens, and the client and endpoint that refresh them, so a refresh needs no discovery. `serverUrl` is the
 * address it was made for, so a token is never sent to another; `sessionId` tells a refresh whether its sign-in is still current.
 */
type Session = Client & { sessionId: string; serverUrl: string; issuer: string; tokenEndpoint: string; revocationEndpoint?: string; resource: string; accessToken: string; refreshToken?: string; expiresAt?: number; scope?: string };
/** One vault entry per connection: the person's client secret, a client this app registered, and the sign-in. */
type Stored = { clientSecret?: string; registered?: Client & { issuer: string; redirectUri: string }; session?: Session };

const maximumJsonBytes = 1_000_000, requestTimeoutMs = 15_000, signInTimeoutMs = 5 * 60_000, refreshMarginMs = 60_000;
const secretId = (connectionId: string) => `mcp-oauth-${connectionId}`;
const unavailable = () => new Error("Secure credential storage is unavailable on this device, so MCP sign-ins cannot be saved.");
/** The sign-in no longer works: the server refused the refresh token, or the token expired with none to refresh it. */
export class McpSignInExpiredError extends Error {
	constructor(message: string, readonly sessionId?: string) { super(message); }
}

/** HTTPS, or plain HTTP to this computer only; never credentials in the address. */
export function safeUrl(value: unknown, base?: string): URL | undefined {
	if (typeof value !== "string" || value.length > 4000) return undefined;
	try {
		const url = new URL(value, base);
		if (url.username || url.password) return undefined;
		return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) ? url : undefined;
	} catch { return undefined; }
}

/** The Bearer challenge in a WWW-Authenticate header: its resource_metadata, scope and error parameters. */
export function parseWwwAuthenticate(header: string | null | undefined): { resourceMetadata?: string; scope?: string; error?: string } | undefined {
	const start = header?.search(/(?:^|[\s,])Bearer(?:\s|$)/i) ?? -1;
	if (!header || start < 0) return undefined;
	const params: Record<string, string> = {};
	for (const match of header.slice(start).replace(/^[\s,]*Bearer/i, "").matchAll(/([A-Za-z_][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g)) params[match[1].toLowerCase()] ??= match[2]?.replace(/\\(.)/g, "$1") ?? match[3];
	return { ...(params.resource_metadata ? { resourceMetadata: params.resource_metadata } : {}), ...(params.scope ? { scope: params.scope } : {}), ...(params.error ? { error: params.error } : {}) };
}

/** A PKCE pair: a random verifier and its S256 challenge (RFC 7636). */
export function pkcePair() {
	const verifier = randomBytes(32).toString("base64url");
	return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const timed = (signal?: AbortSignal) => AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...signal ? [signal] : []]);
/** A JSON object from a response, read up to 1 MB; a bigger or malformed body is cancelled and reads as undefined. */
export async function readJsonObject(response: Response): Promise<Record<string, unknown> | undefined> {
	const reader = response.body?.getReader();
	if (!reader) return undefined;
	if (Number(response.headers.get("content-length")) > maximumJsonBytes) { await reader.cancel().catch(() => {}); return undefined; }
	const chunks: Uint8Array[] = []; let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maximumJsonBytes) { await reader.cancel().catch(() => {}); return undefined; }
		chunks.push(value);
	}
	try { const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
	catch { return undefined; }
}
async function getJson<T>(fetchImpl: Fetch, url: string, signal?: AbortSignal): Promise<T | undefined> {
	try {
		// Redirects are refused: one could lead off HTTPS, past safeUrl.
		const response = await fetchImpl(url, { headers: { Accept: "application/json", "MCP-Protocol-Version": "2025-11-25" }, redirect: "error", signal: timed(signal) });
		if (!response.ok) { await response.body?.cancel().catch(() => {}); return undefined; }
		return await readJsonObject(response) as T | undefined;
	} catch (error) { if (signal?.aborted) throw error; return undefined; }
}
const stringList = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(item => typeof item === "string"));

/** The MCP revision the probe asks for first; 2026-07-28 is stateless, so its first request opens no session. */
export const modernMcpVersion = "2026-07-28";
const clientInfo = { name: "Phaseo", version: "1" };

/**
 * Asks the server about itself, for its answer alone: a 401 and its challenge, or that it lets this request in. First the
 * 2026-07-28 way, a stateless `server/discover` with the per-request `_meta` envelope and the MCP-Method header. A server
 * on the 2025 protocol refuses that (most answer 400 or 404 before a session exists), so it then gets the 2025 `initialize`,
 * and a session that opens is closed again.
 */
export async function probeMcp(fetchImpl: Fetch, url: string, headers: Record<string, string> = {}, signal?: AbortSignal) {
	const post = async (body: unknown, extra: Record<string, string>) => {
		const response = await fetchImpl(url, { method: "POST", redirect: "error", signal: timed(signal), headers: { ...headers, ...extra, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
		await response.body?.cancel().catch(() => {});
		return response;
	};
	const answer = (response: Response) => ({ status: response.status, challenge: response.status === 401 ? parseWwwAuthenticate(response.headers.get("www-authenticate")) : undefined });
	const modern = await post({ jsonrpc: "2.0", id: 0, method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": modernMcpVersion, "io.modelcontextprotocol/clientInfo": clientInfo, "io.modelcontextprotocol/clientCapabilities": {} } } },
		{ "MCP-Protocol-Version": modernMcpVersion, "Mcp-Method": "server/discover" });
	// Authorization comes before the protocol, so a 401 says the same in either era; any success means it lets Phaseo in.
	if (modern.ok || modern.status === 401) return answer(modern);
	const legacy = await post({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo } }, {});
	const session = legacy.headers.get("mcp-session-id");
	if (legacy.ok && session) void fetchImpl(url, { method: "DELETE", redirect: "error", headers: { ...headers, "Mcp-Session-Id": session }, signal: timed() }).then(value => value.body?.cancel(), () => {});
	return answer(legacy);
}

/** Where an issuer's metadata may be, in RFC 8414's order, then OpenID Connect's. */
function authorizationServerCandidates(issuer: URL) {
	const path = issuer.pathname.replace(/\/+$/, "");
	return path ? [`${issuer.origin}/.well-known/oauth-authorization-server${path}`, `${issuer.origin}/.well-known/openid-configuration${path}`, `${issuer.origin}${path}/.well-known/openid-configuration`] : [`${issuer.origin}/.well-known/oauth-authorization-server`, `${issuer.origin}/.well-known/openid-configuration`];
}

/**
 * The server's protected-resource metadata (RFC 9728), from the challenge's link or the well-known addresses; undefined when
 * it publishes none. Alone, this says the server uses OAuth, whether or not its authorization server answers right now.
 */
export async function findProtectedResource(fetchImpl: Fetch, serverUrl: string, challenge?: { resourceMetadata?: string }, signal?: AbortSignal): Promise<ProtectedResource | undefined> {
	const server = new URL(serverUrl);
	const linked = challenge?.resourceMetadata ? safeUrl(challenge.resourceMetadata, server.href) : undefined;
	const wellKnown = `${server.origin}/.well-known/oauth-protected-resource`;
	// The linked and path-specific metadata name this resource. The origin fallback names the origin.
	const candidates = linked ? [[linked.href, server.href]] : [
		...(server.pathname === "/" ? [] : [[wellKnown + server.pathname, server.href]]),
		[wellKnown, new URL(server.origin).href],
	];
	for (const [candidate, expected] of candidates) {
		const value = await getJson<ProtectedResource>(fetchImpl, candidate, signal);
		if (typeof value?.resource !== "string") continue;
		const named = safeUrl(value.resource);
		// Identical identifiers: URL parsing only lowercases the scheme and host; the path, trailing slash included, must match.
		if (!named || named.href !== expected) throw new Error("The server's sign-in details are for a different address.");
		if (!stringList(value.authorization_servers) || !stringList(value.scopes_supported)) throw new Error("The server's sign-in details are malformed.");
		return value;
	}
	return undefined;
}

/**
 * The server's resource and its authorization server's metadata. Without a resource_metadata link the well-known
 * addresses are tried (path-specific first); a server without protected-resource metadata is its own authorization server.
 */
export async function discoverOAuth(fetchImpl: Fetch, serverUrl: string, challenge?: { resourceMetadata?: string }, signal?: AbortSignal) {
	const server = new URL(serverUrl), resource = await findProtectedResource(fetchImpl, serverUrl, challenge, signal);
	const issuerId = resource?.authorization_servers?.[0] ?? server.origin;
	const issuer = safeUrl(issuerId);
	if (!issuer) throw new Error("The server's sign-in uses an address that isn't HTTPS.");
	let metadata: AuthorizationServer | undefined;
	for (const candidate of authorizationServerCandidates(issuer)) if ((metadata = await getJson<AuthorizationServer>(fetchImpl, candidate, signal))) break;
	if (!metadata) throw new Error("The server doesn't publish its sign-in details.");
	if (metadata.issuer !== issuerId) throw new Error("The server's sign-in details name a different issuer.");
	if (!stringList(metadata.code_challenge_methods_supported) || !stringList(metadata.token_endpoint_auth_methods_supported) || !stringList(metadata.scopes_supported)) throw new Error("The server's sign-in details are malformed.");
	for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint", "revocation_endpoint"] as const) if (metadata[key] !== undefined && !safeUrl(metadata[key])) throw new Error("The server's sign-in uses an address that isn't HTTPS.");
	if (!safeUrl(metadata.authorization_endpoint) || !safeUrl(metadata.token_endpoint)) throw new Error("The server doesn't publish its sign-in details.");
	// The spec has clients refuse a server that doesn't say it supports S256.
	if (!metadata.code_challenge_methods_supported?.includes("S256")) throw new Error("The server's sign-in doesn't support PKCE, so Phaseo can't sign in safely.");
	return { resource: resource?.resource ?? server.href, scopes: resource?.scopes_supported, metadata };
}

/** A one-time listener on 127.0.0.1 for the browser's return; `port` 0 picks a free one. */
export async function loopbackListener(port: number) {
	let settle!: { resolve: (value: URLSearchParams) => void; reject: (error: Error) => void };
	const result = new Promise<URLSearchParams>((resolve, reject) => { settle = { resolve, reject }; });
	result.catch(() => {});
	const server: Server = createServer((request, response) => {
		let url: URL;
		try { url = new URL(request.url ?? "/", "http://127.0.0.1"); }
		catch { response.writeHead(400).end(); return; }
		if (request.method !== "GET" || url.pathname !== "/callback") { response.writeHead(404).end(); return; }
		const failed = url.searchParams.has("error") || !url.searchParams.has("code");
		response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(`<!doctype html><meta charset="utf-8"><title>Phaseo</title><body style="font:15px system-ui;margin:48px">${failed ? "Sign-in didn't finish. You can close this window and try again in Phaseo." : "You can close this window. Phaseo shows whether the sign-in worked."}</body>`);
		settle.resolve(url.searchParams);
	});
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
	const address = server.address();
	return {
		redirectUri: `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}/callback`, result,
		close: () => { settle.reject(new Error("Sign-in cancelled.")); server.close(); server.closeAllConnections?.(); },
	};
}

/** A token endpoint's answer: tokens, or the OAuth error code alone (never the body, which may echo a credential). */
type Tokens = { accessToken: string; refreshToken?: string; expiresAt?: number; scope?: string };
function basicAuthorization(clientId: string, clientSecret: string) {
	const encode = (value: string) => new URLSearchParams([["", value]]).toString().slice(1);
	return `Basic ${Buffer.from(`${encode(clientId)}:${encode(clientSecret)}`).toString("base64")}`;
}

async function tokenRequest(fetchImpl: Fetch, endpoint: string, client: Client, values: Record<string, string>, signal?: AbortSignal): Promise<Tokens | { error: string; status: number }> {
	const body = new URLSearchParams(values), headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
	if (client.authMethod === "client_secret_basic" && client.clientSecret) headers.Authorization = basicAuthorization(client.clientId, client.clientSecret);
	else { body.set("client_id", client.clientId); if (client.authMethod === "client_secret_post" && client.clientSecret) body.set("client_secret", client.clientSecret); }
	const response = await fetchImpl(endpoint, { method: "POST", headers, body, redirect: "error", signal: timed(signal) });
	const value = await readJsonObject(response).catch(() => undefined);
	if (!response.ok || typeof value?.access_token !== "string" || (typeof value.token_type === "string" && value.token_type.toLowerCase() !== "bearer")) {
		const code = typeof value?.error === "string" && /^[\w.-]{1,64}$/.test(value.error) ? value.error : undefined;
		return { error: code ?? `http_${response.status}`, status: response.status };
	}
	return { accessToken: value.access_token, refreshToken: typeof value.refresh_token === "string" ? value.refresh_token : undefined, expiresAt: typeof value.expires_in === "number" && value.expires_in > 0 ? Date.now() + value.expires_in * 1000 : undefined, scope: typeof value.scope === "string" ? value.scope : undefined };
}

/** A token endpoint refusing a refresh for good, rather than failing for now. */
const refused = (result: { error: string; status: number }) => ["invalid_grant", "invalid_client", "unauthorized_client"].includes(result.error) || result.status === 401;

export class McpOAuth {
	/** Opens the authorization page in the person's browser; main sets it to shell.openExternal. */
	open: (url: string) => unknown = () => { throw new Error("A browser isn't available for sign-in."); };
	private readonly signIns = new Map<string, { controller: AbortController; sessionId: string }>();
	/** Sessions of sign-ins that were cancelled; a save that cancelled one removes it from the vault if its write got there first. */
	private readonly abandoned = new Set<string>();
	private readonly refreshes = new Map<string, Promise<string>>();
	/** Each connection's vault entry changes one read-change-write at a time, so no change writes back an older copy. */
	private readonly locks = new Map<string, Promise<unknown>>();
	/** Every request to MCP and authorization servers; tests swap in a fake. */
	fetchImpl: Fetch;
	constructor(private readonly vault?: Vault, fetchImpl?: Fetch, private readonly setStatus: (id: string, status: McpOAuthStatus | undefined) => void = () => {}) { this.fetchImpl = fetchImpl ?? ((...args) => fetch(...args)); }

	private async read(id: string): Promise<Stored> {
		if (!this.vault || !await this.vault.available()) throw unavailable();
		try { return JSON.parse(await this.vault.get(secretId(id))) as Stored; }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
	}
	private async write(id: string, stored: Stored) {
		if (!stored.clientSecret && !stored.registered && !stored.session) { this.vault?.remove(secretId(id)); return; }
		if (!this.vault || !await this.vault.available()) throw unavailable();
		await this.vault.set(secretId(id), JSON.stringify(stored));
	}
	private withStored<T>(id: string, use: (stored: Stored) => T | Promise<T>, fresh = false): Promise<T> {
		const run = (this.locks.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
			const stored = await this.read(id).catch(error => { if (fresh) return {} as Stored; throw error; });
			return use(stored);
		});
		this.locks.set(id, run);
		void run.catch(() => {}).finally(() => { if (this.locks.get(id) === run) this.locks.delete(id); });
		return run;
	}

	/** Reads and writes the entry under the same lock. `fresh` starts from nothing when the entry can't be read. */
	private update<T>(id: string, change: (stored: Stored) => T, fresh = false): Promise<T> {
		return this.withStored(id, async stored => {
			const result = change(stored);
			await this.write(id, stored);
			return result;
		}, fresh);
	}

	/**
	 * The OAuth settings to store from a save. Main's status carries over; a new address or client drops the sign-in (and a
	 * new address the registered client). `clientSecret` goes to the vault; settings only note that one is saved.
	 */
	async save(connection: McpConnection, clientSecret?: string, previous?: McpConnection): Promise<McpConnection> {
		const before = previous?.transport === "http" ? previous : undefined;
		if (connection.transport !== "http") {
			if (before) {
				const signingIn = this.signIns.has(connection.id);
				this.cancel(connection.id);
				if (before.oauth || signingIn) await this.update(connection.id, stored => {
					delete stored.session;
					delete stored.registered;
					delete stored.clientSecret;
				}, true);
			}
			return connection;
		}
		const incoming: McpOAuthSettings = { ...connection.oauth }; delete incoming.status; delete incoming.clientSecret;
		const movedServer = !before || before.url !== connection.url, changedClient = (before?.oauth?.clientId ?? "") !== (incoming.clientId ?? "");
		const oauth: McpOAuthSettings = { ...incoming };
		if (!movedServer && before?.oauth?.status) oauth.status = changedClient && before.oauth.status !== "needs-sign-in" ? "needs-sign-in" : before.oauth.status;
		// A sign-in still open in the browser was for the old server, client or secret; it must not finish for this one.
		const signingIn = this.signIns.has(connection.id);
		if (before && (movedServer || changedClient || clientSecret)) this.cancel(connection.id);
		if (((before?.oauth || signingIn) && (movedServer || changedClient)) || (before?.oauth?.clientSecret && !incoming.clientId) || clientSecret) {
			// A new address drops what was saved, so an unreadable entry need not stop the save; otherwise it does.
			await this.update(connection.id, stored => {
				// A sign-in this save cancelled may have written its session just before; it doesn't survive the save.
				if (stored.session && this.abandoned.has(stored.session.sessionId)) delete stored.session;
				if (movedServer || changedClient) { delete stored.session; if (movedServer) delete stored.registered; }
				// The person's secret belongs to the server it was entered for.
				if (movedServer || changedClient || !incoming.clientId) delete stored.clientSecret;
				if (clientSecret) {
					stored.clientSecret = clientSecret;
					// A sign-in made with the person's client refreshes with the new secret.
					const session = stored.session;
					if (session && session.clientId === incoming.clientId) stored.session = { ...session, clientSecret, authMethod: session.authMethod === "none" ? "client_secret_basic" : session.authMethod };
				}
			}, movedServer);
		}
		if (incoming.clientId && (clientSecret || (!movedServer && !changedClient && before?.oauth?.clientSecret))) oauth.clientSecret = true;
		const { oauth: _oauth, ...rest } = connection;
		return Object.keys(oauth).length ? { ...rest, oauth } : rest;
	}

	/** Signs a server in through the browser. Resolves once tokens are in the vault; cancel() or `signal` stops it. */
	async signIn(connection: McpConnection, signal?: AbortSignal): Promise<void> {
		if (connection.transport !== "http") throw new Error("Only HTTP MCP servers sign in.");
		if (!this.vault || !await this.vault.available()) throw unavailable();
		if (this.signIns.has(connection.id)) throw new Error("A sign-in to this server is already open in your browser.");
		const controller = new AbortController(), sessionId = randomBytes(12).toString("base64url");
		this.signIns.set(connection.id, { controller, sessionId });
		const aborted = AbortSignal.any([controller.signal, AbortSignal.timeout(signInTimeoutMs), ...signal ? [signal] : []]);
		const abortError = () => new Error(controller.signal.aborted || signal?.aborted ? "Sign-in cancelled." : "Sign-in timed out. Try again.");
		let listener: Awaited<ReturnType<typeof loopbackListener>> | undefined;
		try {
			const challenge = await probeMcp(this.fetchImpl, connection.url, {}, aborted).then(value => value.challenge, () => undefined);
			const { resource, scopes, metadata } = await discoverOAuth(this.fetchImpl, connection.url, challenge, aborted);
			const stored = await this.read(connection.id), own = connection.oauth?.clientId;
			const registered = !own && stored.registered?.issuer === metadata.issuer ? stored.registered : undefined;
			// A registered client keeps its redirect address, so the same port is tried first; another free one means registering again.
			const port = connection.oauth?.redirectPort ?? (registered ? Number(new URL(registered.redirectUri).port) : 0);
			listener = await loopbackListener(port).catch(error => { if (connection.oauth?.redirectPort) throw new Error(`Port ${port} on this computer is in use, so the sign-in can't come back to Phaseo. Close what uses it, or choose another redirect port.`, { cause: error }); return loopbackListener(0); });
			let client: Client;
			if (own) client = { clientId: own, clientSecret: stored.clientSecret, authMethod: !stored.clientSecret ? "none" : (metadata.token_endpoint_auth_methods_supported ?? ["client_secret_basic"]).includes("client_secret_basic") ? "client_secret_basic" : "client_secret_post" };
			else if (registered && registered.redirectUri === listener.redirectUri) client = registered;
			else {
				if (!metadata.registration_endpoint) throw new Error("This server needs an OAuth client you register with it. Add its client ID under Your own OAuth client, then sign in.");
				client = await this.register(metadata.registration_endpoint, listener.redirectUri, aborted);
				const registration = { ...client, issuer: metadata.issuer, redirectUri: listener.redirectUri };
				await this.update(connection.id, latest => { if (aborted.aborted) throw abortError(); latest.registered = registration; });
			}
			const pkce = pkcePair(), state = randomBytes(24).toString("base64url"), scope = connection.oauth?.scope ?? challenge?.scope ?? scopes?.join(" ");
			const authorization = new URL(metadata.authorization_endpoint);
			for (const [key, value] of Object.entries({ response_type: "code", client_id: client.clientId, redirect_uri: listener.redirectUri, code_challenge: pkce.challenge, code_challenge_method: "S256", state, resource, ...scope ? { scope } : {} })) authorization.searchParams.set(key, value);
			await this.open(authorization.href);
			const params = await new Promise<URLSearchParams>((resolve, reject) => { const stop = () => reject(abortError()); if (aborted.aborted) stop(); aborted.addEventListener("abort", stop, { once: true }); listener!.result.then(resolve, reject); });
			// Anything that reaches the listener without this sign-in's state (another page, a forged link) ends it.
			if (params.get("state") !== state) throw new Error("The sign-in response didn't match this sign-in, so it was ignored. Try again.");
			if (params.has("iss") && params.get("iss") !== metadata.issuer) throw new Error("The sign-in response came from a different server, so it was ignored.");
			const code = params.get("code"), error = params.get("error");
			if (error || !code) throw new Error(error === "access_denied" ? "Sign-in was declined." : "The server didn't finish the sign-in.");
			const tokens = await tokenRequest(this.fetchImpl, metadata.token_endpoint, client, { grant_type: "authorization_code", code, redirect_uri: listener.redirectUri, code_verifier: pkce.verifier, resource }, aborted);
			if ("error" in tokens) throw new Error(`The server didn't issue a token (${tokens.error}).`);
			const session: Session = { ...client, sessionId, serverUrl: connection.url, issuer: metadata.issuer, tokenEndpoint: metadata.token_endpoint, ...metadata.revocation_endpoint ? { revocationEndpoint: metadata.revocation_endpoint } : {}, resource, ...tokens };
			// A save that changed the server, client or secret while the browser was open cancelled this sign-in. The commit
			// waits its turn behind such a save, adds the session to what the vault holds then, and checks again after writing.
			await this.withStored(connection.id, async latest => {
				if (aborted.aborted) throw abortError();
				const previous = latest.session;
				latest.session = session;
				await this.write(connection.id, latest);
				if (aborted.aborted) {
					latest.session = previous;
					await this.write(connection.id, latest);
					throw abortError();
				}
				this.setStatus(connection.id, "signed-in");
			});
		} finally { listener?.close(); this.signIns.delete(connection.id); this.abandoned.delete(sessionId); }
	}

	/** Registers Phaseo with the authorization server (RFC 7591). It is a desktop app returning to a loopback address, so "native" (SEP-837). */
	private async register(endpoint: string, redirectUri: string, signal: AbortSignal): Promise<Client> {
		const response = await this.fetchImpl(endpoint, { method: "POST", redirect: "error", signal: timed(signal), headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ client_name: "Phaseo", application_type: "native", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) });
		const value = await readJsonObject(response).catch(() => undefined);
		if (!response.ok || typeof value?.client_id !== "string") throw new Error("The server didn't register Phaseo for sign-in. Add your own OAuth client instead.");
		const secret = typeof value.client_secret === "string" ? value.client_secret : undefined, method = value.token_endpoint_auth_method;
		return { clientId: value.client_id, ...secret ? { clientSecret: secret } : {}, authMethod: !secret ? "none" : method === "client_secret_post" ? "client_secret_post" : "client_secret_basic" };
	}

	cancel(id: string) { const open = this.signIns.get(id); if (!open) return; this.abandoned.add(open.sessionId); open.controller.abort(); }

	/** Forgets the sign-in (asking the server to revoke it, best effort); the person's own client stays. */
	async signOut(connection: McpConnection) {
		this.cancel(connection.id);
		const session = await this.withStored(connection.id, async stored => {
			const value = stored.session;
			delete stored.session;
			await this.write(connection.id, stored);
			this.setStatus(connection.id, "needs-sign-in");
			return value;
		});
		if (session?.revocationEndpoint) {
			const body = new URLSearchParams({ token: session.refreshToken ?? session.accessToken, token_type_hint: session.refreshToken ? "refresh_token" : "access_token" });
			const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
			if (session.authMethod === "client_secret_basic" && session.clientSecret) headers.Authorization = basicAuthorization(session.clientId, session.clientSecret);
			else { body.set("client_id", session.clientId); if (session.clientSecret) body.set("client_secret", session.clientSecret); }
			await this.fetchImpl(session.revocationEndpoint, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(5000) }).then(value => value.body?.cancel()).catch(() => {});
		}
	}

	/**
	 * A current access token: the saved one, or a refreshed one once it is within a minute of expiring (`force` refreshes
	 * anyway, after a 401). Concurrent turns share one refresh. Throws McpSignInExpiredError when the sign-in is gone for good.
	 */
	async token(id: string, force = false, serverUrl?: string): Promise<string> {
		const session = (await this.read(id)).session;
		if (!session) throw new McpSignInExpiredError("Not signed in.");
		if (serverUrl !== undefined && session.serverUrl !== serverUrl) throw new McpSignInExpiredError("The sign-in was for a different address.", session.sessionId);
		if (!force && (!session.expiresAt || session.expiresAt - Date.now() > refreshMarginMs)) return session.accessToken;
		if (!session.refreshToken) { if (!force && session.expiresAt! > Date.now()) return session.accessToken; throw new McpSignInExpiredError("The sign-in expired.", session.sessionId); }
		const key = `${id}:${session.sessionId}`, pending = this.refreshes.get(key);
		// A forced refresh (the server refused this token) that joins a proactive one never takes its fallback: that's the refused token.
		if (pending) return force ? pending.then(token => { if (token === session.accessToken) throw new Error("The sign-in couldn't be refreshed."); return token; }) : pending;
		const refresh = (async () => {
			const result = await tokenRequest(this.fetchImpl, session.tokenEndpoint, session, { grant_type: "refresh_token", refresh_token: session.refreshToken!, resource: session.resource }).catch(error => {
				// A timeout or dropped connection: the current token is used if it still works now, when the request gave up.
				if (!force && session.expiresAt! > Date.now()) return undefined;
				throw new Error("The sign-in couldn't be refreshed.", { cause: error });
			});
			// Every outcome is settled in the same serialized step as sign-in, sign-out and saves (update): a token goes out only
			// while its sign-in is still the one in the vault, so a sign-out or new sign-in that landed meanwhile always wins.
			return this.withStored(id, async current => {
				if (current.session?.sessionId !== session.sessionId) throw new Error("The sign-in changed while it was being refreshed. Try again.");
				if (result && "error" in result && refused(result)) throw new McpSignInExpiredError("The server refused the sign-in.", session.sessionId);
				const fallback = !result || "error" in result;
				if (fallback) {
					if (force || (current.session.expiresAt ?? 0) <= Date.now()) throw new Error("The sign-in couldn't be refreshed.");
				} else {
					// A server that doesn't rotate refresh tokens keeps the old one valid.
					current.session = { ...current.session, ...result, refreshToken: result.refreshToken ?? session.refreshToken };
				}
				await this.write(id, current);
				const token = current.session;
				if (token.expiresAt !== undefined && token.expiresAt <= Date.now()) throw new Error("The sign-in couldn't be refreshed.");
				return token.accessToken;
			});
		})().finally(() => this.refreshes.delete(key));
		this.refreshes.set(key, refresh);
		return refresh;
	}

	/**
	 * Connections with their bearer tokens, for a turn: those `wanted` keeps and that are signed in get Authorization
	 * (over any saved header of that name). A chosen server that needs a sign-in (one the server asked for, or the person's
	 * own client configured) is left out of the turn and reported through `skipped`, so the chat runs on and shows a warning
	 * rather than connecting without its sign-in; a sign-in found expired or revoked also says so in Settings.
	 */
	async resolve(connections: McpConnection[], wanted: (connection: McpConnection) => boolean, skipped?: (connection: McpConnection, warning: string) => void): Promise<McpConnection[]> {
		const resolved = await Promise.all(connections.map(async (connection): Promise<McpConnection | undefined> => {
			if (connection.transport !== "http" || !wanted(connection)) return connection;
			const status = connection.oauth?.status ?? (connection.oauth?.clientId ? "needs-sign-in" : undefined);
			if (!status) return connection;
			const skip = (what: string) => { skipped?.(connection, `MCP server “${connection.name}” ${what}, so this turn ran without it. Sign in from Settings → MCP servers, or turn it off for this chat.`); return undefined; };
			if (status !== "signed-in") return skip(status === "expired" ? "sign-in expired or was revoked" : "needs you to sign in");
			try {
				const token = await this.token(connection.id, false, connection.url);
				const headers = Object.fromEntries(Object.entries(connection.headers ?? {}).filter(([name]) => name.toLowerCase() !== "authorization"));
				return { ...connection, headers: { ...headers, Authorization: `Bearer ${token}` } };
			} catch (error) {
				if (!(error instanceof McpSignInExpiredError)) return skip("couldn't refresh its sign-in");
				const current = await this.withStored(connection.id, stored => {
					if (stored.session?.sessionId !== error.sessionId) return false;
					this.setStatus(connection.id, "expired");
					return true;
				}).catch(() => false);
				if (!current) return skip("couldn't refresh its sign-in");
				return skip("sign-in expired or was revoked");
			}
		}));
		return resolved.filter((connection): connection is McpConnection => !!connection);
	}

	/**
	 * Asks the server whether it lets Phaseo in: with the sign-in when there is one (refreshing once on a 401), else with the
	 * saved headers. Returns the status to keep; a server that can't be reached keeps the one it had.
	 */
	async check(connection: McpConnection): Promise<McpOAuthStatus | undefined> {
		if (connection.transport !== "http") return undefined;
		const status = connection.oauth?.status, headers = Object.fromEntries(Object.entries(connection.headers ?? {}).filter(([name]) => name.toLowerCase() !== "authorization" || status !== "signed-in"));
		try {
			if (status === "signed-in") {
				const probe = async (force: boolean) => (await probeMcp(this.fetchImpl, connection.url, { ...headers, Authorization: `Bearer ${await this.token(connection.id, force, connection.url)}` })).status;
				return await probe(false) !== 401 || await probe(true) !== 401 ? "signed-in" : "expired";
			}
			const result = await probeMcp(this.fetchImpl, connection.url, headers);
			// A 401 without a Bearer challenge counts only if the server publishes protected-resource metadata.
			if (result.status === 401 && (result.challenge || await findProtectedResource(this.fetchImpl, connection.url).then(Boolean, () => false))) return status === "expired" ? "expired" : "needs-sign-in";
			return result.status < 400 ? undefined : status;
		} catch (error) { return error instanceof McpSignInExpiredError ? "expired" : status; }
	}

}
