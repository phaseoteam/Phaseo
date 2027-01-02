// phaseo-connect: the Phaseo Connect relay between the desktop app and its
// phones, at connect.phaseo.app. One ConnectRoom Durable Object per desktop.
// Deploying a Worker restarts its Durable Objects and ends their WebSockets, so
// the relay lives apart from phaseo-gateway (deployed on every merge); the
// desktop and phone reconnect by themselves, and held envelopes survive in
// SQLite. Deploying it is a manual step (docs/operations/phaseo-connect.md).
//
// GET /v1/desktop/:desktopId  (WebSocket) Authorization: Bearer <the desktop's gateway key>
// GET /v1/phone/:desktopId    (WebSocket) Authorization: Bearer <relay token the desktop registered>
// POST /v1/inbox/:desktopId/:token  A webhook for one of the desktop's inboxes (its Orbits'); off unless CONNECT_INBOX_ENABLED is "true"
import { authenticate } from "@/pipeline/before/auth";
import { clearRuntime, configureRuntime, runWithRequestScope, type GatewayBindings } from "@/runtime/env";
import { relayInboxHeaders, relayLimits } from "@phaseo/phone-protocol/relay";
import {
	CONNECT_INBOX_HEADERS_HEADER,
	CONNECT_INBOX_TOKEN_HEADER,
	CONNECT_KEY_HASH_HEADER,
	CONNECT_ROLE_HEADER,
	CONNECT_WORKSPACE_HEADER,
	ConnectRoom,
	sha256Hex,
} from "@/connect/connect-room";

export { ConnectRoom };

/** CONNECT_INBOX_ENABLED: "true" turns inboxes (webhooks for Orbits) on; anything else and the route is not found. */
export type ConnectWorkerEnv = GatewayBindings & { CONNECT_ROOM: DurableObjectNamespace; CONNECT_INBOX_ENABLED?: string };
type GatewayAuth = Awaited<ReturnType<typeof authenticate>>;

const ROUTE = /^\/v1\/(desktop|phone)\/([A-Za-z0-9_-]{16,128})$/;
const INBOX = /^\/v1\/inbox\/([A-Za-z0-9_-]{16,128})\/([A-Za-z0-9_-]{43})$/;

const json = (status: number, error: string) =>
	new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The gateway's own key check (cache, peppers, revocation, OAuth scopes and IP allowlists). */
async function authenticateGatewayKey(request: Request, env: GatewayBindings, ctx: ExecutionContext): Promise<GatewayAuth> {
	return runWithRequestScope(ctx.waitUntil.bind(ctx), async () => {
		configureRuntime(env);
		try {
			return await authenticate(request);
		} finally {
			clearRuntime();
		}
	});
}

export function createConnectWorker(auth: typeof authenticateGatewayKey = authenticateGatewayKey) {
	return {
		async fetch(request: Request, env: ConnectWorkerEnv, ctx: ExecutionContext): Promise<Response> {
			const url = new URL(request.url);
			const inbox = INBOX.exec(url.pathname);
			if (inbox && env.CONNECT_INBOX_ENABLED === "true") return receiveInbox(request, env, inbox[1], inbox[2]);
			const match = ROUTE.exec(url.pathname);
			if (!match || request.method !== "GET") return json(404, "not_found");
			if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return json(426, "websocket_required");
			const [, role, desktopId] = match;

			// Only these headers reach the room, so a client can't supply the trusted x-connect-* ones.
			const headers = new Headers({ upgrade: "websocket", [CONNECT_ROLE_HEADER]: role });
			if (role === "desktop") {
				const result = await auth(request, env, ctx);
				if (result.ok === false) return json(result.reason === "db_error" ? 503 : 401, "unauthorized");
				headers.set(CONNECT_WORKSPACE_HEADER, result.workspaceId);
				headers.set(CONNECT_KEY_HASH_HEADER, await sha256Hex(result.apiKeyId));
			} else {
				// The room refuses a phone without a token by closing its socket with a reason the phone can read.
				const authorization = request.headers.get("authorization");
				if (authorization) headers.set("authorization", authorization);
			}
			const room = env.CONNECT_ROOM.get(env.CONNECT_ROOM.idFromName(desktopId));
			return room.fetch(new Request(`https://connect.internal/${role}`, { headers }));
		},
	};
}

/** Reads a request body as UTF-8 text, cancelling the stream as soon as it exceeds `limit` bytes. */
async function readTextWithin(request: Request, limit: number): Promise<string | undefined> {
	const reader = request.body?.getReader();
	if (!reader) return "";
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value?.byteLength) continue;
		total += value.byteLength;
		if (total > limit) { await reader.cancel().catch(() => undefined); return undefined; }
		chunks.push(value);
	}
	if (!chunks.length) return "";
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return new TextDecoder().decode(bytes);
}

/**
 * A webhook: the room gets the token's hash (never the token), the body, and only the headers that say what it is.
 * Bodies are text up to 256 KiB.
 */
async function receiveInbox(request: Request, env: ConnectWorkerEnv, desktopId: string, token: string): Promise<Response> {
	if (request.method !== "POST") return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers: { allow: "POST", "content-type": "application/json" } });
	const declared = Number(request.headers.get("content-length") ?? "0");
	if (declared > relayLimits.inboxBodyBytes) return json(413, "too_large");
	const body = await readTextWithin(request, relayLimits.inboxBodyBytes);
	if (body === undefined) return json(413, "too_large");
	const kept: Record<string, string> = {};
	for (const name of relayInboxHeaders) { const value = request.headers.get(name); if (value) kept[name] = value.slice(0, 500); }
	const headers = new Headers({ [CONNECT_ROLE_HEADER]: "inbox", [CONNECT_INBOX_TOKEN_HEADER]: await sha256Hex(token), [CONNECT_INBOX_HEADERS_HEADER]: JSON.stringify(kept) });
	const room = env.CONNECT_ROOM.get(env.CONNECT_ROOM.idFromName(desktopId));
	return room.fetch(new Request("https://connect.internal/inbox", { method: "POST", headers, body }));
}

export default createConnectWorker();
