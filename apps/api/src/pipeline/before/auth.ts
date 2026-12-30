import { databaseUnavailable } from "./databaseAvailability";
import { recordAdmission } from "../telemetry/request-receipt";
import { getBindings, getSupabaseAdmin, dispatchBackground, configureRuntime, clearRuntime, ensureRuntimeForBackground, getCache } from "@/runtime/env";
import { keyVersionToken } from "@/core/kv";
import { getWorkspacePolicyVersionToken } from "@/pipeline/before/workspacePolicy";
import { readLocationCache, writeLocationCache } from "@core/tiered-cache";
import { shouldRecordLastUsed } from "@/core/last-used-throttle";
import {
	resolveActiveKeyPepper,
	resolveKeyPepperCandidates,
	type KeyPepperCandidate,
} from "@/lib/security/keyPepper";
import { GATEWAY_ACCESS_SCOPE, parseStoredScopeList } from "@/lib/authz/capabilities";
import { isKeyIpAllowed } from "@/lib/security/keyIpAllowlist";
import {
	authenticateWorkloadIdentity,
	isWorkloadIdentityAuthEnabled,
	isWorkloadIdentityToken,
} from "./workload-identity-auth";

const enc = new TextEncoder();
// Ignore cache entries created before IP policies were included in key rows.
const KEY_CACHE_PREFIX = "gateway:key:ip-policy-v1";
// A cached row is refreshed by key and workspace version bumps, which every write to a
// key now triggers (control routes, plus the database trigger on keys). Expiry and the
// rotated-key grace are checked against the clock on each request, so the row can live
// for a day: the lifetime only matters for a change that somehow signals nothing.
const KEY_CACHE_TTL_SECONDS = 86_400;
// Key mutations advance the version token. These short isolate-local windows
// remove repeated KV reads while bounding revocation propagation.
// Capped by the shared copy's absolute expiry (see shared-version-cache).
const KEY_VERSION_L1_TTL_MS = 30_000;
const KEY_LOOKUP_L1_TTL_MS = 30_000;
const KEY_LOOKUP_L1_MAX_ENTRIES = 2_000;
const hmacKeys = new Map<string, CryptoKey>();
/* -------------------- Web Crypto HMAC helpers -------------------- */

/**
 * Compute HMAC-SHA256 of `message` using a raw key (as bytes).
 * Returns the result as a lowercase hex string.
 *
 * Why:
 * - We need to validate API keys without storing secrets in plaintext.
 * - HMAC + pepper lets us safely verify user-provided secrets.
 */
async function hmacHexWithKeyBytes(message: string, keyBytes: Uint8Array): Promise<string> {
    // Ensure we have a real ArrayBuffer (avoid SharedArrayBuffer quirks).
    const raw = new Uint8Array(keyBytes.byteLength);
    raw.set(keyBytes);

    // Import the raw bytes into a WebCrypto HMAC key.
    const cacheKey = Array.from(raw, byte => byte.toString(16).padStart(2, "0")).join("");
    let cryptoKey = hmacKeys.get(cacheKey);
    if (!cryptoKey) {
        cryptoKey = await crypto.subtle.importKey(
        "raw",
        raw.buffer,                         // must be an ArrayBuffer
        { name: "HMAC", hash: "SHA-256" }, // HMAC-SHA256
        false,                              // not extractable
        ["sign"]                            // only used for signing
        );
        // Cache completed immutable CryptoKeys only, never cross-request I/O.
        // The exact bytes key the entry, so rotation cannot reuse an old pepper.
        if (hmacKeys.size >= 4) hmacKeys.delete(hmacKeys.keys().next().value!);
        hmacKeys.set(cacheKey, cryptoKey);
    }

    // Compute the MAC (message authentication code).
    const mac = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(message));

    // Convert binary result into hex string.
    const u8 = new Uint8Array(mac);
    let hex = "";
    for (let i = 0; i < u8.length; i++) hex += u8[i].toString(16).padStart(2, "0");
    return hex;
}

/**
 * Convenience wrapper: compute HMAC using a UTF-8 string key.
 * This is the "Node-compatible" mode (mirrors createHmac).
 */
function hmacUtf8(message: string, pepperUtf8: string) {
    return hmacHexWithKeyBytes(message, enc.encode(pepperUtf8));
}

// Optional decoders: allow peppers stored as hex or base64url.
// Not used by default (UTF-8 pepper is the standard path).
function decodeHex(s: string): Uint8Array | null {
    if (!/^[0-9a-fA-F]+$/.test(s) || s.length % 2 !== 0) return null;
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    return out;
}
function decodeBase64Url(s: string): Uint8Array | null {
    try {
        const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    } catch { return null; }
}

async function secretMatchesStoredHash(secret: string, storedHash: string, pepper: string): Promise<boolean> {
    const digestUtf8 = await hmacUtf8(secret, pepper);
    if (ctEqualHex(digestUtf8, storedHash)) {
        return true;
    }

    const hex = decodeHex(pepper);
    if (hex) {
        const digestHex = await hmacHexWithKeyBytes(secret, hex);
        if (ctEqualHex(digestHex, storedHash)) {
            return true;
        }
    }

    const b64 = decodeBase64Url(pepper);
    if (b64) {
        const digestB64 = await hmacHexWithKeyBytes(secret, b64);
        if (ctEqualHex(digestB64, storedHash)) {
            return true;
        }
    }

    return false;
}

/**
 * Constant-time comparison of two hex strings.
 * Prevents timing attacks that could leak partial info.
 */
function ctEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

function timingSafeEqualText(a: string, b: string): boolean {
    const len = Math.max(a.length, b.length);
    let diff = a.length === b.length ? 0 : 1;
    for (let i = 0; i < len; i++) {
        const ca = i < a.length ? a.charCodeAt(i) : 0;
        const cb = i < b.length ? b.charCodeAt(i) : 0;
        diff |= ca ^ cb;
    }
    return diff === 0;
}

function isInternalRequestAuthorized(req: Request, bindings: ReturnType<typeof getBindings>): boolean {
    const configuredToken = String(bindings.GATEWAY_INTERNAL_TEST_TOKEN ?? "").trim();
    // Require high entropy to avoid accidental weak config.
    if (!configuredToken || configuredToken.length < 128) return false;
    const providedToken = String(
        req.headers.get("x-phaseo-internal-token") ??
        req.headers.get("x-aistats-internal-token") ??
        req.headers.get("x-ai-stats-internal-token") ??
        req.headers.get("x-internal-token") ??
        ""
    ).trim();
    if (!providedToken) return false;
    return timingSafeEqualText(providedToken, configuredToken);
}

// Resource-bound keys remain unusable directly at the Gateway. The MCP resource
// server may forward an explicitly consented key only for text comparison runs.
function isMcpInferenceRequestAuthorized(
    req: Request,
    resource: string,
    scopes: string[],
    bindings: ReturnType<typeof getBindings>,
): boolean {
    if (
        req.method !== "POST" ||
        new URL(req.url).pathname !== "/v1/chat/completions" ||
        !scopes.includes(GATEWAY_ACCESS_SCOPE)
    ) return false;
    const configured = String(bindings.PHASEO_MCP_RESOURCE_SERVER_SECRET ?? "").trim();
    const provided = req.headers.get("x-phaseo-mcp-secret") ?? "";
    return configured.length >= 64 && provided.length <= 512 &&
        req.headers.get("x-phaseo-mcp-resource") === resource &&
        timingSafeEqualText(provided, configured);
}

/* -------------------- token parsing -------------------- */

/**
 * Parse an API key string in format:
 *   phaseo_v1_sk_<kid>_<secret>
 *   phaseo_v1_mk_<kid>_<secret>
 *   aistats_v1_sk_<kid>_<secret> (accepted until 2027-01-01T00:00:00Z)
 *
 * - phaseo/aistats = project namespace
 * - v1      = version
 * - sk/mk   = inference or management key indicator
 * - kid     = key ID (public reference)
 * - secret  = user-held secret part
 */
const LEGACY_AISTATS_KEY_CUTOFF_MS = Date.UTC(2027, 0, 1);

function parseV2(token: string) {
    const parts = token.split("_");
    if (parts.length < 5) return null;

    const [namespace, v, kTag, kid, ...rest] = parts;
    if (namespace !== "phaseo" && namespace !== "aistats") return null;
    if (v !== "v1" || (kTag !== "sk" && kTag !== "mk")) return null;

    const secret = rest.join("_"); // allow underscores inside secret
    if (!kid || !secret) return null;

    return {
        kid,
        namespace,
        secret,
        keyType: kTag === "mk" ? "management" as const : "inference" as const,
    };
}

function isLegacyKeyNamespaceRetired(namespace: string, nowMs = Date.now()): boolean {
    return namespace === "aistats" && nowMs >= LEGACY_AISTATS_KEY_CUTOFF_MS;
}

/* -------------------- main -------------------- */

/** `message` is an optional caller-facing explanation returned with the reason. */
export type AuthFailure = { ok: false; reason: string; message?: string };
export type AuthSuccess = {
    ok: true;
    workspaceId: string;
    apiKeyId: string;
    apiKeyRef: string;
    apiKeyKid: string;
    userId?: string | null;
    internal?: boolean;
    authMethod?: "api_key" | "oauth";
    oauthClientId?: string | null;
    /** True for an OAuth access token (a sign-in). Its apiKeyId is the client id, not a key; an OAuth-delegated key is false. */
    oauthAccessToken?: boolean;
    oauthScopes?: string[];
    oauthResource?: string | null;
    scopes?: string[];
};

type AuthenticateOptions = {
    useKvCache?: boolean;
    allowResourceBoundOAuthKey?: boolean;
    allowOAuthJwt?: boolean;
};

type PreparedAuthentication = {
    result?: AuthSuccess | AuthFailure;
    usageTasks: Array<() => Promise<unknown>>;
    preparing: boolean;
    recorded: boolean;
};
const preparedAuthentications = new WeakMap<Request, PreparedAuthentication>();

/** Authenticate for admission, deferring database usage writes to the admitted handler. */
export async function prepareAuthentication(req: Request): Promise<AuthSuccess | AuthFailure> {
    const prepared: PreparedAuthentication = { usageTasks: [], preparing: true, recorded: false };
    preparedAuthentications.set(req, prepared);
    try {
        prepared.result = await authenticate(req);
        return prepared.result;
    } finally {
        prepared.preparing = false;
    }
}

/** Only copy within one HTTP request, after preserving its authorization header. */
export function inheritPreparedAuthentication(source: Request, target: Request): void {
    if (source.url !== target.url || source.method !== target.method ||
        source.headers.get("authorization") !== target.headers.get("authorization")) return;
    const prepared = preparedAuthentications.get(source);
    if (prepared) preparedAuthentications.set(target, prepared);
}

function dispatchAuthenticationUsage(req: Request, task: () => Promise<unknown>): void {
    const prepared = preparedAuthentications.get(req);
    if (prepared?.preparing) prepared.usageTasks.push(task);
    else dispatchBackground(task());
}

// Keep authentication rows and their KV copies free of unrelated settings.
const INFERENCE_AUTH_COLUMNS = "id,workspace_id,status,hash,expires_at,soft_blocked,scopes,created_by,key_kind,oauth_client_id,oauth_user_id,oauth_scopes,oauth_resource,ip_allowlist";

type KeyRow = {
    ip_allowlist?: unknown;
    id: string;
    workspace_id: string;
    status: string;
    hash: string;
    expires_at?: string | null;
    soft_blocked?: boolean | null;
    scopes?: unknown;
	created_by?: string | null;
	key_kind?: string | null;
	oauth_client_id?: string | null;
	oauth_user_id?: string | null;
	oauth_scopes?: unknown;
	oauth_resource?: string | null;
};

type CachedKeyRow = KeyRow & { workspace_cache_version?: string };
type CachedKeyLookup = KeyRow | "missing" | null;
type KeyLookupL1Value = CachedKeyRow | "missing";
type KeyLookupL1Entry = {
    value: KeyLookupL1Value;
    expiresAt: number;
};
const keyLookupL1Cache = new Map<string, KeyLookupL1Entry>();

export function __resetAuthCachesForTests(): void {
	keyLookupL1Cache.clear();
	keyWorkspaceL1.clear();
}

function keyLookupL1Key(kid: string, versionToken: string): string {
    return `${kid}:${versionToken}`;
}

function readKeyLookupL1(kid: string, versionToken: string): KeyLookupL1Value | null {
    const key = keyLookupL1Key(kid, versionToken);
    const entry = keyLookupL1Cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
        keyLookupL1Cache.delete(key);
        return null;
    }
    return entry.value;
}

function pruneKeyLookupL1(nowMs: number): void {
    for (const [key, entry] of keyLookupL1Cache.entries()) {
        if (entry.expiresAt <= nowMs) {
            keyLookupL1Cache.delete(key);
        }
    }
    while (keyLookupL1Cache.size >= KEY_LOOKUP_L1_MAX_ENTRIES) {
        const oldest = keyLookupL1Cache.keys().next().value;
        if (!oldest) break;
        keyLookupL1Cache.delete(oldest);
    }
}

function writeKeyLookupL1(kid: string, versionToken: string, value: KeyLookupL1Value): void {
    const now = Date.now();
    pruneKeyLookupL1(now);
    keyLookupL1Cache.set(keyLookupL1Key(kid, versionToken), {
        value,
        expiresAt: now + KEY_LOOKUP_L1_TTL_MS,
    });
}

function isValidKidFormat(kid: string): boolean {
    // Generated keys are base62 (12 chars); allow a wider safe range for compatibility.
    return /^[A-Za-z0-9]{6,64}$/.test(kid);
}

function isExpiredKey(expiresAt?: string | null): boolean {
    if (!expiresAt) return false;
    const ts = Date.parse(expiresAt);
    if (!Number.isFinite(ts)) return false;
    return ts <= Date.now();
}

function readBearerToken(req: Request): string | null {
    const authorizationHeader = req.headers.get("authorization") ?? undefined;
    if (!authorizationHeader?.startsWith("Bearer ")) {
        return null;
    }
    const token = authorizationHeader.slice(7).trim();
    return token.length > 0 ? token : null;
}

async function findMatchingPepperCandidate(args: {
    secret: string;
    storedHash: string;
    pepperCandidates: KeyPepperCandidate[];
}): Promise<KeyPepperCandidate | null> {
    for (const candidate of args.pepperCandidates) {
        if (await secretMatchesStoredHash(args.secret, args.storedHash, candidate.value)) {
            return candidate;
        }
    }
    return null;
}

/**
 * A cached row is only used while its workspace cache version is unchanged, so a
 * workspace bump (control routes, or the publication drain fed by the trigger on
 * `keys`) also refreshes key lookups, whichever path changed the row.
 */
async function workspaceVersionMatches(row: CachedKeyRow, early: EarlyWorkspaceVersion): Promise<boolean> {
    if (!row.workspace_cache_version) return false;
    const workspaceId = String(row.workspace_id);
    const started = await early;
    const current = started && started.workspaceId === workspaceId
        ? started.version
        : await getWorkspacePolicyVersionToken(workspaceId);
    return current !== null && current === row.workspace_cache_version;
}

type EarlyWorkspaceVersion = Promise<{ workspaceId: string; version: string | null } | null>;

/** A key never moves between workspaces, so this location may remember which one it belongs to. */
function keyWorkspaceKey(kid: string): string {
    return `gateway:key-workspace:v1:${kid}`;
}

/**
 * Starts the workspace version read alongside the key version read when this location
 * already knows the key's workspace, instead of after the cached row names it.
 */
function startWorkspaceVersionRead(kid: string): EarlyWorkspaceVersion {
    // Isolate memory first, so warm requests skip the location read.
    const known = keyWorkspaceL1.get(kid);
    const workspaceId = known ? Promise.resolve(known) : readLocationCache(keyWorkspaceKey(kid));
    return workspaceId
        .then(async (id) => (id ? { workspaceId: id, version: await getWorkspacePolicyVersionToken(id) } : null))
        .catch(() => null);
}

const keyWorkspaceL1 = new Map<string, string>();

function rememberKeyWorkspace(kid: string, workspaceId: string, location = true): void {
    keyWorkspaceL1.delete(kid);
    keyWorkspaceL1.set(kid, workspaceId);
    while (keyWorkspaceL1.size > KEY_LOOKUP_L1_MAX_ENTRIES) {
        const oldest = keyWorkspaceL1.keys().next().value;
        if (oldest === undefined) break;
        keyWorkspaceL1.delete(oldest);
    }
    if (location) writeLocationCache(keyWorkspaceKey(kid), workspaceId, KEY_CACHE_TTL_SECONDS).catch(() => undefined);
}

function withoutCacheFields(row: CachedKeyRow): KeyRow {
    const { workspace_cache_version: _version, ...keyRow } = row;
    return keyRow as KeyRow;
}

/**
 * Returns the key version read for this lookup with the cached row. Rows fetched
 * later in the request must be cached under this version, not a newer one: a
 * version read after the fetch could already include a change the row predates.
 */
async function getCachedKey(kid: string): Promise<{ versionToken: string | null; value: CachedKeyLookup }> {
    let versionToken: string | null = null;
    try {
        const earlyWorkspaceVersion = startWorkspaceVersionRead(kid);
        versionToken = await keyVersionToken("kid", kid, {
            useL1Cache: true,
            l1TtlMs: KEY_VERSION_L1_TTL_MS,
        });
        // An unknown version means any cached row may predate a revocation.
        if (!versionToken) return { versionToken: null, value: null };
        const l1 = readKeyLookupL1(kid, versionToken);
        if (l1 === "missing") return { versionToken, value: "missing" };
        if (l1 !== null) {
            return { versionToken, value: (await workspaceVersionMatches(l1, earlyWorkspaceVersion)) ? withoutCacheFields(l1) : null };
        }
        const kvKey = keyCacheKvKey(kid, versionToken);
        // This location's Workers Cache first (~1-5 ms). KV only keeps a value at the edge for
        // 60 s, so after a quiet minute its read goes to central storage, about as slow as the
        // database lookup it replaces (162-181 ms measured on 2026-11-04).
        const local = await readLocationCache(kvKey);
        const cached: unknown = local ? JSON.parse(local) : await getCache().get(kvKey, "json");
        if (!cached || typeof cached !== "object") return { versionToken, value: null };
        if (!local) writeLocationCache(kvKey, JSON.stringify(cached), KEY_CACHE_TTL_SECONDS);
        const marker = cached as { missing?: unknown };
        if (marker.missing === true) {
            writeKeyLookupL1(kid, versionToken, "missing");
            return { versionToken, value: "missing" };
        }
        const row = cached as Partial<CachedKeyRow>;
        if (!row.id || !row.workspace_id || !row.status || !row.hash) return { versionToken, value: null };
        const value = row as CachedKeyRow;
        if (!(await workspaceVersionMatches(value, earlyWorkspaceVersion))) return { versionToken, value: null };
        rememberKeyWorkspace(kid, String(value.workspace_id), !local);
        writeKeyLookupL1(kid, versionToken, value);
        return { versionToken, value: withoutCacheFields(value) };
    } catch {
        // Fail open to DB lookup when KV is unavailable.
        return { versionToken, value: null };
    }
}

/**
 * The key name embeds the key version, and entries carry the workspace version they were
 * read under, so neither KV nor a location copy can outlive a change. Rows hold the
 * peppered HMAC of the secret, never the secret: the same data KV already holds, here on
 * the gateway's internal cache hostname.
 */
function keyCacheKvKey(kid: string, versionToken: string): string {
    return `${KEY_CACHE_PREFIX}:${kid}:${versionToken}`;
}

function cacheKey(kid: string, row: KeyRow, versionToken: string | null): void {
    if (!versionToken) return;
    // This request already has the authoritative row, so authentication never
    // waits for the workspace version read, the re-read or the KV write. The
    // runtime is held until the write finishes, which can be after the response.
    let release: () => void;
    try {
        release = ensureRuntimeForBackground();
    } catch {
        return;
    }
    dispatchBackground((async () => {
        try {
            // The workspace is only known once the row is fetched, so read its version
            // now and cache a row read AFTER it. Any change that version reflects was
            // written before its bump, so the re-read includes it; a later change bumps
            // past it. Tagging the request's earlier row instead could pair a pre-change
            // row with a post-change version and keep it for the whole cache lifetime.
            const workspaceVersion = await getWorkspacePolicyVersionToken(String(row.workspace_id));
            if (!workspaceVersion) return;
            const { data, error } = await getSupabaseAdmin()
                .from("keys")
                .select(INFERENCE_AUTH_COLUMNS)
                .eq("kid", kid)
                .maybeSingle();
            const current = data as KeyRow | null;
            if (error || !current || String(current.workspace_id) !== String(row.workspace_id)) return;
            const entry: CachedKeyRow = { ...current, workspace_cache_version: workspaceVersion };
            writeKeyLookupL1(kid, versionToken, entry);
            const kvKey = keyCacheKvKey(kid, versionToken);
            const raw = JSON.stringify(entry);
            writeLocationCache(kvKey, raw, KEY_CACHE_TTL_SECONDS);
            rememberKeyWorkspace(kid, String(current.workspace_id));
            await getCache().put(kvKey, raw, { expirationTtl: KEY_CACHE_TTL_SECONDS });
        } catch {
            // Ignore KV write failures.
        } finally {
            release();
        }
    })());
}

/**
 * Authenticate an incoming request using an Authorization: Bearer header.
 *
 * Supports both:
 * - API Keys: phaseo_v1_sk_{kid}_{secret}, or aistats_v1_sk_{kid}_{secret}
 *   until 2027-01-01T00:00:00Z (HMAC validation)
 * - OAuth JWT: Bearer {jwt_token} (JWT signature validation)
 *
 * Steps:
 *  1. Parse and validate the token format.
 *  2a. If JWT: Validate signature, claims, and check revocation
 *  2b. If API Key: Look up key metadata (id, workspace_id, status, stored hash) in Supabase.
 *  3. Compute HMAC(secret + pepper) and compare against stored hash (API key only).
 *  4. On success, update last_used_at and return team + key reference.
 *
 * @param authorizationHeader - Raw "Authorization" header string
 */
export async function authenticate(req: Request, options: AuthenticateOptions = {}): Promise<AuthSuccess | AuthFailure> {
    const prepared = preparedAuthentications.get(req);
    // Explicit authentication options still get their original independent checks.
    if (prepared?.result && !Object.values(options).some(value => value !== undefined)) {
        if (prepared.result.ok && !prepared.recorded) {
            prepared.recorded = true;
            for (const task of prepared.usageTasks) dispatchBackground(task());
            prepared.usageTasks = [];
        }
        return prepared.result;
    }
    if (prepared?.result) {
        prepared.result = undefined;
        prepared.usageTasks = [];
    }
    // 1. Ensure proper "Bearer ..." format.
    const token = readBearerToken(req);
    if (!token) {
        return { ok: false, reason: "missing_or_invalid_authorization_header" };
    }

    // 2. Route to OAuth or API key authentication
    // OAuth inference access uses the opaque delegated key returned by the
    // authorization-code flow. Session JWTs are control-plane credentials and
    // do not identify a concrete gateway key for key-scoped policy/billing.
    if (isJWTFormat(token)) {
        if (!isGatewayOAuthJwt(token)) {
            const bindings = getBindings();
            if (isWorkloadIdentityAuthEnabled(bindings) && isWorkloadIdentityToken(token)) {
                const workload = await authenticateWorkloadIdentity(req, token, { kv: getCache() });
                const usageTask = workload.usageTask;
                if (workload.result.ok && usageTask) dispatchAuthenticationUsage(req, async () => {
                    configureRuntime(bindings);
                    try {
                        await usageTask();
                    } finally {
                        clearRuntime();
                    }
                });
                return workload.result;
            }
            return { ok: false, reason: "invalid_key_format" };
        }
        if (options.allowOAuthJwt) {
            return authenticateOAuth(req, token, options);
        }
        return { ok: false, reason: "oauth_delegated_key_required" };
    }

    const bindings = getBindings();
    const useKvCache = options.useKvCache ?? true;

    // 2. Parse structured token.
    const parsed = parseV2(token);
    if (!parsed) return { ok: false, reason: "invalid_key_format" };
    if (isLegacyKeyNamespaceRetired(parsed.namespace)) {
        return { ok: false, reason: "legacy_key_prefix_retired" };
    }
    if (parsed.keyType === "management") {
        return { ok: false, reason: "management_key_not_valid_for_gateway" };
    }
    if (!isValidKidFormat(parsed.kid)) return { ok: false, reason: "invalid_key_format" };

    // 3. Look up key in Supabase.
    const supabase = getSupabaseAdmin();
    let keyRow: KeyRow | null = null;
    let keyRowSource: "cache" | "db" | null = null;

    const fetchFreshKeyRow = async (): Promise<KeyRow | "db_error" | "db_unavailable" | null> => {
        const start = performance.now();
        const response = await supabase
            .from("keys")
            .select(INFERENCE_AUTH_COLUMNS)
            .eq("kid", parsed.kid)
            .maybeSingle();
        recordAdmission(req, "auth_db", performance.now() - start);
        if (databaseUnavailable(response)) return "db_unavailable";
        const { data, error } = response;
        if (error) return "db_error";
        if (!data) return null;
        return data as KeyRow;
    };

    let keyCacheVersion: string | null = null;
    if (useKvCache) {
        const start = performance.now();
        const cachedLookup = await getCachedKey(parsed.kid);
        recordAdmission(req, "auth_lookup", performance.now() - start);
        keyCacheVersion = cachedLookup.versionToken;
        if (cachedLookup.value && cachedLookup.value !== "missing") {
            keyRow = cachedLookup.value;
            keyRowSource = "cache";
        }
    }

    if (!keyRow) {
        const freshKeyRow = await fetchFreshKeyRow();
        if (typeof freshKeyRow === "string") return { ok: false, reason: freshKeyRow };
        if (!freshKeyRow) {
            // Do not negative-cache misses in KV to avoid write amplification
            // from high-cardinality invalid key traffic.
            return { ok: false, reason: "key_not_found_or_revoked" };
        }
        keyRow = freshKeyRow;
        keyRowSource = "db";
        if (useKvCache) {
            cacheKey(parsed.kid, keyRow, keyCacheVersion);
        }
    }

    // If cache contains stale status/expiry, re-check from source-of-truth once.
    if (keyRowSource === "cache" && (keyRow.status !== "active" || isExpiredKey(keyRow.expires_at))) {
        const freshKeyRow = await fetchFreshKeyRow();
        if (typeof freshKeyRow === "string") return { ok: false, reason: freshKeyRow };
        if (!freshKeyRow) return { ok: false, reason: "key_not_found_or_revoked" };
        keyRow = freshKeyRow;
        keyRowSource = "db";
        if (useKvCache) {
            cacheKey(parsed.kid, keyRow, keyCacheVersion);
        }
    }

    if (!keyRow || keyRow.status !== "active") {
        return { ok: false, reason: "key_not_found_or_revoked" };
    }
    // Workload identity keys have no usable secret; only their OIDC tokens authenticate.
    if (String(keyRow.key_kind ?? "standard") === "workload_identity") {
        return { ok: false, reason: "key_not_found_or_revoked" };
    }
    if (isExpiredKey(keyRow.expires_at)) {
        return { ok: false, reason: "key_expired" };
    }

    let stored = String(keyRow.hash).toLowerCase().trim();
    const activePepper = resolveActiveKeyPepper(bindings);
    const pepperCandidates = resolveKeyPepperCandidates(bindings);
    if (!activePepper || pepperCandidates.length === 0) {
        return { ok: false, reason: "server_misconfig_missing_pepper" };
    }

    let matchedPepper: KeyPepperCandidate | null = await findMatchingPepperCandidate({
        secret: parsed.secret,
        storedHash: stored,
        pepperCandidates,
    });

    // If hash compare failed against cached row, refresh from DB once and retry.
    if (!matchedPepper && keyRowSource === "cache") {
        const freshKeyRow = await fetchFreshKeyRow();
        if (typeof freshKeyRow === "string") return { ok: false, reason: freshKeyRow };
        if (!freshKeyRow) return { ok: false, reason: "key_not_found_or_revoked" };
        if (freshKeyRow.status !== "active") return { ok: false, reason: "key_not_found_or_revoked" };
        if (isExpiredKey(freshKeyRow.expires_at)) return { ok: false, reason: "key_expired" };

        keyRow = freshKeyRow;
        keyRowSource = "db";
        stored = String(keyRow.hash).toLowerCase().trim();
        matchedPepper = await findMatchingPepperCandidate({
            secret: parsed.secret,
            storedHash: stored,
            pepperCandidates,
        });

        if (useKvCache) {
            cacheKey(parsed.kid, keyRow, keyCacheVersion);
        }
    }

    if (!matchedPepper) {
        return { ok: false, reason: "invalid_secret" };
    }

    // OAuth-managed keys must observe revocation and consent changes immediately.
    // They deliberately bypass the KV cache after the initial lookup so a removed
    // workspace member or a revoked/rotated delegated key cannot remain usable
    // for the cache TTL.
    if (String(keyRow.key_kind ?? "standard") === "oauth_delegated") {
        const freshKeyRow = await fetchFreshKeyRow();
        if (typeof freshKeyRow === "string") return { ok: false, reason: freshKeyRow };
        if (!freshKeyRow || freshKeyRow.status !== "active") {
            return { ok: false, reason: "key_not_found_or_revoked" };
        }
        if (isExpiredKey(freshKeyRow.expires_at)) return { ok: false, reason: "key_expired" };

        keyRow = freshKeyRow;
        keyRowSource = "db";
        stored = String(keyRow.hash).toLowerCase().trim();
        matchedPepper = await findMatchingPepperCandidate({
            secret: parsed.secret,
            storedHash: stored,
            pepperCandidates,
        });
        if (!matchedPepper) return { ok: false, reason: "invalid_secret" };
    }

    const success = async (nextHash?: string): Promise<AuthSuccess | AuthFailure> => {
        if (!isKeyIpAllowed(keyRow.ip_allowlist, req.headers.get("cf-connecting-ip"))) {
            return { ok: false, reason: "key_ip_not_allowed" };
        }
        let workspaceId = keyRow.workspace_id;
        const internal = isInternalRequestAuthorized(req, bindings);
        const hasHashMigration = Boolean(nextHash) && nextHash !== stored;
		const keyKind = String(keyRow.key_kind ?? "standard");

		if (keyKind === "oauth_delegated") {
			const userId = String(keyRow.oauth_user_id ?? "").trim();
			const clientId = String(keyRow.oauth_client_id ?? "").trim();
			const oauthScopes = Array.isArray(keyRow.oauth_scopes)
				? keyRow.oauth_scopes.map(String).filter(Boolean)
				: [];
			if (!userId || !clientId || oauthScopes.length === 0) {
				return { ok: false, reason: "oauth_managed_key_invalid" };
			}
			const { getActiveOAuthWorkspaceScopes, isGatewayOAuthResource } = await import("@/lib/oauth/service");
			const activeAuthorizationScopes = await getActiveOAuthWorkspaceScopes({ userId, workspaceId, clientId });
			if (activeAuthorizationScopes === null) {
				return { ok: false, reason: "oauth_authorization_revoked" };
			}
			const effectiveScopes = oauthScopes.filter((scope) => activeAuthorizationScopes.includes(scope));
			const oauthResource = String(keyRow.oauth_resource ?? "").trim() || null;
			const isGatewayApiResource = isGatewayOAuthResource(oauthResource);
			if ((!oauthResource || isGatewayApiResource) && !effectiveScopes.includes(GATEWAY_ACCESS_SCOPE)) {
				return { ok: false, reason: "oauth_gateway_scope_required" };
			}
			if (oauthResource && !isGatewayApiResource && !options.allowResourceBoundOAuthKey && !isMcpInferenceRequestAuthorized(req, oauthResource, effectiveScopes, bindings)) {
				return { ok: false, reason: "oauth_resource_token_not_valid_for_api" };
			}

			if (hasHashMigration || shouldRecordLastUsed("keys", keyRow.id)) dispatchAuthenticationUsage(req, async () => {
				configureRuntime(bindings);
				try {
					const updatePayload: Record<string, unknown> = { last_used_at: new Date().toISOString() };
					if (hasHashMigration) updatePayload.hash = nextHash;
					const keyUpdate = supabase.from("keys").update(updatePayload).eq("id", keyRow.id);
					// A refresh may have given the key a new secret since this request authenticated:
					// migrate only the hash it matched, so the old access token can't come back.
					await (hasHashMigration ? keyUpdate.eq("hash", keyRow.hash) : keyUpdate);
					await supabase
						.from("oauth_authorizations")
						.update({ last_used_at: new Date().toISOString() })
						.eq("user_id", userId)
						.eq("client_id", clientId)
						.eq("workspace_id", workspaceId);
				} finally {
					clearRuntime();
				}
			});

			return {
				ok: true,
				apiKeyId: keyRow.id,
				apiKeyRef: `kid_${parsed.kid}`,
				apiKeyKid: parsed.kid,
				workspaceId,
				userId,
				internal,
				authMethod: "oauth",
				oauthClientId: clientId,
				oauthScopes: effectiveScopes,
				oauthResource,
				scopes: effectiveScopes,
			};
		}

        // Fire-and-forget update of last_used_at timestamp (+ hash migration when needed).
        // last_used_at alone is throttled per isolate; hash migrations always write.
        if (hasHashMigration || shouldRecordLastUsed("keys", keyRow.id)) dispatchAuthenticationUsage(req, async () => {
            configureRuntime(bindings);
            try {
                const updatePayload: Record<string, unknown> = {
                    last_used_at: new Date().toISOString(),
                };
                if (hasHashMigration) {
                    updatePayload.hash = nextHash;
                }
                await supabase
                    .from("keys")
                    .update(updatePayload)
                    .eq("id", keyRow.id);
                if (useKvCache && hasHashMigration) {
                    cacheKey(parsed.kid, {
                        ...keyRow,
                        hash: String(nextHash),
                    }, keyCacheVersion);
                }
            } finally {
                clearRuntime();
            }
        });

        return {
            ok: true,
            apiKeyId: keyRow.id,
            apiKeyRef: `kid_${parsed.kid}`,
            apiKeyKid: parsed.kid,
            workspaceId,
            userId: keyRow.created_by ?? null,
            internal,
            authMethod: "api_key",
        } as AuthSuccess;
    };

    if (matchedPepper.source === "previous") {
        const nextHash = await hmacUtf8(parsed.secret, activePepper);
        return success(nextHash);
    }

    return success();
}

export async function authenticateManagement(
    req: Request,
    options: AuthenticateOptions = {},
): Promise<AuthSuccess | AuthFailure> {
    const token = readBearerToken(req);
    if (!token) {
        return { ok: false, reason: "missing_or_invalid_authorization_header" };
    }
    if (isJWTFormat(token)) {
        if (!isGatewayOAuthJwt(token)) {
            return { ok: false, reason: "management_key_required" };
        }
        return authenticateOAuth(req, token, options);
    }

    const parsed = parseV2(token);
    if (!parsed) return { ok: false, reason: "invalid_key_format" };

    // OAuth-managed credentials deliberately use the normal `sk` syntax so
    // clients can use them as standard Bearer tokens. Allow only the delegated
    // variant onto control routes; a user-created inference key remains unable
    // to reach management APIs. Capability checks on each route then enforce
    // the current OAuth consent scopes.
    if (parsed.namespace === "phaseo" && parsed.keyType === "inference") {
        const delegatedAuth = await authenticate(req, options);
        if (!delegatedAuth.ok) return delegatedAuth;
        if (delegatedAuth.authMethod !== "oauth") {
            return { ok: false, reason: "management_key_required" };
        }
        return delegatedAuth;
    }

    // Management routes are intentionally strict: `sk` credentials are
    // user-created inference credentials are not management credentials, and
    // elevated management credentials use the current, unambiguous Phaseo `mk`
    // format. Do this before any management-key database lookup.
    if (parsed.namespace !== "phaseo" || parsed.keyType !== "management") {
        return { ok: false, reason: "management_key_required" };
    }
    if (!isValidKidFormat(parsed.kid)) return { ok: false, reason: "invalid_key_format" };

    const bindings = getBindings();
    const supabase = getSupabaseAdmin();
    const useKvCache = options.useKvCache ?? false;

    const { data, error } = await supabase
        .from("management_keys")
        .select("id,workspace_id,status,hash,expires_at,soft_blocked,scopes,created_by")
        .eq("kid", parsed.kid)
        .maybeSingle();

    if (error) return { ok: false, reason: "db_error" };
    if (!data) return { ok: false, reason: "key_not_found_or_revoked" };

    const keyRow = data as KeyRow;
    if (keyRow.status !== "active") {
        return { ok: false, reason: "key_not_found_or_revoked" };
    }
    if (Boolean(keyRow.soft_blocked)) {
        return { ok: false, reason: "key_soft_blocked" };
    }
    if (isExpiredKey(keyRow.expires_at)) {
        return { ok: false, reason: "key_expired" };
    }

    const activePepper = resolveActiveKeyPepper(bindings);
    const pepperCandidates = resolveKeyPepperCandidates(bindings);
    if (!activePepper || pepperCandidates.length === 0) {
        return { ok: false, reason: "server_misconfig_missing_pepper" };
    }

    const stored = String(keyRow.hash).toLowerCase().trim();
    const matchedPepper = await findMatchingPepperCandidate({
        secret: parsed.secret,
        storedHash: stored,
        pepperCandidates,
    });
    if (!matchedPepper) {
        return { ok: false, reason: "invalid_secret" };
    }

    const internal = isInternalRequestAuthorized(req, bindings);
    const nextHash = matchedPepper.source === "previous"
        ? await hmacUtf8(parsed.secret, activePepper)
        : null;
    const grantedScopes = parseStoredScopeList((keyRow as KeyRow).scopes);
    if (grantedScopes.length === 0) {
        return { ok: false, reason: "management_key_scopes_required" };
    }

    dispatchBackground((async () => {
        configureRuntime(bindings);
        try {
            const updatePayload: Record<string, unknown> = {
                last_used_at: new Date().toISOString(),
            };
            if (nextHash && nextHash !== stored) {
                updatePayload.hash = nextHash;
            }
            await supabase
                .from("management_keys")
                .update(updatePayload)
                .eq("id", keyRow.id);
        } finally {
            clearRuntime();
        }
    })());

    void useKvCache;

    return {
        ok: true,
        workspaceId: keyRow.workspace_id,
        apiKeyId: keyRow.id,
        apiKeyRef: `mgmt_kid_${parsed.kid}`,
        apiKeyKid: parsed.kid,
        userId: keyRow.created_by ?? null,
        internal,
        authMethod: "api_key",
        scopes: grantedScopes,
    };
}

/* -------------------- OAuth JWT Authentication -------------------- */

/**
 * Authenticate using OAuth JWT token
 *
 * This is called when the Authorization header contains a JWT token
 * (Bearer token with 3 dot-separated parts) instead of an API key.
 */
async function authenticateOAuth(req: Request, token: string, options: AuthenticateOptions = {}): Promise<AuthSuccess | AuthFailure> {
    const bindings = getBindings();
    const useKvCache = options.useKvCache ?? true;

    try {
        const { getActiveOAuthWorkspaceScopes, validateLocalAccessToken } = await import("@/lib/oauth/service");
        const localValidation = await validateLocalAccessToken(token);
        if (localValidation.valid && localValidation.claims) {
            const claims = localValidation.claims;
            const supabase = getSupabaseAdmin();
            const activeAuthorizationScopes = await getActiveOAuthWorkspaceScopes({
                userId: claims.user_id,
                clientId: claims.client_id,
                workspaceId: claims.workspace_id,
            });
            if (activeAuthorizationScopes === null) {
                return { ok: false, reason: "oauth_authorization_revoked" };
            }
			const tokenScopes = typeof claims.scope === "string" ? claims.scope.split(/\s+/).filter(Boolean) : [];
			const effectiveScopes = tokenScopes.filter((scope) => activeAuthorizationScopes.includes(scope));

            dispatchAuthenticationUsage(req, async () => {
                configureRuntime(bindings);
                try {
                    await supabase
                        .from("oauth_authorizations")
                        .update({ last_used_at: new Date().toISOString() })
                        .eq("user_id", claims.user_id)
                        .eq("client_id", claims.client_id)
                        .eq("workspace_id", claims.workspace_id);
                } finally {
                    clearRuntime();
                }
            });

            return {
                ok: true,
                workspaceId: claims.workspace_id,
                apiKeyId: claims.client_id,
                apiKeyRef: `oauth_${claims.client_id}`,
                apiKeyKid: claims.client_id,
                userId: claims.user_id,
                internal: isInternalRequestAuthorized(req, bindings),
                authMethod: "oauth",
                oauthClientId: claims.client_id,
                oauthAccessToken: true,
				oauthScopes: effectiveScopes,
				scopes: effectiveScopes,
            } as AuthSuccess;
        }
    } catch {
        // Fall through to the legacy Supabase OAuth validator below.
    }

    // Check if SUPABASE_URL is configured
    const supabaseUrl = bindings.SUPABASE_URL;
    if (!supabaseUrl) {
        console.error("SUPABASE_URL not configured for OAuth");
        return { ok: false, reason: "oauth_not_configured" };
    }
    const supabaseBase = `${supabaseUrl}`.replace(/\/+$/, "").replace(/\/auth\/v1$/, "");
    const expectedIssuer = `${supabaseBase}/auth/v1`;

    try {
        // Import OAuth utilities dynamically to avoid circular dependencies
        const { getJWKSWithCache, getJWKSWithRetry } = await import("@/lib/oauth/jwks");
        const { validateOAuthToken, isJWT } = await import("@/lib/oauth/jwt");

        // Verify it's actually a JWT
        if (!isJWT(token)) {
            return { ok: false, reason: "invalid_jwt_format" };
        }

        // Get JWKS (with caching via KV)
        let jwks = await getJWKSWithCache(
            supabaseUrl,
            useKvCache ? bindings.KV || null : null
        );

        // Validate token
        let validation = await validateOAuthToken(
            token,
            jwks.keys,
            expectedIssuer,
            "authenticated" // Expected audience
        );

        // If validation fails due to key not found, refresh JWKS and retry
        if (!validation.valid && validation.error?.includes("Public key not found")) {
            jwks = await getJWKSWithRetry(
                supabaseUrl,
                useKvCache ? bindings.KV || null : null,
                true
            );
            validation = await validateOAuthToken(
                token,
                jwks.keys,
                expectedIssuer,
                "authenticated"
            );
        }

        if (!validation.valid || !validation.claims) {
            return {
                ok: false,
                reason: validation.error || "invalid_oauth_token",
            };
        }

        const claims = validation.claims;

        // Check that both the authorization and workspace membership remain active.
        const supabase = getSupabaseAdmin();
        const { getActiveOAuthWorkspaceScopes } = await import("@/lib/oauth/service");
        const activeAuthorizationScopes = await getActiveOAuthWorkspaceScopes({
            userId: claims.user_id,
            clientId: claims.client_id,
            workspaceId: claims.workspace_id,
        });
        if (activeAuthorizationScopes === null) {
            return { ok: false, reason: "oauth_authorization_revoked" };
        }
		const tokenScopes = typeof claims.scope === "string" ? claims.scope.split(/\s+/).filter(Boolean) : [];
		const effectiveScopes = tokenScopes.filter((scope) => activeAuthorizationScopes.includes(scope));

        // Update last_used_at (fire and forget)
        dispatchAuthenticationUsage(req, async () => {
            configureRuntime(bindings);
            try {
                await supabase
                    .from("oauth_authorizations")
                    .update({ last_used_at: new Date().toISOString() })
                    .eq("user_id", claims.user_id)
                    .eq("client_id", claims.client_id)
                    .eq("workspace_id", claims.workspace_id);
            } catch (error) {
                console.error("Error updating OAuth last_used_at:", error);
            } finally {
                clearRuntime();
            }
        });

        // Return success with OAuth-specific context
        return {
            ok: true,
            workspaceId: claims.workspace_id,
            apiKeyId: claims.client_id, // Use client_id as key reference for OAuth
            apiKeyRef: `oauth_${claims.client_id}`,
            apiKeyKid: claims.client_id,
            userId: claims.user_id,
            internal: isInternalRequestAuthorized(req, bindings),
            authMethod: "oauth",
            oauthClientId: claims.client_id,
            oauthAccessToken: true,
			oauthScopes: effectiveScopes,
			scopes: effectiveScopes,
        } as AuthSuccess;
    } catch (error: any) {
        const message = String(error?.message ?? "");
        if (message.includes("JWKS")) {
            return { ok: false, reason: "oauth_jwks_unavailable" };
        }
        console.error("OAuth authentication error:", message);
        return { ok: false, reason: "oauth_authentication_failed" };
    }
}

/**
 * Check if token looks like a JWT (3 dot-separated parts)
 */
function isJWTFormat(token: string): boolean {
    return token.split(".").length === 3 && !token.startsWith("aistats_") && !token.startsWith("phaseo_");
}

function tryDecodeJwtPayload(token: string): Record<string, any> | null {
    try {
        const parts = token.split(".");
        if (parts.length !== 3) return null;
        const payload = parts[1];
        const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
        const parsed = JSON.parse(json);
        if (!parsed || typeof parsed !== "object") return null;
        return parsed as Record<string, any>;
    } catch {
        return null;
    }
}

function isGatewayOAuthJwt(token: string): boolean {
    const payload = tryDecodeJwtPayload(token);
    if (!payload) return false;
    return (
        typeof payload.user_id === "string" &&
        typeof payload.workspace_id === "string" &&
        typeof payload.client_id === "string"
    );
}
