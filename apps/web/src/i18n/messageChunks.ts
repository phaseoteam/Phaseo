// Browsers load the message catalogue in chunks rather than whole. Each large
// top-level namespace is split by its second-level key ("Catalogue.models",
// "SettingsUI.keys"); every other top-level namespace ("Auth", "CookieConsent")
// is one chunk. A chunk can also be a whole split namespace ("Catalogue"),
// which the browser fetches while idle so strings used later (toasts, dialogs,
// the next page) are already there.
//
// The server records the chunks a page renders and writes each into the HTML
// stream (see ./messageStore), so hydrating never waits on a request. A
// component that needs a chunk the browser lacks fetches it and waits (see
// useTranslations in ./react).

import { scriptLiteral } from "@/lib/start/inlineScript";

declare const __PHASEO_BUILD_ID__: string;

/** Top-level namespaces large enough to split by their second-level keys. */
export const SPLIT_NAMESPACES: ReadonlySet<string> = new Set(["Common", "Site", "Catalogue", "Content", "Product", "SettingsUI"]);

const CHUNK_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)?$/;

/**
 * The chunk holding a message path, or null when the path is a whole split
 * namespace (its messages are only known once a key below it is read).
 */
export function chunkOf(path: string): string | null {
	const dot = path.indexOf(".");
	const top = dot < 0 ? path : path.slice(0, dot);
	if (!SPLIT_NAMESPACES.has(top)) return top;
	if (dot < 0) return null;
	const next = path.indexOf(".", dot + 1);
	return next < 0 ? path : path.slice(0, next);
}

export function isChunkId(value: string): boolean {
	return CHUNK_PATTERN.test(value);
}

export function messageChunkUrl(locale: string, chunk: string): string {
	return `/api/i18n/${locale}/${chunk}?v=${__PHASEO_BUILD_ID__}`;
}

/** The messages of one chunk, or undefined when the catalogue has no such chunk. */
export function pickChunk(messages: Record<string, unknown>, chunk: string): unknown {
	const [top, key] = chunk.split(".");
	const namespace = Object.hasOwn(messages, top) ? messages[top] : undefined;
	if (key === undefined) return namespace;
	if (!SPLIT_NAMESPACES.has(top) || !namespace || typeof namespace !== "object") return undefined;
	return Object.hasOwn(namespace, key) ? (namespace as Record<string, unknown>)[key] : undefined;
}

/**
 * Copies a loaded chunk into a browser's message tree in place. Objects already
 * there are kept, because translators hold references to them.
 */
export function mergeChunk(messages: Record<string, unknown>, chunk: string, value: unknown): void {
	const [top, key] = chunk.split(".");
	if (key !== undefined) {
		const namespace = (messages[top] ??= {}) as Record<string, unknown>;
		if (!(key in namespace)) namespace[key] = value;
		return;
	}
	if (SPLIT_NAMESPACES.has(top) && value && typeof value === "object") {
		const namespace = (messages[top] ??= {}) as Record<string, unknown>;
		for (const [childKey, child] of Object.entries(value)) if (!(childKey in namespace)) namespace[childKey] = child;
		return;
	}
	if (!(top in messages)) messages[top] = value;
}

/** Name of the global the head script defines (see messageBootstrapScript). */
export const MESSAGE_PREFETCH_GLOBAL = "__phaseoMessages";

/**
 * Runs in <head> before the page body. The scripts the server adds to the
 * stream call `__phaseoMessages.put(chunk, messages)` for each chunk the page
 * rendered, and the client store reads `values` synchronously. `need(chunk)`
 * returns a chunk, fetching it once when the page did not include it.
 */
export function messageBootstrapScript(locale: string): string {
	const prefix = scriptLiteral(`/api/i18n/${locale}/`);
	const suffix = scriptLiteral(`?v=${__PHASEO_BUILD_ID__}`);
	return `(()=>{const r={},v={};self.${MESSAGE_PREFETCH_GLOBAL}={locale:${scriptLiteral(locale)},requests:r,values:v,put(c,m){v[c]=m},need(c){if(Object.hasOwn(v,c))return Promise.resolve(v[c]);return r[c]||(r[c]=fetch(${prefix}+c+${suffix},{credentials:"omit"}).then(s=>{if(!s.ok)throw new Error("Messages "+c+" returned "+s.status);return s.json()}))}}})()`;
}

/** The stream script that hands the browser one chunk the page rendered. */
export function messageInlineSource(chunk: string, messages: unknown): string {
	return `self.${MESSAGE_PREFETCH_GLOBAL}&&${MESSAGE_PREFETCH_GLOBAL}.put(${scriptLiteral(chunk)},${scriptLiteral(messages)})`;
}
