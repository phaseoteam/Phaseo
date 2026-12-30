import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gatewayProbeRoutes } from "./gateway-probe";

const { auth, context } = vi.hoisted(() => ({ auth: vi.fn(), context: vi.fn() }));
vi.mock("@pipeline/before/guards", () => ({ guardAuth: auth, guardContext: context }));

function probe(key = "test-id", model = "lab/example", body?: string) {
	return gatewayProbeRoutes.request("/?model=" + encodeURIComponent(model), {
		method: "POST", headers: { authorization: "Bearer synthetic" }, body,
	}, { GATEWAY_PROBE_KEY_ID: key, SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture" } as never, { waitUntil: vi.fn() } as never);
}

beforeEach(() => {
	vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected outbound request"); }));
	auth.mockResolvedValue({ ok: true, value: {
		workspaceId: "workspace", apiKeyId: "test-id", authMethod: "api_key", requestId: "request",
	} });
	context.mockResolvedValue({ ok: true, value: {
		providers: [{ pricingCard: { private: true }, adapter: vi.fn() }],
		context: { contextTelemetry: { cacheStatus: "hit", totalMs: 4, apiKeyVersionMs: 1, workspaceVersionMs: 2, privateModelMs: 3, secret: "hidden" }, secret: "hidden" },
	} });
});
afterEach(() => {
	expect(fetch).not.toHaveBeenCalled();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it("fails closed before any context work", async () => {
	expect((await probe("")).status).toBe(404);
	expect(auth).not.toHaveBeenCalled();
	expect((await probe("different")).status).toBe(403);
	auth.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 401 }) });
	expect((await probe()).status).toBe(401);
	expect((await probe("test-id", "@preset")).status).toBe(400);
	expect((await probe("test-id", "lab/example", "prompt")).status).toBe(400);
	expect(context).not.toHaveBeenCalled();
});

it("accepts a zero-byte POST represented by an empty body stream", async () => {
	const res = await probe("test-id", "lab/example", "");
	expect(res.status).toBe(200);
	expect(await res.json()).toMatchObject({ simulated: true });
});

it("requires a priced route and propagates admission failures", async () => {
	context.mockResolvedValueOnce({ ok: false, response: new Response("private", { status: 429 }) });
	const rejected = await probe();
	expect(rejected.status).toBe(429);
	expect(await rejected.json()).toEqual({ error: "context_rejected" });
	context.mockResolvedValueOnce({ ok: true, value: { providers: [{}] } });
	expect((await probe()).status).toBe(422);
});

it("stops at priced candidates and returns only probe metrics", async () => {
	const res = await probe();
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toContain("no-store");
	expect(context).toHaveBeenCalledWith({
		workspaceId: "workspace", apiKeyId: "test-id", requestId: "request",
		model: "lab/example", endpoint: "chat.completions", capability: "text.generate",
	});
	expect(await res.json()).toEqual({ simulated: true, cache: "hit", context_ms: 4,
		timings_ms: {
			auth: expect.any(Number), context_guard: expect.any(Number), total: expect.any(Number),
			key_version: 1, workspace_version: 2, private_model: 3,
		},
	});
});
