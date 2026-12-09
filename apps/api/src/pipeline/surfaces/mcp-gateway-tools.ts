// Purpose: Run MCP servers' tools inside the gateway's own server-tool loop.
// Why: Callers can give any model MCP tools, from a server they connected in
// Settings > Connections (by its handle, such as "linear") or any public server
// URL, without a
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
// - a Responses `{ type: "mcp" }` tool that names a `server` (or `connection_id`).
// A Responses `{ type: "mcp", server_url }` tool and a Messages `mcp_toolset`
// tool are left alone for providers that run MCP themselves.
//
// Every customer URL is fetched with safeFetch (SSRF checks on every hop,
// time and size limits). Tool arguments and results are never logged; the
// mcp_tool_calls row holds timing, sizes and outcome only.
//
// Connections are named by `server`: a handle is looked up first, then a
// connection ID. `connection_id` is the older name for the same field.
//
// Two Statsig gates switch this on per caller (prepare-server-tools.ts):
// mcp_connections for saved connections and mcp_url_servers for servers given
// by URL. Each is independent of the other.

import type { IRToolCall, IRToolResult } from "@core/ir";
import type { Protocol } from "@protocols/detect";
import type { GuardrailAction } from "@pipeline/before/types";
import { hubToolName, isValidHandle } from "@core/mcp-connections-shared";
import {
	HubError,
	INJECTION_NOTICE,
	TOOL_INJECTION_NOTICE,
	callHubTool,
	listConnectionTools,
	resolveConnectionRefs,
	resultText,
	toolDefinitionLooksLikeInjection,
	type HubDeps,
} from "@core/mcp-hub/hub";
import { McpUpstreamError, withUpstreamSession, type HubFetch, type UpstreamCallResult, type UpstreamTool } from "@core/mcp-hub/upstream-client";
import { SsrfError, validatePublicUrl } from "@core/ssrf";
import { inspectPromptInjection } from "@pipeline/before/promptInjection";
import { redactMcpCredentials } from "@pipeline/mcp-credential-redaction";

export const MCP_SERVER_TOOL_TYPE = "phaseo:mcp";
export const MAX_MCP_SERVERS = 5;
export const MAX_MCP_TOOLS = 128;
/** MCP tool calls one request may make, across all rounds. max_tool_calls still applies too. */
export const MAX_MCP_TOOL_CALLS = 20;
const LIST_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;
/** MCP tool time one request may use, summed over its calls. When it runs out, calls return an error result so the model can finish. */
export const MCP_TIME_BUDGET_MS = 120_000;
const MAX_ARGUMENT_BYTES = 256 * 1024;
/** What the model sees of one result; the rest is cut with a note. */
const MAX_RESULT_CHARS = 100_000;
const MAX_DESCRIPTION_CHARS = 2_000;
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * When a server's tools wait for the caller's approval (Responses only).
 * - `always`: every tool waits.
 * - `unless_read_only`: tools the server marks `readOnlyHint: true` run straight away; the rest wait.
 * - `never` / `always` lists name tools that skip or need approval whatever the mode.
 */
export type McpApprovalPolicy = {
	mode: "always" | "never" | "unless_read_only";
	never: string[];
	always: string[];
};

export type McpServerSpec = (
	/** ref is a handle ("linear") or a connection ID; handles are looked up first. */
	| { kind: "connection"; ref: string; name?: string; allowedTools?: string[] }
	| { kind: "url"; url: string; name: string; authorizationToken?: string; allowedTools?: string[] }
) & { approval?: McpApprovalPolicy };

export type GatewayMcpTool = {
	functionName: string;
	serverName: string;
	upstreamName: string;
	description: string;
	inputSchema: Record<string, unknown>;
	source: { kind: "connection"; connectionId: string } | { kind: "url"; url: string; authorizationToken?: string };
	/** A call is handed back to the caller for approval instead of running (require_approval). */
	requiresApproval?: boolean;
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
	/** False for an OAuth token without connections:use, or an API key whose creator didn't turn on "Use my connections". */
	connectionsAllowed: boolean;
	/** Which of those it was, for the error message. */
	connectionsDenial?: "oauth_scope" | "key_setting" | null;
	/** The mcp_connections gate for this caller: saved connections. */
	connectionsEnabled?: boolean;
	/** The mcp_url_servers gate for this caller: servers given by URL rather than a saved connection. */
	urlServersEnabled?: boolean;
	/** Null when connections are not configured on this deployment. */
	hub: HubDeps | null;
	/** safeFetch with time and size limits; used for URL servers. */
	fetch: HubFetch;
	/** The workspace's prompt-injection guardrail action, applied to tool definitions and results. */
	promptInjectionAction?: GuardrailAction | null;
	/** Writes the metering row (surface "gateway"). Never given arguments or results. */
	recordCall?: (record: McpCallRecord) => void;
};

export type GatewayMcpToolset = {
	tools: Map<string, GatewayMcpTool>;
	maxCalls: number;
	callsMade: number;
	/** Time all MCP calls in this request may take together, and the time they took so far. */
	budgetMs: number;
	timeSpentMs: number;
	/** Tools left out because their definitions look like prompt injection and the workspace blocks it. */
	withheldTools: string[];
	deps: GatewayMcpDeps;
	/** Calls from an earlier response that were approved (or declined) in this request's input and already answered. */
	approvedCalls?: ResolvedMcpApprovalCall[];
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

const APPROVAL_MODES = new Set(["always", "never", "unless_read_only"]);

function readToolNameList(value: unknown): string[] | null {
	if (value === undefined || value === null) return [];
	const list = asRecord(value)?.tool_names;
	if (!Array.isArray(list) || list.some((entry) => typeof entry !== "string" || !entry)) return null;
	return list as string[];
}

/**
 * require_approval: "never" (the default), "always", "unless_read_only", or the
 * object form `{ never?: { tool_names }, always?: { tool_names }, mode? }`,
 * where tools in neither list follow `mode` ("always" unless given).
 */
function readApproval(value: unknown): McpApprovalPolicy | undefined | { error: string } {
	if (value === undefined || value === null || value === "never") return undefined;
	if (typeof value === "string") {
		return APPROVAL_MODES.has(value)
			? { mode: value as McpApprovalPolicy["mode"], never: [], always: [] }
			: { error: `require_approval must be "never", "always", "unless_read_only" or an object.` };
	}
	const record = asRecord(value);
	if (!record) return { error: `require_approval must be "never", "always", "unless_read_only" or an object.` };
	const mode = record.mode ?? "always";
	if (typeof mode !== "string" || !APPROVAL_MODES.has(mode)) {
		return { error: `require_approval.mode must be "never", "always" or "unless_read_only".` };
	}
	const never = readToolNameList(record.never);
	const always = readToolNameList(record.always);
	if (!never || !always) return { error: "require_approval.never and .always must be { tool_names: [...] }." };
	return { mode: mode as McpApprovalPolicy["mode"], never, always };
}

/** One server entry, in any of the accepted shapes. */
function parseServer(raw: unknown, where: string, protocol?: Protocol): McpServerSpec | { error: string } | null {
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
	const approvalRead = readApproval(entry.require_approval);
	if (approvalRead && "error" in approvalRead) return { error: `${where}: ${approvalRead.error}` };
	const approval = approvalRead as McpApprovalPolicy | undefined;
	// Approvals come back as Responses mcp_approval_response input items; the other APIs have no such item.
	if (approval && protocol !== undefined && protocol !== "openai.responses") {
		return { error: `${where}: require_approval is supported on /v1/responses only; set it to "never" or remove it here.` };
	}
	const withApproval = <T extends object>(spec: T) => approval ? { ...spec, approval } : spec;
	// `server` names a connection by handle or ID; `connection_id` is its older name.
	const serverRef = text(entry.server);
	const legacyRef = text(entry.connection_id);
	if (serverRef && legacyRef && serverRef.toLowerCase() !== legacyRef.toLowerCase()) {
		return { error: `${where}: give server or connection_id, not both (connection_id is the older name for server).` };
	}
	const rawRef = serverRef ?? legacyRef;
	const url = text(entry.url) ?? text(entry.server_url);
	if (rawRef && url) return { error: `${where}: give either server or url, not both.` };
	if (rawRef) {
		const ref = rawRef.toLowerCase();
		if (!isValidHandle(ref) && !UUID_PATTERN.test(ref)) {
			return { error: `${where}: server must be a connection handle such as "linear", or a connection ID, from Settings > Connections.` };
		}
		return withApproval({ kind: "connection" as const, ref, ...(name ? { name } : {}), ...(allowed ? { allowedTools: allowed } : {}) });
	}
	if (!url) return { error: `${where}: give a server (a connection handle such as "linear") or a url.` };
	if (!name) return { error: `${where}: a URL server needs a name; its tools are called <name>__<tool>.` };
	const authorizationToken = text(entry.authorization_token) ?? text(entry.authorization);
	return withApproval({ kind: "url" as const, url, name, ...(authorizationToken ? { authorizationToken } : {}), ...(allowed ? { allowedTools: allowed } : {}) });
}

/** Whether a tool is marked read-only by its server. Anything else may write, so it counts as a write. */
export function isReadOnlyMcpTool(tool: Pick<UpstreamTool, "annotations">): boolean {
	return asRecord(tool.annotations)?.readOnlyHint === true;
}

function toolNeedsApproval(policy: McpApprovalPolicy | undefined, serverName: string, tool: UpstreamTool, functionName: string): boolean {
	if (!policy) return false;
	// A list entry may be the server's tool name or the name the model sees, with or without the server prefix.
	const named = (list: string[]) => list.some((entry) => entry === tool.name || entry === functionName || hubToolName(serverName, entry) === functionName);
	if (named(policy.never)) return false;
	if (named(policy.always)) return true;
	if (policy.mode === "never") return false;
	if (policy.mode === "always") return true;
	return !isReadOnlyMcpTool(tool);
}

export type ExtractedMcpServers =
	| { ok: true; body: any; servers: McpServerSpec[] }
	| { ok: false; message: string };

function runsOnGateway(tool: Record<string, unknown>, protocol: Protocol): boolean {
	if (tool.type === MCP_SERVER_TOOL_TYPE) return true;
	// A Responses MCP tool runs here only when it names a connection (server or
	// connection_id); a plain server_url keeps going to providers that run MCP themselves.
	return protocol === "openai.responses" && tool.type === "mcp" && (typeof tool.server === "string" || typeof tool.connection_id === "string");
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
		const parsed = parseServer(raw, where, protocol);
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

/**
 * The request as stored for audit and opt-in I/O logs, without MCP server
 * tokens, headers or keyed URLs (pipeline/mcp-credential-redaction.ts). Returns
 * the same object when there are none.
 */
export function redactGatewayMcpSecrets(body: any, _protocol?: Protocol): any {
	return redactMcpCredentials(body);
}

// ---------------------------------------------------------------------------
// Listing tools
// ---------------------------------------------------------------------------

class McpTimeoutError extends Error {}
/** The call was cut short because the request's MCP time budget ran out. */
class McpBudgetError extends Error {}

/**
 * Runs work with a deadline that also aborts its upstream requests. onTimeout
 * builds the error the work fails with.
 */
async function withAbortingDeadline<T>(fetch: HubFetch, ms: number, onTimeout: () => Error, work: (fetch: HubFetch) => Promise<T>): Promise<T> {
	const controller = new AbortController();
	const limited: HubFetch = (input, init) => fetch(input, {
		...init,
		signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			const error = onTimeout();
			controller.abort(error);
			reject(error);
		}, ms);
	});
	try {
		return await Promise.race([work(limited), expired]);
	} finally {
		clearTimeout(timer);
	}
}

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

function describe(serverName: string, tool: UpstreamTool, flagged: boolean): string {
	const base = tool.description ?? tool.title ?? tool.name;
	const full = `[MCP server ${serverName}] ${flagged ? `${TOOL_INJECTION_NOTICE} ` : ""}${base}`;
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
			if (deps.urlServersEnabled !== true) {
				return { ok: false, error: { status: 400, code: "mcp_url_servers_unavailable", message: `MCP server "${server.name}": servers given by URL are not available yet. Connect it in Settings > Connections and name it with server instead.` } };
			}
			const checked = validatePublicUrl(server.url);
			if (checked.ok === false) {
				return { ok: false, error: { status: 400, code: "mcp_server_url_not_allowed", message: `MCP server "${server.name}" must have a public https URL.` } };
			}
			continue;
		}
		if (deps.connectionsEnabled !== true) return { ok: false, error: { status: 400, code: "mcp_unavailable", message: "Connected MCP servers are not available to you yet." } };
		if (!deps.hub) return { ok: false, error: { status: 400, code: "mcp_connections_unavailable", message: "Connected MCP servers are not available yet. Pass the server's url instead." } };
		if (!owner.userId) return { ok: false, error: { status: 403, code: "mcp_connection_forbidden", message: "This credential is not tied to a person, so it cannot use connected MCP servers." } };
		if (!deps.connectionsAllowed) {
			return deps.connectionsDenial === "key_setting"
				? { ok: false, error: { status: 403, code: "mcp_connections_not_enabled", message: "This API key can't use connected MCP servers. Its creator can turn on \"Use my connections\" in the key's settings." } }
				: { ok: false, error: { status: 403, code: "insufficient_scope", message: "Using connected MCP servers needs the connections:use scope." } };
		}
	}

	// Handles first, then IDs. An unknown one fails the request and lists the caller's handles.
	const refs = servers.flatMap((server) => server.kind === "connection" ? [server.ref] : []);
	const connectionIds = new Map<string, string>();
	if (refs.length > 0) {
		let lookup: Awaited<ReturnType<typeof resolveConnectionRefs>>;
		try {
			lookup = await resolveConnectionRefs(deps.hub!, { workspaceId: owner.workspaceId, userId: owner.userId! }, refs);
		} catch (error) {
			return { ok: false, error: listingError(refs[0]!, error) };
		}
		if (lookup.unknown.length > 0) {
			const available = lookup.handles.length
				? `Your connections: ${lookup.handles.join(", ")}.`
				: "You have no connections yet; add one in Settings > Connections.";
			return { ok: false, error: { status: 400, code: "mcp_connection_not_found", message: `No connection called ${lookup.unknown.map((ref) => `"${ref}"`).join(", ")}. ${available}` } };
		}
		for (const [ref, id] of lookup.resolved) connectionIds.set(ref, id);
	}

	const listed = await Promise.all(servers.map(async (server) => {
		const label = server.kind === "connection" ? server.name ?? server.ref : server.name;
		try {
			if (server.kind === "connection") {
				const connectionId = connectionIds.get(server.ref)!;
				const connection = await listConnectionTools(deps.hub!, { workspaceId: owner.workspaceId, userId: owner.userId! }, connectionId);
				return { ok: true as const, server, connectionId, serverName: server.name ?? connection.handle, tools: connection.tools };
			}
			const tools = await withAbortingDeadline(deps.fetch, LIST_TIMEOUT_MS, () => new McpTimeoutError("timeout"), (fetch) =>
				withUpstreamSession(server.url, server.authorizationToken ?? null, fetch, (session) => session.listTools()));
			return { ok: true as const, server, connectionId: null, serverName: server.name, tools };
		} catch (error) {
			return { ok: false as const, error: listingError(label, error) };
		}
	}));

	const tools = new Map<string, GatewayMcpTool>();
	const serverNames = new Set<string>();
	const withheldTools: string[] = [];
	for (const entry of listed) {
		if (entry.ok === false) return { ok: false, error: entry.error };
		const { server, serverName, connectionId } = entry;
		if (serverNames.has(serverName)) {
			return { ok: false, error: { status: 400, code: "invalid_request", message: `Two MCP servers are both named "${serverName}"; give one a different name.` } };
		}
		serverNames.add(serverName);
		const allowed = server.allowedTools ? new Set(server.allowedTools) : null;
		for (const tool of entry.tools) {
			if (allowed && !allowed.has(tool.name)) continue;
			const functionName = hubToolName(serverName, tool.name);
			if (tools.has(functionName)) continue;
			// Definitions reach the model as well as results, so they get the same guardrail:
			// withheld when the workspace blocks prompt injection, otherwise offered with a notice.
			const flagged = toolDefinitionLooksLikeInjection(tool);
			if (flagged && deps.promptInjectionAction === "block") {
				withheldTools.push(functionName);
				continue;
			}
			tools.set(functionName, {
				functionName,
				serverName,
				upstreamName: tool.name,
				description: describe(serverName, tool, flagged),
				inputSchema: inputSchema(tool),
				source: server.kind === "connection"
					? { kind: "connection", connectionId: connectionId! }
					: { kind: "url", url: server.url, ...(server.authorizationToken ? { authorizationToken: server.authorizationToken } : {}) },
				...(toolNeedsApproval(server.approval, serverName, tool, functionName) ? { requiresApproval: true } : {}),
			});
		}
	}
	if (tools.size > MAX_MCP_TOOLS) {
		return { ok: false, error: { status: 400, code: "mcp_too_many_tools", message: `The MCP servers offer ${tools.size} tools; at most ${MAX_MCP_TOOLS} fit in one request. Narrow them with allowed_tools.` } };
	}
	return { ok: true, toolset: { tools, maxCalls: MAX_MCP_TOOL_CALLS, callsMade: 0, budgetMs: MCP_TIME_BUDGET_MS, timeSpentMs: 0, withheldTools, deps } };
}

// ---------------------------------------------------------------------------
// Calling tools
// ---------------------------------------------------------------------------

/**
 * What the model reads of a result. Everything textual comes from resultText,
 * which is also what the injection check reads, so embedded resource text is
 * never passed on unchecked; other items become short placeholders.
 */
function describeContent(result: UpstreamCallResult): string {
	const parts: string[] = [];
	const body = resultText(result);
	if (body) parts.push(body);
	for (const item of result.content) {
		if (item.type === "image" || item.type === "audio") {
			parts.push(`[${item.type}${typeof item.mimeType === "string" ? ` ${item.mimeType}` : ""} omitted]`);
		} else if (item.type === "resource_link" || item.type === "resource") {
			const resource = asRecord(item.resource) ?? item;
			if (typeof resource.text === "string") continue;
			const uri = typeof resource.uri === "string" ? resource.uri : null;
			parts.push(`[resource${uri ? ` ${uri}` : ""}]`);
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
	if (error instanceof McpBudgetError) {
		return { code: "mcp_time_budget_exhausted", message: `MCP tools in this request have used their ${Math.round(MCP_TIME_BUDGET_MS / 1000)} s. Answer with the results you already have.` };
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

/** A call the loop must not run: it goes back to the caller, who approves or denies it on the next request. */
export function gatewayMcpCallNeedsApproval(toolset: GatewayMcpToolset | undefined, name: string | undefined): boolean {
	return Boolean(toolset && name && toolset.tools.get(name)?.requiresApproval === true);
}

export type ResolvedMcpApprovalCall = { call: IRToolCall; result: IRToolResult; counted: boolean };

/**
 * Results of approved calls, so an approved write runs once when the same input
 * comes back within a few minutes: a model fallback re-runs the whole request
 * in this isolate, and a client may resend an approval. Keyed by the owner and
 * the call ID; held in memory only.
 */
const APPROVED_RESULT_TTL_MS = 5 * 60_000;
const APPROVED_RESULT_MAX = 500;
const approvedResults = new Map<string, { result: IRToolResult; expiresAt: number }>();

function approvedResultKey(toolset: GatewayMcpToolset, call: IRToolCall): string {
	return JSON.stringify([toolset.deps.owner.workspaceId, toolset.deps.owner.userId, call.id, call.name, call.arguments]);
}

function rememberApprovedResult(key: string, result: IRToolResult) {
	const now = Date.now();
	for (const [entryKey, entry] of approvedResults) {
		if (entry.expiresAt <= now || approvedResults.size >= APPROVED_RESULT_MAX) approvedResults.delete(entryKey);
		else break;
	}
	approvedResults.set(key, { result, expiresAt: now + APPROVED_RESULT_TTL_MS });
}

/** Test hook. */
export function clearApprovedMcpResults() {
	approvedResults.clear();
}

/**
 * The second half of an approval round trip (Responses only). A response that
 * stopped at a call needing approval ends with that `function_call` item. The
 * caller sends it back in `input` with an `mcp_approval_response` item
 * (`approval_request_id` = the call's `call_id`, `approve`), and this runs or
 * declines it before the model is called again:
 * - approved calls, and calls that never needed approval, run now;
 * - declined calls, and calls needing approval with no answer, get an error result;
 * - the answers are replaced by `function_call_output` items after the turn's calls.
 * Approvals for other calls (a provider's own MCP tools) are left in place.
 */
export async function runApprovedGatewayMcpCalls(
	body: any,
	toolset: GatewayMcpToolset,
): Promise<{ ok: true; body: any; calls: ResolvedMcpApprovalCall[] } | { ok: false; message: string }> {
	const input: unknown[] = Array.isArray(body?.input) ? body.input : [];
	if (input.length === 0) return { ok: true, body, calls: [] };
	const answered = new Set<string>();
	for (const item of input) {
		const record = asRecord(item);
		if (record?.type === "function_call_output" && typeof record.call_id === "string") answered.add(record.call_id);
	}
	// Only the latest turn's calls: those after the last message. Older unanswered calls are history, never run here.
	let lastMessage = -1;
	input.forEach((item, index) => {
		const record = asRecord(item);
		if (record && typeof record.role === "string" && (record.type === undefined || record.type === "message")) lastMessage = index;
	});
	const pending: Array<{ index: number; call: IRToolCall }> = [];
	input.forEach((item, index) => {
		const record = asRecord(item);
		if (index < lastMessage) return;
		if (record?.type !== "function_call" || typeof record.call_id !== "string" || typeof record.name !== "string") return;
		if (!toolset.tools.has(record.name) || answered.has(record.call_id)) return;
		pending.push({ index, call: { id: record.call_id, name: record.name, arguments: typeof record.arguments === "string" ? record.arguments : "" } });
	});
	const pendingIds = new Set(pending.map((entry) => entry.call.id));
	const decisions = new Map<string, { approve: boolean; reason?: string }>();
	const consumed = new Set<number>();
	for (const [index, item] of input.entries()) {
		const record = asRecord(item);
		if (record?.type !== "mcp_approval_response") continue;
		const id = record.approval_request_id;
		if (typeof id !== "string" || !pendingIds.has(id)) continue;
		if (typeof record.approve !== "boolean") return { ok: false, message: `input[${index}]: mcp_approval_response.approve must be true or false.` };
		decisions.set(id, { approve: record.approve, ...(typeof record.reason === "string" && record.reason.trim() ? { reason: record.reason.trim().slice(0, 500) } : {}) });
		consumed.add(index);
	}
	if (pending.length === 0) return { ok: true, body, calls: [] };

	const calls: ResolvedMcpApprovalCall[] = [];
	for (const { call } of pending) {
		const tool = toolset.tools.get(call.name)!;
		const decision = decisions.get(call.id);
		if (decision?.approve === false) {
			calls.push({ call, result: failure(call, tool, "mcp_approval_denied", `The user declined this call${decision.reason ? `: ${decision.reason}` : "."} Don't retry it unless they ask.`), counted: false });
			continue;
		}
		if (tool.requiresApproval && !decision) {
			calls.push({ call, result: failure(call, tool, "mcp_approval_missing", "This call needed the user's approval and didn't get it, so it didn't run."), counted: false });
			continue;
		}
		const key = approvedResultKey(toolset, call);
		const earlier = approvedResults.get(key);
		if (earlier && earlier.expiresAt > Date.now()) {
			calls.push({ call, result: earlier.result, counted: false });
			continue;
		}
		const executed = await executeGatewayMcpToolCall(toolset, call);
		if (executed.counted) rememberApprovedResult(key, executed.result);
		calls.push({ call, result: executed.result, counted: executed.counted });
	}

	// Outputs go after the last call of the turn, so the turn's calls stay together.
	let insertAt = Math.max(...pending.map((entry) => entry.index)) + 1;
	while (insertAt < input.length && asRecord(input[insertAt])?.type === "function_call") insertAt += 1;
	const outputs = calls.map(({ call, result }) => ({ type: "function_call_output", call_id: call.id, output: result.content }));
	const next: unknown[] = [];
	input.forEach((item, index) => {
		if (index === insertAt) next.push(...outputs);
		if (!consumed.has(index)) next.push(item);
	});
	if (insertAt >= input.length) next.push(...outputs);
	return { ok: true, body: { ...body, input: next }, calls };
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
	const remainingMs = toolset.budgetMs - toolset.timeSpentMs;
	if (remainingMs <= 0) {
		const { code, message } = callErrorCode(new McpBudgetError("budget"));
		return { result: failure(call, tool, code, message), counted: false };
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

	// A call gets its usual limit, or whatever is left of the request's MCP time if that is less.
	const budgetBound = remainingMs < CALL_TIMEOUT_MS;
	const timeoutMs = Math.min(CALL_TIMEOUT_MS, remainingMs);
	const onTimeout = () => budgetBound ? new McpBudgetError("budget") : new McpTimeoutError("timeout");

	let upstream: UpstreamCallResult;
	let injectionFlagged = false;
	try {
		if (tool.source.kind === "connection") {
			const hub = deps.hub;
			const userId = deps.owner.userId;
			if (!hub || !userId) throw new HubError("not_found", "That connection is not available.");
			const connectionId = tool.source.connectionId;
			const outcome = await withAbortingDeadline(hub.fetch, timeoutMs, onTimeout, (fetch) =>
				callHubTool({ ...hub, fetch }, { workspaceId: deps.owner.workspaceId, userId }, { connectionId, tool: tool.upstreamName, arguments: args }));
			// The hub already put its notice in front of a flagged result.
			upstream = outcome.result;
			injectionFlagged = outcome.injectionFlagged;
		} else {
			const source = tool.source;
			upstream = await withAbortingDeadline(deps.fetch, timeoutMs, onTimeout, (fetch) =>
				withUpstreamSession(source.url, source.authorizationToken ?? null, fetch, (session) => session.callTool(tool.upstreamName, args, tool.inputSchema)));
			const body = resultText(upstream);
			injectionFlagged = body.length > 0 && inspectPromptInjection(body).length > 0;
			if (injectionFlagged) upstream = { ...upstream, content: [{ type: "text", text: INJECTION_NOTICE }, ...upstream.content] };
		}
	} catch (error) {
		toolset.timeSpentMs += Date.now() - started;
		const { code, message } = callErrorCode(error);
		record({ status: code === "mcp_tool_disabled" ? "blocked" : "error", error_code: code, response_bytes: null, injection_flagged: false });
		return { result: failure(call, tool, code, message), counted: true };
	}

	toolset.timeSpentMs += Date.now() - started;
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
