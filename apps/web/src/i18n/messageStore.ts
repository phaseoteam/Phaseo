// Where RootIntlProvider's messages live, and how a component makes sure the
// chunk it reads is there (see ./messageChunks for the chunk layout).
//
// Server: the provider holds the locale's whole catalogue, and each chunk a
// render reads is recorded once per request and added to the HTML stream as a
// script that starts fetching it, so the browser asks for exactly the page's
// chunks while its JavaScript downloads.
//
// Browser: the provider holds a tree that starts with empty split namespaces
// and fills in place as chunks arrive. A render that reads a missing chunk
// suspends until it has loaded; anywhere else (an event handler) the chunk
// starts loading and the read falls back. Once a chunk loads, the rest of its
// namespace loads while the browser is idle, so later strings are ready.
import * as React from "react";
import {
	chunkOf,
	MESSAGE_PREFETCH_GLOBAL,
	mergeChunk,
	messageChunkUrl,
	messagePrefetchSource,
	SPLIT_NAMESPACES,
} from "./messageChunks";

type MessageTree = Record<string, unknown>;

type PrefetchGlobal = { locale: string; need: (chunk: string) => Promise<unknown> };

type ClientStore = {
	locale: string;
	messages: MessageTree;
	loaded: Set<string>;
	pending: Map<string, TrackedPromise>;
	idleQueued: Set<string>;
};

/** The router's server-render hooks this module uses (internal to TanStack Router). */
type StreamingRouter = {
	serverSsr?: { hydrationScripts?: { pushSource?: (source: string) => boolean } };
};

const clientStores = new Map<string, ClientStore>();
const storeByTree = new WeakMap<object, ClientStore>();
const serverTrees = new WeakSet<object>();
const recordedChunks = new WeakMap<object, Set<string>>();

// ---- server -------------------------------------------------------------

/** Marks a server catalogue as RootIntlProvider's, so reads from it are recorded. */
export function registerServerMessages(messages: object): void {
	serverTrees.add(messages);
}

function recordChunk(router: StreamingRouter | undefined, chunk: string): void {
	if (!router) return;
	let chunks = recordedChunks.get(router);
	if (!chunks) recordedChunks.set(router, (chunks = new Set()));
	if (chunks.has(chunk)) return;
	chunks.add(chunk);
	router.serverSsr?.hydrationScripts?.pushSource?.(messagePrefetchSource(chunk));
}

// ---- browser ------------------------------------------------------------

/** The browser's message tree for a locale (one per locale per page load). */
export function getClientMessages(locale: string): MessageTree {
	let store = clientStores.get(locale);
	if (!store) {
		const messages: MessageTree = {};
		for (const namespace of SPLIT_NAMESPACES) messages[namespace] = {};
		store = { locale, messages, loaded: new Set(), pending: new Map(), idleQueued: new Set() };
		clientStores.set(locale, store);
		storeByTree.set(messages, store);
	}
	return store.messages;
}

function isLoaded(store: ClientStore, chunk: string): boolean {
	if (store.loaded.has(chunk)) return true;
	const dot = chunk.indexOf(".");
	return dot > 0 && store.loaded.has(chunk.slice(0, dot));
}

function prefetchGlobal(locale: string): PrefetchGlobal | undefined {
	const prefetch = (globalThis as Record<string, unknown>)[MESSAGE_PREFETCH_GLOBAL] as PrefetchGlobal | undefined;
	return prefetch?.locale === locale ? prefetch : undefined;
}

async function fetchChunk(locale: string, chunk: string): Promise<unknown> {
	const prefetch = prefetchGlobal(locale);
	if (prefetch) {
		try {
			return await prefetch.need(chunk);
		} catch {
			// Retried below.
		}
	}
	for (let attempt = 0; ; attempt++) {
		try {
			const response = await fetch(messageChunkUrl(locale, chunk), { credentials: "omit" });
			if (!response.ok) throw new Error(`Messages ${locale}/${chunk} returned ${response.status}`);
			return await response.json();
		} catch (error) {
			if (attempt >= 2) throw error;
			await new Promise((resolve) => setTimeout(resolve, 250 * 4 ** attempt));
		}
	}
}

/** A promise React's use() reads synchronously once settled (React checks these fields). */
type TrackedPromise = Promise<void> & { status?: "fulfilled"; value?: undefined };

function settledPromise(): TrackedPromise {
	return Object.assign(Promise.resolve(), { status: "fulfilled" as const, value: undefined });
}

function loadChunk(store: ClientStore, chunk: string): TrackedPromise {
	const existing = store.pending.get(chunk);
	if (existing) return existing;
	const promise: TrackedPromise = fetchChunk(store.locale, chunk).then(
		(value) => {
			mergeChunk(store.messages, chunk, value);
			store.loaded.add(chunk);
			Object.assign(promise, { status: "fulfilled", value: undefined });
			queueNamespace(store, chunk);
		},
		(error: unknown) => {
			store.pending.delete(chunk);
			throw error;
		},
	);
	store.pending.set(chunk, promise);
	return promise;
}

/** After a chunk of a split namespace loads, load the whole namespace while idle. */
function queueNamespace(store: ClientStore, chunk: string): void {
	const dot = chunk.indexOf(".");
	if (dot < 0) return;
	const namespace = chunk.slice(0, dot);
	if (store.idleQueued.has(namespace) || store.loaded.has(namespace)) return;
	store.idleQueued.add(namespace);
	const start = () => {
		const idle = (globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }).requestIdleCallback;
		const run = () => void loadChunk(store, namespace).catch(() => store.idleQueued.delete(namespace));
		if (idle) idle(run, { timeout: 10_000 });
		else setTimeout(run, 2_000);
	};
	if (typeof document === "undefined" || document.readyState === "complete") start();
	else window.addEventListener("load", start, { once: true });
}

type HooksDispatcher = { useState?: unknown; useReducer?: unknown };
const reactInternals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { H: HooksDispatcher | null } })
	.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

/**
 * Whether React is rendering a component right now, so `use()` may suspend it.
 * While a component renders, React's hooks dispatcher has a separate function
 * per hook; between renders it is unset or a stand-in whose hooks are all the
 * same function that throws. messageStore.test checks this against the
 * installed React; if React changes it, reads outside a loaded chunk fall back
 * instead of suspending.
 */
export function isRendering(): boolean {
	const dispatcher = reactInternals?.H;
	return dispatcher != null && dispatcher.useState !== dispatcher.useReducer;
}

// ---- shared -------------------------------------------------------------

/**
 * What a translation hook needs to make sure chunks are present: on the server
 * it records them, in the browser it loads them (suspending during render).
 * Undefined when the nearest provider is not RootIntlProvider's (tests, nested
 * providers with their own messages): those hold everything already.
 */
export type ChunkContext = { need: (chunk: string) => void };

export function chunkContextFor(messages: unknown, router: unknown): ChunkContext | undefined {
	if (!messages || typeof messages !== "object") return undefined;
	if (typeof window === "undefined") {
		if (!serverTrees.has(messages)) return undefined;
		return { need: (chunk) => recordChunk(router as StreamingRouter | undefined, chunk) };
	}
	const store = storeByTree.get(messages);
	if (!store) return undefined;
	return {
		need(chunk) {
			if (!isRendering()) {
				if (!isLoaded(store, chunk)) loadChunk(store, chunk).catch(() => {});
				return;
			}
			// Always use() during render, even once loaded: when a suspended
			// component is replayed, React restores its hook state inside use(),
			// so skipping the call on the replay breaks the hooks after it.
			if (isLoaded(store, chunk) && !store.pending.has(chunk)) store.pending.set(chunk, settledPromise());
			// eslint-disable-next-line react-hooks/rules-of-hooks -- only reached while a component renders (isRendering), called from the translation hooks.
			React.use(loadChunk(store, chunk) as Promise<void>);
		},
	};
}

/** The chunk for a message path read through a translator for `namespace`. */
export function chunkForKey(namespace: string | undefined, key: string): string | null {
	return chunkOf(namespace ? `${namespace}.${key}` : key);
}
