import { getBindings, getSupabaseAdmin } from "@/runtime/env";

export type WebhookEndpointStatus = "active" | "disabled" | "deleted";

export type WebhookEndpointRecord = {
	id: string;
	workspaceId: string;
	name: string;
	url: string;
	status: WebhookEndpointStatus;
	events: string[];
	hasSecret: boolean;
	createdBy: string | null;
	createdAt: string | null;
	updatedAt: string | null;
	deletedAt: string | null;
};

export type WebhookEndpointSigningConfig = {
	id: string;
	url: string;
	secret: string;
	events: string[];
};

export type WebhookEndpointUrlValidation =
	| { ok: true; url: string }
	| {
			ok: false;
			reason:
				| "webhook_url_required"
				| "webhook_url_invalid"
				| "webhook_url_must_use_https"
				| "webhook_url_private_network_not_allowed"
				| "webhook_url_dns_resolution_failed";
	  };

export const WEBHOOK_ENDPOINT_EVENT_VALUES = [
	"job.created", "job.status_changed", "job.progress", "job.completed", "job.failed", "job.cancelled", "job.expired",
	"video.created", "video.status_changed", "video.progress", "video.completed", "video.failed", "video.cancelled", "video.expired",
	"batch.created", "batch.status_changed", "batch.progress", "batch.completed", "batch.failed", "batch.cancelled", "batch.expired",
	// Background responses (POST /v1/responses with background: true) have no created, progress or expired event.
	"response.status_changed", "response.completed", "response.failed", "response.cancelled",
] as const;

const WEBHOOK_ENDPOINT_EVENT_SET = new Set<string>(WEBHOOK_ENDPOINT_EVENT_VALUES);

const DEFAULT_WEBHOOK_EVENTS = [
	"video.completed",
	"video.failed",
	"video.cancelled",
	"batch.completed",
	"batch.failed",
	"batch.cancelled",
	"batch.expired",
] as const;

function normalizeText(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function normalizeHostname(value: string): string {
	return value.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
}

function isPrivateIpv4(hostname: string): boolean {
	const octets = hostname.split(".");
	if (octets.length !== 4) return false;
	const parts = octets.map((part) => {
		if (!/^\d+$/.test(part)) return Number.NaN;
		const value = Number(part);
		return Number.isInteger(value) && value >= 0 && value <= 255 ? value : Number.NaN;
	});
	if (parts.some((part) => Number.isNaN(part))) return false;
	const [a, b] = parts;
	return (
		a === 0 ||
		a === 10 ||
		(a === 100 && b >= 64 && b <= 127) ||
		a === 127 ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 0) ||
		(a === 192 && b === 168) ||
		(a === 198 && (b === 18 || b === 19)) ||
		a >= 224
	);
}

function parseIpv6Words(hostnameRaw: string): number[] | null {
	let hostname = normalizeHostname(hostnameRaw);
	if (!hostname || hostname.includes("%") || (hostname.match(/::/g)?.length ?? 0) > 1) return null;

	if (hostname.includes(".")) {
		const separator = hostname.lastIndexOf(":");
		if (separator < 0) return null;
		const ipv4 = hostname.slice(separator + 1);
		const octets = ipv4.split(".").map((part) => Number(part));
		if (octets.length !== 4 || octets.some((value, index) =>
			!/^\d+$/.test(ipv4.split(".")[index] ?? "") || !Number.isInteger(value) || value < 0 || value > 255
		)) return null;
		hostname = `${hostname.slice(0, separator)}:${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
	}

	const hasCompression = hostname.includes("::");
	const [leftRaw, rightRaw = ""] = hostname.split("::");
	const parseSide = (side: string): number[] | null => {
		if (!side) return [];
		const words = side.split(":");
		if (words.some((word) => !/^[0-9a-f]{1,4}$/i.test(word))) return null;
		return words.map((word) => Number.parseInt(word, 16));
	};
	const left = parseSide(leftRaw);
	const right = parseSide(rightRaw);
	if (!left || !right) return null;
	if (!hasCompression) return left.length === 8 ? left : null;
	const missing = 8 - left.length - right.length;
	if (missing < 1) return null;
	return [...left, ...Array<number>(missing).fill(0), ...right];
}

function embeddedIpv4(words: number[]): string {
	const high = words[6];
	const low = words[7];
	return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isPrivateIpv6(hostnameRaw: string): boolean {
	const words = parseIpv6Words(hostnameRaw);
	if (!words) return false;
	if (words.every((word) => word === 0)) return true;
	if (words.slice(0, 7).every((word) => word === 0) && words[7] === 1) return true;
	if ((words[0] & 0xfe00) === 0xfc00) return true;
	if ((words[0] & 0xffc0) === 0xfe80) return true;
	if ((words[0] & 0xff00) === 0xff00) return true;
	// Deprecated site-local fec0::/10.
	if ((words[0] & 0xffc0) === 0xfec0) return true;
	// Teredo 2001:0000::/32 tunnels to an obfuscated IPv4 address we cannot vet.
	if (words[0] === 0x2001 && words[1] === 0) return true;
	// NAT64 local-use 64:ff9b:1::/48 is operator-defined.
	if (words[0] === 0x64 && words[1] === 0xff9b && words[2] === 1) return true;
	// 6to4 2002::/16 carries its IPv4 address in bytes 2-5.
	if (words[0] === 0x2002) {
		return isPrivateIpv4(`${words[1] >> 8}.${words[1] & 0xff}.${words[2] >> 8}.${words[2] & 0xff}`);
	}

	const mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
	const translated = words.slice(0, 4).every((word) => word === 0) && words[4] === 0xffff && words[5] === 0;
	const compatible = words.slice(0, 6).every((word) => word === 0);
	const nat64 = words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((word) => word === 0);
	return (mapped || translated || compatible || nat64) && isPrivateIpv4(embeddedIpv4(words));
}

function isPrivateOrLocalhostLiteral(hostnameRaw: string): boolean {
	const hostname = normalizeHostname(hostnameRaw);
	if (!hostname) return true;
	if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
	if (isPrivateIpv4(hostname)) return true;
	if (isPrivateIpv6(hostname)) return true;
	return false;
}

function isIpLiteral(hostnameRaw: string): boolean {
	const hostname = normalizeHostname(hostnameRaw);
	return isPrivateIpv4(hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(hostname) || parseIpv6Words(hostname) !== null;
}

export function validateWebhookEndpointUrl(
	value: unknown,
	options?: { allowHttp?: boolean },
): WebhookEndpointUrlValidation {
	const text = normalizeText(value);
	if (!text) return { ok: false, reason: "webhook_url_required" };
	let parsed: URL;
	try {
		parsed = new URL(text);
	} catch {
		return { ok: false, reason: "webhook_url_invalid" };
	}
	if (parsed.protocol !== "https:" && !(options?.allowHttp && parsed.protocol === "http:")) {
		return { ok: false, reason: "webhook_url_must_use_https" };
	}
	if (isPrivateOrLocalhostLiteral(parsed.hostname)) {
		return { ok: false, reason: "webhook_url_private_network_not_allowed" };
	}
	parsed.hash = "";
	return { ok: true, url: parsed.toString() };
}

type DnsResolver = (hostname: string) => Promise<string[]>;

async function resolveWebhookDnsAddresses(hostname: string): Promise<string[]> {
	const out = new Set<string>();
	for (const type of ["A", "AAAA"] as const) {
		const url = new URL("https://cloudflare-dns.com/dns-query");
		url.searchParams.set("name", hostname);
		url.searchParams.set("type", type);
		const response = await fetch(url.toString(), {
			headers: { Accept: "application/dns-json" },
		});
		if (!response.ok) throw new Error(`webhook_dns_${type.toLowerCase()}_${response.status}`);
		const payload = await response.json().catch(() => null) as { Answer?: Array<{ data?: unknown }> } | null;
		for (const answer of Array.isArray(payload?.Answer) ? payload.Answer : []) {
			const data = normalizeText(answer.data);
			if (data && (/^\d+\.\d+\.\d+\.\d+$/.test(data) || data.includes(":"))) {
				out.add(data);
			}
		}
	}
	return [...out];
}

function shouldSkipDnsPreflight(): boolean {
	return process.env.NODE_ENV === "test";
}

export async function validateWebhookEndpointUrlForDelivery(
	value: unknown,
	options?: {
		resolveAddresses?: DnsResolver;
		forceDns?: boolean;
		allowHttp?: boolean;
	},
): Promise<WebhookEndpointUrlValidation> {
	const validated = validateWebhookEndpointUrl(value, { allowHttp: options?.allowHttp });
	if (!validated.ok) return validated;
	const hostname = new URL(validated.url).hostname;
	if (isIpLiteral(hostname)) return validated;
	if (!options?.forceDns && shouldSkipDnsPreflight()) return validated;
	const resolveAddresses = options?.resolveAddresses ?? resolveWebhookDnsAddresses;
	let addresses: string[];
	try {
		addresses = await resolveAddresses(hostname);
	} catch {
		return { ok: false, reason: "webhook_url_dns_resolution_failed" };
	}
	if (addresses.length === 0) {
		return { ok: false, reason: "webhook_url_dns_resolution_failed" };
	}
	if (addresses.some((address) => isPrivateOrLocalhostLiteral(address))) {
		return { ok: false, reason: "webhook_url_private_network_not_allowed" };
	}
	return validated;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
	const binary = atob(value);
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

function randomToken(bytes = 32): string {
	const buffer = new Uint8Array(bytes);
	crypto.getRandomValues(buffer);
	return bytesToBase64(buffer).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

type WebhookEncryptionMaterial = { version: string; material: string };

function resolveActiveWebhookEncryptionMaterial(): WebhookEncryptionMaterial {
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const material = normalizeText(bindings.ASYNC_WEBHOOK_SECRET_ENCRYPTION_KEY) ?? normalizeText(bindings.WEBHOOK_SECRET_ENCRYPTION_KEY);
	if (!material) throw new Error("dedicated_webhook_secret_encryption_key_missing");
	return {
		version: normalizeText(bindings.ASYNC_WEBHOOK_SECRET_ENCRYPTION_KEY_VERSION) ?? "v1",
		material,
	};
}

function resolveWebhookDecryptionMaterials(preferredVersion?: string | null): WebhookEncryptionMaterial[] {
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	const out: WebhookEncryptionMaterial[] = [];
	const active = normalizeText(bindings.ASYNC_WEBHOOK_SECRET_ENCRYPTION_KEY) ?? normalizeText(bindings.WEBHOOK_SECRET_ENCRYPTION_KEY);
	if (active) out.push({ version: normalizeText(bindings.ASYNC_WEBHOOK_SECRET_ENCRYPTION_KEY_VERSION) ?? "v1", material: active });
	const previous = normalizeText(bindings.ASYNC_WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS);
	if (previous) out.push({ version: normalizeText(bindings.ASYNC_WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS_VERSION) ?? "previous", material: previous });
	const legacy = normalizeText(bindings.KEY_PEPPER_ACTIVE) ?? normalizeText(bindings.KEY_PEPPER);
	if (legacy) out.push({ version: "legacy-key-pepper", material: legacy });
	const unique = out.filter((entry, index, values) => values.findIndex((candidate) => candidate.version === entry.version && candidate.material === entry.material) === index);
	if (!preferredVersion) return unique;
	return [...unique.filter((entry) => entry.version === preferredVersion), ...unique.filter((entry) => entry.version !== preferredVersion)];
}

async function importAesKey(material: string): Promise<CryptoKey> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
	return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function hmacSecret(secret: string): Promise<string> {
	const material = resolveActiveWebhookEncryptionMaterial().material;
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(material),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(secret));
	return Array.from(new Uint8Array(signature)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function encryptWebhookSecret(secret: string): Promise<{
	secretCiphertext: string;
	secretIv: string;
	secretHash: string;
	secretKeyVersion: string;
}> {
	const encryption = resolveActiveWebhookEncryptionMaterial();
	const iv = new Uint8Array(12);
	crypto.getRandomValues(iv);
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		await importAesKey(encryption.material),
		new TextEncoder().encode(secret),
	);
	return {
		secretCiphertext: bytesToBase64(new Uint8Array(ciphertext)),
		secretIv: bytesToBase64(iv),
		secretHash: await hmacSecret(secret),
		secretKeyVersion: encryption.version,
	};
}

export async function decryptWebhookSecret(args: {
	secretCiphertext: string;
	secretIv: string;
	secretKeyVersion?: string | null;
}): Promise<string> {
	let lastError: unknown = null;
	for (const candidate of resolveWebhookDecryptionMaterials(args.secretKeyVersion)) {
		try {
			const plaintext = await crypto.subtle.decrypt(
				{ name: "AES-GCM", iv: base64ToBytes(args.secretIv) },
				await importAesKey(candidate.material),
				base64ToBytes(args.secretCiphertext),
			);
			return new TextDecoder().decode(plaintext);
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError ?? new Error("webhook_secret_decryption_key_missing");
}

export function generateWebhookSigningSecret(): string {
	return `whsec_${randomToken(32)}`;
}

export const WEBHOOK_TIMESTAMP_HEADER = "x-phaseo-timestamp";
export const WEBHOOK_SIGNATURE_HEADER = "x-phaseo-signature";

/**
 * Signs a webhook body the way every Phaseo webhook is signed: hex
 * HMAC-SHA256 with the destination's secret over `${timestamp}.${body}`,
 * where the timestamp is Unix seconds. Receivers recompute it from the raw
 * body and the `x-phaseo-timestamp` header.
 */
export async function signWebhookPayload(secret: string, timestamp: string, body: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
	return Array.from(new Uint8Array(signature)).map((value) => value.toString(16).padStart(2, "0")).join("");
}

/** The `x-phaseo-timestamp` and `x-phaseo-signature` headers for one delivery. */
export async function buildWebhookSignatureHeaders(secret: string, body: string, now?: Date): Promise<Record<string, string>> {
	const timestamp = String(Math.floor((now ? now.getTime() : Date.now()) / 1000));
	return {
		[WEBHOOK_TIMESTAMP_HEADER]: timestamp,
		[WEBHOOK_SIGNATURE_HEADER]: await signWebhookPayload(secret, timestamp, body),
	};
}

export function normalizeWebhookEndpointEvents(value: unknown): string[] {
	const source = Array.isArray(value) ? value : DEFAULT_WEBHOOK_EVENTS;
	const out = source
		.map((entry) => normalizeText(entry)?.toLowerCase())
		.filter((entry): entry is string => Boolean(entry) && WEBHOOK_ENDPOINT_EVENT_SET.has(entry));
	return [...new Set(out.length > 0 ? out : [...DEFAULT_WEBHOOK_EVENTS])];
}

export function toPublicWebhookEndpoint(row: Record<string, unknown>): WebhookEndpointRecord {
	return {
		id: String(row.id ?? ""),
		workspaceId: String(row.workspace_id ?? ""),
		name: String(row.name ?? ""),
		url: String(row.url ?? ""),
		status: (normalizeText(row.status) as WebhookEndpointStatus | null) ?? "active",
		events: normalizeWebhookEndpointEvents(row.events),
		hasSecret: Boolean(normalizeText(row.secret_ciphertext)),
		createdBy: normalizeText(row.created_by),
		createdAt: normalizeText(row.created_at),
		updatedAt: normalizeText(row.updated_at),
		deletedAt: normalizeText(row.deleted_at),
	};
}

export async function getWebhookEndpointSigningConfig(args: {
	workspaceId: string;
	endpointId: string;
}): Promise<WebhookEndpointSigningConfig | null> {
	const endpointId = normalizeText(args.endpointId);
	if (!args.workspaceId || !endpointId) return null;
	const { data, error } = await getSupabaseAdmin()
		.from("gateway_webhook_endpoints")
		.select("id, workspace_id, url, status, events, secret_ciphertext, secret_iv, secret_key_version")
		.eq("workspace_id", args.workspaceId)
		.eq("id", endpointId)
		.maybeSingle();
	if (error) throw new Error(error.message ?? "Failed to load webhook endpoint");
	if (!data || String((data as any).status ?? "") !== "active") return null;
	const validatedUrl = await validateWebhookEndpointUrlForDelivery((data as any).url);
	if (!validatedUrl.ok) return null;
	const secretCiphertext = normalizeText((data as any).secret_ciphertext);
	const secretIv = normalizeText((data as any).secret_iv);
	if (!secretCiphertext || !secretIv) {
		console.warn("webhook_endpoint_missing_secret_material", {
			workspaceId: args.workspaceId,
			endpointId,
		});
		return null;
	}
	let secret: string;
	try {
		secret = await decryptWebhookSecret({
			secretCiphertext,
			secretIv,
			secretKeyVersion: normalizeText((data as any).secret_key_version),
		});
	} catch {
		console.warn("webhook_endpoint_secret_decryption_failed", {
			workspaceId: args.workspaceId,
			endpointId,
		});
		return null;
	}
	return {
		id: String((data as any).id ?? ""),
		url: validatedUrl.url,
		secret,
		events: normalizeWebhookEndpointEvents((data as any).events),
	};
}
