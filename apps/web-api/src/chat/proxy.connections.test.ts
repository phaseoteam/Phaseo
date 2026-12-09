import { afterEach, describe, expect, it, vi } from "vitest";
import { chatRequestUsesConnections, ensureChatGatewayKey } from "./proxy";

const WORKSPACE_ID = "20000000-0000-4000-8000-000000000001";
const USER = { id: "10000000-0000-4000-8000-000000000001", appMetadata: {} };
const ENV = {
	CHAT_ROUTE_KEY_SEED: "seed",
	KEY_PEPPER_ACTIVE: "pepper",
	PHASEO_MANAGEMENT_KEY: "mgmt",
	PHASEO_CONTROL_SECRET: "control",
	GATEWAY_API_ORIGIN: "https://gateway.test",
	MCP_HUB_ENABLED: "true",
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

afterEach(() => vi.unstubAllGlobals());

describe("chatRequestUsesConnections", () => {
	it("is true only for phaseo:mcp tools with the hub on", () => {
		const body = { tools: [{ type: "phaseo:web_search" }, { type: "phaseo:mcp", server: "linear" }] };
		expect(chatRequestUsesConnections(ENV, body)).toBe(true);
		expect(chatRequestUsesConnections(ENV, { tools: [{ type: "phaseo:web_search" }] })).toBe(false);
		expect(chatRequestUsesConnections(ENV, undefined)).toBe(false);
		expect(chatRequestUsesConnections({ ...ENV, MCP_HUB_ENABLED: undefined }, body)).toBe(false);
	});
});

describe("ensureChatGatewayKey with connections", () => {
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
