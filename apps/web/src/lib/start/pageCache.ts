// Edge cache for heavy public pages, for signed-out visitors only.
//
// A signed-out render of these pages is the same for everyone (checked by
// diffing renders: only timestamps differ), so each Cloudflare location keeps a
// copy for a minute and then serves it stale for up to ten more minutes while a
// fresh render replaces it in the background. Anything that can personalise a
// render skips the cache: a session or workspace cookie, an Authorization
// header, bots (they get the complete head, not the streamed one) and query
// strings. Copies are keyed by build, so a deploy never serves HTML that points
// at the previous build's assets.
import { parseCookieHeader } from "@/lib/http/cookies";
import { wantsCompleteHead } from "@/lib/start/streamedMetadata";
import { waitUntil } from "@/lib/start/wait-until";

declare const __PHASEO_BUILD_ID__: string;

/** Locale-free page paths that are cached. */
const CACHED_PAGES = new Set(["/models"]);
export const PAGE_CACHE_FRESH_MS = 60_000;
export const PAGE_CACHE_STALE_MS = 10 * 60_000;
/** Says how a cached page was answered: hit, stale or miss. */
export const PAGE_CACHE_STATUS_HEADER = "x-phaseo-page-cache";
const CACHED_AT_HEADER = "x-phaseo-page-cached-at";
const ORIGINAL_CACHE_CONTROL_HEADER = "x-phaseo-page-cache-control";
// Supabase session cookies (sb-<project>-auth-token and its chunks), the header
// workspace, privacy mode and device sign-in: any of them can change a render.
const PERSONAL_COOKIE = /^(?:sb-|activeWorkspaceId$|obfuscate_info$|phaseo_device_code$)/;

type PageCache = Pick<Cache, "match" | "put">;

function defaultCache(): PageCache | undefined {
	return (globalThis as { caches?: { default?: PageCache } }).caches?.default;
}

function buildId(): string {
	return typeof __PHASEO_BUILD_ID__ === "string" ? __PHASEO_BUILD_ID__ : "dev";
}

/** The cache key for this request, or null when it must be rendered for this visitor. */
export function pageCacheKey(request: Request, barePath: string): string | null {
	if (request.method !== "GET" || !CACHED_PAGES.has(barePath)) return null;
	const url = new URL(request.url);
	if (url.search) return null;
	if (request.headers.has("authorization") || wantsCompleteHead(request)) return null;
	if (parseCookieHeader(request.headers.get("cookie")).some((cookie) => PERSONAL_COOKIE.test(cookie.name))) return null;
	return `https://page-cache.phaseo.internal/${buildId()}${url.pathname}`;
}

function isStorable(response: Response): boolean {
	return response.status === 200
		&& Boolean(response.body)
		&& (response.headers.get("content-type") ?? "").includes("text/html")
		&& !response.headers.has("set-cookie");
}

function withStatus(response: Response, status: "hit" | "stale" | "miss" | "bypass"): Response {
	const headers = new Headers(response.headers);
	headers.set(PAGE_CACHE_STATUS_HEADER, status);
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Restore the page's own headers on a stored copy. */
function fromStored(stored: Response, status: "hit" | "stale"): Response {
	const headers = new Headers(stored.headers);
	const original = headers.get(ORIGINAL_CACHE_CONTROL_HEADER);
	headers.delete(ORIGINAL_CACHE_CONTROL_HEADER);
	headers.delete(CACHED_AT_HEADER);
	if (original) headers.set("cache-control", original);
	else headers.delete("cache-control");
	headers.set(PAGE_CACHE_STATUS_HEADER, status);
	return new Response(stored.body, { status: stored.status, statusText: stored.statusText, headers });
}

function toStored(response: Response, body: ReadableStream<Uint8Array>, now: number): Response {
	const headers = new Headers(response.headers);
	const original = headers.get("cache-control");
	if (original) headers.set(ORIGINAL_CACHE_CONTROL_HEADER, original);
	headers.set(CACHED_AT_HEADER, String(now));
	// How long this location keeps the copy at all; freshness is judged on read.
	headers.set("cache-control", `public, max-age=${Math.ceil(PAGE_CACHE_STALE_MS / 1000)}`);
	headers.delete(PAGE_CACHE_STATUS_HEADER);
	return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

/** Render, keeping a copy when the render is the shared signed-out page. Returns the page for this visitor. */
async function renderAndStore(cache: PageCache, key: string, render: () => Promise<Response>, now: () => number): Promise<Response> {
	const response = await render();
	if (!isStorable(response) || !response.body) return withStatus(response, "bypass");
	const [forVisitor, forCache] = response.body.tee();
	await waitUntil(cache.put(key, toStored(response, forCache, now())));
	return withStatus(new Response(forVisitor, response), "miss");
}

export async function withPageCache(
	key: string,
	render: () => Promise<Response>,
	options: { cache?: PageCache; now?: () => number } = {},
): Promise<Response> {
	const cache = options.cache ?? defaultCache();
	const now = options.now ?? Date.now;
	if (!cache) return render();
	const stored = await cache.match(key).catch(() => undefined);
	const age = stored ? now() - Number(stored.headers.get(CACHED_AT_HEADER) ?? Number.NaN) : Number.NaN;
	if (stored && age >= 0 && age < PAGE_CACHE_FRESH_MS) return fromStored(stored, "hit");
	if (stored && age >= 0 && age < PAGE_CACHE_STALE_MS) {
		// Serve the copy now; this request's render replaces it in the background.
		await waitUntil(renderAndStore(cache, key, render, now).then((fresh) => fresh.body?.cancel()));
		return fromStored(stored, "stale");
	}
	return renderAndStore(cache, key, render, now);
}
