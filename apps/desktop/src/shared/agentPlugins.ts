/**
 * Agent Plugins (https://agent-plugins.org): packages of skills and MCP servers that work for every agent in the app.
 * Shared with the renderer, so it holds descriptions only: never file contents, header values or tokens.
 */

/** How a plugin's manifest was found: the open Agent Plugins `plugin.json`, or another app's manifest read for compatibility. */
export type AgentPluginFormat = "agent-plugins" | "codex" | "claude" | "cursor";
/** Where an installed plugin came from: shipped with the app, a marketplace, or a folder on this computer. */
export type AgentPluginOrigin = { kind: "bundled" } | { kind: "marketplace"; marketplace: string; source: string } | { kind: "local"; path: string };

export type AgentPluginServer = { name: string; transport: "stdio" | "http"; detail: string; connectionId?: string };
export type AgentPluginSkill = { name: string; description: string };

/** An installed plugin as Settings shows it. `key` is `<name>@<marketplace>`, as in Codex; bundled plugins use `@phaseo`. */
export type InstalledAgentPlugin = {
	key: string; name: string; displayName: string; version?: string; description?: string; author?: string; homepage?: string; license?: string;
	format: AgentPluginFormat; origin: AgentPluginOrigin; enabled: boolean; installedAt: string;
	skills: AgentPluginSkill[]; servers: AgentPluginServer[];
	/** Parts the app reads but does not run yet (commands, agents, hooks, apps), named so people know what is missing. */
	unsupported: string[];
	/** Problems found while loading: invalid skills, servers that were skipped. The plugin still loads what is valid. */
	warnings: string[];
};

/** A plugin a marketplace lists, before it is installed. */
/** `unsupported` says why the app cannot install this entry (an npm or command source, say). */
export type MarketplacePlugin = { name: string; displayName: string; description?: string; category?: string; version?: string; author?: string; homepage?: string; source: string; unsupported?: string };
export type MarketplaceListing = { id: string; name: string; url: string; plugins: MarketplacePlugin[]; error?: string; fetchedAt?: string };

/** Which Google OAuth client Google plugins sign in with: one built into this build, the person's own, or none yet. */
export type GoogleClientState = "built-in" | "yours" | "none";
export type AgentPluginsOverview = { plugins: InstalledAgentPlugin[]; marketplaces: MarketplaceListing[]; googleClient: GoogleClientState };
/** Google Cloud's Personal mode: an OAuth client for just your own account, no app review, AI-agent setting on (desktop flow). */
export const googlePersonalModeUrl = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";
export const validGoogleClientId = (value: string) => /^[0-9]{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/.test(value);

export type AgentPluginCommand =
	| { type: "list" }
	| { type: "refresh-marketplaces" }
	| { type: "install"; marketplace: string; plugin: string }
	/** The window sends no path: main asks for the folder with its own dialog, so the renderer never names files. */
	| { type: "install-local"; path?: string }
	| { type: "set-enabled"; key: string; enabled: boolean }
	| { type: "uninstall"; key: string }
	| { type: "add-marketplace"; url: string }
	| { type: "remove-marketplace"; id: string }
	/** The person's own Google OAuth client; the secret goes to the vault and is never sent back. */
	| { type: "set-google-client"; clientId: string; clientSecret?: string }
	| { type: "clear-google-client" };

/** Plugin names: Agent Plugins 1.0 §5.5. Lowercase letters, digits, `-` and `.`, alphanumeric at both ends, no `--` or `..`. */
export const validPluginName = (name: string) => name.length >= 1 && name.length <= 64 && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name) && !name.includes("--") && !name.includes("..");
/** Marketplace identifiers in plugin keys. */
export const validMarketplaceId = (id: string) => id.length >= 1 && id.length <= 64 && /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/.test(id);
export const pluginKey = (name: string, marketplace: string) => `${name}@${marketplace}`;
export function parsePluginKey(key: string) {
	const at = key.lastIndexOf("@"), name = key.slice(0, at), marketplace = key.slice(at + 1);
	if (at < 1 || !validPluginName(name) || !validMarketplaceId(marketplace)) throw new Error("Invalid plugin.");
	return { name, marketplace };
}

const text = (value: unknown, maximum: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= maximum && !/[\0\r\n]/.test(value);
export function validateAgentPluginCommand(value: unknown): AgentPluginCommand {
	const command = value as AgentPluginCommand;
	if (!command || typeof command !== "object") throw new Error("Invalid plugin command.");
	switch (command.type) {
		case "list": case "refresh-marketplaces": return { type: command.type };
		case "install":
			if (!validMarketplaceId(command.marketplace) || !validPluginName(command.plugin)) throw new Error("Invalid plugin.");
			return { type: "install", marketplace: command.marketplace, plugin: command.plugin };
		case "install-local": return { type: "install-local" };
		case "set-enabled":
			parsePluginKey(command.key); if (typeof command.enabled !== "boolean") throw new Error("Invalid plugin command.");
			return { type: "set-enabled", key: command.key, enabled: command.enabled };
		case "uninstall": parsePluginKey(command.key); return { type: "uninstall", key: command.key };
		case "add-marketplace": {
			if (!text(command.url, 500)) throw new Error("Enter a GitHub repository, such as owner/repo.");
			return { type: "add-marketplace", url: command.url.trim() };
		}
		case "remove-marketplace": if (!validMarketplaceId(command.id)) throw new Error("Invalid marketplace."); return { type: "remove-marketplace", id: command.id };
		case "set-google-client": {
			const clientId = typeof command.clientId === "string" ? command.clientId.trim() : "";
			if (!validGoogleClientId(clientId)) throw new Error("Paste the client ID Google shows, ending in .apps.googleusercontent.com.");
			const clientSecret = typeof command.clientSecret === "string" ? command.clientSecret.trim() : "";
			if (clientSecret && !text(clientSecret, 500)) throw new Error("The client secret must be one line.");
			return { type: "set-google-client", clientId, ...(clientSecret ? { clientSecret } : {}) };
		}
		case "clear-google-client": return { type: "clear-google-client" };
		default: throw new Error("Invalid plugin command.");
	}
}
