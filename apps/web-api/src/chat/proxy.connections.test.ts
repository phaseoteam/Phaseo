import { afterEach, describe, expect, it, vi } from "vitest";
import { chatRequestUsesConnections, ensureChatGatewayKey } from "./proxy";
import { __resetMcpConnectionsGateCacheForTests } from "@/lib/mcp-connections-access";

const WORKSPACE_ID = "20000000-0000-4000-8000-000000000001";
const USER = { id: "10000000-0000-4000-8000-000000000001", appMetadata: {} };
const ENV = {
	CHAT_ROUTE_KEY_SEED: "seed",
	KEY_PEPPER_ACTIVE: "pepper",
	PHASEO_MANAGEMENT_KEY: "mgmt",
	PHASEO_CONTROL_SECRET: "control",
	GATEWAY_API_ORIGIN: "https://gateway.test",
	// Local development without a Statsig key: the mcp_connections gate is on.
	ENV: "development",
} as any;

/** The keys and workspaces queries ensureChatGatewayKey makes, from memory. */
function fakeClient(existingKey: Record<string, unknown> | null) {
	const writes: Array<{ op: "insert" | "update"; values: Record<string, unknown> }> = [];
	const from = (table: string) => {
		const builder: any = {
			select: () => builder,
			eq: () => builder,
			maybeSingle: async () => ({ data: table === "keys" ? existingKey : { restricted_at: null }, error: null }),
			insert: async (values: Record<string, unknown>) => { writes.push({ op: "insert", values }); return { error: null }; },
			update: (values: Record<string, unknown>) => {
				writes.push({ op: "update", values });
				const chain: any = { eq: () => chain, then: (resolve: (value: unknown) => unknown) => resolve({ error: null }) };
				return chain;
			},
		};
		return builder;
	};
	return { client: { from } as any, writes };
}

afterEach(() => {
	vi.unstubAllGlobals();
	__resetMcpConnectionsGateCacheForTests();
});

describe("chatRequestUsesConnections", () => {
	it("is true only for phaseo:mcp tools", () => {
		const body = { tools: [{ type: "phaseo:web_search" }, { type: "phaseo:mcp", server: "linear" }] };
		expect(chatRequestUsesConnections(body)).toBe(true);
		expect(chatRequestUsesConnections({ tools: [{ type: "phaseo:web_search" }] })).toBe(false);
		expect(chatRequestUsesConnections(undefined)).toBe(false);
	});
});

describe("ensureChatGatewayKey with connections", () => {
	it("leaves connections off for people outside the mcp_connections gate, or when Statsig fails", async () => {
		const PROD = { ...ENV, ENV: "production", STATSIG_SERVER_KEY: "statsig-server-key" };
		const statsigOn = new Set(["someone-else"]);
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (!String(input).startsWith("https://api.statsig.com/")) return new Response(null, { status: 200 });
			const body = JSON.parse(String(init?.body)) as { gateName: string; user: { userID: string } };
			return Response.json({ value: body.gateName === "mcp_connections" && statsigOn.has(body.user.userID) });
		}));
		const off = fakeClient(null);
		await ensureChatGatewayKey(PROD, { user: USER, client: off.client, workspaceId: WORKSPACE_ID }, () => {}, { connections: true });
		expect(off.writes[0]!.values).not.toHaveProperty("connections_enabled");

		statsigOn.add(USER.id);
		__resetMcpConnectionsGateCacheForTests();
		const on = fakeClient(null);
		await ensureChatGatewayKey(PROD, { user: USER, client: on.client, workspaceId: WORKSPACE_ID }, () => {}, { connections: true });
		expect(on.writes[0]!.values).toMatchObject({ connections_enabled: true });

		__resetMcpConnectionsGateCacheForTests();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("statsig down"); }));
		const failing = fakeClient(null);
		await ensureChatGatewayKey(PROD, { user: USER, client: failing.client, workspaceId: WORKSPACE_ID }, () => {}, { connections: true });
		expect(failing.writes[0]!.values).not.toHaveProperty("connections_enabled");
	});

	it("creates the managed key with connections on when the first chat uses them", async () => {
		const { client, writes } = fakeClient(null);
		const result = await ensureChatGatewayKey(ENV, { user: USER, client, workspaceId: WORKSPACE_ID }, () => {}, { connections: true });
		expect(result).toMatchObject({ userId: USER.id, workspaceId: WORKSPACE_ID });
		expect(writes).toEqual([{ op: "insert", values: expect.objectContaining({ name: "__chat_route_managed_key__", connections_enabled: true, created_by: USER.id }) }]);
	});

	it("leaves the setting alone for chats without connections", async () => {
		const { client, writes } = fakeClient(null);
		await ensureChatGatewayKey(ENV, { user: USER, client, workspaceId: WORKSPACE_ID }, () => {});
		expect(writes[0]!.values).not.toHaveProperty("connections_enabled");
	});

	it("turns it on for an existing key and refreshes the gateway's copy before answering", async () => {
		const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const { client, writes } = fakeClient({ id: "key_1", workspace_id: WORKSPACE_ID, status: "active", hash: "", connections_enabled: false });
		const waitUntil = vi.fn();
		const result = await ensureChatGatewayKey(ENV, { user: USER, client, workspaceId: WORKSPACE_ID }, waitUntil, { connections: true });
		expect(result).toHaveProperty("apiKey");
		expect(writes).toEqual([{ op: "update", values: { connections_enabled: true } }]);
		expect(fetchMock).toHaveBeenCalledWith("https://gateway.test/v1/keys/key_1/invalidate", expect.objectContaining({ method: "POST" }));
		expect(waitUntil).not.toHaveBeenCalled();
	});

	it("fails the request when the gateway can't be refreshed", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
		const { client } = fakeClient({ id: "key_1", workspace_id: WORKSPACE_ID, status: "active", hash: "", connections_enabled: false });
		const result = await ensureChatGatewayKey(ENV, { user: USER, client, workspaceId: WORKSPACE_ID }, () => {}, { connections: true });
		expect(result).toMatchObject({ status: 503, code: "chat_key_sync_failed" });
	});

	it("does nothing more once the key already has connections", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const { client, writes } = fakeClient({ id: "key_1", workspace_id: WORKSPACE_ID, status: "active", hash: "", connections_enabled: true });
		await ensureChatGatewayKey(ENV, { user: USER, client, workspaceId: WORKSPACE_ID }, () => {}, { connections: true });
		expect(writes).toEqual([]);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
