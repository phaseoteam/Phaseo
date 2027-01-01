import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type KeyRow = {
    ip_allowlist?: Array<{ label: string; address: string }>;
    id: string;
    workspace_id: string;
    status: string;
    hash: string;
    expires_at?: string | null;
	key_kind?: string | null;
	oauth_client_id?: string | null;
	oauth_user_id?: string | null;
	oauth_scopes?: string[] | null;
	oauth_resource?: string | null;
};

const runtime = vi.hoisted(() => {
    const store = new Map<string, string>();
    const backgroundTasks: Promise<unknown>[] = [];
    const dbRow = { value: null as KeyRow | null };
    const updatePayloads: Array<Record<string, unknown>> = [];
    const updateFilters: Array<Array<[string, unknown]>> = [];

    const maybeSingle = vi.fn(async () => ({
        data: dbRow.value,
        error: null,
    }));
	const authorizationMaybeSingle = vi.fn(async () => ({
		data: { scopes: ["gateway:access", "models:read"], revoked_at: null },
		error: null,
	}));
	const membershipMaybeSingle = vi.fn(async () => ({
		data: { workspace_id: "team_oauth" },
		error: null,
	}));
    const updateEq = vi.fn(async () => ({ error: null }));

    const cache = {
        get: vi.fn(async (key: string, type?: "text" | "json" | "arrayBuffer" | "stream") => {
            const value = store.get(key);
            if (value == null) return null;
            if (type === "json") return JSON.parse(value);
            return value;
        }),
        put: vi.fn(async (key: string, value: string) => {
            store.set(key, value);
        }),
        delete: vi.fn(async (key: string) => {
            store.delete(key);
        }),
    };

    const supabase = {
        from: vi.fn((table: string) => {
			if (table === "oauth_authorizations") {
				return {
					select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: authorizationMaybeSingle }) }) }) }),
					update: () => ({ eq: () => ({ eq: () => ({ eq: updateEq }) }) }),
				};
			}
			if (table === "workspace_members") {
				return {
					select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: membershipMaybeSingle }) }) }),
				};
			}
			if (table !== "keys") throw new Error(`Unexpected table: ${table}`);
            return {
                select: () => ({
                    eq: () => ({
                        maybeSingle,
                    }),
                }),
                update: (payload: Record<string, unknown>) => {
                    updatePayloads.push(payload);
                    const filters: Array<[string, unknown]> = [];
                    updateFilters.push(filters);
                    const chain = {
                        eq: (column: string, value: unknown) => {
                            filters.push([column, value]);
                            void updateEq();
                            return chain;
                        },
                        then: (resolve: (value: { error: null }) => unknown) => resolve({ error: null }),
                    };
                    return chain;
                },
            };
        }),
    };

    return {
        store,
        backgroundTasks,
        dbRow,
        maybeSingle,
		authorizationMaybeSingle,
		membershipMaybeSingle,
        updateEq,
        cache,
        supabase,
        updatePayloads,
        updateFilters,
        bindings: {
			PHASEO_MCP_RESOURCE_SERVER_SECRET: "s".repeat(64),
            SUPABASE_URL: "https://example.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
            GATEWAY_CACHE: cache as unknown as KVNamespace,
			KEY_PEPPER_ACTIVE: "pepper_test_value",
            KEY_PEPPER_PREVIOUS: undefined as string | undefined,
        },
    };
});

// This location's Workers Cache. It outlives an isolate, which vi.resetModules simulates.
const location = vi.hoisted(() => ({ store: new Map<string, string>(), reads: [] as string[] }));
vi.mock("@core/tiered-cache", () => ({
    readLocationCache: async (key: string) => {
        location.reads.push(key);
        return location.store.get(key) ?? null;
    },
    writeLocationCache: async (key: string, raw: string) => {
        location.store.set(key, raw);
    },
}));

vi.mock("@/runtime/env", () => ({
    getBindings: () => runtime.bindings,
    getCache: () => runtime.cache as unknown as KVNamespace,
    getSupabaseAdmin: () => runtime.supabase,
    dispatchBackground: (promise: Promise<unknown>) => {
        runtime.backgroundTasks.push(promise.catch(() => undefined));
    },
    configureRuntime: () => undefined,
    clearRuntime: () => undefined,
    ensureRuntimeForBackground: () => () => undefined,
}));

function buildRequest(token: string): Request {
    return new Request("https://example.com/v1/responses", {
        headers: {
            authorization: `Bearer ${token}`,
        },
    });
}

function hashSecret(secret: string): string {
	const pepper = runtime.bindings.KEY_PEPPER_ACTIVE;
    return createHmac("sha256", pepper).update(secret).digest("hex");
}

async function flushBackground(): Promise<void> {
    while (runtime.backgroundTasks.length) {
        const batch = runtime.backgroundTasks.splice(0);
        await Promise.allSettled(batch);
    }
}

describe("authenticate hot-path caching", () => {
    it("reuses imported pepper keys while still verifying every supplied secret", async () => {
        const secret = "secret_crypto_cache";
        runtime.dbRow.value = { id: "crypto", workspace_id: "workspace", status: "active", hash: hashSecret(secret) };
        const spy = vi.spyOn(crypto.subtle, "importKey");
        try {
            const { authenticate } = await import("./auth");
            expect((await authenticate(buildRequest(`phaseo_v1_sk_CRYPTO_${secret}`))).ok).toBe(true);
            expect((await authenticate(buildRequest(`phaseo_v1_sk_CRYPTO_${secret}`))).ok).toBe(true);
            const imports = spy.mock.calls.length;
            expect((await authenticate(buildRequest("phaseo_v1_sk_CRYPTO_wrong"))).ok).toBe(false);
            expect(spy.mock.calls.length).toBe(imports);
            expect(imports).toBe(1);
        } finally { spy.mockRestore(); await flushBackground(); }
    });
    it("authenticates and warms L1 while the versioned KV write is pending", async () => {
        const kid = "KIDSLOWWRITE";
        const secret = "secret_slow_write";
        runtime.dbRow.value = { id: "key_slow", workspace_id: "team_slow", status: "active", hash: hashSecret(secret) };
        let finishWrite!: () => void;
        runtime.cache.put.mockImplementationOnce(async () => new Promise<void>((resolve) => { finishWrite = resolve; }));
        const { authenticate } = await import("./auth");
        try {
            const request = buildRequest(`phaseo_v1_sk_${kid}_${secret}`);
            const first = authenticate(request, { useKvCache: true });
            await expect(Promise.race([first, new Promise((resolve) => setTimeout(() => resolve("blocked"), 500))])).resolves.toMatchObject({ ok: true });
            expect(runtime.cache.put).toHaveBeenCalledWith(`gateway:key:ip-policy-v1:${kid}:v0`, expect.any(String), expect.any(Object));
            await expect(authenticate(request, { useKvCache: true })).resolves.toMatchObject({ ok: true });
            expect(runtime.maybeSingle).toHaveBeenCalledTimes(2); // request lookup + the cache fill's re-read
        } finally {
            finishWrite?.();
            await flushBackground();
        }
    });

    beforeEach(() => {
        runtime.store.clear();
        location.store.clear();
        location.reads.length = 0;
        runtime.backgroundTasks.length = 0;
        runtime.dbRow.value = null;
        runtime.updatePayloads.length = 0;
        runtime.updateFilters.length = 0;
		runtime.bindings.KEY_PEPPER_ACTIVE = "pepper_test_value";
        runtime.bindings.KEY_PEPPER_PREVIOUS = undefined;
        runtime.cache.get.mockClear();
        runtime.cache.put.mockClear();
        runtime.cache.delete.mockClear();
        runtime.supabase.from.mockClear();
        runtime.maybeSingle.mockClear();
		runtime.authorizationMaybeSingle.mockClear();
		runtime.membershipMaybeSingle.mockClear();
        runtime.updateEq.mockClear();
        vi.resetModules();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("reuses admission authentication only within the same request and defers usage writes", async () => {
        const secret = "admission_secret";
        runtime.dbRow.value = { id: "key_admission", workspace_id: "workspace", created_by: "owner", status: "active", hash: hashSecret(secret) };
        const { authenticate, prepareAuthentication, inheritPreparedAuthentication } = await import("./auth");
        const request = buildRequest(`phaseo_v1_sk_ADMISSION_${secret}`);
        expect(await prepareAuthentication(request)).toMatchObject({ ok: true, userId: "owner" });
        await flushBackground();
        expect(runtime.updatePayloads).toHaveLength(0);
        const sanitized = new Request(request);
        inheritPreparedAuthentication(request, sanitized);
        expect((await authenticate(sanitized)).ok).toBe(true);
        expect((await authenticate(sanitized)).ok).toBe(true);
        await flushBackground();
        expect(runtime.maybeSingle).toHaveBeenCalledTimes(2); // request lookup + the cache fill's re-read
        expect(runtime.updatePayloads).toHaveLength(1);
        const invalid = buildRequest("phaseo_v1_sk_ADMISSION_wrong");
        inheritPreparedAuthentication(request, invalid);
        expect((await authenticate(invalid)).ok).toBe(false);
    });

    it("does not reuse prepared authentication when a handler explicitly requires fresh checks", async () => {
        const secret = "fresh_admission_secret";
        runtime.dbRow.value = { id: "key_admission", workspace_id: "workspace", status: "active", hash: hashSecret(secret) };
        const { authenticate, prepareAuthentication } = await import("./auth");
        const request = buildRequest(`phaseo_v1_sk_FRESHADMISSION_${secret}`);
        expect((await prepareAuthentication(request)).ok).toBe(true);
        runtime.dbRow.value = { ...runtime.dbRow.value, status: "revoked" };
        expect(await authenticate(request, { useKvCache: false })).toEqual({ ok: false, reason: "key_not_found_or_revoked" });
        expect(runtime.maybeSingle).toHaveBeenCalledTimes(3); // two request lookups + one cache fill's re-read
    });

    it("enforces IP restrictions on every request, including a cached key", async () => {
        const kid = "KIDIPCHECK123";
        const secret = "secret_ip_check";
        const token = `phaseo_v1_sk_${kid}_${secret}`;
        runtime.dbRow.value = {
            id: "key_ip", workspace_id: "team_1", status: "active", hash: hashSecret(secret),
            ip_allowlist: [{ label: "Office", address: "203.0.113.0/24" }],
        };
        const { authenticate } = await import("./auth");
        const allowed = buildRequest(token);
        allowed.headers.set("cf-connecting-ip", "203.0.113.10");
        expect((await authenticate(allowed, { useKvCache: true })).ok).toBe(true);
        const denied = buildRequest(token);
        denied.headers.set("cf-connecting-ip", "198.51.100.10");
        denied.headers.set("x-forwarded-for", "203.0.113.10");
        expect(await authenticate(denied, { useKvCache: true })).toEqual({ ok: false, reason: "key_ip_not_allowed" });
        expect(await authenticate(buildRequest(token), { useKvCache: true })).toEqual({ ok: false, reason: "key_ip_not_allowed" });
        expect(runtime.maybeSingle).toHaveBeenCalledTimes(2); // request lookup + the cache fill's re-read
    });

	it("requires the opaque delegated access token for inference instead of a session JWT", async () => {
		const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoidTEiLCJ3b3Jrc3BhY2VfaWQiOiJ3MSIsImNsaWVudF9pZCI6ImMxIn0.sig";
		const { authenticate } = await import("./auth");
		await expect(authenticate(buildRequest(jwt))).resolves.toEqual({
			ok: false,
			reason: "oauth_delegated_key_required",
		});
		expect(runtime.supabase.from).not.toHaveBeenCalled();
	});

	it("allows resource-bound inference only through the authenticated MCP server with explicit scope", async () => {
		const kid = "KIDMCPINFER";
		const secret = "test_mcp_inference_key";
		const resource = "https://mcp.phaseo.app/mcp";
		runtime.dbRow.value = { id: "key_mcp_inference", workspace_id: "team_oauth", status: "active", hash: hashSecret(secret), key_kind: "oauth_delegated", oauth_user_id: "user_oauth", oauth_client_id: "client_oauth", oauth_scopes: ["gateway:access", "models:read"], oauth_resource: resource };
		const { authenticate } = await import("./auth");
		const makeRequest = (path = "/v1/chat/completions", proof = "s".repeat(64), boundResource = resource) => new Request(`https://api.phaseo.app${path}`, { method: "POST", headers: { Authorization: `Bearer phaseo_v1_sk_${kid}_${secret}`, "x-phaseo-mcp-secret": proof, "x-phaseo-mcp-resource": boundResource } });
		expect((await authenticate(makeRequest())).ok).toBe(true);
		for (const request of [makeRequest("/v1/responses"), makeRequest("/v1/chat/completions", "wrong"), makeRequest("/v1/chat/completions", "s".repeat(64), "https://other.test/mcp"), new Request("https://api.phaseo.app/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer phaseo_v1_sk_${kid}_${secret}` } })]) {
			expect(await authenticate(request)).toEqual({ ok: false, reason: "oauth_resource_token_not_valid_for_api" });
		}
		runtime.authorizationMaybeSingle.mockResolvedValueOnce({ data: { scopes: ["models:read"], revoked_at: null }, error: null });
		expect(await authenticate(makeRequest())).toEqual({ ok: false, reason: "oauth_resource_token_not_valid_for_api" });
		await flushBackground();
	});

    it("reuses key-version and key-row L1 cache for back-to-back KV-backed auth checks", async () => {
        const kid = "KIDCACHE123";
        const secret = "secret_cache_hit";
        const hash = hashSecret(secret);
        const token = `phaseo_v1_sk_${kid}_${secret}`;
        const row: KeyRow = {
            id: "key_1",
            workspace_id: "team_1",
            status: "active",
            hash,
        };

        await runtime.cache.put(`gateway:keyver:kid:${kid}`, "7");
        await runtime.cache.put(`gateway:key:ip-policy-v1:${kid}:v7`, JSON.stringify({ ...row, workspace_cache_version: "v0" }));

        const { authenticate } = await import("./auth");
        const first = await authenticate(buildRequest(token), { useKvCache: true });
        const second = await authenticate(buildRequest(token), { useKvCache: true });
        await flushBackground();

        expect(first.ok).toBe(true);
        expect(second.ok).toBe(true);
        expect(runtime.maybeSingle).not.toHaveBeenCalled();
        // Key version, cached row and workspace version once; the repeat is served from L1.
        expect(runtime.cache.get).toHaveBeenCalledTimes(3);
    });

    it("refreshes a cached key row once its workspace cache version moves", async () => {
        const kid = "KIDWSBUMP1";
        const secret = "secret_ws_bump";
        const row: KeyRow = { id: "key_ws", workspace_id: "team_ws", status: "active", hash: hashSecret(secret) };
        await runtime.cache.put(`gateway:keyver:kid:${kid}`, "3");
        // Cached before a workspace bump (version 0), e.g. before a revocation made by SCIM.
        await runtime.cache.put(`gateway:key:ip-policy-v1:${kid}:v3`, JSON.stringify({ ...row, workspace_cache_version: "v0" }));
        await runtime.cache.put("gateway:workspace-policy-version:team_ws", "5");
        runtime.dbRow.value = { ...row, status: "revoked" };

        const { authenticate } = await import("./auth");
        const result = await authenticate(buildRequest(`phaseo_v1_sk_${kid}_${secret}`), { useKvCache: true });
        await flushBackground();

        expect(result).toMatchObject({ ok: false, reason: "key_not_found_or_revoked" });
        expect(runtime.maybeSingle).toHaveBeenCalledTimes(2); // request lookup + the cache fill's re-read
    });

    it("never caches a row that predates the workspace version it is tagged with", async () => {
        const kid = "KIDRACE001";
        const secret = "secret_race";
        const row: KeyRow = { id: "key_race", workspace_id: "team_race", status: "active", hash: hashSecret(secret) };
        runtime.dbRow.value = row;
        // Hold the cache fill's workspace version read until the key has been changed and the
        // workspace bumped, as a control route or the publication drain would.
        const versionKey = "gateway:workspace-policy-version:team_race";
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const realGet = runtime.cache.get.getMockImplementation()!;
        runtime.cache.get.mockImplementation(async (key: string, type?: any) => {
            if (key === versionKey) await gate;
            return realGet(key, type);
        });
        try {
            const { authenticate } = await import("./auth");
            const first = authenticate(buildRequest(`phaseo_v1_sk_${kid}_${secret}`), { useKvCache: true });
            await expect(first).resolves.toMatchObject({ ok: true });
            runtime.dbRow.value = { ...row, ip_allowlist: [{ label: "office", address: "203.0.113.7" }] };
            runtime.store.set(versionKey, "9");
            release();
            await flushBackground();
        } finally {
            runtime.cache.get.mockImplementation(realGet);
        }
        const cached = JSON.parse(runtime.store.get(`gateway:key:ip-policy-v1:${kid}:v0`) ?? "null");
        expect(cached).toMatchObject({ workspace_cache_version: "v9", ip_allowlist: [{ address: "203.0.113.7" }] });
    });

    it("serves a new isolate's key lookup from this location's cache, without KV or the database", async () => {
        const kid = "KIDLOCAL01";
        const secret = "secret_location";
        runtime.dbRow.value = { id: "key_local", workspace_id: "team_local", status: "active", hash: hashSecret(secret) };
        const token = `phaseo_v1_sk_${kid}_${secret}`;

        const first = await import("./auth");
        expect((await first.authenticate(buildRequest(token), { useKvCache: true })).ok).toBe(true);
        await flushBackground();
        expect(location.store.has(`gateway:key:ip-policy-v1:${kid}:v0`)).toBe(true);
        expect(location.store.get(`gateway:key-workspace:v1:${kid}`)).toBe("team_local");

        // A new isolate after a quiet spell: KV's edge copy has gone, this location's has not.
        vi.resetModules();
        runtime.maybeSingle.mockClear();
        runtime.cache.get.mockClear();
        const second = await import("./auth");
        expect((await second.authenticate(buildRequest(token), { useKvCache: true })).ok).toBe(true);
        await flushBackground();

        expect(runtime.maybeSingle).not.toHaveBeenCalled();
        expect(runtime.cache.get).not.toHaveBeenCalledWith(`gateway:key:ip-policy-v1:${kid}:v0`, expect.anything());
        // The workspace version was read with the key version, from the remembered workspace.
        expect(location.reads).toContain(`gateway:key-workspace:v1:${kid}`);
    });

    it("still refreshes a location copy once its workspace version moves", async () => {
        const kid = "KIDLOCAL02";
        const secret = "secret_location_bump";
        const row: KeyRow = { id: "key_lb", workspace_id: "team_lb", status: "active", hash: hashSecret(secret) };
        location.store.set(`gateway:key:ip-policy-v1:${kid}:v0`, JSON.stringify({ ...row, workspace_cache_version: "v0" }));
        location.store.set(`gateway:key-workspace:v1:${kid}`, "team_lb");
        await runtime.cache.put("gateway:workspace-policy-version:team_lb", "8");
        runtime.dbRow.value = { ...row, status: "revoked" };

        const { authenticate } = await import("./auth");
        const result = await authenticate(buildRequest(`phaseo_v1_sk_${kid}_${secret}`), { useKvCache: true });
        await flushBackground();

        expect(result).toMatchObject({ ok: false, reason: "key_not_found_or_revoked" });
    });

    it("skips the key cache when the key version cannot be read", async () => {
        const kid = "KIDKVDOWN1";
        const secret = "secret_kv_down";
        const row: KeyRow = { id: "key_down", workspace_id: "team_down", status: "active", hash: hashSecret(secret) };
        // An entry under version 0 that predates a revocation must not be served while KV fails.
        await runtime.cache.put(`gateway:key:ip-policy-v1:${kid}:v0`, JSON.stringify({ ...row, workspace_cache_version: "v0" }));
        runtime.dbRow.value = { ...row, status: "revoked" };
        runtime.cache.get.mockImplementationOnce(async () => { throw new Error("kv unavailable"); });

        const { authenticate } = await import("./auth");
        const result = await authenticate(buildRequest(`phaseo_v1_sk_${kid}_${secret}`), { useKvCache: true });
        await flushBackground();

        expect(result).toMatchObject({ ok: false, reason: "key_not_found_or_revoked" });
        expect(runtime.cache.put).not.toHaveBeenCalledWith(expect.stringContaining(`${kid}:`), expect.any(String), expect.any(Object));
    });

    it("warms auth L1 from DB path and avoids duplicate DB lookups on immediate repeat", async () => {
        const kid = "KIDDBWARM123";
        const secret = "secret_db_path";
        const hash = hashSecret(secret);
        const token = `phaseo_v1_sk_${kid}_${secret}`;
        runtime.dbRow.value = {
            id: "key_2",
            workspace_id: "team_2",
            status: "active",
            hash,
        };

        await runtime.cache.put(`gateway:keyver:kid:${kid}`, "0");

        const { authenticate } = await import("./auth");
        const first = await authenticate(buildRequest(token), { useKvCache: true });
        const second = await authenticate(buildRequest(token), { useKvCache: true });
        await flushBackground();

        expect(first.ok).toBe(true);
        expect(second.ok).toBe(true);
        expect(runtime.maybeSingle).toHaveBeenCalledTimes(2); // request lookup + the cache fill's re-read
        // Key version, cached row (miss) and the workspace version the new entry records.
        expect(runtime.cache.get).toHaveBeenCalledTimes(3);
    });

    it("accepts KEY_PEPPER_PREVIOUS and migrates hash to KEY_PEPPER_ACTIVE", async () => {
		runtime.bindings.KEY_PEPPER_ACTIVE = "pepper_active";
        runtime.bindings.KEY_PEPPER_PREVIOUS = "pepper_previous";

        const kid = "KIDPEPPERROTATE";
        const secret = "secret_prev";
        const hash = createHmac("sha256", runtime.bindings.KEY_PEPPER_PREVIOUS).update(secret).digest("hex");
        const token = `phaseo_v1_sk_${kid}_${secret}`;
        runtime.dbRow.value = {
            id: "key_3",
            workspace_id: "team_3",
            status: "active",
            hash,
        };

        const { authenticate } = await import("./auth");
        const result = await authenticate(buildRequest(token), { useKvCache: false });
        await flushBackground();

        expect(result.ok).toBe(true);
        const migratedHash = createHmac("sha256", runtime.bindings.KEY_PEPPER_ACTIVE).update(secret).digest("hex");
        expect(runtime.updatePayloads).toContainEqual(
            expect.objectContaining({ hash: migratedHash }),
        );
    });

	it("migrates a delegated key's hash only if a refresh hasn't replaced its secret meanwhile", async () => {
		runtime.bindings.KEY_PEPPER_ACTIVE = "pepper_active";
		runtime.bindings.KEY_PEPPER_PREVIOUS = "pepper_previous";
		const kid = "KIDOAUTHPEPPER";
		const secret = "secret_oauth_previous_pepper";
		const hash = createHmac("sha256", runtime.bindings.KEY_PEPPER_PREVIOUS).update(secret).digest("hex");
		runtime.dbRow.value = {
			id: "key_oauth_pepper",
			workspace_id: "team_oauth",
			status: "active",
			hash,
			key_kind: "oauth_delegated",
			oauth_user_id: "user_oauth",
			oauth_client_id: "client_oauth",
			oauth_scopes: ["gateway:access", "models:read"],
		};

		const { authenticate } = await import("./auth");
		const result = await authenticate(buildRequest(`phaseo_v1_sk_${kid}_${secret}`), { useKvCache: false });
		await flushBackground();

		expect(result).toMatchObject({ ok: true, authMethod: "oauth" });
		const migratedHash = createHmac("sha256", runtime.bindings.KEY_PEPPER_ACTIVE).update(secret).digest("hex");
		const index = runtime.updatePayloads.findIndex((payload) => payload.hash === migratedHash);
		expect(index).toBeGreaterThanOrEqual(0);
		expect(runtime.updateFilters[index]).toEqual([["id", "key_oauth_pepper"], ["hash", hash]]);
	});

	it("does not accept a cached OAuth-managed key after it is revoked", async () => {
		const kid = "KIDOAUTHREVOKE";
		const secret = "secret_oauth_revoked";
		const token = `phaseo_v1_sk_${kid}_${secret}`;
		const cachedRow: KeyRow = {
			id: "key_oauth",
			workspace_id: "team_oauth",
			status: "active",
			hash: hashSecret(secret),
			key_kind: "oauth_delegated",
			oauth_user_id: "user_oauth",
			oauth_client_id: "client_oauth",
			oauth_scopes: ["models:read"],
		};
		runtime.dbRow.value = { ...cachedRow, status: "revoked" };
		await runtime.cache.put(`gateway:keyver:kid:${kid}`, "1");
		await runtime.cache.put(`gateway:key:ip-policy-v1:${kid}:v1`, JSON.stringify(cachedRow));

		const { authenticate } = await import("./auth");
		const result = await authenticate(buildRequest(token), { useKvCache: true });

		expect(result).toEqual({ ok: false, reason: "key_not_found_or_revoked" });
		expect(runtime.maybeSingle).toHaveBeenCalledTimes(1);
	});

	it("keeps non-API resource-bound OAuth keys off normal API routes", async () => {
		const kid = "KIDOAUTHSCOPE";
		const secret = "secret_oauth_scope";
		runtime.dbRow.value = {
			id: "key_oauth_scope",
			workspace_id: "team_oauth",
			status: "active",
			hash: hashSecret(secret),
			key_kind: "oauth_delegated",
			oauth_user_id: "user_oauth",
			oauth_client_id: "client_oauth",
			oauth_scopes: ["models:read", "logs:read"],
			oauth_resource: "https://mcp.phaseo.app/mcp",
		};

		const { authenticateManagement } = await import("./auth");
		const request = buildRequest(`phaseo_v1_sk_${kid}_${secret}`);
		const result = await authenticateManagement(request, { useKvCache: false });
		const exchangeResult = await authenticateManagement(request, {
			useKvCache: false,
			allowResourceBoundOAuthKey: true,
		});
		await flushBackground();

		expect(result).toEqual({ ok: false, reason: "oauth_resource_token_not_valid_for_api" });
		expect(exchangeResult).toMatchObject({
			ok: true,
			authMethod: "oauth",
			oauthScopes: ["models:read"],
			oauthResource: "https://mcp.phaseo.app/mcp",
			scopes: ["models:read"],
		});
	});

	it("rejects Gateway API resource keys without gateway access consent", async () => {
		const kid = "KIDOAUTHAPIRES";
		const secret = "secret_oauth_api_resource";
		runtime.dbRow.value = {
			id: "key_oauth_api_resource",
			workspace_id: "team_oauth",
			status: "active",
			hash: hashSecret(secret),
			key_kind: "oauth_delegated",
			oauth_user_id: "user_oauth",
			oauth_client_id: "client_oauth",
			oauth_scopes: ["models:read"],
			oauth_resource: "https://api.phaseo.app/v1",
		};

		const { authenticateManagement } = await import("./auth");
		const result = await authenticateManagement(
			buildRequest(`phaseo_v1_sk_${kid}_${secret}`),
			{ useKvCache: false },
		);
		await flushBackground();

		expect(result).toEqual({ ok: false, reason: "oauth_gateway_scope_required" });
	});

	it("accepts Gateway API resource keys with gateway access consent", async () => {
		const kid = "KIDOAUTHAPIYES";
		const secret = "secret_oauth_api_resource_allowed";
		runtime.dbRow.value = {
			id: "key_oauth_api_resource_allowed",
			workspace_id: "team_oauth",
			status: "active",
			hash: hashSecret(secret),
			key_kind: "oauth_delegated",
			oauth_user_id: "user_oauth",
			oauth_client_id: "client_oauth",
			oauth_scopes: ["gateway:access", "models:read"],
			oauth_resource: "https://api.phaseo.app:443/v1/",
		};

		const { authenticateManagement } = await import("./auth");
		const result = await authenticateManagement(
			buildRequest(`phaseo_v1_sk_${kid}_${secret}`),
			{ useKvCache: false },
		);
		await flushBackground();

		expect(result).toMatchObject({
			ok: true,
			authMethod: "oauth",
			oauthScopes: ["gateway:access", "models:read"],
			scopes: ["gateway:access", "models:read"],
		});
	});

	it("rejects an identity-only OAuth-managed key", async () => {
		const kid = "KIDOAUTHIDENT";
		const secret = "secret_oauth_identity";
		runtime.dbRow.value = {
			id: "key_oauth_identity",
			workspace_id: "team_oauth",
			status: "active",
			hash: hashSecret(secret),
			key_kind: "oauth_delegated",
			oauth_user_id: "user_oauth",
			oauth_client_id: "client_oauth",
			oauth_scopes: ["openid"],
		};
		runtime.authorizationMaybeSingle.mockResolvedValueOnce({
			data: { scopes: ["openid"], revoked_at: null },
			error: null,
		});

		const { authenticate } = await import("./auth");
		const result = await authenticate(buildRequest(`phaseo_v1_sk_${kid}_${secret}`), { useKvCache: false });

		expect(result).toEqual({ ok: false, reason: "oauth_gateway_scope_required" });
	});

    it("rejects expired keys when expires_at has passed", async () => {
        const kid = "KIDEXPIRED001";
        const secret = "secret_expired";
        const hash = hashSecret(secret);
        const token = `phaseo_v1_sk_${kid}_${secret}`;
        runtime.dbRow.value = {
            id: "key_4",
            workspace_id: "team_4",
            status: "active",
            hash,
            expires_at: new Date(Date.now() - 5_000).toISOString(),
        };

        const { authenticate } = await import("./auth");
        const result = await authenticate(buildRequest(token), { useKvCache: false });

        expect(result).toEqual({ ok: false, reason: "key_expired" });
    });

    it("accepts legacy aistats-prefixed keys before the cutoff", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-31T23:59:59.999Z"));

        const kid = "KIDLEGACY001";
        const secret = "secret_legacy";
        const hash = hashSecret(secret);
        runtime.dbRow.value = {
            id: "key_legacy",
            workspace_id: "team_legacy",
            status: "active",
            hash,
        };

        const { authenticate } = await import("./auth");
        const result = await authenticate(
            buildRequest(`aistats_v1_sk_${kid}_${secret}`),
            { useKvCache: false },
        );

        expect(result).toMatchObject({
            ok: true,
            workspaceId: "team_legacy",
            apiKeyId: "key_legacy",
            apiKeyKid: kid,
        });
    });

    it("rejects legacy aistats-prefixed keys after the cutoff", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));

        const kid = "KIDLEGACY002";
        const secret = "secret_legacy";
        runtime.dbRow.value = {
            id: "key_legacy",
            workspace_id: "team_legacy",
            status: "active",
            hash: hashSecret(secret),
        };

        const { authenticate } = await import("./auth");
        const result = await authenticate(
            buildRequest(`aistats_v1_sk_${kid}_${secret}`),
            { useKvCache: false },
        );

        expect(result).toEqual({
            ok: false,
            reason: "legacy_key_prefix_retired",
        });
        expect(runtime.maybeSingle).not.toHaveBeenCalled();
    });
});
