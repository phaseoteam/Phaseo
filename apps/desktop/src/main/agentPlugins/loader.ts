/**
 * Loads a plugin folder from disk: finds its manifest, discovers skills and MCP servers, and resolves everything to absolute
 * paths inside the plugin (Agent Plugins §4.1). A failure in one component skips that component and is reported, never the
 * whole plugin (§11.3); only an invalid manifest rejects it.
 */
import { lstat, opendir, readFile, realpath, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { parse } from "yaml";
import { agentPluginSchemaPrefix, compatibilityManifests, expandPlaceholders, parseAgentPluginManifest, parseCompatibilityManifest, parseMcpConfig, parseMcpServers, type McpServerSpec, type Parsed, type PluginManifest } from "./manifest";
import { findExecutableOnPath } from "../antigravityLaunch";

export type PluginSkillFile = { name: string; description: string; directory: string };
/** A server ready to connect: commands are absolute, placeholders expanded, `PLUGIN_ROOT` and `PLUGIN_DATA` set (§9.1). */
export type ResolvedPluginServer =
	| { name: string; transport: "stdio"; executable: string; arguments: string[]; env: Record<string, string>; cwd: string }
	| { name: string; transport: "http"; url: string; headers: Record<string, string>; scope?: string };
/** `icon` is an image file inside the plugin, or an https image another app's manifest names. */
export type LoadedPlugin = { root: string; manifest: PluginManifest; skills: PluginSkillFile[]; servers: ResolvedPluginServer[]; unsupported: string[]; warnings: string[]; icon?: { file: string } | { url: string } };
/** Turns a bare command such as `npx` into something that can be started without a shell; throws when it isn't installed. */
export type CommandResolver = (command: string) => Promise<{ executable: string; prefix: string[] }>;

const maximumSkills = 200, maximumServers = 50, maximumFile = 1024 * 1024;
const outside = (root: string, absolute: string) => { const remainder = path.relative(root, absolute); return remainder === ".." || remainder.startsWith(`..${path.sep}`) || path.isAbsolute(remainder); };
const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** A plugin-relative path resolved through links, or undefined when absent. Throws when it leaves the plugin (§4.1). */
async function inside(root: string, relative: string): Promise<string | undefined> {
	if (relative.includes("\0") || path.isAbsolute(relative)) throw new Error(`\`${relative}\` must be a path inside the plugin.`);
	let absolute: string;
	try { absolute = await realpath(path.resolve(root, relative)); } catch (error) { if (missing(error)) return undefined; throw error; }
	if (outside(root, absolute)) throw new Error(`\`${relative}\` resolves outside the plugin.`);
	return absolute;
}
async function readSmallFile(file: string) {
	const info = await stat(file); if (!info.isFile()) throw new Error("is not a regular file.");
	if (info.size > maximumFile) throw new Error("is larger than 1 MiB.");
	return readFile(file, "utf8");
}

/** The manifest Agent Plugins requires at the root (§5.1), else a vendor manifest (Codex's order). */
async function findManifest(root: string): Promise<Parsed<PluginManifest>> {
	const portable = path.join(root, "plugin.json");
	try {
		const info = await lstat(portable);
		if (info.isSymbolicLink() || !info.isFile()) return { error: "plugin.json must be a regular file inside the plugin.", warnings: [] };
		const source = await readSmallFile(portable);
		// A root plugin.json that is not an Agent Plugins manifest (an npm-style file, say) leaves vendor manifests in charge.
		let schema: unknown;
		try { schema = (JSON.parse(source.replace(/^﻿/, "")) as { $schema?: unknown })?.$schema; } catch { schema = undefined; }
		if (typeof schema === "string" && schema.startsWith(agentPluginSchemaPrefix)) return parseAgentPluginManifest(source);
	} catch (error) { if (!missing(error)) return { error: `plugin.json ${error instanceof Error ? error.message : "could not be read."}`, warnings: [] }; }
	for (const candidate of compatibilityManifests) {
		let file: string | undefined;
		try { file = await inside(root, candidate.path); } catch (error) { return { error: error instanceof Error ? error.message : "Invalid manifest path.", warnings: [] }; }
		if (!file) continue;
		try { return parseCompatibilityManifest(await readSmallFile(file), candidate.format); } catch (error) { return { error: `${candidate.path} ${error instanceof Error ? error.message : "could not be read."}`, warnings: [] }; }
	}
	return { error: "This folder has no plugin.json. Agent Plugins need one at the plugin's root.", warnings: [] };
}

/** Agent Skills frontmatter: a `name` matching the folder and a `description` (https://agentskills.io/specification). */
export function parseSkillFrontmatter(source: string, folder: string) {
	const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(source.replace(/^\uFEFF/, ""));
	if (!match) throw new Error("needs YAML frontmatter with `name` and `description`.");
	const metadata: unknown = parse(match[1], { schema: "failsafe", maxAliasCount: 0, logLevel: "error" });
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error("has invalid frontmatter.");
	const { name, description } = metadata as Record<string, unknown>;
	if (name !== folder) throw new Error("`name` must match its folder.");
	if (typeof name !== "string" || name.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) throw new Error("`name` must be lowercase letters, digits and single hyphens.");
	if (typeof description !== "string" || !description.trim() || description.length > 1024) throw new Error("needs a `description` of up to 1,024 characters.");
	if (!match[2].trim()) throw new Error("has no instructions.");
	return { name, description: description.trim() };
}

/** §7.1: each immediate child of a skills folder holding a regular `SKILL.md` is one skill; nothing deeper. */
async function discoverSkills(root: string, manifest: PluginManifest, warnings: string[]) {
	const skills: PluginSkillFile[] = [], seen = new Set<string>();
	for (const relative of manifest.skillPaths) {
		let directory: string | undefined;
		try { directory = await inside(root, relative.startsWith("./") || relative === "." ? relative : `./${relative}`); } catch (error) { warnings.push(`Skipped skills: ${error instanceof Error ? error.message : "invalid path."}`); continue; }
		if (!directory) continue;
		if (!(await stat(directory)).isDirectory()) { warnings.push(`Skipped skills: \`${relative}\` is not a folder.`); continue; }
		const names: string[] = [];
		for await (const entry of await opendir(directory)) if (entry.isDirectory() || entry.isSymbolicLink()) names.push(entry.name);
		for (const name of names.sort()) {
			if (skills.length >= maximumSkills) { warnings.push(`Loaded the first ${maximumSkills} skills only.`); return skills; }
			try {
				const folder = await inside(root, path.relative(root, path.join(directory, name)));
				if (!folder || !(await stat(folder)).isDirectory()) continue;
				const file = await inside(root, path.relative(root, path.join(folder, "SKILL.md")));
				if (!file) continue;
				const skill = parseSkillFrontmatter(await readSmallFile(file), name);
				if (seen.has(skill.name)) { warnings.push(`Skipped a second skill named \`${skill.name}\`.`); continue; }
				seen.add(skill.name); skills.push({ ...skill, directory: folder });
			} catch (error) { warnings.push(`Skipped skill \`${name.slice(0, 100)}\`: SKILL.md ${error instanceof Error ? error.message : "is invalid."}`); }
		}
	}
	return skills;
}

/** On Windows, `npx` and friends are `.cmd` scripts, which only start through cmd.exe (§7.2.1 allows the interpreter). */
export const defaultCommandResolver: CommandResolver = async command => {
	if (process.platform !== "win32") {
		const found = findExecutableOnPath(command);
		if (!found) throw new Error(`\`${command}\` is not installed or not on PATH.`);
		return { executable: found, prefix: [] };
	}
	let paths: string[];
	try { paths = (await promisify(execFile)("where.exe", [command], { windowsHide: true })).stdout.split(/\r?\n/).filter(Boolean); } catch { throw new Error(`\`${command}\` is not installed or not on PATH.`); }
	const executable = paths.find(value => /\.exe$/i.test(value));
	if (executable) return { executable, prefix: [] };
	const script = paths.find(value => /\.(?:cmd|bat)$/i.test(value));
	if (script) return { executable: process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe", prefix: ["/d", "/s", "/c", script] };
	throw new Error(`\`${command}\` is not a program Windows can start.`);
};

async function resolveServer(spec: McpServerSpec, root: string, data: string, compatibility: boolean, resolveCommand: CommandResolver): Promise<ResolvedPluginServer> {
	if (spec.transport === "http") return spec;
	const variables = { root, data }, expand = (value: string) => expandPlaceholders(value, variables, compatibility);
	let executable: string, prefix: string[] = [];
	const command = compatibility ? expand(spec.command) : spec.command;
	// Vendor plugins name bundled programs through their own root placeholder, which expands to an absolute path.
	const absoluteInPlugin = compatibility && path.isAbsolute(command) && !outside(root, path.resolve(command));
	if (command.startsWith("./") || absoluteInPlugin || (compatibility && command.startsWith("../"))) {
		const relative = absoluteInPlugin ? `./${path.relative(root, path.resolve(command))}` : command;
		const file = await inside(root, relative);
		if (!file || !(await stat(file)).isFile()) throw new Error(`\`${spec.command}\` is not a file in the plugin.`);
		executable = file;
	} else if (/[\\/]/.test(command)) throw new Error("`command` must be a program name or a `./` path inside the plugin.");
	else ({ executable, prefix } = await resolveCommand(command));
	let cwd = root;
	if (spec.cwd !== undefined) {
		const value = expand(spec.cwd);
		if (spec.cwd === "${PLUGIN_DATA}" || spec.cwd.startsWith("${PLUGIN_DATA}/")) {
			const absolute = path.resolve(value);
			if (outside(data, absolute)) throw new Error("`cwd` leaves the plugin's data folder.");
			cwd = absolute;
		} else {
			const relative = spec.cwd.startsWith("./") ? spec.cwd : spec.cwd === "${PLUGIN_ROOT}" || spec.cwd.startsWith("${PLUGIN_ROOT}/") ? `./${path.relative(root, value) || "."}` : compatibility ? `./${spec.cwd}` : undefined;
			if (!relative) throw new Error("`cwd` must start with `./`, `${PLUGIN_ROOT}` or `${PLUGIN_DATA}`.");
			const folder = await inside(root, relative);
			if (!folder || !(await stat(folder)).isDirectory()) throw new Error("`cwd` is not a folder in the plugin.");
			cwd = folder;
		}
	}
	const env = Object.fromEntries(Object.entries(spec.env).map(([name, value]) => [name, expand(value)]));
	return { name: spec.name, transport: "stdio", executable, arguments: [...prefix, ...spec.args.map(expand)], env: { ...env, PLUGIN_ROOT: root, PLUGIN_DATA: data }, cwd };
}

async function discoverServers(root: string, data: string, manifest: PluginManifest, warnings: string[], resolveCommand: CommandResolver) {
	const compatibility = manifest.format !== "agent-plugins", specs: McpServerSpec[] = [];
	if (manifest.inlineMcp) specs.push(...parseMcpServers(manifest.inlineMcp, false, warnings));
	for (const relative of manifest.mcpPaths) {
		let file: string | undefined;
		try { file = await inside(root, relative.startsWith("./") ? relative : `./${relative}`); } catch (error) { warnings.push(`Skipped MCP servers: ${error instanceof Error ? error.message : "invalid path."}`); continue; }
		if (!file) continue;
		let source: string;
		try { source = await readSmallFile(file); } catch (error) { warnings.push(`Skipped MCP servers: ${relative} ${error instanceof Error ? error.message : "could not be read."}`); continue; }
		const parsed = parseMcpConfig(source, manifest); warnings.push(...parsed.warnings);
		if ("error" in parsed) { warnings.push(`Skipped MCP servers: ${parsed.error}`); continue; }
		specs.push(...parsed.value);
	}
	const servers: ResolvedPluginServer[] = [], names = new Set<string>();
	for (const spec of specs) {
		if (servers.length >= maximumServers) { warnings.push(`Loaded the first ${maximumServers} MCP servers only.`); break; }
		if (names.has(spec.name)) { warnings.push(`Skipped a second MCP server named \`${spec.name}\`.`); continue; }
		try { servers.push(await resolveServer(spec, root, data, compatibility, resolveCommand)); names.add(spec.name); }
		catch (error) { warnings.push(`Skipped MCP server \`${spec.name}\`: ${error instanceof Error ? error.message : "it could not be set up."}`); }
	}
	return servers;
}

/** Parts a plugin carries that this app does not run, found by declaration or by the folders other apps use. */
async function unsupportedParts(root: string, manifest: PluginManifest) {
	const parts = new Set(manifest.declared);
	const conventional: [string, string][] = manifest.format === "agent-plugins" ? [["hooks", "./hooks.json"]] : [["commands", "./commands"], ["agents", "./agents"], ["hooks", "./hooks/hooks.json"], ["apps", "./.app.json"]];
	for (const [part, relative] of conventional) { try { if (await inside(root, relative)) parts.add(part); } catch { parts.add(part); } }
	const labels: Record<string, string> = { commands: "Commands", agents: "Agents", hooks: "Hooks", apps: "ChatGPT apps", outputStyles: "Output styles", lspServers: "Language servers" };
	return [...parts].map(part => labels[part] ?? part);
}

/** Image types shown as plugin icons, by extension (lowercase, as Agent Plugins 1.1 §4.3.1 requires of `assets/icon.*`). */
export const iconTypes: Record<string, string> = { png: "image/png", svg: "image/svg+xml", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif" };
export const iconType = (file: string) => iconTypes[/\.([a-z]+)$/.exec(file)?.[1] ?? ""];
const iconCandidates = Object.keys(iconTypes).map(extension => `./assets/icon.${extension}`);

/**
 * The plugin's icon: the logo another app's manifest names, else the first Agent Plugins icon candidate (`assets/icon.png`,
 * `.svg` …), which must be a regular file. Icons are optional, so a bad one is ignored, never a warning.
 */
async function findIcon(root: string, manifest: PluginManifest): Promise<LoadedPlugin["icon"]> {
	const named = manifest.format === "agent-plugins" ? undefined : manifest.logo;
	if (named && /^https:\/\//.test(named)) { try { const url = new URL(named); if (!url.username && !url.password) return { url: url.href }; } catch { /* Not a URL. */ } }
	const candidates = named && !/^[a-z]+:/i.test(named) && iconType(named.toLowerCase()) ? [named.startsWith("./") ? named : `./${named}`, ...iconCandidates] : iconCandidates;
	for (const candidate of candidates) {
		try {
			const file = await inside(root, candidate);
			// The resolved name keeps the file's real case, so `Icon.png` on a case-insensitive disk is not `icon.png` (§4.3.1).
			if (file && (await lstat(file)).isFile() && (!iconCandidates.includes(candidate) || path.basename(file) === path.basename(candidate))) return { file };
		} catch { /* Outside the plugin or unreadable: try the next. */ }
	}
	return undefined;
}

/** Loads one installed or candidate plugin. Throws only when the plugin itself is rejected (missing or invalid manifest). */
export async function loadPlugin(directory: string, data: string, resolveCommand: CommandResolver = defaultCommandResolver): Promise<LoadedPlugin> {
	const root = await realpath(directory);
	if (!(await stat(root)).isDirectory()) throw new Error("A plugin must be a folder.");
	const found = await findManifest(root);
	if ("error" in found) throw new Error(found.error);
	const manifest = found.value, warnings = [...found.warnings];
	const skills = await discoverSkills(root, manifest, warnings).catch(error => { warnings.push(`Skipped skills: ${error instanceof Error ? error.message : "they could not be read."}`); return []; });
	const servers = await discoverServers(root, data, manifest, warnings, resolveCommand);
	const icon = await findIcon(root, manifest);
	return { root, manifest, skills, servers, unsupported: await unsupportedParts(root, manifest), warnings: warnings.map(warning => warning.slice(0, 500)), ...(icon ? { icon } : {}) };
}
