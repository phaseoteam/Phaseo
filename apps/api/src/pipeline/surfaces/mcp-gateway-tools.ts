// Purpose: Run MCP servers' tools inside the gateway's own server-tool loop.
// Why: Callers can give any model MCP tools, from a server they connected in
// Settings > Connections (connection_id) or any public server URL, without a
// provider that speaks MCP and without running a client loop themselves.
// How: extractGatewayMcpServers takes the servers out of the request,
// resolveGatewayMcpToolset lists their tools (as `<server>__<tool>` function
// tools), and executeGatewayMcpToolCall runs a call the model makes. The
// server-tool loop (server-tools.ts, text-generate.ts) does the rest, as for
// web search.
//
// Which servers run here (the rest keep the provider's own MCP support):
// - `{ type: "phaseo:mcp", ... }` in `tools`, on every text surface;
// - top-level `mcp_servers` on Messages (it was never forwarded upstream);
// - a Responses `{ type: "mcp" }` tool that names a `connection_id`.
// A Responses `{ type: "mcp", server_url }` tool and a Messages `mcp_toolset`
// tool are left alone for providers that run MCP themselves.
//
// Every customer URL is fetched with safeFetch (SSRF checks on every hop,
// time and size limits). Tool arguments and results are never logged; the
// mcp_tool_calls row holds timing, sizes and outcome only.

import type { IRToolCall, IRToolResult } from "@core/ir";
import type { Protocol } from "@protocols/detect";
import type { GuardrailAction } from "@pipeline/before/types";
import { hubToolName } from "@core/mcp-connections-shared";
import { HubError, INJECTION_NOTICE, callHubTool, listConnectionTools, resultText, type HubDeps } from "@core/mcp-hub/hub";
import { McpUpstreamError, withUpstreamSession, type HubFetch, type UpstreamCallResult, type UpstreamTool } from "@core/mcp-hub/upstream-client";
import { SsrfError, validatePublicUrl } from "@core/ssrf";
import { inspectPromptInjection } from "@pipeline/before/promptInjection";

export const MCP_SERVER_TOOL_TYPE = "phaseo:mcp";
export const MAX_MCP_SERVERS = 5;
export const MAX_MCP_TOOLS = 128;
/** MCP tool calls one request may make, across all rounds. max_tool_calls still applies too. */
export const MAX_MCP_TOOL_CALLS = 20;
const LIST_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;
const MAX_ARGUMENT_BYTES = 256 * 1024;
/** What the model sees of one result; the rest is cut with a note. */
const MAX_RESULT_CHARS = 100_000;
const MAX_DESCRIPTION_CHARS = 2_000;
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type McpServerSpec =
	| { kind: "connection"; connectionId: string; name?: string; allowedTools?: string[] }
	| { kind: "url"; url: string; name: string; authorizationToken?: string; allowedTools?: string[] };

export type GatewayMcpTool = {
	functionName: string;
	serverName: string;
	upstreamName: string;
	description: string;
	inputSchema: Record<string, unknown>;
	source: { kind: "connection"; connectionId: string } | { kind: "url"; url: string; authorizationToken?: string };
};

export type McpCallRecord = {
	connection_id: string | null;
	tool_name: string;
	status: "ok" | "error" | "blocked";
	error_code: string | null;
	latency_ms: number;
	request_bytes: number;
	response_bytes: number | null;
	injection_flagged: boolean;
};

export type GatewayMcpDeps = {
	/** The caller: the API key's creator or the OAuth user. Connections must belong to them. */
	owner: { workspaceId: string; userId: string | null };
	/** False for an OAuth token without connections:use. */
	connectionsAllowed: boolean;
	/** Null when connections are not configured on this deployment. */
	hub: HubDeps | null;
	/** safeFetch with time and size limits; used for URL servers. */
	fetch: HubFetch;
	/** The workspace's prompt-injection guardrail action, applied to tool results. */
	promptInjectionAction?: GuardrailAction | null;
	/** Writes the metering row (surface "gateway"). Never given arguments or results. */
	recordCall?: (record: McpCallRecord) => void;
};

export type GatewayMcpToolset = {
	tools: Map<string, GatewayMcpTool>;
	maxCalls: number;
	callsMade: number;
	deps: GatewayMcpDeps;
};

export type GatewayMcpError = { status: number; code: string; message: string };

// ---------------------------------------------------------------------------
// Request parsing
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readAllowedTools(value: unknown): string[] | undefined | { error: string } {
	if (value === undefined || value === null) return undefined;
	const list = Array.isArray(value) ? value : asRecord(value)?.tool_names;
	if (!Array.isArray(list) || list.some((entry) => typeof entry !== "string" || !entry)) {
		return { error: "allowed_tools must be a list of tool names." };
	}
	return list as string[];
}

/** One server entry, in any of the accepted shapes. */
function parseServer(raw: unknown, where: string): McpServerSpec | { error: string } | null {
	const entry = asRecord(raw);
	if (!entry) return { error: `${where} must be an object.` };
	const configuration = asRecord(entry.tool_configuration);
	if (configuration?.enabled === false) return null;
	const allowedRead = readAllowedTools(entry.allowed_tools ?? configuration?.allowed_tools);
	if (allowedRead && !Array.isArray(allowedRead)) return { error: `${where}: ${allowedRead.error}` };
	const allowed = Array.isArray(allowedRead) ? allowedRead : undefined;
	const name = text(entry.name) ?? text(entry.server_label);
	if (name !== undefined && !SERVER_NAME_PATTERN.test(name)) {
		return { error: `${where}: name must be 1-32 letters, digits, "_" or "-".` };
	}
	const requireApproval = entry.require_approval;
	if (requireApproval !== undefined && requireApproval !== "never") {
		return { error: `${where}: MCP servers run by Phaseo call tools without asking for approval; set require_approval to "never" or remove it.` };
	}
	const connectionId = text(entry.connection_id);
	const url = text(entry.url) ?? text(entry.server_url);
	if (connectionId && url) return { error: `${where}: give either connection_id or url, not both.` };
	if (connectionId) {
		if (!UUID_PATTERN.test(connectionId)) return { error: `${where}: connection_id must be a connection ID from Settings > Connections.` };
		return { kind: "connection", connectionId: connectionId.toLowerCase(), ...(name ? { name } : {}), ...(allowed ? { allowedTools: allowed } : {}) };
	}
	if (!url) return { error: `${where}: give a connection_id or a url.` };
	if (!name) return { error: `${where}: a URL server needs a name; its tools are called <name>__<tool>.` };
	const authorizationToken = text(entry.authorization_token) ?? text(entry.authorization);
	return { kind: "url", url, name, ...(authorizationToken ? { authorizationToken } : {}), ...(allowed ? { allowedTools: allowed } : {}) };
}

export type ExtractedMcpServers =
	| { ok: true; body: any; servers: McpServerSpec[] }
	| { ok: false; message: string };

function runsOnGateway(tool: Record<string, unknown>, protocol: Protocol): boolean {
	if (tool.type === MCP_SERVER_TOOL_TYPE) return true;
	// A Responses MCP tool runs here only when it names a connection; a plain
	// server_url keeps going to providers that run MCP themselves.
	return protocol === "openai.responses" && tool.type === "mcp" && typeof tool.connection_id === "string";
}

/**
 * Takes the gateway-run MCP servers out of the request body. Returns the
 * original body object when there are none, otherwise a shallow copy.
 */
export function extractGatewayMcpServers(body: any, protocol: Protocol): ExtractedMcpServers {
	if (!body || typeof body !== "object") return { ok: true, body, servers: [] };
	const tools: unknown[] = Array.isArray(body.tools) ? body.tools : [];
	const topLevel = protocol === "anthropic.messages" ? body.mcp_servers : undefined;
	const fromTools = tools.filter((tool): tool is Record<string, unknown> => asRecord(tool) !== null && runsOnGateway(tool as Record<string, unknown>, protocol));
	if (fromTools.length === 0 && topLevel === undefined) return { ok: true, body, servers: [] };

	const servers: McpServerSpec[] = [];
	const add = (raw: unknown, where: string): string | null => {
		const parsed = parseServer(raw, where);
		if (parsed === null) return null;
		if ("error" in parsed) return parsed.error;
		servers.push(parsed);
		return null;
	};
	if (topLevel !== undefined && topLevel !== null) {
		// Validated by the request schema; checked again for direct callers.
		if (!Array.isArray(topLevel)) return { ok: false, message: "mcp_servers must be a list." };
		for (const [index, raw] of topLevel.entries()) {
			const problem = add(raw, `mcp_servers[${index}]`);
			if (problem) return { ok: false, message: problem };
		}
	}
	for (const tool of fromTools) {
		const problem = add(tool, `tools[${tools.indexOf(tool)}]`);
		if (problem) return { ok: false, message: problem };
	}
	if (servers.length > MAX_MCP_SERVERS) return { ok: false, message: `A request can use at most ${MAX_MCP_SERVERS} MCP servers.` };

	const next = { ...body };
	if (protocol === "anthropic.messages") delete next.mcp_servers;
	if (fromTools.length > 0) {
		const remaining = tools.filter((tool) => !fromTools.includes(tool as Record<string, unknown>));
		if (remaining.length > 0) next.tools = remaining;
		else delete next.tools;
	}
	return { ok: true, body: next, servers };
}

const REDACTED = "[redacted]";

function redactServer(entry: unknown): unknown {
	const record = asRecord(entry);
	if (!record || (record.authorization_token === undefined && record.authorization === undefined)) return entry;
	return {
		...record,
		...(record.authorization_token !== undefined ? { authorization_token: REDACTED } : {}),
		...(record.authorization !== undefined ? { authorization: REDACTED } : {}),
	};
}

/**
 * The request as stored for audit and opt-in I/O logs, without the tokens of
 * the MCP servers the gateway runs. Returns the same object when there are none.
 */
export function redactGatewayMcpSecrets(body: any, protocol: Protocol): any {
	if (!body || typeof body !== "object") return body;
	let next = body;
	if (protocol === "anthropic.messages" && Array.isArray(body.mcp_servers)) {
		const servers = body.mcp_servers.map(redactServer);
		if (servers.some((server: unknown, index: number) => server !== body.mcp_servers[index])) next = { ...next, mcp_servers: servers };
	}
	if (Array.isArray(body.tools)) {
		const tools = body.tools.map((tool: unknown) => {
			const record = asRecord(tool);
			return record && runsOnGateway(record, protocol) ? redactServer(record) : tool;
		});
		if (tools.some((tool: unknown, index: number) => tool !== body.tools[index])) next = { ...next, tools };
	}
	return next;
}

// ---------------------------------------------------------------------------
// Listing tools
// ---------------------------------------------------------------------------

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<T>((_, reject) => {
		timer = setTimeout(() => reject(onTimeout()), ms);
	});
	return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

class McpTimeoutError extends Error {}

/** A clear request error for a server that could not be listed. */
function listingError(serverName: string, error: unknown): GatewayMcpError {
	if (error instanceof HubError) {
		if (error.code === "not_found") return { status: 400, code: "mcp_connection_not_found", message: error.message };
		if (error.code === "needs_reauth" || error.code === "refresh_failed" || error.code === "upstream_unauthorized") {
			return { status: 424, code: "mcp_server_auth_failed", message: `MCP server "${serverName}": ${error.message}` };
		}
		if (error.code === "timeout") return { status: 424, code: "mcp_server_timeout", message: `MCP server "${serverName}" took too long to list its tools.` };
	}
	if (error instanceof McpUpstreamError && error.code === "unauthorized") {
		return { status: 424, code: "mcp_server_auth_failed", message: `MCP server "${serverName}" refused the authorization token.` };
	}
	if (error instanceof SsrfError) {
		if (error.code === "ssrf_timeout") return { status: 424, code: "mcp_server_timeout", message: `MCP server "${serverName}" took too long to answer.` };
		if (error.code === "ssrf_response_too_large") return { status: 424, code: "mcp_server_unreachable", message: `MCP server "${serverName}" sent a reply that is too large.` };
		return { status: 400, code: "mcp_server_url_not_allowed", message: `MCP server "${serverName}" has an address Phaseo will not connect to (it must be public https).` };
	}
	if (error instanceof McpTimeoutError) return { status: 424, code: "mcp_server_timeout", message: `MCP server "${serverName}" took too long to list its tools.` };
	return { status: 424, code: "mcp_server_unreachable", message: `MCP server "${serverName}" could not be reached.` };
}

function describe(serverName: string, tool: UpstreamTool): string {
	const base = tool.description ?? tool.title ?? tool.name;
	const full = `[MCP server ${serverName}] ${base}`;
	return full.length > MAX_DESCRIPTION_CHARS ? `${full.slice(0, MAX_DESCRIPTION_CHARS - 1)}…` : full;
}

function inputSchema(tool: UpstreamTool): Record<string, unknown> {
	const schema = { ...tool.inputSchema };
	if (schema.type !== "object") return { type: "object", properties: {} };
	if (!asRecord(schema.properties)) schema.properties = {};
	return schema;
}

/**
 * Lists every server's tools. Any server that fails fails the request with a
 * clear error: the caller asked for it, so silently dropping it would hide why
 * the model cannot use it.
 */
export async function resolveGatewayMcpToolset(
	servers: McpServerSpec[],
	deps: GatewayMcpDeps,
): Promise<{ ok: true; toolset: GatewayMcpToolset } | { ok: false; error: GatewayMcpError }> {
	const owner = deps.owner;
	for (const server of servers) {
		if (server.kind !== "connection") {
			const checked = validatePublicUrl(server.url);
			if (checked.ok === false) {
				return { ok: false, error: { status: 400, code: "mcp_server_url_not_allowed", message: `MCP server "${server.name}" must have a public https URL.` } };
			}
			continue;
		}
		if (!deps.hub) return { ok: false, error: { status: 400, code: "mcp_connections_unavailable", message: "Connected MCP servers are not available yet. Pass the server's url instead." } };
		if (!owner.userId) return { ok: false, error: { status: 403, code: "mcp_connection_forbidden", message: "This credential is not tied to a person, so it cannot use connected MCP servers." } };
		if (!deps.connectionsAllowed) return { ok: false, error: { status: 403, code: "insufficient_scope", message: "Using connected MCP servers needs the connections:use scope." } };
	}

	const listed = await Promise.all(servers.map(async (server) => {
		const label = server.kind === "connection" ? server.name ?? server.connectionId : server.name;
		try {
			if (server.kind === "connection") {
				const connection = await listConnectionTools(deps.hub!, { workspaceId: owner.workspaceId, userId: owner.userId! }, server.connectionId);
				return { ok: true as const, server, serverName: server.name ?? connection.label, tools: connection.tools };
			}
			const tools = await withTimeout(
				withUpstreamSession(server.url, server.authorizationToken ?? null, deps.fetch, (session) => session.listTools()),
				LIST_TIMEOUT_MS,
				() => new McpTimeoutError("timeout"),
			);
			return { ok: true as const, server, serverName: server.name, tools };
		} catch (error) {
			return { ok: false as const, error: listingError(label, error) };
		}
	}));

	const tools = new Map<string, GatewayMcpTool>();
	const serverNames = new Set<string>();
	for (const entry of listed) {
		if (entry.ok === false) return { ok: false, error: entry.error };
		const { server, serverName } = entry;
		if (serverNames.has(serverName)) {
			return { ok: false, error: { status: 400, code: "invalid_request", message: `Two MCP servers are both named "${serverName}"; give one a different name.` } };
		}
		serverNames.add(serverName);
		const allowed = server.allowedTools ? new Set(server.allowedTools) : null;
		for (const tool of entry.tools) {
			if (allowed && !allowed.has(tool.name)) continue;
			const functionName = hubToolName(serverName, tool.name);
			if (tools.has(functionName)) continue;
			tools.set(functionName, {
				functionName,
				serverName,
				upstreamName: tool.name,
				description: describe(serverName, tool),
				inputSchema: inputSchema(tool),
				source: server.kind === "connection"
					? { kind: "connection", connectionId: server.connectionId }
					: { kind: "url", url: server.url, ...(server.authorizationToken ? { authorizationToken: server.authorizationToken } : {}) },
			});
		}
	}
	if (tools.size > MAX_MCP_TOOLS) {
		return { ok: false, error: { status: 400, code: "mcp_too_many_tools", message: `The MCP servers offer ${tools.size} tools; at most ${MAX_MCP_TOOLS} fit in one request. Narrow them with allowed_tools.` } };
	}
	return { ok: true, toolset: { tools, maxCalls: MAX_MCP_TOOL_CALLS, callsMade: 0, deps } };
}

// ---------------------------------------------------------------------------
// Calling tools
// ---------------------------------------------------------------------------

function describeContent(result: UpstreamCallResult): string {
	const parts: string[] = [];
	const body = resultText(result);
	if (body) parts.push(body);
	for (const item of result.content) {
		if (item.type === "text") continue;
		if (item.type === "image" || item.type === "audio") {
			parts.push(`[${item.type}${typeof item.mimeType === "string" ? ` ${item.mimeType}` : ""} omitted]`);
		} else if (item.type === "resource_link" || item.type === "resource") {
			const resource = asRecord(item.resource) ?? item;
			const uri = typeof resource.uri === "string" ? resource.uri : null;
			const inline = typeof resource.text === "string" ? resource.text : null;
			parts.push(inline ?? `[resource${uri ? ` ${uri}` : ""}]`);
		}
	}
	return parts.join("\n");
}

function truncate(value: string): string {
	if (value.length <= MAX_RESULT_CHARS) return value;
	return `${value.slice(0, MAX_RESULT_CHARS)}\n[Phaseo: result cut at ${MAX_RESULT_CHARS} characters.]`;
}

function failure(call: IRToolCall, tool: GatewayMcpTool | undefined, code: string, message: string): IRToolResult {
	return {
		toolCallId: call.id,
		isError: true,
		content: JSON.stringify({ status: "error", error: code, message, ...(tool ? { server: tool.serverName, tool: tool.upstreamName } : {}) }),
	};
}

function callErrorCode(error: unknown): { code: string; message: string } {
	if (error instanceof HubError) {
		if (error.code === "needs_reauth" || error.code === "refresh_failed" || error.code === "upstream_unauthorized") return { code: "mcp_server_auth_failed", message: error.message };
		if (error.code === "tool_disabled") return { code: "mcp_tool_disabled", message: error.message };
		if (error.code === "not_found") return { code: "mcp_connection_not_found", message: error.message };
	}
	if (error instanceof McpUpstreamError) {
		if (error.code === "unauthorized") return { code: "mcp_server_auth_failed", message: "The MCP server refused the authorization token." };
		// The server wants the person's input (MCP 2026-07-28 input_required); the gateway can't answer for them, so stop here.
		if (error.code === "input_required") return { code: "mcp_input_required", message: error.message };
		if (error.code === "rpc") return { code: "mcp_tool_error", message: error.message };
	}
	if (error instanceof McpTimeoutError || (error instanceof SsrfError && error.code === "ssrf_timeout")) {
		return { code: "mcp_server_timeout", message: "The MCP server took too long to answer." };
	}
	if (error instanceof SsrfError && error.code === "ssrf_response_too_large") return { code: "mcp_result_too_large", message: "The MCP server's reply was too large." };
	return { code: "mcp_server_unreachable", message: "The MCP server could not be reached." };
}

export function isGatewayMcpToolCall(toolset: GatewayMcpToolset | undefined, name: string | undefined): boolean {
	return Boolean(toolset && name && toolset.tools.has(name));
}

/**
 * Runs one MCP tool call. Never throws: failures become error tool results the
 * model can read. `counted` is true when the call reached the server.
 */
export async function executeGatewayMcpToolCall(
	toolset: GatewayMcpToolset,
	call: IRToolCall,
): Promise<{ result: IRToolResult; counted: boolean }> {
	const tool = toolset.tools.get(call.name);
	if (!tool) return { result: failure(call, undefined, "mcp_tool_not_found", `Tool "${call.name}" is not available.`), counted: false };
	if (toolset.callsMade >= toolset.maxCalls) {
		return { result: failure(call, tool, "mcp_max_calls_exceeded", `This request already made ${toolset.maxCalls} MCP tool calls.`), counted: false };
	}
	let args: Record<string, unknown>;
	try {
		const parsed = call.arguments?.trim() ? JSON.parse(call.arguments) : {};
		const record = asRecord(parsed);
		if (!record) throw new Error("not an object");
		args = record;
	} catch {
		return { result: failure(call, tool, "mcp_invalid_arguments", "Tool arguments must be a JSON object."), counted: false };
	}
	const requestBytes = new TextEncoder().encode(JSON.stringify(args)).byteLength;
	if (requestBytes > MAX_ARGUMENT_BYTES) return { result: failure(call, tool, "mcp_arguments_too_large", "Tool arguments are too large."), counted: false };

	toolset.callsMade += 1;
	const deps = toolset.deps;
	const started = Date.now();
	const connectionId = tool.source.kind === "connection" ? tool.source.connectionId : null;
	const record = (fields: Pick<McpCallRecord, "status" | "error_code" | "response_bytes" | "injection_flagged">) => {
		try {
			deps.recordCall?.({ connection_id: connectionId, tool_name: tool.upstreamName, latency_ms: Date.now() - started, request_bytes: requestBytes, ...fields });
		} catch {
			// Metering must never fail the call.
		}
	};

	let upstream: UpstreamCallResult;
	let injectionFlagged = false;
	try {
		if (tool.source.kind === "connection") {
			if (!deps.hub || !deps.owner.userId) throw new HubError("not_found", "That connection is not available.");
			const outcome = await withTimeout(
				callHubTool(deps.hub, { workspaceId: deps.owner.workspaceId, userId: deps.owner.userId }, { connectionId: tool.source.connectionId, tool: tool.upstreamName, arguments: args }),
				CALL_TIMEOUT_MS,
				() => new McpTimeoutError("timeout"),
			);
			// The hub already put its notice in front of a flagged result.
			upstream = outcome.result;
			injectionFlagged = outcome.injectionFlagged;
		} else {
			const source = tool.source;
			upstream = await withTimeout(
				withUpstreamSession(source.url, source.authorizationToken ?? null, deps.fetch, (session) => session.callTool(tool.upstreamName, args, tool.inputSchema)),
				CALL_TIMEOUT_MS,
				() => new McpTimeoutError("timeout"),
			);
			const body = resultText(upstream);
			injectionFlagged = body.length > 0 && inspectPromptInjection(body).length > 0;
			if (injectionFlagged) upstream = { ...upstream, content: [{ type: "text", text: INJECTION_NOTICE }, ...upstream.content] };
		}
	} catch (error) {
		const { code, message } = callErrorCode(error);
		record({ status: code === "mcp_tool_disabled" ? "blocked" : "error", error_code: code, response_bytes: null, injection_flagged: false });
		return { result: failure(call, tool, code, message), counted: true };
	}

	const responseBytes = new TextEncoder().encode(JSON.stringify(upstream)).byteLength;
	if (injectionFlagged && deps.promptInjectionAction === "block") {
		record({ status: "blocked", error_code: "prompt_injection", response_bytes: responseBytes, injection_flagged: true });
		return {
			result: failure(call, tool, "mcp_result_blocked", "The result was withheld: it looks like instructions to an AI model, and this workspace's guardrail blocks that."),
			counted: true,
		};
	}
	record({ status: upstream.isError ? "error" : "ok", error_code: upstream.isError ? "tool_error" : null, response_bytes: responseBytes, injection_flagged: injectionFlagged });
	return {
		result: {
			toolCallId: call.id,
			...(upstream.isError ? { isError: true } : {}),
			content: JSON.stringify({
				status: upstream.isError ? "error" : "ok",
				server: tool.serverName,
				tool: tool.upstreamName,
				content: truncate(describeContent(upstream)),
			}),
		},
		counted: true,
	};
}

/**
 * Function tool definitions for the model, shaped like the other server tools'
 * (Messages tools on Messages, Chat-style function tools elsewhere).
 */
export function gatewayMcpToolDefinitions(toolset: GatewayMcpToolset, protocol: Protocol): any[] {
	return [...toolset.tools.values()].map((tool) => protocol === "anthropic.messages"
		? { name: tool.functionName, description: tool.description, input_schema: tool.inputSchema }
		: { type: "function", function: { name: tool.functionName, description: tool.description, parameters: tool.inputSchema } });
}
