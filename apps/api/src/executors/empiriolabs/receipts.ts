// EmpirioLabs signs every Native Inference response with an Ed25519 receipt over SHA-256
// hashes of the exact request body we sent and the exact response bytes we got back
// (https://docs.empiriolabs.ai/verifiable-inference). The gateway checks each one before it
// rewrites the response for the client, and records the outcome on the request log.
// This follows the reference checker (github.com/EmpirioLabs-AI/verifiable-inference,
// check_receipt.py): receipts are cut out of the raw bytes, never re-serialised.
// Third-party models EmpirioLabs resells carry no receipt; those record "missing".

export const EMPIRIOLABS_RECEIPT_ISSUER = "api.empiriolabs.ai";
export const EMPIRIOLABS_RECEIPT_SERVED_BY = "empiriolabs-native";
const KEYS_URL = "https://api.empiriolabs.ai/v1/receipts/keys";
const KEYS_TTL_MS = 60 * 60 * 1000;
// Must stay below the audit's wait in settleProviderReceipt (2 s).
const KEYS_FETCH_TIMEOUT_MS = 1_500;
// After a refresh (failed, or for an unknown key id), wait this long before trying again.
const KEYS_RETRY_AFTER_MS = 30_000;
// Text responses are small; past this the copy is dropped rather than held in memory.
export const MAX_RECEIPT_BODY_BYTES = 16 * 1024 * 1024;

export type ReceiptKey = { key_id: string; public_key: string; status: string };

// Mirrors keys/receipt-keys.json in the public repo (fetched 2026-12-01). Used when the
// live key list can't be fetched; the live list is preferred and refreshed hourly.
const PINNED_KEYS: ReceiptKey[] = [
	{ key_id: "35e175bcb43aadf4", public_key: "l6bcd71A2fgjZ5K6byqN8CTPmeYcqup2gC3IuAxUYfk", status: "current" },
];

export type ReceiptStatus = "verified" | "invalid" | "missing" | "unchecked";

export type ProviderReceiptCheck = {
	provider: "empiriolabs";
	status: ReceiptStatus;
	/** Why the check failed or was skipped; null when verified. */
	reason: string | null;
	transport: "json" | "sse" | "header" | null;
	/** Signing key id. Named so stealth audit rows can blank it (it identifies the provider). */
	signing_key_id: string | null;
	model: string | null;
	issued_at: number | null;
};

type Receipt = Record<string, unknown>;

const encoder = new TextEncoder();
const WHITESPACE = new Set([0x20, 0x09, 0x0d, 0x0a]);
const JSON_MEMBER = encoder.encode(',"receipt":{');
const STREAM_COMMENT = encoder.encode("\n: receipt ");

function check(status: ReceiptStatus, reason: string | null, transport: ProviderReceiptCheck["transport"], receipt?: Receipt | null): ProviderReceiptCheck {
	return {
		provider: "empiriolabs",
		status,
		reason,
		transport,
		signing_key_id: typeof receipt?.key_id === "string" ? receipt.key_id : null,
		model: typeof receipt?.model === "string" ? receipt.model : null,
		issued_at: typeof receipt?.issued_at === "number" ? receipt.issued_at : null,
	};
}

function lastIndexOf(haystack: Uint8Array, needle: Uint8Array): number {
	outer: for (let i = haystack.length - needle.length; i >= 0; i--) {
		for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
		return i;
	}
	return -1;
}

function endsWith(bytes: Uint8Array, suffix: string): boolean {
	const tail = encoder.encode(suffix);
	if (bytes.length < tail.length) return false;
	for (let i = 0; i < tail.length; i++) if (bytes[bytes.length - tail.length + i] !== tail[i]) return false;
	return true;
}

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let offset = 0;
	for (const part of parts) { out.set(part, offset); offset += part.length; }
	return out;
}

function parseReceipt(bytes: Uint8Array): Receipt | null {
	try {
		const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
		return value && typeof value === "object" && !Array.isArray(value) ? value : null;
	} catch {
		return null;
	}
}

/** Splits a response body into the bytes the receipt covers and the receipt itself. */
export function splitReceipt(body: Uint8Array, headerReceipt: string | null):
	| { ok: true; transport: "json" | "sse" | "header"; covered: Uint8Array; receipt: Receipt }
	| { ok: false; transport: "json" | "sse" | "header" | null; reason: string } {
	if (headerReceipt) {
		const receipt = parseReceipt(encoder.encode(headerReceipt));
		return receipt ? { ok: true, transport: "header", covered: body, receipt } : { ok: false, transport: "header", reason: "malformed_receipt" };
	}
	let start = 0;
	while (start < body.length && WHITESPACE.has(body[start])) start++;
	let end = body.length;
	if (body[start] === 0x7b /* { */) {
		while (end > start && WHITESPACE.has(body[end - 1])) end--;
		const trimmed = body.subarray(start, end);
		const at = lastIndexOf(trimmed, JSON_MEMBER);
		if (at < 0) return { ok: false, transport: "json", reason: "no_receipt" };
		if (!endsWith(trimmed, "}}")) return { ok: false, transport: "json", reason: "malformed_receipt" };
		const receipt = parseReceipt(trimmed.subarray(at + JSON_MEMBER.length - 1, trimmed.length - 1));
		if (!receipt) return { ok: false, transport: "json", reason: "malformed_receipt" };
		return { ok: true, transport: "json", covered: concat([trimmed.subarray(0, at), encoder.encode("}")]), receipt };
	}
	const at = lastIndexOf(body, STREAM_COMMENT);
	if (at < 0) return { ok: false, transport: "sse", reason: "no_receipt" };
	if (!endsWith(body, "\n\n")) return { ok: false, transport: "sse", reason: "malformed_receipt" };
	const covered = body.subarray(0, at + 1);
	const line = body.subarray(at + STREAM_COMMENT.length, body.length - 2);
	if (line.includes(0x0a) || line.includes(0x0d) || !endsWith(covered, "\n\n")) {
		return { ok: false, transport: "sse", reason: "malformed_receipt" };
	}
	const receipt = parseReceipt(line);
	return receipt ? { ok: true, transport: "sse", covered, receipt } : { ok: false, transport: "sse", reason: "malformed_receipt" };
}

/** JSON with sorted keys and no spaces, as Python's json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False). */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.keys(value as Record<string, unknown>).sort()
			.map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
		return `{${entries.join(",")}}`;
	}
	return JSON.stringify(value);
}

function base64UrlDecode(value: string): Uint8Array | null {
	try {
		const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
		const binary = atob(padded);
		return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
	} catch {
		return null;
	}
}

// WebCrypto takes ArrayBuffer-backed views; every array here is one, the types just can't tell.
function asBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	return bytes as Uint8Array<ArrayBuffer>;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", asBufferSource(bytes)));
	return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

let keyCache: { keys: ReceiptKey[]; fetchedAt: number } | null = null;
let inflight: Promise<ReceiptKey[] | null> | null = null;
let lastAttemptAt = 0;

async function fetchKeys(fetchImpl: typeof fetch): Promise<ReceiptKey[] | null> {
	try {
		const res = await fetchImpl(KEYS_URL, { signal: AbortSignal.timeout(KEYS_FETCH_TIMEOUT_MS) });
		if (!res.ok) return null;
		const body = await res.json() as { keys?: unknown } | unknown[];
		const list = Array.isArray(body) ? body : Array.isArray((body as { keys?: unknown }).keys) ? (body as { keys: unknown[] }).keys : null;
		if (!list) return null;
		return list.filter((k): k is ReceiptKey => !!k && typeof k === "object"
			&& typeof (k as ReceiptKey).key_id === "string" && typeof (k as ReceiptKey).public_key === "string" && typeof (k as ReceiptKey).status === "string");
	} catch {
		return null;
	}
}

/** One shared refresh at a time, and at most one attempt per KEYS_RETRY_AFTER_MS. */
function refreshKeys(fetchImpl: typeof fetch): Promise<ReceiptKey[] | null> {
	if (inflight) return inflight;
	if (Date.now() - lastAttemptAt < KEYS_RETRY_AFTER_MS) return Promise.resolve(null);
	lastAttemptAt = Date.now();
	inflight = fetchKeys(fetchImpl)
		.then((keys) => {
			if (keys) keyCache = { keys, fetchedAt: Date.now() };
			return keys;
		})
		.finally(() => { inflight = null; });
	return inflight;
}

/** Starts loading the key list while a response body streams, so the check doesn't wait on it later. */
export function prefetchReceiptKeys(fetchImpl: typeof fetch = fetch): void {
	if (keyCache && Date.now() - keyCache.fetchedAt < KEYS_TTL_MS) return;
	void refreshKeys(fetchImpl);
}

export type ReceiptKeyLookup =
	| { status: "found"; key: ReceiptKey }
	/** A live key list was loaded and this id isn't usable in it (absent, revoked). */
	| { status: "unknown" }
	/** No live key list could be loaded, and the pinned key doesn't match. */
	| { status: "unavailable" };

/**
 * Looks a key up in the live list, refreshing it when stale or when the id is unknown.
 * The live list is authoritative once loaded: the pinned key is used only when no live
 * list has ever loaded, so a key EmpirioLabs revokes or drops stops verifying.
 */
export async function resolveReceiptKey(keyId: string, fetchImpl: typeof fetch = fetch): Promise<ReceiptKeyLookup> {
	const usable = (keys: ReceiptKey[]) => keys.find((k) => k.key_id === keyId && (k.status === "current" || k.status === "retired")) ?? null;
	if (keyCache && Date.now() - keyCache.fetchedAt < KEYS_TTL_MS) {
		const hit = usable(keyCache.keys);
		if (hit) return { status: "found", key: hit };
	}
	await refreshKeys(fetchImpl);
	if (keyCache) {
		const hit = usable(keyCache.keys);
		if (hit) return { status: "found", key: hit };
		// Listed with another status (revoked): EmpirioLabs said so explicitly.
		if (keyCache.keys.some((k) => k.key_id === keyId)) return { status: "unknown" };
		// Absent: only authoritative if the most recent refresh attempt succeeded.
		return keyCache.fetchedAt >= lastAttemptAt ? { status: "unknown" } : { status: "unavailable" };
	}
	const pinned = usable(PINNED_KEYS);
	return pinned ? { status: "found", key: pinned } : { status: "unavailable" };
}

export function resetReceiptKeyCacheForTests(): void {
	keyCache = null;
	inflight = null;
	lastAttemptAt = 0;
}

async function verifySignature(receipt: Receipt, key: ReceiptKey): Promise<string | null> {
	const raw = base64UrlDecode(key.public_key);
	if (!raw || raw.length !== 32) return "bad_key";
	if ((await sha256Hex(raw)).slice(0, 16) !== key.key_id) return "key_id_mismatch";
	const signature = typeof receipt.signature === "string" ? base64UrlDecode(receipt.signature) : null;
	if (!signature || signature.length !== 64) return "bad_signature";
	const { signature: _omit, ...unsigned } = receipt;
	const publicKey = await crypto.subtle.importKey("raw", asBufferSource(raw), { name: "Ed25519" }, false, ["verify"]);
	const ok = await crypto.subtle.verify({ name: "Ed25519" }, publicKey, asBufferSource(signature), encoder.encode(canonicalJson(unsigned)));
	return ok ? null : "bad_signature";
}

/** Checks one receipt against the exact request bytes we sent and the response bytes we received. */
export async function verifyEmpirioLabsReceipt(input: {
	requestBody: Uint8Array | string;
	responseBody: Uint8Array;
	headerReceipt?: string | null;
	fetchImpl?: typeof fetch;
}): Promise<ProviderReceiptCheck> {
	const split = splitReceipt(input.responseBody, input.headerReceipt ?? null);
	if (split.ok === false) {
		return check(split.reason === "no_receipt" ? "missing" : "invalid", split.reason, split.transport);
	}
	const { receipt, transport, covered } = split;
	if (receipt.version !== 1 || typeof receipt.signature !== "string") return check("invalid", "unsupported_receipt", transport, receipt);
	if (receipt.issuer !== EMPIRIOLABS_RECEIPT_ISSUER || receipt.served_by !== EMPIRIOLABS_RECEIPT_SERVED_BY) {
		return check("invalid", "wrong_issuer", transport, receipt);
	}
	if (typeof receipt.key_id !== "string") return check("invalid", "unknown_key", transport, receipt);
	const lookup = await resolveReceiptKey(receipt.key_id, input.fetchImpl);
	if (lookup.status === "unavailable") return check("unchecked", "key_list_unavailable", transport, receipt);
	if (lookup.status === "unknown") return check("invalid", "unknown_key", transport, receipt);
	const signatureError = await verifySignature(receipt, lookup.key);
	if (signatureError) return check("invalid", signatureError, transport, receipt);
	const requestBytes = typeof input.requestBody === "string" ? encoder.encode(input.requestBody) : input.requestBody;
	if (receipt.request_sha256 !== await sha256Hex(requestBytes)) return check("invalid", "request_hash_mismatch", transport, receipt);
	if (receipt.response_sha256 !== await sha256Hex(covered)) return check("invalid", "response_hash_mismatch", transport, receipt);
	return check("verified", null, transport, receipt);
}

/**
 * Passes an upstream response through unchanged while keeping a copy of its bytes, then
 * verifies the receipt once the body has been read to the end. The returned promise never
 * rejects; a body that is cancelled or too large records "unchecked".
 */
export function tapEmpirioLabsReceipt(
	upstream: Response,
	requestBody: string,
	options: { fetchImpl?: typeof fetch; onResult?: (result: ProviderReceiptCheck) => void } = {},
): { response: Response; receipt: Promise<ProviderReceiptCheck> } {
	let settle!: (result: ProviderReceiptCheck) => void;
	const receipt = new Promise<ProviderReceiptCheck>((resolve) => { settle = resolve; }).then((result) => {
		options.onResult?.(result);
		return result;
	});
	if (!upstream.body) {
		settle(check("unchecked", "no_body", null));
		return { response: upstream, receipt };
	}
	prefetchReceiptKeys(options.fetchImpl);
	const headerReceipt = upstream.headers.get("x-receipt");
	const chunks: Uint8Array[] = [];
	let size = 0;
	let overflow = false;
	const tap = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			if (!overflow) {
				size += chunk.byteLength;
				if (size > MAX_RECEIPT_BODY_BYTES) { overflow = true; chunks.length = 0; }
				else chunks.push(chunk.slice());
			}
			controller.enqueue(chunk);
		},
		flush() {
			if (overflow) { settle(check("unchecked", "body_too_large", null)); return; }
			// Nothing here may throw into the stream: the body has already gone to the client.
			try {
				verifyEmpirioLabsReceipt({ requestBody, responseBody: concat(chunks), headerReceipt, fetchImpl: options.fetchImpl })
					.then(settle, () => settle(check("unchecked", "verifier_error", null)));
			} catch {
				settle(check("unchecked", "verifier_error", null));
			}
		},
		cancel() {
			settle(check("unchecked", "body_not_read", null));
		},
	});
	const response = new Response(upstream.body.pipeThrough(tap), {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: upstream.headers,
	});
	return { response, receipt };
}

/** Logs a receipt that should have verified but didn't, without any request content. */
export function logReceiptOutcome(requestId: string | undefined, result: ProviderReceiptCheck): void {
	if (result.status !== "invalid") return;
	console.warn("[empiriolabs-receipt] verification failed", {
		requestId: requestId ?? null,
		reason: result.reason,
		transport: result.transport,
		model: result.model,
		keyId: result.signing_key_id,
	});
}

/**
 * Waits briefly for a receipt check that may still be settling (the body was just read).
 * The request log is never held up for long: a check still running records "unchecked".
 */
export async function settleProviderReceipt(
	receipt: Promise<ProviderReceiptCheck> | undefined,
	timeoutMs = 2_000,
): Promise<ProviderReceiptCheck | null> {
	if (!receipt) return null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<ProviderReceiptCheck>((resolve) => {
		timer = setTimeout(() => resolve(check("unchecked", "check_timed_out", null)), timeoutMs);
	});
	try {
		return await Promise.race([receipt, timeout]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
