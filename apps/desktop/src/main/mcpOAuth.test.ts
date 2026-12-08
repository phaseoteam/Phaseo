import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { discoverOAuth, findProtectedResource, McpOAuth, parseWwwAuthenticate, probeMcp } from "./mcpOAuth";
import { SecretVault } from "./secretVault";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { chatMcpConnections, validateMcpCommand, type McpConnection, type McpOAuthStatus } from "../shared/mcp";
import { validateCommand } from "../shared/workspace";
import { nextMcpChoices } from "../renderer/chat/ChatMcpServers";

const serverUrl = "https://mcp.example.test/mcp", issuer = "https://auth.example.test";
const http: McpConnection = { id: "00000000-0000-4000-8000-0000000000a1", name: "Tracker", enabled: true, transport: "http", url: serverUrl };
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", ...headers } });
// Reversed bytes stand in for OS encryption, so a file holding a plain token would show up in the checks below.
const encryption = { available: () => true, encrypt: (value: string) => Buffer.from(value).reverse(), decrypt: (value: Buffer) => Buffer.from(value).reverse().toString() };
const memoryVault = () => { const values = new Map<string, string>(); return { values, available: async () => true, get: async (id: string) => { const value = values.get(id); if (value === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return value; }, set: async (id: string, value: string) => { values.set(id, value); }, remove: (id: string) => { values.delete(id); } }; };

/**
 * A fake MCP server and authorization server behind one fetch: a 401 with a resource_metadata link, RFC 9728 and RFC 8414
 * metadata, dynamic registration, and a token endpoint that checks the PKCE verifier against the challenge it was sent.
 */
function fakeServers(options: { registration?: boolean; refresh?: "ok" | "invalid_grant" } = {}) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const state = { challenge: "", redirectUri: "", issued: 0, accessToken: "", refreshes: 0 };
	const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input); calls.push({ url, init });
		if (url === serverUrl) {
			const auth = new Headers(init?.headers).get("authorization");
			return auth === `Bearer ${state.accessToken}` && state.accessToken ? json({ jsonrpc: "2.0", id: 0, result: {} }) : json({ error: "unauthorized" }, 401, { "WWW-Authenticate": `Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp", scope="read write"` });
		}
		if (url === "https://mcp.example.test/.well-known/oauth-protected-resource/mcp") return json({ resource: serverUrl, authorization_servers: [issuer], scopes_supported: ["read", "write"] });
		if (url === `${issuer}/.well-known/oauth-authorization-server`) return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, ...options.registration === false ? {} : { registration_endpoint: `${issuer}/register` }, revocation_endpoint: `${issuer}/revoke`, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_basic", "none"] });
		if (url === `${issuer}/register`) { const body = JSON.parse(String(init?.body)); state.redirectUri = body.redirect_uris[0]; return json({ client_id: "registered-client" }, 201); }
		if (url === `${issuer}/token`) {
			const body = new URLSearchParams(String(init?.body));
			if (body.get("grant_type") === "authorization_code") {
				const verifier = body.get("code_verifier") ?? "";
				if (body.get("code") !== "the-code" || createHash("sha256").update(verifier).digest("base64url") !== state.challenge || body.get("redirect_uri") !== state.redirectUri || body.get("resource") !== serverUrl) return json({ error: "invalid_grant" }, 400);
				state.accessToken = `access-${++state.issued}`;
				return json({ access_token: state.accessToken, token_type: "Bearer", refresh_token: "refresh-1", expires_in: 3600 });
			}
			if (body.get("grant_type") === "refresh_token") {
				state.refreshes++;
				if (options.refresh === "invalid_grant" || body.get("refresh_token") !== "refresh-1") return json({ error: "invalid_grant", error_description: "token refresh-1 revoked" }, 400);
				state.accessToken = `access-${++state.issued}`;
				return json({ access_token: state.accessToken, token_type: "Bearer", expires_in: 3600 });
			}
		}
		if (url === `${issuer}/revoke`) return new Response(null, { status: 200 });
		return new Response("not found", { status: 404 });
	});
	return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, state };
}

/** Plays the person's browser: checks the authorization request, then returns to the loopback address. */
function browser(fake: ReturnType<typeof fakeServers>, change: (params: URLSearchParams) => void = () => {}) {
	return async (address: string) => {
		const url = new URL(address);
		expect(url.origin + url.pathname).toBe(`${issuer}/authorize`);
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
		expect(url.searchParams.get("resource")).toBe(serverUrl);
		fake.state.challenge = url.searchParams.get("code_challenge")!; fake.state.redirectUri ||= url.searchParams.get("redirect_uri")!;
		const back = new URL(url.searchParams.get("redirect_uri")!);
		expect(back.hostname).toBe("127.0.0.1");
		back.searchParams.set("code", "the-code"); back.searchParams.set("state", url.searchParams.get("state")!); change(back.searchParams);
		// The real browser, on this computer only.
		void fetch(back).then(response => response.text(), () => {});
	};
}

/** A chosen server that needs a sign-in is left out of the turn with a warning, never an error. */
async function expectSkipped(run: (warn: (warning: string) => void) => Promise<unknown[]>, message: string) {
	const warnings: string[] = [];
	const connections = await run(warning => warnings.push(warning));
	expect(connections.filter(connection => (connection as { transport?: string }).transport === "http")).toEqual([]);
	expect(warnings.join(" ")).toContain(message);
	expect(warnings.join(" ")).toContain("ran without it");
}

function completedTurn(runtime: WorkspaceRuntime, id: string) {
	return new Promise<void>(resolve => {
		const unsubscribe = runtime.onThreadsChange(() => {
			if (runtime.store.getTask(id).status !== "completed") return;
			unsubscribe();
			resolve();
		});
	});
}

function milestone() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}

describe("MCP OAuth sign-in", () => {
	it("reads the Bearer challenge's parameters", () => {
		expect(parseWwwAuthenticate(`Bearer realm="x", resource_metadata="https://a.test/.well-known/oauth-protected-resource", scope="a b", error="invalid_token"`)).toEqual({ resourceMetadata: "https://a.test/.well-known/oauth-protected-resource", scope: "a b", error: "invalid_token" });
		expect(parseWwwAuthenticate("Basic realm=x")).toBeUndefined();
		expect(parseWwwAuthenticate(null)).toBeUndefined();
	});

	it("preserves a path's trailing slash in resource discovery and compares the issuer identifier exactly", async () => {
		const resourceUrl = serverUrl + "/", issuerId = issuer + "/tenant/";
		const resourceMetadata = "https://mcp.example.test/.well-known/oauth-protected-resource/mcp/";
		const fetchImpl = vi.fn(async (input: string | URL | Request) => String(input) === resourceMetadata
			? json({ resource: resourceUrl, authorization_servers: [issuerId] })
			: json({ issuer: issuer + "/tenant" })) as unknown as typeof fetch;
		expect(await findProtectedResource(fetchImpl, resourceUrl)).toMatchObject({ resource: resourceUrl });
		await expect(discoverOAuth(fetchImpl, resourceUrl)).rejects.toThrow("different issuer");
	});

	it("discovers protected-resource then authorization-server metadata, and refuses metadata for another server", async () => {
		const fake = fakeServers();
		const found = await discoverOAuth(fake.fetchImpl, serverUrl, { resourceMetadata: "https://mcp.example.test/.well-known/oauth-protected-resource/mcp" });
		expect(found).toMatchObject({ resource: serverUrl, scopes: ["read", "write"], metadata: { issuer, token_endpoint: `${issuer}/token` } });
		// Without a link, the path-specific well-known address comes first.
		await discoverOAuth(fake.fetchImpl, serverUrl);
		expect(fake.calls.at(-2)?.url).toBe("https://mcp.example.test/.well-known/oauth-protected-resource/mcp");
		const elsewhere = vi.fn(async (input: string | URL | Request) => String(input).includes("protected-resource") ? json({ resource: "https://evil.test/mcp", authorization_servers: [issuer] }) : fake.fetchImpl(input)) as unknown as typeof fetch;
		await expect(discoverOAuth(elsewhere, serverUrl)).rejects.toThrow("different address");
		const noPkce = vi.fn(async (input: string | URL | Request) => String(input).includes("authorization-server") ? json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token` }) : fake.fetchImpl(input)) as unknown as typeof fetch;
		await expect(discoverOAuth(noPkce, serverUrl)).rejects.toThrow("PKCE");
		const insecure = vi.fn(async (input: string | URL | Request) => String(input).includes("authorization-server") ? json({ issuer, authorization_endpoint: "http://auth.example.test/authorize", token_endpoint: `${issuer}/token`, code_challenge_methods_supported: ["S256"] }) : fake.fetchImpl(input)) as unknown as typeof fetch;
		await expect(discoverOAuth(insecure, serverUrl)).rejects.toThrow("HTTPS");
		// Metadata for /mcp doesn't cover /mcp-v2 (RFC 9728 §3.3 wants an exact match).
		await expect(discoverOAuth(fake.fetchImpl, "https://mcp.example.test/mcp-v2", { resourceMetadata: "https://mcp.example.test/.well-known/oauth-protected-resource/mcp" })).rejects.toThrow("different address");
		// Nor for /mcp/: identifiers must be identical, trailing slash included.
		await expect(discoverOAuth(fake.fetchImpl, "https://mcp.example.test/mcp/", { resourceMetadata: "https://mcp.example.test/.well-known/oauth-protected-resource/mcp" })).rejects.toThrow("different address");
		const malformed = vi.fn(async (input: string | URL | Request) => String(input).includes("protected-resource") ? json({ resource: serverUrl, authorization_servers: issuer }) : fake.fetchImpl(input)) as unknown as typeof fetch;
		await expect(discoverOAuth(malformed, serverUrl)).rejects.toThrow("malformed");
		// Metadata is read with redirects refused, and a body over 1 MB is not parsed.
		expect(fake.calls.find(call => call.url.includes("protected-resource"))?.init?.redirect).toBe("error");
		const huge = vi.fn(async () => new Response("{\"resource\":\"" + "x".repeat(1_100_000) + "\"}")) as unknown as typeof fetch;
		await expect(discoverOAuth(huge, serverUrl)).rejects.toThrow("doesn't publish");
	});

	it("probes with a stateless 2026-07-28 server/discover, and falls back to a 2025 initialize whose session it closes", async () => {
		const sent: { method?: string; body?: { method: string; params: { _meta?: Record<string, unknown> } }; headers: Headers }[] = [];
		const server = (modern: boolean) => vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const body = init?.body ? JSON.parse(String(init.body)) : undefined, headers = new Headers(init?.headers);
			sent.push({ method: init?.method, body, headers });
			if (init?.method === "DELETE") return new Response(null, { status: 204 });
			if (body.method === "server/discover") return modern ? json({ jsonrpc: "2.0", id: 0, result: { resultType: "complete", supportedVersions: ["2026-07-28"] } }) : json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Bad Request: No valid session ID provided" } }, 400);
			return json({ jsonrpc: "2.0", id: 0, result: {} }, 200, { "Mcp-Session-Id": "legacy-session" });
		}) as unknown as typeof fetch;
		expect(await probeMcp(server(true), serverUrl, { "X-Team": "a" })).toEqual({ status: 200, challenge: undefined });
		expect(sent).toHaveLength(1);
		expect(sent[0].body).toMatchObject({ method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "Phaseo" } } } });
		expect([sent[0].headers.get("mcp-method"), sent[0].headers.get("mcp-protocol-version"), sent[0].headers.get("x-team")]).toEqual(["server/discover", "2026-07-28", "a"]);
		sent.length = 0;
		expect(await probeMcp(server(false), serverUrl)).toEqual({ status: 200, challenge: undefined });
		await vi.waitFor(() => expect(sent.map(entry => entry.method === "DELETE" ? "DELETE" : entry.body?.method)).toEqual(["server/discover", "initialize", "DELETE"]));
		expect(sent[1].headers.get("mcp-method")).toBeNull();
		expect(sent[2].headers.get("mcp-session-id")).toBe("legacy-session");
		// A 401 is the same in either era, so it ends the probe with its challenge.
		sent.length = 0;
		const fake = fakeServers();
		expect(await probeMcp(fake.fetchImpl, serverUrl)).toMatchObject({ status: 401, challenge: { scope: "read write" } });
		expect(fake.calls.filter(call => call.url === serverUrl)).toHaveLength(1);
	});

	it("registers itself, signs in with PKCE through a loopback redirect, and keeps tokens in the vault", async () => {
		const fake = fakeServers(), vault = memoryVault(), statuses: [string, McpOAuthStatus | undefined][] = [];
		const oauth = new McpOAuth(vault, fake.fetchImpl, (id, status) => statuses.push([id, status]));
		oauth.open = browser(fake);
		await oauth.signIn(http);
		expect(statuses).toEqual([[http.id, "signed-in"]]);
		expect(await oauth.token(http.id)).toBe("access-1");
		// Dynamic registration says it is a native app (SEP-837), returning to a loopback address.
		const registration = JSON.parse(String(fake.calls.find(call => call.url === `${issuer}/register`)?.init?.body));
		expect(registration).toMatchObject({ client_name: "Phaseo", application_type: "native", token_endpoint_auth_method: "none" });
		expect(new URL(registration.redirect_uris[0]).hostname).toBe("127.0.0.1");
		const [resolved] = await oauth.resolve([{ ...http, oauth: { status: "signed-in" } }], () => true);
		expect(resolved).toMatchObject({ enabled: true, headers: { Authorization: "Bearer access-1" } });
		// A second sign-in reuses the registered client on the same port.
		oauth.open = browser(fake);
		await oauth.signIn(http);
		expect(fake.calls.filter(call => call.url === `${issuer}/register`)).toHaveLength(1);
		// Sign out forgets the tokens and asks the server to revoke them.
		await oauth.signOut(http);
		await expect(oauth.token(http.id)).rejects.toThrow("Not signed in");
		expect(fake.calls.some(call => call.url === `${issuer}/revoke`)).toBe(true);
		expect(statuses.at(-1)).toEqual([http.id, "needs-sign-in"]);
	});

	it("rejects a return whose state doesn't match, and exchanges no code", async () => {
		const fake = fakeServers(), oauth = new McpOAuth(memoryVault(), fake.fetchImpl);
		oauth.open = browser(fake, params => params.set("state", "forged"));
		await expect(oauth.signIn(http)).rejects.toThrow("didn't match");
		expect(fake.calls.some(call => call.url === `${issuer}/token`)).toBe(false);
		await expect(oauth.token(http.id)).rejects.toThrow("Not signed in");
	});

	it("uses the person's own client when the server doesn't register clients", async () => {
		const fake = fakeServers({ registration: false }), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		oauth.open = browser(fake);
		await expect(oauth.signIn(http)).rejects.toThrow("OAuth client you register");
		const own = await oauth.save({ ...http, oauth: { clientId: "my-client" } }, "my-secret", http);
		expect(own).toMatchObject({ oauth: { clientId: "my-client", clientSecret: true } });
		expect(JSON.stringify(own)).not.toContain("my-secret");
		oauth.open = browser(fake);
		await oauth.signIn(own);
		const exchange = fake.calls.find(call => call.url === `${issuer}/token`)!;
		expect(new Headers(exchange.init?.headers).get("authorization")).toBe(`Basic ${Buffer.from("my-client:my-secret").toString("base64")}`);
		expect(new URLSearchParams(String(exchange.init?.body)).has("client_secret")).toBe(false);
	});

	it("uses form-encoded credentials for token exchange and revocation", async () => {
		const fake = fakeServers({ registration: false }), oauth = new McpOAuth(memoryVault(), fake.fetchImpl);
		const own = await oauth.save({ ...http, oauth: { clientId: "my client" } }, "my secret", http);
		oauth.open = browser(fake);
		await oauth.signIn(own);
		await oauth.signOut(own);
		for (const endpoint of ["token", "revoke"]) {
			const request = fake.calls.find(call => call.url === `${issuer}/${endpoint}`);
			expect(new Headers(request?.init?.headers).get("authorization")).toBe(`Basic ${Buffer.from("my+client:my+secret").toString("base64")}`);
		}
	});

	it("refreshes a token about to expire, once for concurrent turns, and marks a refused refresh expired", async () => {
		const fake = fakeServers(), vault = memoryVault(), statuses: (McpOAuthStatus | undefined)[] = [];
		const oauth = new McpOAuth(vault, fake.fetchImpl, (_id, status) => statuses.push(status));
		oauth.open = browser(fake); await oauth.signIn(http);
		const id = `mcp-oauth-${http.id}`, stored = JSON.parse(vault.values.get(id)!);
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() + 10_000 } }));
		expect(await Promise.all([oauth.token(http.id), oauth.token(http.id), oauth.token(http.id)])).toEqual(["access-2", "access-2", "access-2"]);
		expect(fake.state.refreshes).toBe(1);
		// The server didn't rotate the refresh token, so the old one stays.
		expect(JSON.parse(vault.values.get(id)!).session).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-1" });
		expect(await oauth.check({ ...http, oauth: { status: "signed-in" } })).toBe("signed-in");

		const revoked = fakeServers({ refresh: "invalid_grant" }), other = new McpOAuth(vault, revoked.fetchImpl, (_id, status) => statuses.push(status));
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() - 1000 } }));
		// A chosen server whose sign-in is gone stops the turn with a way out, rather than quietly dropping its tools.
		await expectSkipped(warn => other.resolve([{ ...http, oauth: { status: "signed-in" } }], () => true, (_connection, warning) => warn(warning)), "sign-in expired or was revoked, so this turn ran without it. Sign in from Settings");
		expect(statuses.at(-1)).toBe("expired");
		await expectSkipped(warn => other.resolve([{ ...http, oauth: { status: "needs-sign-in" } }], () => true, (_connection, warning) => warn(warning)), "needs you to sign in");
		// So does a server with the person's own client before anyone signed in; one the chat turned off is left alone.
		await expectSkipped(warn => other.resolve([{ ...http, oauth: { clientId: "mine" } }], () => true, (_connection, warning) => warn(warning)), "needs you to sign in");
		expect(await other.resolve([{ ...http, oauth: { status: "needs-sign-in" } }], () => false)).toHaveLength(1);
	});

	it("keeps a still-valid token when a refresh times out, and fails a refresh of an expired one", async () => {
		const fake = fakeServers(), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		oauth.open = browser(fake); await oauth.signIn(http);
		const id = `mcp-oauth-${http.id}`, stored = JSON.parse(vault.values.get(id)!);
		oauth.fetchImpl = vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch;
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() + 10_000 } }));
		expect(await oauth.token(http.id)).toBe("access-1");
		let fail!: (error: Error) => void, asked!: () => void; const sent = new Promise<void>(resolve => { asked = resolve; });
		oauth.fetchImpl = vi.fn(() => { asked(); return new Promise<Response>((_resolve, reject) => { fail = reject; }); }) as unknown as typeof fetch;
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() + 10_000 } }));
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
		try {
			const late = oauth.token(http.id);
			await sent; vi.setSystemTime(Date.now() + 15_000); fail(new DOMException("timed out", "TimeoutError"));
			await expect(late).rejects.toThrow("couldn't be refreshed");
		} finally { vi.useRealTimers(); }
		oauth.fetchImpl = vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch;
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() - 1000 } }));
		await expectSkipped(warn => oauth.resolve([{ ...http, oauth: { status: "signed-in" } }], () => true, (_connection, warning) => warn(warning)), "couldn't refresh its sign-in");
	});

	it("never gives a forced refresh that joins a proactive one the refused token", async () => {
		const fake = fakeServers(), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		oauth.open = browser(fake); await oauth.signIn(http);
		const id = `mcp-oauth-${http.id}`, stored = JSON.parse(vault.values.get(id)!);
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() + 30_000 } }));
		let fail!: (error: Error) => void, asked!: () => void; const sent = new Promise<void>(resolve => { asked = resolve; });
		oauth.fetchImpl = vi.fn(() => { asked(); return new Promise<Response>((_resolve, reject) => { fail = reject; }); }) as unknown as typeof fetch;
		const proactive = oauth.token(http.id); await sent;
		const forced = oauth.token(http.id, true);
		fail(new DOMException("timed out", "TimeoutError"));
		// The proactive caller keeps the still-valid token; the forced one (its server refused that token) fails instead.
		expect(await proactive).toBe("access-1");
		await expect(forced).rejects.toThrow("couldn't be refreshed");
	});

	it("drops a refresh that finishes after sign-out, and never sends a token to another address", async () => {
		const fake = fakeServers(), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		oauth.open = browser(fake); await oauth.signIn(http);
		const id = `mcp-oauth-${http.id}`, stored = JSON.parse(vault.values.get(id)!);
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() - 1000 } }));
		let finish!: () => void, started!: () => void; const held = new Promise<void>(resolve => { finish = resolve; }), refreshing = new Promise<void>(resolve => { started = resolve; });
		oauth.fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => { if (String(input) === `${issuer}/token`) { started(); await held; } return fake.fetchImpl(input, init); }) as unknown as typeof fetch;
		const refresh = oauth.token(http.id);
		await refreshing;
		await oauth.signOut(http); finish();
		await expect(refresh).rejects.toThrow("changed while it was being refreshed");
		await expect(oauth.token(http.id)).rejects.toThrow("Not signed in");

		oauth.fetchImpl = fake.fetchImpl; oauth.open = browser(fake); await oauth.signIn(http);
		await expect(oauth.token(http.id, false, "https://other.example.test/mcp")).rejects.toThrow("different address");
		await expectSkipped(warn => oauth.resolve([{ ...http, url: "https://other.example.test/mcp", oauth: { status: "signed-in" } }], () => true, (_connection, warning) => warn(warning)), "expired or was revoked");
	});

	it("lets a sign-out that lands during a refresh's vault write win, and returns no old token after one", async () => {
		const fake = fakeServers(), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		oauth.open = browser(fake); await oauth.signIn(http);
		const id = `mcp-oauth-${http.id}`, stored = JSON.parse(vault.values.get(id)!);
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() - 1000 } }));
		// The refresh's vault write is held; sign-out is started while it is pending.
		let release!: () => void, writing!: () => void; const held = new Promise<void>(resolve => { release = resolve; }), pendingWrite = new Promise<void>(resolve => { writing = resolve; });
		const set = vault.set; let hold = true;
		vault.set = async (key: string, value: string) => { if (hold && JSON.parse(value).session?.accessToken === "access-2") { hold = false; writing(); await held; } return set(key, value); };
		const refresh = oauth.token(http.id);
		await pendingWrite;
		const signedOut = oauth.signOut(http); release();
		expect(await refresh).toBe("access-2");
		await signedOut;
		// The refresh committed first; sign-out ran after it and removed the session, so nothing brings it back.
		expect(JSON.parse(vault.values.get(id) ?? "{}").session).toBeUndefined();
		await expect(oauth.token(http.id)).rejects.toThrow("Not signed in");
		vault.set = set;

		// A refresh that fails for now returns the current token only while its sign-in is still current.
		oauth.open = browser(fake); await oauth.signIn(http);
		const again = JSON.parse(vault.values.get(id)!);
		vault.values.set(id, JSON.stringify({ ...again, session: { ...again.session, expiresAt: Date.now() + 10_000 } }));
		let fail!: (error: Error) => void, asked!: () => void; const sent = new Promise<void>(resolve => { asked = resolve; });
		oauth.fetchImpl = vi.fn((input: string | URL | Request, init?: RequestInit) => String(input) === `${issuer}/token` ? (asked(), new Promise<Response>((_resolve, reject) => { fail = reject; })) : fake.fetchImpl(input, init)) as unknown as typeof fetch;
		const late = oauth.token(http.id);
		await sent; await oauth.signOut(http); fail(new DOMException("timed out", "TimeoutError"));
		await expect(late).rejects.toThrow("changed while it was being refreshed");
	});

	it("doesn't hand out the old token when it expires while the refresh settles", async () => {
		const fake = fakeServers(), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		oauth.open = browser(fake); await oauth.signIn(http);
		const id = `mcp-oauth-${http.id}`, stored = JSON.parse(vault.values.get(id)!);
		vault.values.set(id, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() + 10_000 } }));
		oauth.fetchImpl = vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch;
		// The refresh fails while the token still has 10 s; its vault step is held until the clock has passed expiry.
		let release!: () => void, writing!: () => void; const held = new Promise<void>(resolve => { release = resolve; }), pendingWrite = new Promise<void>(resolve => { writing = resolve; });
		const set = vault.set; vault.set = async (key: string, value: string) => { writing(); await held; return set(key, value); };
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
		try {
			const late = oauth.token(http.id);
			await pendingWrite; vi.setSystemTime(Date.now() + 15_000); release();
			await expect(late).rejects.toThrow("couldn't be refreshed");
		} finally { vi.useRealTimers(); vault.set = set; }
	});

	it("doesn't hand out a refreshed token that expires during its vault write", async () => {
		const fake = fakeServers(), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		oauth.open = browser(fake);
		await oauth.signIn(http);
		oauth.fetchImpl = vi.fn(async () => json({ access_token: "refreshed", expires_in: 1 })) as unknown as typeof fetch;
		const writing = milestone(), release = milestone(), set = vault.set;
		vault.set = async (key, value) => { writing.resolve(); await release.promise; return set(key, value); };
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
		try {
			const pending = oauth.token(http.id, true);
			await writing.promise;
			vi.setSystemTime(Date.now() + 2000);
			release.resolve();
			await expect(pending).rejects.toThrow("couldn't be refreshed");
		} finally { release.resolve(); vi.useRealTimers(); }
	});

	it("publishes the local sign-out before revocation and keeps a later sign-in", async () => {
		const fake = fakeServers(), vault = memoryVault(), statuses: (McpOAuthStatus | undefined)[] = [];
		const oauth = new McpOAuth(vault, fake.fetchImpl, (_id, status) => statuses.push(status));
		const revoking = milestone(), release = milestone();
		oauth.open = browser(fake);
		await oauth.signIn(http);
		oauth.fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			if (String(input) === `${issuer}/revoke`) { revoking.resolve(); await release.promise; }
			return fake.fetchImpl(input, init);
		}) as unknown as typeof fetch;
		const signingOut = oauth.signOut(http);
		try {
			await revoking.promise;
			expect(statuses.at(-1)).toBe("needs-sign-in");
			await oauth.signIn(http);
		} finally { release.resolve(); await signingOut; }
		expect(statuses.at(-1)).toBe("signed-in");
		expect(await oauth.token(http.id)).toBe("access-2");
	});

	it("surfaces local sign-out failures and keeps its signed-in status", async () => {
		const fake = fakeServers(), vault = memoryVault(), statuses: (McpOAuthStatus | undefined)[] = [];
		const oauth = new McpOAuth(vault, fake.fetchImpl, (_id, status) => statuses.push(status));
		const own = await oauth.save({ ...http, oauth: { clientId: "mine" } }, undefined, http);
		oauth.open = browser(fake);
		await oauth.signIn(own);
		vault.remove = () => { throw new Error("Credential removal failed."); };
		await expect(oauth.signOut(own)).rejects.toThrow("Credential removal failed.");
		expect(statuses).toEqual(["signed-in"]);
		expect(fake.calls.some(call => call.url === `${issuer}/revoke`)).toBe(false);
	});

	it("removes a cancelled sign-in's session when a new secret is saved during its vault write", async () => {
		const fake = fakeServers({ registration: false }), vault = memoryVault(), statuses: (McpOAuthStatus | undefined)[] = [];
		const oauth = new McpOAuth(vault, fake.fetchImpl, (_id, status) => statuses.push(status));
		const own = await oauth.save({ ...http, oauth: { clientId: "my-client" } }, "old-secret", http);
		oauth.open = browser(fake);
		// The sign-in's session write is held; the person saves a new secret meanwhile, then the write lands.
		let release!: () => void, writing!: () => void; const held = new Promise<void>(resolve => { release = resolve; }), pendingWrite = new Promise<void>(resolve => { writing = resolve; });
		const set = vault.set; let hold = true;
		vault.set = async (key: string, value: string) => { if (hold && JSON.parse(value).session) { hold = false; writing(); await held; } return set(key, value); };
		const pending = oauth.signIn(own);
		await pendingWrite;
		const saved = oauth.save({ ...http, oauth: { clientId: "my-client" } }, "new-secret", own); release();
		await expect(pending).rejects.toThrow("cancelled"); await saved; vault.set = set;
		expect(JSON.parse(vault.values.get(`mcp-oauth-${http.id}`)!)).toEqual({ clientSecret: "new-secret" });
		expect(statuses).not.toContain("signed-in");
	});

	it("drops OAuth credentials when switching an HTTP server to stdio during sign-in", async () => {
		const fake = fakeServers(), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		const writing = milestone(), release = milestone(), set = vault.set;
		vault.set = async (key, value) => {
			if (JSON.parse(value).session) { writing.resolve(); await release.promise; }
			return set(key, value);
		};
		oauth.open = browser(fake);
		const pending = oauth.signIn(http);
		await writing.promise;
		const stdio: McpConnection = { id: http.id, name: http.name, enabled: true, transport: "stdio", executable: process.execPath, arguments: [] };
		const saved = oauth.save(stdio, undefined, http);
		release.resolve();
		await expect(pending).rejects.toThrow("cancelled");
		expect(await saved).toEqual(stdio);
		expect(vault.values.has(`mcp-oauth-${http.id}`)).toBe(false);
	});

	it("cancels an open sign-in when the client secret changes, and keeps the new secret", async () => {
		const fake = fakeServers({ registration: false }), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		const own = await oauth.save({ ...http, oauth: { clientId: "my-client" } }, "old-secret", http);
		const exchangeStarted = milestone();
		oauth.open = browser(fake);
		// The token exchange waits until the secret has changed, as if the person saved while the browser came back.
		let exchange!: () => void; const exchanged = new Promise<void>(resolve => { exchange = resolve; });
		const original = oauth.fetchImpl;
		oauth.fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => { if (String(input) === `${issuer}/token`) { exchangeStarted.resolve(); await exchanged; } return original(input, init); }) as unknown as typeof fetch;
		const pending = oauth.signIn(own);
		await exchangeStarted.promise;
		await oauth.save({ ...http, oauth: { clientId: "my-client" } }, "new-secret", own); exchange();
		await expect(pending).rejects.toThrow("cancelled");
		expect(JSON.parse(vault.values.get(`mcp-oauth-${http.id}`)!)).toEqual({ clientSecret: "new-secret" });
	});

	it("cancels an open sign-in when the server's address changes, and drops the person's secret with it", async () => {
		const fake = fakeServers({ registration: false }), vault = memoryVault(), oauth = new McpOAuth(vault, fake.fetchImpl);
		const own = await oauth.save({ ...http, oauth: { clientId: "my-client" } }, "my-secret", http);
		let opened!: () => void; const open = new Promise<void>(resolve => { opened = resolve; });
		oauth.open = () => { opened(); };
		const pending = oauth.signIn(own);
		await open;
		const moved = await oauth.save({ ...http, url: "https://moved.example.test/mcp", oauth: { clientId: "my-client" } }, undefined, own);
		await expect(pending).rejects.toThrow("cancelled");
		expect(moved).toMatchObject({ oauth: { clientId: "my-client" } }); expect(moved).not.toHaveProperty("oauth.clientSecret");
		expect(vault.values.has(`mcp-oauth-${http.id}`)).toBe(false);
	});

	it("marks a server needing sign-in from its protected-resource metadata, even with no challenge and its authorization server down", async () => {
		const fake = fakeServers();
		const quiet = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (url === serverUrl) return new Response(null, { status: 401 });
			if (new URL(url).origin === new URL(issuer).origin) throw new TypeError("fetch failed");
			return fake.fetchImpl(input, init);
		}) as unknown as typeof fetch;
		expect(await new McpOAuth(memoryVault(), quiet).check(http)).toBe("needs-sign-in");
		// A 401 from a server with no metadata at all isn't taken for an OAuth one.
		const bare = vi.fn(async (input: string | URL | Request) => new Response(null, { status: String(input) === serverUrl ? 401 : 404 })) as unknown as typeof fetch;
		expect(await new McpOAuth(memoryVault(), bare).check(http)).toBeUndefined();
	});

	it("validates sign-in commands and OAuth settings, dropping a status the renderer sends", () => {
		expect(validateMcpCommand({ type: "sign-in", id: http.id })).toEqual({ type: "sign-in", id: http.id });
		expect(() => validateMcpCommand({ type: "sign-in", id: "../x" })).toThrow();
		expect(validateMcpCommand({ type: "save", connection: { ...http, oauth: { status: "signed-in", clientId: " c ", redirectPort: 4100 } } }).connection).toEqual({ ...http, oauth: { clientId: "c", redirectPort: 4100 } });
		for (const oauth of [{ redirectPort: 80 }, { clientId: "a\nb" }, { scope: 5 }]) expect(() => validateMcpCommand({ type: "save", connection: { ...http, oauth } })).toThrow();
		expect(() => validateMcpCommand({ type: "save", connection: http, clientSecret: "s" })).toThrow("client ID");
	});
});

describe("MCP sign-in in the workspace", () => {
	it("never writes tokens to the workspace store, and gives a chat's turn the bearer token", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-mcp-oauth-")); let release!: () => void;
		const turn = new Promise<void>(resolve => { release = resolve; });
		const adapterCreated = milestone();
		const factory = vi.fn(() => { adapterCreated.resolve(); return { run: async () => { await turn; }, cancel: async () => { release(); } }; });
		const runtime = new WorkspaceRuntime(directory, factory, new SecretVault(path.join(directory, "credentials"), encryption));
		try {
			const fake = fakeServers(); runtime.mcpOAuth.fetchImpl = fake.fetchImpl; runtime.mcpOAuth.open = browser(fake);
			await runtime.mcp({ type: "save", connection: http });
			// Settings asks; the server's 401 marks it as needing a sign-in, and a chat leaves it out until then.
			expect((await runtime.mcp({ type: "check" })).mcpConnections[0]).toMatchObject({ oauth: { status: "needs-sign-in" } });
			await expectSkipped(warn => runtime.resolvedMcpConnections(undefined, undefined, (_connection, warning) => warn(warning)), "needs you to sign in");
			const overview = await runtime.mcp({ type: "sign-in", id: http.id });
			expect(overview.mcpConnections[0]).toMatchObject({ oauth: { status: "signed-in" } });
			// The write-ahead log too: committed rows can sit there until a checkpoint.
			const everywhere = [...["workspace.sqlite", "workspace.sqlite-wal"].filter(file => existsSync(path.join(directory, file))).map(file => readFileSync(path.join(directory, file)).toString("latin1")), ...readdirSync(path.join(directory, "credentials")).map(file => readFileSync(path.join(directory, "credentials", file)).toString("latin1"))].join("\n");
			expect(everywhere).not.toContain("access-1"); expect(everywhere).not.toContain("refresh-1");
			expect(JSON.stringify([overview, runtime.store.get(), runtime.store.getMcpConnections()])).not.toContain("access-1");
			// A rename keeps the sign-in.
			await runtime.mcp({ type: "save", connection: { ...http, name: "Renamed" } });
			expect(runtime.store.getMcpConnections()[0]).toMatchObject({ name: "Renamed", oauth: { status: "signed-in" } });
			const task = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "code" })).tasks[0];
			const completed = completedTurn(runtime, task.id);
			await runtime.command({ type: "send", id: task.id, text: "Use tools" }); await adapterCreated.promise;
			expect(factory.mock.calls[0]).toEqual(expect.arrayContaining([expect.arrayContaining([expect.objectContaining({ id: http.id, enabled: true, headers: { Authorization: "Bearer access-1" } })])]));
			release(); await completed;
			// Signing out leaves the server needing a sign-in again.
			expect((await runtime.mcp({ type: "sign-out", id: http.id })).mcpConnections[0]).toMatchObject({ oauth: { status: "needs-sign-in" } });
		} finally { release?.(); await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});
});

describe("Settings checks", () => {
	it("keeps a sign-in that completes while headers are being saved", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-mcp-check-"));
		const vault = new SecretVault(path.join(directory, "credentials"), encryption);
		const runtime = new WorkspaceRuntime(directory, undefined, vault);
		const writing = milestone(), release = milestone();
		try {
			const fake = fakeServers();
			runtime.mcpOAuth.fetchImpl = fake.fetchImpl;
			runtime.mcpOAuth.open = browser(fake);
			await runtime.mcp({ type: "save", connection: http });
			const set = vault.set.bind(vault);
			vault.set = async (key, value) => {
				if (key === `mcp-headers-${http.id}`) { writing.resolve(); await release.promise; }
				return set(key, value);
			};
			const save = runtime.mcp({ type: "save", connection: { ...http, secretHeaders: ["X-Example"] }, headers: { "X-Example": "custom" } });
			await writing.promise;
			await runtime.mcp({ type: "sign-in", id: http.id });
			release.resolve();
			expect((await save).mcpConnections[0]).toMatchObject({ secretHeaders: ["X-Example"], oauth: { status: "signed-in" } });
		} finally { release.resolve(); await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});

	it("keeps a newer sign-in when a check's refresh is refused", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-mcp-check-"));
		const vault = new SecretVault(path.join(directory, "credentials"), encryption);
		const runtime = new WorkspaceRuntime(directory, undefined, vault);
		const refreshing = milestone(), release = milestone();
		try {
			const fake = fakeServers();
			runtime.mcpOAuth.open = browser(fake);
			runtime.mcpOAuth.fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				if (new URLSearchParams(String(init?.body)).get("grant_type") === "refresh_token") {
					refreshing.resolve();
					await release.promise;
					return json({ error: "invalid_grant" }, 400);
				}
				return fake.fetchImpl(input, init);
			}) as unknown as typeof fetch;
			await runtime.mcp({ type: "save", connection: http });
			await runtime.mcp({ type: "sign-in", id: http.id });
			const key = `mcp-oauth-${http.id}`, stored = JSON.parse(await vault.get(key));
			await vault.set(key, JSON.stringify({ ...stored, session: { ...stored.session, expiresAt: Date.now() - 1 } }));
			const check = runtime.mcp({ type: "check" });
			await refreshing.promise;
			await runtime.mcp({ type: "sign-in", id: http.id });
			release.resolve();
			expect((await check).mcpConnections[0]).toMatchObject({ oauth: { status: "signed-in" } });
			expect(await runtime.mcpOAuth.token(http.id)).toBe("access-2");
		} finally { release.resolve(); await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});

	it("drops a check's 401 when the server's headers are saved while it runs, and records it otherwise", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-mcp-check-"));
		const runtime = new WorkspaceRuntime(directory, undefined, new SecretVault(path.join(directory, "credentials"), encryption));
		try {
			const fake = fakeServers();
			let release!: () => void, asked!: () => void; let held = new Promise<void>(resolve => { release = resolve; }), probing = new Promise<void>(resolve => { asked = resolve; });
			runtime.mcpOAuth.fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => { if (String(input) === serverUrl && init?.method === "POST") { asked(); await held; } return fake.fetchImpl(input, init); }) as unknown as typeof fetch;
			await runtime.mcp({ type: "save", connection: http });
			const check = runtime.mcp({ type: "check" });
			await probing;
			await runtime.mcp({ type: "save", connection: { ...http, secretHeaders: ["Authorization"] }, headers: { Authorization: "Bearer fixed" } });
			release(); await check;
			expect(runtime.store.getMcpConnections()[0]).not.toHaveProperty("oauth");
			// Unchanged since it started, a check's answer is recorded.
			held = new Promise<void>(resolve => { release = resolve; }); probing = new Promise<void>(resolve => { asked = resolve; });
			const again = runtime.mcp({ type: "check" });
			await probing; release();
			expect((await again).mcpConnections[0]).toMatchObject({ oauth: { status: "needs-sign-in" } });
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});
});

describe("MCP servers per chat", () => {
	const global: McpConnection = { id: "00000000-0000-4000-8000-0000000000b1", name: "Global", enabled: true, transport: "stdio", executable: process.execPath, arguments: [] };
	const off: McpConnection = { ...global, id: "00000000-0000-4000-8000-0000000000b2", name: "Off by default", enabled: false };
	const project: McpConnection = { ...global, id: "00000000-0000-4000-8000-0000000000b3", name: "Project", projectId: "p1" };
	const archived: McpConnection = { ...global, id: "00000000-0000-4000-8000-0000000000b4", archived: true };

	it("applies a chat's choices over Settings, inside its project only", () => {
		const choices = { [global.id]: false, [off.id]: true, [project.id]: false, [archived.id]: true };
		const result = chatMcpConnections([global, off, project, archived], { projectId: "p1", mcpServers: choices });
		expect(result.map(connection => connection.enabled && !connection.archived)).toEqual([false, true, false, false]);
		// Another project's server and an archived one stay as they were.
		expect(chatMcpConnections([project], { projectId: "p2", mcpServers: { [project.id]: false } })[0]).toBe(project);
		expect(chatMcpConnections([global], { mcpServers: undefined })[0]).toBe(global);
	});

	it("keeps only choices that differ from Settings", () => {
		expect(nextMcpChoices(global, false, {})).toEqual({ [global.id]: false });
		expect(nextMcpChoices(global, true, { mcpServers: { [global.id]: false } })).toEqual({});
		expect(nextMcpChoices(off, true, {})).toEqual({ [off.id]: true });
	});

	it("stores a chat's choices and gives its turn only the chosen servers", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-mcp-chat-")); let release!: () => void;
		const turn = new Promise<void>(resolve => { release = resolve; });
		const adapterCreated = milestone();
		const factory = vi.fn(() => { adapterCreated.resolve(); return { run: async () => { await turn; }, cancel: async () => { release(); } }; });
		const runtime = new WorkspaceRuntime(directory, factory);
		try {
			await runtime.mcp({ type: "save", connection: global }); await runtime.mcp({ type: "save", connection: off });
			const task = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "code" })).tasks[0];
			// An ID that isn't a saved server (the orchestration server's, a removed one) is dropped.
			const saved = await runtime.command({ type: "update-task", id: task.id, mcpServers: { [global.id]: false, [off.id]: true, "00000000-0000-4000-8000-0000000000ff": true } });
			expect(saved.tasks.find(value => value.id === task.id)?.mcpServers).toEqual({ [global.id]: false, [off.id]: true });
			expect(runtime.store.getTask(task.id).mcpServers).toEqual({ [global.id]: false, [off.id]: true });
			expect(() => validateCommand({ type: "update-task", id: task.id, mcpServers: { "not-an-id": true } })).toThrow("Invalid MCP server choice");
			expect(() => validateCommand({ type: "update-task", id: task.id, mcpServers: { [global.id]: "yes" } })).toThrow("Invalid MCP server choice");
			const completed = completedTurn(runtime, task.id);
			await runtime.command({ type: "send", id: task.id, text: "Use tools" }); await adapterCreated.promise;
			const connections = (factory.mock.calls[0] as unknown[])[3] as McpConnection[];
			expect(connections.filter(connection => connection.enabled && !connection.orchestration).map(connection => connection.id)).toEqual([off.id]);
			// The orchestration server still comes along.
			expect(connections.some(connection => connection.orchestration)).toBe(true);
			release(); await completed;
			await runtime.command({ type: "update-task", id: task.id, mcpServers: {} });
			expect(runtime.store.getTask(task.id).mcpServers).toBeUndefined();
		} finally { release?.(); await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});

	it("runs a chat's turn without a chosen server that needs a sign-in, and shows a warning", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-mcp-skip-"));
		const factory = vi.fn(() => ({ run: async () => {}, cancel: async () => {} }));
		const runtime = new WorkspaceRuntime(directory, factory);
		try {
			await runtime.mcp({ type: "save", connection: { ...http, oauth: { clientId: "mine" } } });
			const task = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "code" })).tasks[0];
			const completed = completedTurn(runtime, task.id);
			await runtime.command({ type: "send", id: task.id, text: "Use tools" });
			await completed;
			const connections = (factory.mock.calls[0] as unknown[])[3] as McpConnection[];
			expect(connections.some(connection => connection.id === http.id)).toBe(false);
			const warning = runtime.store.getTask(task.id).activities?.find(activity => activity.id.endsWith(`mcp-skipped:${http.id}`));
			expect(warning).toMatchObject({ title: "MCP server left out", status: "failed" });
			expect(warning?.text).toContain("“Tracker” needs you to sign in, so this turn ran without it");
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});

	it("skips saved MCP setup and warnings in Claude Chat mode", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-mcp-no-tools-"));
		const factory = vi.fn(() => ({ run: async () => {}, cancel: async () => {} }));
		const runtime = new WorkspaceRuntime(directory, factory);
		try {
			await runtime.mcp({ type: "save", connection: { ...http, oauth: { clientId: "mine" } } });
			const task = (await runtime.command({ type: "create-task", harness: "claude", model: "default", mode: "chat" })).tasks[0];
			const completed = completedTurn(runtime, task.id);
			await runtime.command({ type: "send", id: task.id, text: "Hello" });
			await completed;
			const connections = (factory.mock.calls[0] as unknown[])[3] as McpConnection[];
			expect(connections.every(connection => connection.orchestration)).toBe(true);
			expect(runtime.store.getTask(task.id).activities?.some(activity => activity.title === "MCP server left out")).toBeFalsy();
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});
});
