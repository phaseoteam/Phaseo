// Connections in Chat: the person's connected MCP servers (Settings > Connections),
// picked per conversation and sent to the gateway as `phaseo:mcp` tools by handle.
//
// The gateway runs the tools itself. Tools a server doesn't mark read-only are
// handed back for approval (`require_approval: { mode: "unless_read_only" }`):
// the reply ends with the `function_call`, Chat asks the person, and the next
// request carries an `mcp_approval_response` for each call. Tools the person
// "always allowed" in this chat go in `require_approval.never`.
//
// Pure functions only, so the web, desktop and mobile clients share them
// (apps/web/src/lib/chat/mcpConnections.ts re-exports this file).

export const MCP_TOOL_TYPE = "phaseo:mcp";
/** The gateway accepts at most this many MCP servers in one request. */
export const MAX_CHAT_CONNECTIONS = 5;
/** Mirrors HANDLE_PATTERN in packages/shared/mcp-connections. */
const HANDLE_PATTERN = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

export type ChatConnectionStatus = "active" | "needs_reauth" | "revoked";

/** A row of GET /api/account/settings/connections. */
export type ChatConnection = {
	id: string;
	handle: string;
	display_name: string;
	server_url: string;
	status: ChatConnectionStatus;
	tools_changed?: string[] | null;
};

export type ChatConnectionsResponse = {
	enabled: boolean;
	connections: ChatConnection[];
};

/** What a conversation saves: the handles it may use and the tools allowed without asking. */
export type ChatMcpSettings = {
	handles: string[];
	/** handle -> tool names that run without approval in this chat. */
	alwaysAllow?: Record<string, string[]>;
};

export type McpApprovalDecision = {
	callId: string;
	approve: boolean;
	/** Also allow this tool without asking for the rest of the chat. */
	always?: boolean;
};

/** The fields of a streamed tool call these helpers read. */
export type McpToolCallLike = {
	id: string;
	name: string;
	inputText?: string;
	input?: unknown;
	output?: unknown;
	errorText?: string;
	status?: string;
};

export function isValidConnectionHandle(value: unknown): value is string {
	return typeof value === "string" && HANDLE_PATTERN.test(value);
}

/** The saved handles that still name a usable connection, in the saved order. */
export function usableHandles(settings: ChatMcpSettings | undefined, connections: ChatConnection[]): string[] {
	const active = new Set(connections.filter((connection) => connection.status === "active").map((connection) => connection.handle));
	return (settings?.handles ?? []).filter((handle) => active.has(handle)).slice(0, MAX_CHAT_CONNECTIONS);
}

/** Ticks or unticks one connection, keeping the rest of the chat's settings. */
export function toggleChatConnection(settings: ChatMcpSettings | undefined, handle: string, on: boolean): ChatMcpSettings {
	const handles = (settings?.handles ?? []).filter((entry) => entry !== handle);
	if (on) handles.push(handle);
	const alwaysAllow = { ...settings?.alwaysAllow };
	if (!on) delete alwaysAllow[handle];
	return { handles: handles.slice(0, MAX_CHAT_CONNECTIONS), ...(Object.keys(alwaysAllow).length ? { alwaysAllow } : {}) };
}

/** Adds a tool to the chat's always-allowed list for its connection. */
export function allowToolAlways(settings: ChatMcpSettings | undefined, handle: string, tool: string): ChatMcpSettings {
	const current = settings?.alwaysAllow?.[handle] ?? [];
	if (current.includes(tool)) return { handles: settings?.handles ?? [], ...(settings?.alwaysAllow ? { alwaysAllow: settings.alwaysAllow } : {}) };
	return {
		handles: settings?.handles ?? [],
		alwaysAllow: { ...settings?.alwaysAllow, [handle]: [...current, tool] },
	};
}

/** The `tools` entries for a request: one `phaseo:mcp` per handle. */
export function buildMcpConnectionTools(handles: string[], settings: ChatMcpSettings | undefined): Array<Record<string, unknown>> {
	return handles.filter(isValidConnectionHandle).slice(0, MAX_CHAT_CONNECTIONS).map((handle) => {
		const allowed = settings?.alwaysAllow?.[handle] ?? [];
		return {
			type: MCP_TOOL_TYPE,
			server: handle,
			require_approval: {
				mode: "unless_read_only",
				...(allowed.length ? { never: { tool_names: allowed } } : {}),
			},
		};
	});
}

/** `linear__create_issue` -> { handle: "linear", tool: "create_issue" } when "linear" is one of the handles. */
export function parseMcpToolName(name: string, handles: Iterable<string>): { handle: string; tool: string } | null {
	const separator = name.indexOf("__");
	if (separator <= 0) return null;
	const handle = name.slice(0, separator);
	const tool = name.slice(separator + 2);
	if (!tool) return null;
	for (const candidate of handles) if (candidate === handle) return { handle, tool };
	return null;
}

/**
 * Calls the gateway handed back unrun: a connection's tool with no result.
 * A call the gateway ran always comes back with its output.
 */
export function pendingMcpApprovals<T extends McpToolCallLike>(toolCalls: T[], handles: string[]): T[] {
	if (handles.length === 0) return [];
	return toolCalls.filter((call) =>
		parseMcpToolName(call.name, handles) !== null &&
		call.status !== "running" &&
		call.status !== "failed" &&
		(call.output === undefined || call.output === null || call.output === "") &&
		!call.errorText,
	);
}

function callArguments(call: McpToolCallLike): string {
	if (typeof call.inputText === "string" && call.inputText.trim()) return call.inputText;
	if (call.input && typeof call.input === "object") {
		try {
			return JSON.stringify(call.input);
		} catch {
			return "{}";
		}
	}
	return "{}";
}

/** One reply in an approval exchange: its text and the tool calls it made, in order. */
export type McpReplyRound = { text: string; callIds: string[] };

function outputText(output: unknown): string {
	if (typeof output === "string") return output;
	try {
		return JSON.stringify(output);
	} catch {
		return String(output);
	}
}

/**
 * The input of the request that answers approvals: the conversation so far,
 * then each earlier reply of this answer with its calls. A call with a result
 * goes back with it (`function_call_output`), so nothing runs twice; a call
 * still waiting goes back with the person's answer (`mcp_approval_response`).
 */
export function buildMcpContinuationInput(
	input: unknown[],
	rounds: McpReplyRound[],
	callsById: Map<string, McpToolCallLike>,
	decisions: Map<string, McpApprovalDecision>,
): unknown[] {
	const next = [...input];
	for (const round of rounds) {
		if (round.text.trim()) next.push({ role: "assistant", content: round.text });
		const calls = round.callIds.flatMap((id) => {
			const call = callsById.get(id);
			return call ? [call] : [];
		});
		for (const call of calls) next.push({ type: "function_call", call_id: call.id, name: call.name, arguments: callArguments(call) });
		for (const call of calls) {
			const answered = call.output !== undefined && call.output !== null && call.output !== "";
			if (answered) {
				next.push({ type: "function_call_output", call_id: call.id, output: outputText(call.output) });
				continue;
			}
			const decision = decisions.get(call.id);
			next.push(decision
				? { type: "mcp_approval_response", approval_request_id: call.id, approve: decision.approve }
				: { type: "function_call_output", call_id: call.id, output: JSON.stringify({ status: "error", error: "mcp_call_not_run", message: "This call didn't run." }) });
		}
	}
	return next;
}

/** Replaces a request's `phaseo:mcp` tools with new ones (after "always allow" changed). */
export function replaceMcpTools(tools: unknown, mcpTools: Array<Record<string, unknown>>): unknown[] {
	const others = Array.isArray(tools)
		? tools.filter((tool) => !(tool && typeof tool === "object" && (tool as Record<string, unknown>).type === MCP_TOOL_TYPE))
		: [];
	return [...others, ...mcpTools];
}

/** Applies "always allow" decisions to the chat's settings. */
export function applyAlwaysAllow(settings: ChatMcpSettings | undefined, calls: McpToolCallLike[], decisions: McpApprovalDecision[], handles: string[]): ChatMcpSettings | undefined {
	let next = settings;
	for (const decision of decisions) {
		if (!decision.approve || !decision.always) continue;
		const call = calls.find((entry) => entry.id === decision.callId);
		const parsed = call ? parseMcpToolName(call.name, handles) : null;
		if (parsed) next = allowToolAlways(next, parsed.handle, parsed.tool);
	}
	return next;
}

/** "create_issue" -> "Create issue". */
export function humanizeToolName(tool: string): string {
	const words = tool.replace(/[_.-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim().toLowerCase();
	return words ? words.charAt(0).toUpperCase() + words.slice(1) : tool;
}

function parseJson(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

const HEADLINE_KEYS = ["identifier", "key", "number", "title", "name", "id"];

/**
 * A short detail from a call's result for its row, such as an issue's
 * identifier: the gateway's `{ status, server, tool, content }` envelope, with
 * `content` read as JSON when it is.
 */
export function mcpResultHeadline(output: unknown): string | null {
	const envelope = parseJson(output);
	const content = envelope && typeof envelope === "object" && !Array.isArray(envelope) && "content" in envelope
		? parseJson((envelope as Record<string, unknown>).content)
		: envelope;
	const record = Array.isArray(content) ? content[0] : content;
	if (record && typeof record === "object") {
		for (const key of HEADLINE_KEYS) {
			const value = (record as Record<string, unknown>)[key];
			if ((typeof value === "string" && value.trim() && value.length <= 80) || typeof value === "number") return String(value).trim();
		}
		return null;
	}
	if (typeof record === "string") {
		const firstLine = record.trim().split("\n")[0]?.trim() ?? "";
		return firstLine && firstLine.length <= 80 ? firstLine : null;
	}
	return null;
}

export type McpToolCallState = "running" | "waiting" | "completed" | "failed" | "declined" | "not_run";

export type McpToolCallDescription = {
	handle: string;
	/** The service's name, else the handle. */
	serviceName: string;
	serverUrl: string | null;
	tool: string;
	toolLabel: string;
	headline: string | null;
	state: McpToolCallState;
	/** The tool's own result: the envelope's `content`, read as JSON when it is. */
	result: unknown;
};

/**
 * What a tool row shows for a connection's call, or null for other tools. The
 * handle is found among the person's connections, else in the result envelope
 * (`server`), so older messages still read well when a connection is renamed.
 */
export function describeMcpToolCall(
	call: McpToolCallLike,
	connections: Array<Pick<ChatConnection, "handle" | "display_name" | "server_url">>,
	options: { waiting?: boolean } = {},
): McpToolCallDescription | null {
	const envelope = parseJson(call.output);
	const envelopeRecord = envelope && typeof envelope === "object" && !Array.isArray(envelope) ? envelope as Record<string, unknown> : null;
	const parsed = parseMcpToolName(call.name, connections.map((connection) => connection.handle))
		?? (typeof envelopeRecord?.server === "string" && call.name.startsWith(`${envelopeRecord.server}__`)
			? { handle: envelopeRecord.server, tool: typeof envelopeRecord.tool === "string" ? envelopeRecord.tool : call.name.slice(envelopeRecord.server.length + 2) }
			: null);
	if (!parsed) return null;
	const connection = connections.find((entry) => entry.handle === parsed.handle);
	const hasOutput = call.output !== undefined && call.output !== null && call.output !== "";
	const errorCode = hasOutput ? mcpResultErrorCode(call.output) : null;
	const state: McpToolCallState = options.waiting
		? "waiting"
		: call.status === "running"
			? "running"
			: errorCode === "mcp_approval_denied"
				? "declined"
				: errorCode === "mcp_approval_missing" || errorCode === "mcp_call_not_run"
					? "not_run"
					: call.status === "failed" || call.errorText || (hasOutput && mcpResultIsError(call.output))
						? "failed"
						: hasOutput
							? "completed"
							: "not_run";
	return {
		handle: parsed.handle,
		serviceName: connection?.display_name || parsed.handle,
		serverUrl: connection?.server_url ?? null,
		tool: parsed.tool,
		toolLabel: humanizeToolName(parsed.tool),
		headline: state === "completed" ? mcpResultHeadline(call.output) : null,
		state,
		result: envelopeRecord && "content" in envelopeRecord ? parseJson(envelopeRecord.content) : envelope,
	};
}

/** Whether the gateway's result envelope reports an error. */
export function mcpResultIsError(output: unknown): boolean {
	const envelope = parseJson(output);
	return Boolean(envelope && typeof envelope === "object" && (envelope as Record<string, unknown>).status === "error");
}

/** The error code in an error envelope, such as "mcp_approval_denied". */
export function mcpResultErrorCode(output: unknown): string | null {
	const envelope = parseJson(output);
	if (!envelope || typeof envelope !== "object") return null;
	const code = (envelope as Record<string, unknown>).error;
	return typeof code === "string" ? code : null;
}

// app-kit builds without DOM types; every app it runs in has WHATWG URL.
const WhatwgUrl = (globalThis as unknown as { URL: new (value: string) => { host: string } }).URL;

/** Services whose logo a connection shows, by the host of their MCP server (the website's connectors catalogue). */
const CONNECTOR_LOGO_HOSTS: Record<string, string> = {
	"mcp.linear.app": "linear",
	"mcp.notion.com": "notion",
	"mcp.sentry.dev": "sentry",
	"mcp.stripe.com": "stripe",
	"mcp.supabase.com": "supabase",
	"mcp.cloudflare.com": "cloudflare",
	"mcp.airtable.com": "airtable",
	"mcp.atlassian.com": "atlassian",
};

/** The logo ID for a connection's server, or null when the service has none (the row shows a plug). */
export function connectionLogoId(serverUrl: string | null | undefined): string | null {
	if (!serverUrl) return null;
	try {
		return CONNECTOR_LOGO_HOSTS[new WhatwgUrl(serverUrl).host] ?? null;
	} catch {
		return null;
	}
}
