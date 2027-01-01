import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import app from "@/index";
import { normalizeBlocklistDomain } from "./internal-workspace-restrictions";

const env = {
	SUPABASE_URL: "https://project.supabase.co",
	SUPABASE_ANON_KEY: "anon",
	SUPABASE_SERVICE_ROLE_KEY: "service",
	GATEWAY_API_ORIGIN: "https://gateway.test",
	PHASEO_CONTROL_KEY: "control-key",
	PHASEO_CONTROL_SECRET: "control-secret",
} as Env;
const executionCtx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never;
const ADMIN = "90000000-0000-4000-8000-000000000001";
const WORKSPACE = "10000000-0000-4000-8000-000000000001";

let role: string;
let calls: Array<{ method: string; url: URL; body: unknown }>;

beforeEach(() => {
	role = "admin";
	calls = [];
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(String(input), init);
		const url = new URL(request.url);
		const text = request.method === "GET" ? "" : await request.text();
		calls.push({ method: request.method, url, body: text ? JSON.parse(text) : null });
		const single = (request.headers.get("accept") ?? "").includes("vnd.pgrst.object");
		if (url.pathname === "/auth/v1/user") return Response.json({ id: ADMIN, email: "staff@example.com", created_at: "2026-01-01T00:00:00Z" });
		if (url.pathname === "/rest/v1/users") return Response.json(single ? { role } : [{ role }]);
		if (url.pathname === "/rest/v1/rpc/set_workspace_restriction") return Response.json([{ workspace_id: WORKSPACE, restricted_at: "2026-12-01T12:00:00Z", changed: true }]);
		if (url.pathname === "/rest/v1/rpc/admin_list_workspace_restrictions") return Response.json([{ workspace_id: WORKSPACE, restricted_at: "2026-12-01T12:00:00Z" }]);
		if (url.pathname === "/rest/v1/keys") return Response.json([{ id: "key-1" }, { id: "key-2" }]);
		if (url.hostname === "gateway.test") return Response.json({ ok: true });
		return Response.json(single ? null : []);
	}));
});
afterEach(() => vi.unstubAllGlobals());

function send(method: string, path: string, body?: unknown) {
	return app.request(`https://phaseo.app/api/internal${path}`, {
		method,
		headers: { authorization: "Bearer staff-session", "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	}, env, executionCtx);
}

describe("internal workspace restriction routes", () => {
	it("are for admins only", async () => {
		role = "user";
		expect((await send("GET", "/workspace-restrictions")).status).toBe(403);
		expect((await send("POST", `/workspace-restrictions/${WORKSPACE}`, { restricted: true, reason: "x" })).status).toBe(403);
		expect((await send("PUT", "/signup-domain-blocklist/example.com", { enabled: true })).status).toBe(403);
		expect(calls.some((call) => call.url.pathname.startsWith("/rest/v1/rpc/"))).toBe(false);
	});

	it("restricts with a reason, records the admin and drops the gateway's cached keys", async () => {
		const response = await send("POST", `/workspace-restrictions/${WORKSPACE}`, { restricted: true, reason: "Automated sign-ups" });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			workspaceId: WORKSPACE, restrictedAt: "2026-12-01T12:00:00Z", changed: true, gatewayKeysInvalidated: 2, gatewayInvalidationFailed: 0,
		});
		expect(calls.find((call) => call.url.pathname === "/rest/v1/rpc/set_workspace_restriction")?.body).toEqual({
			p_workspace_id: WORKSPACE, p_restricted: true, p_reason: "Automated sign-ups", p_actor_user_id: ADMIN,
		});
		expect(calls.filter((call) => call.url.hostname === "gateway.test").map((call) => call.url.pathname).sort())
			.toEqual(["/v1/keys/key-1/invalidate", "/v1/keys/key-2/invalidate"]);
	});

	it("needs a reason and a workspace id", async () => {
		expect((await send("POST", `/workspace-restrictions/${WORKSPACE}`, { restricted: true, reason: "  " })).status).toBe(400);
		expect((await send("POST", "/workspace-restrictions/not-a-uuid", { restricted: false, reason: "ok" })).status).toBe(400);
	});

	it("normalises blocklist domains", () => {
		expect(normalizeBlocklistDomain("@EUploading.com.")).toBe("euploading.com");
		expect(normalizeBlocklistDomain("mail.example.co.uk")).toBe("mail.example.co.uk");
		expect(normalizeBlocklistDomain("not a domain")).toBeNull();
		expect(normalizeBlocklistDomain("localhost")).toBeNull();
	});

	it("adds a new blocklist domain as the admin", async () => {
		const response = await send("PUT", `/signup-domain-blocklist/${encodeURIComponent("@Throwaway.test")}`, { enabled: true, note: "Seen 2026-12-01" });
		expect(response.status).toBe(200);
		const insert = calls.find((call) => call.method === "POST" && call.url.pathname === "/rest/v1/signup_domain_blocklist");
		expect(insert?.body).toMatchObject({ domain: "throwaway.test", enabled: true, note: "Seen 2026-12-01", created_by: ADMIN, updated_by: ADMIN });
		expect(calls.some((call) => call.method === "DELETE")).toBe(false);
	});
});
