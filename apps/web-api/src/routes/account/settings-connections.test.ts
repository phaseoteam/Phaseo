import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
import { connectionKeyringFromEnv, decryptConnectionSecret } from "@/lib/mcp-connections-shared";
import { pkceChallenge } from "@/lib/mcp-connections-oauth";
import { __resetMcpConnectionsGateCacheForTests } from "@/lib/mcp-connections-access";

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const SERVER = "https://mcp.example.test/mcp";
const KEY = Buffer.alloc(32, 7).toString("base64");
const env = {
	ENV: "production" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_ANON_KEY: "anon-key",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
	STATSIG_SERVER_KEY: "statsig-server-key",
	MCP_CONNECTIONS_KEY_V1: KEY,
};
/** The Statsig gate mcp_connections: on for everyone, for some user IDs, off, or failing. */
let gate: { on: "all" | string[] } | { fail: true } = { on: "all" };
const executionCtx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as any;
const TOKENS: Record<string, string> = { "token-a": "user-a", "token-b": "user-b" };
const keyring = connectionKeyringFromEnv(env);

type Row = Record<string, any>;
type Upstream = { cimd?: boolean; open?: boolean; revocation?: boolean; tokenError?: string };
type Recorded = { url: URL; method: string; body: string; headers: Headers };

function matches(row: Row, params: URLSearchParams): boolean {
	for (const [column, filter] of params) {
		if (["select", "on_conflict", "order", "limit"].includes(column)) continue;
		const [op, ...rest] = filter.split(".");
		const value = rest.join(".");
		if (op === "eq" && String(row[column]) !== value) return false;
		if (op === "lt" && !(String(row[column]) < value)) return false;
	}
	return true;
}

/** mcp_connections_owner_handle_idx: one handle per person in a workspace. */
function handleTaken(rows: Row[], row: Row): boolean {
	return rows.some((other) => other.workspace_id === row.workspace_id && other.user_id === row.user_id && other.handle === row.handle);
}

/** An in-memory PostgREST for the connection tables, plus fake MCP and OAuth servers. */
function world(upstream: Upstream = {}) {
	const tables: Record<string, Row[]> = { mcp_connections: [], mcp_oauth_clients: [], mcp_oauth_pending: [], workspace_audit_events: [], users: [] };
	const requests: Recorded[] = [];
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(String(input), init);
		const url = new URL(request.url);
		const body = ["GET", "HEAD"].includes(request.method) ? "" : await request.clone().text();
		requests.push({ url, method: request.method, body, headers: request.headers });
		const path = url.pathname;

		if (url.hostname === "cloudflare-dns.com") return Response.json({ Answer: [{ type: 1, data: "93.184.216.34" }] });
		if (url.hostname === "api.statsig.com") {
			if ("fail" in gate) throw new Error("statsig down");
			const checked = JSON.parse(body) as { gateName: string; user: { userID: string } };
			const value = checked.gateName === "mcp_connections" && (gate.on === "all" || gate.on.includes(checked.user.userID));
			return Response.json({ name: checked.gateName, value });
		}
		if (url.hostname === "mcp.example.test") {
			if (path === "/mcp") {
				if (upstream.open) return Response.json({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: {} } });
				return new Response(null, { status: 401, headers: { "www-authenticate": 'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"' } });
			}
			if (path === "/.well-known/oauth-protected-resource/mcp") {
				return Response.json({ resource: SERVER, authorization_servers: ["https://auth.example.test"], scopes_supported: ["read"] });
			}
		}
		if (url.hostname === "auth.example.test") {
			if (path === "/.well-known/oauth-authorization-server") {
				return Response.json({
					issuer: "https://auth.example.test",
					authorization_endpoint: "https://auth.example.test/authorize",
					token_endpoint: "https://auth.example.test/token",
					registration_endpoint: "https://auth.example.test/register",
					...(upstream.revocation === false ? {} : { revocation_endpoint: "https://auth.example.test/revoke" }),
					code_challenge_methods_supported: ["S256"],
					client_id_metadata_document_supported: upstream.cimd === true,
				});
			}
			if (path === "/register") return Response.json({ client_id: "dcr-client" }, { status: 201 });
			if (path === "/token") {
				if (upstream.tokenError) return Response.json({ error: upstream.tokenError }, { status: 400 });
				return Response.json({ access_token: "upstream-access", refresh_token: "upstream-refresh", token_type: "Bearer", expires_in: 3600, scope: "read" });
			}
			if (path === "/revoke") return new Response(null, { status: 200 });
			return new Response(null, { status: 404 });
		}

		if (path.endsWith("/auth/v1/user")) {
			const id = TOKENS[request.headers.get("authorization")?.replace(/^Bearer /, "") ?? ""];
			if (!id) return Response.json({ message: "invalid token" }, { status: 401 });
			return Response.json({ id, email: `${id}@example.com`, app_metadata: {} });
		}
		if (path.endsWith("/workspace_members")) return Response.json([{ role: "member" }]);
		if (path.endsWith("/workspaces")) return Response.json([{ owner_user_id: "owner", slug: "workspace-a", name: "Workspace A" }]);

		const table = path.split("/").pop() ?? "";
		const rows = tables[table];
		if (!rows) throw new Error(`Unexpected fixture request: ${request.method} ${path}${url.search}`);
		if (request.method === "GET") {
			const columns = url.searchParams.get("select");
			const project = (row: Row) => !columns || columns === "*" ? row : Object.fromEntries(columns.split(",").map((column) => [column, row[column] ?? null]));
			return Response.json(rows.filter((row) => matches(row, url.searchParams)).map(project));
		}
		if (request.method === "POST") {
			const incoming = [JSON.parse(body)].flat() as Row[];
			const conflict = url.searchParams.get("on_conflict")?.split(",");
			const stored: Row[] = [];
			for (const row of incoming) {
				const existing = conflict ? rows.find((candidate) => conflict.every((column) => candidate[column] === row[column])) : null;
				if (existing) stored.push(Object.assign(existing, row));
				else if (table === "mcp_connections" && handleTaken(rows, row)) {
					return Response.json({ code: "23505", message: "duplicate key value violates unique constraint \"mcp_connections_owner_handle_idx\"" }, { status: 409 });
				}
				else if (table === "mcp_oauth_clients" && rows.some((candidate) => candidate.issuer === row.issuer && candidate.registration_kind === row.registration_kind)) {
					return Response.json({ code: "23505", message: "duplicate" }, { status: 409 });
				} else {
					const created = { id: row.id ?? crypto.randomUUID(), created_at: new Date().toISOString(), ...row };
					rows.push(created);
					stored.push(created);
				}
			}
			return Response.json(stored, { status: 201 });
		}
		if (request.method === "PATCH") {
			const changed = rows.filter((row) => matches(row, url.searchParams));
			const patch = JSON.parse(body) as Row;
			if (table === "mcp_connections" && "handle" in patch && changed.some((row) => handleTaken(rows.filter((other) => other !== row), { ...row, ...patch }))) {
				return Response.json({ code: "23505", message: "duplicate key value violates unique constraint \"mcp_connections_owner_handle_idx\"" }, { status: 409 });
			}
			for (const row of changed) Object.assign(row, patch);
			return Response.json(changed);
		}
		if (request.method === "DELETE") {
			const removed = rows.filter((row) => matches(row, url.searchParams));
			tables[table] = rows.filter((row) => !removed.includes(row));
			return Response.json(removed);
		}
		throw new Error(`Unexpected method ${request.method}`);
	}));
	return { tables: new Proxy(tables, { get: (target, name: string) => target[name] }), requests };
}

function call(path: string, init: RequestInit = {}, token: string | null = "token-a", overrides: Record<string, unknown> = {}) {
	return app.request(`https://phaseo.app/api/account/settings${path}`, {
		...init,
		headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", ...(init.headers ?? {}) },
	}, { ...env, ...overrides }, executionCtx);
}

function sessionCookie(accessToken: string) {
	return `sb-example-auth-token=base64-${Buffer.from(JSON.stringify({ access_token: accessToken, refresh_token: "r" })).toString("base64url")}`;
}

function start(serverUrl = SERVER, overrides: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
	return call("/connections/start", { method: "POST", body: JSON.stringify({ workspaceId: WORKSPACE, serverUrl, name: "Example Tracker", ...extra }) }, "token-a", overrides);
}

function rename(id: string, body: Record<string, unknown>, token = "token-a") {
	return call(`/connections/${id}`, { method: "PATCH", body: JSON.stringify({ workspaceId: WORKSPACE, ...body }) }, token);
}

async function stateOf(response: Response): Promise<string> {
	return new URL(((await response.json()) as { authorizationUrl: string }).authorizationUrl).searchParams.get("state") ?? "";
}

function callback(query: Record<string, string>, cookieToken: string | null = "token-a") {
	return app.request(`https://phaseo.app/api/account/settings/connections/callback?${new URLSearchParams(query)}`, {
		headers: cookieToken ? { cookie: sessionCookie(cookieToken) } : {},
	}, env, executionCtx);
}

function location(response: Response): URL {
	return new URL(response.headers.get("location") ?? "");
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	gate = { on: "all" };
	__resetMcpConnectionsGateCacheForTests();
});

describe("Connections sign-in", () => {
	it("registers Phaseo, then sends the person to sign in with PKCE and a resource indicator", async () => {
		const { tables, requests } = world();
		const response = await start();
		expect(response.status).toBe(200);
		const body = await response.json() as { mode: string; authorizationUrl: string; handle: string };
		expect(body).toMatchObject({ mode: "authorize", handle: "example-tracker" });

		const url = new URL(body.authorizationUrl);
		expect(`${url.origin}${url.pathname}`).toBe("https://auth.example.test/authorize");
		expect(Object.fromEntries(url.searchParams)).toMatchObject({
			response_type: "code",
			client_id: "dcr-client",
			redirect_uri: "https://phaseo.app/api/account/settings/connections/callback",
			code_challenge_method: "S256",
			resource: SERVER,
			scope: "read",
		});
		const registration = requests.find((request) => request.url.pathname === "/register");
		expect(JSON.parse(registration?.body ?? "{}")).toMatchObject({ token_endpoint_auth_method: "none", redirect_uris: ["https://phaseo.app/api/account/settings/connections/callback"] });

		const pending = tables.mcp_oauth_pending[0];
		expect(pending).toMatchObject({ user_id: "user-a", workspace_id: WORKSPACE, resource: SERVER, issuer: "https://auth.example.test", handle: null, connection_id: null, server_url_enc: null });
		expect(pending.state_hash).not.toBe(url.searchParams.get("state"));
		const verifier = await decryptConnectionSecret(keyring, pending.code_verifier_enc, { recordId: pending.id, field: "code_verifier", workspaceId: WORKSPACE, userId: "user-a" });
		expect(await pkceChallenge(verifier)).toBe(url.searchParams.get("code_challenge"));
		expect(tables.mcp_oauth_clients).toHaveLength(1);
	});

	it("uses Phaseo's client metadata document where the server supports it", async () => {
		const { tables, requests } = world({ cimd: true });
		const body = await (await start()).json() as { authorizationUrl: string };
		expect(new URL(body.authorizationUrl).searchParams.get("client_id")).toBe("https://phaseo.app/api/account/settings/connections/client-metadata.json");
		expect(requests.some((request) => request.url.pathname === "/register")).toBe(false);
		expect(tables.mcp_oauth_clients[0]).toMatchObject({ registration_kind: "cimd" });

		const document = await (await call("/connections/client-metadata.json", {}, null)).json();
		expect(document).toMatchObject({
			client_id: "https://phaseo.app/api/account/settings/connections/client-metadata.json",
			redirect_uris: ["https://phaseo.app/api/account/settings/connections/callback"],
			token_endpoint_auth_method: "none",
		});
	});

	it("stores encrypted tokens on callback, once, for the person who started it", async () => {
		const { tables, requests } = world();
		const { authorizationUrl } = await (await start()).json() as { authorizationUrl: string };
		const state = new URL(authorizationUrl).searchParams.get("state") ?? "";

		const response = await callback({ code: "auth-code", state, iss: "https://auth.example.test" });
		expect(response.status).toBe(302);
		expect(location(response).pathname).toBe("/settings/connections");
		expect(location(response).searchParams.get("connected")).toBe("example-tracker");

		const exchange = new URLSearchParams(requests.find((request) => request.url.pathname === "/token")?.body);
		expect(exchange.get("grant_type")).toBe("authorization_code");
		expect(exchange.get("resource")).toBe(SERVER);
		expect(exchange.get("client_id")).toBe("dcr-client");
		expect(await pkceChallenge(exchange.get("code_verifier") ?? "")).toBe(new URL(authorizationUrl).searchParams.get("code_challenge"));

		const connection = tables.mcp_connections[0];
		expect(connection).toMatchObject({ user_id: "user-a", handle: "example-tracker", status: "active", auth_kind: "oauth", resource: SERVER });
		expect(JSON.stringify(connection)).not.toContain("upstream-access");
		const context = { recordId: connection.id, workspaceId: WORKSPACE, userId: "user-a" };
		expect(await decryptConnectionSecret(keyring, connection.access_token_enc, { ...context, field: "access_token" })).toBe("upstream-access");
		expect(await decryptConnectionSecret(keyring, connection.refresh_token_enc, { ...context, field: "refresh_token" })).toBe("upstream-refresh");
		expect(tables.mcp_oauth_pending).toHaveLength(0);
		expect(tables.workspace_audit_events[0]).toMatchObject({ action: "mcp_connection.connected", target_type: "mcp_connection" });

		expect(location(await callback({ code: "auth-code", state })).searchParams.get("error")).toBe("state_invalid");
	});

	it("refuses a callback from another signed-in person, or with the wrong issuer", async () => {
		world();
		expect(location(await callback({ code: "c", state: await stateOf(await start()) }, "token-b")).searchParams.get("error")).toBe("session_mismatch");
		expect(location(await callback({ code: "c", state: await stateOf(await start()) }, null)).searchParams.get("error")).toBe("sign_in_required");
		expect(location(await callback({ code: "c", state: await stateOf(await start()), iss: "https://evil.example.test" })).searchParams.get("error")).toBe("authorization_issuer_mismatch");
	});

	it("checks the session before using up the sign-in, so the right person can still finish", async () => {
		const { tables } = world();
		const state = await stateOf(await start());
		expect(location(await callback({ code: "c", state }, "token-b")).searchParams.get("error")).toBe("session_mismatch");
		expect(location(await callback({ code: "c", state }, null)).searchParams.get("error")).toBe("sign_in_required");
		expect(tables.mcp_oauth_pending).toHaveLength(1);
		const done = await callback({ code: "auth-code", state, iss: "https://auth.example.test" });
		expect(location(done).searchParams.get("connected")).toBe("example-tracker");
		expect(tables.mcp_oauth_pending).toHaveLength(0);
	});

	it("saves servers that need no sign-in straight away", async () => {
		const { tables } = world({ open: true });
		const body = await (await start()).json();
		expect(body).toMatchObject({ mode: "connected", handle: "example-tracker" });
		expect(tables.mcp_connections[0]).toMatchObject({ auth_kind: "none", access_token_enc: null });
	});

	it("rejects private addresses and reports when Connections are off", async () => {
		world();
		const privateUrl = await start("https://127.0.0.1/mcp");
		expect(privateUrl.status).toBe(400);
		expect(await privateUrl.json()).toMatchObject({ error: "ssrf_url_private_network_not_allowed" });
		expect((await start("http://mcp.example.test/mcp")).status).toBe(400);
		const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect((await start(SERVER, { MCP_CONNECTIONS_KEY_V1: undefined })).status).toBe(503);
		expect(logged).toHaveBeenCalledWith(expect.stringContaining("MCP_CONNECTIONS_KEY_V1"));
		gate = { on: [] };
		__resetMcpConnectionsGateCacheForTests();
		expect((await start(SERVER)).status).toBe(503);
	});

	it("refuses a sign-in callback once the gate is off for that person", async () => {
		world();
		const state = await stateOf(await start());
		gate = { on: [] };
		__resetMcpConnectionsGateCacheForTests();
		expect(location(await callback({ state, code: "c", iss: "https://auth.example.test" })).searchParams.get("error")).toBe("connections_unavailable");
	});
});

describe("The mcp_connections gate", () => {
	const list = async (token: string, overrides: Record<string, unknown> = {}) =>
		(await call(`/connections?workspaceId=${WORKSPACE}`, {}, token, overrides)).json() as Promise<{ enabled: boolean; connections: Row[] }>;

	it("hides Connections everywhere when it is off", async () => {
		const { tables } = world();
		gate = { on: [] };
		tables.mcp_connections.push({ id: "00000000-0000-4000-8000-0000000000c1", workspace_id: WORKSPACE, user_id: "user-a", handle: "linear", display_name: "Linear", server_url: SERVER, status: "active", created_at: "2026-10-22T00:00:00Z" });
		expect(await list("token-a")).toMatchObject({ enabled: false, connections: [] });
		expect((await start()).status).toBe(503);
		expect((await rename("00000000-0000-4000-8000-0000000000c1", { handle: "work" })).status).toBe(503);
		expect(tables.mcp_connections[0].handle).toBe("linear");
	});

	it("turns on for one user only", async () => {
		world();
		gate = { on: ["user-a"] };
		expect((await list("token-a")).enabled).toBe(true);
		expect((await list("token-b")).enabled).toBe(false);
	});

	it("fails closed when Statsig can't be reached or isn't configured", async () => {
		world();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		gate = { fail: true };
		expect((await list("token-a")).enabled).toBe(false);
		__resetMcpConnectionsGateCacheForTests();
		gate = { on: "all" };
		expect((await list("token-a", { STATSIG_SERVER_KEY: undefined })).enabled).toBe(false);
	});
});

describe("Connections list and removal", () => {
	it("lists only the caller's connections and never returns tokens", async () => {
		const { tables } = world();
		tables.mcp_connections.push(
			{ id: "00000000-0000-4000-8000-0000000000c1", workspace_id: WORKSPACE, user_id: "user-a", handle: "linear", display_name: "Linear", server_url: SERVER, access_token_enc: "mcpv1.x.y", status: "active", created_at: "2026-10-22T00:00:00Z" },
			{ id: "00000000-0000-4000-8000-0000000000c2", workspace_id: WORKSPACE, user_id: "user-b", handle: "notion", display_name: "Notion", server_url: SERVER, status: "active", created_at: "2026-10-22T00:00:00Z" },
		);
		const response = await call(`/connections?workspaceId=${WORKSPACE}`);
		const body = await response.json() as { enabled: boolean; mcpUrl: string; connections: Row[] };
		expect(body.enabled).toBe(true);
		expect(body.mcpUrl).toBe("https://mcp.phaseo.app/mcp");
		expect(body.connections.map((row) => row.handle)).toEqual(["linear"]);
		expect(JSON.stringify(body)).not.toContain("mcpv1");
	});

	it("says whether Chat offers Connections when mobile Chat asks with for=chat", async () => {
		const open = world();
		gate = { on: ["user-a"] };
		const asked = await call(`/connections?workspaceId=${WORKSPACE}&for=chat`).then((r) => r.json());
		expect(asked).toMatchObject({ enabled: true, chatEnabled: true });
		const checked = open.requests.find((request) => request.url.hostname === "api.statsig.com");
		expect(JSON.parse(checked?.body ?? "{}")).toMatchObject({ gateName: "mcp_connections", user: { userID: "user-a", customIDs: { workspaceID: WORKSPACE } } });
		// Settings doesn't ask for chatEnabled.
		const settings = await call(`/connections?workspaceId=${WORKSPACE}`).then((r) => r.json()) as Record<string, unknown>;
		expect("chatEnabled" in settings).toBe(false);
		// Off for someone outside the gate.
		expect(await call(`/connections?workspaceId=${WORKSPACE}&for=chat`, {}, "token-b").then((r) => r.json())).toMatchObject({ enabled: false, chatEnabled: false });
	});

	it("revokes upstream, removes the connection and records it", async () => {
		const { tables, requests } = world();
		const { authorizationUrl } = await (await start()).json() as { authorizationUrl: string };
		await callback({ code: "auth-code", state: new URL(authorizationUrl).searchParams.get("state") ?? "" });
		const id = tables.mcp_connections[0].id;

		expect((await call(`/connections/${id}?workspaceId=${WORKSPACE}`, { method: "DELETE" }, "token-b")).status).toBe(404);
		const response = await call(`/connections/${id}?workspaceId=${WORKSPACE}`, { method: "DELETE" });
		expect(await response.json()).toEqual({ success: true, upstreamRevoked: true });
		const revoke = new URLSearchParams(requests.find((request) => request.url.pathname === "/revoke")?.body);
		expect(revoke.get("token")).toBe("upstream-refresh");
		expect(revoke.get("token_type_hint")).toBe("refresh_token");
		expect(tables.mcp_connections).toHaveLength(0);
		expect(tables.workspace_audit_events.at(-1)).toMatchObject({ action: "mcp_connection.disconnected" });
	});
});

describe("Connection handles", () => {
	it("defaults to the service name, adds -2 for a second connection, and accepts a chosen handle", async () => {
		const { tables } = world({ open: true });
		expect(await (await start()).json()).toMatchObject({ handle: "example-tracker" });
		expect(await (await start()).json()).toMatchObject({ handle: "example-tracker-2" });
		expect(await (await start(SERVER, {}, { handle: "tracker" })).json()).toMatchObject({ handle: "tracker" });
		expect(tables.mcp_connections.map((row) => row.handle)).toEqual(["example-tracker", "example-tracker-2", "tracker"]);

		const taken = await start(SERVER, {}, { handle: "tracker" });
		expect(taken.status).toBe(409);
		expect(await taken.json()).toMatchObject({ error: "handle_taken", message: "You already have a connection called tracker." });
		const invalid = await start(SERVER, {}, { handle: "Tracker_1" });
		expect(invalid.status).toBe(400);
		expect(await invalid.json()).toMatchObject({ error: "invalid_handle" });
	});

	it("keeps a chosen handle through sign-in, and picks the next free default otherwise", async () => {
		const { tables } = world();
		const chosen = await stateOf(await start(SERVER, {}, { handle: "work-tracker" }));
		expect(tables.mcp_oauth_pending[0].handle).toBe("work-tracker");
		const first = await stateOf(await start());
		const second = await stateOf(await start());
		expect(location(await callback({ code: "a", state: chosen })).searchParams.get("connected")).toBe("work-tracker");
		expect(location(await callback({ code: "a", state: first })).searchParams.get("connected")).toBe("example-tracker");
		expect(location(await callback({ code: "a", state: second })).searchParams.get("connected")).toBe("example-tracker-2");
		expect(tables.mcp_connections.map((row) => row.handle)).toEqual(["work-tracker", "example-tracker", "example-tracker-2"]);
	});

	it("reconnects the same connection, keeping its handle and bumping its token version", async () => {
		const { tables } = world();
		await callback({ code: "a", state: await stateOf(await start()) });
		const connection = tables.mcp_connections[0];
		await rename(connection.id, { handle: "tracker" });
		const before = Number(connection.token_version);
		const state = await stateOf(await start("ignored", {}, { connectionId: connection.id }));
		expect(tables.mcp_oauth_pending[0]).toMatchObject({ connection_id: connection.id, handle: "tracker", server_url: SERVER });
		expect(location(await callback({ code: "b", state })).searchParams.get("connected")).toBe("tracker");
		expect(tables.mcp_connections).toHaveLength(1);
		expect(Number(tables.mcp_connections[0].token_version)).toBeGreaterThan(before);
		expect(tables.workspace_audit_events.at(-1)).toMatchObject({ action: "mcp_connection.reconnected" });
		expect((await start(SERVER, {}, { connectionId: "00000000-0000-4000-8000-0000000000ff" })).status).toBe(404);
	});

	it("renames a connection, refusing taken, invalid and other people's handles", async () => {
		const { tables } = world({ open: true });
		await start();
		await start();
		const [first, second] = tables.mcp_connections;
		const renamed = await rename(first.id, { handle: "linear-work" });
		expect(await renamed.json()).toEqual({ success: true, handle: "linear-work" });
		expect(first.handle).toBe("linear-work");
		expect(tables.workspace_audit_events.at(-1)).toMatchObject({ action: "mcp_connection.renamed" });

		const taken = await rename(second.id, { handle: "linear-work" });
		expect(taken.status).toBe(409);
		expect(await taken.json()).toMatchObject({ error: "handle_taken" });
		expect((await rename(second.id, { handle: "Linear Work" })).status).toBe(400);
		expect((await rename(second.id, { handle: "-x" })).status).toBe(400);
		expect((await rename(second.id, {})).status).toBe(400);
		expect((await rename(second.id, { handle: "mine" }, "token-b")).status).toBe(404);
		expect(second.handle).toBe("example-tracker-2");
	});

	it("marks changed tools as reviewed", async () => {
		const { tables } = world({ open: true });
		await start();
		const connection = tables.mcp_connections[0];
		Object.assign(connection, { tools_changed: ["create_issue"], tools_changed_at: "2026-12-09T00:00:00Z" });
		const listed = await (await call(`/connections?workspaceId=${WORKSPACE}`)).json() as { connections: Row[] };
		expect(listed.connections[0]).toMatchObject({ tools_changed: ["create_issue"] });
		expect((await rename(connection.id, { toolsReviewed: true })).status).toBe(200);
		expect(connection.tools_changed).toEqual([]);
		expect(connection.tools_reviewed_at).toEqual(expect.any(String));
	});
});

describe("Server URLs with secrets", () => {
	it("stores and lists a redacted URL, keeps the real one sealed, and reconnects with it", async () => {
		const { tables, requests } = world({ open: true });
		const secretUrl = `${SERVER}?api_key=sk-secret-123&region=eu`;
		expect((await start(secretUrl)).status).toBe(200);
		const connection = tables.mcp_connections[0];
		expect(connection.server_url).toBe(`${SERVER}?api_key=redacted&region=eu`);
		const context = { recordId: connection.id, field: "server_url" as const, workspaceId: WORKSPACE, userId: "user-a" };
		expect(await decryptConnectionSecret(keyring, connection.server_url_enc, context)).toBe(secretUrl);
		const listed = await (await call(`/connections?workspaceId=${WORKSPACE}`)).text();
		expect(listed).not.toContain("sk-secret-123");
		expect(listed).not.toContain("server_url_enc");

		const probes = requests.filter((request) => request.url.hostname === "mcp.example.test").length;
		expect((await start("ignored", {}, { connectionId: connection.id })).status).toBe(200);
		const reprobe = requests.filter((request) => request.url.hostname === "mcp.example.test").slice(probes);
		expect(reprobe[0]?.url.searchParams.get("api_key")).toBe("sk-secret-123");
		expect(await decryptConnectionSecret(keyring, tables.mcp_connections[0].server_url_enc, context)).toBe(secretUrl);
	});

	it("refuses addresses with a username and password", async () => {
		const { tables } = world({ open: true });
		const response = await start("https://user:pa55@mcp.example.test/mcp");
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "url_credentials_not_supported" });
		expect(tables.mcp_connections).toHaveLength(0);
	});
});
