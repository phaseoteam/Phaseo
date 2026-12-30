import { getTextMany } from "@/core/kv";
import { readLocalText, writeLocalText } from "@/core/tiered-cache";
import { getCache } from "@/runtime/env";
import { hasConfiguredKeyLimits, isDynamicContextLike, isStaticContextLike } from "./context.shared";

const CONTEXT_LOCAL_TTL_MS = 30_000;

// KV multi-get does not return the remaining lifetime. Carry the original
// deadline so a near-expired KV hit never gets a fresh local lifetime.
export function parseContextEntry(raw: string | null): unknown {
    if (!raw) return null;
    try {
        const value = JSON.parse(raw);
        if (value?.cacheExpiresAt !== undefined &&
            (!Number.isFinite(value.cacheExpiresAt) || value.cacheExpiresAt <= Date.now())) return null;
        return value;
    } catch {
        return null;
    }
}

function rememberSegment(key: string, raw: string, entry: object) {
    // Older KV entries carry no absolute deadline. Never promote them.
    if (!("cacheExpiresAt" in entry) || typeof entry.cacheExpiresAt !== "number") return;
    const catalogExpiry = "publicCatalogExpiresAt" in entry && typeof entry.publicCatalogExpiresAt === "number"
        ? entry.publicCatalogExpiresAt : Infinity;
    writeLocalText(key, raw, Math.min(Date.now() + CONTEXT_LOCAL_TTL_MS, entry.cacheExpiresAt, catalogExpiry));
}

export async function persistContext(key: string, value: object, expirationTtl: number, asOf: number) {
    const entry = { ...value, cacheExpiresAt: asOf + expirationTtl * 1000 };
    const raw = JSON.stringify(entry);
    // A following request on this isolate need not race KV propagation.
    // The local copy still expires at the original, versioned deadline.
    rememberSegment(key, raw, entry);
    await getCache().put(key, raw, { expirationTtl });
}

// Only versioned segments can use isolate memory. Always include the wallet
// in the KV batch, even if both other segments are already local.
export async function readContextSegments(
    workspaceId: string,
    dynamicCacheKey: string,
    staticCacheKey: string,
    creditCacheKey: string,
) {
    const localDynamic = readLocalText(dynamicCacheKey);
    const localStatic = readLocalText(staticCacheKey);
    const keys = [creditCacheKey];
    if (!localDynamic) keys.push(dynamicCacheKey);
    if (!localStatic) keys.push(staticCacheKey);
    const cachedValues = await getTextMany(keys);
    const dynamicCachedRaw = localDynamic ?? cachedValues[dynamicCacheKey];
    const staticCachedRaw = localStatic ?? cachedValues[staticCacheKey];
    const creditCachedRaw = cachedValues[creditCacheKey];
    const dynamicCandidate = parseContextEntry(dynamicCachedRaw);
    // Request/cost usage changes after every completion. A cached
    // snapshot can admit subsequent requests past a configured cap,
    // so only uncapped keys may use the dynamic context snapshot.
    const dynamicParsed = isDynamicContextLike(dynamicCandidate) &&
        dynamicCandidate.workspaceId === workspaceId &&
        !hasConfiguredKeyLimits(dynamicCandidate.keyLimit)
        ? dynamicCandidate
        : null;
    const staticCandidate = parseContextEntry(staticCachedRaw);
    const staticParsed = isStaticContextLike(staticCandidate) && staticCandidate.workspaceId === workspaceId
        ? staticCandidate
        : null;
    if (!localDynamic && dynamicParsed && dynamicCachedRaw) {
        rememberSegment(dynamicCacheKey, dynamicCachedRaw, dynamicParsed);
    }
    if (!localStatic && staticParsed && staticCachedRaw) {
        rememberSegment(staticCacheKey, staticCachedRaw, staticParsed);
    }
    return { dynamicParsed, staticParsed, creditCachedRaw };
}
