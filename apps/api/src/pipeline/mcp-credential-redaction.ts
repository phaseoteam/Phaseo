// Purpose: Keep MCP server credentials out of everything the gateway stores or reports about a request.
// Why: Requests can carry an MCP server's token (authorization_token, authorization,
//      headers) or a server URL with a key in its query. The raw request feeds the
//      observability snapshot (also used on before-stage errors), audit and I/O logs.
// How: Returns a copy of the request with those values replaced. The request the
//      gateway acts on is never changed. Dependency-free so the before stage can use it.

export const REDACTED = "[redacted]";

const MCP_TOOL_TYPES = new Set(["phaseo:mcp", "mcp"]);
const SECRET_FIELDS = ["authorization_token", "authorization"] as const;
const SECRET_QUERY_PARAM = /(^|[_-])(key|apikey|api[_-]?key|token|access[_-]?token|auth|authorization|secret|client[_-]?secret|password|passwd|pwd|sig|signature|session|sessionid|credential|credentials|code|bearer|jwt)$/i;

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** A server URL without userinfo or secret-looking query values. Unparseable values pass through. */
export function redactUrlCredentials(value: unknown): unknown {
	if (typeof value !== "string") return value;
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		return value;
	}
	let changed = false;
	if (parsed.username || parsed.password) {
		parsed.username = "";
		parsed.password = "";
		changed = true;
	}
	for (const name of [...new Set(parsed.searchParams.keys())]) {
		if (!SECRET_QUERY_PARAM.test(name)) continue;
		parsed.searchParams.set(name, REDACTED);
		changed = true;
	}
	return changed ? parsed.toString() : value;
}

/** One MCP server entry (a tool or an mcp_servers item) with its credentials replaced. */
function redactServerEntry(entry: unknown): unknown {
	const record = asRecord(entry);
	if (!record) return entry;
	let next: Record<string, unknown> | null = null;
	const set = (key: string, value: unknown) => {
		next ??= { ...record };
		next[key] = value;
	};
	for (const field of SECRET_FIELDS) {
		if (record[field] !== undefined && record[field] !== null) set(field, REDACTED);
	}
	const headers = asRecord(record.headers);
	if (headers && Object.keys(headers).length > 0) {
		set("headers", Object.fromEntries(Object.keys(headers).map((name) => [name, REDACTED])));
	}
	for (const field of ["url", "server_url"] as const) {
		const redacted = redactUrlCredentials(record[field]);
		if (redacted !== record[field]) set(field, redacted);
	}
	return next ?? entry;
}

/**
 * The request with every MCP server credential replaced, on any API: Messages
 * mcp_servers, phaseo:mcp tools and Responses mcp tools. Returns the same object
 * when there was nothing to replace.
 */
export function redactMcpCredentials<T>(body: T): T {
	const record = asRecord(body);
	if (!record) return body;
	let next: Record<string, unknown> | null = null;
	if (Array.isArray(record.mcp_servers)) {
		const servers = record.mcp_servers.map(redactServerEntry);
		if (servers.some((server, index) => server !== (record.mcp_servers as unknown[])[index])) next = { ...record, mcp_servers: servers };
	}
	if (Array.isArray(record.tools)) {
		const tools = record.tools.map((tool) => {
			const entry = asRecord(tool);
			return entry && typeof entry.type === "string" && MCP_TOOL_TYPES.has(entry.type) ? redactServerEntry(entry) : tool;
		});
		if (tools.some((tool, index) => tool !== (record.tools as unknown[])[index])) next = { ...(next ?? record), tools };
	}
	return (next ?? body) as T;
}
