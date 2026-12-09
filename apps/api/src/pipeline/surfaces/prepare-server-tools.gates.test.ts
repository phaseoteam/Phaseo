import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PipelineContext } from "@pipeline/before/types";
import { clearRuntime, configureRuntime } from "@/runtime/env";
import type { GatewayBindings } from "@/runtime/env.types";
import { __resetFeatureGateCacheForTests } from "@core/feature-flags";
import { resolveGatewayMcpToolset } from "./mcp-gateway-tools";
import { gatewayMcpDepsFor, prepareTextServerTools } from "./prepare-server-tools";

// The Statsig gates mcp_connections and mcp_url_servers decide, per caller, whether the
// gateway runs MCP servers. Statsig is faked; nothing leaves the process.

const BINDINGS = {
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "service-role",
	STATSIG_SERVER_KEY: "statsig-server-key",
	MCP_CONNECTIONS_KEY_V1: Buffer.alloc(32, 3).toString("base64"),
} as unknown as GatewayBindings;

const urlServer = { type: "phaseo:mcp", url: "https://mcp.example.test/mcp", name: "tracker" };
const connectionServer = { type: "phaseo:mcp", server: "linear" };

function ctx(userId: string): PipelineContext {
	return {
		workspaceId: "ws-1",
		keyId: "key-1",
		internal: false,
		mcpAccess: { userId, connectionsAllowed: true, connectionsDenial: null, promptInjectionAction: null },
	} as unknown as PipelineContext;
}

/** Statsig answering from a table of gate name to the user IDs it is on for. */
function statsig(on: Record<string, string[]>) {
	const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as { gateName: string; user: { userID: string } };
		return Response.json({ value: (on[body.gateName] ?? []).includes(body.user.userID) });
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function prepare(user: string, tools: Array<Record<string, unknown>>) {
	return prepareTextServerTools({ model: "m", messages: [], tools }, "openai.chat.completions", () => gatewayMcpDepsFor(ctx(user)));
}

beforeEach(() => {
	__resetFeatureGateCacheForTests();
	configureRuntime(BINDINGS);
});

afterEach(() => {
	clearRuntime();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("gateway MCP gates", () => {
	it("answers 400 mcp_unavailable for every kind of server when both gates are off", async () => {
		statsig({});
		for (const tools of [[urlServer], [connectionServer], [urlServer, connectionServer]]) {
			expect(await prepare("user-a", tools)).toMatchObject({ ok: false, status: 400, code: "mcp_unavailable" });
		}
	});

	it("turns connections on for one user only", async () => {
		const fetchMock = statsig({ mcp_connections: ["user-a"] });
		expect(await gatewayMcpDepsFor(ctx("user-a"))).toMatchObject({ connectionsEnabled: true, urlServersEnabled: false, owner: { workspaceId: "ws-1", userId: "user-a" } });
		expect(await gatewayMcpDepsFor(ctx("user-b"))).toBeNull();
		expect(await prepare("user-b", [connectionServer])).toMatchObject({ ok: false, status: 400, code: "mcp_unavailable" });
		const asked = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).user);
		expect(asked[0]).toMatchObject({ userID: "user-a", customIDs: { workspaceID: "ws-1", apiKeyID: "key-1" } });
	});

	it("fails closed when Statsig can't be reached", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("statsig down"); }));
		expect(await gatewayMcpDepsFor(ctx("user-a"))).toBeNull();
		expect(await prepare("user-a", [urlServer])).toMatchObject({ ok: false, status: 400, code: "mcp_unavailable" });
	});

	it("decides URL servers apart from connections", async () => {
		statsig({ mcp_url_servers: ["user-a"] });
		const urlOnly = await gatewayMcpDepsFor(ctx("user-a"));
		expect(urlOnly).toMatchObject({ connectionsEnabled: false, urlServersEnabled: true, hub: null });
		expect(await resolveGatewayMcpToolset([{ kind: "connection", ref: "linear" }], urlOnly!)).toMatchObject({ ok: false, error: { status: 400, code: "mcp_unavailable" } });

		__resetFeatureGateCacheForTests();
		statsig({ mcp_connections: ["user-a"] });
		const connectionsOnly = await gatewayMcpDepsFor(ctx("user-a"));
		expect(connectionsOnly).toMatchObject({ connectionsEnabled: true, urlServersEnabled: false });
		expect(connectionsOnly?.hub).not.toBeNull();
		expect(await resolveGatewayMcpToolset([{ kind: "url", url: urlServer.url, name: "tracker" }], connectionsOnly!))
			.toMatchObject({ ok: false, error: { status: 400, code: "mcp_url_servers_unavailable" } });
	});

	it("keeps connections off and logs when the gate is on but the encryption key is missing", async () => {
		clearRuntime();
		configureRuntime({ ...BINDINGS, MCP_CONNECTIONS_KEY_V1: undefined } as GatewayBindings);
		statsig({ mcp_connections: ["user-a"] });
		const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const deps = await gatewayMcpDepsFor(ctx("user-a"));
		expect(deps).toMatchObject({ connectionsEnabled: true, hub: null });
		expect(logged).toHaveBeenCalledWith("mcp_connections_key_missing", expect.anything());
		expect(await resolveGatewayMcpToolset([{ kind: "connection", ref: "linear" }], deps!)).toMatchObject({ ok: false, error: { code: "mcp_connections_unavailable" } });
	});
});
