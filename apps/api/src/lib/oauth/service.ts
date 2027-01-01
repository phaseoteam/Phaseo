import { violatesMcpManagementBinding } from "@/lib/oauth/mcpScopes";
import { getBindings, getSupabaseAdmin } from "@/runtime/env";
import { recordWorkspaceAuditEvent } from "@/lib/audit/workspaceAudit";
import {
	CAPABILITIES,
	DEFAULT_CLI_OAUTH_CAPABILITIES,
	GATEWAY_ACCESS_SCOPE,
	IDENTITY_SCOPES,
	isOptInCapability,
	parseStoredScopeList,
} from "@/lib/authz/capabilities";
import { resolveActiveKeyPepper, resolveKeyPepperCandidates } from "@/lib/security/keyPepper";
import { generateGatewayKey, hmacSecret, INFERENCE_KEY_PREFIX, randomBase62, timingSafeEqual } from "@/routes/auth.helpers";
import { validateWebhookEndpointUrlForDelivery } from "@/core/webhook-endpoints";
import { decodeJWT, validateOAuthToken, type JWTClaims } from "./jwt";
import { importSigningKey, isJwsAlg, resolveJwkAlg, signJws, toPublicJwk, type Jwk, type JwsAlg } from "./jws";
import { CLI_CLIENT_ID, DESKTOP_CLIENT_ID, LEGACY_CLI_CLIENT_ID, isFirstPartyCliClient, isFirstPartyOAuthClient } from "./clientIds";

const encoder = new TextEncoder();
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60;
const DEVICE_CODE_TTL_SECONDS = 10 * 60;
const AUTH_CODE_TTL_SECONDS = 10 * 60;
const DEFAULT_DEVICE_INTERVAL_SECONDS = 5;
const DEFAULT_WEB_BASE_URL = "https://phaseo.app";
const DEFAULT_API_BASE_URL = "https://api.phaseo.app";
const ACCESS_TOKEN_AUDIENCE = "phaseo-api";
const MCP_UPSTREAM_TOKEN_TTL_SECONDS = 5 * 60;
// A third-party app's access token is a delegated gateway key. It lasts 7 days (the database sets the
// key's expiry to match) and the app renews it with its refresh token, which lasts REFRESH_TOKEN_TTL_SECONDS
// from its last use.
const DELEGATED_ACCESS_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const TRUTHY_VALUES = new Set(["1", "true", "yes", "on"]);

export { CLI_CLIENT_ID, DESKTOP_CLIENT_ID, LEGACY_CLI_CLIENT_ID, isFirstPartyCliClient };

export const CLI_DEFAULT_SCOPES = DEFAULT_CLI_OAUTH_CAPABILITIES;

type OAuthClient = {
	id: string;
	name: string;
	description?: string | null;
	logo_url?: string | null;
	homepage_url?: string | null;
	client_type: "public" | "confidential";
	client_secret_hash?: string | null;
	redirect_uris: string[];
	allowed_scopes: string[];
	is_first_party: boolean;
	beta_status: "private" | "beta" | "public";
	status: string;
	registration_source: "first_party" | "dynamic" | "developer" | "cimd";
	application_type?: "native" | "web";
};

const CIMD_MAX_CLIENT_ID_LENGTH = 2048;
const CIMD_MAX_DOCUMENT_BYTES = 5 * 1024;
const CIMD_FETCH_TIMEOUT_MS = 10_000;
const CIMD_CACHE_TTL_MS = 60 * 60 * 1000;
const CIMD_DEFAULT_SCOPES = [
	...IDENTITY_SCOPES,
	GATEWAY_ACCESS_SCOPE,
	CAPABILITIES.MODELS_READ,
	CAPABILITIES.PROVIDERS_READ,
	CAPABILITIES.PRICING_READ,
	CAPABILITIES.CREDITS_READ,
	CAPABILITIES.ACTIVITY_READ,
	CAPABILITIES.ANALYTICS_READ,
	CAPABILITIES.GENERATIONS_READ,
] as const;
const cimdClientCache = new Map<string, { expiresAt: number; client: OAuthClient }>();
const CIMD_CACHE_MAX_ENTRIES = 256;
const CIMD_CACHE_MAX_ENTRIES_PER_ORIGIN = 16;

function pruneCimdClientCache(now: number, incomingOrigin?: string): void {
	for (const [key, entry] of cimdClientCache) {
		if (entry.expiresAt <= now) cimdClientCache.delete(key);
	}
	if (incomingOrigin) {
		const matching = [...cimdClientCache.keys()].filter((key) => {
			try { return new URL(key).origin === incomingOrigin; } catch { return false; }
		});
		while (matching.length >= CIMD_CACHE_MAX_ENTRIES_PER_ORIGIN) {
			const oldest = matching.shift();
			if (oldest) cimdClientCache.delete(oldest);
		}
	}
	while (cimdClientCache.size >= CIMD_CACHE_MAX_ENTRIES) {
		const oldest = cimdClientCache.keys().next().value;
		if (typeof oldest !== "string") break;
		cimdClientCache.delete(oldest);
	}
}

export function isReservedOAuthClientName(value: string): boolean {
	return /\b(?:phaseo|ai[\s_-]*stats)\b/i.test(value.normalize("NFKC"));
}

export type OAuthActor = {
	userId: string;
	/** The Phaseo app (CLI or desktop) the auth provider issued the token to, or null for the person's own session. */
	clientId?: string | null;
	mfaRequired?: boolean;
	assuranceLevel?: string | null;
	email?: string | null;
	name?: string | null;
};

type TokenIssueInput = {
	userId: string;
	workspaceId: string;
	clientId: string;
	scopes: string[];
	resource?: string | null;
	email?: string | null;
	name?: string | null;
};

type SigningKeyMaterial = {
	kid: string;
	alg: JwsAlg;
	privateKey: CryptoKey;
	publicJwk: Jwk;
};

type SigningMaterial = {
	active: SigningKeyMaterial;
	keys: SigningKeyMaterial[];
};

let ephemeralSigningKey: SigningMaterial | null = null;
let configuredSigningKeyCache: { fingerprint: string; value: SigningMaterial } | null = null;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlEncodeText(value: string): string {
	return base64UrlEncodeBytes(encoder.encode(value));
}

function base64UrlDecodeBytes(value: string): Uint8Array {
	const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
	return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function randomBase64Url(byteLength: number): string {
	const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
	return base64UrlEncodeBytes(bytes);
}

export function getApiBaseUrl(): string {
	const bindings = getBindings();
	return String(bindings.GATEWAY_PUBLIC_BASE_URL ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
}

export function getGatewayOAuthResource(): string {
	const baseUrl = getApiBaseUrl();
	return baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
}

function normalizeOAuthResource(value: string): string | null {
	try {
		const url = new URL(value);
		url.pathname = url.pathname.replace(/\/+$/, "") || "/";
		return url.toString();
	} catch {
		return null;
	}
}

export function isGatewayOAuthResource(resource: string | null | undefined): boolean {
	if (!resource) return false;
	return normalizeOAuthResource(resource) === normalizeOAuthResource(getGatewayOAuthResource());
}

export function getWebBaseUrl(): string {
	const bindings = getBindings();
	return String(bindings.PHASEO_WEB_BASE_URL ?? DEFAULT_WEB_BASE_URL).replace(/\/+$/, "");
}

export function getIssuer(): string {
	return `${getApiBaseUrl()}/oauth`;
}

export function isThirdPartyOAuthEnabled(): boolean {
	const bindings = getBindings();
	const raw = bindings.PHASEO_THIRD_PARTY_OAUTH_ENABLED;
	if (typeof raw === "boolean") return raw;
	return TRUTHY_VALUES.has(String(raw ?? "").trim().toLowerCase());
}

// The older /auth exchange flow mints keys that predate delegated-key
// revocation metadata. Keep it independently disabled unless it is migrated.
export function isLegacyOAuthExchangeEnabled(): boolean {
	const bindings = getBindings();
	const raw = bindings.PHASEO_LEGACY_OAUTH_EXCHANGE_ENABLED;
	if (typeof raw === "boolean") return raw;
	return TRUTHY_VALUES.has(String(raw ?? "").trim().toLowerCase());
}

export function isOAuthClientUsable(clientId: string): boolean {
	return isFirstPartyCliClient(clientId) || clientId === DESKTOP_CLIENT_ID || isThirdPartyOAuthEnabled();
}

export function normalizeScopes(raw: unknown, fallback: readonly string[] = []): string[] {
	const input = Array.isArray(raw)
		? raw
		: typeof raw === "string"
			? raw.split(/[,\s]+/)
			: fallback;
	return Array.from(
		new Set(
			input
				.map((scope) => String(scope).trim())
				.filter(Boolean),
		),
	);
}

export function parseTokenRequestBody(raw: string, contentType: string | null): Record<string, unknown> {
	if (contentType?.toLowerCase().includes("application/json")) {
		return raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
	}
	const params = new URLSearchParams(raw);
	const out: Record<string, string> = {};
	for (const [key, value] of params.entries()) out[key] = value;
	return out;
}

async function sha256Base64Url(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
	return base64UrlEncodeBytes(new Uint8Array(digest));
}

function resolveOAuthTokenPeppers(): string[] {
	const bindings = getBindings();
	const active = String(bindings.PHASEO_OAUTH_TOKEN_PEPPER_ACTIVE ?? "").trim();
	if (!active) {
		throw new Error("PHASEO_OAUTH_TOKEN_PEPPER_ACTIVE is not configured");
	}
	const previous = String(bindings.PHASEO_OAUTH_TOKEN_PEPPER_PREVIOUS ?? "").trim();
	return previous && previous !== active ? [active, previous] : [active];
}

export async function hashOAuthSecret(value: string): Promise<string> {
	const [active] = resolveOAuthTokenPeppers();
	return sha256Base64Url(`${active}:${value}`);
}

export async function hashOAuthSecretCandidates(value: string): Promise<string[]> {
	return Promise.all(resolveOAuthTokenPeppers().map((pepper) => sha256Base64Url(`${pepper}:${value}`)));
}

export async function hashOAuthClientSecret(value: string): Promise<string> {
	// OAuth client secrets are generated opaque values, not user-chosen passwords.
	// A peppered SHA-256 hash therefore retains the required secret-at-rest and
	// rotation properties without consuming a Worker CPU budget on every client
	// registration or token exchange. verifyClientSecret still accepts legacy
	// PBKDF2 records so this format change is backwards compatible.
	return hashOAuthSecret(value);
}

async function verifyPbkdf2OAuthClientSecret(value: string, stored: string): Promise<boolean> {
	const [, rawIterations, salt, expected] = stored.split("$");
	const iterations = Number(rawIterations);
	if (!Number.isSafeInteger(iterations) || iterations < 100_000 || !salt || !expected) return false;
	const key = await crypto.subtle.importKey("raw", encoder.encode(value), "PBKDF2", false, ["deriveBits"]);
	const candidates = await Promise.all(resolveOAuthTokenPeppers().map(async (pepper) => {
		const bits = await crypto.subtle.deriveBits(
			{ name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(`${pepper}:${salt}`), iterations },
			key,
			256,
		);
		return base64UrlEncodeBytes(new Uint8Array(bits));
	}));
	return candidates.some((candidate) => timingSafeEqual(candidate, expected));
}

export async function verifyClientSecret(
	client: Pick<OAuthClient, "client_type" | "client_secret_hash">,
	providedSecret: string | null | undefined,
): Promise<boolean> {
	if (client.client_type !== "confidential") return true;
	const normalizedSecret = String(providedSecret ?? "").trim();
	if (!normalizedSecret || !client.client_secret_hash) return false;
	if (client.client_secret_hash.startsWith("pbkdf2-sha256$")) {
		return verifyPbkdf2OAuthClientSecret(normalizedSecret, client.client_secret_hash);
	}
	const candidates = await hashOAuthSecretCandidates(normalizedSecret);
	return candidates.some((candidate) => timingSafeEqual(candidate, client.client_secret_hash as string));
}

export function createUserCode(): string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	let out = "";
	const maxUnbiasedByte = Math.floor(256 / alphabet.length) * alphabet.length;
	while (out.length < 8) {
		const chunk = crypto.getRandomValues(new Uint8Array(8));
		for (const byte of chunk) {
			if (byte >= maxUnbiasedByte) continue;
			out += alphabet[byte % alphabet.length];
			if (out.length === 8) break;
		}
	}
	return `${out.slice(0, 4)}-${out.slice(4)}`;
}

export function normalizeUserCode(value: string): string {
	return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^(.{4})(.+)$/, "$1-$2");
}

function parseJsonBinding(raw: string, bindingName: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		// Never surface the parser message: V8 includes a snippet of the input,
		// which would leak private key material into logs and telemetry.
		throw new Error(`${bindingName} must be valid JSON`);
	}
}

function configuredPrivateJwks(bindings: ReturnType<typeof getBindings>): Jwk[] {
	const rawJwks = String(bindings.PHASEO_OAUTH_PRIVATE_JWKS ?? "").trim();
	if (rawJwks) {
		const parsed = parseJsonBinding(rawJwks, "PHASEO_OAUTH_PRIVATE_JWKS");
		if (
			!Array.isArray(parsed) ||
			parsed.length === 0 ||
			!parsed.every((item) => item !== null && typeof item === "object" && !Array.isArray(item))
		) {
			throw new Error("PHASEO_OAUTH_PRIVATE_JWKS must be a non-empty JSON array of private JWKs");
		}
		return parsed as Jwk[];
	}
	const rawJwk = String(bindings.PHASEO_OAUTH_PRIVATE_JWK ?? "").trim();
	if (rawJwk) {
		const parsed = parseJsonBinding(rawJwk, "PHASEO_OAUTH_PRIVATE_JWK");
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("PHASEO_OAUTH_PRIVATE_JWK must be a JSON private JWK");
		}
		return [parsed as Jwk];
	}
	return [];
}

function signingKeyKid(jwk: Jwk, index: number, total: number): string {
	const kid = typeof jwk.kid === "string" && jwk.kid.length > 0 ? jwk.kid : "";
	if (kid) return kid;
	if (total === 1) return "phaseo-oauth-v1";
	throw new Error(`OAuth signing key at index ${index} must include a kid when PHASEO_OAUTH_PRIVATE_JWKS has multiple keys`);
}

function configuredActiveKid(bindings: ReturnType<typeof getBindings>): string {
	return typeof bindings.PHASEO_OAUTH_ACTIVE_KID === "string" ? bindings.PHASEO_OAUTH_ACTIVE_KID : "";
}

function signingKeyAlg(jwk: Jwk, kid: string): JwsAlg {
	if (typeof jwk.alg === "string" && jwk.alg.length > 0 && !isJwsAlg(jwk.alg)) {
		throw new Error(`Unsupported JWS algorithm "${jwk.alg}" for OAuth signing key ${kid}`);
	}
	const alg = resolveJwkAlg(jwk);
	if (!alg) {
		throw new Error(`Unable to determine JWS algorithm for OAuth signing key ${kid}`);
	}
	return alg;
}

type ConfiguredSigningKeyEntry = { jwk: Jwk; kid: string; alg: JwsAlg };

function configuredSigningKeyEntries(
	bindings: ReturnType<typeof getBindings>,
): { entries: ConfiguredSigningKeyEntry[]; active: ConfiguredSigningKeyEntry } | null {
	const jwks = configuredPrivateJwks(bindings);
	if (jwks.length === 0) return null;

	const entries: ConfiguredSigningKeyEntry[] = [];
	const seenKids = new Set<string>();
	for (let index = 0; index < jwks.length; index += 1) {
		const jwk = jwks[index]!;
		const kid = signingKeyKid(jwk, index, jwks.length);
		if (seenKids.has(kid)) {
			throw new Error(`Duplicate kid "${kid}" in PHASEO_OAUTH_PRIVATE_JWKS`);
		}
		seenKids.add(kid);
		entries.push({ jwk, kid, alg: signingKeyAlg(jwk, kid) });
	}

	const requestedActiveKid = configuredActiveKid(bindings);
	const active = requestedActiveKid
		? entries.find((entry) => entry.kid === requestedActiveKid)
		: entries[0];
	if (!active) {
		throw new Error(`PHASEO_OAUTH_ACTIVE_KID "${requestedActiveKid}" does not match any configured OAuth signing key`);
	}
	return { entries, active };
}

async function loadConfiguredSigningMaterial(bindings: ReturnType<typeof getBindings>): Promise<SigningMaterial | null> {
	const configured = configuredSigningKeyEntries(bindings);
	if (!configured) return null;

	const keys: SigningKeyMaterial[] = [];
	for (const entry of configured.entries) {
		const privateKey = await importSigningKey(entry.jwk, entry.alg);
		const publicJwk = { ...toPublicJwk(entry.jwk, entry.alg), kid: entry.kid };
		keys.push({ kid: entry.kid, alg: entry.alg, privateKey, publicJwk });
	}
	const active = keys.find((key) => key.kid === configured.active.kid);
	if (!active) {
		throw new Error(`PHASEO_OAUTH_ACTIVE_KID "${configured.active.kid}" does not match any configured OAuth signing key`);
	}
	return { active, keys };
}

async function getSigningMaterial(): Promise<SigningMaterial> {
	const bindings = getBindings();
	const rawJwks = String(bindings.PHASEO_OAUTH_PRIVATE_JWKS ?? "").trim();
	const rawJwk = String(bindings.PHASEO_OAUTH_PRIVATE_JWK ?? "").trim();
	const activeKid = configuredActiveKid(bindings);

	if (rawJwks || rawJwk) {
		const fingerprint = `${rawJwks}\u0000${rawJwk}\u0000${activeKid}`;
		if (configuredSigningKeyCache?.fingerprint === fingerprint) {
			return configuredSigningKeyCache.value;
		}
		const configured = await loadConfiguredSigningMaterial(bindings);
		if (configured) {
			configuredSigningKeyCache = { fingerprint, value: configured };
			return configured;
		}
	}

	if (String(bindings.NODE_ENV ?? "").toLowerCase() === "production") {
		throw new Error("PHASEO_OAUTH_PRIVATE_JWKS or PHASEO_OAUTH_PRIVATE_JWK is required for OAuth token signing");
	}

	if (!ephemeralSigningKey) {
		const keyPair = await crypto.subtle.generateKey(
			{
				name: "RSASSA-PKCS1-v1_5",
				modulusLength: 2048,
				publicExponent: new Uint8Array([1, 0, 1]),
				hash: "SHA-256",
			},
			true,
			["sign", "verify"],
		);
		const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
		const key: SigningKeyMaterial = {
			kid: "phaseo-oauth-dev",
			alg: "RS256",
			privateKey: keyPair.privateKey,
			publicJwk: {
				...publicJwk,
				kid: "phaseo-oauth-dev",
				alg: "RS256",
				use: "sig",
				key_ops: ["verify"],
			} as Jwk,
		};
		ephemeralSigningKey = { active: key, keys: [key] };
	}

	return ephemeralSigningKey;
}

/** Signing algorithms the configured key set may use, active key first. */
export function getConfiguredSigningAlgorithms(): JwsAlg[] {
	const configured = configuredSigningKeyEntries(getBindings());
	if (!configured) return ["RS256"];
	const ordered = [configured.active, ...configured.entries.filter((entry) => entry !== configured.active)];
	return Array.from(new Set(ordered.map((entry) => entry.alg)));
}

export async function getLocalJwks(): Promise<{ keys: Jwk[] }> {
	const material = await getSigningMaterial();
	return { keys: material.keys.map((key) => key.publicJwk) };
}

async function signJwt(payload: Record<string, unknown>): Promise<string> {
	const { active } = await getSigningMaterial();
	const header = {
		alg: active.alg,
		typ: "JWT",
		kid: active.kid,
	};
	const encodedHeader = base64UrlEncodeText(JSON.stringify(header));
	const encodedPayload = base64UrlEncodeText(JSON.stringify(payload));
	const signingInput = `${encodedHeader}.${encodedPayload}`;
	const signature = await signJws(signingInput, active.privateKey, active.alg);
	return `${signingInput}.${base64UrlEncodeBytes(signature)}`;
}

export async function validateLocalAccessToken(token: string) {
	const jwks = await getLocalJwks();
	return validateOAuthToken(token, jwks.keys, getIssuer(), ACCESS_TOKEN_AUDIENCE);
}

export async function issueMcpUpstreamToken(input: TokenIssueInput) {
	const now = Math.floor(Date.now() / 1000);
	return {
		access_token: await signJwt({
			iss: getIssuer(),
			sub: input.userId,
			aud: ACCESS_TOKEN_AUDIENCE,
			exp: now + MCP_UPSTREAM_TOKEN_TTL_SECONDS,
			iat: now,
			jti: crypto.randomUUID(),
			user_id: input.userId,
			workspace_id: input.workspaceId,
			client_id: input.clientId,
			scope: input.scopes.join(" "),
		}),
		token_type: "Bearer" as const,
		expires_in: MCP_UPSTREAM_TOKEN_TTL_SECONDS,
		scope: input.scopes.join(" "),
	};
}

export const CLI_MCP_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

/**
 * `phaseo mcp` swaps the CLI's own access token for this one. Its audience is the MCP resource and
 * never `phaseo-api`, so every API route rejects it (validateLocalAccessToken checks that audience)
 * and only the MCP token exchange accepts it. It has no refresh token: the CLI swaps again from its
 * own session when it expires.
 */
export async function issueCliMcpAccessToken(input: TokenIssueInput & { resource: string }) {
	const now = Math.floor(Date.now() / 1000);
	return {
		access_token: await signJwt({
			iss: getIssuer(),
			sub: input.userId,
			aud: input.resource,
			exp: now + CLI_MCP_ACCESS_TOKEN_TTL_SECONDS,
			iat: now,
			jti: crypto.randomUUID(),
			user_id: input.userId,
			workspace_id: input.workspaceId,
			client_id: input.clientId,
			scope: input.scopes.join(" "),
		}),
		issued_token_type: "urn:ietf:params:oauth:token-type:access_token" as const,
		token_type: "Bearer" as const,
		expires_in: CLI_MCP_ACCESS_TOKEN_TTL_SECONDS,
		scope: input.scopes.join(" "),
		resource: input.resource,
	};
}

/** Claims of a token from issueCliMcpAccessToken for this resource, or null for anything else. */
export async function validateCliMcpAccessToken(token: string, resource: string): Promise<JWTClaims | null> {
	if (!resource || resource === ACCESS_TOKEN_AUDIENCE) return null;
	const jwks = await getLocalJwks();
	const result = await validateOAuthToken(token, jwks.keys, getIssuer(), resource);
	if (!result.valid || !result.claims) return null;
	// Exactly one audience: a token that also names phaseo-api is not an MCP-only token.
	const audiences = Array.isArray(result.claims.aud) ? result.claims.aud : [result.claims.aud];
	if (audiences.length !== 1 || audiences[0] !== resource) return null;
	if (!isFirstPartyCliClient(String(result.claims.client_id))) return null;
	return result.claims;
}

async function fetchUserProfile(userId: string): Promise<{ email?: string | null; name?: string | null }> {
	const supabase = getSupabaseAdmin();
	const { data } = await supabase.auth.admin.getUserById(userId);
	const user = data?.user;
	const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
	return {
		email: user?.email ?? null,
		name:
			typeof metadata.full_name === "string"
				? metadata.full_name
				: typeof metadata.name === "string"
					? metadata.name
					: null,
	};
}

/**
 * The person a Supabase access token belongs to, for the routes that act as that person: consent approval,
 * device activation, the desktop key and dashboard sessions. The auth provider's OAuth server also issues
 * such tokens to apps, with the app's client_id claim. A third-party app's token is the app acting for the
 * person, not the person, so it is refused here (null, as if signed out); Phaseo's own apps keep theirs.
 */
export async function getSupabaseActor(accessToken: string): Promise<OAuthActor | null> {
	const supabase = getSupabaseAdmin();
	const { data, error } = await supabase.auth.getUser(accessToken);
	if (error || !data?.user?.id) return null;
	// getUser above authenticates this exact token before its claims are used.
	const claims = decodeJWT(accessToken)?.payload ?? {};
	const clientId = claims.client_id === undefined || claims.client_id === null ? null : String(claims.client_id).trim();
	if (clientId !== null && !isFirstPartyOAuthClient(clientId)) return null;
	const metadata = (data.user.user_metadata ?? {}) as Record<string, unknown>;
	return {
		userId: data.user.id,
		clientId,
		mfaRequired: (data.user.factors ?? []).some((factor) => factor.status === "verified"),
		assuranceLevel: claims.aal ?? null,
		email: data.user.email ?? null,
		name:
			typeof metadata.full_name === "string"
				? metadata.full_name
				: typeof metadata.name === "string"
					? metadata.name
					: null,
	};
}

function parseCimdClientId(clientId: string): URL | null {
	if (!clientId || clientId.length > CIMD_MAX_CLIENT_ID_LENGTH) return null;
	try {
		const url = new URL(clientId);
		if (
			url.protocol !== "https:"
			|| url.username
			|| url.password
			|| url.hash
			|| url.pathname === "/"
		) return null;
		return url;
	} catch {
		return null;
	}
}

function isCimdRedirectUri(value: unknown): value is string {
	if (typeof value !== "string" || value.length > 2048) return false;
	try {
		const url = new URL(value);
		if (url.hash || url.username || url.password) return false;
		if (url.protocol === "https:") return true;
		return url.protocol === "http:"
			&& (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1" || url.hostname === "[::1]");
	} catch {
		return false;
	}
}

function optionalHttpsMetadataUrl(value: unknown): string | null | undefined {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || value.length > 2048) return undefined;
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password && !url.hash
			? url.toString()
			: undefined;
	} catch {
		return undefined;
	}
}

function supportsPublicCimdClientAuthentication(metadata: Record<string, unknown>): boolean {
	if (Array.isArray(metadata.token_endpoint_auth_methods_supported)) {
		return metadata.token_endpoint_auth_methods_supported.map(String).includes("none");
	}
	return String(metadata.token_endpoint_auth_method ?? "none") === "none";
}

async function readResponseTextWithinLimit(response: Response, maximumBytes: number): Promise<string | null> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		totalBytes += value.byteLength;
		if (totalBytes > maximumBytes) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(bytes);
}

async function loadCimdClient(clientId: string): Promise<OAuthClient | null> {
	const clientUrl = parseCimdClientId(clientId);
	if (!clientUrl) return null;
	const now = Date.now();
	pruneCimdClientCache(now);
	const cached = cimdClientCache.get(clientId);
	if (cached && cached.expiresAt > now) {
		cimdClientCache.delete(clientId);
		cimdClientCache.set(clientId, cached);
		return cached.client;
	}

	let response: Response;
	try {
		const validated = await validateWebhookEndpointUrlForDelivery(clientUrl.toString());
		if (!validated.ok) return null;
		response = await fetch(validated.url, {
			headers: { Accept: "application/json" },
			// Cloudflare Workers does not implement redirect="error". Manual mode
			// keeps redirects observable so the non-2xx check below rejects them
			// without following an unvalidated destination.
			redirect: "manual",
			signal: AbortSignal.timeout(CIMD_FETCH_TIMEOUT_MS),
		});
	} catch {
		return null;
	}
	if (!response.ok) return null;
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > CIMD_MAX_DOCUMENT_BYTES) return null;
	const text = await readResponseTextWithinLimit(response, CIMD_MAX_DOCUMENT_BYTES);
	if (text === null) return null;

	let parsedMetadata: unknown;
	try {
		parsedMetadata = JSON.parse(text);
	} catch {
		return null;
	}
	if (!parsedMetadata || typeof parsedMetadata !== "object" || Array.isArray(parsedMetadata)) return null;
	const metadata = parsedMetadata as Record<string, unknown>;
	if (metadata.client_id !== clientId) return null;
	const name = typeof metadata.client_name === "string" ? metadata.client_name.normalize("NFKC").trim() : "";
	const redirectUris = Array.isArray(metadata.redirect_uris) ? metadata.redirect_uris : [];
	const clientUri = optionalHttpsMetadataUrl(metadata.client_uri);
	const logoUri = optionalHttpsMetadataUrl(metadata.logo_uri);
	const applicationType = metadata.application_type === "native" ? "native" : "web";
	if (
		name.length < 1
		|| name.length > 100
		|| /[\u0000-\u001f\u007f]/.test(name)
		|| isReservedOAuthClientName(name)
		|| redirectUris.length < 1
		|| redirectUris.length > 10
		|| !redirectUris.every(isCimdRedirectUri)
		|| clientUri === undefined
		|| logoUri === undefined
		|| !supportsPublicCimdClientAuthentication(metadata)
	) return null;
	const responseTypes = Array.isArray(metadata.response_types) ? metadata.response_types.map(String) : ["code"];
	const grantTypes = Array.isArray(metadata.grant_types) ? metadata.grant_types.map(String) : ["authorization_code"];
	// Clients publish one document for every server they talk to, so it can list
	// grants Phaseo doesn't offer (Claude lists the JWT bearer grant). Ignore those:
	// the token endpoint answers unsupported_grant_type for anything but its own.
	if (
		!responseTypes.every((value) => value === "code")
		|| !grantTypes.includes("authorization_code")
	) return null;
	const requestedScopes = normalizeScopes(metadata.scope, CIMD_DEFAULT_SCOPES);
	const allowedScopeSet = new Set<string>(CIMD_DEFAULT_SCOPES);
	const allowedScopes = requestedScopes.filter((scope) => allowedScopeSet.has(scope));
	if (allowedScopes.length === 0) return null;

	const client: OAuthClient = {
		id: clientId,
		name,
		description: null,
		logo_url: logoUri,
		homepage_url: clientUri,
		client_type: "public",
		client_secret_hash: null,
		redirect_uris: Array.from(new Set(redirectUris as string[])),
		allowed_scopes: allowedScopes,
		is_first_party: false,
		beta_status: "public",
		status: "active",
		registration_source: "cimd",
		application_type: applicationType,
	};
	pruneCimdClientCache(Date.now(), clientUrl.origin);
	cimdClientCache.set(clientId, { expiresAt: Date.now() + CIMD_CACHE_TTL_MS, client });
	return client;
}

export async function loadOAuthClient(clientId: string): Promise<OAuthClient | null> {
	const supabase = getSupabaseAdmin();
	const id = clientId.trim();
	if (!id) return null;
	if (!isOAuthClientUsable(id)) return null;

	let firstParty = await supabase
		.from("oauth_clients")
		.select("id, name, description, logo_url, homepage_url, client_type, client_secret_hash, redirect_uris, allowed_scopes, is_first_party, beta_status, status")
		.eq("id", id)
		.eq("status", "active")
		.maybeSingle();
	if ((firstParty.error || !firstParty.data) && id === LEGACY_CLI_CLIENT_ID) {
		firstParty = await supabase
			.from("oauth_clients")
			.select("id, name, description, logo_url, homepage_url, client_type, client_secret_hash, redirect_uris, allowed_scopes, is_first_party, beta_status, status")
			.eq("id", CLI_CLIENT_ID)
			.eq("status", "active")
			.maybeSingle();
	}
	if (!firstParty.error && firstParty.data) {
		const row = firstParty.data as any;
		return {
			id: id === LEGACY_CLI_CLIENT_ID ? LEGACY_CLI_CLIENT_ID : row.id,
			name: row.name,
			description: row.description ?? null,
			logo_url: row.logo_url ?? null,
			homepage_url: row.homepage_url ?? null,
			client_type: row.client_type ?? "public",
			client_secret_hash: row.client_secret_hash ?? null,
			redirect_uris: Array.isArray(row.redirect_uris) ? row.redirect_uris : [],
			allowed_scopes: Array.isArray(row.allowed_scopes) ? row.allowed_scopes : [],
			is_first_party: Boolean(row.is_first_party),
			beta_status: row.beta_status ?? "private",
			status: row.status ?? "active",
			registration_source: Boolean(row.is_first_party) ? "first_party" : "dynamic",
		};
	}

	let metadata = await supabase
		.from("oauth_app_metadata")
		.select("client_id, name, description, logo_url, homepage_url, client_type, client_secret_hash, redirect_uris, allowed_scopes, is_first_party, beta_status, status")
		.eq("client_id", id)
		.eq("status", "active")
		.maybeSingle();
	if ((metadata.error || !metadata.data) && id === LEGACY_CLI_CLIENT_ID) {
		metadata = await supabase
			.from("oauth_app_metadata")
			.select("client_id, name, description, logo_url, homepage_url, client_type, client_secret_hash, redirect_uris, allowed_scopes, is_first_party, beta_status, status")
			.eq("client_id", CLI_CLIENT_ID)
			.eq("status", "active")
			.maybeSingle();
	}
	if (metadata.error || !metadata.data) return loadCimdClient(id);
	const row = metadata.data as any;
	return {
		id: id === LEGACY_CLI_CLIENT_ID ? LEGACY_CLI_CLIENT_ID : row.client_id,
		name: row.name,
		description: row.description ?? null,
		logo_url: row.logo_url ?? null,
		homepage_url: row.homepage_url ?? null,
		client_type: row.client_type ?? "public",
		client_secret_hash: row.client_secret_hash ?? null,
		redirect_uris: Array.isArray(row.redirect_uris) ? row.redirect_uris : [],
		allowed_scopes: Array.isArray(row.allowed_scopes) ? row.allowed_scopes : [],
		is_first_party: Boolean(row.is_first_party),
		beta_status: row.beta_status ?? "beta",
		status: row.status ?? "active",
		registration_source: Boolean(row.is_first_party) ? "first_party" : "developer",
	};
}

export function filterAllowedScopes(client: OAuthClient, requested: string[]): string[] {
	const allowed = new Set(parseStoredScopeList(client.allowed_scopes));
	// Opt-in scopes (billing:write) are for the first-party CLI only, whatever a client lists.
	const optInAllowed = isFirstPartyCliClient(String(client.id ?? "")) && client.is_first_party === true;
	return requested.filter((scope) => allowed.has(scope) && (optInAllowed || !isOptInCapability(scope)));
}

/** Scopes a third-party or dynamically registered client may not register for. */
export function thirdPartyForbiddenScopes(scopes: readonly string[]): string[] {
	return scopes.filter((scope) => isOptInCapability(scope));
}

function isCliLoopbackRedirectUri(client: OAuthClient, redirectUri: string): boolean {
	if (!isFirstPartyCliClient(client.id)) return false;
	try {
		const url = new URL(redirectUri);
		return (
			url.protocol === "http:" &&
			(url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1" || url.hostname === "[::1]") &&
			url.pathname === "/callback" &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash
		);
	} catch {
		return false;
	}
}

function isCimdLoopbackRedirectUri(client: OAuthClient, redirectUri: string): boolean {
	if (client.registration_source !== "cimd" || client.application_type !== "native") return false;
	try {
		const requested = new URL(redirectUri);
		if (
			requested.protocol !== "http:"
			|| !["127.0.0.1", "localhost", "::1", "[::1]"].includes(requested.hostname)
			|| requested.username
			|| requested.password
			|| requested.hash
		) return false;
		return client.redirect_uris.some((registeredUri) => {
			const registered = new URL(registeredUri);
			return registered.protocol === "http:"
				&& registered.hostname === requested.hostname
				&& registered.port === ""
				&& registered.pathname === requested.pathname
				&& registered.search === requested.search
				&& !registered.username
				&& !registered.password
				&& !registered.hash;
		});
	} catch {
		return false;
	}
}

function isDesktopLoopbackRedirectUri(client: OAuthClient, redirectUri: string): boolean {
	if (
		client.id !== DESKTOP_CLIENT_ID ||
		!client.is_first_party ||
		client.registration_source !== "first_party" ||
		client.client_type !== "public" ||
		!client.redirect_uris.includes("http://127.0.0.1/callback")
	) return false;
	try {
		const url = new URL(redirectUri);
		return url.protocol === "http:"
			&& url.hostname === "127.0.0.1"
			&& url.pathname === "/callback"
			&& !url.username && !url.password && !url.search && !url.hash;
	} catch {
		return false;
	}
}

export function assertRedirectAllowed(client: OAuthClient, redirectUri: string): boolean {
	return client.redirect_uris.some((uri) => uri === redirectUri)
		|| isCliLoopbackRedirectUri(client, redirectUri)
		|| isCimdLoopbackRedirectUri(client, redirectUri)
		|| isDesktopLoopbackRedirectUri(client, redirectUri);
}

export async function ensureGrant(args: {
	userId: string;
	workspaceId: string;
	clientId: string;
	scopes: string[];
}) {
	const supabase = getSupabaseAdmin();
	const existing = await supabase
		.from("oauth_authorizations")
		.select("id, revoked_at")
		.eq("user_id", args.userId)
		.eq("client_id", args.clientId)
		.eq("workspace_id", args.workspaceId)
		.maybeSingle();
	if (existing.error) {
		throw new Error(existing.error.message || "Failed to load OAuth authorization");
	}

	if (existing.data?.id) {
		const { error } = await supabase
			.from("oauth_authorizations")
			.update({ scopes: args.scopes, revoked_at: null })
			.eq("id", existing.data.id);
		if (error) throw new Error(error.message || "Failed to update OAuth authorization");
		return;
	}

	const { error } = await supabase.from("oauth_authorizations").insert({
		user_id: args.userId,
		client_id: args.clientId,
		workspace_id: args.workspaceId,
		scopes: args.scopes,
	});
	if (error) throw new Error(error.message || "Failed to create OAuth authorization");
}

export async function getActiveOAuthWorkspaceScopes(args: {
	userId: string;
	workspaceId: string;
	clientId: string;
}): Promise<string[] | null> {
	const supabase = getSupabaseAdmin();
	const [authorization, membership] = await Promise.all([
		supabase
			.from("oauth_authorizations")
			.select("scopes, revoked_at")
			.eq("user_id", args.userId)
			.eq("workspace_id", args.workspaceId)
			.eq("client_id", args.clientId)
			.maybeSingle(),
		supabase
			.from("workspace_members")
			.select("workspace_id")
			.eq("user_id", args.userId)
			.eq("workspace_id", args.workspaceId)
			.maybeSingle(),
	]);
	if (authorization.error || membership.error || !authorization.data || authorization.data.revoked_at !== null || !membership.data) {
		return null;
	}

	return Array.isArray(authorization.data.scopes)
		? authorization.data.scopes.map(String).filter(Boolean)
		: [];
}

export async function hasActiveOAuthWorkspaceAccess(args: {
	userId: string;
	workspaceId: string;
	clientId: string;
}): Promise<boolean> {
	return (await getActiveOAuthWorkspaceScopes(args)) !== null;
}

async function createTokenPairMaterial(input: TokenIssueInput) {
	const profile =
		input.email || input.name
			? { email: input.email ?? null, name: input.name ?? null }
			: await fetchUserProfile(input.userId);
	const now = Math.floor(Date.now() / 1000);
	const accessToken = await signJwt({
		iss: getIssuer(),
		sub: input.userId,
		aud: ACCESS_TOKEN_AUDIENCE,
		exp: now + ACCESS_TOKEN_TTL_SECONDS,
		iat: now,
		jti: crypto.randomUUID(),
		user_id: input.userId,
		workspace_id: input.workspaceId,
		client_id: input.clientId,
		scope: input.scopes.join(" "),
		email: profile.email ?? undefined,
		name: profile.name ?? undefined,
	});

	const refreshToken = randomBase64Url(48);
	const refreshHash = await hashOAuthSecret(refreshToken);
	const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();
	return {
		response: {
			access_token: accessToken,
			token_type: "Bearer",
			expires_in: ACCESS_TOKEN_TTL_SECONDS,
			refresh_token: refreshToken,
			scope: input.scopes.join(" "),
		},
		refreshHash,
		refreshExpiresAt,
	};
}

export async function issueTokenPair(input: TokenIssueInput) {
	const material = await createTokenPairMaterial(input);
	const supabase = getSupabaseAdmin();
	const { error: refreshInsertError } = await supabase.from("oauth_refresh_tokens").insert({
		token_hash: material.refreshHash,
		user_id: input.userId,
		workspace_id: input.workspaceId,
		client_id: input.clientId,
		scopes: input.scopes,
		expires_at: material.refreshExpiresAt,
		family_id: crypto.randomUUID(),
	});
	if (refreshInsertError) {
		throw new Error(refreshInsertError.message || "Failed to persist OAuth refresh token");
	}

	return material.response;
}

export async function issueTokenPairForGrant(
	grant: { type: "device_code" | "authorization_code"; id: string },
	input: TokenIssueInput,
) {
	const material = await createTokenPairMaterial(input);
	const { data, error } = await getSupabaseAdmin().rpc("consume_oauth_grant_and_issue_refresh_token", {
		p_grant_type: grant.type,
		p_grant_id: grant.id,
		p_token_hash: material.refreshHash,
		p_user_id: input.userId,
		p_workspace_id: input.workspaceId,
		p_client_id: input.clientId,
		p_scopes: input.scopes,
		p_expires_at: material.refreshExpiresAt,
		p_family_id: crypto.randomUUID(),
	});
	if (error) throw new Error(error.message || "Failed to consume OAuth grant and persist refresh token");
	if (data !== "issued") return null;
	return material.response;
}

// A delegated key is recorded like a key made in the dashboard, so owners and admins hear about
// it. This never fails the token exchange.
async function recordOAuthKeyIssued(args: { kid: string; workspaceId: string; userId: string; clientId: string; clientName?: string | null }) {
	try {
		const supabase = getSupabaseAdmin();
		const { data, error } = await supabase.from("keys").select("id, name, prefix").eq("kid", args.kid).maybeSingle();
		if (error || !data?.id) return;
		await recordWorkspaceAuditEvent(supabase, {
			workspaceId: args.workspaceId,
			actorUserId: args.userId,
			action: "api_key.created",
			targetType: "api_key",
			targetId: String(data.id),
			targetName: typeof data.name === "string" ? data.name : null,
			metadata: { prefix: data.prefix ?? null, status: "active", source: "oauth", oauthClientId: args.clientId, appName: args.clientName ?? null },
		});
	} catch (error) {
		console.error("oauth_key_audit_failed", { message: error instanceof Error ? error.message : String(error) });
	}
}

type DelegatedGrantResult =
	| { ok: true; tokens: DelegatedTokens }
	| { ok: false; reason: "invalid_grant" | "key_inactive" };

type DelegatedTokens = {
	access_token: string;
	token_type: "Bearer";
	expires_in: number;
	refresh_token: string;
	scope: string;
	resource?: string;
};

/**
 * Exchanges a third-party app's authorization code for its delegated key and a refresh token. When the
 * person has approved the same app for the same workspace before and that key is still active, the
 * database renews it (same row, new secret, new refresh-token family), so its id, limits, month-to-date
 * spend and history carry over and no new api_key.created event is recorded. A paused or disabled key is
 * never turned back on this way: the code is spent and the result is key_inactive.
 */
export async function issueOAuthManagedKeyForAuthorizationCode(
	grantId: string,
	input: TokenIssueInput,
	options: { clientName?: string | null } = {},
): Promise<DelegatedGrantResult> {
	// Unbound delegated keys can spend workspace credits and require Gateway
	// consent. A key bound to the Gateway API is still a Gateway credential and
	// must carry the same explicit credit-spending permission.
	if ((!input.resource || isGatewayOAuthResource(input.resource)) && !input.scopes.includes(GATEWAY_ACCESS_SCOPE)) {
		return { ok: false, reason: "invalid_grant" };
	}

	const pepper = resolveActiveKeyPepper(getBindings());
	if (!pepper) throw new Error("KEY_PEPPER_ACTIVE is not configured");

	const generated = generateGatewayKey();
	const refreshToken = randomBase64Url(48);
	const supabase = getSupabaseAdmin();
	// The key and the refresh token that renews it are issued in one transaction with the code's consumption.
	const { data, error } = await supabase.rpc("consume_oauth_code_and_issue_delegated_grant", {
		p_code_id: grantId,
		p_key_hash: await hmacSecret(generated.secret, pepper),
		p_key_kid: generated.kid,
		p_key_prefix: generated.prefix,
		p_key_name: `OAuth: ${input.clientId}`,
		p_user_id: input.userId,
		p_workspace_id: input.workspaceId,
		p_client_id: input.clientId,
		p_scopes: input.scopes,
		p_resource: input.resource ?? null,
		p_refresh_token_hash: await hashOAuthSecret(refreshToken),
		p_refresh_expires_at: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString(),
	});
	if (error) throw new Error(error.message || "Failed to consume OAuth code and issue key");
	const result = data && typeof data === "object" ? data as Record<string, unknown> : null;
	if (result?.status === "key_inactive") return { ok: false, reason: "key_inactive" };
	const kid = typeof result?.kid === "string" ? result.kid : "";
	if ((result?.status !== "issued" && result?.status !== "renewed") || !kid) return { ok: false, reason: "invalid_grant" };
	// A renewal keeps the existing key, so it isn't announced as a new one.
	if (result.status === "issued") {
		await recordOAuthKeyIssued({
			kid,
			workspaceId: input.workspaceId,
			userId: input.userId,
			clientId: input.clientId,
			clientName: options.clientName,
		});
	}
	return {
		ok: true,
		tokens: {
			// A renewed key keeps its key ID; only the secret is new.
			access_token: `${INFERENCE_KEY_PREFIX}${kid}_${generated.secret}`,
			token_type: "Bearer",
			expires_in: DELEGATED_ACCESS_TOKEN_TTL_SECONDS,
			refresh_token: refreshToken,
			scope: input.scopes.join(" "),
			...(input.resource ? { resource: input.resource } : {}),
		},
	};
}

type RefreshedTokens = Awaited<ReturnType<typeof issueTokenPair>> & { resource?: string };
type RefreshResult =
	| { ok: true; tokens: RefreshedTokens }
	| { ok: false; reason: "invalid_client" | "invalid_grant" };

/**
 * Refreshes a third-party app's delegated key. The database checks membership, consent, the key and
 * scopes (see rotate_oauth_delegated_refresh_token), then gives the same key a new secret, so the
 * previous access token stops working at once, with no grace period. Its limits, attribution, history
 * and the person's Settings → Keys entry carry over, and no new api_key.created event is recorded.
 */
async function rotateDelegatedRefreshToken(tokenHash: string): Promise<RefreshResult> {
	const pepper = resolveActiveKeyPepper(getBindings());
	if (!pepper) throw new Error("KEY_PEPPER_ACTIVE is not configured");
	const secret = randomBase62(40);
	const refreshToken = randomBase64Url(48);
	const { data, error } = await getSupabaseAdmin().rpc("rotate_oauth_delegated_refresh_token", {
		p_current_token_hash: tokenHash,
		p_next_token_hash: await hashOAuthSecret(refreshToken),
		p_next_expires_at: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString(),
		p_key_hash: await hmacSecret(secret, pepper),
	});
	// Fail closed: a reused token's chain must be revoked before anyone is told the refresh failed.
	if (error) throw new Error(error.message || "Failed to rotate the delegated OAuth refresh token");
	const result = data && typeof data === "object" ? data as Record<string, unknown> : null;
	const kid = typeof result?.kid === "string" ? result.kid : "";
	if (result?.status !== "rotated" || !kid) return { ok: false, reason: "invalid_grant" };
	const scopes = Array.isArray(result.scopes) ? result.scopes.map(String) : [];
	const resource = typeof result.resource === "string" && result.resource ? result.resource : null;
	return {
		ok: true,
		tokens: {
			access_token: `${INFERENCE_KEY_PREFIX}${kid}_${secret}`,
			token_type: "Bearer",
			expires_in: DELEGATED_ACCESS_TOKEN_TTL_SECONDS,
			refresh_token: refreshToken,
			scope: scopes.join(" "),
			...(resource ? { resource } : {}),
		},
	};
}

/**
 * Scopes for a refreshed token: the authorization's scopes, narrowed to the refreshed token's.
 * A later login that adds scopes (such as opt-in billing:write) must not widen older sessions.
 * Only a token with no stored scope list (null) is legacy: it keeps the authorization's scopes
 * minus opt-in ones. An empty result means the session must log in again (the caller refuses
 * it), because an empty list must never be stored and later read as legacy.
 * Mirrors public.rotate_oauth_refresh_token, which stores the same set.
 */
export function refreshedScopes(authorizationScopes: unknown, tokenScopes: unknown): string[] {
	const granted = Array.isArray(authorizationScopes) ? authorizationScopes.map(String) : [];
	if (tokenScopes === null || tokenScopes === undefined) return granted.filter((scope) => !isOptInCapability(scope));
	const held = Array.isArray(tokenScopes) ? tokenScopes.map(String) : [];
	const heldSet = new Set(held);
	return granted.filter((scope) => heldSet.has(scope));
}

export async function rotateRefreshToken(
	refreshToken: string,
	clientAuth?: { clientId?: string; clientSecret?: string | null },
): Promise<RefreshResult> {
	const tokenHashes = await hashOAuthSecretCandidates(refreshToken);
	const supabase = getSupabaseAdmin();
	const { data, error } = await supabase
		.from("oauth_refresh_tokens")
		.select("id, token_hash, user_id, workspace_id, client_id, scopes, expires_at, revoked_at, key_id")
		.in("token_hash", tokenHashes)
		.maybeSingle();
	if (error || !data) return { ok: false, reason: "invalid_grant" };
	const tokenHash = String(data.token_hash ?? "");
	if (!tokenHash) return { ok: false, reason: "invalid_grant" };
	const clientId = String(data.client_id ?? "").trim();
	const client = await loadOAuthClient(clientId);
	if (!client) return { ok: false, reason: "invalid_grant" };
	if (clientAuth?.clientId && clientAuth.clientId !== clientId) {
		return { ok: false, reason: "invalid_client" };
	}
	if (client.client_type === "confidential") {
		if (!clientAuth?.clientId || clientAuth.clientId !== clientId) {
			return { ok: false, reason: "invalid_client" };
		}
		if (!(await verifyClientSecret(client, clientAuth.clientSecret))) {
			return { ok: false, reason: "invalid_client" };
		}
	}
	// A third-party app's token renews its delegated key. The database checks expiry too, after reuse:
	// an expired token that was already rotated is still a replay, and must end its live successor.
	if (data.key_id) return rotateDelegatedRefreshToken(tokenHash);
	if (data.expires_at && Date.parse(String(data.expires_at)) <= Date.now()) {
		return { ok: false, reason: "invalid_grant" };
	}
	if (data.revoked_at) {
		const replay = await supabase.rpc("rotate_oauth_refresh_token", {
			p_current_token_hash: tokenHash,
			p_next_token_hash: tokenHash,
			p_next_expires_at: new Date().toISOString(),
			p_scopes: [],
		});
		if (replay.error) throw new Error(replay.error.message || "Failed to revoke replayed OAuth token family");
		return { ok: false, reason: "invalid_grant" };
	}
	const authorization = await supabase
		.from("oauth_authorizations")
		.select("scopes, revoked_at")
		.eq("user_id", data.user_id)
		.eq("workspace_id", data.workspace_id)
		.eq("client_id", clientId)
		.maybeSingle();
	if (authorization.error || !authorization.data || authorization.data.revoked_at !== null) {
		return { ok: false, reason: "invalid_grant" };
	}
	const membership = await supabase
		.from("workspace_members")
		.select("workspace_id")
		.eq("user_id", data.user_id)
		.eq("workspace_id", data.workspace_id)
		.maybeSingle();
	if (membership.error || !membership.data) {
		return { ok: false, reason: "invalid_grant" };
	}
	// The new pair is bound to no resource, so a dynamic client whose authorization holds MCP
	// management scopes fails closed (checked on the authorization, as before narrowing).
	// The pair itself takes the authorization's scopes narrowed to the refreshed token's,
	// so a later consent never widens an existing session.
	const authorizationScopes = Array.isArray(authorization.data.scopes) ? authorization.data.scopes.map(String) : [];
	if (violatesMcpManagementBinding(client.registration_source, null, authorizationScopes)) {
		return { ok: false, reason: "invalid_grant" };
	}
	const scopes = refreshedScopes(authorization.data.scopes, data.scopes);
	// Nothing left in common: refuse instead of storing an empty scope list.
	if (scopes.length === 0) return { ok: false, reason: "invalid_grant" };
	const material = await createTokenPairMaterial({
		userId: String(data.user_id),
		workspaceId: String(data.workspace_id),
		clientId,
		scopes,
	});
	const rotation = await supabase.rpc("rotate_oauth_refresh_token", {
		p_current_token_hash: tokenHash,
		p_next_token_hash: material.refreshHash,
		p_next_expires_at: material.refreshExpiresAt,
		p_scopes: scopes,
	});
	if (rotation.error || rotation.data !== "rotated") {
		return { ok: false, reason: "invalid_grant" };
	}

	return {
		ok: true,
		tokens: material.response,
	};
}

export async function ensureGrants(args: {
	userId: string;
	workspaceIds: string[];
	clientId: string;
	scopes: string[];
}) {
	const workspaceIds = Array.from(
		new Set(
			args.workspaceIds
				.map((workspaceId) => String(workspaceId ?? "").trim())
				.filter(Boolean),
		),
	);
	for (const workspaceId of workspaceIds) {
		await ensureGrant({
			userId: args.userId,
			workspaceId,
			clientId: args.clientId,
			scopes: args.scopes,
		});
	}
}

// Revoked, compromised and deleted keys can't be turned back on; any other state can.
const FINAL_KEY_STATUSES = ["revoked", "compromised", "deleted"];

/**
 * RFC 7009 revocation. Throws when storage fails, so the caller can report it instead of claiming success.
 */
export async function revokeToken(token: string) {
	const tokenHashes = await hashOAuthSecretCandidates(token);
	const supabase = getSupabaseAdmin();
	// One transaction: the token's family and, for a third-party app's token, its delegated key and every
	// refresh token bound to it. It matches a token already rotated, so a logout that races a refresh
	// still ends the token that refresh issued.
	const { data: revoked, error: revokeError } = await supabase.rpc("revoke_oauth_refresh_token_grant", {
		p_token_hashes: tokenHashes,
	});
	if (revokeError) throw new Error(revokeError.message || "Failed to revoke the OAuth refresh token");
	if (revoked === "revoked") return;

	// Third-party authorization-code grants return an opaque delegated Gateway
	// key as their OAuth access token. RFC 7009 revocation must invalidate that
	// credential too, while proving possession of its secret before changing it.
	const delegatedKey = /^phaseo_v1_sk_([A-Za-z0-9]{12})_([A-Za-z0-9]{40})$/.exec(token);
	if (!delegatedKey) return;
	const [, kid, secret] = delegatedKey;
	const { data: keyRow, error } = await supabase
		.from("keys")
		.select("id, hash, key_kind, status")
		.eq("kid", kid)
		.maybeSingle();
	if (error) throw new Error(error.message || "Failed to load the delegated key to revoke");
	if (!keyRow || keyRow.key_kind !== "oauth_delegated" || FINAL_KEY_STATUSES.includes(String(keyRow.status))) return;

	const candidates = resolveKeyPepperCandidates(getBindings());
	const hashes = await Promise.all(candidates.map((candidate) => hmacSecret(secret, candidate.value)));
	if (!hashes.some((candidate) => timingSafeEqual(candidate, String(keyRow.hash ?? "")))) return;

	// A paused key is revoked too, so turning it back on can't bring back the app's access.
	const { error: updateError } = await supabase
		.from("keys")
		.update({ status: "revoked", revoked_reason: "oauth_token_revoked" })
		.eq("id", keyRow.id)
		.eq("hash", String(keyRow.hash))
		.eq("key_kind", "oauth_delegated")
		.not("status", "in", `(${FINAL_KEY_STATUSES.join(",")})`);
	if (updateError) throw new Error(updateError.message || "Failed to revoke the delegated key");
}

export const DESKTOP_KEY_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * Keeps the desktop app's delegated key alive while it's used, so a sign-in lasts like the CLI's renewing session
 * without minting (and announcing to the workspace's owners) a new key each time. An expired or revoked key isn't
 * brought back; the caller has already checked the key's authorization and membership.
 */
export async function renewDesktopKey(keyId: string): Promise<{ expiresAt: string } | null> {
	const now = new Date();
	const expiresAt = new Date(now.getTime() + DESKTOP_KEY_TTL_SECONDS * 1000).toISOString();
	const { data, error } = await getSupabaseAdmin()
		.from("keys")
		.update({ expires_at: expiresAt })
		.eq("id", keyId)
		.eq("key_kind", "oauth_delegated")
		.eq("oauth_client_id", DESKTOP_CLIENT_ID)
		.eq("status", "active")
		.gt("expires_at", now.toISOString())
		.select("expires_at")
		.maybeSingle();
	if (error) throw new Error(error.message || "Failed to renew the desktop key");
	return data?.expires_at ? { expiresAt: String(data.expires_at) } : null;
}

export const DESKTOP_KEY_SCOPES = [GATEWAY_ACCESS_SCOPE, "models:read"] as const;

/**
 * The workspace a desktop sign-in's key belongs to: the one asked for, else the person's default, else the first they
 * joined. Membership of the one asked for is checked when the key is issued.
 */
export async function desktopKeyWorkspace(userId: string, requested?: string | null): Promise<string | null> {
	if (requested) return requested;
	const supabase = getSupabaseAdmin();
	const [user, membership] = await Promise.all([
		supabase.from("users").select("default_workspace_id").eq("user_id", userId).maybeSingle(),
		supabase.from("workspace_members").select("workspace_id").eq("user_id", userId).order("joined_at", { ascending: true }).limit(1).maybeSingle(),
	]);
	if (user.error || membership.error) throw new Error(user.error?.message || membership.error?.message || "Failed to load the person's workspaces");
	const fallback = membership.data?.workspace_id ? String(membership.data.workspace_id) : null;
	const preferred = user.data?.default_workspace_id ? String(user.data.default_workspace_id) : null;
	if (!preferred) return fallback;
	const { data, error } = await supabase.from("workspace_members").select("workspace_id").eq("user_id", userId).eq("workspace_id", preferred).maybeSingle();
	if (error) throw new Error(error.message || "Failed to load the person's workspaces");
	return data ? preferred : fallback;
}

/**
 * The desktop app's key for model calls, issued against the person's own Phaseo login rather than an OAuth code: the
 * app is Phaseo's, so it signs in like the website and gets no consent screen. It's the same delegated key an OAuth
 * sign-in gave it (renewable, revocable, listed under Connected apps), and owners hear about it like any new key.
 * Earlier desktop keys stay, one per signed-in computer; keys_oauth_delegated_active_idx doesn't count them.
 * Null when the person isn't a member of the workspace.
 */
export async function issueDesktopSessionKey(args: { userId: string; workspaceId: string }) {
	const pepper = resolveActiveKeyPepper(getBindings());
	if (!pepper) throw new Error("KEY_PEPPER_ACTIVE is not configured");
	const generated = generateGatewayKey();
	const { data, error } = await getSupabaseAdmin().rpc("issue_desktop_session_key", {
		p_user_id: args.userId,
		p_workspace_id: args.workspaceId,
		p_key_hash: await hmacSecret(generated.secret, pepper),
		p_key_kid: generated.kid,
		p_key_prefix: generated.prefix,
		p_key_name: "Phaseo desktop",
		p_resource: getGatewayOAuthResource(),
		p_ttl_seconds: DESKTOP_KEY_TTL_SECONDS,
	});
	if (error) throw new Error(error.message || "Failed to issue the desktop key");
	if (typeof data !== "string" || !data) return null;
	await recordOAuthKeyIssued({ kid: generated.kid, workspaceId: args.workspaceId, userId: args.userId, clientId: DESKTOP_CLIENT_ID, clientName: "Phaseo desktop" });
	return { key: generated.plaintext, expiresAt: new Date(data).toISOString(), scopes: [...DESKTOP_KEY_SCOPES] };
}

export function makeDeviceCodeExpiry(): string {
	return new Date(Date.now() + DEVICE_CODE_TTL_SECONDS * 1000).toISOString();
}

export function makeAuthCodeExpiry(): string {
	return new Date(Date.now() + AUTH_CODE_TTL_SECONDS * 1000).toISOString();
}

export function defaultDeviceIntervalSeconds(): number {
	return DEFAULT_DEVICE_INTERVAL_SECONDS;
}

export function deviceExpiresInSeconds(): number {
	return DEVICE_CODE_TTL_SECONDS;
}

export function createOpaqueCode(): string {
	return randomBase64Url(32);
}

export function isValidPkceChallenge(value: string): boolean {
	return /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function isValidPkceVerifier(value: string): boolean {
	return /^[A-Za-z0-9._~-]{43,128}$/.test(value);
}

export async function verifyPkce(args: { codeVerifier: string; codeChallenge: string; method: string }) {
	if (
		args.method !== "S256" ||
		!isValidPkceVerifier(args.codeVerifier) ||
		!isValidPkceChallenge(args.codeChallenge)
	) return false;
	const expected = await sha256Base64Url(args.codeVerifier);
	return expected === args.codeChallenge;
}

export function bearerToken(req: Request): string | null {
	const header = req.headers.get("authorization") ?? "";
	if (!header.toLowerCase().startsWith("bearer ")) return null;
	return header.slice(7).trim() || null;
}

export function claimsScopes(claims: JWTClaims): string[] {
	return normalizeScopes(claims.scope ?? "");
}

export function hasScope(claims: JWTClaims, scope: string): boolean {
	return claimsScopes(claims).includes(scope);
}

export function verificationUriFor(userCode?: string): string {
	const base = `${getWebBaseUrl()}/activate`;
	if (!userCode) return base;
	const url = new URL(base);
	url.searchParams.set("user_code", userCode);
	return url.toString();
}

export function authorizationConsentUrl(params: URLSearchParams): string {
	const url = new URL(`${getWebBaseUrl()}/oauth/consent`);
	params.forEach((value, key) => url.searchParams.set(key, value));
	url.searchParams.set("phaseo_oauth", "1");
	return url.toString();
}

export function decodeBase64UrlJson<T>(value: string): T {
	return JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(value))) as T;
}
