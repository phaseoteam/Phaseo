import type { IncomingMessage, ServerResponse } from "node:http";
import type { Server } from "@modelcontextprotocol/server";
import { loadedMcpServerSdk, mcpServerSdk } from "./mcpSdk";

/** A JSON request body, read up to 4 MB. */
export async function readMcpBody(request: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = []; let size = 0;
	for await (const chunk of request) { size += (chunk as Buffer).length; if (size > 4 * 1024 * 1024) throw new Error("too large"); chunks.push(chunk as Buffer); }
	return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

/** The clientInfo a request names: the 2025 `initialize` params, or the 2026-07-28 per-request `_meta` envelope. */
export function mcpClientInfo(body: unknown): { name?: unknown; version?: unknown; initialize: boolean } | undefined {
	for (const message of (Array.isArray(body) ? body : [body]) as { method?: unknown; params?: { clientInfo?: { name?: unknown; version?: unknown }; _meta?: Record<string, unknown> } }[]) {
		if (message?.method === "initialize") return { ...message.params?.clientInfo, initialize: true };
		const info = message?.params?._meta?.["io.modelcontextprotocol/clientInfo"] as { name?: unknown; version?: unknown } | undefined;
		if (info && typeof info === "object") return { name: info.name, version: info.version, initialize: false };
	}
	return undefined;
}

// Hop-by-hop and length headers describe the Node request, not the rebuilt one.
const dropped = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade"]);

/**
 * Answers one MCP POST (already authorized, body already read) with a fresh server from `create`, in whichever protocol
 * era the client speaks. 2026-07-28 traffic (the `_meta` envelope, `server/discover`, MCP-Method/MCP-Name headers) goes to
 * the SDK's stateless handler. 2025 traffic (`initialize`, no session) goes to a stateless Streamable HTTP transport that
 * answers in plain JSON, as the 1.x server did, so agents on either version work. `signal` aborts when the client goes away.
 */
export async function serveMcpRequest(request: IncomingMessage, response: ServerResponse, body: unknown, create: () => Server, signal: AbortSignal) {
	const { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport } = loadedMcpServerSdk() ?? await mcpServerSdk();
	const headers = new Headers();
	for (const [name, value] of Object.entries(request.headers)) if (value !== undefined && !dropped.has(name)) for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
	const web = new Request(`http://${request.headers.host ?? "127.0.0.1"}${request.url ?? "/"}`, { method: "POST", headers, body: JSON.stringify(body), signal });
	const cleanup: (() => Promise<unknown>)[] = [];
	response.on("close", () => { for (const close of cleanup) void close().catch(() => {}); });
	try {
		let answer: Response;
		if (await isLegacyRequest(web.clone(), body)) {
			const mcp = create(), transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
			cleanup.push(() => mcp.close());
			await mcp.connect(transport);
			answer = await transport.handleRequest(web, { parsedBody: body });
		} else {
			const handler = createMcpHandler(() => create(), { legacy: "reject", responseMode: "json" });
			cleanup.push(() => handler.close());
			answer = await handler.fetch(web, { parsedBody: body });
		}
		const outgoing: Record<string, string> = {};
		answer.headers.forEach((value, name) => { outgoing[name] = value; });
		response.writeHead(answer.status, outgoing);
		if (answer.body) for await (const chunk of answer.body) response.write(chunk);
		response.end();
	} catch { if (!response.headersSent) response.writeHead(500).end(); else response.destroy(); }
}
