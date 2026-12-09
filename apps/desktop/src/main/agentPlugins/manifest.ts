/**
 * Parses plugin manifests and MCP configuration without touching the filesystem.
 *
 * The open format is Agent Plugins (https://agent-plugins.org, spec 1.0.0; 1.1.0 is read the same way, its hooks are not
 * run). Codex, Claude Code and Cursor manifests (`.codex-plugin/`, `.claude-plugin/`, `.cursor-plugin/plugin.json`) are read
 * for compatibility, as Codex does, so the plugins already published for those apps work here for every agent.
 */
import { validPluginName, type AgentPluginFormat } from "../../shared/agentPlugins";

export const agentPluginSchemas = {
	"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json": "1.0.0",
	"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json": "1.1.0",
} as const satisfies Record<string, string>;
const mcpSchemas: Record<string, string> = {
	"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json": "1.0.0",
	"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json": "1.1.0",
};
export const agentPluginSchemaPrefix = "https://agent-plugins.org/schemas/";
/** The vendor folders whose manifests are read for compatibility, in the order Codex checks them. */
export const compatibilityManifests: { format: Exclude<AgentPluginFormat, "agent-plugins">; path: string }[] = [
	{ format: "codex", path: ".codex-plugin/plugin.json" },
	{ format: "claude", path: ".claude-plugin/plugin.json" },
	{ format: "cursor", path: ".cursor-plugin/plugin.json" },
];
/** Phaseo's own section in `extensions`, and its extension folder (§8). */
export const phaseoExtension = "app.phaseo";

export type PluginManifest = {
	format: AgentPluginFormat; specVersion?: string; name: string; displayName: string; version?: string; description?: string;
	author?: string; homepage?: string; repository?: string; license?: string; keywords: string[];
	/** An image other apps' manifests name (Codex `interface.logo`, Cursor `logo`): plugin-relative, or an https URL. */
	logo?: string;
	/** Plugin-relative skill folders. Agent Plugins fixes this to `./skills`; vendor manifests may list others. */
	skillPaths: string[];
	/** Plugin-relative MCP configuration files, or servers declared inline (vendor manifests only). */
	mcpPaths: string[]; inlineMcp?: Record<string, unknown>;
	/** Components the manifest declares that this app does not run. */
	declared: string[];
	extension?: Record<string, unknown>;
};
export type Parsed<T> = { value: T; warnings: string[] } | { error: string; warnings: string[] };

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const optionalString = (value: unknown, field: string) => { if (value !== undefined && typeof value !== "string") throw new Error(`\`${field}\` must be a string.`); return value; };
function parseJson(source: string): unknown { return JSON.parse(source.replace(/^﻿/, "")); }

/** Agent Plugins 1.0.0 §5: closed manifest, unknown fields reported and ignored, any other violation rejects the plugin. */
export function parseAgentPluginManifest(source: string): Parsed<PluginManifest> {
	const warnings: string[] = [];
	try {
		const value = parseJson(source);
		if (!isObject(value)) throw new Error("plugin.json must contain an object.");
		const schema = value.$schema;
		if (typeof schema !== "string" || !(schema in agentPluginSchemas)) throw new Error(typeof schema === "string" && schema.startsWith(agentPluginSchemaPrefix) ? `Agent Plugins version ${schema.slice(agentPluginSchemaPrefix.length).split("/")[0]} is not supported yet.` : "plugin.json needs a supported Agent Plugins `$schema`.");
		const allowed = new Set(["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions", ...(agentPluginSchemas[schema as keyof typeof agentPluginSchemas] === "1.1.0" ? ["displayName"] : [])]);
		for (const field of Object.keys(value)) if (!allowed.has(field)) warnings.push(`Ignored unknown manifest field \`${field}\`.`);
		if (typeof value.name !== "string" || !validPluginName(value.name)) throw new Error("`name` must be 1–64 lowercase letters, digits, hyphens or periods.");
		const version = optionalString(value.version, "version"), description = optionalString(value.description, "description"), homepage = optionalString(value.homepage, "homepage"), repository = optionalString(value.repository, "repository"), license = optionalString(value.license, "license");
		let author: string | undefined;
		if (value.author !== undefined) {
			if (!isObject(value.author) || Object.entries(value.author).some(([key, field]) => !["name", "email", "url"].includes(key) || typeof field !== "string")) throw new Error("`author` may only hold `name`, `email` and `url` strings.");
			author = (value.author.name as string | undefined) ?? (value.author.url as string | undefined);
		}
		if (value.keywords !== undefined && (!Array.isArray(value.keywords) || value.keywords.some(keyword => typeof keyword !== "string"))) throw new Error("`keywords` must be a list of strings.");
		let extension: Record<string, unknown> | undefined;
		if (value.extensions !== undefined) {
			if (!isObject(value.extensions)) warnings.push("Ignored `extensions`, which must be an object.");
			else if (isObject(value.extensions[phaseoExtension])) extension = value.extensions[phaseoExtension] as Record<string, unknown>;
		}
		const displayName = typeof value.displayName === "string" && value.displayName.trim() ? value.displayName.trim() : typeof extension?.displayName === "string" && extension.displayName.trim() ? extension.displayName.trim() : value.name;
		return { value: { format: "agent-plugins", specVersion: agentPluginSchemas[schema as keyof typeof agentPluginSchemas], name: value.name, displayName, version, description, author, homepage, repository, license, keywords: (value.keywords as string[] | undefined) ?? [], skillPaths: ["./skills"], mcpPaths: ["./mcp.json"], declared: [], extension }, warnings };
	} catch (error) { return { error: error instanceof Error ? error.message : "Invalid plugin.json.", warnings }; }
}

/** A vendor manifest's name made safe as a plugin name, so `My Plugin` from another app still installs. */
export function normalizedPluginName(name: string) {
	const value = name.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/-{2,}/g, "-").replace(/\.{2,}/g, ".").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "").slice(0, 64).replace(/[^a-z0-9]+$/, "");
	return validPluginName(value) ? value : undefined;
}
const pathList = (value: unknown) => typeof value === "string" ? [value] : Array.isArray(value) && value.every(item => typeof item === "string") ? value as string[] : undefined;

/**
 * A Codex, Claude Code or Cursor manifest. These are open-ended (components by convention, paths or inline objects), so
 * this reads what it can: skills and MCP servers run for every agent, the rest is listed as not supported yet.
 */
export function parseCompatibilityManifest(source: string, format: Exclude<AgentPluginFormat, "agent-plugins">): Parsed<PluginManifest> {
	const warnings: string[] = [];
	try {
		const value = parseJson(source);
		if (!isObject(value)) throw new Error("plugin.json must contain an object.");
		if (typeof value.name !== "string" || !value.name.trim()) throw new Error("The manifest needs a `name`.");
		const name = normalizedPluginName(value.name);
		if (!name) throw new Error(`\`${value.name.slice(0, 80)}\` cannot be used as a plugin name.`);
		const string = (field: unknown) => typeof field === "string" && field.trim() ? field.trim() : undefined;
		const ui = isObject(value.interface) ? value.interface : undefined;
		const author = (isObject(value.author) ? string(value.author.name) ?? string(value.author.url) : string(value.author)) ?? string(ui?.developerName);
		const logo = [ui?.logo, ui?.composerIcon, value.logo, value.icon].map(string).find(item => item !== undefined && item.length <= 500);
		const repository = isObject(value.repository) ? string(value.repository.url) : string(value.repository);
		const skillPaths = value.skills === undefined ? ["./skills"] : pathList(value.skills);
		if (!skillPaths) warnings.push("Ignored `skills`, which must be a path or a list of paths.");
		let mcpPaths: string[] = [], inlineMcp: Record<string, unknown> | undefined;
		// Claude Code and Codex use `.mcp.json`; Cursor's plugins use `mcp.json`.
		if (value.mcpServers === undefined) mcpPaths = ["./.mcp.json", "./mcp.json"];
		else if (isObject(value.mcpServers)) inlineMcp = value.mcpServers;
		else if (pathList(value.mcpServers)) mcpPaths = pathList(value.mcpServers)!;
		else warnings.push("Ignored `mcpServers`, which must be a path, a list of paths or an object.");
		const declared = (["commands", "agents", "hooks", "apps", "outputStyles", "lspServers"] as const).filter(field => value[field] !== undefined);
		return { value: { format, ...(logo ? { logo } : {}), name, displayName: string(ui?.displayName) ?? string(value.displayName) ?? value.name.trim(), version: string(value.version), description: string(ui?.shortDescription) ?? string(value.description), author, homepage: string(value.homepage) ?? string(ui?.websiteURL), repository, license: string(value.license), keywords: Array.isArray(value.keywords) ? value.keywords.filter((keyword): keyword is string => typeof keyword === "string") : [], skillPaths: skillPaths ?? [], mcpPaths, inlineMcp, declared }, warnings };
	} catch (error) { return { error: error instanceof Error ? error.message : "Invalid plugin.json.", warnings }; }
}

export type McpServerSpec =
	| { name: string; transport: "stdio"; command: string; args: string[]; env: Record<string, string>; cwd?: string }
	| { name: string; transport: "http"; url: string; headers: Record<string, string>; scope?: string };

const headerName = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const reservedEnvironment = (name: string) => ["PLUGIN_ROOT", "PLUGIN_DATA"].includes(process.platform === "win32" ? name.toUpperCase() : name);
const stringRecord = (value: unknown, field: string) => {
	if (value === undefined) return {};
	if (!isObject(value) || Object.values(value).some(item => typeof item !== "string")) throw new Error(`\`${field}\` must map names to strings.`);
	return value as Record<string, string>;
};
const loopback = (hostname: string) => hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);

/** One server entry. Agent Plugins entries are closed variants (§7.2.1); vendor entries default to stdio when they name a command. */
export function parseMcpServer(name: string, value: unknown, strict: boolean): McpServerSpec {
	if (!name || name.length > 100 || /[\0\r\n]/.test(name)) throw new Error("Server names must be single lines of up to 100 characters.");
	if (!isObject(value)) throw new Error("A server entry must be an object.");
	const type = value.type ?? (strict ? undefined : typeof value.command === "string" ? "stdio" : typeof value.url === "string" ? "http" : undefined);
	if (type === "stdio") {
		// Vendor files carry their own settings (timeouts, notes, OAuth); those are ignored, not errors.
		const unknown = strict && Object.keys(value).find(key => !["type", "command", "args", "env", "cwd"].includes(key));
		if (unknown) throw new Error(`Unknown field \`${unknown}\`.`);
		if (typeof value.command !== "string" || !value.command.trim() || /[\0\r\n]/.test(value.command)) throw new Error("`command` must name one executable.");
		if (strict && value.command.includes("${")) throw new Error("`command` cannot use placeholders.");
		if (value.args !== undefined && (!Array.isArray(value.args) || value.args.some(argument => typeof argument !== "string" || argument.includes("\0")))) throw new Error("`args` must be a list of strings.");
		const env = stringRecord(value.env, "env");
		if (Object.keys(env).some(reservedEnvironment)) throw new Error("`env` cannot set PLUGIN_ROOT or PLUGIN_DATA.");
		if (value.cwd !== undefined && typeof value.cwd !== "string") throw new Error("`cwd` must be a string.");
		return { name, transport: "stdio", command: value.command, args: (value.args as string[] | undefined) ?? [], env, ...(value.cwd !== undefined ? { cwd: value.cwd as string } : {}) };
	}
	if (type === "streamable-http" || (!strict && type === "http")) {
		const unknown = strict && Object.keys(value).find(key => !["type", "url", "headers"].includes(key));
		if (unknown) throw new Error(`Unknown field \`${unknown}\`.`);
		if (typeof value.url !== "string") throw new Error("`url` is required.");
		const url = new URL(value.url);
		if (url.username || url.password || url.hash || !["https:", "http:"].includes(url.protocol) || (url.protocol === "http:" && !loopback(url.hostname))) throw new Error("Use an HTTPS URL, or HTTP on this computer, without credentials or a fragment.");
		// A query is allowed (Context7 tags its client with one): plugin configuration is visible package data, never a secret (§7.2.1).
		const headers = stringRecord(value.headers, "headers"), names = Object.keys(headers);
		if (names.some(header => !headerName.test(header) || /[\r\n\0]/.test(headers[header])) || new Set(names.map(header => header.toLowerCase())).size !== names.length) throw new Error("Headers must be valid and distinct.");
		if (names.length > 20) throw new Error("Use up to 20 headers.");
		// Codex lists the OAuth scopes a server needs; they become the sign-in's scope.
		const scopes = strict ? undefined : Array.isArray(value.scopes) && value.scopes.every(scope => typeof scope === "string") ? (value.scopes as string[]).join(" ") : typeof value.scopes === "string" ? value.scopes : undefined;
		return { name, transport: "http", url: url.href, headers, ...(scopes?.trim() && scopes.length <= 1000 && !/[\r\n\0]/.test(scopes) ? { scope: scopes.trim() } : {}) };
	}
	if (type === "sse") throw new Error("The legacy HTTP+SSE transport is not supported; use Streamable HTTP.");
	throw new Error(type === undefined ? "Missing `type`." : `Unknown transport \`${String(type)}\`.`);
}

/**
 * An MCP configuration file. Agent Plugins requires `$schema` matching the plugin's version and only `mcpServers`
 * (§7.2.1, §10.1); vendor files may be `{ mcpServers }` or the bare map. Bad entries are skipped with a warning (§7.2.2).
 */
export function parseMcpConfig(source: string, manifest: Pick<PluginManifest, "format" | "specVersion">): Parsed<McpServerSpec[]> {
	const warnings: string[] = [], strict = manifest.format === "agent-plugins";
	try {
		const value = parseJson(source);
		if (!isObject(value)) throw new Error("must contain an object.");
		let servers: unknown;
		if (strict) {
			const version = typeof value.$schema === "string" ? mcpSchemas[value.$schema] : undefined;
			if (!version) throw new Error("needs a supported Agent Plugins `$schema`.");
			if (version !== manifest.specVersion) throw new Error(`targets Agent Plugins ${version}, but plugin.json targets ${manifest.specVersion}.`);
			const extra = Object.keys(value).find(key => key !== "$schema" && key !== "mcpServers");
			if (extra) throw new Error(`has an unknown field \`${extra}\`.`);
			servers = value.mcpServers;
		} else servers = "mcpServers" in value ? value.mcpServers : value;
		if (!isObject(servers)) throw new Error("`mcpServers` must be an object.");
		return { value: parseMcpServers(servers, strict, warnings), warnings };
	} catch (error) { return { error: `MCP configuration ${error instanceof Error ? error.message : "is invalid."}`, warnings }; }
}
export function parseMcpServers(servers: Record<string, unknown>, strict: boolean, warnings: string[]) {
	const parsed: McpServerSpec[] = [];
	for (const [name, entry] of Object.entries(servers)) {
		if (!strict && isObject(entry) && (entry.disabled === true || entry.enabled === false)) continue;
		try { parsed.push(parseMcpServer(name, entry, strict)); } catch (error) { warnings.push(`Skipped MCP server \`${name.slice(0, 100)}\`: ${error instanceof Error ? error.message : "invalid entry."}`); }
	}
	return parsed;
}

/**
 * §9.2: one non-recursive pass replacing exact `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`. Vendor plugins also get their own
 * names for the same folders (`${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`). Anything else stays literal.
 */
export function expandPlaceholders(value: string, variables: { root: string; data: string }, compatibility: boolean) {
	const pattern = compatibility ? /\$\{(?:CLAUDE_)?PLUGIN_(ROOT|DATA)\}/g : /\$\{PLUGIN_(ROOT|DATA)\}/g;
	return value.replace(pattern, (_match, which: string) => which === "ROOT" ? variables.root : variables.data);
}
