import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import {
	MCP_READ_SCOPES,
	PHASEO_MCP_URL,
	createMcpTokenSource,
	encodeMcpHeaderValue,
	exchangeCliTokenForMcp,
	mcpEndpoint,
	mcpScopes,
	modernProtocolVersion,
	modernRequestHeaders,
	parseSseMessages,
	runMcpBridge,
} from "../src/mcp.ts";

type Call = { url: string; init: RequestInit };

function jsonResponse(body: unknown, init: ResponseInit = {}) {
	return new Response(JSON.stringify(body), { status: 200, ...init, headers: { "content-type": "application/json", ...init.headers } });
}

async function bridge(lines: string[], respond: (call: Call, index: number) => Response | Promise<Response>, tokens = { get: async () => "t1", renew: async () => "t2" }) {
	const input = new PassThrough();
	const output = new PassThrough();
	const calls: Call[] = [];
	const logs: string[] = [];
	let written = "";
	output.on("data", (chunk) => { written += String(chunk); });
	const fetchImpl = (async (url: string, init: RequestInit) => {
		calls.push({ url: String(url), init });
		return respond({ url: String(url), init }, calls.length - 1);
	}) as typeof fetch;
	const done = runMcpBridge({ endpoint: PHASEO_MCP_URL, tokens, input, output, fetchImpl, log: (line) => logs.push(line) });
	for (const line of lines) input.write(`${line}\n`);
	input.end();
	await done;
	const messages = written.split("\n").filter(Boolean).map((line) => JSON.parse(line));
	return { calls, messages, logs, written };
}

const header = (call: Call, name: string) => new Headers(call.init.headers).get(name);

test("plain `phaseo mcp` asks only for read scopes; --manage adds management and the manage URL", () => {
	assert.deepEqual(mcpScopes(false), [...MCP_READ_SCOPES]);
	assert.ok(!mcpScopes(false).some((scope) => scope.endsWith(":write") || scope.endsWith(":delete")));
	assert.ok(mcpScopes(true).includes("keys:write"));
	assert.ok(!mcpScopes(true).includes("gateway:access"), "the bridge never asks for paid model calls");
	assert.equal(mcpEndpoint(PHASEO_MCP_URL, false), "https://mcp.phaseo.app/mcp");
	assert.equal(mcpEndpoint(PHASEO_MCP_URL, true), "https://mcp.phaseo.app/mcp?access=manage");
});

test("swaps the CLI token with an RFC 8693 token exchange for the MCP resource", async () => {
	let sent: Record<string, unknown> = {};
	const token = await exchangeCliTokenForMcp({
		tokenUrl: "https://api.phaseo.app/oauth/token",
		subjectToken: "cli-access",
		resource: PHASEO_MCP_URL,
		scopes: ["models:read"],
		now: () => 1_000,
		fetchImpl: (async (_url: string, init: RequestInit) => {
			sent = JSON.parse(String(init.body));
			return jsonResponse({ access_token: "mcp-token", expires_in: 900, scope: "models:read" });
		}) as typeof fetch,
	});
	assert.deepEqual(sent, {
		grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
		client_id: "phaseo_cli",
		subject_token: "cli-access",
		subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
		requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
		resource: PHASEO_MCP_URL,
		scope: "models:read",
	});
	assert.deepEqual(token, { accessToken: "mcp-token", expiresAt: 901_000, scope: "models:read" });
});

test("explains a failed swap without echoing tokens", async () => {
	await assert.rejects(exchangeCliTokenForMcp({
		tokenUrl: "https://api.phaseo.app/oauth/token",
		subjectToken: "secret-cli-access",
		resource: PHASEO_MCP_URL,
		scopes: ["models:read"],
		fetchImpl: (async () => jsonResponse({ error: "invalid_grant", error_description: "subject_token is invalid or expired" }, { status: 400 })) as typeof fetch,
	}), (error: Error) => /phaseo login/.test(error.message) && !error.message.includes("secret-cli-access"));
	await assert.rejects(exchangeCliTokenForMcp({
		tokenUrl: "https://api.phaseo.app/oauth/token",
		subjectToken: "x",
		resource: PHASEO_MCP_URL,
		scopes: ["models:read"],
		fetchImpl: (async () => jsonResponse({ error: "unsupported_grant_type" }, { status: 400 })) as typeof fetch,
	}), /does not support `phaseo mcp` yet/);
});

test("token source reuses a fresh token, swaps near expiry, and shares one swap between callers", async () => {
	let now = 0;
	let loads = 0;
	const source = createMcpTokenSource(async () => {
		loads += 1;
		return { accessToken: `token-${loads}`, expiresAt: now + 900_000, scope: "" };
	}, () => now);
	assert.deepEqual(await Promise.all([source.get(), source.get()]), ["token-1", "token-1"]);
	now = 800_000;
	assert.equal(await source.get(), "token-1");
	now = 850_000; // under a minute left
	assert.equal(await source.get(), "token-2");
	assert.equal(await source.renew(), "token-3");
	assert.equal(loads, 3);
});

test("relays JSON and SSE replies, keeping the MCP session and protocol version", async () => {
	const { calls, messages } = await bridge([
		JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
		JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
		JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
	], (call, index) => {
		if (index === 0) return jsonResponse({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2026-06-18" } }, { headers: { "mcp-session-id": "s-1" } });
		if (call.init.method === "DELETE") return new Response(null, { status: 204 });
		const body = JSON.parse(String(call.init.body));
		if (!body.id) return new Response(null, { status: 202 });
		return new Response(`event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n\n`, { headers: { "content-type": "text/event-stream" } });
	});
	assert.deepEqual(messages, [
		{ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2026-06-18" } },
		{ jsonrpc: "2.0", id: 2, result: { tools: [] } },
	]);
	assert.equal(header(calls[0]!, "authorization"), "Bearer t1");
	assert.equal(header(calls[0]!, "accept"), "application/json, text/event-stream");
	assert.equal(header(calls[0]!, "mcp-session-id"), null);
	const later = calls.filter((call) => call.init.method === "POST").slice(1);
	assert.ok(later.every((call) => header(call, "mcp-session-id") === "s-1" && header(call, "mcp-protocol-version") === "2026-06-18"));
	assert.equal(calls.at(-1)?.init.method, "DELETE", "ends the MCP session when the agent closes stdin");
});

test("retries once with a new token after a 401", async () => {
	const { calls, messages } = await bridge([JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" })], (_call, index) => (index === 0
		? new Response("expired", { status: 401 })
		: jsonResponse({ jsonrpc: "2.0", id: 7, result: { tools: [] } })));
	assert.deepEqual(calls.map((call) => header(call, "authorization")), ["Bearer t1", "Bearer t2"]);
	assert.deepEqual(messages, [{ jsonrpc: "2.0", id: 7, result: { tools: [] } }]);
});

test("turns HTTP and network failures into JSON-RPC errors for requests, and never writes non-JSON to stdout", async () => {
	const { messages, logs, written } = await bridge([
		"not json",
		JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call" }),
		JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled" }),
	], (call) => {
		const body = JSON.parse(String(call.init.body));
		if (body.id === 3) return new Response("boom", { status: 500 });
		throw new Error("network down");
	});
	for (const line of written.split("\n").filter(Boolean)) JSON.parse(line);
	assert.deepEqual(messages.find((message) => message.id === null)?.error?.code, -32700);
	assert.match(messages.find((message) => message.id === 3)?.error?.message ?? "", /HTTP 500/);
	assert.equal(messages.length, 2, "a failed notification has no reply");
	assert.deepEqual(logs, ["network down"]);
});

const MODERN_META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" } };

test("modern (2026-07-28) messages carry their own version, method and name headers, with no initialize or session", async () => {
	const { calls, messages } = await bridge([
		JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_models", arguments: {}, _meta: MODERN_META } }),
		JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "phaseo://models/openai/gpt-6", _meta: MODERN_META } }),
		JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: MODERN_META } }),
	], (call) => {
		const body = JSON.parse(String(call.init.body));
		// A modern server never mints sessions; prove the bridge ignores one if it appears anyway.
		return jsonResponse({ jsonrpc: "2.0", id: body.id, result: {} }, { headers: { "mcp-session-id": "ignored" } });
	});
	assert.deepEqual(messages.map((message) => message.id).sort(), [1, 2, 3]);
	const byId = (id: number) => calls.find((call) => JSON.parse(String(call.init.body)).id === id)!;
	assert.equal(header(byId(1), "mcp-protocol-version"), "2026-07-28");
	assert.equal(header(byId(1), "mcp-method"), "tools/call");
	assert.equal(header(byId(1), "mcp-name"), "list_models");
	assert.equal(header(byId(2), "mcp-method"), "resources/read");
	assert.equal(header(byId(2), "mcp-name"), "phaseo://models/openai/gpt-6");
	assert.equal(header(byId(3), "mcp-method"), "tools/list");
	assert.equal(header(byId(3), "mcp-name"), null, "only tools/call, prompts/get and resources/read carry Mcp-Name");
	assert.ok(calls.every((call) => header(call, "mcp-session-id") === null));
	assert.ok(calls.every((call) => call.init.method === "POST"), "no session, so no DELETE on exit");
});

test("Mcp-Name uses the base64 sentinel for values that are not plain header-safe ASCII", () => {
	assert.equal(encodeMcpHeaderValue("get_weather"), "get_weather");
	assert.equal(encodeMcpHeaderValue("Hello, 世界"), "=?base64?SGVsbG8sIOS4lueVjA==?=");
	assert.equal(encodeMcpHeaderValue(" padded "), "=?base64?IHBhZGRlZCA=?=");
	assert.equal(encodeMcpHeaderValue("line1\nline2"), "=?base64?bGluZTEKbGluZTI=?=");
	assert.equal(encodeMcpHeaderValue("=?base64?literal?="), "=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=");
	assert.deepEqual(
		modernRequestHeaders({ method: "prompts/get", params: { name: "résumé" } }, "2026-07-28"),
		{ "mcp-protocol-version": "2026-07-28", "mcp-method": "prompts/get", "mcp-name": "=?base64?csOpc3Vtw6k=?=" },
	);
	assert.equal(modernProtocolVersion({ method: "initialize", params: {} }), null);
	assert.equal(modernProtocolVersion([{ method: "tools/list", params: { _meta: MODERN_META } }]), null, "batches are legacy");
});

test("a modern request is not held behind an initialize that never comes", async () => {
	let releaseInitialize!: () => void;
	const initializeGate = new Promise<void>((resolve) => { releaseInitialize = resolve; });
	const order: number[] = [];
	const { messages } = await bridge([
		JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
		JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: MODERN_META } }),
	], async (call) => {
		const body = JSON.parse(String(call.init.body));
		if (body.method === "initialize") await initializeGate;
		order.push(body.id);
		if (body.id === 2) releaseInitialize();
		return jsonResponse({ jsonrpc: "2.0", id: body.id, result: {} });
	});
	assert.deepEqual(order, [2, 1]);
	assert.equal(messages.length, 2);
});

test("relays the server's JSON-RPC error body on HTTP 400 instead of replacing it with -32603", async () => {
	const { messages } = await bridge([
		JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "x", _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } }),
		JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: MODERN_META } }),
	], (call) => {
		const body = JSON.parse(String(call.init.body));
		if (body.id === 4) {
			return jsonResponse({ jsonrpc: "2.0", id: 4, error: { code: -32022, message: "Unsupported protocol version", data: { supported: ["2026-07-28"] } } }, { status: 400 });
		}
		// An error body without an id still answers this request.
		return jsonResponse({ jsonrpc: "2.0", error: { code: -32020, message: "Header mismatch" } }, { status: 400 });
	});
	assert.deepEqual(messages.find((message) => message.id === 4), { jsonrpc: "2.0", id: 4, error: { code: -32022, message: "Unsupported protocol version", data: { supported: ["2026-07-28"] } } });
	assert.deepEqual(messages.find((message) => message.id === 5), { jsonrpc: "2.0", id: 5, error: { code: -32020, message: "Header mismatch" } });
});

test("a stdio cancel for a modern request closes its HTTP stream and sends no reply or cancel POST", async () => {
	const { calls, messages } = await bridge([
		JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "slow", _meta: MODERN_META } }),
		JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } }),
	], (call) => new Promise<Response>((_resolve, reject) => {
		call.init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
	}));
	assert.equal(calls.length, 1);
	assert.deepEqual(messages, []);
});

test("legacy JSON-RPC batches still go out as one legacy POST", async () => {
	const batch = [{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 2, method: "prompts/list" }];
	const { calls, messages } = await bridge([JSON.stringify(batch)], () => jsonResponse([
		{ jsonrpc: "2.0", id: 1, result: { tools: [] } },
		{ jsonrpc: "2.0", id: 2, result: { prompts: [] } },
	]));
	assert.equal(calls.length, 1);
	assert.equal(header(calls[0]!, "mcp-method"), null);
	assert.deepEqual(messages.map((message) => message.id), [1, 2]);
});

test("parses multi-line SSE data and skips non-JSON events", () => {
	assert.deepEqual(parseSseMessages(": ping\n\ndata: {\"a\":\ndata: 1}\n\ndata: not-json\n\n"), [{ a: 1 }]);
});
