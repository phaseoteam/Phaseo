import { Client as SdkClient, type Implementation } from "@modelcontextprotocol/client";
export { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

/**
 * For tests: an MCP client that negotiates the protocol the way current agents do, preferring 2026-07-28 (server/discover,
 * no session) and falling back to the 2025 handshake. The desktop's own servers answer both; mcpHttpServer.test.ts covers
 * the 2025 side with a 1.x client.
 */
export class Client extends SdkClient {
	constructor(info: Implementation) { super(info, { versionNegotiation: { mode: "auto" } }); }
}
