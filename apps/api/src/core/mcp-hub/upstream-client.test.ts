import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	LEGACY_PROTOCOL_VERSION,
	MODERN_PROTOCOL_VERSION,
	McpInputRequiredError,
	McpUpstreamError,
	forgetMcpEras,
	knownMcpEra,
	mcpParamHeaders,
	withUpstreamSession,
} from "./upstream-client";

const SERVER = "https://mcp.example.test/mcp";
const TOOL = { name: "list_issues", description: "List issues", inputSchema: { type: "object" } };

type Seen = { method: string | undefined; headers: Headers; body: any; httpMethod: string };

function rpc(body: any, result: unknown, init?: ResponseInit) {
	return Response.json({ jsonrpc: "2.0", id: body.id, result }, init);
}

function rpcError(body: any, code: number, message: string, status: number, data?: unknown) {
	return Response.json({ jsonrpc: "2.0", id: body?.id ?? null, error: { code, message, ...(data ? { data } : {}) } }, { status });
}

function decodeHeader(value: string | null): string | null {
	const match = value?.match(/^=\?base64\?(.*)\?=$/);
	return match ? Buffer.from(match[1]!, "base64").toString("utf8") : value;
}

type ModernOptions = {
	tools?: Array<Record<string, unknown>>;
	ttlMs?: number;
	onCall?: (body: any, headers: Headers) => Response | null;
	sse?: boolean;
};

/** A server that speaks only 2026-07-28: validates headers and _meta, rejects initialize. */
function modernOnlyServer(options: ModernOptions = {}) {
	const seen: Seen[] = [];
	const fetch = vi.fn(async (_input: string, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		if (init?.method !== "POST") return new Response(null, { status: 405 });
		const body = JSON.parse(String(init.body));
		seen.push({ method: body.method, headers, body, httpMethod: init.method });
		const version = headers.get("mcp-protocol-version");
		const meta = body.params?._meta ?? {};
		if (!version || headers.get("mcp-method") !== body.method || meta["io.modelcontextprotocol/protocolVersion"] !== version) {
			return rpcError(body, -32020, "Header mismatch", 400);
		}
		if (version !== MODERN_PROTOCOL_VERSION) {
			return rpcError(body, -32022, "Unsupported protocol version", 400, { supported: [MODERN_PROTOCOL_VERSION], requested: version });
		}
		const needsName = body.method === "tools/call";
		if (needsName && decodeHeader(headers.get("mcp-name")) !== body.params.name) return rpcError(body, -32020, "Header mismatch: Mcp-Name", 400);
		const reply = (result: Record<string, unknown>) => {
			const message = { jsonrpc: "2.0", id: body.id, result: { resultType: "complete", ...result } };
			return options.sse
				? new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\ndata: ${JSON.stringify(message)}\n\n`, { headers: { "content-type": "text/event-stream" } })
				: Response.json(message);
		};
		if (body.method === "server/discover") return reply({ supportedVersions: [MODERN_PROTOCOL_VERSION], capabilities: { tools: {} }, ttlMs: 3_600_000, cacheScope: "public" });
		if (body.method === "tools/list") return reply({ tools: options.tools ?? [TOOL], ...(options.ttlMs !== undefined ? { ttlMs: options.ttlMs, cacheScope: "private" } : {}) });
		if (body.method === "tools/call") {
			const custom = options.onCall?.(body, headers);
			if (custom) return custom;
			return reply({ content: [{ type: "text", text: `called ${body.params.name}` }] });
		}
		return rpcError(body, -32601, "Method not found", 404);
	});
	return { fetch, seen };
}

/** A 2025-06-18 server: needs initialize and a session; answers anything else before it with a plain 400. */
function legacyOnlyServer(options: { discoverReply?: "jsonrpc-error" | "plain-400" | "405" } = {}) {
	const seen: Seen[] = [];
	let initialized = false;
	const fetch = vi.fn(async (_input: string, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		if (init?.method === "DELETE") {
			seen.push({ method: undefined, headers, body: null, httpMethod: "DELETE" });
			return new Response(null, { status: 204 });
		}
		const body = JSON.parse(String(init?.body));
		seen.push({ method: body.method, headers, body, httpMethod: "POST" });
		if (body.method === "initialize") {
			initialized = true;
			return rpc(body, { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "legacy", version: "1" } }, { headers: { "mcp-session-id": "sess-1" } });
		}
		if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
		if (!initialized || headers.get("mcp-session-id") !== "sess-1") {
			if (options.discoverReply === "jsonrpc-error") return rpcError(body, -32000, "Bad Request: Server not initialized", 400);
			if (options.discoverReply === "405") return new Response("Method Not Allowed", { status: 405 });
			return new Response("Bad Request", { status: 400 });
		}
		if (body.method === "tools/list") return rpc(body, { tools: [TOOL] });
		if (body.method === "tools/call") return rpc(body, { content: [{ type: "text", text: `legacy ${body.params.name}` }] });
		return rpcError(body, -32601, "Method not found", 200);
	});
	return { fetch, seen };
}

beforeEach(() => forgetMcpEras());

describe("MCP upstream client: modern (2026-07-28) servers", () => {
	it("lists and calls tools with per-request _meta and the HTTP request headers, and never initializes", async () => {
		const server = modernOnlyServer();
		const result = await withUpstreamSession(SERVER, "tok", server.fetch, async (session) => {
			expect(session.protocolEra).toBe("modern");
			const tools = await session.listTools();
			return { tools, call: await session.callTool("list_issues", { team: "ENG" }) };
		});
		expect(result.tools.map((tool) => tool.name)).toEqual(["list_issues"]);
		expect(result.call.content).toEqual([{ type: "text", text: "called list_issues" }]);
		expect(server.seen.map((entry) => entry.method)).toEqual(["server/discover", "tools/list", "tools/call"]);
		expect(server.seen.some((entry) => entry.method === "initialize" || entry.httpMethod === "DELETE")).toBe(false);
		const call = server.seen.at(-1)!;
		expect(call.headers.get("mcp-protocol-version")).toBe(MODERN_PROTOCOL_VERSION);
		expect(call.headers.get("mcp-method")).toBe("tools/call");
		expect(call.headers.get("mcp-name")).toBe("list_issues");
		expect(call.headers.get("mcp-session-id")).toBeNull();
		expect(call.headers.get("authorization")).toBe("Bearer tok");
		expect(call.body.params._meta).toEqual({
			"io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
			"io.modelcontextprotocol/clientCapabilities": {},
			"io.modelcontextprotocol/clientInfo": { name: "Phaseo", version: "1.0.0" },
		});
		expect(knownMcpEra(SERVER)).toBe("modern");
	});

	it("remembers the era and skips the discover probe next time", async () => {
		const server = modernOnlyServer();
		await withUpstreamSession(SERVER, null, server.fetch, (session) => session.listTools());
		await withUpstreamSession(SERVER, null, server.fetch, (session) => session.listTools());
		expect(server.seen.map((entry) => entry.method)).toEqual(["server/discover", "tools/list", "tools/list"]);
	});

	it("reads SSE replies and reports the tool list's ttlMs", async () => {
		const server = modernOnlyServer({ sse: true, ttlMs: 90_000 });
		const ttl = await withUpstreamSession(SERVER, null, server.fetch, async (session) => {
			await session.listTools();
			return session.toolsTtlMs;
		});
		expect(ttl).toBe(90_000);
	});

	it("base64-encodes a tool name that is not header-safe", async () => {
		const server = modernOnlyServer({ onCall: (body, headers) => rpc(body, { resultType: "complete", content: [], seenName: headers.get("mcp-name") }) });
		await withUpstreamSession(SERVER, null, server.fetch, (session) => session.callTool("météo", {}));
		const sent = server.seen.at(-1)!.headers.get("mcp-name");
		expect(sent).toBe(`=?base64?${Buffer.from("météo", "utf8").toString("base64")}?=`);
	});

	it("mirrors x-mcp-header parameters and drops tools with invalid annotations", async () => {
		const tools = [
			{ name: "execute_sql", inputSchema: { type: "object", properties: { region: { type: "string", "x-mcp-header": "Region" }, query: { type: "string" } } } },
			{ name: "bad_tool", inputSchema: { type: "object", properties: { items: { type: "array", items: { type: "string", "x-mcp-header": "Item" } } } } },
		];
		const server = modernOnlyServer({ tools });
		const listed = await withUpstreamSession(SERVER, null, server.fetch, async (session) => {
			const names = (await session.listTools()).map((tool) => tool.name);
			await session.callTool("execute_sql", { region: "us-west1", query: "select 1" });
			return names;
		});
		expect(listed).toEqual(["execute_sql"]);
		expect(server.seen.at(-1)!.headers.get("mcp-param-region")).toBe("us-west1");
	});

	it("re-reads the tool list and retries once on a header mismatch", async () => {
		const tools = [{ name: "execute_sql", inputSchema: { type: "object", properties: { region: { type: "string", "x-mcp-header": "Region" } } } }];
		const server = modernOnlyServer({
			tools,
			onCall: (body, headers) => headers.get("mcp-param-region") === body.params.arguments.region ? null : rpcError(body, -32020, "Header mismatch: Mcp-Param-Region missing", 400),
		});
		// A fresh session does not know the schema until it lists the tools.
		const result = await withUpstreamSession(SERVER, null, server.fetch, (session) => session.callTool("execute_sql", { region: "eu" }));
		expect(result.content).toEqual([{ type: "text", text: "called execute_sql" }]);
		expect(server.seen.map((entry) => entry.method)).toEqual(["server/discover", "tools/call", "tools/list", "tools/call"]);
	});

	it("keeps a modern server's unknown-method 404 as a JSON-RPC error instead of falling back", async () => {
		const server = modernOnlyServer();
		await expect(withUpstreamSession(SERVER, null, server.fetch, (session) => session.request("prompts/list"))).rejects.toMatchObject({ code: "rpc", rpcCode: -32601 });
		expect(server.seen.some((entry) => entry.method === "initialize")).toBe(false);
	});

	it("fails clearly when a modern server shares no version with us", async () => {
		const fetch = vi.fn(async (_input: string, init?: RequestInit) => rpcError(JSON.parse(String(init?.body)), -32022, "Unsupported protocol version", 400, { supported: ["2027-01-01"] }));
		await expect(withUpstreamSession(SERVER, null, fetch, (session) => session.listTools())).rejects.toMatchObject({ code: "protocol" });
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("passes a refused token through as unauthorized without guessing the era", async () => {
		const fetch = vi.fn(async () => new Response(null, { status: 401 }));
		await expect(withUpstreamSession(SERVER, "old", fetch, (session) => session.listTools())).rejects.toMatchObject({ code: "unauthorized", status: 401 });
		expect(knownMcpEra(SERVER)).toBeUndefined();
	});
});

describe("MCP upstream client: input_required (multi round-trip requests)", () => {
	it("surfaces an elicitation as a typed needs-input error and does not retry", async () => {
		const server = modernOnlyServer({
			onCall: (body) => rpc(body, {
				resultType: "input_required",
				inputRequests: {
					confirm: { method: "elicitation/create", params: { mode: "form", message: "Which project should the issue go in?", requestedSchema: { type: "object" } } },
				},
				requestState: "opaque",
			}),
		});
		const error = await withUpstreamSession(SERVER, null, server.fetch, (session) => session.callTool("create_issue", {})).catch((caught) => caught);
		expect(error).toBeInstanceOf(McpInputRequiredError);
		expect(error).toBeInstanceOf(McpUpstreamError);
		expect(error.code).toBe("input_required");
		expect(error.requests).toEqual([{ key: "confirm", method: "elicitation/create", message: "Which project should the issue go in?", url: undefined }]);
		expect(error.message).toContain("Which project should the issue go in?");
		expect(server.seen.filter((entry) => entry.method === "tools/call")).toHaveLength(1);
	});

	it("echoes a bare requestState once, then gives up rather than looping", async () => {
		const server = modernOnlyServer({ onCall: (body) => rpc(body, { resultType: "input_required", requestState: "s1" }) });
		await expect(withUpstreamSession(SERVER, null, server.fetch, (session) => session.callTool("slow", {}))).rejects.toBeInstanceOf(McpInputRequiredError);
		const calls = server.seen.filter((entry) => entry.method === "tools/call");
		expect(calls).toHaveLength(2);
		expect(calls[0]!.body.params.requestState).toBeUndefined();
		expect(calls[1]!.body.params.requestState).toBe("s1");
		expect(calls[1]!.body.id).not.toBe(calls[0]!.body.id);
	});

	it("completes when the requestState retry finishes", async () => {
		const server = modernOnlyServer({
			onCall: (body) => body.params.requestState === "s1" ? null : rpc(body, { resultType: "input_required", requestState: "s1" }),
		});
		const result = await withUpstreamSession(SERVER, null, server.fetch, (session) => session.callTool("slow", {}));
		expect(result.content).toEqual([{ type: "text", text: "called slow" }]);
	});
});

describe("MCP upstream client: legacy (2025) servers", () => {
	it.each(["plain-400", "jsonrpc-error", "405"] as const)("falls back to the initialize handshake (%s on the probe)", async (discoverReply) => {
		const server = legacyOnlyServer({ discoverReply });
		const result = await withUpstreamSession(SERVER, "tok", server.fetch, async (session) => {
			expect(session.protocolEra).toBe("legacy");
			const tools = await session.listTools();
			return { tools, call: await session.callTool("list_issues", {}) };
		});
		expect(result.tools.map((tool) => tool.name)).toEqual(["list_issues"]);
		expect(result.call.content).toEqual([{ type: "text", text: "legacy list_issues" }]);
		expect(server.seen.map((entry) => entry.method ?? entry.httpMethod)).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list", "tools/call", "DELETE"]);
		const call = server.seen[4]!;
		expect(call.headers.get("mcp-protocol-version")).toBe(LEGACY_PROTOCOL_VERSION);
		expect(call.headers.get("mcp-session-id")).toBe("sess-1");
		expect(call.body.params._meta).toBeUndefined();
		expect(knownMcpEra(SERVER)).toBe("legacy");
	});

	it("falls back when a server answers server/discover with a JSON-RPC method-not-found", async () => {
		// Some legacy servers accept any POST and answer unknown methods with -32601.
		const fetch = vi.fn(async (_input: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body ?? "null"));
			if (!body) return new Response(null, { status: 204 });
			if (body.method === "initialize") return rpc(body, { protocolVersion: "2025-03-26", capabilities: {} });
			if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
			if (body.method === "tools/list") return rpc(body, { tools: [TOOL] });
			return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
		});
		const tools = await withUpstreamSession(SERVER, null, fetch, (session) => session.listTools());
		expect(tools).toHaveLength(1);
		const lastHeaders = new Headers(fetch.mock.calls.at(-1)![1]!.headers);
		expect(lastHeaders.get("mcp-protocol-version")).toBe("2025-03-26");
	});

	it("goes straight to initialize once the server is known to be legacy", async () => {
		const server = legacyOnlyServer();
		await withUpstreamSession(SERVER, null, server.fetch, (session) => session.listTools());
		server.seen.length = 0;
		await withUpstreamSession(SERVER, null, server.fetch, (session) => session.listTools());
		expect(server.seen.map((entry) => entry.method ?? entry.httpMethod)).toEqual(["initialize", "notifications/initialized", "tools/list", "DELETE"]);
	});

	it("re-detects when a server remembered as legacy has moved to the modern protocol", async () => {
		const legacy = legacyOnlyServer();
		await withUpstreamSession(SERVER, null, legacy.fetch, (session) => session.listTools());
		expect(knownMcpEra(SERVER)).toBe("legacy");
		const modern = modernOnlyServer();
		const tools = await withUpstreamSession(SERVER, null, modern.fetch, (session) => session.listTools());
		expect(tools).toHaveLength(1);
		expect(knownMcpEra(SERVER)).toBe("modern");
	});

	it("re-detects when a server remembered as modern now only speaks the handshake", async () => {
		await withUpstreamSession(SERVER, null, modernOnlyServer().fetch, (session) => session.listTools());
		const legacy = legacyOnlyServer();
		const tools = await withUpstreamSession(SERVER, null, legacy.fetch, (session) => session.listTools());
		expect(tools).toHaveLength(1);
		expect(knownMcpEra(SERVER)).toBe("legacy");
	});
});

describe("MCP upstream client: dual-era servers", () => {
	it("stays modern when the server speaks both", async () => {
		const modern = modernOnlyServer();
		const fetch = vi.fn(async (input: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			if (body.method === "initialize") throw new Error("a dual-era server should be used in the modern era");
			return modern.fetch(input, init);
		});
		const tools = await withUpstreamSession(SERVER, null, fetch, (session) => session.listTools());
		expect(tools).toHaveLength(1);
	});

	it("falls back when the server lists only handshake-era versions", async () => {
		const legacy = legacyOnlyServer();
		const fetch = vi.fn(async (input: string, init?: RequestInit) => {
			const body = init?.body ? JSON.parse(String(init.body)) : null;
			if (body?.method === "server/discover") return rpcError(body, -32022, "Unsupported protocol version", 400, { supported: ["2025-11-25", "2025-06-18"] });
			return legacy.fetch(input, init);
		});
		const tools = await withUpstreamSession(SERVER, null, fetch, (session) => session.listTools());
		expect(tools).toHaveLength(1);
		expect(knownMcpEra(SERVER)).toBe("legacy");
	});
});

describe("x-mcp-header validation", () => {
	it("accepts annotations reachable through properties only", () => {
		expect(mcpParamHeaders({ type: "object", properties: { a: { type: "object", properties: { b: { type: "integer", "x-mcp-header": "B" } } } } })).toEqual([{ name: "B", path: ["a", "b"] }]);
	});

	it.each([
		["a number parameter", { properties: { n: { type: "number", "x-mcp-header": "N" } } }],
		["a duplicate name", { properties: { a: { type: "string", "x-mcp-header": "X" }, b: { type: "string", "x-mcp-header": "x" } } }],
		["an invalid token", { properties: { a: { type: "string", "x-mcp-header": "Bad Name" } } }],
		["a path through oneOf", { oneOf: [{ properties: { a: { type: "string", "x-mcp-header": "A" } } }] }],
	])("rejects %s", (_label, schema) => {
		expect(mcpParamHeaders(schema)).toBeNull();
	});
});
