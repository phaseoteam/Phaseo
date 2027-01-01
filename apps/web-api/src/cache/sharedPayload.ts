import { countCacheEvent } from "./metrics";

const inflight = new Map<string, Promise<unknown>>();

/**
 * Shares one copy of an expensive derived payload between the many small
 * responses built from it, per colo through the Cache API and per isolate
 * while it loads. Tagged purges cannot reach these internal entries, so the
 * TTL bounds how stale a derived response can be.
 */
export async function sharedPayload<T>(name: string, ttlSeconds: number, load: () => Promise<T>, revision?: string): Promise<T> {
	const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
	if (!cache) return load();
	const key = `https://web-api.internal/shared-payload/${name}`;
	// Store the revision alongside the value to distinguish an invalidation from a cold miss.
	const flight = revision ? `${key}/${revision}` : key;
	const pending = inflight.get(flight) as Promise<T> | undefined;
	if (pending) {
		if (revision) countCacheEvent("coalesced");
		return pending;
	}
	const request = (async () => {
		const cached = await cache.match(key).catch(() => undefined);
		if (cached) {
			const payload = await cached.json().catch(() => null);
			if (!revision && payload != null) return payload as T;
			if (revision && payload?.revision === revision && payload.value != null) {
				countCacheEvent("hit");
				return payload.value as T;
			}
			if (revision && payload?.revision && payload.revision !== revision) countCacheEvent("invalidated");
		}
		if (revision) countCacheEvent("miss");
		const payload = await load();
		await cache.put(key, new Response(JSON.stringify(revision ? { revision, value: payload } : payload), {
			headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${ttlSeconds}` },
		})).catch(() => { if (revision) countCacheEvent("write_error"); });
		return payload;
	})();
	inflight.set(flight, request);
	try {
		return await request;
	} finally {
		inflight.delete(flight);
	}
}
