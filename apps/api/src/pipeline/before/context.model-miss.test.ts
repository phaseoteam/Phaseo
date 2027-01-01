import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A request for a model this key has not used yet: the workspace and key data are cached, only
// the model's routes and prices are not. The workspace RPC must not run again for it.

const state = vi.hoisted(() => ({
    rpc: vi.fn(), from: vi.fn(), store: new Map<string, string>(),
    puts: [] as Array<{ key: string; ttl: number | undefined }>,
    background: [] as Promise<unknown>[],
    wallet: { balance_nanos: 9_000_000_000, reserved_nanos: 0 },
    /** KV reads of keys with these prefixes fail (a version counter that cannot be read). */
    failingPrefixes: [] as string[],
    reads: [] as string[],
}));
vi.mock("@/runtime/env", () => ({
    getBindingsIfConfigured: () => ({ GATEWAY_CONTEXT_BUNDLE_ENABLED: "true" }),
    getCache: () => ({
        get: async (key: string | string[]) => {
            const keys = Array.isArray(key) ? key : [key];
            state.reads.push(...keys);
            if (keys.some(entry => state.failingPrefixes.some(prefix => entry.startsWith(prefix)))) throw new Error("KV unavailable");
            return Array.isArray(key)
                ? new Map(key.flatMap(entry => state.store.has(entry) ? [[entry, state.store.get(entry)!] as const] : []))
                : state.store.get(key) ?? null;
        },
        put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
            state.puts.push({ key, ttl: options?.expirationTtl });
            state.store.set(key, value);
        },
        delete: async (key: string) => { state.store.delete(key); },
    }),
    getSupabaseAdmin: () => ({ rpc: state.rpc, from: state.from }),
    dispatchBackground: (promise: Promise<unknown>) => { state.background.push(promise.catch(() => undefined)); },
}));
vi.mock("./privateModelCache", () => ({ loadPrivateRouteRow: async () => null }));
vi.mock("@pipeline/pricing", () => ({ loadPriceCard: async () => null }));
vi.mock("@pipeline/byok/decrypt", () => ({
    decryptBYOK: async () => new TextEncoder().encode("test-secret"),
    bytesToString: (bytes: Uint8Array) => new TextDecoder().decode(bytes),
}));

const WORKSPACE = "workspace-a";
const KEY = "key-a";
const call = (model: string, overrides: Record<string, unknown> = {}) =>
    ({ workspaceId: WORKSPACE, apiKeyId: KEY, model, endpoint: "responses", ...overrides });

function snapshot(model: string, at: number, endpoints: string[]) {
    const resolved = aliases.get(model) ?? model;
    const provider = resolved.split("/")[0];
    return {
        version: 1, model, resolvedModel: resolved, endpoints,
        checkedAt: at, expiresAt: at + 300_000,
        variants: endpoints.map(endpoint => ({
            endpoint,
            pricing: { [provider]: { provider, model, endpoint, effective_from: null, effective_to: null, currency: "USD", version: "v1", rules: [] } },
            providers: [{
                provider_id: provider, api_model_id: resolved, provider_model_slug: "upstream", pricing_key: provider,
                model_status: "active", capability_status: "active", input_modalities: ["text"], output_modalities: ["text"],
                capability_params: {}, supports_endpoint: true, base_weight: 1, byok_meta: [],
            }],
        })),
        providerRows: [{ provider_slug: provider, status: "active", routing_enabled: true, zero_data_retention: true }],
        routeModes: [{ provider_slug: provider, credential_mode: "managed_and_byok" }],
        revision: "r1", boundaryAt: null,
    };
}

// Enabled aliases (alias_slug -> model_slug) as the database holds them now.
const aliases = new Map<string, string>();
const resolutionReads: string[] = [];
let keyLimit: Record<string, unknown> = { ok: true, reason: null, buckets: null };
function bundle(params: Record<string, any>) {
    return { data: {
        context: {
            workspace_id: params.workspace_id, resolved_model: aliases.get(params.model) ?? params.model,
            key_ok: { ok: true }, key_limit_ok: keyLimit,
            credit_ok: { ok: true, balance_nanos: 9_000_000_000 },
            team_enrichment: null, key_enrichment: null,
            providers: [], pricing: {},
        },
        byok: { anthropic: [{ id: "byok-1", fingerprint_sha256: "fp", key_version: 1 }] },
        settings: { routing_mode: "price", privacy_zdr_only: false },
        billingMode: "wallet", catalog: null,
    }, error: null };
}

const rpcCalls = (name: string) => state.rpc.mock.calls.filter(entry => entry[0] === name);
async function drain() {
    while (state.background.length) await Promise.all(state.background.splice(0));
}

beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-04T12:00:00Z"));
    state.store.clear(); state.puts = []; state.background = []; state.failingPrefixes = []; state.reads = [];
    state.store.set(`gateway:keyver:id:${KEY}`, "1");
    keyLimit = { ok: true, reason: null, buckets: null };
    aliases.clear(); resolutionReads.length = 0;
    state.rpc.mockReset().mockImplementation(async (name: string, params: Record<string, any>) => {
        if (name === "gateway_fetch_request_context_bundle") return bundle(params);
        if (name === "gateway_fetch_public_catalog_at") return { data: snapshot(params.p_model, Date.parse(params.p_at), params.p_endpoints), error: null };
        throw new Error(`Unexpected RPC: ${name}`);
    });
    state.from.mockReset().mockImplementation((table: string) => {
        if (table === "wallets") {
            const query: any = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: state.wallet, error: null }) };
            return query;
        }
        if (table === "v2_model_aliases" || table === "v2_model_provider_routes") {
            // resolveRequestedModel: the alias row read now, and no provider-scoped route rows.
            resolutionReads.push(table);
            const filters: Record<string, unknown> = {};
            const result = () => ({
                data: table === "v2_model_aliases" && aliases.has(String(filters.alias_slug)) ? [{ model_slug: aliases.get(String(filters.alias_slug)) }] : [],
                error: null,
            });
            const query: any = {
                select: () => query, not: () => query, limit: () => query,
                eq: (column: string, value: unknown) => { filters[column] = value; return query; },
                then: (resolve: (value: unknown) => unknown) => resolve(result()),
            };
            return query;
        }
        if (table === "byok_keys") {
            // BYOK hydration of the key ids in the (cached or loaded) metadata.
            const result = { data: [{ id: "byok-1", provider_id: "anthropic", fingerprint_sha256: "fp", key_version: 1, enabled: true }], error: null };
            const query: any = { select: () => query, eq: () => query, in: () => query, then: (resolve: (value: unknown) => unknown) => resolve(result) };
            return query;
        }
        throw new Error(`Unexpected table: ${table}`);
    });
});
afterEach(() => { vi.useRealTimers(); });

describe("context for a model the key has not used yet", () => {
    it("loads only the model's catalogue entry, not the workspace RPC", async () => {
        const { fetchGatewayContext } = await import("./context");
        const first = await fetchGatewayContext(call("openai/model-a"));
        await drain();
        expect(first.contextTelemetry?.cacheStatus).toBe("miss");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(1);

        const second = await fetchGatewayContext(call("anthropic/model-b"));
        await drain();
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(1);
        expect(rpcCalls("gateway_fetch_public_catalog_at").map(entry => entry[1].p_model)).toEqual(["openai/model-a", "anthropic/model-b"]);
        expect(second.contextTelemetry).toMatchObject({ cacheStatus: "model_miss", missReason: "model" });
        expect(state.reads.some(key => key.includes("workspace-bundle"))).toBe(false);
        expect(second.resolvedModel).toBe("anthropic/model-b");
        expect(second.providers.map(provider => provider.providerId)).toEqual(["anthropic"]);
        // Workspace data: BYOK metadata from the cached workspace part, settings and account data from the cached entries.
        expect(second.providers[0].byokMeta).toEqual([expect.objectContaining({ id: "byok-1" })]);
        expect(second.teamSettings?.routingMode).toBe("price");
        expect(second.key).toEqual(first.key);
        expect(second.keyLimit).toEqual(first.keyLimit);
        expect(second.credit).toEqual(first.credit);
        expect(second.keyEnrichment).toEqual(first.keyEnrichment);

        // The model's routes are cached now: a full hit.
        const third = await fetchGatewayContext(call("anthropic/model-b"));
        expect(third.contextTelemetry?.cacheStatus).toBe("hit");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(1);
    });

    it("resolves the model now, so an alias edit is picked up as on a full load even when the catalogue copy is stale", async () => {
        const { fetchGatewayContext } = await import("./context");
        state.store.set("gateway:keyver:id:key-b", "7"); // its own version token, so no shared static entry
        aliases.set("lab/alias", "openai/target-1");
        // Key A caches the catalogue snapshot for the alias (pointing at target-1).
        const before = await fetchGatewayContext(call("lab/alias")); await drain();
        expect(before.resolvedModel).toBe("openai/target-1");
        // Key B has its workspace data cached but has not used the alias yet.
        await fetchGatewayContext(call("openai/model-a", { apiKeyId: "key-b" })); await drain();

        // The alias is edited. Nothing invalidates the cached catalogue snapshot yet.
        aliases.set("lab/alias", "anthropic/target-2");
        const catalogueReads = rpcCalls("gateway_fetch_public_catalog_at").length;
        const after = await fetchGatewayContext(call("lab/alias", { apiKeyId: "key-b" })); await drain();
        expect(after.contextTelemetry?.cacheStatus).toBe("model_miss");
        expect(after.resolvedModel).toBe("anthropic/target-2");
        expect(after.providers.map(provider => provider.providerId)).toEqual(["anthropic"]);
        // The stale snapshot was replaced by an authoritative reload, as on the RPC path.
        expect(rpcCalls("gateway_fetch_public_catalog_at").length).toBe(catalogueReads + 1);
        expect(resolutionReads).toContain("v2_model_aliases");
        // Only the first request of each key ran the workspace RPC.
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
    });

    it("fails like the workspace RPC when the model cannot be resolved", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        const from = state.from.getMockImplementation()!;
        state.from.mockImplementation((table: string) => {
            if (table !== "v2_model_aliases") return from(table);
            const query: any = { select: () => query, eq: () => query, not: () => query, limit: () => query,
                then: (resolve: (value: unknown) => unknown) => resolve({ data: null, error: { message: "timeout" } }) };
            return query;
        });
        await expect(fetchGatewayContext(call("anthropic/model-b"))).rejects.toThrow("gateway_model_resolution_failed");
    });

    it("gives the same context as a full load of that model", async () => {
        let mod = await import("./context");
        await mod.fetchGatewayContext(call("openai/model-a")); await drain();
        const viaMiss = await mod.fetchGatewayContext(call("anthropic/model-b")); await drain();
        expect(viaMiss.contextTelemetry?.cacheStatus).toBe("model_miss");

        vi.resetModules(); state.store.clear(); state.store.set(`gateway:keyver:id:${KEY}`, "1");
        mod = await import("./context");
        const full = await mod.fetchGatewayContext(call("anthropic/model-b")); await drain();
        expect(full.contextTelemetry?.cacheStatus).toBe("miss");
        const strip = ({ contextTelemetry: _telemetry, endpoint: _endpoint, ...rest }: any) => rest;
        const comparable = (value: any) => ({ ...strip(value), teamSettings: undefined });
        expect(comparable(viaMiss)).toEqual(comparable(full));
        // A cache hit uses the cached dynamic entry's settings too; those match the full load's.
        expect(viaMiss.teamSettings).toMatchObject({ routingMode: full.teamSettings?.routingMode, billingMode: full.teamSettings?.billingMode });
    });

    it("loads everything again after a key or workspace version bump", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        state.store.set(`gateway:keyver:id:${KEY}`, "2");
        vi.setSystemTime(Date.now() + 31_000); // past the isolate copy of the key version
        const next = await fetchGatewayContext(call("anthropic/model-b"));
        expect(next.contextTelemetry?.cacheStatus).toBe("miss");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
    });

    it("does not reuse the workspace part after a workspace version bump (key or budget change: trigger, drain, bump)", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        const written = [...state.store.keys()].filter(key => key.startsWith("gateway:workspace-bundle:"));
        expect(written).toHaveLength(1);
        // bumpWorkspacePolicyVersion writes a clock-based counter.
        state.store.set(`gateway:workspace-policy-version:${WORKSPACE}`, String(Date.now()));
        vi.setSystemTime(Date.now() + 31_000); // past the isolate copy of the workspace version
        state.reads = [];
        const next = await fetchGatewayContext(call("anthropic/model-b")); await drain();
        expect(next.contextTelemetry?.cacheStatus).toBe("miss");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
        expect(state.reads).not.toContain(written[0]);
        // A fresh entry is written under the new version.
        expect([...state.store.keys()].filter(key => key.startsWith("gateway:workspace-bundle:"))).toHaveLength(2);
    });

    it.each([
        ["key", "gateway:keyver:"],
        ["workspace", "gateway:workspace-policy-version:"],
    ])("neither reads nor writes any cached context when the %s version cannot be read", async (_label, prefix) => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        vi.setSystemTime(Date.now() + 31_000); // past the isolate copies of both versions
        state.failingPrefixes = [prefix];
        state.reads = []; state.puts = [];
        const next = await fetchGatewayContext(call("anthropic/model-b")); await drain();
        expect(next.contextTelemetry?.cacheStatus).toBe("miss");
        expect(next.resolvedModel).toBe("anthropic/model-b");
        // The source of truth decides: the full workspace RPC runs, as on main.
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
        expect(state.reads.filter(key => /^gateway:(workspace-bundle|dynamic|static):/.test(key))).toEqual([]);
        expect(state.puts.filter(entry => /^gateway:(workspace-bundle|dynamic|static):/.test(entry.key))).toEqual([]);
    });

    it("never uses it for a key with a spend cap or a workspace budget", async () => {
        const bucket = (requestsLimit: number) => ({ window_start: "2026-11-04T00:00:00Z", requests_used: 0, requests_limit: requestsLimit, cost_used_nanos: 0, cost_limit_nanos: 0 });
        keyLimit = { ok: true, reason: null, buckets: { daily: bucket(10), weekly: bucket(0), monthly: bucket(0) } };
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        expect([...state.store.keys()].some(key => key.startsWith("gateway:workspace-bundle:"))).toBe(false);
        const next = await fetchGatewayContext(call("anthropic/model-b"));
        expect(next.contextTelemetry?.cacheStatus).toBe("miss");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
    });

    it("refreshes a missing credit snapshot from the wallet, as a cache hit does", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        state.store.delete(`gateway:credit:${WORKSPACE}`);
        state.wallet = { balance_nanos: 50_000_000, reserved_nanos: 0 };
        const next = await fetchGatewayContext(call("anthropic/model-b"));
        expect(next.contextTelemetry?.cacheStatus).toBe("model_miss");
        expect(next.credit).toMatchObject({ ok: false, reason: "insufficient_funds" });
        expect(state.from).toHaveBeenCalledWith("wallets");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(1);
        state.wallet = { balance_nanos: 9_000_000_000, reserved_nanos: 0 };
    });

    it("stops using the workspace part a minute before it expires, and caps the routes' lifetime by it", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        const workspacePut = state.puts.find(entry => entry.key.startsWith("gateway:workspace-bundle:v1:default:workspace-a:key-a:"));
        expect(workspacePut?.ttl).toBe(300);

        vi.setSystemTime(Date.now() + 200_000);
        await fetchGatewayContext(call("anthropic/model-b")); await drain();
        const staticPut = state.puts.find(entry => entry.key.includes(":responses:anthropic/model-b"));
        expect(staticPut?.ttl).toBe(100);

        vi.setSystemTime(Date.now() + 41_000);
        const late = await fetchGatewayContext(call("google/model-c"));
        expect(late.contextTelemetry?.cacheStatus).toBe("miss");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
    });

    it("is not used when the request bypasses the cache", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(call("openai/model-a")); await drain();
        const bypass = await fetchGatewayContext(call("anthropic/model-b", { disableCache: true }));
        expect(bypass.contextTelemetry?.cacheStatus).toBe("bypass");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
    });
});

describe("versioned context in Worker memory", () => {
    const args = call("openai/model-a");
    const creditKey = `gateway:credit:${WORKSPACE}`;

    it("reads the workspace once across model switches but checks credit every time", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(args); await drain();
        vi.setSystemTime(Date.now() + 31_000);
        state.reads = [];
        for (let i = 0; i < 10; i++) {
            if (i === 1) {
                const snapshot = JSON.parse(state.store.get(creditKey)!);
                snapshot.credit.balanceNanos = 0;
                snapshot.credit.ok = false;
                state.store.set(creditKey, JSON.stringify(snapshot));
            }
            const result = await fetchGatewayContext(call(`openai/switch-${i}`));
            await drain();
            expect(result.contextTelemetry?.cacheStatus).toBe("model_miss");
            expect(result.credit.ok).toBe(i === 0);
        }
        expect(state.reads.filter(key => key === creditKey)).toHaveLength(10);
        expect(state.reads.filter(key => key.startsWith("gateway:workspace-bundle:"))).toHaveLength(1);
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(1);
    });

    it("never slides the 30s local cap or the original workspace freshness cutoff", async () => {
        const { fetchGatewayContext } = await import("./context");
        const start = Date.now();
        await fetchGatewayContext(args); await drain();
        const key = [...state.store.keys()].find(key => key.startsWith("gateway:workspace-bundle:"))!;
        const switchAt = async (ms: number, reads: number, status = "model_miss") => {
            vi.setSystemTime(start + ms);
            state.reads = [];
            const result = await fetchGatewayContext(call(`openai/model-${ms}`));
            await drain();
            expect(result.contextTelemetry?.cacheStatus).toBe(status);
            expect(state.reads.filter(entry => entry === key)).toHaveLength(reads);
        };
        await switchAt(31_000, 1);
        await switchAt(60_999, 0);
        await switchAt(61_000, 1);
        await switchAt(239_998, 1);
        await switchAt(239_999, 0);
        await switchAt(240_000, 1); // Exactly 60s left is still usable from KV.
        await switchAt(240_001, 1, "miss");
    });

    it.each(["malformed", "other workspace", "future", "unavailable"])("falls back on %s workspace KV data", async reason => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(args); await drain();
        vi.setSystemTime(Date.now() + 31_000);
        const key = [...state.store.keys()].find(key => key.startsWith("gateway:workspace-bundle:"))!;
        const bundle = JSON.parse(state.store.get(key)!);
        if (reason === "unavailable") state.failingPrefixes = [key];
        if (reason === "malformed") state.store.set(key, "{");
        if (reason === "other workspace") state.store.set(key, JSON.stringify({ ...bundle, workspaceId: "other" }));
        if (reason === "future") state.store.set(key, JSON.stringify({ ...bundle, at: Date.now() + 1 }));
        const result = await fetchGatewayContext(call("openai/model-b"));
        await drain();
        expect(state.reads).toContain(key);
        expect(result.contextTelemetry?.cacheStatus).toBe("miss");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
    });

    it.each(["responses", "chat.completions", "text.generate"])("reads only credit for 100 warm %s calls and isolates mutations", async endpoint => {
        const args = call("openai/model-a", { endpoint });
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(args);
        await drain();
        expect(state.reads.some(key => key.startsWith("gateway:workspace-bundle:"))).toBe(false);
        state.reads = [];
        state.rpc.mockClear();
        for (let i = 0; i < 100; i++) {
            const result = await fetchGatewayContext(args);
            expect(result.contextTelemetry?.cacheStatus).toBe("hit");
            expect(result.providers).toHaveLength(1);
            expect(result.key.ok).toBe(true);
            result.providers.length = 0;
            result.key.ok = false;
        }
        expect(state.reads).toEqual(Array(100).fill(creditKey));
        expect(state.rpc).not.toHaveBeenCalled();
    });

    it("observes a credit update and a wallet invalidation while both segments are hot", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(args);
        await drain();
        const snapshot = JSON.parse(state.store.get(creditKey)!);
        snapshot.credit.balanceNanos = 0;
        snapshot.credit.ok = false;
        state.store.set(creditKey, JSON.stringify(snapshot));
        expect((await fetchGatewayContext(args)).credit.ok).toBe(false);
        state.store.delete(creditKey);
        const refreshed = await fetchGatewayContext(args);
        expect(refreshed.contextTelemetry?.cacheStatus).toBe("credit_refresh");
        expect(state.from).toHaveBeenCalledWith("wallets");
        expect(refreshed.credit.ok).toBe(true);
    });

    it.each(["key", "workspace"])("uses a new %s version even when the previous entry is still hot", async scope => {
        const { fetchGatewayContext } = await import("./context");
        const { setKeyVersion } = await import("@core/kv");
        await fetchGatewayContext(args);
        await drain();
        vi.setSystemTime(Date.now() + 31_000);
        expect((await fetchGatewayContext(call("openai/model-b"))).contextTelemetry?.cacheStatus).toBe("model_miss");
        await drain();
        if (scope === "key") await setKeyVersion("id", KEY, 2);
        else await (await import("./workspacePolicy")).bumpWorkspacePolicyVersion(WORKSPACE);
        expect((await fetchGatewayContext(args)).contextTelemetry?.cacheStatus).toBe("miss");
        expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(2);
    });

    it.each(["cacheExpiresAt", "publicCatalogExpiresAt"])("never extends %s when promoting a KV hit", async field => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(args);
        await drain();
        vi.setSystemTime(Date.now() + 31_000);
        const route = [...state.store.keys()].find(key => key.startsWith("gateway:static:"))!;
        const raw = JSON.parse(state.store.get(route)!);
        raw[field] = Date.now() + 500;
        state.store.set(route, JSON.stringify(raw));
        state.reads = [];
        expect((await fetchGatewayContext(args)).contextTelemetry?.cacheStatus).toBe("hit");
        expect(state.reads).toContain(route);
        state.reads = [];
        await fetchGatewayContext(args);
        expect(state.reads).toEqual([creditKey]);
        vi.setSystemTime(Date.now() + 500);
        expect((await fetchGatewayContext(args)).contextTelemetry?.cacheStatus).toBe("model_miss");
        expect(state.reads.some(key => key.startsWith("gateway:workspace-bundle:"))).toBe(true);
    });

    it("does not promote entries written before absolute deadlines were introduced", async () => {
        const { fetchGatewayContext } = await import("./context");
        await fetchGatewayContext(args);
        await drain();
        vi.setSystemTime(Date.now() + 31_000);
        const dynamic = [...state.store.keys()].find(key => key.startsWith("gateway:dynamic:"))!;
        const entry = JSON.parse(state.store.get(dynamic)!);
        delete entry.cacheExpiresAt;
        state.store.set(dynamic, JSON.stringify(entry));
        await fetchGatewayContext(args);
        state.reads = [];
        expect((await fetchGatewayContext(args)).contextTelemetry?.cacheStatus).toBe("hit");
        expect(state.reads).toEqual(expect.arrayContaining([dynamic, creditKey]));
    });
});

it("does not retry a failed wallet refresh through the full context RPC", async () => {
    const { fetchGatewayContext } = await import("./context");
    await fetchGatewayContext(call("openai/model-a"));
    await drain();
    state.store.delete("gateway:credit:" + WORKSPACE);
    const from = state.from.getMockImplementation()!;
    state.from.mockImplementation((table: string) => {
        if (table !== "wallets") return from(table);
        const query: any = { select: () => query, eq: () => query, maybeSingle: async () => ({
            status: 521, error: { message: "database unavailable" }, data: null,
        }) };
        return query;
    });
    await expect(fetchGatewayContext(call("openai/model-a"))).rejects.toThrow("gateway_database_unavailable");
    expect(rpcCalls("gateway_fetch_request_context_bundle")).toHaveLength(1);
});
