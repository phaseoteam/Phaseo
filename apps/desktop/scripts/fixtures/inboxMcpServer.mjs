// A stand-in mail server over stdio for UI previews: one subscribable resource (the unread mail) and log alerts, like a real
// mail or monitoring MCP server. It stays quiet, so a preview never wakes an Orbit.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new McpServer({ name: "mail", version: "1.0.0" }, { capabilities: { resources: { subscribe: true }, logging: {} } });
server.registerResource("unread", "mail://inbox/unread", { mimeType: "text/plain" }, async uri => ({ contents: [{ uri: uri.href, text: "3 unread" }] }));
server.server.setRequestHandler(SubscribeRequestSchema, async () => ({}));
server.server.setRequestHandler(UnsubscribeRequestSchema, async () => ({}));
await server.connect(new StdioServerTransport());
