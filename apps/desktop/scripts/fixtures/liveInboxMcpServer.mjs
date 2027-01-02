// A small mail server over stdio for live Orbit runs: the inbox is a JSON file (the first argument). A `list_unread` tool
// reads it, and `mail://inbox/unread` is a subscribable resource that sends resources/updated whenever the file changes.
import { readFileSync, statSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const file = process.argv[2];
const read = () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return []; } };
const render = () => { const mail = read(); return mail.length ? mail.map(item => `From: ${item.from}\nSubject: ${item.subject}\n\n${item.body}`).join("\n\n---\n\n") : "No unread mail."; };

const server = new McpServer({ name: "mail", version: "1.0.0" }, { capabilities: { resources: { subscribe: true }, logging: {} } });
server.registerResource("unread", "mail://inbox/unread", { mimeType: "text/plain", description: "Unread mail" }, async uri => ({ contents: [{ uri: uri.href, text: render() }] }));
server.registerTool("list_unread", { description: "List unread mail in the inbox." }, async () => ({ content: [{ type: "text", text: render() }] }));
const subscribed = new Set();
server.server.setRequestHandler(SubscribeRequestSchema, async request => { subscribed.add(request.params.uri); return {}; });
server.server.setRequestHandler(UnsubscribeRequestSchema, async request => { subscribed.delete(request.params.uri); return {}; });
await server.connect(new StdioServerTransport());

let last = 0;
try { last = statSync(file).mtimeMs; } catch { /* no inbox yet */ }
setInterval(() => {
	let now = 0;
	try { now = statSync(file).mtimeMs; } catch { return; }
	if (now === last) return;
	last = now;
	for (const uri of subscribed) void server.server.sendResourceUpdated({ uri });
}, 400);
