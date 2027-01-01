// Purpose: Runtime bindings and environment helpers.
// Why: Centralizes platform configuration.
// How: Reads bindings and exposes initialized clients.

// apps/api/src/runtime/env.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient, type GatewaySupabaseClient } from "./supabase-client";
import { createEgressMeter } from "./egress-meter";
import type { ResponseCacheStore } from "@/core/response-cache";

import { BINDING_KEYS } from "./env.binding-keys";
import { bundledBindingsToFill } from "./provider-key-bundle";
import type { GatewayBindings } from "./env.types";

export type { GatewayBindings, GatewayRuntime } from "./env.types";

type RuntimeState = {
    bindings: GatewayBindings;
    cache: KVNamespace;
    supabase: GatewaySupabaseClient;
};

let runtimeState: RuntimeState | null = null;
let runtimeActiveCount = 0;
let lastBindingsSnapshot: GatewayBindings | null = null;
let cachedSupabase: { url: string; key: string; client: GatewaySupabaseClient } | null = null;
type WaitUntilEntry = {
    id: number;
    handler: (promise: Promise<unknown>) => void;
};
const waitUntilEntries: WaitUntilEntry[] = [];
let nextWaitUntilEntryId = 0;
let waitUntilHandler: ((promise: Promise<unknown>) => void) | null = null;
// Background work must extend the lifetime of the request that started it:
// Workers cancel a request's pending I/O once its own context ends, so routing
// one request's billing/audit through another request's waitUntil can drop it.
const requestScope = new AsyncLocalStorage<{ waitUntil: (promise: Promise<unknown>) => void }>();
const TRUTHY_VALUES = new Set(["1", "true", "yes", "on"]);

function snapshotBindings(env: GatewayBindings): GatewayBindings {
    const snap: Partial<GatewayBindings> = {};
    for (const key of BINDING_KEYS) {
        const value = env[key];
        if (value !== undefined) {
            // Ensure we only retain primitive copies (avoid accidental mutation)
            const nextValue = typeof value === "string" ? `${value}` : value;
            (snap as Record<string, unknown>)[key] = nextValue;
        }
    }

    // Provider keys without a secret of their own arrive in GATEWAY_PROVIDER_KEYS (Cloudflare's
    // binding limit). Fill unset key bindings from it so every existing key lookup sees them.
    for (const [name, value] of bundledBindingsToFill(snap as Record<string, unknown>)) {
        (snap as Record<string, unknown>)[name] = value;
    }

    // Backward-compatible aliases used across scripts/docs/tests.
    if (!snap.KV && env.GATEWAY_CACHE) {
        snap.KV = env.GATEWAY_CACHE;
    }
    return Object.freeze(snap) as GatewayBindings;
}

function ensureRuntime(): RuntimeState {
    if (!runtimeState) throw new Error("Gateway runtime not configured");
    return runtimeState;
}

export function configureRuntime(env: GatewayBindings) {
    runtimeActiveCount += 1;
    if (runtimeState) return;

    const bindings = snapshotBindings(env);
    lastBindingsSnapshot = bindings;

    // Counts Supabase response bytes (private.supabase_egress_meter) to find egress drivers.
    const globalFetch: typeof fetch = async (input, init) => {
        const response = await egressMeter.fetch(input, init);
        flushSupabaseEgress(bindings.SUPABASE_URL, bindings.SUPABASE_SERVICE_ROLE_KEY);
        return response;
    };

    const reusable = cachedSupabase?.url === bindings.SUPABASE_URL && cachedSupabase.key === bindings.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseAdmin = reusable ? cachedSupabase!.client : createClient(bindings.SUPABASE_URL, bindings.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { fetch: globalFetch },
    });
    // This client has no user session or mutable request headers. Keep only one
    // configuration, and replace it immediately on URL/service-key rotation.
    cachedSupabase = { url: bindings.SUPABASE_URL, key: bindings.SUPABASE_SERVICE_ROLE_KEY, client: supabaseAdmin };

    runtimeState = { bindings, cache: bindings.GATEWAY_CACHE, supabase: supabaseAdmin };
}

const egressMeter = createEgressMeter(() => "gateway");

/** Writes this isolate's egress totals about once a minute, in the background; never throws. */
function flushSupabaseEgress(url: string, serviceKey: string) {
    const rows = egressMeter.takeIfDue();
    if (!rows || !url || !serviceKey) return;
    const write = fetch(new URL("rest/v1/rpc/record_supabase_egress", url.endsWith("/") ? url : `${url}/`), {
        method: "POST",
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ p_worker: "gateway", p_rows: rows }),
    }).then(async (response) => {
        if (!response.ok) console.warn("gateway_egress_meter_flush_failed", response.status);
        await response.body?.cancel();
    });
    captureBackgroundDispatcher()(write);
}

export function clearRuntime() {
    if (runtimeActiveCount > 0) {
        runtimeActiveCount -= 1;
    }

    if (runtimeActiveCount === 0) {
        runtimeState = null;
        waitUntilEntries.length = 0;
        waitUntilHandler = null;
    }
}

export function ensureRuntimeForBackground(): () => void {
    if (runtimeState) {
        configureRuntime(runtimeState.bindings);
        return () => clearRuntime();
    }
    if (!lastBindingsSnapshot) {
        throw new Error("Gateway runtime not configured");
    }
    configureRuntime(lastBindingsSnapshot);
    return () => clearRuntime();
}

/** Runs `fn` with `waitUntil` bound as the background dispatcher for everything it starts. */
export function runWithRequestScope<T>(
    waitUntil: ((promise: Promise<unknown>) => void) | undefined,
    fn: () => T,
): T {
    if (!waitUntil) return fn();
    return requestScope.run({ waitUntil }, fn);
}

export function setWaitUntil(handler?: (promise: Promise<unknown>) => void): () => void {
    if (!handler) {
        return () => { };
    }

    const entry: WaitUntilEntry = {
        id: ++nextWaitUntilEntryId,
        handler,
    };
    waitUntilEntries.push(entry);
    waitUntilHandler = handler;

    let released = false;
    return () => {
        if (released) return;
        released = true;
        const idx = waitUntilEntries.findIndex((item) => item.id === entry.id);
        if (idx !== -1) {
            waitUntilEntries.splice(idx, 1);
        }
        waitUntilHandler = waitUntilEntries.length ? waitUntilEntries[waitUntilEntries.length - 1].handler : null;
    };
}

export function getBindings(): GatewayBindings {
    return ensureRuntime().bindings;
}

export function getBindingsIfConfigured(): GatewayBindings | null {
	return runtimeState?.bindings ?? null;
}

export function isLocalTestingModeEnabled(bindings?: Partial<GatewayBindings> | null): boolean {
    const value = bindings?.GATEWAY_LOCAL_TESTING_MODE ?? ensureRuntime().bindings.GATEWAY_LOCAL_TESTING_MODE;
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return TRUTHY_VALUES.has(value.trim().toLowerCase());
    return false;
}

export function dispatchBackground(promise: Promise<unknown>) {
    // The process-wide stack is only a fallback for callers outside a request
    // scope (Durable Objects, scheduled jobs, tests).
    const handler = requestScope.getStore()?.waitUntil ?? waitUntilHandler;
    if (handler) {
        handler(promise.catch((err) => console.error(err)));
        return;
    }
    promise.catch((err) => console.error(err));
}

/**
 * The background dispatcher in effect now, for work that will be started after
 * the request's runtime is cleared (for example when a response body finishes
 * streaming). Falls back to running the promise unawaited.
 */
export function captureBackgroundDispatcher(): (promise: Promise<unknown>) => void {
    const handler = requestScope.getStore()?.waitUntil ?? waitUntilHandler;
    return (promise) => {
        if (handler) handler(promise.catch((err) => console.error(err)));
        else promise.catch((err) => console.error(err));
    };
}

export function getCache(): KVNamespace {
    return ensureRuntime().cache;
}

export function getSupabaseAdmin(): GatewaySupabaseClient {
    return ensureRuntime().supabase;
}

export function getResponseCache(): ResponseCacheStore | null {
    return null;
}

export function getByokKey(version: number): string {
    const bindings = getBindings();
    const raw =
        (bindings as any)[`BYOK_KMS_KEY_V${version}_B64`] ??
        (bindings as any)[`BYOK_KMS_KEY_V${version}`];

    if (!raw) throw new Error(`Missing BYOK key for version ${version}`);

    const s = String(raw).trim().replace(/^["']|["']$/g, "");
    return s.startsWith("base64:") ? s.slice(7) : s;
}

