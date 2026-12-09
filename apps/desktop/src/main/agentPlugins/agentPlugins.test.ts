import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { expandPlaceholders, parseAgentPluginManifest, parseCompatibilityManifest, parseMcpConfig } from "./manifest";
import { loadPlugin, type CommandResolver } from "./loader";
import { parseMarketplace, pluginSource, githubRepository } from "./marketplaces";
import { AgentPluginService, pluginConnectionId, pluginConnections, type PluginConnection } from "./service";
import { PhaseoSkills } from "../phaseoSkills";
import { fetchEntryDetails } from "./marketplaceDetails";
import { mergeMarketplaces, pluginIdentity, type MarketplacePlugin } from "../../shared/agentPlugins";

const schema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", mcpSchema = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const folders: string[] = [];
const temporary = () => { const folder = mkdtempSync(path.join(tmpdir(), "phaseo-plugins-")); folders.push(folder); return folder; };
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
const write = (root: string, file: string, content: unknown) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), typeof content === "string" ? content : JSON.stringify(content)); };
const skill = (name: string, description = `Use ${name}.`) => `---\nname: ${name}\ndescription: ${description}\n---\nDo the ${name} thing.\n`;
/** Pretends `npx` is installed, so tests don't depend on this computer's PATH. */
const resolver: CommandResolver = async command => { if (command === "missing-tool") throw new Error("`missing-tool` is not installed or not on PATH."); return { executable: `/usr/bin/${command}`, prefix: [] }; };

describe("Agent Plugins manifest (spec 1.0.0 §5)", () => {
	it("accepts the minimal manifest and fixes skills and MCP to their locations", () => {
		const parsed = parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "hello-plugin" }));
		expect(parsed).toMatchObject({ value: { format: "agent-plugins", specVersion: "1.0.0", name: "hello-plugin", displayName: "hello-plugin", skillPaths: ["./skills"], mcpPaths: ["./mcp.json"] }, warnings: [] });
	});
	it("reports and ignores unknown fields but rejects other violations", () => {
		const unknown = parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "a", skills: "./elsewhere" }));
		expect("value" in unknown && unknown.value.skillPaths).toEqual(["./skills"]);
		expect(unknown.warnings).toEqual(["Ignored unknown manifest field `skills`."]);
		expect(parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "My-Plugin" }))).toHaveProperty("error");
		expect(parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "has--double" }))).toHaveProperty("error");
		expect(parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "a", author: { name: "x", phone: "1" } }))).toHaveProperty("error");
		expect(parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "a", keywords: [1] }))).toHaveProperty("error");
	});
	it("rejects unsupported spec versions without fetching anything", () => {
		expect(parseAgentPluginManifest(JSON.stringify({ $schema: "https://agent-plugins.org/schemas/9.0.0/plugin.schema.json", name: "a" }))).toEqual({ error: "Agent Plugins version 9.0.0 is not supported yet.", warnings: [] });
	});
	it("keeps a non-object extensions field non-fatal and reads Phaseo's namespace", () => {
		expect(parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "a", extensions: [] })).warnings).toEqual(["Ignored `extensions`, which must be an object."]);
		const parsed = parseAgentPluginManifest(JSON.stringify({ $schema: schema, name: "a", extensions: { "app.phaseo": { displayName: "Alpha" }, "com.other": { anything: [1] } } }));
		expect("value" in parsed && parsed.value.displayName).toBe("Alpha");
	});
	it("reads vendor manifests for compatibility and names what it can't run", () => {
		const parsed = parseCompatibilityManifest(JSON.stringify({ name: "Cloud Flare", skills: "./skills/", mcpServers: "./.mcp.json", commands: "./commands", interface: { displayName: "Cloudflare" } }), "codex");
		expect(parsed).toMatchObject({ value: { format: "codex", name: "cloud-flare", displayName: "Cloudflare", skillPaths: ["./skills/"], mcpPaths: ["./.mcp.json"], declared: ["commands"] } });
	});
});

describe("MCP configuration (§7.2)", () => {
	const manifest = { format: "agent-plugins" as const, specVersion: "1.0.0" };
	it("parses the closed stdio and Streamable HTTP variants and skips bad entries only", () => {
		const parsed = parseMcpConfig(JSON.stringify({ $schema: mcpSchema, mcpServers: {
			local: { type: "stdio", command: "./bin/server", args: ["--data", "${PLUGIN_DATA}/x"], env: { CONFIG: "${PLUGIN_ROOT}/c.json" } },
			remote: { type: "streamable-http", url: "https://deploy.example.com/mcp", headers: { "X-Tenant": "public" } },
			legacy: { type: "sse", url: "https://legacy.example.com/sse" },
			extra: { type: "stdio", command: "x", shell: true },
			reserved: { type: "stdio", command: "x", env: { PLUGIN_ROOT: "/elsewhere" } },
			insecure: { type: "streamable-http", url: "http://example.com/mcp" },
		} }), manifest);
		expect("value" in parsed && parsed.value.map(server => server.name)).toEqual(["local", "remote"]);
		expect(parsed.warnings).toHaveLength(4);
	});
	it("disables MCP when the file targets another spec version (§10.1)", () => {
		expect(parseMcpConfig(JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json", mcpServers: {} }), manifest)).toHaveProperty("error");
	});
	it("allows HTTP only on loopback", () => {
		const parsed = parseMcpConfig(JSON.stringify({ $schema: mcpSchema, mcpServers: { a: { type: "streamable-http", url: "http://127.0.0.1:8080/mcp" } } }), manifest);
		expect("value" in parsed && parsed.value).toHaveLength(1);
	});
	it("reads vendor .mcp.json files, where a command means stdio", () => {
		const parsed = parseMcpConfig(JSON.stringify({ mcpServers: { docs: { command: "npx", args: ["-y", "docs-mcp"] }, api: { type: "http", url: "https://mcp.example.com/mcp", note: "OAuth" }, off: { command: "x", disabled: true } } }), { format: "claude" });
		expect("value" in parsed && parsed.value.map(server => [server.name, server.transport])).toEqual([["docs", "stdio"], ["api", "http"]]);
	});
	it("expands placeholders once, without recursion or other variables (§9.2)", () => {
		expect(expandPlaceholders("${PLUGIN_ROOT}/a:${PLUGIN_DATA}:${HOME}:${PLUGIN_ROOT}", { root: "/r/${PLUGIN_DATA}", data: "/d" }, false)).toBe("/r/${PLUGIN_DATA}/a:/d:${HOME}:/r/${PLUGIN_DATA}");
		expect(expandPlaceholders("${CLAUDE_PLUGIN_ROOT}/x", { root: "/r", data: "/d" }, false)).toBe("${CLAUDE_PLUGIN_ROOT}/x");
		expect(expandPlaceholders("${CLAUDE_PLUGIN_ROOT}/x", { root: "/r", data: "/d" }, true)).toBe("/r/x");
	});
});

describe("loading plugins from disk", () => {
	it("discovers immediate skill folders and resolves servers inside the plugin (§4.1, §7.1, §9.1)", async () => {
		const root = temporary(), plugin = path.join(root, "plugin"), data = path.join(root, "data");
		write(plugin, "plugin.json", { $schema: schema, name: "reports", version: "1.2.0" });
		write(plugin, "skills/summarize/SKILL.md", skill("summarize"));
		write(plugin, "skills/nested/deeper/SKILL.md", skill("deeper"));
		write(plugin, "skills/wrong/SKILL.md", skill("not-wrong"));
		write(plugin, "bin/server", "#!/bin/sh\n");
		write(plugin, "mcp.json", { $schema: mcpSchema, mcpServers: { local: { type: "stdio", command: "./bin/server", args: ["${PLUGIN_DATA}/cache"], cwd: "${PLUGIN_DATA}" }, tool: { type: "stdio", command: "npx", args: ["-y", "x"] }, gone: { type: "stdio", command: "missing-tool" }, escape: { type: "stdio", command: "../outside" } } });
		const loaded = await loadPlugin(plugin, data, resolver);
		expect(loaded.skills.map(value => value.name)).toEqual(["summarize"]);
		expect(loaded.warnings.join("\n")).toContain("Skipped skill `wrong`");
		const [local, tool] = loaded.servers;
		expect(loaded.servers.map(server => server.name)).toEqual(["local", "tool"]);
		expect(local).toMatchObject({ transport: "stdio", executable: path.join(loaded.root, "bin", "server"), arguments: [`${data}/cache`], cwd: data, env: { PLUGIN_ROOT: loaded.root, PLUGIN_DATA: data } });
		expect(tool).toMatchObject({ executable: "/usr/bin/npx", arguments: ["-y", "x"], cwd: loaded.root });
		expect(loaded.warnings.join("\n")).toMatch(/missing-tool[\s\S]*escape/);
	});
	it("rejects a plugin without a manifest and reads vendor manifests when the root has none", async () => {
		const root = temporary();
		await expect(loadPlugin(root, path.join(root, "data"), resolver)).rejects.toThrow("no plugin.json");
		write(root, ".claude-plugin/plugin.json", { name: "helper" });
		write(root, "skills/explain/SKILL.md", skill("explain"));
		write(root, "commands/go.md", "Go");
		write(root, ".mcp.json", { mcpServers: { docs: { command: "${CLAUDE_PLUGIN_ROOT}/run.sh" } } });
		write(root, "run.sh", "#!/bin/sh\n");
		const loaded = await loadPlugin(root, path.join(root, "data"), resolver);
		expect(loaded.manifest.format).toBe("claude");
		expect(loaded.skills.map(value => value.name)).toEqual(["explain"]);
		expect(loaded.servers[0]).toMatchObject({ name: "docs", executable: path.join(loaded.root, "run.sh") });
		expect(loaded.unsupported).toEqual(["Commands"]);
	});
	it("rejects skills that link outside the plugin", async () => {
		const root = temporary(), plugin = path.join(root, "plugin"), outside = path.join(root, "outside");
		write(plugin, "plugin.json", { $schema: schema, name: "linked" });
		write(outside, "SKILL.md", skill("secret"));
		mkdirSync(path.join(plugin, "skills"), { recursive: true });
		try { symlinkSync(outside, path.join(plugin, "skills", "secret"), "junction"); } catch { return; }
		const loaded = await loadPlugin(plugin, path.join(root, "data"), resolver);
		expect(loaded.skills).toEqual([]);
		expect(loaded.warnings.join("\n")).toContain("resolves outside the plugin");
	});
});

describe("marketplaces", () => {
	const cursor = { id: "cursor", name: "Cursor", repository: "cursor/plugins" };
	it("normalises the source forms the public catalogues use", () => {
		expect(pluginSource("third_party/gmail", cursor)).toEqual({ kind: "git", url: "https://github.com/cursor/plugins.git", path: "third_party/gmail" });
		expect(pluginSource({ source: "git-subdir", url: "https://github.com/qodo-ai/qodo-skills.git", path: "codex-packages/qodo", sha: "812ee67f1fd3d76fb45ff8df40afaa0448602ba8" }, cursor)).toEqual({ kind: "git", url: "https://github.com/qodo-ai/qodo-skills.git", path: "codex-packages/qodo", sha: "812ee67f1fd3d76fb45ff8df40afaa0448602ba8" });
		expect(pluginSource({ source: "github", repo: "owner/repo", ref: "v1" }, cursor)).toEqual({ kind: "git", url: "https://github.com/owner/repo.git", ref: "v1" });
		expect(pluginSource("../escape", cursor)).toHaveProperty("unsupported");
		expect(pluginSource({ source: "command", command: "xcrun" }, cursor)).toHaveProperty("unsupported");
		expect(pluginSource({ source: "url", url: "http://insecure.example/repo.git" }, cursor)).toHaveProperty("unsupported");
	});
	it("leaves out entries other clients own or that are unavailable", () => {
		const entries = parseMarketplace({ plugins: [
			{ name: "gmail", source: "third_party/gmail", description: "Search, read, draft, and manage email." },
			{ name: "x-money", source: "third_party/x", minClientVersions: { cursor: "never", grokbot: "1.0.0" } },
			{ name: "hidden", source: "./hidden", policy: { installation: "NOT_AVAILABLE" } },
			{ name: "npm-only", source: { source: "npm", package: "x" } },
		] }, cursor);
		expect(entries.map(entry => [entry.name, entry.unsupported ?? null])).toEqual([["gmail", null], ["npm-only", "npm packages can't be installed here yet."]]);
		expect(entries[0]).toMatchObject({ displayName: "gmail", source: "https://github.com/cursor/plugins/third_party/gmail" });
	});
	it("accepts owner/repo and GitHub URLs only", () => {
		expect(githubRepository("https://github.com/cursor/plugins.git")).toBe("cursor/plugins");
		expect(() => githubRepository("https://gitlab.com/a/b")).toThrow();
		expect(() => githubRepository("a/..")).toThrow();
	});
});

describe("plugin service", () => {
	const sink = () => { const saved = new Map<string, PluginConnection[]>(); return { saved, mcp: { syncPluginConnections: async (key: string, connections: PluginConnection[]) => { saved.set(key, connections); } } }; };
	it("registers bundled plugins off, and turning one on saves its servers and offers its skills", async () => {
		const root = temporary(), bundled = path.join(root, "bundled"), { saved, mcp } = sink();
		write(path.join(bundled, "phaseo"), "plugin.json", { $schema: schema, name: "phaseo", extensions: { "app.phaseo": { displayName: "Phaseo", mcp: { phaseo: { oauth: { scope: "models:read" } } } } } });
		write(path.join(bundled, "phaseo"), "mcp.json", { $schema: mcpSchema, mcpServers: { phaseo: { type: "streamable-http", url: "https://mcp.phaseo.app/mcp" } } });
		write(path.join(bundled, "phaseo"), "skills/phaseo-models/SKILL.md", skill("phaseo-models"));
		const service = new AgentPluginService({ root: path.join(root, "data"), bundledRoot: bundled, mcp, resolveCommand: resolver });
		await service.start();
		expect(service.overview().plugins).toMatchObject([{ key: "phaseo@phaseo", displayName: "Phaseo", enabled: false, origin: { kind: "bundled" } }]);
		expect(saved.get("phaseo@phaseo")).toEqual([]);
		expect(service.skillSources()).toEqual([]);
		await service.command({ type: "set-enabled", key: "phaseo@phaseo", enabled: true });
		expect(saved.get("phaseo@phaseo")?.[0].connection).toMatchObject({ enabled: true, transport: "http", url: "https://mcp.phaseo.app/mcp", plugin: { key: "phaseo@phaseo", server: "phaseo" }, oauth: { scope: "models:read" } });
		const skills = new PhaseoSkills(path.join(root, "workspace"), undefined, () => service.skillSources());
		const catalog = await skills.catalog();
		expect(catalog.actions).toMatchObject([{ id: "plugin:phaseo@phaseo/phaseo-models", name: "phaseo-models", description: "Use phaseo-models. (Phaseo)" }]);
		expect((await skills.read("plugin:phaseo@phaseo/phaseo-models")).content).toBe("Do the phaseo-models thing.");
		await expect(service.command({ type: "uninstall", key: "phaseo@phaseo" })).rejects.toThrow("can be turned off but not removed");
	});
	it("installs a local folder as a copy and refuses one with nothing to run", async () => {
		const root = temporary(), { saved, mcp } = sink(), source = path.join(root, "source"), empty = path.join(root, "empty");
		write(source, "plugin.json", { $schema: schema, name: "notes", version: "0.1.0" });
		write(source, "skills/jot/SKILL.md", skill("jot"));
		write(empty, ".codex-plugin/plugin.json", { name: "connector", apps: "./.app.json" });
		write(empty, ".app.json", { apps: {} });
		const service = new AgentPluginService({ root: path.join(root, "data"), mcp, resolveCommand: resolver });
		await service.start();
		await service.command({ type: "install-local", path: source });
		const [installed] = service.overview().plugins;
		expect(installed).toMatchObject({ key: "notes@local", version: "0.1.0", enabled: true, skills: [{ name: "jot" }] });
		expect(service.skillSources()[0].skills[0].directory.startsWith(path.join(root, "data", "installed", "local", "notes", "0.1.0"))).toBe(true);
		await expect(service.command({ type: "install-local", path: empty })).rejects.toThrow("chatgpt apps");
		await service.command({ type: "uninstall", key: "notes@local" });
		expect(service.overview().plugins).toEqual([]);
		expect(saved.get("notes@local")).toEqual([]);
	});
	it("installs from a marketplace through Git and keeps connection IDs stable", async () => {
		const root = temporary(), { saved, mcp } = sink();
		const catalogue = { plugins: [{ name: "docs", source: "plugins/docs", description: "Docs search" }] };
		const fetcher = (async (url: string) => url.endsWith(".cursor-plugin/marketplace.json") ? new Response(JSON.stringify(catalogue)) : new Response("", { status: 404 })) as typeof fetch;
		const git = async (args: string[], cwd: string) => {
			if (args[0] !== "clone") return;
			const repo = path.join(cwd, args.at(-1)!);
			write(path.join(repo, "plugins/docs"), ".cursor-plugin/plugin.json", { name: "docs" });
			write(path.join(repo, "plugins/docs"), "mcp.json", { mcpServers: { docs: { type: "http", url: "https://docs.example.com/mcp" } } });
		};
		const service = new AgentPluginService({ root: path.join(root, "data"), mcp, fetcher, git, resolveCommand: resolver });
		await service.start();
		await service.refreshMarketplaces(true);
		expect(service.overview().marketplaces.find(value => value.id === "cursor")?.plugins).toMatchObject([{ name: "docs", description: "Docs search" }]);
		await service.command({ type: "install", marketplace: "cursor", plugin: "docs" });
		expect(service.overview().plugins).toMatchObject([{ key: "docs@cursor", format: "cursor", origin: { kind: "marketplace", marketplace: "cursor" } }]);
		expect(saved.get("docs@cursor")?.[0].connection.id).toBe(pluginConnectionId("docs@cursor", "docs"));
		expect(pluginConnectionId("docs@cursor", "docs")).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
	});
	it("marks Google-style servers as needing a sign-in and uses Phaseo's registered client", async () => {
		const root = temporary(); write(root, "plugin.json", { $schema: schema, name: "gmail", extensions: { "app.phaseo": { mcp: { gmail: { signIn: "required", oauth: { client: "google", scope: "https://www.googleapis.com/auth/gmail.readonly" } } } } } });
		write(root, "mcp.json", { $schema: mcpSchema, mcpServers: { gmail: { type: "streamable-http", url: "https://gmailmcp.googleapis.com/mcp/v1" } } });
		const loaded = await loadPlugin(root, path.join(root, ".data"), resolver);
		expect(pluginConnections("gmail@phaseo", loaded, true, { google: { clientId: "id.apps.googleusercontent.com", clientSecret: "s" } })[0]).toMatchObject({ connection: { oauth: { clientId: "id.apps.googleusercontent.com", clientSecret: true, scope: "https://www.googleapis.com/auth/gmail.readonly", status: "needs-sign-in" } }, clientSecret: "s" });
		expect(pluginConnections("gmail@phaseo", loaded, true)[0].connection).toMatchObject({ oauth: { status: "needs-sign-in", required: true, scope: "https://www.googleapis.com/auth/gmail.readonly" } });
	});
	it("treats any plugin's Google Workspace server the same way, with Codex's scopes", async () => {
		const root = temporary(); write(root, ".cursor-plugin/plugin.json", { name: "gmail", mcpServers: "./mcp.json" });
		write(root, "mcp.json", { mcpServers: { gmail: { type: "http", url: "https://gmailmcp.googleapis.com/mcp/v1", scopes: ["https://www.googleapis.com/auth/gmail.readonly"] } } });
		const loaded = await loadPlugin(root, path.join(root, ".data"), resolver);
		expect(pluginConnections("gmail@cursor", loaded, true, { google: { clientId: "1234567-abc.apps.googleusercontent.com" } })[0].connection).toMatchObject({ oauth: { clientId: "1234567-abc.apps.googleusercontent.com", scope: "https://www.googleapis.com/auth/gmail.readonly", status: "needs-sign-in", required: true } });
	});
	it("keeps the person's own Google client in the vault and gives it to Google servers", async () => {
		const root = temporary(), bundled = path.join(root, "bundled"), { saved, mcp } = sink(), vault = new Map<string, string>();
		write(path.join(bundled, "gmail"), "plugin.json", { $schema: schema, name: "gmail", extensions: { "app.phaseo": { mcp: { gmail: { signIn: "required", oauth: { client: "google" } } } } } });
		write(path.join(bundled, "gmail"), "mcp.json", { $schema: mcpSchema, mcpServers: { gmail: { type: "streamable-http", url: "https://gmailmcp.googleapis.com/mcp/v1" } } });
		const secrets = { get: async (id: string) => vault.get(id), set: (id: string, value: string) => { vault.set(id, value); }, remove: (id: string) => { vault.delete(id); } };
		const service = new AgentPluginService({ root: path.join(root, "data"), bundledRoot: bundled, mcp, secrets, resolveCommand: resolver });
		await service.start(); await service.command({ type: "set-enabled", key: "gmail@phaseo", enabled: true });
		expect(service.overview().googleClient).toBe("none");
		expect(saved.get("gmail@phaseo")?.[0].connection).not.toHaveProperty("oauth.clientId");
		await service.command({ type: "set-google-client", clientId: "1234567-abcdefghij.apps.googleusercontent.com", clientSecret: "GOCSPX-x" });
		expect(service.overview().googleClient).toBe("yours");
		expect(saved.get("gmail@phaseo")?.[0]).toMatchObject({ connection: { oauth: { clientId: "1234567-abcdefghij.apps.googleusercontent.com", clientSecret: true } }, clientSecret: "GOCSPX-x" });
		// A restart reads it back from the vault.
		const again = new AgentPluginService({ root: path.join(root, "data"), bundledRoot: bundled, mcp, secrets, resolveCommand: resolver });
		await again.start();
		expect(again.overview().googleClient).toBe("yours");
		await again.command({ type: "clear-google-client" });
		expect(vault.size).toBe(0);
	});
});

describe("logos, authors and the merged catalogue", () => {
	it("reads logos and developer names from other apps' manifests", () => {
		const codex = parseCompatibilityManifest(JSON.stringify({ name: "gmail", interface: { displayName: "Gmail", developerName: "OpenAI", logo: "./assets/gmail.png", composerIcon: "./assets/small.svg" } }), "codex");
		expect(codex).toMatchObject({ value: { author: "OpenAI", logo: "./assets/gmail.png" } });
		const cursor = parseCompatibilityManifest(JSON.stringify({ name: "linear", author: { name: "Linear" }, logo: "assets/avatar.png" }), "cursor");
		expect(cursor).toMatchObject({ value: { author: "Linear", logo: "assets/avatar.png" } });
	});
	it("finds an installed plugin's icon inside the plugin only", async () => {
		const portable = temporary(), vendor = temporary(), escaping = temporary();
		write(portable, "plugin.json", { $schema: schema, name: "notes" }); write(portable, "skills/jot/SKILL.md", skill("jot"));
		write(portable, "assets/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"); write(portable, "assets/Icon.png", "x");
		expect((await loadPlugin(portable, temporary(), resolver)).icon).toEqual({ file: path.join(await realpathOf(portable), "assets", "icon.svg") });
		write(vendor, ".codex-plugin/plugin.json", { name: "gmail", interface: { logo: "./assets/gmail.png" } }); write(vendor, "skills/jot/SKILL.md", skill("jot")); write(vendor, "assets/gmail.png", "png");
		expect((await loadPlugin(vendor, temporary(), resolver)).icon).toEqual({ file: path.join(await realpathOf(vendor), "assets", "gmail.png") });
		write(escaping, ".cursor-plugin/plugin.json", { name: "sneaky", logo: "../outside.png" }); write(escaping, "skills/jot/SKILL.md", skill("jot"));
		expect((await loadPlugin(escaping, temporary(), resolver)).icon).toBeUndefined();
	});
	it("looks up a marketplace entry's logo and author from its manifest on GitHub", async () => {
		const requested: string[] = [];
		const fetcher = (async (input: string | URL) => {
			const url = String(input); requested.push(url);
			if (url.endsWith("/third_party/gmail/.cursor-plugin/plugin.json")) return new Response(JSON.stringify({ name: "gmail", displayName: "Gmail", author: { name: "Google" }, logo: "assets/icon.svg" }));
			if (url.endsWith("/third_party/gmail/assets/icon.svg")) return new Response("<svg xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M0 0\"/></svg>");
			if (url.endsWith("/plugins/linear/.codex-plugin/plugin.json")) return new Response(JSON.stringify({ name: "linear", interface: { developerName: "Linear", logo: "./assets/logo.png" } }));
			return new Response("", { status: 404 });
		}) as typeof fetch;
		const cursor = { id: "cursor", name: "Cursor", repository: "cursor/plugins", manifest: ".cursor-plugin/marketplace.json" };
		const codex = { id: "openai-curated", name: "Codex", repository: "openai/plugins", manifest: ".agents/plugins/marketplace.json" };
		const [gmail] = parseMarketplace({ plugins: [{ name: "gmail", source: "third_party/gmail" }] }, cursor);
		const gmailDetails = await fetchEntryDetails(gmail, cursor, fetcher, new AbortController().signal);
		expect(gmailDetails).toMatchObject({ author: "Google", displayName: "Gmail" });
		expect(gmailDetails.logo).toMatch(/^data:image\/svg\+xml;base64,/);
		const [linear] = parseMarketplace({ plugins: [{ name: "linear", source: { source: "local", path: "./plugins/linear" } }] }, codex);
		expect(await fetchEntryDetails(linear, codex, fetcher, new AbortController().signal)).toEqual({ author: "Linear", logo: "https://raw.githubusercontent.com/openai/plugins/HEAD/plugins/linear/assets/logo.png" });
		// Another organisation's repository with no manifest logo: that organisation's GitHub picture.
		const [external] = parseMarketplace({ plugins: [{ name: "qodo", source: { source: "git-subdir", url: "https://github.com/qodo-ai/qodo-skills.git", path: "pkg", sha: "812ee67f1fd3d76fb45ff8df40afaa0448602ba8" } }] }, cursor);
		expect(await fetchEntryDetails(external, cursor, fetcher, new AbortController().signal)).toEqual({ logo: "https://github.com/qodo-ai.png?size=96" });
		expect(requested.some(url => url.startsWith("https://raw.githubusercontent.com/qodo-ai/qodo-skills/812ee67f1fd3d76fb45ff8df40afaa0448602ba8/pkg/"))).toBe(true);
	});
	it("lists a plugin once across marketplaces and knows when it's installed", () => {
		const entry = (name: string, extra: Partial<MarketplacePlugin> = {}): MarketplacePlugin => ({ name, displayName: name, source: "", ...extra });
		const merged = mergeMarketplaces([
			{ id: "cursor", name: "Cursor", url: "", plugins: [entry("posthog-mcp"), entry("gmail"), entry("zed")] },
			{ id: "openai-curated", name: "Codex", url: "", plugins: [entry("posthog", { displayName: "PostHog", logo: "https://example.com/p.png" }), entry("gmail", { displayName: "Gmail" })] },
			{ id: "claude-plugins-official", name: "Claude", url: "", plugins: [entry("posthog", { author: "PostHog" })] },
		], [{ key: "gmail@phaseo", name: "gmail", displayName: "Gmail", format: "agent-plugins", origin: { kind: "bundled" }, enabled: false, installedAt: "", skills: [], servers: [], unsupported: [], warnings: [] }]);
		expect(merged.map(plugin => [plugin.displayName, plugin.sources.map(source => source.marketplace).join("+"), plugin.installed?.key ?? null])).toEqual([
			["Gmail", "cursor+openai-curated", "gmail@phaseo"],
			["PostHog", "cursor+openai-curated+claude-plugins-official", null],
			["zed", "cursor", null],
		]);
		expect(merged[1]).toMatchObject({ author: "PostHog", logo: "https://example.com/p.png" });
		// A marketplace's own copy names the marketplace as author; the real maker from another catalogue wins, as does a real logo.
		const [github] = mergeMarketplaces([
			{ id: "cursor", name: "Cursor", owner: "Cursor", url: "", plugins: [entry("github", { displayName: "GitHub", author: "Cursor" })] },
			{ id: "openai-curated", name: "Codex", owner: "OpenAI", url: "", plugins: [entry("github", { author: "OpenAI, Inc.", logo: "https://github.com/github.png?size=96" })] },
			{ id: "claude-plugins-official", name: "Claude", owner: "Anthropic", url: "", plugins: [entry("github", { author: "GitHub", logo: "data:image/svg+xml;base64,PHN2Zy8+" })] },
		], []);
		expect(github).toMatchObject({ displayName: "GitHub", author: "GitHub", logo: "data:image/svg+xml;base64,PHN2Zy8+" });
		expect(pluginIdentity("Zoom-Plugin")).toBe(pluginIdentity("zoom"));
	});
	it("shows installed plugins' icons as data URLs", async () => {
		const root = temporary(), bundled = path.join(root, "bundled"), { mcp } = sink2();
		write(path.join(bundled, "gmail"), "plugin.json", { $schema: schema, name: "gmail" });
		write(path.join(bundled, "gmail"), "skills/triage/SKILL.md", skill("triage"));
		write(path.join(bundled, "gmail"), "assets/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
		const service = new AgentPluginService({ root: path.join(root, "data"), bundledRoot: bundled, mcp, resolveCommand: resolver });
		await service.start();
		expect(service.overview().plugins[0].logo).toBe(`data:image/svg+xml;base64,${Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"/>").toString("base64")}`);
	});
});
const sink2 = () => ({ mcp: { syncPluginConnections: async () => undefined } });
const realpathOf = (folder: string) => realpath(folder);
