/**
 * Plugin marketplaces: `marketplace.json` catalogues in GitHub repositories. Agent Plugins defines no marketplace format,
 * so this reads the one Codex, Claude Code and Cursor share (Codex reads all three locations too).
 */
import { normalizedPluginName } from "./manifest";
import { validMarketplaceId, type MarketplacePlugin } from "../../shared/agentPlugins";

/** `owner`: who runs the catalogue, when its marketplace.json doesn't say (Codex's has no `owner`). */
export type MarketplaceSource = { id: string; name: string; repository: string; manifest?: string; owner?: string };
/** Where a plugin's files come from: a Git repository, optionally a folder inside it and a pinned ref or commit. */
export type PluginSource = { kind: "git"; url: string; path?: string; ref?: string; sha?: string };
export type MarketplaceEntry = MarketplacePlugin & { pluginSource?: PluginSource; unsupported?: string };

/** The public catalogues listed by default: the most portable first (Cursor's are almost all MCP servers). */
export const defaultMarketplaces: MarketplaceSource[] = [
	{ id: "cursor", name: "Cursor", repository: "cursor/plugins", manifest: ".cursor-plugin/marketplace.json", owner: "Cursor" },
	{ id: "openai-curated", name: "Codex", repository: "openai/plugins", manifest: ".agents/plugins/marketplace.json", owner: "OpenAI" },
	{ id: "claude-plugins-official", name: "Claude", repository: "anthropics/claude-plugins-official", manifest: ".claude-plugin/marketplace.json", owner: "Anthropic" },
];
export const marketplaceManifests = [".agents/plugins/marketplace.json", ".claude-plugin/marketplace.json", ".cursor-plugin/marketplace.json"];

/** `owner/repo` from what someone typed: `owner/repo`, a github.com URL, or one ending in `.git`. */
export function githubRepository(value: string) {
	const match = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(value.trim());
	if (!match || match[2] === "." || match[2] === "..") throw new Error("Enter a GitHub repository, such as owner/repo.");
	return `${match[1]}/${match[2]}`;
}
export const marketplaceIdFor = (repository: string) => {
	const id = repository.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "").slice(0, 64).replace(/[^a-z0-9]+$/, "");
	if (!validMarketplaceId(id)) throw new Error("This repository name cannot be used as a marketplace.");
	return id;
};
export const rawGithubUrl = (repository: string, file: string) => `https://raw.githubusercontent.com/${repository}/HEAD/${file.split("/").map(encodeURIComponent).join("/")}`;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown, maximum = 1000) => typeof value === "string" && value.trim() && value.length <= maximum ? value.trim() : undefined;
const gitUrl = (value: unknown) => {
	const url = string(value, 2000); if (!url) return undefined;
	try { const parsed = new URL(url); return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : undefined; } catch { return undefined; }
};
/** A folder inside a repository: relative, forward slashes, never leaving the repository. */
const repositoryPath = (value: unknown) => {
	const raw = string(value, 500); if (raw === undefined) return undefined;
	const clean = raw.replace(/^\.\/+/, "").replace(/\/+$/, "");
	if (!clean || clean === ".") return "";
	if (clean.startsWith("/") || /^[A-Za-z]:/.test(clean) || clean.split("/").some(part => part === ".." || part === "." || !part) || /[\\\0]/.test(clean)) return undefined;
	return clean;
};

/**
 * Normalises the source forms these catalogues use: a relative folder, `local`, `url`, `git-subdir`, `github`. `npm`,
 * `archive` and `command` sources are listed but cannot be installed here.
 */
export function pluginSource(value: unknown, marketplace: MarketplaceSource): PluginSource | { unsupported: string } {
	const repository = `https://github.com/${marketplace.repository}.git`;
	if (typeof value === "string") {
		if (/^https:\/\//.test(value)) { const url = gitUrl(value); return url ? { kind: "git", url } : { unsupported: "Invalid source URL." }; }
		const folder = repositoryPath(value); return folder === undefined ? { unsupported: "Invalid source path." } : { kind: "git", url: repository, ...(folder ? { path: folder } : {}) };
	}
	if (!isObject(value)) return { unsupported: "Missing source." };
	const pin = { ...(string(value.ref, 200) ? { ref: string(value.ref, 200) } : {}), ...(typeof value.sha === "string" && /^[0-9a-f]{40}$/.test(value.sha) ? { sha: value.sha } : {}) };
	switch (value.source) {
		case "local": { const folder = repositoryPath(value.path); return folder === undefined ? { unsupported: "Invalid source path." } : { kind: "git", url: repository, ...(folder ? { path: folder } : {}) }; }
		case "url": case "git": case "git-subdir": {
			const url = gitUrl(value.url); if (!url) return { unsupported: "Invalid source URL." };
			const folder = value.path === undefined ? "" : repositoryPath(value.path);
			if (folder === undefined) return { unsupported: "Invalid source path." };
			return { kind: "git", url, ...(folder ? { path: folder } : {}), ...pin };
		}
		case "github": {
			const repo = string(value.repo, 200); if (!repo) return { unsupported: "Invalid GitHub source." };
			try { return { kind: "git", url: `https://github.com/${githubRepository(repo)}.git`, ...pin }; } catch { return { unsupported: "Invalid GitHub source." }; }
		}
		case "npm": return { unsupported: "npm packages can't be installed here yet." };
		case "archive": return { unsupported: "Archives can't be installed here yet." };
		case "command": return { unsupported: "This plugin is installed by running a command, which Phaseo doesn't do." };
		default: return { unsupported: "Unknown source type." };
	}
}

/** The entries of a parsed `marketplace.json`; entries meant only for other apps or not available are left out. */
export function parseMarketplace(value: unknown, marketplace: MarketplaceSource): MarketplaceEntry[] {
	if (!isObject(value) || !Array.isArray(value.plugins)) throw new Error("This marketplace has no plugin list.");
	const entries: MarketplaceEntry[] = [], seen = new Set<string>();
	for (const plugin of value.plugins.slice(0, 2000)) {
		if (!isObject(plugin)) continue;
		const rawName = string(plugin.name, 200), name = rawName ? normalizedPluginName(rawName) : undefined;
		if (!rawName || !name || seen.has(name)) continue;
		// Codex marks some entries unavailable; Cursor's list carries plugins only other clients can use.
		if (isObject(plugin.policy) && plugin.policy.installation === "NOT_AVAILABLE") continue;
		if (isObject(plugin.minClientVersions) && plugin.minClientVersions.cursor === "never") continue;
		seen.add(name);
		const source = pluginSource(plugin.source, marketplace), ui = isObject(plugin.interface) ? plugin.interface : undefined;
		const author = isObject(plugin.author) ? string(plugin.author.name, 200) : string(plugin.author, 200);
		entries.push({
			name, displayName: string(ui?.displayName, 200) ?? string(plugin.displayName, 200) ?? rawName,
			...(string(plugin.description, 1000) ?? string(ui?.shortDescription, 1000) ? { description: string(plugin.description, 1000) ?? string(ui?.shortDescription, 1000) } : {}),
			...(string(plugin.category, 100) ? { category: string(plugin.category, 100) } : {}),
			...(string(plugin.version, 100) ? { version: string(plugin.version, 100) } : {}),
			...(author ? { author } : {}),
			...(gitUrl(plugin.homepage) ? { homepage: gitUrl(plugin.homepage) } : {}),
			source: "unsupported" in source ? "" : source.path ? `${source.url.replace(/\.git$/, "")}/${source.path}` : source.url.replace(/\.git$/, ""),
			...("unsupported" in source ? { unsupported: source.unsupported } : { pluginSource: source }),
		});
	}
	return entries;
}
