import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    store: new Map<string, string>(), rows: [] as any[], error: null as any, count: null as number | null,
    reads: vi.fn(), writes: vi.fn(), exact: vi.fn(), background: [] as Promise<unknown>[],
}));
vi.mock("@/runtime/env", () => ({
    getBindingsIfConfigured: () => null,
    dispatchBackground: (p: Promise<unknown>) => state.background.push(p),
    getCache: () => ({
        get: async (k: string) => state.store.get(k) ?? null,
        put: async (k: string, v: string) => { state.writes(k, v); state.store.set(k, v); },
        delete: async (k: string) => { state.store.delete(k); },
    }),
    getSupabaseAdmin: () => ({ from: () => {
        const q: any = { select: () => q, eq: () => q,
            limit: async () => { state.reads(); return { data: structuredClone(state.rows), error: state.error, count: state.count ?? state.rows.length }; },
            maybeSingle: async () => { state.exact(); return { data: structuredClone(state.rows[0] ?? null), error: state.error }; },
        }; return q;
    } }),
}));
const args = { workspaceId: "a", model: "public/model" };
const row = () => ({ id: "private-1", workspace_id: "a", model_id: "public/model", enc_value: "ciphertext", enc_iv: "iv", enc_tag: "tag", upstream_model_id: "old" });
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(100_000); state.store.clear(); state.rows = []; state.error = null; state.count = null; state.reads.mockClear(); state.exact.mockClear(); state.writes.mockClear(); state.background = []; });
afterEach(async () => { await Promise.all(state.background); vi.useRealTimers(); });

describe("workspace private route cache", () => {
    it("uses the context version and bypasses snapshots when that lookup failed", async () => {
        const { loadPrivateRouteRow, privateRouteCacheKey } = await import("./privateModelCache");
        await loadPrivateRouteRow({ ...args, versionLookup: Promise.resolve("v42") });
        expect(state.store.has(privateRouteCacheKey("a", "v42"))).toBe(true);
        state.rows = [row()];
        expect(await loadPrivateRouteRow({ ...args, versionLookup: Promise.resolve(null) })).toEqual(row());
        expect(state.exact).toHaveBeenCalledTimes(1);
    });

    it("coalesces misses and shares complete absence across keys and models", async () => {
        const { loadPrivateRouteRow } = await import("./privateModelCache");
        expect(await Promise.all(Array.from({ length: 20 }, () => loadPrivateRouteRow(args)))).toEqual(Array(20).fill(null));
        await vi.advanceTimersByTimeAsync(6_000);
        expect(await loadPrivateRouteRow({ ...args, model: "another/public" })).toBeNull();
        expect(state.reads).toHaveBeenCalledTimes(1);
        expect(state.exact).not.toHaveBeenCalled();
        expect(state.writes).toHaveBeenCalledTimes(1);
    });
    it("uses KV on a different isolate without another database lookup", async () => {
        await (await import("./privateModelCache")).loadPrivateRouteRow(args);
        await Promise.all(state.background); vi.resetModules();
        expect(await (await import("./privateModelCache")).loadPrivateRouteRow(args)).toBeNull();
        expect(state.reads).toHaveBeenCalledTimes(1);
    });
    it("returns isolated copies of encrypted rows; invalidation refreshes rotation and deletion", async () => {
        state.rows = [row()];
        const c = await import("./privateModelCache");
        const first = await c.loadPrivateRouteRow(args); first!.upstream_model_id = "mutated";
        expect((await c.loadPrivateRouteRow(args))!.upstream_model_id).toBe("old");
        state.rows[0].upstream_model_id = "rotated";
        await c.invalidatePrivateRoutes("a");
        expect((await c.loadPrivateRouteRow(args))!.upstream_model_id).toBe("rotated");
        state.rows = []; await c.invalidatePrivateRoutes("a");
        expect(await c.loadPrivateRouteRow(args)).toBeNull();
    });
    it("does not renew an old KV snapshot and fails closed after expiry", async () => {
        state.rows = [row()]; const c = await import("./privateModelCache");
        await c.loadPrivateRouteRow(args); await Promise.all(state.background);
        state.error = { message: "database unavailable" };
        await vi.advanceTimersByTimeAsync(c.PRIVATE_ROUTE_MAX_AGE_MS + 1);
        await expect(c.loadPrivateRouteRow(args)).rejects.toThrow("private_model_lookup_unavailable");
        expect(state.reads).toHaveBeenCalledTimes(2);
        state.error = null; state.rows = [];
        expect(await c.loadPrivateRouteRow(args)).toBeNull();
    });
    it("never accepts another workspace's cached record", async () => {
        const c = await import("./privateModelCache");
        state.store.set(c.privateRouteCacheKey("b", "v0"), JSON.stringify({ version: 2, workspaceId: "a", workspaceVersion: "v0", checkedAt: Date.now(), rows: [row()] }));
        expect(await c.loadPrivateRouteRow({ ...args, workspaceId: "b" })).toBeNull();
        expect(state.reads).toHaveBeenCalledTimes(1);
    });
    it("never treats partial listings as absence or persists them", async () => {
        state.count = 2;
        const c = await import("./privateModelCache");
        expect(await c.loadPrivateRouteRow(args)).toBeNull();
        expect(state.exact).toHaveBeenCalledTimes(1);
        expect(state.writes).not.toHaveBeenCalled();
    });
    it("invalidating a pending cache load cannot return the pre-edit snapshot", async () => {
        state.rows = [row()]; const c = await import("./privateModelCache");
        let invalidated: Promise<void> | undefined;
        // The load reads the pre-edit row; the edit then commits and invalidates before the read returns.
        state.reads.mockImplementationOnce(() => queueMicrotask(() => {
            state.rows = []; invalidated = c.invalidatePrivateRoutes("a");
        }));
        expect(await c.loadPrivateRouteRow(args)).toBeNull();
        await invalidated;
        // Only the version bump is written, never the pre-edit snapshot.
        expect(state.writes).not.toHaveBeenCalledWith(expect.stringContaining("private-routes"), expect.anything());
    });
    it("keeps a snapshot past the old 60 s bound until the workspace version moves", async () => {
        state.rows = [row()];
        const c = await import("./privateModelCache");
        await c.loadPrivateRouteRow(args); await Promise.all(state.background);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(await c.loadPrivateRouteRow(args)).toMatchObject({ id: "private-1" });
        expect(state.reads).toHaveBeenCalledTimes(1);

        // Another location bumps the version (the publication drain, after an edit).
        state.rows[0].upstream_model_id = "edited";
        state.store.set("gateway:workspace-policy-version:a", String(Date.now()));
        await vi.advanceTimersByTimeAsync(31_000); // past the shared version copy
        expect((await c.loadPrivateRouteRow(args))!.upstream_model_id).toBe("edited");
        expect(state.reads).toHaveBeenCalledTimes(2);
    });
    it("reads the database when the workspace version cannot be read", async () => {
        state.rows = [row()];
        const c = await import("./privateModelCache");
        const policy = await import("./workspacePolicy");
        const spy = vi.spyOn(policy, "getWorkspacePolicyVersionToken").mockResolvedValue(null);
        try {
            expect(await c.loadPrivateRouteRow(args)).toMatchObject({ id: "private-1" });
        } finally {
            spy.mockRestore();
        }
        expect(state.exact).toHaveBeenCalledTimes(1);
        expect(state.writes).not.toHaveBeenCalled();
    });
    it("shares only the empty snapshot through the location cache, never encrypted rows", async () => {
        const located = new Map<string, string>();
        (globalThis as any).caches = { default: {
            match: async (request: Request) => located.has(request.url) ? new Response(located.get(request.url)) : undefined,
            put: async (request: Request, response: Response) => { located.set(request.url, await response.text()); },
        } };
        try {
            const c = await import("./privateModelCache");
            await c.loadPrivateRouteRow(args); await Promise.all(state.background);
            // The location cache also holds the shared workspace version; count the snapshots.
            const snapshots = () => [...located.values()].filter((value) => value.includes("\"rows\""));
            expect(snapshots()).toHaveLength(1);
            expect(JSON.parse(snapshots()[0]).rows).toEqual([]);
            // A fresh isolate with an empty KV still finds the shared absence without the database.
            state.store.clear(); vi.resetModules();
            expect(await (await import("./privateModelCache")).loadPrivateRouteRow(args)).toBeNull();
            expect(state.reads).toHaveBeenCalledTimes(1);

            located.clear(); state.store.clear(); state.rows = [row()]; vi.resetModules();
            await (await import("./privateModelCache")).loadPrivateRouteRow({ ...args, workspaceId: "a" });
            await Promise.all(state.background);
            expect([...located.values()].some((value) => value.includes("ciphertext"))).toBe(false);
        } finally {
            delete (globalThis as any).caches;
        }
    });
    it("invalidation moves past this location's shared absence so a first private model is seen at once", async () => {
        const located = new Map<string, string>();
        (globalThis as any).caches = { default: {
            match: async (request: Request) => located.has(request.url) ? new Response(located.get(request.url)) : undefined,
            put: async (request: Request, response: Response) => { located.set(request.url, await response.text()); },
            delete: async (request: Request) => located.delete(request.url),
        } };
        try {
            const c = await import("./privateModelCache");
            expect(await c.loadPrivateRouteRow(args)).toBeNull();
            await Promise.all(state.background);
            expect([...located.values()].filter((value) => value.includes("\"rows\""))).toHaveLength(1);

            state.rows = [row()];
            await c.invalidatePrivateRoutes("a");
            // The old absence stays under the old version, which no reader asks for any more.
            expect(await c.loadPrivateRouteRow(args)).toMatchObject({ id: "private-1" });
        } finally {
            delete (globalThis as any).caches;
        }
    });
    it("a shared-absence write still in flight cannot restore an invalidated workspace", async () => {
        const located = new Map<string, string>();
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        (globalThis as any).caches = { default: {
            match: async (request: Request) => located.has(request.url) ? new Response(located.get(request.url)) : undefined,
            put: async (request: Request, response: Response) => { const body = await response.text(); await held; located.set(request.url, body); },
            delete: async (request: Request) => located.delete(request.url),
        } };
        try {
            const c = await import("./privateModelCache");
            expect(await c.loadPrivateRouteRow(args)).toBeNull();
            state.rows = [row()];
            const invalidated = c.invalidatePrivateRoutes("a");
            release();
            await invalidated;
            await Promise.all(state.background);
            vi.resetModules();
            expect(await (await import("./privateModelCache")).loadPrivateRouteRow(args)).toMatchObject({ id: "private-1" });
        } finally {
            delete (globalThis as any).caches;
        }
    });
    it("honors explicit bypass and does not cache errors", async () => {
        const c = await import("./privateModelCache"); state.error = {};
        await expect(c.loadPrivateRouteRow(args)).rejects.toThrow();
        state.error = null; state.rows = [row()];
        expect(await c.loadPrivateRouteRow({ ...args, disableCache: true })).toMatchObject(row());
        expect(state.writes).not.toHaveBeenCalled();
    });
});
