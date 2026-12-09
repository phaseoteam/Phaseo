// Purpose: Prepare a text request's server tools, including MCP servers the gateway runs.
// Why: Listing MCP servers' tools needs network calls, which the synchronous
// prepareServerToolsForTextRequest cannot make.
// How: take the gateway-run MCP servers out of the body, prepare the other
// server tools as before, list the MCP tools, then add them as server tools.

import type { Protocol } from "@protocols/detect";
import type { PipelineContext } from "@pipeline/before/types";
import { dispatchBackground, getBindings, getSupabaseAdmin } from "@/runtime/env";
import { HUB_UPSTREAM_FETCH_OPTIONS, hubDeps, hubEnabled, hubKeyring } from "@core/mcp-hub/deps";
import { safeFetch } from "@core/ssrf";
import { attachGatewayMcpTools, prepareServerToolsForTextRequest } from "./server-tools";
import { extractGatewayMcpServers, resolveGatewayMcpToolset, type GatewayMcpDeps } from "./mcp-gateway-tools";

export type PreparedServerTools = ReturnType<typeof prepareServerToolsForTextRequest>;

/** Production dependencies for gateway-run MCP servers; null when the feature is off. */
export function gatewayMcpDepsFor(ctx: PipelineContext): GatewayMcpDeps | null {
	const env = getBindings();
	if (!hubEnabled(env)) return null;
	const keyring = hubKeyring(env);
	const workspaceId = ctx.workspaceId;
	const userId = ctx.mcpAccess?.userId ?? null;
	return {
		owner: { workspaceId, userId },
		connectionsAllowed: ctx.mcpAccess?.connectionsAllowed === true,
		connectionsDenial: ctx.mcpAccess?.connectionsDenial ?? null,
		// Raw URL servers have their own switch, off by default.
		urlServersEnabled: env.MCP_URL_SERVERS_ENABLED === "true",
		hub: keyring ? hubDeps(env, keyring) : null,
		fetch: (input, init) => safeFetch(input, init, HUB_UPSTREAM_FETCH_OPTIONS),
		promptInjectionAction: ctx.mcpAccess?.promptInjectionAction ?? null,
		// Timing, sizes and outcome only: never arguments or results, so ZDR requests are metered too.
		recordCall: (record) => {
			dispatchBackground(
				Promise.resolve(getSupabaseAdmin().from("mcp_tool_calls").insert({ ...record, workspace_id: workspaceId, user_id: userId, surface: "gateway" }))
					.then(() => undefined, () => undefined),
			);
		},
	};
}

export async function prepareTextServerTools(
	body: unknown,
	protocol: Protocol,
	resolveDeps: () => GatewayMcpDeps | null,
): Promise<PreparedServerTools> {
	const extracted = extractGatewayMcpServers(body, protocol);
	if (extracted.ok === false) return { ok: false, message: extracted.message };
	const prepared = prepareServerToolsForTextRequest(extracted.body, protocol);
	if (prepared.ok === false || extracted.servers.length === 0) return prepared;

	const deps = resolveDeps();
	if (!deps) {
		return { ok: false, status: 400, code: "mcp_unavailable", message: "MCP servers run by Phaseo are not available on this deployment yet." };
	}
	const resolved = await resolveGatewayMcpToolset(extracted.servers, deps);
	if (resolved.ok === false) return { ok: false, ...resolved.error };
	return attachGatewayMcpTools(prepared, resolved.toolset, protocol);
}
