import { Hono } from "hono";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { getDataClient } from "@/data/supabase";
import { withSessionAuthorization } from "@/auth/sessionCookie";
import { recordWorkspaceAuditEvent } from "@/lib/audit/workspaceAudit";
import {
	connectionKeyringFromEnv,
	decryptConnectionSecret,
	encryptConnectionSecret,
	handleFromName,
	hashOAuthState,
	isValidHandle,
	nextFreeHandle,
	redactServerUrl,
	type ConnectionKeyring,
} from "@/lib/mcp-connections-shared";
import {
	McpOAuthError,
	buildAuthorizationUrl,
	checkAuthorizationResponseIssuer,
	exchangeAuthorizationCode,
	probeMcpServer,
	randomUrlToken,
	registerClient,
	revokeToken,
	type AuthorizationServerMetadata,
	type ClientRegistration,
	type OAuthFetch,
} from "@/lib/mcp-connections-oauth";
import { SsrfError, safeFetch, validatePublicUrl } from "@/lib/ssrf";
import { mcpConnectionsEnabled } from "@/lib/mcp-connections-access";
import { requireAccountWorkspace, type AccountWorkspaceContext } from "./context";

// Connections: remote MCP servers (Linear, Notion, Sentry, ...) a person signs
// in to once, then uses through Phaseo's own MCP server. Connections are always
// personal: only the person who connected can list or call them, and calls run
// with their upstream account.
//
// Signing in follows the MCP authorization spec (see lib/mcp-connections-oauth).
// Phaseo identifies itself with a client ID metadata document where the
// server supports it (served below), and otherwise registers dynamically.
// Tokens and PKCE verifiers are encrypted with MCP_CONNECTIONS_KEY_V<n> and
// never returned.
//
// The OAuth redirect is https://phaseo.app/api/account/settings/connections/callback
// (PHASEO_WEB_ORIGIN changes the origin), served straight by this Worker like
// the Slack callback. The browser arrives with its Supabase session cookie, and
// the callback requires that user to be the one who started the sign-in.

const CALLBACK_PATH = "/api/account/settings/connections/callback";
const CLIENT_METADATA_PATH = "/api/account/settings/connections/client-metadata.json";
const SETTINGS_PATH = "/settings/connections";
const DEFAULT_WEB_ORIGIN = "https://phaseo.app";
const DEFAULT_MCP_URL = "https://mcp.phaseo.app/mcp";
const MAX_CONNECTIONS_PER_PERSON = 25;
const UPSTREAM_TIMEOUT_MS = 10_000;
const UPSTREAM_MAX_BYTES = 256 * 1024;
const OAUTH_CODE_PATTERN = /^[\x21-\x7e]{1,2048}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// server_url is the stored display form (no userinfo or secret query values);
// server_url_enc and the token columns are never selected for the browser.
const CONNECTION_COLUMNS = "id,handle,display_name,server_url,auth_kind,status,scopes,tools_changed_at,tools_reviewed_at,tools_changed,disabled_tools,last_used_at,last_error,created_at,updated_at";
const HANDLE_MESSAGE = "Use 1-40 lowercase letters, digits or hyphens, starting and ending with a letter or digit.";

type Body = Record<string, unknown>;
type OAuthClientRow = {
	id: string;
	issuer: string;
	registration_kind: "cimd" | "dcr";
	client_id: string;
	client_secret_enc: string | null;
	metadata: Record<string, unknown> | null;
};

function json(c: any, body: unknown, status = 200) {
	return c.json(body, status, PRIVATE_NO_STORE_HEADERS);
}

async function readBody(c: any): Promise<Body> {
	const body = await c.req.json().catch(() => null);
	return body && typeof body === "object" && !Array.isArray(body) ? body as Body : {};
}

function requestId(c: any): string | null {
	return c.req.header("x-request-id") ?? c.req.header("cf-ray") ?? null;
}

export function connectionsWebOrigin(env: Env): string {
	const configured = env.PHASEO_WEB_ORIGIN?.trim();
	if (configured) {
		try {
			const url = new URL(configured);
			if (url.protocol === "https:" || (env.ENV !== "production" && url.protocol === "http:")) return url.origin;
		} catch {}
	}
	return DEFAULT_WEB_ORIGIN;
}

export function connectionsRedirectUri(env: Env): string {
	return `${connectionsWebOrigin(env)}${CALLBACK_PATH}`;
}

/** Phaseo's OAuth client ID wherever client ID metadata documents are supported: the document's own URL. */
export function connectionsClientMetadataUrl(env: Env): string {
	return `${connectionsWebOrigin(env)}${CLIENT_METADATA_PATH}`;
}

function keyring(env: Env): ConnectionKeyring | null {
	const ring = connectionKeyringFromEnv(env as unknown as Record<string, unknown>);
	return ring.keys[ring.activeVersion] ? ring : null;
}

/**
 * The keyring when Connections are on for this person (the Statsig gate mcp_connections), else null.
 * The gate is the only switch; with it on and no encryption key, Connections stay off and the Worker logs why.
 */
async function connectionsKeyring(env: Env, context: AccountWorkspaceContext): Promise<ConnectionKeyring | null> {
	if (!(await mcpConnectionsEnabled(env, context.client, { userId: context.user.id, email: context.user.email ?? null, workspaceId: context.workspaceId }))) return null;
	const ring = keyring(env);
	if (!ring) console.error("[web-api] Connections are on for this user, but MCP_CONNECTIONS_KEY_V1 (or the active key version) is not set; treating Connections as off");
	return ring;
}

function notAvailable(c: any) {
	return json(c, { error: "connections_unavailable", message: "Connections are not available yet" }, 503);
}

/** safeFetch with the limits every upstream OAuth and probe request gets. */
const upstreamFetch: OAuthFetch = (input, init) => safeFetch(input, init, { timeoutMs: UPSTREAM_TIMEOUT_MS, maxBytes: UPSTREAM_MAX_BYTES });

function redirectToSettings(env: Env, params: Record<string, string>): Response {
	const url = new URL(SETTINGS_PATH, connectionsWebOrigin(env));
	for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
	return new Response(null, {
		status: 302,
		headers: { Location: url.toString(), "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
	});
}

async function audit(c: any, context: AccountWorkspaceContext, action: string, target: { id: string; name: string }, metadata: Record<string, unknown>) {
	await recordWorkspaceAuditEvent(context.client as never, {
		workspaceId: context.workspaceId,
		actorUserId: context.user.id,
		action: `mcp_connection.${action}`,
		targetType: "mcp_connection",
		targetId: target.id,
		targetName: target.name,
		metadata,
		requestId: requestId(c),
	});
}

function errorCode(error: unknown): string {
	if (error instanceof McpOAuthError || error instanceof SsrfError) return error.code;
	return "connect_failed";
}

const ERROR_MESSAGES: Record<string, string> = {
	server_unreachable: "That server did not answer like an MCP server.",
	registration_unsupported: "This server only accepts apps it has approved, so Phaseo can't connect to it yet.",
	registration_failed: "The server refused to register Phaseo.",
	authorization_server_pkce_unsupported: "This server's sign-in does not support PKCE, which Phaseo requires.",
	authorization_server_metadata_not_found: "Could not find this server's sign-in details.",
	resource_metadata_mismatch: "The server's sign-in details are for a different address.",
	ssrf_url_private_network_not_allowed: "That address is on a private network.",
	ssrf_url_must_use_https: "The server address must use https.",
	ssrf_url_dns_resolution_failed: "Could not look up that server.",
	ssrf_timeout: "The server took too long to answer.",
};

function connectFailure(c: any, error: unknown) {
	const code = errorCode(error);
	return json(c, { error: code, message: ERROR_MESSAGES[code] ?? "Could not connect to that server." }, 422);
}

function sanitizeName(value: unknown, fallback: string): string {
	const text = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100) : "";
	return text || fallback;
}

type OwnedConnection = { id: string; handle: string; display_name: string; server_url: string; server_url_enc: string | null; token_version: number | string | null };

/** The caller's own connections in this workspace, for handle choices and reconnects. */
async function ownedConnections(context: AccountWorkspaceContext): Promise<OwnedConnection[] | null> {
	const rows = await context.client.from("mcp_connections").select("id,handle,display_name,server_url,server_url_enc,token_version")
		.eq("workspace_id", context.workspaceId).eq("user_id", context.user.id);
	return rows.error ? null : (rows.data ?? []) as OwnedConnection[];
}

/**
 * What to store for a server URL: the display form in server_url, and the real
 * URL sealed in server_url_enc only when the display form had to drop userinfo
 * or secret-looking query values. The list API only ever returns server_url.
 */
async function sealServerUrl(ring: ConnectionKeyring, serverUrl: string, recordId: string, context: AccountWorkspaceContext): Promise<{ server_url: string; server_url_enc: string | null }> {
	const redacted = redactServerUrl(serverUrl);
	return {
		server_url: redacted.url,
		server_url_enc: redacted.hadSecrets
			? await encryptConnectionSecret(ring, serverUrl, { recordId, field: "server_url", workspaceId: context.workspaceId, userId: context.user.id })
			: null,
	};
}

async function openServerUrl(ring: ConnectionKeyring, row: { server_url: string; server_url_enc?: string | null }, recordId: string, context: AccountWorkspaceContext): Promise<string> {
	return row.server_url_enc
		? decryptConnectionSecret(ring, row.server_url_enc, { recordId, field: "server_url", workspaceId: context.workspaceId, userId: context.user.id })
		: row.server_url;
}

/**
 * A version newer than any the row has had. Token writes from a refresh only
 * apply while the version they read is current, so a reconnect always wins.
 */
function nextTokenVersion(current: unknown): number {
	return Math.max(Date.now(), (Number(current) || 0) + 1);
}

type HandleChoice = { handle: string; chosen: boolean } | { error: string; status: 400 | 409; message: string };

/** A handle the person asked for, or the service name made unique among their connections. */
function chooseHandle(requested: unknown, displayName: string, owned: OwnedConnection[]): HandleChoice {
	if (requested !== undefined && requested !== null && requested !== "") {
		if (!isValidHandle(requested)) return { error: "invalid_handle", status: 400, message: HANDLE_MESSAGE };
		if (owned.some((row) => row.handle === requested)) return { error: "handle_taken", status: 409, message: `You already have a connection called ${requested}.` };
		return { handle: requested, chosen: true };
	}
	return { handle: nextFreeHandle(handleFromName(displayName), owned.map((row) => row.handle)), chosen: false };
}

type SaveResult = { ok: true; id: string; handle: string; reconnected: boolean } | { ok: false; error: "handle_taken" | "save_failed" };

/**
 * Saves a connection. A reconnect updates the existing row (keeping its handle);
 * a new connection is inserted, and if its default handle was taken meanwhile it
 * moves to the next free one. A handle the person chose is never changed.
 */
async function saveConnection(
	context: AccountWorkspaceContext,
	ring: ConnectionKeyring,
	input: { existingId: string | null; handle: string; chosen: boolean; displayName: string; serverUrl: string; fields: (id: string) => Promise<Record<string, unknown>> },
): Promise<SaveResult> {
	if (input.existingId) {
		const fields = await input.fields(input.existingId);
		const updated = await context.client.from("mcp_connections")
			.update({ ...fields, ...(await sealServerUrl(ring, input.serverUrl, input.existingId, context)), updated_at: new Date().toISOString() })
			.eq("id", input.existingId).eq("workspace_id", context.workspaceId).eq("user_id", context.user.id)
			.select("id,handle").maybeSingle();
		if (updated.error) return { ok: false, error: "save_failed" };
		if (updated.data) return { ok: true, id: input.existingId, handle: String(updated.data.handle), reconnected: true };
		// Disconnected while signing in: save it as a new connection.
	}
	let handle = input.handle;
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const id = crypto.randomUUID();
		const inserted = await context.client.from("mcp_connections").insert({
			id,
			workspace_id: context.workspaceId,
			user_id: context.user.id,
			handle,
			...(await input.fields(id)),
			...(await sealServerUrl(ring, input.serverUrl, id, context)),
			updated_at: new Date().toISOString(),
		});
		if (!inserted.error) return { ok: true, id, handle, reconnected: false };
		if (inserted.error.code !== "23505") return { ok: false, error: "save_failed" };
		if (input.chosen) return { ok: false, error: "handle_taken" };
		const owned = await ownedConnections(context);
		if (!owned) return { ok: false, error: "save_failed" };
		handle = nextFreeHandle(handleFromName(input.displayName), owned.map((row) => row.handle));
	}
	return { ok: false, error: "save_failed" };
}

function authServerFromRow(row: OAuthClientRow): AuthorizationServerMetadata {
	const metadata = (row.metadata ?? {}) as Partial<AuthorizationServerMetadata>;
	return { ...metadata, issuer: row.issuer } as AuthorizationServerMetadata;
}

function tokenEndpointAuthMethod(row: OAuthClientRow): ClientRegistration["tokenEndpointAuthMethod"] {
	const method = (row.metadata ?? {}).token_endpoint_auth_method;
	return method === "client_secret_basic" || method === "client_secret_post" ? method : "none";
}

/**
 * The client Phaseo uses with this authorization server: its metadata document
 * where supported, otherwise a dynamic registration kept for every later
 * connection to the same issuer.
 */
async function oauthClientFor(env: Env, context: AccountWorkspaceContext, ring: ConnectionKeyring, authServer: AuthorizationServerMetadata): Promise<OAuthClientRow> {
	const redirectUri = connectionsRedirectUri(env);
	const kind = authServer.client_id_metadata_document_supported ? "cimd" : "dcr";
	const existing = await context.client.from("mcp_oauth_clients").select("id,issuer,registration_kind,client_id,client_secret_enc,metadata")
		.eq("issuer", authServer.issuer).eq("registration_kind", kind).eq("redirect_uri", redirectUri).maybeSingle();
	if (existing.error) throw new McpOAuthError("lookup_failed");
	if (existing.data) {
		const row = existing.data as OAuthClientRow;
		// Keep the endpoints current; the registration itself stays.
		const metadata = { ...authServer, token_endpoint_auth_method: tokenEndpointAuthMethod(row) };
		await context.client.from("mcp_oauth_clients").update({ metadata, updated_at: new Date().toISOString() }).eq("id", row.id);
		return { ...row, metadata };
	}

	const registration: ClientRegistration = kind === "cimd"
		? { kind, clientId: connectionsClientMetadataUrl(env), clientSecret: null, tokenEndpointAuthMethod: "none" }
		: await registerClient(upstreamFetch, authServer, {
			redirectUri,
			clientName: "Phaseo",
			clientUri: connectionsWebOrigin(env),
			logoUri: `${connectionsWebOrigin(env)}/apple-touch-icon.png`,
		});
	const id = crypto.randomUUID();
	const row = {
		id,
		issuer: authServer.issuer,
		registration_kind: kind,
		redirect_uri: redirectUri,
		client_id: registration.clientId,
		client_secret_enc: registration.clientSecret
			? await encryptConnectionSecret(ring, registration.clientSecret, { recordId: id, field: "client_secret" })
			: null,
		metadata: { ...authServer, token_endpoint_auth_method: registration.tokenEndpointAuthMethod },
	};
	const inserted = await context.client.from("mcp_oauth_clients").insert(row);
	if (inserted.error) {
		// Another sign-in registered first; use that one.
		if (inserted.error.code === "23505") return oauthClientFor(env, context, ring, authServer);
		throw new McpOAuthError("lookup_failed");
	}
	return row as OAuthClientRow;
}

async function clientSecret(ring: ConnectionKeyring, row: OAuthClientRow): Promise<string | null> {
	return row.client_secret_enc
		? decryptConnectionSecret(ring, row.client_secret_enc, { recordId: row.id, field: "client_secret" })
		: null;
}

export const accountSettingsConnectionsRouter = new Hono<{ Bindings: Env }>();

accountSettingsConnectionsRouter.get("/connections/client-metadata.json", (c) => {
	const origin = connectionsWebOrigin(c.env);
	return c.json({
		client_id: connectionsClientMetadataUrl(c.env),
		client_name: "Phaseo",
		client_uri: origin,
		logo_uri: `${origin}/apple-touch-icon.png`,
		redirect_uris: [connectionsRedirectUri(c.env)],
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		token_endpoint_auth_method: "none",
	}, 200, { "Cache-Control": "public, max-age=3600" });
});

accountSettingsConnectionsRouter.get("/connections", async (c) => {
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: c.req.query("workspaceId") });
	if (!context) return json(c, { error: "forbidden" }, 403);
	const enabled = (await connectionsKeyring(c.env, context)) !== null;
	// Mobile Chat has no Statsig client: `for=chat` also returns `chatEnabled`, which is the same mcp_connections gate.
	const chat = c.req.query("for") === "chat" ? { chatEnabled: enabled } : {};
	const identity = { workspaceId: context.workspaceId, currentUserId: context.user.id, ...chat };
	if (!enabled) return json(c, { ...identity, enabled: false, mcpUrl: DEFAULT_MCP_URL, connections: [] });
	const result = await context.client.from("mcp_connections").select(CONNECTION_COLUMNS)
		.eq("workspace_id", context.workspaceId).eq("user_id", context.user.id).order("created_at", { ascending: true });
	if (result.error) return json(c, { error: "lookup_failed" }, 503);
	return json(c, { ...identity, enabled: true, mcpUrl: c.env.MCP_PUBLIC_URL?.trim() || DEFAULT_MCP_URL, connections: result.data ?? [] });
});

accountSettingsConnectionsRouter.post("/connections/start", async (c) => {
	const body = await readBody(c);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: String(body.workspaceId ?? "") });
	if (!context) return json(c, { error: "forbidden" }, 403);
	const ring = await connectionsKeyring(c.env, context);
	if (!ring) return notAvailable(c);
	const owned = await ownedConnections(context);
	if (!owned) return json(c, { error: "lookup_failed" }, 503);

	// Reconnect signs in again to one of the caller's connections and keeps its handle and URL.
	// Anything else is a new connection, even to a server already connected (linear-2).
	let serverUrl: string;
	let displayName: string;
	let choice: { handle: string; chosen: boolean };
	const reconnectId = typeof body.connectionId === "string" && body.connectionId ? body.connectionId : null;
	const target = reconnectId ? owned.find((row) => row.id === reconnectId) ?? null : null;
	if (reconnectId && !target) return json(c, { error: "not_found" }, 404);
	if (target) {
		try {
			serverUrl = await openServerUrl(ring, target, target.id, context);
		} catch {
			return json(c, { error: "connect_failed", message: "Disconnect this server and add it again." }, 409);
		}
		displayName = target.display_name;
		choice = { handle: target.handle, chosen: true };
	} else {
		const checked = validatePublicUrl(body.serverUrl);
		if (checked.ok === false) return json(c, { error: `ssrf_${checked.reason}`, message: ERROR_MESSAGES[`ssrf_${checked.reason}`] ?? "Enter the server's https address." }, 400);
		serverUrl = checked.url;
		// fetch() refuses URLs with a username or password, so say so instead of failing later.
		const parsedUrl = new URL(serverUrl);
		if (parsedUrl.username || parsedUrl.password) {
			return json(c, { error: "url_credentials_not_supported", message: "Remove the username and password from the address. Servers that need a key can take it as a query parameter." }, 400);
		}
		if (owned.length >= MAX_CONNECTIONS_PER_PERSON) {
			return json(c, { error: "connection_limit_reached", message: `You can connect up to ${MAX_CONNECTIONS_PER_PERSON} servers.` }, 409);
		}
		displayName = sanitizeName(body.name, new URL(serverUrl).hostname);
		const picked = chooseHandle(body.handle, displayName, owned);
		if ("error" in picked) return json(c, { error: picked.error, message: picked.message }, picked.status);
		choice = picked;
	}

	try {
		const probe = await probeMcpServer(upstreamFetch, serverUrl);
		if (probe.kind === "open") {
			const saved = await saveConnection(context, ring, {
				existingId: target?.id ?? null,
				handle: choice.handle,
				chosen: choice.chosen,
				displayName,
				serverUrl,
				fields: async () => ({
					display_name: displayName,
					auth_kind: "none",
					status: "active",
					access_token_enc: null,
					refresh_token_enc: null,
					token_version: nextTokenVersion(target?.token_version),
					last_error: null,
				}),
			});
			if (saved.ok === false) {
				return saved.error === "handle_taken"
					? json(c, { error: "handle_taken", message: `You already have a connection called ${choice.handle}.` }, 409)
					: json(c, { error: "save_failed" }, 503);
			}
			await audit(c, context, saved.reconnected ? "reconnected" : "connected", { id: saved.id, name: displayName }, { server_host: new URL(serverUrl).host, auth_kind: "none", handle: saved.handle });
			return json(c, { mode: "connected", id: saved.id, handle: saved.handle });
		}

		const client = await oauthClientFor(c.env, context, ring, probe.authServer);
		const state = randomUrlToken();
		const codeVerifier = randomUrlToken(48);
		const pendingId = crypto.randomUUID();
		const pending = await context.client.from("mcp_oauth_pending").insert({
			id: pendingId,
			state_hash: await hashOAuthState(state),
			workspace_id: context.workspaceId,
			user_id: context.user.id,
			oauth_client_id: client.id,
			connection_id: target?.id ?? null,
			...(await sealServerUrl(ring, serverUrl, pendingId, context)),
			resource: probe.resource,
			issuer: probe.authServer.issuer,
			// Only a handle the person chose is kept; otherwise the callback picks the next free default.
			handle: choice.chosen ? choice.handle : null,
			display_name: displayName,
			scopes: probe.scopes,
			code_verifier_enc: await encryptConnectionSecret(ring, codeVerifier, {
				recordId: pendingId, field: "code_verifier", workspaceId: context.workspaceId, userId: context.user.id,
			}),
		});
		if (pending.error) return json(c, { error: "save_failed" }, 503);
		// Expired sign-ins are only useful for debugging for a short while.
		await context.client.from("mcp_oauth_pending").delete().lt("expires_at", new Date().toISOString());

		const authorizationUrl = await buildAuthorizationUrl({
			authServer: probe.authServer,
			clientId: client.client_id,
			redirectUri: connectionsRedirectUri(c.env),
			resource: probe.resource,
			scopes: probe.scopes,
			state,
			codeVerifier,
		});
		return json(c, { mode: "authorize", authorizationUrl, handle: choice.handle });
	} catch (error) {
		return connectFailure(c, error);
	}
});

accountSettingsConnectionsRouter.get("/connections/callback", async (c) => {
	const env = c.env;
	const fail = (error: string) => redirectToSettings(env, { error });
	if (!keyring(env)) return fail("connections_unavailable");

	const state = c.req.query("state") ?? "";
	if (!state || state.length > 200) return fail("state_invalid");
	const stateHash = await hashOAuthState(state);
	const data = getDataClient(env);
	const found = await data.from("mcp_oauth_pending").select("*").eq("state_hash", stateHash).maybeSingle();
	if (found.error) return fail("connect_failed");
	const pending = found.data as Record<string, any> | null;
	if (!pending) return fail("state_invalid");

	// Bind the callback to the browser's signed-in user: the one who started it.
	// This runs before the sign-in is used up, so opening the link while signed
	// in as someone else (or signed out) leaves it for the right person.
	const authRequest = withSessionAuthorization(c.req.raw, env);
	if (!authRequest) return fail("sign_in_required");
	const context = await requireAccountWorkspace({ request: authRequest, env, workspaceId: String(pending.workspace_id) });
	if (!context) return fail("sign_in_required");
	if (context.user.id !== pending.user_id) return fail("session_mismatch");
	const ring = await connectionsKeyring(env, context);
	if (!ring) return fail("connections_unavailable");

	// Single use: whoever deletes the row first continues.
	const claimed = await data.from("mcp_oauth_pending").delete().eq("id", String(pending.id)).eq("state_hash", stateHash).select("id").maybeSingle();
	if (claimed.error) return fail("connect_failed");
	if (!claimed.data) return fail("state_invalid");
	if (Date.parse(String(pending.expires_at)) < Date.now()) return fail("state_expired");

	const upstreamError = c.req.query("error");
	if (upstreamError) return fail(upstreamError === "access_denied" ? "access_denied" : "upstream_error");
	const code = c.req.query("code") ?? "";
	if (!OAUTH_CODE_PATTERN.test(code)) return fail("code_missing");

	const clientResult = await context.client.from("mcp_oauth_clients").select("id,issuer,registration_kind,client_id,client_secret_enc,metadata")
		.eq("id", String(pending.oauth_client_id)).maybeSingle();
	if (clientResult.error || !clientResult.data) return fail("connect_failed");
	const client = clientResult.data as OAuthClientRow;
	const authServer = authServerFromRow(client);
	if (authServer.issuer !== pending.issuer) return fail("connect_failed");

	try {
		checkAuthorizationResponseIssuer(authServer, c.req.query("iss") ?? null);
		const codeVerifier = await decryptConnectionSecret(ring, String(pending.code_verifier_enc), {
			recordId: String(pending.id), field: "code_verifier", workspaceId: context.workspaceId, userId: context.user.id,
		});
		const serverUrl = await openServerUrl(ring, { server_url: String(pending.server_url), server_url_enc: pending.server_url_enc ?? null }, String(pending.id), context);
		const tokens = await exchangeAuthorizationCode(upstreamFetch, {
			tokenEndpoint: authServer.token_endpoint,
			clientId: client.client_id,
			clientSecret: await clientSecret(ring, client),
			tokenEndpointAuthMethod: tokenEndpointAuthMethod(client),
		}, { code, codeVerifier, redirectUri: connectionsRedirectUri(env), resource: String(pending.resource) });

		const owned = await ownedConnections(context);
		if (!owned) return fail("connect_failed");
		const target = pending.connection_id ? owned.find((row) => row.id === pending.connection_id) ?? null : null;
		const displayName = String(pending.display_name);
		const requested = typeof pending.handle === "string" && isValidHandle(pending.handle) ? pending.handle : null;
		const saved = await saveConnection(context, ring, {
			existingId: target?.id ?? null,
			handle: target?.handle ?? requested ?? nextFreeHandle(handleFromName(displayName), owned.map((row) => row.handle)),
			chosen: Boolean(target ?? requested),
			displayName,
			serverUrl,
			fields: async (connectionId) => {
				const secretContext = { recordId: connectionId, workspaceId: context.workspaceId, userId: context.user.id };
				return {
					display_name: displayName,
					auth_kind: "oauth",
					resource: String(pending.resource),
					issuer: authServer.issuer,
					oauth_client_id: client.id,
					scopes: tokens.scopes.length ? tokens.scopes : (pending.scopes ?? []),
					status: "active",
					access_token_enc: await encryptConnectionSecret(ring, tokens.accessToken, { ...secretContext, field: "access_token" }),
					refresh_token_enc: tokens.refreshToken
						? await encryptConnectionSecret(ring, tokens.refreshToken, { ...secretContext, field: "refresh_token" })
						: null,
					access_expires_at: tokens.expiresAt,
					token_version: nextTokenVersion(target?.token_version),
					last_error: null,
				};
			},
		});
		if (saved.ok === false) return fail(saved.error === "handle_taken" ? "handle_taken" : "connect_failed");
		await audit(c, context, saved.reconnected ? "reconnected" : "connected", { id: saved.id, name: displayName }, {
			server_host: new URL(serverUrl).host,
			auth_kind: "oauth",
			registration_kind: client.registration_kind,
			handle: saved.handle,
		});
		return redirectToSettings(env, { connected: saved.handle });
	} catch (error) {
		return fail(errorCode(error));
	}
});

/**
 * Renames a connection ({ handle }) or marks its changed tools as reviewed
 * ({ toolsReviewed: true }). Requests and tool names use the new handle from
 * the next call on.
 */
accountSettingsConnectionsRouter.patch("/connections/:connectionId", async (c) => {
	const connectionId = c.req.param("connectionId");
	if (!UUID_PATTERN.test(connectionId)) return json(c, { error: "not_found" }, 404);
	const body = await readBody(c);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: String(body.workspaceId ?? c.req.query("workspaceId") ?? "") });
	if (!context) return json(c, { error: "forbidden" }, 403);
	if (!(await connectionsKeyring(c.env, context))) return notAvailable(c);

	const update: Record<string, unknown> = {};
	if (body.handle !== undefined) {
		if (!isValidHandle(body.handle)) return json(c, { error: "invalid_handle", message: HANDLE_MESSAGE }, 400);
		update.handle = body.handle;
	}
	if (body.toolsReviewed === true) {
		update.tools_reviewed_at = new Date().toISOString();
		update.tools_changed = [];
	}
	if (Object.keys(update).length === 0) return json(c, { error: "nothing_to_update" }, 400);

	const loaded = await context.client.from("mcp_connections").select("id,handle,display_name")
		.eq("id", connectionId).eq("workspace_id", context.workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (loaded.error) return json(c, { error: "lookup_failed" }, 503);
	if (!loaded.data) return json(c, { error: "not_found" }, 404);
	const row = loaded.data as { id: string; handle: string; display_name: string };
	if (update.handle === row.handle) delete update.handle;
	if (Object.keys(update).length === 0) return json(c, { success: true, handle: row.handle });

	// token_version is left alone: a rename never makes a token refresh fail.
	const saved = await context.client.from("mcp_connections").update(update)
		.eq("id", connectionId).eq("workspace_id", context.workspaceId).eq("user_id", context.user.id);
	if (saved.error) {
		if (saved.error.code === "23505") return json(c, { error: "handle_taken", message: `You already have a connection called ${String(update.handle)}.` }, 409);
		return json(c, { error: "save_failed" }, 503);
	}
	if ("handle" in update) {
		await audit(c, context, "renamed", { id: connectionId, name: row.display_name }, { from: row.handle, to: update.handle });
	}
	if (body.toolsReviewed === true) {
		await audit(c, context, "tools_reviewed", { id: connectionId, name: row.display_name }, {});
	}
	return json(c, { success: true, handle: String(update.handle ?? row.handle) });
});

accountSettingsConnectionsRouter.delete("/connections/:connectionId", async (c) => {
	const connectionId = c.req.param("connectionId");
	if (!UUID_PATTERN.test(connectionId)) return json(c, { error: "not_found" }, 404);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: c.req.query("workspaceId") });
	if (!context) return json(c, { error: "forbidden" }, 403);
	const loaded = await context.client.from("mcp_connections").select("id,display_name,server_url,auth_kind,oauth_client_id,access_token_enc,refresh_token_enc")
		.eq("id", connectionId).eq("workspace_id", context.workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (loaded.error) return json(c, { error: "lookup_failed" }, 503);
	if (!loaded.data) return json(c, { error: "not_found" }, 404);
	const row = loaded.data as Record<string, any>;

	// Tell the server first, while we still hold the tokens. Failure doesn't block removal.
	let revoked = false;
	const ring = keyring(c.env);
	if (ring && row.oauth_client_id && (row.refresh_token_enc || row.access_token_enc)) {
		try {
			const clientResult = await context.client.from("mcp_oauth_clients").select("id,issuer,registration_kind,client_id,client_secret_enc,metadata")
				.eq("id", String(row.oauth_client_id)).maybeSingle();
			const client = clientResult.data as OAuthClientRow | null;
			if (client) {
				const field = row.refresh_token_enc ? "refresh_token" : "access_token";
				const token = await decryptConnectionSecret(ring, String(row.refresh_token_enc ?? row.access_token_enc), {
					recordId: connectionId, field, workspaceId: context.workspaceId, userId: context.user.id,
				});
				revoked = await revokeToken(upstreamFetch, {
					revocationEndpoint: authServerFromRow(client).revocation_endpoint ?? null,
					clientId: client.client_id,
					clientSecret: await clientSecret(ring, client),
					tokenEndpointAuthMethod: tokenEndpointAuthMethod(client),
				}, token, field);
			}
		} catch {
			revoked = false;
		}
	}

	const removed = await context.client.from("mcp_connections").delete()
		.eq("id", connectionId).eq("workspace_id", context.workspaceId).eq("user_id", context.user.id);
	if (removed.error) return json(c, { error: "delete_failed" }, 503);
	await audit(c, context, "disconnected", { id: connectionId, name: String(row.display_name) }, {
		server_host: new URL(String(row.server_url)).host,
		upstream_revoked: revoked,
	});
	return json(c, { success: true, upstreamRevoked: revoked });
});
