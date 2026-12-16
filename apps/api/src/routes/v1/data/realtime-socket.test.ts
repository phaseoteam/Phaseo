import { describe, expect, it, vi } from "vitest";
import { realtimeSocketRoutes } from "./realtime-sessions";

const mocks = vi.hoisted(() => ({
	create: vi.fn(async () => ({ session: { session_id: "rt_test" }, clientSecret: "short-lived" })),
	fetch: vi.fn(async (_url: string, _options: RequestInit) => new Response(null, { status: 204 })),
}));
vi.mock("@core/realtime-sessions", async importOriginal => ({
	...await importOriginal<typeof import("@core/realtime-sessions")>(), createRealtimeSession: mocks.create,
}));
vi.mock("@pipeline/before/guards", () => ({
	guardAuth: async (req: Request) => req.headers.get("authorization") === "Bearer example"
		? { ok: true, value: { workspaceId: "ws", apiKeyId: "key", requestId: "req", authMethod: "api_key" } }
		: { ok: false, response: new Response(null, { status: 401 }) },
	guardContext: async () => ({ ok: true, value: { providers: [{ providerId: "openai", byokMeta: [] }] } }),
}));
vi.mock("@core/feature-flags", () => ({ isRealtimeVoiceAccessEnabled: async () => true }));
vi.mock("@core/realtime-maintenance", () => ({ readRealtimeMaintenance: async () => null }));
vi.mock("@core/customer-rate-limits", () => ({ guardFreeRouteQuota: async () => null }));
vi.mock("@pipeline/before/workspacePolicy", () => ({
	fetchWorkspacePolicy: async () => null, applyWorkspacePolicy: (args: object) => ({ ...args, ok: true }),
}));

function connect(query = "", authorization = "Bearer example", upgrade = "websocket") {
	return realtimeSocketRoutes.request("/?model=openai/gpt-realtime-2" + query,
		{ headers: { authorization, upgrade, "Sec-WebSocket-Protocol": "untrusted" } },
		{ SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "test", REALTIME_RELAY: { idFromName: (id: string) => id, get: () => ({ fetch: mocks.fetch }) } },
		{ waitUntil: vi.fn() } as any);
}

describe("direct socket admission", () => {
	it("rejects invalid handshakes before reserving funds", async () => {
		mocks.create.mockClear();
		expect((await connect("", "", "")).status).toBe(426);
		expect((await connect("", "")).status).toBe(401);
		expect((await connect("&model=duplicate")).status).toBe(400);
		expect((await connect("&provider=invalid")).status).toBe(400);
		expect((await connect('&provider={"ignore":["openai"]}')).status).toBeGreaterThanOrEqual(400);
		expect(mocks.create).not.toHaveBeenCalled();
	});
	it("uses a fresh secret and never forwards the bearer credential", async () => {
		expect((await connect()).status).toBe(204);
		expect(mocks.fetch).toHaveBeenCalledWith("https://relay/internal/compat/rt_test/relay", {
			headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "rtsec.short-lived" },
		});
	});
});
