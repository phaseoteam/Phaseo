/** Agents whose own config files Settings → MCP servers reads servers from. */
export const agentMcpAgents = ["claude", "codex", "cursor", "antigravity", "opencode"] as const;
export type AgentMcpAgent = typeof agentMcpAgents[number];

/** Where one copy of a server was found: the agent, its config file (with ~ for the home folder) and, for project servers, the folder. */
export type AgentMcpSource = { agent: AgentMcpAgent; file: string; project?: string };

/**
 * An MCP server another agent on this computer is set up with, as Settings lists it. Never holds environment or header
 * values: only their names. Adding it sends `key` back to main, which reads the config files again.
 */
export type AgentMcpServer = {
	key: string;
	name: string;
	transport: "stdio" | "http";
	/** The command line or URL as the agent's config writes it. */
	target: string;
	/** Every file it was found in; the first decides the agent shown. */
	sources: AgentMcpSource[];
	/** The Phaseo project it belongs to, for a project's own server. */
	projectId?: string;
	/** Environment variables or headers whose values come along, into the credential vault. */
	secrets: string[];
	/** Values that point at a variable this computer doesn't set; enter them after adding. */
	missing: string[];
	/** Settings in the agent's config that Phaseo has no place for, such as a working folder or tool timeouts. */
	leftOut: string[];
	/** Turned off in the agent's own config; it is added turned off. */
	disabled?: boolean;
	/** A server with the same name and command or URL is already in Phaseo's list. */
	added: boolean;
	/** Why it can't be added as it is. */
	problem?: string;
};

export const agentMcpKey = /^[a-f0-9]{32}$/;
