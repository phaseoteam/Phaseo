import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_CATALOG_FRESH_MS, ModelCatalogCache } from "./modelCatalogCache";

const key = { endpoint: "https://api.phaseo.app/v1", accountId: "account" };
const first = [{ id: "owned/first", name: "First" }], second = [{ id: "owned/second", name: "Second" }];
let root = "";
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), "phaseo-model-cache-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function deferredFetch() {
	let start!: () => void;
	let resolve!: (models: typeof first) => void;
	const started = new Promise<void>(done => { start = done; });
	const response = new Promise<typeof first>(done => { resolve = done; });
	const fetchModels = vi.fn(() => { start(); return response; });
	return { fetchModels, started, resolve };
}

// Observe the refresh started by get() without starting another request.
function observeRefresh(cache: ModelCatalogCache) {
	const refresh = vi.spyOn(cache, "refresh");
	return () => {
		const result = refresh.mock.results.at(-1);
		refresh.mockClear();
		if (result?.type !== "return") throw new Error("Expected a background refresh");
		return result.value;
	};
}

describe("model catalog disk cache", () => {
	it("blocks on the network only when nothing is cached, then serves a fresh cache without fetching", async () => {
		let now = 1_000_000; const cache = new ModelCatalogCache(root, undefined, () => now);
		const fetchModels = vi.fn().mockResolvedValue(first);
		expect(await cache.get(key, fetchModels)).toEqual(first); expect(fetchModels).toHaveBeenCalledOnce();
		now += MODEL_CATALOG_FRESH_MS - 1;
		expect(await new ModelCatalogCache(root, undefined, () => now).get(key, fetchModels)).toEqual(first); expect(fetchModels).toHaveBeenCalledOnce();
		expect(readdirSync(root).filter(name => name.endsWith(".tmp"))).toEqual([]);
	});
	it("serves a stale cache at once and refreshes once in the background, reporting only a changed list", async () => {
		let now = 0; const onChange = vi.fn(); const cache = new ModelCatalogCache(root, onChange, () => now);
		await cache.refresh(key, async () => first); now = MODEL_CATALOG_FRESH_MS;
		const refreshed = observeRefresh(cache);
		const { fetchModels, started, resolve } = deferredFetch();
		expect(await cache.get(key, fetchModels)).toEqual(first); expect(await cache.get(key, fetchModels)).toEqual(first);
		await started; expect(fetchModels).toHaveBeenCalledOnce(); expect(onChange).not.toHaveBeenCalled();
		resolve(second); await refreshed();
		expect(onChange).toHaveBeenCalledExactlyOnceWith(key); now += 1;
		expect(await cache.get(key, fetchModels)).toEqual(second);
		now += MODEL_CATALOG_FRESH_MS; await cache.get(key, async () => second); await refreshed();
		expect(onChange).toHaveBeenCalledOnce();
	});
	it("shares one in-flight refresh per account and keeps separate accounts apart", async () => {
		const cache = new ModelCatalogCache(root);
		const { fetchModels, started, resolve } = deferredFetch();
		const otherFetch = deferredFetch();
		// A completed catalog can stand in for another account. Let both get() calls
		// join the first refresh before either account publishes its result.
		const refresh = cache.refresh.bind(cache);
		let joined!: () => void;
		const lookups = new Promise<void>(done => { joined = done; });
		let requestsForKey = 0;
		vi.spyOn(cache, "refresh").mockImplementation((account, fetch) => {
			const pending = refresh(account, fetch);
			if (account.accountId === key.accountId && ++requestsForKey === 3) joined();
			return pending;
		});
		const requests = [cache.get(key, fetchModels), cache.refresh(key, fetchModels), cache.get(key, fetchModels)];
		const other = cache.get({ ...key, accountId: "other" }, otherFetch.fetchModels);
		await Promise.all([lookups, started, otherFetch.started]);
		resolve(first); otherFetch.resolve(second);
		expect(await Promise.all(requests)).toEqual([first, first, first]); expect(await other).toEqual(second); expect(fetchModels).toHaveBeenCalledOnce();
		expect(cache.filename(key)).not.toBe(cache.filename({ ...key, accountId: "other" })); expect(cache.filename(key)).not.toBe(cache.filename({ ...key, endpoint: "https://example.test/v1" }));
	});
	it("keeps the stale cache when a background refresh fails and throws when there is no cache", async () => {
		let now = 0; const warn = vi.fn(); const cache = new ModelCatalogCache(root, undefined, () => now, warn);
		await expect(cache.get(key, async () => { throw new Error("Model discovery returned HTTP 401."); })).rejects.toThrow("HTTP 401");
		await cache.refresh(key, async () => first); now = MODEL_CATALOG_FRESH_MS * 2;
		const refreshed = observeRefresh(cache);
		expect(await cache.get(key, async () => { throw new Error("offline"); })).toEqual(first);
		await expect(refreshed()).rejects.toThrow("offline");
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("offline")); expect(await cache.get(key, async () => second)).toEqual(first); await refreshed();
	});
	it.each([["corrupt JSON", "{"], ["an old version", JSON.stringify({ version: 0, ...key, fetchedAt: new Date().toISOString(), models: first })], ["another account", JSON.stringify({ version: 1, ...key, accountId: "other", fetchedAt: new Date().toISOString(), models: first })], ["malformed models", JSON.stringify({ version: 1, ...key, fetchedAt: new Date().toISOString(), models: [{ id: 1 }] })]])("ignores %s and fetches", async (_name, contents) => {
		const cache = new ModelCatalogCache(root); writeFileSync(cache.filename(key), contents);
		const fetchModels = vi.fn().mockResolvedValue(second);
		expect(await cache.get(key, fetchModels)).toEqual(second); expect(fetchModels).toHaveBeenCalledOnce(); expect((await cache.read(key))?.models).toEqual(second);
	});
	it("forces a refresh past a fresh cache and forgets a removed account, even mid-refresh", async () => {
		const onChange = vi.fn(); const cache = new ModelCatalogCache(root, onChange);
		await cache.refresh(key, async () => first);
		expect(await cache.refresh(key, async () => second)).toEqual(second); expect(onChange).toHaveBeenCalledOnce();
		const { fetchModels, started, resolve } = deferredFetch();
		const pending = cache.refresh(key, fetchModels);
		await started; await cache.remove(key); resolve(first); await pending;
		expect(await cache.read(key)).toBeUndefined(); expect(onChange).toHaveBeenCalledOnce();
	});
	it("saves what workspace rules hide with the list, keeps it when nothing changed and reports when only it changed", async () => {
		const onChange = vi.fn(); const cache = new ModelCatalogCache(root, onChange);
		const hidden = { restricted: true, hiddenModelCount: 1, hiddenModels: [{ id: "x/hidden", name: "Hidden" }], limitedModelCount: 0 };
		await cache.refresh(key, async () => ({ models: first, validators: [{ offset: 0, etag: "\"v1\"" }], access: hidden }));
		expect(await cache.access(key)).toEqual(hidden);
		await cache.refresh(key, async () => ({ notModified: true }));
		expect(await cache.access(key)).toEqual(hidden); expect(onChange).not.toHaveBeenCalled();
		// The same models with different rules still tells the window.
		await cache.refresh(key, async () => ({ models: first, validators: [], access: { ...hidden, hiddenModelCount: 0, hiddenModels: [] } }));
		expect(onChange).toHaveBeenCalledOnce(); expect((await cache.access(key))?.hiddenModelCount).toBe(0);
	});
	it("re-checks with saved validators and keeps the list when nothing changed", async () => {
		let now = 0; const onChange = vi.fn(); const cache = new ModelCatalogCache(root, onChange, () => now);
		await cache.refresh(key, async () => ({ models: first, validators: [{ offset: 0, etag: "\"v1\"" }] }));
		now = MODEL_CATALOG_FRESH_MS + 1;
		const refreshed = observeRefresh(cache);
		const fetchModels = vi.fn().mockResolvedValue({ notModified: true });
		expect(await cache.get(key, fetchModels)).toEqual(first);
		await refreshed();
		expect(fetchModels).toHaveBeenCalledWith([{ offset: 0, etag: "\"v1\"" }]); expect(onChange).not.toHaveBeenCalled();
		expect(await cache.read(key)).toMatchObject({ version: 5, models: first, validators: [{ offset: 0, etag: "\"v1\"" }], fetchedAt: new Date(now).toISOString() });
		expect(MODEL_CATALOG_FRESH_MS).toBe(15 * 60 * 1000);
	});
	it("lends a new account another account's catalog from the same gateway while its own downloads", async () => {
		const onChange = vi.fn(); const cache = new ModelCatalogCache(root, onChange);
		await cache.refresh(key, async () => ({ models: first, validators: [] }));
		await cache.refresh({ endpoint: "https://example.test/v1", accountId: "elsewhere" }, async () => second);
		const refreshed = observeRefresh(cache);
		const signedInAgain = { ...key, accountId: "signed-in-again" };
		const { fetchModels, started, resolve } = deferredFetch();
		expect(await cache.get(signedInAgain, fetchModels)).toEqual(first);
		await started; expect(fetchModels).toHaveBeenCalledExactlyOnceWith(undefined);
		resolve(second); await refreshed();
		expect(onChange).toHaveBeenCalledExactlyOnceWith(signedInAgain);
		expect((await cache.read(signedInAgain))?.models).toEqual(second);
	});
	it("keeps serving a catalog whose key changed, re-checking it on the next read", async () => {
		const cache = new ModelCatalogCache(root);
		await cache.refresh(key, async () => ({ models: first, validators: [{ offset: 0, etag: "\"v1\"" }] }));
		await cache.expire(key);
		const refreshed = observeRefresh(cache);
		const fetchModels = vi.fn().mockResolvedValue({ notModified: true });
		expect(await cache.get(key, fetchModels)).toEqual(first);
		await refreshed();
		expect(fetchModels).toHaveBeenCalledExactlyOnceWith([{ offset: 0, etag: "\"v1\"" }]);
	});
	it.each([2, 4])("serves an older cache (version %i) at once but downloads it again in full, since its ETags predate model facts, their cache prices or guardrail filtering", async version => {
		const cache = new ModelCatalogCache(root);
		writeFileSync(cache.filename(key), JSON.stringify({ version, ...key, fetchedAt: new Date().toISOString(), models: first, validators: [{ offset: 0, etag: "\"v1\"" }] }));
		const refreshed = observeRefresh(cache);
		const fetchModels = vi.fn().mockResolvedValue({ models: second, validators: [] });
		expect(await cache.get(key, fetchModels)).toEqual(first); await refreshed();
		expect((await cache.read(key))?.models).toEqual(second);
		expect(fetchModels).toHaveBeenCalledExactlyOnceWith(undefined); expect((await cache.read(key))?.version).toBe(5);
	});
});
