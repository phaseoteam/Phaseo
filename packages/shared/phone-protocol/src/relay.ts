/**
 * Phaseo Connect's wire protocol, shared by the relay Worker (apps/api), the desktop and the phone. It imports no
 * crypto, so the Worker can bundle it alone through `@phaseo/phone-protocol/relay`.
 *
 * Sockets: the desktop's is `wss://connect.phaseo.app/v1/desktop/:desktopId` (Authorization: Bearer <Phaseo gateway
 * key>); a phone's is `/v1/phone/:desktopId` (Authorization: Bearer <relay token the desktop registered>).
 *
 * - Envelopes go either way as JSON text. A phone addresses the desktop as "desktop"; the desktop addresses a phone
 *   by its device id. The relay sets `from` itself from the socket's sign-in, so the sealed route must use the same
 *   names. `hold: true` keeps an envelope for an offline recipient (see relayHolds); anything else is dropped.
 * - Pairing over Connect: the phone signs in with relayPairing(code).relayToken as the device "pair-…", which the
 *   desktop registered while the code is valid, and its envelope carries `senderPublicKey`. The relay forwards that
 *   key only from "pair-…" devices, and never sees the pairing code, only a one-way token derived from it.
 * - Desktop control frames: register_device, remove_device and set_inboxes; the relay answers { id, ok } or
 *   { id, ok: false, error }. inbox_ack needs no answer.
 * - Inboxes (webhooks): `POST /v1/inbox/:desktopId/:token` takes a text body (JSON, a form, plain text) for one of the
 *   desktop's inboxes, found by the token's SHA-256. The relay keeps it (relayLimits.inbox*) and sends it to the desktop as
 *   inbox_delivery, now or when it next connects, until the desktop acks it. Unlike envelopes these are not end-to-end
 *   encrypted: the sender only knows the URL. Off unless the relay's CONNECT_INBOX_ENABLED is "true".
 * - From the relay: desktop_online / desktop_offline to phones; devices_online, device_online, device_offline and
 *   inbox_delivery to the desktop; { type: "error", error, seq? } for a frame it refused.
 * - A refused desktop sign-in is an HTTP status before the upgrade, with { error } as the body. A refused phone sign-in
 *   is accepted and closed at once, because a phone's WebSocket can't read a status: deviceRemoved ("unauthorized")
 *   for a token the desktop doesn't have, notEntitled ("payment_required" or "connect_off"), or unavailable when the
 *   workspace couldn't be checked. A session that loses the entitlement is closed with notEntitled the same way.
 */

/** The relay's name for the desktop in envelope routes. */
export const relayDesktopAddress = "desktop";
/** The prefix of the device id a phone pairs with over Connect, before it has a device id of its own. */
export const relayPairingPrefix = "pair-";
export const relayDeviceIdPattern = /^[A-Za-z0-9_-]{8,64}$/;
export const relayTokenHashPattern = /^[0-9a-f]{64}$/;
export const relayInboxIdPattern = /^[A-Za-z0-9_-]{8,64}$/;
/** An inbox's secret, the last part of its URL: 32 random bytes as base64url. */
export const relayInboxTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const noncePattern = /^[A-Za-z0-9_-]{16,64}$/;
const publicKeyPattern = /^[A-Za-z0-9_-]{43}$/;

export const relayCloseCodes = {
	/** Another socket signed in as the same desktop or device. */
	replaced: 4000,
	/** The desktop removed this phone, or rotated its token. */
	deviceRemoved: 4001,
	/** The workspace turned Connect off or has a month to pay: stop retrying until that changes. */
	notEntitled: 4402,
	/** The relay couldn't check the workspace just now: try again later. */
	unavailable: 4503,
} as const;

export const relayLimits = {
	holdMessages: 500,
	holdBytes: 5 * 1024 * 1024,
	holdMs: 24 * 60 * 60 * 1000,
	/** A 1 MiB frame grows by a third as base64url ciphertext, plus the envelope fields. */
	messageChars: 1_500_000,
	/** Inboxes one desktop may have. */
	inboxes: 50,
	/** One delivery's body, as MCP Events webhooks also cap it. */
	inboxBodyBytes: 256 * 1024,
	/** What waits for the desktop across all its inboxes; the oldest go first. */
	inboxHoldMessages: 1_000,
	inboxHoldBytes: 20 * 1024 * 1024,
	inboxHoldMs: 3 * 24 * 60 * 60 * 1000,
	/** Deliveries one inbox takes a minute. */
	inboxPerMinute: 60,
} as const;

/** An envelope as the relay delivers it. Only a pairing phone's first envelope has senderPublicKey. */
export type Envelope = { to: string; from: string; seq: number; nonce: string; ciphertext: string; senderPublicKey?: string };
/** An envelope as a client sends it: `from` is optional and ignored, because the relay sets it. */
export type RelayOutbound = Omit<Envelope, "from"> & { from?: string; hold?: boolean };
export type RelayDesktopFrame =
	/** Lets a phone sign in with this relay token, by its SHA-256 hex. Sent again on every reconnect; repeating it is harmless. */
	| { id?: string | number; type: "register_device"; deviceId: string; relayTokenHash: string }
	/** Revokes the device at once, drops what was held for it and closes its socket. */
	| { id?: string | number; type: "remove_device"; deviceId: string }
	/** The desktop's whole set of inboxes, by id and token hash; any other is removed with what it held. Sent on every connect. */
	| { id?: string | number; type: "set_inboxes"; inboxes: { inboxId: string; tokenHash: string }[] }
	/** Deliveries the desktop has kept, which the relay can drop. */
	| { type: "inbox_ack"; ids: number[] };
/** A webhook sent to one of the desktop's inboxes. `headers` keeps only the ones that say what it is (relayInboxHeaders). */
export type RelayInboxDelivery = { type: "inbox_delivery"; id: number; inboxId: string; receivedAt: number; headers: Record<string, string>; body: string };
/** Request headers an inbox delivery keeps: the type of body, and the names services give their events and signatures. */
export const relayInboxHeaders = ["content-type", "user-agent", "x-github-event", "x-github-delivery", "x-gitlab-event", "x-slack-signature", "x-slack-request-timestamp", "stripe-signature", "linear-event", "linear-delivery", "x-event-type", "webhook-id", "webhook-timestamp", "webhook-signature", "x-mcp-subscription-id"] as const;
export type RelayErrorCode = "text_only" | "too_large" | "rate_limited" | "invalid_json" | "invalid_envelope" | "invalid_recipient" | "unknown_device";
export type RelayServerFrame =
	| Envelope
	| { type: "desktop_online" | "desktop_offline" }
	| { type: "devices_online"; deviceIds: string[] }
	| { type: "device_online" | "device_offline"; deviceId: string }
	| RelayInboxDelivery
	| { type: "error"; error: RelayErrorCode; seq?: number }
	| { id?: string | number; ok: true }
	| { id?: string | number; ok: false; error: string };
/** The { error } body of a refused sign-in. */
export type RelayRefusal = "unauthorized" | "bad_request" | "workspace_mismatch" | "connect_off" | "payment_required" | "connect_unavailable" | "entitlement_unavailable";

/**
 * Frames worth keeping for an offline recipient: attention for the phone, and the phone's send and answers for the
 * desktop. Live entries and replies (which echo the request's type) are dropped; the phone reads the chat again when
 * it returns.
 */
export const relayHolds = (frame: { type?: unknown; ok?: unknown }) => frame.ok === undefined
	&& (frame.type === "attention" || frame.type === "send" || frame.type === "answer_approval" || frame.type === "answer_question"
	// A person's explicit change to a chat; a queue edit or model change would be stale by the time the computer is back.
	|| frame.type === "update_chat");

export const connectRelayUrl = "wss://connect.phaseo.app";
/** The relay URL without trailing slashes. A loop, not a regex: the URL comes from a pairing link, and /\/+$/ backtracks on many slashes. */
const trimSlashes = (url: string) => {
	let end = url.length;
	while (end > 0 && url[end - 1] === "/") end--;
	return url.slice(0, end);
};
export const relayDesktopUrl = (relayUrl: string, desktopId: string) => `${trimSlashes(relayUrl)}/v1/desktop/${encodeURIComponent(desktopId)}`;
export const relayPhoneUrl = (relayUrl: string, desktopId: string) => `${trimSlashes(relayUrl)}/v1/phone/${encodeURIComponent(desktopId)}`;
/** The https address services send an inbox's webhooks to. */
export const relayInboxUrl = (relayUrl: string, desktopId: string, token: string) => `${trimSlashes(relayUrl).replace(/^ws(s?):/, "http$1:")}/v1/inbox/${encodeURIComponent(desktopId)}/${token}`;

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function isEnvelope(value: unknown): value is Envelope {
	return record(value) && typeof value.to === "string" && typeof value.from === "string" && Number.isSafeInteger(value.seq) && (value.seq as number) >= 0
		&& typeof value.nonce === "string" && typeof value.ciphertext === "string" && (value.senderPublicKey === undefined || typeof value.senderPublicKey === "string");
}

/** A client's envelope as the relay accepts it, or undefined. Routing fields only; the ciphertext stays opaque. */
export function readRelayOutbound(value: unknown): RelayOutbound | undefined {
	if (!record(value)) return undefined;
	const { to, seq, nonce, ciphertext, hold, senderPublicKey } = value;
	if (typeof to !== "string" || !Number.isSafeInteger(seq) || (seq as number) < 0 || typeof nonce !== "string" || !noncePattern.test(nonce)
		|| typeof ciphertext !== "string" || !ciphertext || (hold !== undefined && typeof hold !== "boolean")
		|| (senderPublicKey !== undefined && (typeof senderPublicKey !== "string" || !publicKeyPattern.test(senderPublicKey)))) return undefined;
	return { to, seq: seq as number, nonce, ciphertext, ...hold ? { hold: true } : {}, ...typeof senderPublicKey === "string" ? { senderPublicKey } : {} };
}

/** A frame from the relay, or undefined for anything unrecognised (a newer relay may add frames). */
export function parseRelayFrame(text: string): RelayServerFrame | undefined {
	let value: unknown;
	try { value = JSON.parse(text); } catch { return undefined; }
	if (isEnvelope(value)) return value;
	if (!record(value)) return undefined;
	if (value.type === "desktop_online" || value.type === "desktop_offline") return { type: value.type };
	if (value.type === "devices_online" && Array.isArray(value.deviceIds) && value.deviceIds.every(id => typeof id === "string")) return { type: value.type, deviceIds: value.deviceIds as string[] };
	if ((value.type === "device_online" || value.type === "device_offline") && typeof value.deviceId === "string") return { type: value.type, deviceId: value.deviceId };
	if (value.type === "inbox_delivery" && Number.isSafeInteger(value.id) && typeof value.inboxId === "string" && Number.isFinite(value.receivedAt) && typeof value.body === "string" && record(value.headers)) {
		const headers = Object.fromEntries(Object.entries(value.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
		return { type: "inbox_delivery", id: value.id as number, inboxId: value.inboxId, receivedAt: value.receivedAt as number, headers, body: value.body };
	}
	if (value.type === "error" && typeof value.error === "string") return { type: "error", error: value.error as RelayErrorCode, ...Number.isSafeInteger(value.seq) ? { seq: value.seq as number } : {} };
	if (value.ok === true) return { id: value.id as string | number | undefined, ok: true };
	if (value.ok === false && typeof value.error === "string") return { id: value.id as string | number | undefined, ok: false, error: value.error };
	return undefined;
}
