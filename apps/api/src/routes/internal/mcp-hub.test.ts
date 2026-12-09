import { beforeEach, describe, expect, it, vi } from "vitest";

const authenticateManagement = vi.fn();
const listHubTools = vi.fn();
const callHubTool = vi.fn();
const inserted: Array<Record<string, unknown>> = [];

vi.mock("@/pipeline/before/auth", () => ({ authenticateManagement: (...args: unknown[]) => authenticateManagement(...args) }));
vi.mock("@core/mcp-hub/hub", async (importOriginal) => ({
	...(await importOriginal<typeof import("@core/mcp-hub/hub")>()),
	listHubTools: (...args: unknown[]) => listHubTools(...args),
	callHubTool: (...args: unknown[]) => callHubTool(...args),
}));
vi.mock("@/runtime/env", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/runtime/env")>()),
	getSupabaseAdmin: () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { inserted.push(row); return { error: null }; } }) }),
}));

import { Hono } from "hono";
import { internalMcpHubRoutes } from "./mcp-hub";
import { HubError } from "@core/mcp-hub/hub";
import { __resetFeatureGateCacheForTests } from "@core/feature-flags";

const SECRET = "s".repeat(64);
const RESOURCE = "https://mcp.phaseo.app/mcp";
const env = {
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "service-role",
	GATEWAY_CACHE: {} as KVNamespace,
	PHASEO_MCP_RESOURCE_SERVER_SECRET: SECRET,
	MCP_CONNECTIONS_KEY_V1: Buffer.alloc(32, 1).toString("base64"),
};
const app = new Hono().route("/internal/mcp-hub", internalMcpHubRoutes as never);
const executionCtx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as any;

function post(path: string, body: Record<string, unknown>, options: { secret?: string; env?: Record<string, unknown> } = {}) {
	return app.request(`https://gateway.test/internal/mcp-hub${path}`, {
		method: "POST",
		headers: { authorization: `Basic ${btoa(`phaseo_mcp_resource_server:${options.secret ?? SECRET}`)}`, "content-type": "application/json" },
		body: JSON.stringify({ subject_token: "person-token", resource: RESOURCE, ...body }),
	}, { ...env, ...options.env }, executionCtx);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	__resetFeatureGateCacheForTests();
	inserted.length = 0;
	authenticateManagement.mockResolvedValue({ ok: true, authMethod: "oauth", userId: "user-a", workspaceId: "ws-1", oauthResource: RESOURCE, oauthScopes: ["models:read", "connections:use"] });
	listHubTools.mockResolvedValue({ tools: [], connections: [] });
	callHubTool.mockResolvedValue({ result: { content: [{ type: "text", text: "ok" }] }, status: "ok", errorCode: null, injectionFlagged: false, responseBytes: 42 });
});

describe("internal MCP hub routes", () => {
	it("needs the resource server secret and a token for this resource with connections:use", async () => {
		expect((await post("/tools", {}, { secret: "wrong".repeat(13) })).status).toBe(401);

		authenticateManagement.mockResolvedValueOnce({ ok: true, authMethod: "oauth", userId: "user-a", workspaceId: "ws-1", oauthResource: "https://elsewhere.test/mcp", oauthScopes: ["connections:use"] });
		expect((await post("/tools", {})).status).toBe(401);
		authenticateManagement.mockResolvedValueOnce({ ok: true, authMethod: "oauth", userId: "user-a", workspaceId: "ws-1", oauthResource: RESOURCE, oauthScopes: ["models:read"] });
		expect((await post("/tools", {})).status).toBe(403);
		expect(listHubTools).not.toHaveBeenCalled();

		expect((await post("/tools", {})).status).toBe(200);
		expect(listHubTools).toHaveBeenCalledWith(expect.anything(), { workspaceId: "ws-1", userId: "user-a" });
		const checked = authenticateManagement.mock.calls.at(-1)?.[0] as Request;
		expect(checked.headers.get("authorization")).toBe("Bearer person-token");
	});

	it("calls the tool as the token's owner and logs sizes and outcome, not content", async () => {
		const response = await post("/call", { connection_id: "conn-1", tool: "list_issues", arguments: { query: "secret project" } });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ result: { content: [{ type: "text", text: "ok" }] }, injectionFlagged: false });
		expect(callHubTool).toHaveBeenCalledWith(expect.anything(), { workspaceId: "ws-1", userId: "user-a" }, { connectionId: "conn-1", tool: "list_issues", arguments: { query: "secret project" } });
		expect(inserted).toHaveLength(1);
		expect(inserted[0]).toMatchObject({ workspace_id: "ws-1", user_id: "user-a", connection_id: "conn-1", tool_name: "list_issues", status: "ok", response_bytes: 42, surface: "mcp" });
		expect(JSON.stringify(inserted[0])).not.toContain("secret project");
	});

	it("logs refusals and does not log calls to connections the person doesn't have", async () => {
		callHubTool.mockRejectedValueOnce(new HubError("tool_disabled", "off"));
		expect((await post("/call", { connection_id: "conn-1", tool: "delete_issue" })).status).toBe(409);
		expect(inserted.at(-1)).toMatchObject({ status: "blocked", error_code: "tool_disabled" });

		callHubTool.mockRejectedValueOnce(new HubError("not_found", "gone"));
		const before = inserted.length;
		expect((await post("/call", { connection_id: "someone-elses", tool: "x" })).status).toBe(404);
		expect(inserted.length).toBe(before);
	});
});

describe("the mcp_connections gate", () => {
	const STATSIG = { STATSIG_SERVER_KEY: "statsig-server-key" };
	/** Statsig with the gate on for these user IDs; anything else is off. */
	function statsig(on: string[]) {
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body)) as { gateName: string; user: { userID: string } };
			return Response.json({ value: body.gateName === "mcp_connections" && on.includes(body.user.userID) });
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}
	const as = (userId: string) => authenticateManagement.mockResolvedValue({ ok: true, authMethod: "oauth", userId, workspaceId: "ws-1", oauthResource: RESOURCE, oauthScopes: ["connections:use"] });

	it("answers connections_unavailable when it is off, without touching the hub", async () => {
		statsig([]);
		for (const path of ["/tools", "/call"]) {
			const response = await post(path, { connection_id: "conn-1", tool: "list_issues" }, { env: STATSIG });
			expect(response.status).toBe(404);
			expect(await response.json()).toEqual({ error: "connections_unavailable" });
		}
		expect(listHubTools).not.toHaveBeenCalled();
		expect(callHubTool).not.toHaveBeenCalled();
	});

	it("turns on for one user only", async () => {
		const fetchMock = statsig(["user-a"]);
		as("user-a");
		expect((await post("/tools", {}, { env: STATSIG })).status).toBe(200);
		as("user-b");
		expect((await post("/tools", {}, { env: STATSIG })).status).toBe(404);
		expect(listHubTools).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).user.customIDs.workspaceID)).toEqual(["ws-1", "ws-1"]);
	});

	it("fails closed when Statsig can't be reached", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("statsig down"); }));
		expect((await post("/tools", {}, { env: STATSIG })).status).toBe(404);
		__resetFeatureGateCacheForTests();
		vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
		expect((await post("/tools", {}, { env: STATSIG })).status).toBe(404);
		expect(listHubTools).not.toHaveBeenCalled();
	});

	it("stays off and logs when the gate is on but the encryption key is missing", async () => {
		statsig(["user-a"]);
		const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const response = await post("/tools", {}, { env: { ...STATSIG, MCP_CONNECTIONS_KEY_V1: undefined } });
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "connections_unavailable" });
		expect(logged).toHaveBeenCalledWith("mcp_connections_key_missing", expect.anything());
	});
});
