import { createHash } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentMcpAgent, AgentMcpServer, AgentMcpSource } from "../shared/agentMcp";
import type { McpConnection } from "../shared/mcp";

/**
 * Reads the MCP servers other agents on this computer are set up with, from their own config files, so Settings → MCP
 * servers can offer to add them. Read-only: nothing here writes to those files. Values found in them (environment
 * variables, headers) stay in main; Settings sees their names only.
 */

export type AgentMcpLookup = { home: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform; projects: { id: string; directory: string }[] };

/** One server as one config file states it, with references to environment variables filled in (except in a local server's arguments, which keep them as written). */
export type FoundAgentMcpServer = {
	name: string; agent: AgentMcpAgent; file: string; project?: string; projectId?: string;
	leftOut: string[]; missing: string[]; disabled?: boolean; problem?: string;
} & ({ transport: "stdio"; command: string; args: string[]; executable?: string; env: Record<string, string> } | { transport: "http"; url: string; headers: Record<string, string> });

const maximumFileBytes = 32 * 1024 * 1024;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => typeof value === "string" ? value : undefined;
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** JSON that may hold comments and trailing commas, as several agents allow. */
export function parseJsonc(source: string): unknown {
	let output = "", index = 0;
	while (index < source.length) {
		const character = source[index]!;
		if (character === "\"") {
			const start = index++;
			while (index < source.length && source[index] !== "\"") index += source[index] === "\\" ? 2 : 1;
			output += source.slice(start, ++index);
		} else if (character === "/" && source[index + 1] === "/") { while (index < source.length && source[index] !== "\n") index++; }
		else if (character === "/" && source[index + 1] === "*") { const end = source.indexOf("*/", index + 2); index = end < 0 ? source.length : end + 2; }
		else {
			// Strings join the output whole, so a comma last before a closing bracket here is always a trailing one.
			if (character === "}" || character === "]") { const kept = output.trimEnd(); if (kept.endsWith(",")) output = kept.slice(0, -1) + output.slice(kept.length); }
			output += character; index++;
		}
	}
	return JSON.parse(output);
}

/** The TOML Codex's config.toml uses: tables, arrays of tables, dotted keys, strings, numbers, booleans, arrays and inline tables. */
export function parseToml(source: string): Record<string, unknown> {
	const root: Record<string, unknown> = {}; let current = root, index = 0;
	const fail = (reason: string): never => { throw new Error(`TOML: ${reason} at ${index}.`); };
	const blank = () => { while (source[index] === " " || source[index] === "\t") index++; };
	const lines = () => { for (;;) { blank(); if (source[index] === "#") while (index < source.length && source[index] !== "\n") index++; if (source[index] === "\n" || source[index] === "\r") index++; else return; } };
	const basic = () => {
		let value = ""; index++;
		for (;;) {
			const character = source[index++];
			if (character === undefined || character === "\n") fail("unterminated string");
			if (character === "\"") return value;
			if (character !== "\\") { value += character; continue; }
			const escape = source[index++]!;
			const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "\"": "\"", "\\": "\\" };
			if (simple[escape] !== undefined) value += simple[escape];
			else if (escape === "u" || escape === "U") { const length = escape === "u" ? 4 : 8; value += String.fromCodePoint(parseInt(source.slice(index, index + length), 16)); index += length; }
			else fail("bad escape");
		}
	};
	const literal = () => { const end = source.indexOf("'", index + 1); if (end < 0 || source.slice(index, end).includes("\n")) fail("unterminated string"); const value = source.slice(index + 1, end); index = end + 1; return value; };
	const multiline = (quote: string) => {
		index += 3; if (source[index] === "\r") index++; if (source[index] === "\n") index++;
		const end = source.indexOf(quote, index); if (end < 0) fail("unterminated string");
		let value = source.slice(index, end); index = end + 3;
		if (quote === "\"\"\"") value = value.replace(/\\\r?\n\s*/g, "").replace(/\\(["\\ntrbf])/g, (_, escape: string) => ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[escape] ?? escape);
		return value;
	};
	const keyPart = () => {
		blank();
		if (source[index] === "\"") return basic();
		if (source[index] === "'") return literal();
		const match = /^[A-Za-z0-9_-]+/.exec(source.slice(index)); if (!match) fail("expected a key");
		index += match![0].length; return match![0];
	};
	const keyPath = () => { const parts = [keyPart()]; for (;;) { blank(); if (source[index] !== ".") return parts; index++; parts.push(keyPart()); } };
	const table = (base: Record<string, unknown>, parts: string[]) => {
		let target = base;
		for (const part of parts) {
			const next = target[part];
			if (Array.isArray(next)) target = next[next.length - 1] as Record<string, unknown>;
			else if (isRecord(next)) target = next;
			else if (next === undefined) target = (target[part] = {}) as Record<string, unknown>;
			else fail("key already has a value");
		}
		return target;
	};
	const value = (): unknown => {
		blank();
		if (source.startsWith("\"\"\"", index)) return multiline("\"\"\"");
		if (source.startsWith("'''", index)) return multiline("'''");
		if (source[index] === "\"") return basic();
		if (source[index] === "'") return literal();
		if (source[index] === "[") {
			index++; const items: unknown[] = [];
			for (;;) { lines(); if (source[index] === "]") { index++; return items; } items.push(value()); lines(); if (source[index] === ",") index++; else if (source[index] !== "]") fail("expected , or ]"); }
		}
		if (source[index] === "{") {
			index++; const inline: Record<string, unknown> = {}; blank();
			if (source[index] === "}") { index++; return inline; }
			for (;;) { const parts = keyPath(); blank(); if (source[index++] !== "=") fail("expected ="); table(inline, parts.slice(0, -1))[parts.at(-1)!] = value(); blank(); const next = source[index++]; if (next === "}") return inline; if (next !== ",") fail("expected , or }"); }
		}
		const match = /^[^\s,\]}#]+/.exec(source.slice(index)); if (!match) fail("expected a value");
		index += match![0].length; const word = match![0];
		if (word === "true" || word === "false") return word === "true";
		const number = Number(word.replaceAll("_", ""));
		return Number.isNaN(number) ? word : number;
	};
	for (;;) {
		lines(); if (index >= source.length) return root;
		if (source.startsWith("[[", index)) {
			index += 2; const parts = keyPath(); blank(); if (!source.startsWith("]]", index)) fail("expected ]]"); index += 2;
			const parent = table(root, parts.slice(0, -1)), name = parts.at(-1)!, list = parent[name] ?? (parent[name] = []);
			if (!Array.isArray(list)) fail("key already has a value");
			(list as unknown[]).push(current = {});
		} else if (source[index] === "[") {
			index++; const parts = keyPath(); blank(); if (source[index++] !== "]") fail("expected ]");
			current = table(root, parts);
		} else {
			const parts = keyPath(); blank(); if (source[index++] !== "=") fail("expected =");
			table(current, parts.slice(0, -1))[parts.at(-1)!] = value();
		}
		blank(); if (source[index] === "#") while (index < source.length && source[index] !== "\n") index++;
		if (index < source.length && source[index] !== "\n" && source[index] !== "\r") fail("expected the end of the line");
	}
}

/** Fills in `${VAR}`, `${env:VAR}`, `${VAR:-default}` and OpenCode's `{env:VAR}` from the environment; names unset ones. */
const reference = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
/** Whether a value names an environment variable `expandReferences` would fill in. */
const hasReference = (value: string) => new RegExp(reference.source).test(value);
export function expandReferences(value: string, env: NodeJS.ProcessEnv, missing: string[]) {
	return value.replace(reference, (reference, name: string | undefined, fallback: string | undefined, openCode: string | undefined) => {
		const variable = (name ?? openCode)!, found = env[variable];
		if (found) return found;
		if (fallback !== undefined) return fallback;
		missing.push(variable); return reference;
	});
}

/** The executable a command names, as an absolute path: itself when absolute, else the first match on PATH (PATHEXT on Windows, .exe first). */
export function resolveExecutable(command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, usable = (file: string) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } }) {
	const paths = platform === "win32" ? path.win32 : path.posix;
	if (paths.isAbsolute(command)) return usable(command) ? command : undefined;
	if (/[\\/]/.test(command)) return undefined;
	const searchPath = (platform === "win32" ? env.Path ?? env.PATH : env.PATH) ?? "";
	const extensions = platform !== "win32" || /\.[A-Za-z0-9]+$/.test(command) ? [""] : [".exe", ".com", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";").filter(extension => extension && extension !== ".exe" && extension !== ".com")];
	for (const directory of searchPath.split(platform === "win32" ? ";" : ":").filter(value => paths.isAbsolute(value)))
		for (const extension of extensions) { const candidate = paths.join(directory, command + extension); if (usable(candidate)) return candidate; }
	return undefined;
}

type Entry = { name: string; leftOut: string[]; disabled?: boolean; unsupported?: string } & ({ transport: "stdio"; command: string; args: string[]; env: Record<string, string>; passThrough?: string[] } | { transport: "http"; url: string; headers: Record<string, string>; headerVariables?: Record<string, string> });
const stringRecord = (value: unknown) => isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};

// The `mcpServers` shape Claude Code, Grok Build and Antigravity share.
const jsonKeys = new Set(["type", "command", "args", "env", "url", "serverUrl", "httpUrl", "headers", "disabled", "enabled"]);
function jsonEntry(name: string, entry: unknown): Entry | undefined {
	if (!isRecord(entry)) return undefined;
	const leftOut = Object.keys(entry).filter(key => !jsonKeys.has(key)), disabled = entry.disabled === true || entry.enabled === false;
	const command = text(entry.command);
	if (command) return { name, leftOut, disabled, transport: "stdio", command, args: strings(entry.args), env: stringRecord(entry.env) };
	const url = text(entry.url) ?? text(entry.serverUrl) ?? text(entry.httpUrl);
	if (!url) return undefined;
	return { name, leftOut, disabled, transport: "http", url, headers: stringRecord(entry.headers), ...(entry.type === "sse" ? { unsupported: "Uses SSE, which Phaseo doesn't connect to. Add its streamable HTTP address by hand if it has one." } : {}) };
}
const jsonServers = (servers: unknown) => isRecord(servers) ? Object.entries(servers).flatMap(([name, entry]) => jsonEntry(name, entry) ?? []) : [];

const codexKeys = new Set(["command", "args", "env", "env_vars", "url", "bearer_token_env_var", "http_headers", "env_http_headers", "enabled"]);
function codexServers(file: Record<string, unknown>): Entry[] {
	if (!isRecord(file.mcp_servers)) return [];
	return Object.entries(file.mcp_servers).flatMap(([name, entry]): Entry[] => {
		if (!isRecord(entry)) return [];
		const leftOut = Object.keys(entry).filter(key => !codexKeys.has(key)), disabled = entry.enabled === false;
		const command = text(entry.command);
		if (command) return [{ name, leftOut, disabled, transport: "stdio", command, args: strings(entry.args), env: stringRecord(entry.env), passThrough: strings(entry.env_vars) }];
		const url = text(entry.url);
		if (!url) return [];
		const bearer = text(entry.bearer_token_env_var);
		return [{ name, leftOut, disabled, transport: "http", url, headers: stringRecord(entry.http_headers), headerVariables: { ...stringRecord(entry.env_http_headers), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) } }];
	});
}

const openCodeKeys = new Set(["type", "command", "environment", "url", "headers", "enabled"]);
function openCodeServers(file: unknown): Entry[] {
	if (!isRecord(file) || !isRecord(file.mcp)) return [];
	return Object.entries(file.mcp).flatMap(([name, entry]): Entry[] => {
		if (!isRecord(entry)) return [];
		const leftOut = Object.keys(entry).filter(key => !openCodeKeys.has(key)), disabled = entry.enabled === false;
		if (entry.type === "local") { const [command, ...args] = strings(entry.command); return command ? [{ name, leftOut, disabled, transport: "stdio", command, args, env: stringRecord(entry.environment) }] : []; }
		const url = text(entry.url);
		return entry.type === "remote" && url ? [{ name, leftOut, disabled, transport: "http", url, headers: stringRecord(entry.headers) }] : [];
	});
}

const sameFolder = (a: string, b: string, platform: NodeJS.Platform) => { const clean = (value: string) => path.resolve(value).replace(/[\\/]+$/, ""); return platform === "win32" || platform === "darwin" ? clean(a).toLowerCase() === clean(b).toLowerCase() : clean(a) === clean(b); };

async function readConfig(file: string) {
	try { if ((await stat(file)).size > maximumFileBytes) return undefined; return await readFile(file, "utf8"); }
	catch { return undefined; }
}

/** Every server the agents' config files name, file by file; a missing or unreadable file names none. Only Phaseo projects' servers are read. */
export async function findAgentMcpServers(lookup: AgentMcpLookup): Promise<FoundAgentMcpServer[]> {
	const { home, env, platform, projects } = lookup;
	const folder = (variable: string, fallback: string) => env[variable]?.trim() || path.join(home, fallback);
	const shown = (file: string) => { const relative = path.relative(home, file); return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? path.join("~", relative) : file; };
	const projectFor = (directory: string) => projects.find(project => sameFolder(project.directory, directory, platform));
	const files: { agent: AgentMcpAgent; file: string; read: (source: string) => { entry: Entry; project?: string }[] }[] = [
		{ agent: "claude", file: path.join(folder("CLAUDE_CONFIG_DIR", ""), ".claude.json"), read: source => {
			const file = parseJsonc(source); if (!isRecord(file)) return [];
			return [...jsonServers(file.mcpServers).map(entry => ({ entry })), ...(isRecord(file.projects) ? Object.entries(file.projects) : []).flatMap(([directory, project]) => projectFor(directory) && isRecord(project) ? jsonServers(project.mcpServers).map(entry => ({ entry, project: directory })) : [])];
		} },
		...[...new Map(projects.map(project => [path.resolve(project.directory).toLowerCase(), project])).values()].map(project => ({ agent: "claude" as const, file: path.join(project.directory, ".mcp.json"), read: (source: string) => { const file = parseJsonc(source); return isRecord(file) ? jsonServers(file.mcpServers).map(entry => ({ entry, project: project.directory })) : []; } })),
		{ agent: "codex", file: path.join(folder("CODEX_HOME", ".codex"), "config.toml"), read: source => codexServers(parseToml(source)).map(entry => ({ entry })) },
		{ agent: "cursor", file: path.join(folder("CURSOR_CONFIG_DIR", ".cursor"), "mcp.json"), read: source => { const file = parseJsonc(source); return isRecord(file) ? jsonServers(file.mcpServers).map(entry => ({ entry })) : []; } },
		{ agent: "antigravity", file: path.join(home, ".gemini", "antigravity", "mcp_config.json"), read: source => { const file = parseJsonc(source); return isRecord(file) ? jsonServers(file.mcpServers).map(entry => ({ entry })) : []; } },
		...["opencode.json", "opencode.jsonc"].map(name => ({ agent: "opencode" as const, file: path.join(folder("XDG_CONFIG_HOME", ".config"), "opencode", name), read: (source: string) => openCodeServers(parseJsonc(source)).map(entry => ({ entry })) })),
	];
	const found: FoundAgentMcpServer[] = [];
	for (const config of files) {
		const source = await readConfig(config.file); if (source === undefined) continue;
		let entries: { entry: Entry; project?: string }[];
		try { entries = config.read(source); } catch { continue; }
		for (const { entry, project } of entries) {
			const missing: string[] = [], targetMissing: string[] = [];
			const common = { name: entry.name, agent: config.agent, file: shown(config.file), leftOut: entry.leftOut, missing, ...(entry.disabled ? { disabled: true } : {}), ...(project ? { project, projectId: projectFor(project)?.id } : {}) };
			/** Values that hold a reference the environment can't fill are left for the person to enter. */
			const values = (record: Record<string, string>) => Object.fromEntries(Object.entries(record).flatMap(([name, value]) => { const unset: string[] = [], expanded = expandReferences(value, env, unset); if (unset.length) { missing.push(name); return []; } return expanded ? [[name, expanded]] : []; }));
			let problem = entry.unsupported;
			if (entry.transport === "stdio") {
				// Arguments are never expanded: a value filled in there would be saved in plain text and shown in Settings, and a
				// local server's arguments have no place in the vault.
				if (entry.args.some(hasReference)) problem ??= "An argument holds a key. Add this server by hand and pass the key as an environment variable.";
				const command = expandReferences(entry.command, env, targetMissing);
				const passed = Object.fromEntries((entry.passThrough ?? []).flatMap(name => env[name] ? [[name, env[name]!]] : []));
				const executable = targetMissing.length ? undefined : resolveExecutable(command, env, platform);
				problem ??= targetMissing.length ? `Uses ${targetMissing.join(", ")}, which this computer doesn't set.` : executable ? undefined : `${command} isn't installed or isn't on this computer's PATH.`;
				found.push({ ...common, transport: "stdio", command: entry.command, args: entry.args, ...(executable ? { executable } : {}), env: { ...passed, ...values(entry.env) }, ...(problem ? { problem } : {}) });
			} else {
				const url = expandReferences(entry.url, env, targetMissing);
				const headers = { ...values(Object.fromEntries(Object.entries(entry.headerVariables ?? {}).map(([name, variable]) => [name, variable.startsWith("Bearer ") ? `Bearer \${${variable.slice(7)}}` : `\${${variable}}`]))), ...values(entry.headers) };
				if (!problem && targetMissing.length) problem = `Uses ${targetMissing.join(", ")}, which this computer doesn't set.`;
				if (!problem) {
					try {
						const parsed = new URL(url);
						if (parsed.search || parsed.hash) problem = "Its URL has a query string, which can hold a key. Phaseo keeps keys in headers, so add it by hand with the key as a header.";
						else if (parsed.username || parsed.password) problem = "Its URL holds a user name or password. Add it by hand with those as headers.";
						else if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) problem = "Phaseo connects only to HTTPS servers or servers on this computer.";
					} catch { problem = "Its URL isn't valid."; }
				}
				found.push({ ...common, transport: "http", url, headers, ...(problem ? { problem } : {}) });
			}
		}
	}
	return found;
}

/** What Settings shows for a found server, and what main saves when it is added. */
export type PreparedAgentMcpServer = { server: AgentMcpServer; found: FoundAgentMcpServer };

const sameServer = (connection: McpConnection, found: FoundAgentMcpServer, platform: NodeJS.Platform) => {
	if (connection.orchestration || connection.archived || connection.name.trim().toLowerCase() !== found.name.trim().toLowerCase() || connection.transport !== found.transport) return false;
	if (connection.transport === "http" && found.transport === "http") { try { return new URL(connection.url).href === new URL(found.url).href; } catch { return false; } }
	if (connection.transport !== "stdio" || found.transport !== "stdio") return false;
	const executable = (value: string) => platform === "win32" ? value.toLowerCase() : value;
	return executable(connection.executable) === executable(found.executable ?? found.command) && JSON.stringify(connection.arguments) === JSON.stringify(found.args);
};

/**
 * The found servers as Settings lists them: one per name and command or URL, with every file it came from (the first
 * file's values win), marked when already in `existing`.
 */
export async function prepareAgentMcpServers(lookup: AgentMcpLookup, existing: McpConnection[]): Promise<PreparedAgentMcpServer[]> {
	const merged = new Map<string, PreparedAgentMcpServer & { projects: Set<string | undefined> }>();
	for (const found of await findAgentMcpServers(lookup)) {
		const target = found.transport === "stdio" ? [found.command, ...found.args] : [found.url];
		const key = createHash("sha256").update(JSON.stringify([found.name.trim().toLowerCase(), found.transport, target])).digest("hex").slice(0, 32);
		const source: AgentMcpSource = { agent: found.agent, file: found.file, ...(found.project ? { project: found.project } : {}) };
		const known = merged.get(key);
		if (known) {
			known.server.sources.push(source); known.projects.add(found.projectId);
			for (const setting of found.leftOut) if (!known.server.leftOut.includes(setting)) known.server.leftOut.push(setting);
			continue;
		}
		const secrets = Object.keys(found.transport === "stdio" ? found.env : found.headers);
		merged.set(key, { found, projects: new Set([found.projectId]), server: {
			key, name: found.name, transport: found.transport, target: found.transport === "stdio" ? [found.command, ...found.args].join(" ") : found.url,
			sources: [source], secrets, missing: [...found.missing], leftOut: [...found.leftOut],
			...(found.disabled ? { disabled: true } : {}), added: existing.some(connection => sameServer(connection, found, lookup.platform)), ...(found.problem ? { problem: found.problem } : {}),
		} });
	}
	return [...merged.values()].map(({ server, found, projects }) => {
		// A server more than one project (or every project) uses is added for all of them.
		const projectId = projects.size === 1 ? [...projects][0] : undefined;
		return { found: { ...found, projectId }, server: { ...server, ...(projectId ? { projectId } : {}) } };
	});
}
