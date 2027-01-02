// Phaseo Connect: one ConnectRoom per paired desktop relays end-to-end
// encrypted envelopes between the desktop and its phones. The relay sees only
// routing fields (to, from, seq, nonce, hold, a pairing phone's public key) and
// opaque ciphertext, and never logs either. Sockets use the Hibernation API so
// an idle room costs nothing, and ping/pong is answered by the runtime without
// waking it.
//
// The wire protocol is @phaseo/phone-protocol/relay, shared with the desktop
// and the phone; its header describes every frame. The relay never sees a
// pairing code: a phone pairing over Connect signs in with a token derived from
// it one way, registered by the desktop as an ordinary "pair-…" device.
//
// Inboxes take webhooks for the desktop's Orbits while it may be away: the
// Worker passes a delivery's body, a few headers and its token's hash; the room
// keeps it until the desktop acks it. These are plain text, not envelopes, and
// are never logged either.
import {
	readRelayOutbound,
	relayCloseCodes,
	relayDesktopAddress,
	relayDeviceIdPattern,
	relayInboxIdPattern,
	relayLimits,
	relayPairingPrefix,
	relayTokenHashPattern,
	type RelayRefusal,
} from "@phaseo/phone-protocol/relay";

export type ConnectEnv = {
	SUPABASE_URL: string;
	SUPABASE_SERVICE_ROLE_KEY: string;
};

type Role = "desktop" | "phone";
type Attachment = { role: Role; deviceId?: string };
export type ConnectEntitlement = { enabled: boolean; paidUp: boolean };

export const CONNECT_ROLE_HEADER = "x-connect-role";
export const CONNECT_WORKSPACE_HEADER = "x-connect-workspace";
export const CONNECT_KEY_HASH_HEADER = "x-connect-key-hash";
/** For role "inbox": the SHA-256 hex of the token in the URL, and the kept headers as JSON (the Worker builds both). */
export const CONNECT_INBOX_TOKEN_HEADER = "x-connect-inbox-token-hash";
export const CONNECT_INBOX_HEADERS_HEADER = "x-connect-inbox-headers";

export const HOLD_MAX_MESSAGES = relayLimits.holdMessages;
export const HOLD_MAX_BYTES = relayLimits.holdBytes;
export const HOLD_TTL_MS = relayLimits.holdMs;
export const ENTITLEMENT_TTL_MS = 5 * 60 * 1000;
export const MAX_MESSAGE_CHARS = relayLimits.messageChars;
const MAX_DEVICES = 20;
// Per socket: a phone sends at most 50 requests a second; the desktop serves up to 20 phones.
const MESSAGES_PER_SECOND = { phone: 100, desktop: 500 } as const;
const DESKTOP = relayDesktopAddress;
const OPEN = 1;

export const CLOSE_REPLACED = relayCloseCodes.replaced;
export const CLOSE_DEVICE_REMOVED = relayCloseCodes.deviceRemoved;
export const CLOSE_NOT_ENTITLED = relayCloseCodes.notEntitled;
export const CLOSE_UNAVAILABLE = relayCloseCodes.unavailable;

export async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Asks the database whether the workspace may use Connect (get_connect_entitlement). Null when it can't be read. */
export async function fetchConnectEntitlement(env: ConnectEnv, workspaceId: string, fetcher: typeof fetch = fetch): Promise<ConnectEntitlement | null> {
	try {
		const response = await fetcher(`${env.SUPABASE_URL}/rest/v1/rpc/get_connect_entitlement`, {
			method: "POST",
			headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "content-type": "application/json" },
			body: JSON.stringify({ p_workspace_id: workspaceId }),
		});
		if (!response.ok) return null;
		const body = await response.json() as unknown;
		const row = (Array.isArray(body) ? body[0] : body) as { enabled?: unknown; paid_up?: unknown } | undefined;
		if (!row || typeof row.enabled !== "boolean" || typeof row.paid_up !== "boolean") return null;
		return { enabled: row.enabled, paidUp: row.paid_up };
	} catch {
		return null;
	}
}

const json = (status: number, error: RelayRefusal | "not_found" | "rate_limited" | "too_large") =>
	new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export class ConnectRoom {
	private readonly sql: SqlStorage;
	private readonly rate = new WeakMap<WebSocket, { second: number; count: number }>();
	private readonly inboxRate = new Map<string, { minute: number; count: number }>();

	constructor(private readonly ctx: DurableObjectState, private readonly env: ConnectEnv) {
		this.sql = ctx.storage.sql;
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS devices (device_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS held (
				id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, recipient TEXT NOT NULL,
				body TEXT NOT NULL, bytes INTEGER NOT NULL, expires_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS held_recipient ON held (recipient, id);
			CREATE INDEX IF NOT EXISTS held_device ON held (device_id, id);
			CREATE TABLE IF NOT EXISTS inboxes (inbox_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS inbox_held (
				id INTEGER PRIMARY KEY AUTOINCREMENT, inbox_id TEXT NOT NULL, received_at INTEGER NOT NULL,
				headers TEXT NOT NULL, body TEXT NOT NULL, bytes INTEGER NOT NULL, expires_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS inbox_held_inbox ON inbox_held (inbox_id, id);
		`);
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
	}

	async fetch(request: Request): Promise<Response> {
		const role = request.headers.get(CONNECT_ROLE_HEADER);
		if (role === "desktop") return this.connectDesktop(request);
		if (role === "phone") return this.connectPhone(request);
		if (role === "inbox") return this.receiveInbox(request);
		return json(404, "not_found");
	}

	/** A webhook for one of the desktop's inboxes: kept, and sent to the desktop now if it's connected. */
	private async receiveInbox(request: Request): Promise<Response> {
		const tokenHash = request.headers.get(CONNECT_INBOX_TOKEN_HEADER) ?? "";
		const inbox = this.sql.exec<{ inbox_id: string }>("SELECT inbox_id FROM inboxes WHERE token_hash = ?", tokenHash).toArray()[0];
		const workspaceId = this.meta("workspace_id");
		if (!tokenHash || !inbox || !workspaceId) return json(404, "not_found");
		const entitlement = await this.entitlement(workspaceId);
		if (!entitlement) return json(503, "entitlement_unavailable");
		if (!entitlement.enabled) return json(403, "connect_off");
		if (!entitlement.paidUp) return json(402, "payment_required");
		const minute = Math.floor(Date.now() / 60_000), rate = this.inboxRate.get(inbox.inbox_id);
		if (rate?.minute === minute && rate.count >= relayLimits.inboxPerMinute) return json(429, "rate_limited");
		this.inboxRate.set(inbox.inbox_id, { minute, count: rate?.minute === minute ? rate.count + 1 : 1 });
		const body = await request.text();
		const bytes = new TextEncoder().encode(body).length;
		if (bytes > relayLimits.inboxBodyBytes) return json(413, "too_large");
		let headers: Record<string, string> = {};
		try { headers = JSON.parse(request.headers.get(CONNECT_INBOX_HEADERS_HEADER) ?? "{}") as Record<string, string>; } catch { /* none kept */ }
		const receivedAt = Date.now(), expiresAt = receivedAt + relayLimits.inboxHoldMs;
		const id = this.sql.exec<{ id: number }>(
			"INSERT INTO inbox_held (inbox_id, received_at, headers, body, bytes, expires_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
			inbox.inbox_id, receivedAt, JSON.stringify(headers), body, bytes, expiresAt,
		).one().id;
		// Oldest first out once the desktop is over 1,000 deliveries or 20 MB.
		this.sql.exec(
			`DELETE FROM inbox_held WHERE id IN (
				SELECT id FROM (
					SELECT id, SUM(bytes) OVER (ORDER BY id DESC) AS running, ROW_NUMBER() OVER (ORDER BY id DESC) AS n FROM inbox_held
				) WHERE running > ? OR n > ?
			)`,
			relayLimits.inboxHoldBytes, relayLimits.inboxHoldMessages,
		);
		if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(expiresAt);
		const desktop = this.desktop();
		if (desktop) this.send(desktop, { type: "inbox_delivery", id, inboxId: inbox.inbox_id, receivedAt, headers, body });
		return new Response(JSON.stringify({ ok: true }), { status: 202, headers: { "content-type": "application/json", "cache-control": "no-store" } });
	}

	/** Everything still waiting for the desktop, oldest first; each stays until the desktop acks it. */
	private deliverInbox(socket: WebSocket) {
		const rows = this.sql.exec<{ id: number; inbox_id: string; received_at: number; headers: string; body: string }>(
			"SELECT id, inbox_id, received_at, headers, body FROM inbox_held WHERE expires_at > ? ORDER BY id", Date.now(),
		).toArray();
		for (const row of rows) this.send(socket, { type: "inbox_delivery", id: row.id, inboxId: row.inbox_id, receivedAt: row.received_at, headers: JSON.parse(row.headers) as Record<string, string>, body: row.body });
	}

	private async connectDesktop(request: Request): Promise<Response> {
		const workspaceId = request.headers.get(CONNECT_WORKSPACE_HEADER) ?? "";
		const keyHash = request.headers.get(CONNECT_KEY_HASH_HEADER) ?? "";
		if (!workspaceId || !keyHash) return json(400, "bad_request");
		// The room belongs to the workspace that first connected it; another workspace's key can't take it over.
		const pinned = this.meta("workspace_id");
		if (pinned && pinned !== workspaceId) return json(403, "workspace_mismatch");
		const entitlement = await this.entitlement(workspaceId);
		if (!entitlement) return json(503, "entitlement_unavailable");
		if (!entitlement.enabled) return json(403, "connect_off");
		if (!entitlement.paidUp) return json(402, "payment_required");
		if (!pinned) this.setMeta("workspace_id", workspaceId);
		this.setMeta("key_hash", keyHash);

		for (const old of this.open(DESKTOP)) old.close(CLOSE_REPLACED, "replaced");
		const { response, socket } = this.upgrade({ role: "desktop" }, [DESKTOP]);
		this.send(socket, { type: "devices_online", deviceIds: this.onlineDevices() });
		this.deliverHeld(socket, DESKTOP);
		this.deliverInbox(socket);
		for (const phone of this.open("phone")) this.send(phone, { type: "desktop_online" });
		return response;
	}

	private async connectPhone(request: Request): Promise<Response> {
		const header = request.headers.get("authorization") ?? "";
		const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
		// A phone's WebSocket can't read an HTTP status, so a refused phone is accepted and closed with a code that says why.
		if (!token) return this.refuse(CLOSE_DEVICE_REMOVED, "unauthorized");
		const tokenHash = await sha256Hex(token);
		const device = this.sql.exec<{ device_id: string }>("SELECT device_id FROM devices WHERE token_hash = ?", tokenHash).toArray()[0];
		if (!device) return this.refuse(CLOSE_DEVICE_REMOVED, "unauthorized");
		const workspaceId = this.meta("workspace_id");
		if (!workspaceId) return this.refuse(CLOSE_DEVICE_REMOVED, "unauthorized");
		const entitlement = await this.entitlement(workspaceId);
		if (!entitlement) return this.refuse(CLOSE_UNAVAILABLE, "entitlement_unavailable");
		if (!entitlement.enabled) return this.refuse(CLOSE_NOT_ENTITLED, "connect_off");
		if (!entitlement.paidUp) return this.refuse(CLOSE_NOT_ENTITLED, "payment_required");

		const tag = `device:${device.device_id}`;
		for (const old of this.open(tag)) old.close(CLOSE_REPLACED, "replaced");
		const { response, socket } = this.upgrade({ role: "phone", deviceId: device.device_id }, ["phone", tag]);
		const desktop = this.desktop();
		this.send(socket, { type: desktop ? "desktop_online" : "desktop_offline" });
		this.deliverHeld(socket, device.device_id);
		if (desktop) this.send(desktop, { type: "device_online", deviceId: device.device_id });
		return response;
	}

	/** Opens the socket only to close it with a reason. Not hibernated or tagged, so it never reaches the handlers. Overridden in tests. */
	protected refuse(code: number, reason: string): Response {
		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		server.accept();
		server.close(code, reason);
		return new Response(null, { status: 101, webSocket: client });
	}

	/** Accepts the server end with hibernation and returns the 101 response. Overridden in tests (no WebSocketPair in Node). */
	protected upgrade(attachment: Attachment, tags: string[]): { response: Response; socket: WebSocket } {
		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		this.ctx.acceptWebSocket(server, tags);
		server.serializeAttachment(attachment);
		return { response: new Response(null, { status: 101, webSocket: client }), socket: server };
	}

	async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
		const attachment = socket.deserializeAttachment() as Attachment | null;
		if (!attachment) return socket.close(1011, "unknown_socket");
		if (typeof message !== "string") return this.send(socket, { type: "error", error: "text_only" });
		if (message.length > MAX_MESSAGE_CHARS) return this.send(socket, { type: "error", error: "too_large" });
		if (!this.allow(socket, attachment.role)) return this.send(socket, { type: "error", error: "rate_limited" });
		if (!(await this.stillEntitled())) return;

		let frame: Record<string, unknown>;
		try {
			const parsed = JSON.parse(message) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not_object");
			frame = parsed as Record<string, unknown>;
		} catch {
			return this.send(socket, { type: "error", error: "invalid_json" });
		}

		if (attachment.role === "desktop" && typeof frame.type === "string") return this.control(socket, frame);
		return this.route(socket, attachment, frame);
	}

	async webSocketClose(socket: WebSocket): Promise<void> {
		this.gone(socket);
	}

	async webSocketError(socket: WebSocket): Promise<void> {
		this.gone(socket);
	}

	/** Drops held envelopes that have waited 24 hours and inbox deliveries that have waited 3 days, then waits for the next. */
	async alarm(): Promise<void> {
		this.sql.exec("DELETE FROM held WHERE expires_at <= ?", Date.now());
		this.sql.exec("DELETE FROM inbox_held WHERE expires_at <= ?", Date.now());
		const next = this.sql.exec<{ next: number | null }>("SELECT MIN(at) AS next FROM (SELECT MIN(expires_at) AS at FROM held UNION ALL SELECT MIN(expires_at) FROM inbox_held)").one().next;
		if (next !== null) await this.ctx.storage.setAlarm(next);
	}

	private control(socket: WebSocket, frame: Record<string, unknown>) {
		const id = typeof frame.id === "string" || typeof frame.id === "number" ? frame.id : undefined;
		const reply = (error?: string) => this.send(socket, error ? { id, ok: false, error } : { id, ok: true });
		const deviceId = typeof frame.deviceId === "string" && relayDeviceIdPattern.test(frame.deviceId) ? frame.deviceId : null;
		if (frame.type === "register_device") {
			const hash = typeof frame.relayTokenHash === "string" ? frame.relayTokenHash.toLowerCase() : "";
			if (!deviceId || !relayTokenHashPattern.test(hash)) return reply("invalid_device");
			const count = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE device_id <> ?", deviceId).one().n;
			if (count >= MAX_DEVICES) return reply("too_many_devices");
			const taken = this.sql.exec<{ device_id: string }>("SELECT device_id FROM devices WHERE token_hash = ?", hash).toArray()[0];
			if (taken && taken.device_id !== deviceId) return reply("token_in_use");
			// Re-registering a device rotates its token and ends any session on the old one.
			this.sql.exec(
				"INSERT INTO devices (device_id, token_hash, created_at) VALUES (?, ?, ?) ON CONFLICT (device_id) DO UPDATE SET token_hash = excluded.token_hash",
				deviceId, hash, Date.now(),
			);
			if (!taken) for (const old of this.open(`device:${deviceId}`)) old.close(CLOSE_DEVICE_REMOVED, "token_rotated");
			return reply();
		}
		if (frame.type === "set_inboxes") {
			const inboxes = Array.isArray(frame.inboxes) ? frame.inboxes as Array<{ inboxId?: unknown; tokenHash?: unknown }> : null;
			if (!inboxes || inboxes.length > relayLimits.inboxes) return reply("invalid_inboxes");
			const valid = inboxes.every((inbox) => typeof inbox?.inboxId === "string" && relayInboxIdPattern.test(inbox.inboxId) && typeof inbox.tokenHash === "string" && relayTokenHashPattern.test(inbox.tokenHash));
			const ids = new Set(inboxes.map((inbox) => inbox.inboxId)), hashes = new Set(inboxes.map((inbox) => inbox.tokenHash));
			if (!valid || ids.size !== inboxes.length || hashes.size !== inboxes.length) return reply("invalid_inboxes");
			const kept = this.sql.exec<{ inbox_id: string }>("SELECT inbox_id FROM inboxes").toArray().map((row) => row.inbox_id);
			for (const id of kept) if (!ids.has(id)) {
				this.sql.exec("DELETE FROM inboxes WHERE inbox_id = ?", id);
				this.sql.exec("DELETE FROM inbox_held WHERE inbox_id = ?", id);
			}
			// Clear the hashes first, so two inboxes swapping tokens can't hit the unique index.
			this.sql.exec("UPDATE inboxes SET token_hash = 'old:' || inbox_id");
			for (const inbox of inboxes) this.sql.exec(
				"INSERT INTO inboxes (inbox_id, token_hash, created_at) VALUES (?, ?, ?) ON CONFLICT (inbox_id) DO UPDATE SET token_hash = excluded.token_hash",
				inbox.inboxId as string, (inbox.tokenHash as string).toLowerCase(), Date.now(),
			);
			return reply();
		}
		if (frame.type === "inbox_ack") {
			const ids = Array.isArray(frame.ids) ? frame.ids.filter((id): id is number => Number.isSafeInteger(id)).slice(0, 1_000) : [];
			for (let start = 0; start < ids.length; start += 100) {
				const chunk = ids.slice(start, start + 100);
				this.sql.exec(`DELETE FROM inbox_held WHERE id IN (${chunk.map(() => "?").join(", ")})`, ...chunk);
			}
			return;
		}
		if (frame.type === "remove_device") {
			if (!deviceId) return reply("invalid_device");
			this.sql.exec("DELETE FROM devices WHERE device_id = ?", deviceId);
			this.sql.exec("DELETE FROM held WHERE device_id = ?", deviceId);
			for (const phone of this.open(`device:${deviceId}`)) phone.close(CLOSE_DEVICE_REMOVED, "device_removed");
			return reply();
		}
		return reply("unknown_type");
	}

	private async route(socket: WebSocket, attachment: Attachment, frame: Record<string, unknown>) {
		const envelope = readRelayOutbound(frame);
		if (!envelope) return this.send(socket, { type: "error", error: "invalid_envelope", seq: Number.isSafeInteger(frame.seq) ? frame.seq : undefined });
		const { to, seq, nonce, ciphertext, hold } = envelope;
		// The relay sets `from` itself, so a phone can't pretend to be the desktop or another phone.
		let from: string;
		let deviceId: string;
		if (attachment.role === "phone") {
			if (to !== DESKTOP) return this.send(socket, { type: "error", error: "invalid_recipient", seq });
			from = deviceId = attachment.deviceId ?? "";
		} else {
			if (!this.sql.exec("SELECT 1 FROM devices WHERE device_id = ?", to).toArray().length) {
				return this.send(socket, { type: "error", error: "unknown_device", seq });
			}
			from = DESKTOP;
			deviceId = to;
		}
		// Only a pairing phone may introduce its key; the desktop knows every paired phone's already.
		const senderPublicKey = attachment.role === "phone" && from.startsWith(relayPairingPrefix) ? envelope.senderPublicKey : undefined;
		const body = JSON.stringify({ to, from, seq, nonce, ciphertext, ...senderPublicKey ? { senderPublicKey } : {} });
		const recipient = to === DESKTOP ? this.desktop() : this.open(`device:${to}`)[0];
		if (recipient) {
			recipient.send(body);
			return;
		}
		// Live updates are dropped while the other side is away (the phone re-reads on reconnect);
		// envelopes marked hold wait for it.
		if (hold) await this.hold(deviceId, to, body);
	}

	private async hold(deviceId: string, recipient: string, body: string) {
		const expiresAt = Date.now() + HOLD_TTL_MS;
		this.sql.exec("INSERT INTO held (device_id, recipient, body, bytes, expires_at) VALUES (?, ?, ?, ?, ?)", deviceId, recipient, body, body.length, expiresAt);
		// Oldest first out once the device is over 500 envelopes or 5 MB.
		this.sql.exec(
			`DELETE FROM held WHERE id IN (
				SELECT id FROM (
					SELECT id, SUM(bytes) OVER (ORDER BY id DESC) AS running, ROW_NUMBER() OVER (ORDER BY id DESC) AS n
					FROM held WHERE device_id = ?
				) WHERE running > ? OR n > ?
			)`,
			deviceId, HOLD_MAX_BYTES, HOLD_MAX_MESSAGES,
		);
		if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(expiresAt);
	}

	private deliverHeld(socket: WebSocket, recipient: string) {
		const rows = this.sql.exec<{ id: number; body: string }>(
			"SELECT id, body FROM held WHERE recipient = ? AND expires_at > ? ORDER BY id", recipient, Date.now(),
		).toArray();
		for (const row of rows) socket.send(row.body);
		if (rows.length) this.sql.exec("DELETE FROM held WHERE recipient = ? AND id <= ?", recipient, rows[rows.length - 1].id);
	}

	/** Re-reads the entitlement every 5 minutes of activity; a room that lost it closes every socket. */
	private async stillEntitled(): Promise<boolean> {
		const workspaceId = this.meta("workspace_id");
		if (!workspaceId) return false;
		const entitlement = await this.entitlement(workspaceId);
		// A failed read keeps live sessions going; the next message retries.
		if (!entitlement || (entitlement.enabled && entitlement.paidUp)) return true;
		const reason = entitlement.enabled ? "payment_required" : "connect_off";
		for (const socket of this.open()) socket.close(CLOSE_NOT_ENTITLED, reason);
		return false;
	}

	private async entitlement(workspaceId: string): Promise<ConnectEntitlement | null> {
		const cached = this.meta("entitlement");
		if (cached) {
			const parsed = JSON.parse(cached) as ConnectEntitlement & { workspaceId: string; checkedAt: number };
			if (parsed.workspaceId === workspaceId && Date.now() - parsed.checkedAt < ENTITLEMENT_TTL_MS) return { enabled: parsed.enabled, paidUp: parsed.paidUp };
		}
		const fresh = await fetchConnectEntitlement(this.env, workspaceId);
		if (fresh) this.setMeta("entitlement", JSON.stringify({ ...fresh, workspaceId, checkedAt: Date.now() }));
		return fresh;
	}

	private gone(socket: WebSocket) {
		const attachment = socket.deserializeAttachment() as Attachment | null;
		if (attachment?.role === "phone" && attachment.deviceId) {
			const desktop = this.desktop();
			if (desktop && !this.open(`device:${attachment.deviceId}`).some((other) => other !== socket)) {
				this.send(desktop, { type: "device_offline", deviceId: attachment.deviceId });
			}
		} else if (attachment?.role === "desktop" && !this.open(DESKTOP).some((other) => other !== socket)) {
			for (const phone of this.open("phone")) this.send(phone, { type: "desktop_offline" });
		}
	}

	private allow(socket: WebSocket, role: Role) {
		const second = Math.floor(Date.now() / 1000);
		const current = this.rate.get(socket);
		if (!current || current.second !== second) {
			this.rate.set(socket, { second, count: 1 });
			return true;
		}
		current.count += 1;
		return current.count <= MESSAGES_PER_SECOND[role];
	}

	/** Sockets still open: ones being replaced or removed stay listed until their close completes. */
	private open(tag?: string) {
		return this.ctx.getWebSockets(tag).filter((socket) => socket.readyState === OPEN);
	}

	private desktop() {
		return this.open(DESKTOP)[0];
	}

	private onlineDevices() {
		return this.open("phone")
			.map((socket) => (socket.deserializeAttachment() as Attachment | null)?.deviceId)
			.filter((id): id is string => Boolean(id));
	}

	private send(socket: WebSocket, frame: Record<string, unknown>) {
		try {
			socket.send(JSON.stringify(frame));
		} catch {
			// The socket closed under us; its close handler tidies up.
		}
	}

	private meta(key: string): string | null {
		return this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value ?? null;
	}

	private setMeta(key: string, value: string) {
		this.sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
	}
}
