import { getBindings, getSupabaseAdmin } from "@/runtime/env";
import { type DnsResolver, type PublicUrlRejection, type PublicUrlValidation, validatePublicUrl, validatePublicUrlForFetch } from "./ssrf";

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
			reason: `webhook_${PublicUrlRejection}`;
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

function withWebhookReason(validated: PublicUrlValidation): WebhookEndpointUrlValidation {
	return validated.ok === false ? { ok: false, reason: `webhook_${validated.reason}` } : validated;
}

export function validateWebhookEndpointUrl(
	value: unknown,
	options?: { allowHttp?: boolean },
): WebhookEndpointUrlValidation {
	return withWebhookReason(validatePublicUrl(value, options));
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
	return withWebhookReason(await validatePublicUrlForFetch(value, {
		allowHttp: options?.allowHttp,
		resolveAddresses: options?.resolveAddresses,
		skipDns: !options?.forceDns && shouldSkipDnsPreflight(),
	}));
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
