// A public web API response the browser starts fetching from the HTML stream,
// before the page's JavaScript has loaded. A server render calls
// prefetchFromStream for a request the browser will make right after
// hydrating; the browser's first public fetch of that path takes the response
// instead of starting its own request.
import { pushStreamScript, scriptLiteral } from "@/lib/start/inlineScript";

const PREFETCH_GLOBAL = "__phaseoPrefetch";

type PrefetchPath = `/api/_web/${string}`;

const pushed = new WeakMap<object, Set<string>>();

/** Server render: start fetching `path` in the browser as soon as the HTML arrives. */
export function prefetchFromStream(router: unknown, path: PrefetchPath): void {
	if (typeof window !== "undefined" || !router || typeof router !== "object") return;
	let paths = pushed.get(router);
	if (!paths) pushed.set(router, (paths = new Set()));
	if (paths.has(path)) return;
	paths.add(path);
	const key = scriptLiteral(path);
	pushStreamScript(
		router,
		`(()=>{const p=fetch(${key},{credentials:"omit",headers:{Accept:"application/json"}}).then(r=>{if(!r.ok)throw new Error("Prefetch "+r.status);return r.json()});p.catch(()=>{});(self.${PREFETCH_GLOBAL}||(self.${PREFETCH_GLOBAL}={}))[${key}]=p})()`,
	);
}

/** Browser: the stream's response for `path`, once; undefined when there is none. */
export function takeStreamPrefetch<T>(path: string): Promise<T> | undefined {
	if (typeof window === "undefined") return undefined;
	const pending = (globalThis as Record<string, unknown>)[PREFETCH_GLOBAL] as Record<string, Promise<T>> | undefined;
	if (!pending || !Object.hasOwn(pending, path)) return undefined;
	const response = pending[path];
	delete pending[path];
	return response;
}
