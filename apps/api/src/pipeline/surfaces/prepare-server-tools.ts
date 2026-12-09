// Purpose: Prepare a text request's server tools, including MCP servers the gateway runs.
// Why: Listing MCP servers' tools needs network calls, which the synchronous
// prepareServerToolsForTextRequest cannot make.
// How: take the gateway-run MCP servers out of the body, prepare the other
// server tools as before, list the MCP tools, then add them as server tools.

import type { Protocol } from "@protocols/detect";
import type { PipelineContext } from "@pipeline/before/types";
import { dispatchBackground, getBindings, getSupabaseAdmin } from "@/runtime/env";
import { HUB_UPSTREAM_FETCH_OPTIONS, hubDeps, hubKeyring } from "@core/mcp-hub/deps";
import { isMcpConnectionsAccessEnabled, isMcpUrlServersAccessEnabled } from "@core/feature-flags";
import { safeFetch } from "@core/ssrf";
import { attachGatewayMcpTools, prepareServerToolsForTextRequest } from "./server-tools";
import { extractGatewayMcpServers, resolveGatewayMcpToolset, runApprovedGatewayMcpCalls, type GatewayMcpDeps } from "./mcp-gateway-tools";

export type PreparedServerTools = ReturnType<typeof prepareServerToolsForTextRequest>;

/**
 * Production dependencies for gateway-run MCP servers, or null when both of the caller's gates
 * are off. The Statsig gates mcp_connections (saved connections) and mcp_url_servers (servers given
 * by URL) are decided per request for the caller (the OAuth user or the API key's creator), and
 * each fails closed. Only called for requests that name MCP servers.
 */
export async function gatewayMcpDepsFor(ctx: PipelineContext): Promise<GatewayMcpDeps | null> {
	const env = getBindings();
	const workspaceId = ctx.workspaceId;
	const userId = ctx.mcpAccess?.userId ?? null;
	const subject = { workspaceId, userId, apiKeyId: ctx.keyId ?? null, internal: ctx.internal === true };
	const [connectionsEnabled, urlServersEnabled] = await Promise.all([
		isMcpConnectionsAccessEnabled(subject, env),
		isMcpUrlServersAccessEnabled(subject, env),
	]);
	if (!connectionsEnabled && !urlServersEnabled) return null;
	// With the gate on and no key, connections stay off (hubKeyring logs it).
	const keyring = connectionsEnabled ? hubKeyring(env) : null;
	return {
		owner: { workspaceId, userId },
		connectionsAllowed: ctx.mcpAccess?.connectionsAllowed === true,
		connectionsDenial: ctx.mcpAccess?.connectionsDenial ?? null,
		connectionsEnabled,
		urlServersEnabled,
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
	resolveDeps: () => Promise<GatewayMcpDeps | null> | GatewayMcpDeps | null,
): Promise<PreparedServerTools> {
	const extracted = extractGatewayMcpServers(body, protocol);
	if (extracted.ok === false) return { ok: false, message: extracted.message };
	const prepared = prepareServerToolsForTextRequest(extracted.body, protocol);
	if (prepared.ok === false || extracted.servers.length === 0) return prepared;

	const deps = await resolveDeps();
	if (!deps) {
		return { ok: false, status: 400, code: "mcp_unavailable", message: "MCP servers run by Phaseo are not available to you yet." };
	}
	const resolved = await resolveGatewayMcpToolset(extracted.servers, deps);
	if (resolved.ok === false) return { ok: false, ...resolved.error };
	const attached = attachGatewayMcpTools(prepared, resolved.toolset, protocol);
	if (attached.ok === false || protocol !== "openai.responses") return attached;
	// The caller's answers to calls handed back for approval: run (or decline) them before the model.
	const approvals = await runApprovedGatewayMcpCalls(attached.body, resolved.toolset);
	if (approvals.ok === false) return { ok: false, status: 400, code: "invalid_request", message: approvals.message };
	if (approvals.calls.length === 0) return attached;
	resolved.toolset.approvedCalls = approvals.calls;
	return { ...attached, body: approvals.body };
}
