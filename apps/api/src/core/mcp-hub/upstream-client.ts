// A minimal MCP client for connected servers over Streamable HTTP: tools/list
// (paged) and tools/call, accepting JSON or SSE responses. It does nothing a
// server could ask of a client (sampling, elicitation, roots), so the hub never
// acts on a server's behalf.
//
// It speaks both protocol eras:
// - modern (2026-07-28): no handshake or session; every request carries
//   `_meta` (protocol version, client capabilities and info) and the
//   MCP-Protocol-Version / Mcp-Method / Mcp-Name headers.
// - legacy (2025-06-18 handshake): initialize, notifications/initialized and
//   an optional mcp-session-id.
// A server of unknown era is probed with server/discover. A recognized modern
// error keeps the client modern; a 4xx without one, or a JSON-RPC error a
// modern server would never send, means a legacy server, so the client falls
// back to initialize. The era is remembered per server URL for the isolate's
// lifetime and re-detected if the remembered era stops working.
//
// Every request goes through the fetch passed in, which must be safeFetch:
// connected servers are customer-chosen URLs.

export type HubFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type UpstreamTool = {
	name: string;
	title?: string;
	description?: string;
	inputSchema: Record<string, unknown>;
	annotations?: Record<string, unknown>;
};

export type UpstreamCallResult = {
	content: Array<Record<string, unknown>>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

export type McpEra = "modern" | "legacy";

export class McpUpstreamError extends Error {
	/**
	 * unauthorized: the access token was refused; http: an HTTP error; protocol:
	 * the reply wasn't MCP or no protocol version is shared; rpc: a JSON-RPC
	 * error; input_required: the server needs input from the person
	 * (McpInputRequiredError).
	 */
	readonly code: "unauthorized" | "http" | "protocol" | "rpc" | "input_required";
	readonly status: number | null;
	/** The JSON-RPC error code, when the server sent one. */
	readonly rpcCode: number | null;
	constructor(code: McpUpstreamError["code"], message: string, status: number | null = null, rpcCode: number | null = null) {
		super(message);
		this.name = "McpUpstreamError";
		this.code = code;
		this.status = status;
		this.rpcCode = rpcCode;
	}
}

function rpcError(error: Record<string, unknown>, status: number | null, code: McpUpstreamError["code"] = "rpc"): McpUpstreamError {
	return new McpUpstreamError(
		code,
		typeof error.message === "string" ? error.message.slice(0, 500) : "The server returned an error.",
		status,
		typeof error.code === "number" ? error.code : null,
	);
}

export type McpInputRequest = {
	/** The server's key for this request. */
	key: string;
	/** elicitation/create, sampling/createMessage or roots/list. */
	method: string;
	/** The server's prompt to the person, for elicitation. */
	message?: string;
	/** For URL-mode elicitation: where the person should go. */
	url?: string;
};

/**
 * The server answered with resultType "input_required" (a multi round-trip
 * request): it wants the person to provide input, sign in somewhere, or allow
 * something before it can finish. The hub cannot answer on the person's behalf,
 * so this surfaces as an error rather than a retry loop.
 */
export class McpInputRequiredError extends McpUpstreamError {
	readonly requests: McpInputRequest[];
	constructor(requests: McpInputRequest[]) {
		const prompt = requests.find((request) => request.message)?.message;
		const url = requests.find((request) => request.url)?.url;
		super("input_required", [
			"The MCP server needs input from you before it can finish this request",
			prompt ? `: ${prompt}` : ".",
			url ? ` Continue at ${url}` : "",
		].join("").slice(0, 600));
		this.name = "McpInputRequiredError";
		this.requests = requests;
	}
}

export const MODERN_PROTOCOL_VERSION = "2026-07-28";
export const LEGACY_PROTOCOL_VERSION = "2025-06-18";
const CLIENT_INFO = { name: "Phaseo", version: "1.0.0" };
const MAX_TOOL_PAGES = 10;
const MAX_TOOLS = 500;
const MAX_ERA_ENTRIES = 1000;

/** JSON-RPC codes only a modern (2026-07-28+) server sends. */
const HEADER_MISMATCH = -32020;
const MISSING_CLIENT_CAPABILITY = -32021;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;
const MODERN_ERROR_CODES = new Set([HEADER_MISMATCH, MISSING_CLIENT_CAPABILITY, UNSUPPORTED_PROTOCOL_VERSION]);

/** Remembered era per server URL. Plain memory: it only saves a probe. */
const knownEras = new Map<string, McpEra>();

function rememberEra(serverUrl: string, era: McpEra): void {
	knownEras.delete(serverUrl);
	knownEras.set(serverUrl, era);
	if (knownEras.size > MAX_ERA_ENTRIES) knownEras.delete(knownEras.keys().next().value as string);
}

/** For tests. */
export function forgetMcpEras(): void {
	knownEras.clear();
}

export function knownMcpEra(serverUrl: string): McpEra | undefined {
	return knownEras.get(serverUrl);
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function parseMessages(text: string, contentType: string): unknown[] {
	const messages: unknown[] = [];
	if (contentType.includes("text/event-stream")) {
		for (const event of text.split(/\r?\n\r?\n/)) {
			const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
			if (!data) continue;
			try { messages.push(JSON.parse(data)); } catch { /* not JSON-RPC */ }
		}
	} else {
		try { messages.push(JSON.parse(text)); } catch { return []; }
	}
	return messages.flat();
}

/** The JSON-RPC response with this id (or, for errors, with no id), from a JSON body or an SSE stream. */
function findResponse(text: string, contentType: string, id: number): Record<string, unknown> | null {
	let idless: Record<string, unknown> | null = null;
	for (const message of parseMessages(text, contentType)) {
		const record = asRecord(message);
		if (!record) continue;
		if (record.id === id && ("result" in record || "error" in record)) return record;
		if ((record.id === undefined || record.id === null) && "error" in record) idless ??= record;
	}
	return idless;
}

/** A recognized modern JSON-RPC error in a reply, if there is one. */
function modernError(reply: Record<string, unknown> | null): Record<string, unknown> | null {
	const error = asRecord(reply?.error);
	return error && typeof error.code === "number" && MODERN_ERROR_CODES.has(error.code) ? error : null;
}

function supportedVersions(error: Record<string, unknown>): string[] {
	const supported = asRecord(error.data)?.supported;
	return Array.isArray(supported) ? supported.filter((version): version is string => typeof version === "string") : [];
}

/** Whether a version list offers a handshake-era version we can fall back to. */
function offersLegacy(versions: string[]): boolean {
	return versions.some((version) => version < MODERN_PROTOCOL_VERSION && version >= "2025-03-26");
}

/** RFC 9110 field-value safe, without the sentinel or edge whitespace. */
function headerValue(value: string): string {
	const safe = /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) && !(value.startsWith("=?base64?") && value.endsWith("?="));
	if (safe) return value;
	let binary = "";
	for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
	return `=?base64?${btoa(binary)}?=`;
}

const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

type ParamHeader = { name: string; path: string[] };

/**
 * The x-mcp-header annotations of a tool's input schema. Returns null when an
 * annotation breaks the spec's rules, so the tool must be left out.
 */
export function mcpParamHeaders(inputSchema: Record<string, unknown>): ParamHeader[] | null {
	const headers: ParamHeader[] = [];
	const seen = new Set<string>();
	let valid = true;
	const visit = (schema: Record<string, unknown>, path: string[], reachable: boolean) => {
		for (const [key, value] of Object.entries(schema)) {
			if (key === "x-mcp-header") {
				const type = schema.type;
				if (!reachable || path.length === 0 || typeof value !== "string" || !HEADER_TOKEN.test(value)
					|| seen.has(value.toLowerCase()) || !(type === "string" || type === "integer" || type === "boolean")) {
					valid = false;
					continue;
				}
				seen.add(value.toLowerCase());
				headers.push({ name: value, path });
				continue;
			}
			if (key === "properties") {
				const properties = asRecord(value);
				for (const [name, child] of Object.entries(properties ?? {})) {
					const childSchema = asRecord(child);
					if (childSchema) visit(childSchema, [...path, name], reachable);
				}
				continue;
			}
			// Anything else (items, oneOf, $ref, if/then, $defs...) is not statically reachable.
			if (Array.isArray(value)) {
				for (const item of value) { const child = asRecord(item); if (child) visit(child, path, false); }
			} else {
				const child = asRecord(value);
				if (child) visit(child, path, false);
			}
		}
	};
	visit(inputSchema, [], true);
	return valid ? headers : null;
}

function paramHeaderValues(headers: ParamHeader[], args: Record<string, unknown>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const header of headers) {
		let value: unknown = args;
		for (const key of header.path) value = asRecord(value)?.[key];
		if (typeof value === "string") out[`mcp-param-${header.name}`] = headerValue(value);
		else if (typeof value === "boolean") out[`mcp-param-${header.name}`] = String(value);
		else if (typeof value === "number" && Number.isSafeInteger(value)) out[`mcp-param-${header.name}`] = String(value);
	}
	return out;
}

function inputRequestsOf(result: Record<string, unknown>): McpInputRequest[] {
	return Object.entries(asRecord(result.inputRequests) ?? {}).map(([key, raw]) => {
		const request = asRecord(raw);
		const params = asRecord(request?.params);
		return {
			key,
			method: typeof request?.method === "string" ? request.method : "unknown",
			message: typeof params?.message === "string" ? params.message.slice(0, 300) : undefined,
			url: typeof params?.url === "string" && /^https:\/\//.test(params.url) ? params.url.slice(0, 500) : undefined,
		};
	});
}

/** A legacy-era signal: fall back to initialize. */
class LegacyServerSignal extends Error {}

type RequestOptions = { name?: string; extraHeaders?: Record<string, string> };

export class McpUpstreamSession {
	private nextId = 1;
	private sessionId: string | null = null;
	private era: McpEra | null = null;
	private legacyVersion = LEGACY_PROTOCOL_VERSION;
	/** The freshness hint from the last tools/list (the shortest across pages); null when the server gave none. */
	toolsTtlMs: number | null = null;
	private readonly toolSchemas = new Map<string, Record<string, unknown>>();

	constructor(
		private readonly serverUrl: string,
		private readonly accessToken: string | null,
		private readonly fetch: HubFetch,
	) {}

	/** The detected era, once open() has run. */
	get protocolEra(): McpEra | null {
		return this.era;
	}

	private baseHeaders(): Record<string, string> {
		const headers: Record<string, string> = {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		};
		if (this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
		return headers;
	}

	private legacyHeaders(): Record<string, string> {
		const headers = { ...this.baseHeaders(), "mcp-protocol-version": this.legacyVersion };
		if (this.sessionId) return { ...headers, "mcp-session-id": this.sessionId };
		return headers;
	}

	private async post(headers: Record<string, string>, body: Record<string, unknown>): Promise<Response> {
		const response = await this.fetch(this.serverUrl, { method: "POST", headers, body: JSON.stringify(body) });
		if (response.status === 401 || response.status === 403) {
			await response.body?.cancel().catch(() => undefined);
			throw new McpUpstreamError("unauthorized", "The server refused the connection's access token.", response.status);
		}
		return response;
	}

	/**
	 * Picks the era: the remembered one, or a server/discover probe. Called by
	 * withUpstreamSession; request() also calls it lazily.
	 */
	async open(): Promise<void> {
		if (this.era) return;
		const remembered = knownEras.get(this.serverUrl);
		if (remembered === "legacy") {
			await this.initialize();
			return;
		}
		if (remembered === "modern") {
			this.era = "modern";
			return;
		}
		try {
			await this.modernRequest("server/discover", {});
			this.era = "modern";
			rememberEra(this.serverUrl, "modern");
		} catch (error) {
			if (!(error instanceof LegacyServerSignal)) throw error;
			await this.initialize();
		}
	}

	/**
	 * One modern request. Throws LegacyServerSignal when the reply says the
	 * server only speaks the handshake era.
	 */
	private async modernRequest(method: string, params: Record<string, unknown>, options: RequestOptions = {}): Promise<Record<string, unknown>> {
		const id = this.nextId++;
		const headers: Record<string, string> = {
			...this.baseHeaders(),
			"mcp-protocol-version": MODERN_PROTOCOL_VERSION,
			"mcp-method": method,
			...(options.name !== undefined ? { "mcp-name": headerValue(options.name) } : {}),
			...options.extraHeaders,
		};
		const response = await this.post(headers, {
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				_meta: {
					...asRecord(params._meta),
					"io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientCapabilities": {},
					"io.modelcontextprotocol/clientInfo": CLIENT_INFO,
				},
			},
		});
		const text = await response.text();
		const reply = findResponse(text, response.headers.get("content-type") ?? "", id);
		const recognized = modernError(reply);
		if (recognized) {
			if (recognized.code === UNSUPPORTED_PROTOCOL_VERSION) {
				if (offersLegacy(supportedVersions(recognized))) throw new LegacyServerSignal();
				throw new McpUpstreamError("protocol", "The server does not support a protocol version Phaseo speaks.", response.status, UNSUPPORTED_PROTOCOL_VERSION);
			}
			throw rpcError(recognized, response.status, "protocol");
		}
		if (!response.ok) {
			const error = asRecord(reply?.error);
			// A modern server answers an unknown method with 404 and -32601; server/discover is mandatory, so there it still means legacy.
			if (response.status === 404 && error?.code === -32601 && method !== "server/discover") throw rpcError(error, response.status);
			if ([400, 404, 405].includes(response.status)) throw new LegacyServerSignal();
			throw new McpUpstreamError("http", `The server answered ${response.status}.`, response.status);
		}
		if (!reply) {
			// An empty 2xx (for example a 202) is not a modern reply to a request.
			if (method === "server/discover") throw new LegacyServerSignal();
			throw new McpUpstreamError("protocol", "The server's reply was not an MCP response.", response.status);
		}
		const error = asRecord(reply.error);
		if (error) {
			// server/discover is mandatory for modern servers, so any other error there means legacy.
			if (method === "server/discover") throw new LegacyServerSignal();
			throw rpcError(error, response.status);
		}
		return asRecord(reply.result) ?? {};
	}

	private async legacyRequest(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
		const id = this.nextId++;
		const response = await this.post(this.legacyHeaders(), { jsonrpc: "2.0", id, method, params });
		const text = await response.text();
		if (!response.ok) throw new McpUpstreamError("http", `The server answered ${response.status}.`, response.status);
		const reply = findResponse(text, response.headers.get("content-type") ?? "", id);
		if (!reply) throw new McpUpstreamError("protocol", "The server's reply was not an MCP response.", response.status);
		const error = asRecord(reply.error);
		if (error) throw rpcError(error, response.status);
		return asRecord(reply.result) ?? {};
	}

	/**
	 * One request in the session's era. A modern request that meets a legacy
	 * server falls back to the handshake and is sent again: the 4xx means the
	 * server did not run it.
	 */
	async request(method: string, params: Record<string, unknown> = {}, options: RequestOptions = {}): Promise<Record<string, unknown>> {
		await this.open();
		if (this.era === "legacy") return this.legacyRequest(method, params);
		try {
			return await this.modernRequest(method, params, options);
		} catch (error) {
			if (!(error instanceof LegacyServerSignal)) throw error;
			knownEras.delete(this.serverUrl);
			await this.initialize();
			return this.legacyRequest(method, params);
		}
	}

	/** The legacy handshake. If the server turns out to be modern after all, switches to modern. */
	async initialize(): Promise<void> {
		const id = this.nextId++;
		const response = await this.post({ ...this.baseHeaders(), "mcp-protocol-version": LEGACY_PROTOCOL_VERSION }, {
			jsonrpc: "2.0",
			id,
			method: "initialize",
			params: { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
		});
		const text = await response.text();
		const reply = findResponse(text, response.headers.get("content-type") ?? "", id);
		if (modernError(reply) && knownEras.get(this.serverUrl) === "legacy") {
			// The remembered era is stale: the server moved to the modern protocol.
			knownEras.delete(this.serverUrl);
			this.era = null;
			await this.open();
			return;
		}
		if (!response.ok) throw new McpUpstreamError("http", `The server answered ${response.status}.`, response.status);
		const result = asRecord(reply?.result);
		if (!result) throw new McpUpstreamError("protocol", "The server did not complete the MCP handshake.", response.status);
		this.sessionId = response.headers.get("mcp-session-id");
		if (typeof result.protocolVersion === "string") this.legacyVersion = result.protocolVersion;
		this.era = "legacy";
		rememberEra(this.serverUrl, "legacy");
		const notified = await this.post(this.legacyHeaders(), { jsonrpc: "2.0", method: "notifications/initialized" });
		await notified.body?.cancel().catch(() => undefined);
	}

	async listTools(): Promise<UpstreamTool[]> {
		const tools: UpstreamTool[] = [];
		let cursor: string | undefined;
		this.toolsTtlMs = null;
		for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
			const result = await this.request("tools/list", cursor ? { cursor } : {});
			if (typeof result.ttlMs === "number" && Number.isFinite(result.ttlMs) && result.ttlMs >= 0) {
				this.toolsTtlMs = this.toolsTtlMs === null ? result.ttlMs : Math.min(this.toolsTtlMs, result.ttlMs);
			}
			for (const raw of Array.isArray(result.tools) ? result.tools : []) {
				const tool = asRecord(raw);
				if (!tool || typeof tool.name !== "string" || !tool.name) continue;
				const inputSchema = asRecord(tool.inputSchema) ?? { type: "object" };
				// A tool whose x-mcp-header annotations break the rules must be left out.
				if (this.era === "modern" && mcpParamHeaders(inputSchema) === null) continue;
				this.toolSchemas.set(tool.name, inputSchema);
				tools.push({
					name: tool.name,
					title: typeof tool.title === "string" ? tool.title : undefined,
					description: typeof tool.description === "string" ? tool.description : undefined,
					inputSchema,
					annotations: asRecord(tool.annotations) ?? undefined,
				});
				if (tools.length >= MAX_TOOLS) return tools;
			}
			cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
			if (!cursor) break;
		}
		return tools;
	}

	private paramHeadersFor(name: string, args: Record<string, unknown>): Record<string, string> {
		const schema = this.toolSchemas.get(name);
		const headers = schema ? mcpParamHeaders(schema) : null;
		return headers ? paramHeaderValues(headers, args) : {};
	}

	/**
	 * Calls a tool. Pass the tool's inputSchema when known so x-mcp-header
	 * parameters go out as Mcp-Param-* headers; on a header mismatch the client
	 * re-reads the tool list once and retries.
	 */
	async callTool(name: string, args: Record<string, unknown>, inputSchema?: Record<string, unknown>): Promise<UpstreamCallResult> {
		if (inputSchema) this.toolSchemas.set(name, inputSchema);
		const send = (extra: Record<string, unknown> = {}) => this.request("tools/call", { name, arguments: args, ...extra }, { name, extraHeaders: this.paramHeadersFor(name, args) });
		let result: Record<string, unknown>;
		try {
			result = await send();
		} catch (error) {
			if (!(error instanceof McpUpstreamError && error.rpcCode === HEADER_MISMATCH && this.era === "modern")) throw error;
			await this.listTools();
			result = await send();
		}
		if (result.resultType === "input_required") {
			const requests = inputRequestsOf(result);
			// With only requestState the client may retry at once; do so a single time, never in a loop.
			if (requests.length === 0 && typeof result.requestState === "string") {
				result = await send({ requestState: result.requestState });
			}
			if (result.resultType === "input_required") throw new McpInputRequiredError(inputRequestsOf(result));
		}
		return {
			content: Array.isArray(result.content) ? result.content.filter((item): item is Record<string, unknown> => asRecord(item) !== null) : [],
			structuredContent: asRecord(result.structuredContent) ?? undefined,
			isError: result.isError === true,
		};
	}

	/** Ends a stateful (legacy) session. Best effort; servers may not support it. */
	async close(): Promise<void> {
		if (!this.sessionId) return;
		const response = await this.fetch(this.serverUrl, { method: "DELETE", headers: this.legacyHeaders() }).catch(() => null);
		await response?.body?.cancel().catch(() => undefined);
	}
}

/** Opens a session in the server's era, runs work, and closes it. */
export async function withUpstreamSession<T>(serverUrl: string, accessToken: string | null, fetch: HubFetch, work: (session: McpUpstreamSession) => Promise<T>): Promise<T> {
	const session = new McpUpstreamSession(serverUrl, accessToken, fetch);
	await session.open();
	try {
		return await work(session);
	} finally {
		await session.close();
	}
}
