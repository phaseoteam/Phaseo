import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findAgentMcpServers, parseJsonc, parseToml, prepareAgentMcpServers, type AgentMcpLookup } from "./agentMcpServers";
import { WorkspaceRuntime } from "./workspaceRuntime";
import { SecretVault } from "./secretVault";
import type { McpConnection } from "../shared/mcp";

let root: string, home: string, bin: string, project: string;
const executable = process.platform === "win32" ? "fixture-server.exe" : "fixture-server";
const write = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const lookup = (extra: Partial<AgentMcpLookup> = {}): AgentMcpLookup => ({ home, env: { PATH: bin, PATHEXT: ".COM;.EXE;.CMD", FIXTURE_TOKEN: "from-environment" }, platform: process.platform, projects: [{ id: "project-1", directory: project }], ...extra });
const snapshot = () => Object.fromEntries(readdirSync(home, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => { const file = path.join(entry.parentPath, entry.name); return [file, [readFileSync(file, "utf8"), statSync(file).mtimeMs]]; }));

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "phaseo-agent-mcp-")); home = path.join(root, "home"); bin = path.join(root, "bin"); project = path.join(root, "project");
	mkdirSync(home, { recursive: true }); mkdirSync(project, { recursive: true });
	mkdirSync(bin, { recursive: true }); writeFileSync(path.join(bin, executable), "", { mode: 0o755 });
	write(path.join(home, ".claude.json"), JSON.stringify({
		numStartups: 4,
		mcpServers: {
			docs: { type: "http", url: "https://docs.example.test/mcp", headers: { Authorization: "Bearer ${FIXTURE_TOKEN}" } },
			local: { command: "fixture-server", args: ["--stdio"], env: { API_KEY: "written-secret", TEAM: "${MISSING_VAR}" } },
			stream: { type: "sse", url: "https://sse.example.test/sse" },
		},
		projects: {
			[project]: { mcpServers: { "project-only": { command: "fixture-server", args: ["project"] } } },
			[path.join(root, "not-a-phaseo-project")]: { mcpServers: { elsewhere: { command: "fixture-server" } } },
		},
	}));
	write(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { checked: { command: "fixture-server", args: ["checked-in"] } } }));
	write(path.join(home, ".codex", "config.toml"), [
		"model = \"gpt\"",
		"# a comment",
		"[mcp_servers.local]",
		"command = \"fixture-server\"",
		"args = [\"--stdio\"] # same as Claude's",
		"",
		"[mcp_servers.\"remote tools\"]",
		"url = 'https://tools.example.test/mcp'",
		"bearer_token_env_var = \"FIXTURE_TOKEN\"",
		"tool_timeout_sec = 30",
		"",
		"[mcp_servers.missing]",
		"command = \"not-installed-anywhere\"",
		"cwd = \"/tmp\"",
		"enabled = false",
		"[mcp_servers.missing.env]",
		"A = \"b\"",
	].join("\n"));
	write(path.join(home, ".cursor", "mcp.json"), "{\n // Grok Build\n \"mcpServers\": { \"query\": { \"url\": \"https://q.example.test/mcp?key=1\" }, },\n}");
	write(path.join(home, ".gemini", "antigravity", "mcp_config.json"), JSON.stringify({ mcpServers: { anti: { serverUrl: "https://anti.example.test/mcp", disabled: true } } }));
	write(path.join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ mcp: { oc: { type: "local", command: ["fixture-server", "oc"], environment: { KEY: "{env:FIXTURE_TOKEN}" } }, ocr: { type: "remote", url: "https://oc.example.test/mcp", headers: { "X-Key": "plain" } } } }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("agent config parsing", () => {
	it("reads the TOML Codex writes", () => {
		expect(parseToml("a = 1\n[b.\"c d\"]\nx = \"y\\n\"\nlist = [\n 'p', # note\n \"q\",\n]\ninline = { k = true, n = [1, 2] }\n[b.\"c d\".env]\nZ = '''multi\nline'''\n[[arr]]\nv = 1"))
			.toEqual({ a: 1, b: { "c d": { x: "y\n", list: ["p", "q"], inline: { k: true, n: [1, 2] }, env: { Z: "multi\nline" } } }, arr: [{ v: 1 }] });
		expect(() => parseToml("[broken")).toThrow();
	});
	it("reads JSON with comments and trailing commas", () => {
		expect(parseJsonc("{ // c\n \"a\": \"http://x/*y*/\", /* b */ \"b\": [1,],\n}")).toEqual({ a: "http://x/*y*/", b: [1] });
	});
	it("leaves commas and brackets inside strings alone while dropping real trailing commas", () => {
		expect(parseJsonc("{\"token\":\"abc,}def\"}")).toEqual({ token: "abc,}def" });
		expect(parseJsonc(String.raw`{"a": "x, ]", "b": "q\",}\\", "c": ["1,]", /* , */ ], }`)).toEqual({ a: "x, ]", b: "q\",}\\", c: ["1,]"] });
		expect(parseJsonc("[1, 2 // last\n, ]")).toEqual([1, 2]);
		expect(parseJsonc("{\"a\": [1, {\"b\": 2,},],\n}")).toEqual({ a: [1, { b: 2 }] });
	});
});

describe("servers found in agents' configs", () => {
	it("maps every agent's servers and never changes their files", async () => {
		const before = snapshot();
		const found = await findAgentMcpServers(lookup());
		expect(snapshot()).toEqual(before);
		const byName = (name: string) => found.filter(server => server.name === name);
		expect(byName("docs")[0]).toMatchObject({ agent: "claude", file: path.join("~", ".claude.json"), transport: "http", url: "https://docs.example.test/mcp", headers: { Authorization: "Bearer from-environment" } });
		expect(byName("local").map(server => server.agent)).toEqual(["claude", "codex"]);
		expect(byName("local")[0]).toMatchObject({ transport: "stdio", command: "fixture-server", executable: path.join(bin, executable), args: ["--stdio"], env: { API_KEY: "written-secret" }, missing: ["TEAM"] });
		expect(byName("stream")[0]).toMatchObject({ problem: expect.stringContaining("SSE") });
		expect(byName("project-only")[0]).toMatchObject({ projectId: "project-1", project });
		expect(byName("elsewhere")).toEqual([]);
		expect(byName("checked")[0]).toMatchObject({ agent: "claude", projectId: "project-1", file: path.join(project, ".mcp.json") });
		expect(byName("remote tools")[0]).toMatchObject({ agent: "codex", headers: { Authorization: "Bearer from-environment" }, leftOut: ["tool_timeout_sec"] });
		expect(byName("missing")[0]).toMatchObject({ disabled: true, leftOut: ["cwd"], problem: expect.stringContaining("not-installed-anywhere") });
		expect(byName("query")[0]).toMatchObject({ agent: "cursor", problem: expect.stringContaining("query") });
		expect(byName("anti")[0]).toMatchObject({ agent: "antigravity", url: "https://anti.example.test/mcp", disabled: true });
		expect(byName("oc")[0]).toMatchObject({ agent: "opencode", args: ["oc"], env: { KEY: "from-environment" } });
		expect(byName("ocr")[0]).toMatchObject({ agent: "opencode", headers: { "X-Key": "plain" } });
	});
	it("never expands a variable in an argument, and won't add a server whose argument holds one", async () => {
		write(path.join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { keyed: { command: "fixture-server", args: ["--api-key", "${FIXTURE_TOKEN}"] } } }));
		const found = (await findAgentMcpServers(lookup())).find(server => server.name === "keyed")!;
		expect(found).toMatchObject({ args: ["--api-key", "${FIXTURE_TOKEN}"], problem: "An argument holds a key. Add this server by hand and pass the key as an environment variable." });
		const server = (await prepareAgentMcpServers(lookup(), [])).find(entry => entry.server.name === "keyed")!.server;
		expect(server.target).toBe("fixture-server --api-key ${FIXTURE_TOKEN}");
		expect(JSON.stringify(server)).not.toContain("from-environment");
	});
	it("follows CODEX_HOME and CLAUDE_CONFIG_DIR, and skips files that are missing or broken", async () => {
		write(path.join(root, "codex-home", "config.toml"), "[mcp_servers.moved]\nurl = \"https://moved.example.test/mcp\"");
		write(path.join(root, "claude-home", ".claude.json"), "{ not json");
		const found = await findAgentMcpServers(lookup({ env: { PATH: bin, CODEX_HOME: path.join(root, "codex-home"), CLAUDE_CONFIG_DIR: path.join(root, "claude-home") } }));
		expect(found.filter(server => server.agent === "codex").map(server => server.name)).toEqual(["moved"]);
		expect(found.filter(server => server.agent === "claude").map(server => server.name)).toEqual(["checked"]);
	});
	it("lists each server once with every source, names secrets without their values, and marks added ones", async () => {
		const existing: McpConnection = { id: "00000000-0000-4000-8000-000000000009", name: "Docs", enabled: true, transport: "http", url: "https://docs.example.test/mcp" };
		const servers = (await prepareAgentMcpServers(lookup(), [existing])).map(entry => entry.server);
		expect(JSON.stringify(servers)).not.toMatch(/written-secret|from-environment|plain"/);
		const local = servers.find(server => server.name === "local")!;
		expect(local).toMatchObject({ transport: "stdio", target: "fixture-server --stdio", secrets: ["API_KEY"], missing: ["TEAM"], added: false });
		expect(local.sources).toEqual([{ agent: "claude", file: path.join("~", ".claude.json") }, { agent: "codex", file: path.join("~", ".codex", "config.toml") }]);
		expect(servers.find(server => server.name === "docs")).toMatchObject({ added: true, secrets: ["Authorization"] });
		expect(servers.filter(server => server.name === "local")).toHaveLength(1);
		expect(new Set(servers.map(server => server.key)).size).toBe(servers.length);
	});
});

describe("adding a found server", () => {
	const encryption = { available: () => true, encrypt: (value: string) => Buffer.from(value).reverse(), decrypt: (value: Buffer) => Buffer.from(value).reverse().toString() };
	it("saves it with its values in the vault, only on request", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-agent-mcp-runtime-")), runtime = new WorkspaceRuntime(directory, undefined, new SecretVault(path.join(directory, "credentials"), encryption));
		try {
			runtime.agentMcpLookup = { home, env: lookup().env };
			const listed = await runtime.agentMcpServers();
			expect(runtime.store.getMcpConnections()).toEqual([]);
			const local = listed.find(server => server.name === "local")!;
			const overview = await runtime.mcp({ type: "import", key: local.key });
			const saved = overview.mcpConnections.find(connection => connection.name === "local")!;
			// TEAM points at a variable this computer lacks, so the server comes in turned off until it is entered.
			expect(saved).toMatchObject({ transport: "stdio", executable: path.join(bin, executable), arguments: ["--stdio"], secretEnvironment: ["API_KEY"], enabled: false });
			expect(readFileSync(path.join(directory, "workspace.sqlite")).toString("latin1")).not.toContain("written-secret");
			await runtime.mcp({ type: "save", connection: { ...saved, enabled: true } });
			expect((await runtime.resolvedMcpConnections())[0]).toMatchObject({ environment: { API_KEY: "written-secret" } });
			expect((await runtime.agentMcpServers()).find(server => server.name === "local")).toMatchObject({ added: true });
			await expect(runtime.mcp({ type: "import", key: local.key })).rejects.toThrow("already");
			const stream = listed.find(server => server.name === "stream")!;
			await expect(runtime.mcp({ type: "import", key: stream.key })).rejects.toThrow("SSE");
			write(path.join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { keyed: { command: "fixture-server", args: ["--api-key", "${FIXTURE_TOKEN}"] } } }));
			const keyed = (await runtime.agentMcpServers()).find(server => server.name === "keyed")!;
			expect(JSON.stringify(keyed)).not.toContain("from-environment");
			await expect(runtime.mcp({ type: "import", key: keyed.key })).rejects.toThrow("An argument holds a key. Add this server by hand and pass the key as an environment variable.");
			expect(runtime.store.getMcpConnections().map(connection => connection.name)).not.toContain("keyed");
			expect(readFileSync(path.join(directory, "workspace.sqlite")).toString("latin1")).not.toContain("from-environment");
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});
});

describe("environment values for local servers", () => {
	it("reach the harness that starts the server", async () => {
		const { codexMcpConfig } = await import("./codexMcp");
		const config = codexMcpConfig([{ id: "00000000-0000-4000-8000-000000000003", name: "Local", enabled: true, transport: "stdio", executable: process.execPath, arguments: [], secretEnvironment: ["API_KEY"], environment: { API_KEY: "value" } }], { mode: "code" });
		expect(Object.values(config)[0]).toMatchObject({ env: { ELECTRON_RUN_AS_NODE: "1", API_KEY: "value" } });
	});
});
