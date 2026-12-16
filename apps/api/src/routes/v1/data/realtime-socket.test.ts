import { describe, expect, it, vi } from "vitest";
import { realtimeSocketRoutes, scribeQuery } from "./realtime-sessions";

const mocks = vi.hoisted(() => ({
	testing: vi.fn(),
	keys: [] as { id: string; alwaysUse: boolean }[],
	fallback: false,
	backup: false,
	create: vi.fn(async () => ({ session: { session_id: "rt_test" }, clientSecret: "short-lived" })),
	fetch: vi.fn(async (_url: string, _options: RequestInit) => new Response(null, { status: 204 })),
}));
vi.mock("@pipeline/before/testingMode", async importOriginal => ({
	...await importOriginal<typeof import("@pipeline/before/testingMode")>(), resolveTestingMode: mocks.testing,
}));
vi.mock("@core/realtime-sessions", async importOriginal => ({
	...await importOriginal<typeof import("@core/realtime-sessions")>(), createRealtimeSession: mocks.create,
}));
vi.mock("@pipeline/before/guards", () => ({
	guardAuth: async (req: Request) => req.headers.get("authorization") === "Bearer example"
		? { ok: true, value: { workspaceId: "ws", apiKeyId: "key", requestId: "req", authMethod: "api_key" } }
		: { ok: false, response: new Response(null, { status: 401 }) },
	guardContext: async () => ({ ok: true, value: { context: { teamSettings: { byokFallbackEnabled: mocks.fallback } }, providers: [{ providerId: "openai", byokMeta: mocks.keys }, ...(mocks.backup ? [{ providerId: "azure", providerModelSlug: "deployment", byokMeta: [] }] : [])] } }),
}));
vi.mock("@pipeline/execute/routing", () => ({
	routeProviders: async (providers: unknown[]) => ({ ranked: providers.map(candidate => ({ candidate })) }),
}));
vi.mock("@core/feature-flags", () => ({ isRealtimeVoiceAccessEnabled: async () => true }));
vi.mock("@core/realtime-maintenance", () => ({ readRealtimeMaintenance: async () => null }));
vi.mock("@core/customer-rate-limits", () => ({ guardFreeRouteQuota: async () => null }));
vi.mock("@pipeline/before/workspacePolicy", () => ({
	fetchWorkspacePolicy: async () => null, applyWorkspacePolicy: (args: object) => ({ ...args, ok: true }),
}));

function connect(query = "", authorization = "Bearer example", upgrade = "websocket", testing = "false") {
	return realtimeSocketRoutes.request("/?model=openai/gpt-realtime-2" + query,
		{ headers: { authorization, upgrade, "x-phaseo-testing-mode": testing, "Sec-WebSocket-Protocol": "untrusted" } },
		{ SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "test", REALTIME_RELAY: { idFromName: (id: string) => id, get: () => ({ fetch: mocks.fetch }) } },
		{ waitUntil: vi.fn() } as any);
}

describe("direct socket admission", () => {
	it("requires verified testing access before reserving an internal session", async () => {
		mocks.create.mockClear();
		mocks.testing.mockResolvedValueOnce({ enabled: false, reason: "requires_admin" });
		expect((await connect("", "Bearer example", "websocket", "true")).status).toBeGreaterThanOrEqual(400);
		expect(mocks.create).not.toHaveBeenCalled();
		mocks.testing.mockResolvedValueOnce({ enabled: true, reason: "admin" });
		expect((await connect("", "Bearer example", "websocket", "true")).status).toBe(204);
		expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({ internalRoute: true }));
		expect((await connect()).status).toBe(204);
		expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({ internalRoute: undefined }));
		expect(mocks.testing).toHaveBeenCalledTimes(2);
	});
	it("rejects invalid handshakes before reserving funds", async () => {
		mocks.create.mockClear();
		expect((await connect("", "", "")).status).toBe(426);
		expect((await connect("", "")).status).toBe(401);
		expect((await connect("&model=duplicate")).status).toBe(400);
		expect((await connect("&provider=invalid")).status).toBe(400);
		expect((await connect('&provider={"ignore":["openai"]}')).status).toBeGreaterThanOrEqual(400);
		expect(mocks.create).not.toHaveBeenCalled();
	});
	it.each([false, true])("respects managed fallback policy %s after a rejected customer key", async fallback => {
		mocks.keys = [{ id: "customer", alwaysUse: true }];
		mocks.fallback = fallback;
		mocks.create.mockClear();
		mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 502 }));
		try {
			expect((await connect()).status).toBe(fallback ? 204 : 502);
			expect(mocks.create).toHaveBeenCalledTimes(fallback ? 2 : 1);
			expect(mocks.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ byokKeyId: "customer" }));
			if (fallback) expect(mocks.create).toHaveBeenNthCalledWith(2, expect.objectContaining({ byokKeyId: null }));
		} finally {
			mocks.keys = [];
			mocks.fallback = false;
		}
	});
	it.each([502, 504, 403, 500])("only retries failed provider handshakes (%i)", async status => {
		mocks.backup = true;
		mocks.create.mockClear();
		mocks.fetch.mockResolvedValueOnce(new Response(null, { status }));
		try {
			const retry = status === 502 || status === 504;
			expect((await connect()).status).toBe(retry ? 204 : status);
			expect(mocks.create).toHaveBeenCalledTimes(retry ? 2 : 1);
			if (retry) expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "azure", routeModel: "deployment" }));
		} finally { mocks.backup = false; }
	});
	it("validates native transcription connection options before creating a hold", () => {
		expect(scribeQuery(new URLSearchParams("audio_format=pcm_16000&language_code=en&commit_strategy=manual")))
			.toEqual({ language: "en", commit_strategy: "manual" });
		for (const field of ["keyterms", "token", "enable_logging", "transcript_edit", "audio_format"])
			expect(scribeQuery(new URLSearchParams(field + "=unsupported"))).toBeNull();
	});
	it("uses a fresh secret and never forwards the bearer credential", async () => {
		expect((await connect()).status).toBe(204);
		expect(mocks.fetch).toHaveBeenCalledWith("https://relay/internal/compat/rt_test/relay", {
			headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "rtsec.short-lived" },
		});
	});
});
