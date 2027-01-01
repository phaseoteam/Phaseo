import { AsyncLocalStorage } from "node:async_hooks";

export const cacheMetrics = new AsyncLocalStorage<Record<string, number>>();

export function countCacheEvent(event: "hit" | "miss" | "invalidated" | "coalesced" | "fallback" | "unconfirmed" | "write_error") {
	const metrics = cacheMetrics.getStore();
	if (!metrics) return;
	const key = `cache_${event}`;
	metrics[key] = (metrics[key] ?? 0) + 1;
}
