/**
 * The MCP SDK (the 2.x split packages), loaded on first use. With ajv and zod it is the largest thing the main bundle would
 * otherwise load before the first window: 0.3–0.6 s, most of it Node resolving its files through node_modules. Every use is
 * inside a request handler or a server start, and the app warms it a few seconds after launch (warmMcpSdk), so a chat rarely
 * waits. Once loaded, `loaded…()` returns it synchronously, so callers can skip the await.
 */
const loadServerSdk = async () => {
	const server = await import("@modelcontextprotocol/server");
	return { Server: server.Server, createMcpHandler: server.createMcpHandler, isLegacyRequest: server.isLegacyRequest, WebStandardStreamableHTTPServerTransport: server.WebStandardStreamableHTTPServerTransport };
};
const loadClientSdk = async () => {
	const [client, stdio] = await Promise.all([import("@modelcontextprotocol/client"), import("@modelcontextprotocol/client/stdio")]);
	return { Client: client.Client, StdioClientTransport: stdio.StdioClientTransport, getDefaultEnvironment: stdio.getDefaultEnvironment, StreamableHTTPClientTransport: client.StreamableHTTPClientTransport, SdkError: client.SdkError, SdkErrorCode: client.SdkErrorCode };
};

let serverSdk: Awaited<ReturnType<typeof loadServerSdk>> | undefined, clientSdk: Awaited<ReturnType<typeof loadClientSdk>> | undefined;
export const loadedMcpServerSdk = () => serverSdk;
export const loadedMcpClientSdk = () => clientSdk;
export const mcpServerSdk = async () => serverSdk ??= await loadServerSdk();
export const mcpClientSdk = async () => clientSdk ??= await loadClientSdk();
export const mcpTypes = () => import("@modelcontextprotocol/core");

/** Loads both in the background, once the window is up. */
export function warmMcpSdk() {
	void mcpClientSdk().catch(() => undefined);
	void mcpServerSdk().catch(() => undefined);
}
