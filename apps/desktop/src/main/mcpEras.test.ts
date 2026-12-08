import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { acceptedContent, createMcpHandler, Server as ModernServer } from "@modelcontextprotocol/server";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server as LegacyServer } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport as LegacyServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client as ModernClient, StreamableHTTPClientTransport } from "./mcpTestClient";
import { readMcpBody } from "./mcpHttpServer";
import { closePhaseoMcpPool, connectPhaseoMcp, phaseoMcpPool } from "./phaseoMcp";
import { OrchestratorMcp } from "./orchestratorMcp";
import type { ThreadTools } from "../shared/orchestration";
import type { McpConnection } from "../shared/mcp";
import type { AgentCallbacks } from "./agentAdapter";

/**
 * MCP 2026-07-28 drops the initialize handshake and sessions, and has a server ask for input by answering a call with
 * input_required. These check that Phaseo works with servers and agents on either side of that change: its client with a
 * modern-only and a 2025-only server, and its own servers with 2026-07-28 requests and a 1.x (2025) client.
 */
phaseoMcpPool.idleMs = 0;
const modern = "2026-07-28";
const listening: HttpServer[] = [];
afterEach(async () => { await closePhaseoMcpPool(); await Promise.all(listening.splice(0).map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }))); });

async function listen(handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>) {
	const server = createServer((request, response) => void handle(request, response).catch(() => { if (!response.headersSent) response.writeHead(500).end(); }));
	listening.push(server);
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("No port");
	return `http://127.0.0.1:${address.port}/mcp`;
}
const form = { type: "object", properties: { topic: { type: "string", enum: ["work", "personal"] } }, required: ["topic"] };
const callbacks = (onForm: Mock<NonNullable<AgentCallbacks["onForm"]>>): AgentCallbacks => ({ onSession: () => {}, onDelta: () => {}, onApproval: async () => "accept" as const, onForm });
const connection = (url: string): McpConnection => ({ id: randomUUID(), name: "Notes", enabled: true, transport: "http", url });

describe("Phaseo's MCP client", () => {
	it("speaks 2026-07-28 to a modern-only server and answers its input_required with the person's form", async () => {
		const seen: { era: string; method?: string | null; name?: string | null; session?: string | null }[] = [];
		const handler = createMcpHandler(({ era }) => {
			const mcp = new ModernServer({ name: "modern-only", version: "1" }, { capabilities: { tools: {} } });
			mcp.setRequestHandler("tools/list", async () => ({ tools: [{ name: "lookup", description: "Look up notes", inputSchema: { type: "object" } }] }));
			mcp.setRequestHandler("tools/call", async (_request, ctx) => {
				const answer = acceptedContent<{ topic: string }>(ctx.mcpReq.inputResponses, "topic");
				// No server-to-client request in this era: the call itself says what it needs, and the client calls again with it.
				if (!answer) return { resultType: "input_required", inputRequests: { topic: { method: "elicitation/create", params: { mode: "form", message: "Which notes?", requestedSchema: form } } } } as never;
				return { content: [{ type: "text", text: `${era}:${answer.topic}` }] };
			});
			return mcp;
		}, { legacy: "reject" });
		const url = await listen(async (request, response) => {
			const body = await readMcpBody(request);
			seen.push({ era: "request", method: request.headers["mcp-method"] as string, name: request.headers["mcp-name"] as string, session: request.headers["mcp-session-id"] as string });
			const answer = await handler.fetch(new Request(`http://${request.headers.host}${request.url}`, { method: "POST", headers: request.headers as Record<string, string>, body: JSON.stringify(body) }), { parsedBody: body });
			response.writeHead(answer.status, Object.fromEntries(answer.headers)); response.end(Buffer.from(await answer.arrayBuffer()));
		});
		const onForm = vi.fn<NonNullable<AgentCallbacks["onForm"]>>().mockResolvedValue({ topic: "work" });
		const session = await connectPhaseoMcp([connection(url)], process.cwd(), new AbortController().signal, callbacks(onForm));
		try {
			const execute = session.tools[0].execute;
			if (typeof execute !== "function") throw new Error("No execute");
			expect(await execute({}, {} as never)).toMatchObject({ content: [{ type: "text", text: "modern:work" }] });
			expect(onForm).toHaveBeenCalledOnce();
			expect(onForm.mock.calls[0][0].title).toBe("Notes: Which notes?");
			// Discover first, then stateless requests that name themselves in headers; never an initialize or a session.
			expect(seen.map(entry => entry.method)).toEqual(["server/discover", "tools/list", "tools/call", "tools/call"]);
			expect(seen.filter(entry => entry.method === "tools/call").map(entry => entry.name)).toEqual(["lookup", "lookup"]);
			expect(seen.every(entry => !entry.session)).toBe(true);
		} finally { await session.close(); await handler.close(); }
	});

	it.each([400, 500])("falls back to the 2025 handshake for a 2025-only server that refuses the probe with %i, and answers its elicitation request", async refusal => {
		const sessions = new Map<string, LegacyServerTransport>(), methods: string[] = [];
		const url = await listen(async (request, response) => {
			const id = request.headers["mcp-session-id"] as string | undefined;
			if (request.method !== "POST") { const transport = id ? sessions.get(id) : undefined; if (!transport) { response.writeHead(id ? 404 : 405).end(); return; } await transport.handleRequest(request, response); return; }
			const body = await readMcpBody(request) as { method?: string };
			methods.push(body.method ?? "response");
			let transport = id ? sessions.get(id) : undefined;
			if (!transport) {
				// A 1.x server: anything but initialize before a session exists is refused, as 2025 servers do.
				if (body.method !== "initialize") { response.writeHead(refusal, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Bad Request: No valid session ID provided" } })); return; }
				const created = new LegacyServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: sessionId => { sessions.set(sessionId, created); } });
				const mcp = new LegacyServer({ name: "legacy-only", version: "1" }, { capabilities: { tools: {} } });
				mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "lookup", inputSchema: { type: "object" as const } }] }));
				mcp.setRequestHandler(CallToolRequestSchema, async () => {
					const answer = await mcp.elicitInput({ message: "Which notes?", requestedSchema: form as never });
					return { content: [{ type: "text" as const, text: `legacy:${answer.action}:${(answer.content as { topic?: string } | undefined)?.topic}` }] };
				});
				await mcp.connect(created); transport = created;
			}
			await transport.handleRequest(request, response, body);
		});
		const onForm = vi.fn<NonNullable<AgentCallbacks["onForm"]>>().mockResolvedValue({ topic: "personal" });
		const session = await connectPhaseoMcp([connection(url)], process.cwd(), new AbortController().signal, callbacks(onForm));
		try {
			const execute = session.tools[0].execute;
			if (typeof execute !== "function") throw new Error("No execute");
			expect(await execute({}, {} as never)).toMatchObject({ content: [{ type: "text", text: "legacy:accept:personal" }] });
			expect(onForm).toHaveBeenCalledOnce();
			// The modern probe was refused, so the client used initialize like a 2025 client.
			expect(methods.slice(0, 3)).toEqual(["server/discover", "initialize", "notifications/initialized"]);
		} finally { await session.close(); }
		// Known to be a 2025 server now, so the next connection goes straight to initialize.
		methods.length = 0;
		const again = await connectPhaseoMcp([{ ...connection(url), id: randomUUID() }], process.cwd(), new AbortController().signal, callbacks(onForm));
		await again.close();
		expect(methods[0]).toBe("initialize");
	});
});

describe("Phaseo's MCP servers for outside agents", () => {
	const service: ThreadTools = { list: () => [], read: vi.fn(), delegate: vi.fn(), wait: vi.fn(), interrupt: vi.fn() };
	const envelope = { "io.modelcontextprotocol/protocolVersion": modern, "io.modelcontextprotocol/clientInfo": { name: "raw-agent", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
	const post = (url: string, headers: Record<string, string>, method: string, params: Record<string, unknown>, extra: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": modern, "Mcp-Method": method, ...extra }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: envelope } }) });

	it("answers 2026-07-28 server/discover and tools/call with MCP-Method and MCP-Name headers, statelessly", async () => {
		const orchestrator = new OrchestratorMcp(), session = await orchestrator.session(service, async () => true);
		if (session.connection.transport !== "http") throw new Error("Expected HTTP");
		const { url, headers } = session.connection;
		try {
			const discover = await post(url, headers ?? {}, "server/discover", {});
			expect(discover.status).toBe(200);
			expect(discover.headers.get("mcp-session-id")).toBeNull();
			const found = await discover.json() as { result: { supportedVersions: string[]; capabilities: { tools?: unknown } } };
			expect(found.result.supportedVersions).toContain(modern);
			expect(found.result.capabilities.tools).toBeDefined();
			const call = await post(url, headers ?? {}, "tools/call", { name: "list_threads", arguments: {} }, { "Mcp-Name": "list_threads" });
			expect(call.status).toBe(200);
			expect(await call.json()).toMatchObject({ result: { resultType: "complete", content: [{ type: "text", text: "[]" }] } });
			// The header must name the same tool as the body.
			const mismatched = await post(url, headers ?? {}, "tools/call", { name: "list_threads", arguments: {} }, { "Mcp-Name": "read_thread" });
			expect(await mismatched.json()).toMatchObject({ error: { code: -32020 } });
			// The SDK client picks the modern era against it.
			const client = new ModernClient({ name: "modern-agent", version: "1" });
			await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
			expect(client.getProtocolEra()).toBe("modern");
			expect(await client.callTool({ name: "list_threads", arguments: {} })).toMatchObject({ content: [{ type: "text", text: "[]" }] });
			await client.close();
		} finally { session.close(); await orchestrator.close(); }
	});

	it("still serves a 2025 agent: initialize, then tools over the same stateless endpoint", async () => {
		const orchestrator = new OrchestratorMcp(), session = await orchestrator.session(service, async () => true);
		if (session.connection.transport !== "http") throw new Error("Expected HTTP");
		const { url, headers } = session.connection;
		try {
			const hello = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "old-agent", version: "1" } } }) });
			expect(hello.headers.get("content-type")).toContain("application/json");
			expect(await hello.json()).toMatchObject({ result: { protocolVersion: "2025-11-25", serverInfo: { name: "phaseo-orchestrator" } } });
			const client = new LegacyClient({ name: "old-agent", version: "1" });
			await client.connect(new LegacyClientTransport(new URL(url), { requestInit: { headers } }));
			expect((await client.listTools()).tools.map(tool => tool.name)).toContain("list_threads");
			expect(await client.callTool({ name: "list_threads", arguments: {} })).toMatchObject({ content: [{ type: "text", text: "[]" }] });
			await client.close();
		} finally { session.close(); await orchestrator.close(); }
	});
});
