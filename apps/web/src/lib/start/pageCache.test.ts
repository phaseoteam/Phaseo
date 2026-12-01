import { describe, expect, it, vi } from "vitest";

// Like Workers' waitUntil: registers the work and returns without waiting for it.
const background: Promise<unknown>[] = [];
vi.mock("@/lib/start/wait-until", () => ({
	waitUntil: async (promise: Promise<unknown>) => {
		background.push(promise.catch(() => undefined));
	},
}));

async function drainBackground() {
	while (background.length) await Promise.all(background.splice(0));
}

const {
	PAGE_CACHE_FRESH_MS,
	PAGE_CACHE_STALE_MS,
	isPageCacheRefresh,
	pageCacheKey,
	pageCacheRefreshRequest,
	takePageCacheRefresh,
	withPageCache,
} = await import("./pageCache");

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

function pageRequest(url = "https://phaseo.app/models", headers: Record<string, string> = {}) {
	return new Request(url, { headers: { "user-agent": BROWSER, accept: "text/html", ...headers } });
}

function memoryCache() {
	const entries = new Map<string, Response>();
	return {
		entries,
		match: async (key: RequestInfo | URL) => entries.get(String(key))?.clone(),
		put: async (key: RequestInfo | URL, response: Response) => {
			entries.set(String(key), new Response(await response.arrayBuffer(), response));
		},
	};
}

function page(body: string, headers: Record<string, string> = {}) {
	return new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", ...headers } });
}

describe("pageCacheKey", () => {
	it("caches the signed-out models page in every locale", () => {
		expect(pageCacheKey(pageRequest(), "/models")).toMatch(/^https:\/\/page-cache\.phaseo\.internal\/[^/]+\/models$/);
		expect(pageCacheKey(pageRequest("https://phaseo.app/hi/models"), "/models")).toMatch(/\/hi\/models$/);
	});

	it("renders for the visitor when anything could personalise the page", () => {
		expect(pageCacheKey(pageRequest(), "/providers")).toBeNull();
		expect(pageCacheKey(pageRequest("https://phaseo.app/models?q=gpt"), "/models")).toBeNull();
		expect(pageCacheKey(new Request("https://phaseo.app/models", { method: "HEAD" }), "/models")).toBeNull();
		expect(pageCacheKey(pageRequest(undefined, { cookie: "PHASEO_LOCALE=en-GB; sb-xansbgjaduxypzsmjwct-auth-token.0=abc" }), "/models")).toBeNull();
		expect(pageCacheKey(pageRequest(undefined, { cookie: "activeWorkspaceId=w1" }), "/models")).toBeNull();
		expect(pageCacheKey(pageRequest(undefined, { cookie: "obfuscate_info=1" }), "/models")).toBeNull();
		expect(pageCacheKey(pageRequest(undefined, { authorization: "Bearer x" }), "/models")).toBeNull();
		expect(pageCacheKey(pageRequest(undefined, { "user-agent": "Googlebot/2.1" }), "/models")).toBeNull();
		expect(pageCacheKey(pageRequest(undefined, { "x-phaseo-complete-head": "1" }), "/models")).toBeNull();
	});

	it("ignores cookies that do not change a signed-out render", () => {
		expect(pageCacheKey(pageRequest(undefined, { cookie: "PHASEO_LOCALE=en-GB; phaseo_web_bucket=12; ph_phc_x_posthog=y" }), "/models")).not.toBeNull();
	});
});

describe("withPageCache", () => {
	const key = "https://page-cache.phaseo.internal/build/models";

	it("stores a render and serves it while fresh", async () => {
		const cache = memoryCache();
		let now = 1_000_000;
		const render = vi.fn(async () => page("<html>v1</html>"));
		const first = await withPageCache(key, render, { cache, now: () => now });
		expect(first.headers.get("x-phaseo-page-cache")).toBe("miss");
		expect(await first.text()).toBe("<html>v1</html>");
		await drainBackground();

		now += PAGE_CACHE_FRESH_MS - 1;
		const second = await withPageCache(key, render, { cache, now: () => now });
		expect(second.headers.get("x-phaseo-page-cache")).toBe("hit");
		expect(await second.text()).toBe("<html>v1</html>");
		expect(render).toHaveBeenCalledTimes(1);
		// The page's own headers come back without the storage-only ones.
		expect(second.headers.get("cache-control")).toBeNull();
		expect(second.headers.get("x-phaseo-page-cached-at")).toBeNull();
	});

	it("serves a stale copy and replaces it in the background", async () => {
		const cache = memoryCache();
		let now = 1_000_000;
		await (await withPageCache(key, async () => page("<html>v1</html>"), { cache, now: () => now })).text();
		await drainBackground();
		now += PAGE_CACHE_FRESH_MS + 1;
		// The stale copy is served without rendering; it asks for one background refresh.
		const render = vi.fn(async () => page("<html>never</html>"));
		const first = await withPageCache(key, render, { cache, now: () => now });
		expect(first.headers.get("x-phaseo-page-cache")).toBe("stale");
		expect(render).not.toHaveBeenCalled();
		const { response: forVisitor, refresh } = takePageCacheRefresh(first);
		expect(refresh).toBe(true);
		expect(forVisitor.headers.has("x-phaseo-page-cache-refresh-needed")).toBe(false);
		expect(await forVisitor.text()).toBe("<html>v1</html>");
		// While that refresh is out, other stale visitors do not ask for another.
		const second = await withPageCache(key, render, { cache, now: () => now });
		expect(takePageCacheRefresh(second).refresh).toBe(false);
		// The refresh request renders and stores the replacement.
		await (await withPageCache(key, async () => page("<html>v2</html>"), { cache, now: () => now, refresh: true })).text();
		await drainBackground();
		const fresh = await withPageCache(key, render, { cache, now: () => now });
		expect(fresh.headers.get("x-phaseo-page-cache")).toBe("hit");
		expect(await fresh.text()).toBe("<html>v2</html>");
	});

	it("only the isolate's own refresh request counts as one", () => {
		const request = pageRequest();
		expect(isPageCacheRefresh(request)).toBe(false);
		expect(isPageCacheRefresh(pageRequest(undefined, { "x-phaseo-page-cache-refresh": "1" }))).toBe(false);
		const refresh = pageCacheRefreshRequest(request);
		expect(isPageCacheRefresh(refresh)).toBe(true);
		expect(refresh.url).toBe(request.url);
		expect(refresh.headers.get("user-agent")).toBe(BROWSER);
	});

	it("renders again once a copy is past the stale window", async () => {
		const cache = memoryCache();
		let now = 1_000_000;
		await (await withPageCache(key, async () => page("<html>v1</html>"), { cache, now: () => now })).text();
		await drainBackground();
		now += PAGE_CACHE_STALE_MS + 1;
		const response = await withPageCache(key, async () => page("<html>v2</html>"), { cache, now: () => now });
		expect(response.headers.get("x-phaseo-page-cache")).toBe("miss");
		expect(await response.text()).toBe("<html>v2</html>");
	});

	it("never stores a render that sets cookies, failed or is not HTML", async () => {
		const cache = memoryCache();
		for (const response of [
			page("<html>signed</html>", { "set-cookie": "sb-x-auth-token=1" }),
			new Response("oops", { status: 500, headers: { "content-type": "text/html" } }),
			new Response(null, { status: 307, headers: { location: "/hi/models" } }),
			new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
		]) {
			const served = await withPageCache(key, async () => response, { cache });
			expect(served.headers.get("x-phaseo-page-cache")).toBe("bypass");
		}
		expect(cache.entries.size).toBe(0);
	});

	it("keeps the page's own Cache-Control on a stored copy", async () => {
		const cache = memoryCache();
		const now = 1_000_000;
		await (await withPageCache(key, async () => page("<html>v1</html>", { "cache-control": "private, no-cache" }), { cache, now: () => now })).text();
		await drainBackground();
		expect(cache.entries.get(key)?.headers.get("cache-control")).toMatch(/^public, max-age=/);
		const hit = await withPageCache(key, async () => page("unused"), { cache, now: () => now });
		expect(hit.headers.get("cache-control")).toBe("private, no-cache");
	});
});
