import type { Task } from "./workspace";
import { agentMcpKey } from "./agentMcp";

/**
 * `orchestration` marks the per-turn Phaseo orchestration server: never saved, and the only MCP server allowed in Chat mode.
 * `secretHeaders` names the HTTP headers whose values are in the credential vault; only main fills `headers` with them,
 * right before connecting, so settings and the renderer never hold the values. `secretEnvironment` and `environment` do
 * the same for a local server's environment variables.
 * `orbitId` keeps a server to one Orbit: its home chat and the workers it starts (shared/orbits.ts). A connection has at
 * most one of `projectId` and `orbitId`; with neither, every Code chat and every Orbit can use it.
 */
export type McpConnection = { id: string; name: string; projectId?: string; orbitId?: string; enabled: boolean; archived?: boolean; orchestration?: boolean } & ({ transport: "stdio"; executable: string; arguments: string[]; environment?: Record<string, string>; secretEnvironment?: string[] } | { transport: "http"; url: string; headers?: Record<string, string>; secretHeaders?: string[]; oauth?: McpOAuthSettings });
/**
 * OAuth sign-in for an HTTP server (the MCP authorization spec). Present once the server asked for sign-in or the person
 * entered their own OAuth client. Tokens, a registered client and `clientSecret`'s value stay in the vault (mcpOAuth.ts);
 * `status` is main's alone: a save never sets it.
 */
export type McpOAuthSettings = { clientId?: string; clientSecret?: boolean; scope?: string; redirectPort?: number; status?: McpOAuthStatus };
/** needs-sign-in: the server answered 401 and nobody signed in; expired: a sign-in that no longer works (expired or revoked). */
export type McpOAuthStatus = "needs-sign-in" | "signed-in" | "expired";
/**
 * `headers` holds new values for names in `connection.secretHeaders`; a listed name without one keeps its saved value.
 * `clientSecret` is a new secret for the connection's own OAuth client; without one a saved secret stays. Sign-in opens
 * the browser and resolves once it finishes; `check` asks HTTP servers whether they need (another) sign-in.
 */
export type McpCommand = { type: "save"; connection: McpConnection; headers?: Record<string, string>; environment?: Record<string, string>; clientSecret?: string } | { type: "sign-in" | "cancel-sign-in" | "sign-out"; id: string } | { type: "check" }
	/** Adds a server found in another agent's config (shared/agentMcp.ts) by its key; main reads the config again for its values. */
	| { type: "import"; key: string };

export function supportsSavedMcp({ harness, mode }: Pick<Task, "harness" | "mode">) {
	return harness !== "pi" && (harness === "phaseo" || (harness === "cursor" ? mode === "code" : mode !== "chat"));
}

export const maximumMcpHeaders = 20;
export const maximumMcpEnvironment = 50;
const headerName = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const environmentName = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
/** A connection as settings and the renderer see it: header names, never values. */
export function publicMcpConnection(connection: McpConnection): McpConnection {
	if (connection.transport === "stdio") {
		if (!connection.environment) return connection;
		const { environment, ...rest } = connection, names = [...new Set([...connection.secretEnvironment ?? [], ...Object.keys(environment)])];
		return names.length ? { ...rest, secretEnvironment: names } : rest;
	}
	if (!connection.headers) return connection;
	const { headers, ...rest } = connection, names = [...new Set([...connection.secretHeaders ?? [], ...Object.keys(headers)])];
	return names.length ? { ...rest, secretHeaders: names } : rest;
}

const connectionId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const line = (value: unknown, maximum: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= maximum && ![...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);

/** OAuth settings from a save: the person's own client, scope and redirect port. Status is dropped; main keeps its own. */
function validateOAuth(input: unknown): McpOAuthSettings | undefined {
	if (input === undefined) return undefined;
	const value = input as McpOAuthSettings;
	if (!value || typeof value !== "object" || Array.isArray(value) || (value.clientId !== undefined && !line(value.clientId, 500)) || (value.scope !== undefined && !line(value.scope, 1000)) || (value.redirectPort !== undefined && (!Number.isInteger(value.redirectPort) || value.redirectPort < 1024 || value.redirectPort > 65535))) throw new Error("Use a single-line OAuth client ID and scope, and a redirect port from 1024 to 65535.");
	return { ...(value.clientId ? { clientId: value.clientId.trim() } : {}), ...(value.scope ? { scope: value.scope.trim() } : {}), ...(value.redirectPort ? { redirectPort: value.redirectPort } : {}) };
}

export function validateMcpCommand(value: { type: "save"; connection: unknown; headers?: unknown; clientSecret?: unknown }): Extract<McpCommand, { type: "save" }>;
export function validateMcpCommand(value: unknown): McpCommand;
export function validateMcpCommand(value: unknown): McpCommand {
	const type = value && typeof value === "object" ? (value as McpCommand).type : undefined;
	if (type === "check") return { type };
	if (type === "import") {
		const key = (value as { key?: unknown }).key;
		if (typeof key !== "string" || !agentMcpKey.test(key)) throw new Error("Invalid MCP server.");
		return { type, key };
	}
	if (type === "sign-in" || type === "cancel-sign-in" || type === "sign-out") {
		const id = (value as { id?: unknown }).id;
		if (typeof id !== "string" || !connectionId.test(id)) throw new Error("Invalid MCP connection.");
		return { type, id };
	}
	if (type !== "save") throw new Error("Invalid MCP command.");
	const input = (value as Extract<McpCommand, { type: "save" }>).connection;
	if (!input || !connectionId.test(input.id) || typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 || typeof input.enabled !== "boolean" || (input.archived !== undefined && typeof input.archived !== "boolean") || (input.projectId !== undefined && (typeof input.projectId !== "string" || !input.projectId.trim() || input.projectId.length > 1000)) || (input.orbitId !== undefined && (typeof input.orbitId !== "string" || !input.orbitId.trim() || input.orbitId.length > 100))) throw new Error("Invalid MCP connection.");
	if (input.projectId !== undefined && input.orbitId !== undefined) throw new Error("An MCP server is for one project or one Orbit, not both.");
	const common = { id: input.id, name: input.name.trim(), projectId: input.projectId, ...(input.orbitId !== undefined ? { orbitId: input.orbitId } : {}), enabled: input.enabled, archived: input.archived };
	if (input.transport === "stdio") {
		if (typeof input.executable !== "string" || !/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(input.executable) || input.executable.length > 1000 || input.executable.includes("\0") || !Array.isArray(input.arguments) || input.arguments.length > 100 || input.arguments.some(value => typeof value !== "string" || value.length > 10000 || value.includes("\0"))) throw new Error("Use an absolute MCP executable path and valid arguments.");
		const names = input.secretEnvironment ?? [], values = (value as Extract<McpCommand, { type: "save" }>).environment ?? {};
		if (!Array.isArray(names) || names.length > maximumMcpEnvironment || names.some(name => typeof name !== "string" || !environmentName.test(name)) || new Set(names).size !== names.length) throw new Error(`Use up to ${maximumMcpEnvironment} environment variables with distinct names made of letters, digits and _, not starting with a digit.`);
		if (!values || typeof values !== "object" || Array.isArray(values) || Object.entries(values).some(([name, variable]) => !names.includes(name) || typeof variable !== "string" || !variable || variable.length > 8000 || variable.includes("\0"))) throw new Error("Environment values must be up to 8,000 characters.");
		return { type: "save", connection: { ...common, transport: "stdio", executable: input.executable, arguments: [...input.arguments], ...(names.length ? { secretEnvironment: [...names] } : {}) }, ...(Object.keys(values).length ? { environment: { ...values } } : {}) };
	}
	if (input.transport !== "http" || typeof input.url !== "string" || input.url.length > 4000) throw new Error("Invalid MCP transport.");
	const url = new URL(input.url);
	if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new Error("Use HTTPS or a local MCP URL without credentials or query parameters.");
	const names = input.secretHeaders ?? [], values = (value as Extract<McpCommand, { type: "save" }>).headers ?? {};
	if (!Array.isArray(names) || names.length > maximumMcpHeaders || names.some(name => typeof name !== "string" || !headerName.test(name)) || new Set(names.map(name => name.toLowerCase())).size !== names.length) throw new Error(`Use up to ${maximumMcpHeaders} headers with distinct names made of letters, digits and - _ . characters.`);
	if (!values || typeof values !== "object" || Array.isArray(values) || Object.entries(values).some(([name, header]) => !names.includes(name) || typeof header !== "string" || !header || header.length > 8000 || /[\r\n\0]/.test(header))) throw new Error("Header values must be single lines of up to 8,000 characters.");
	const oauth = validateOAuth(input.oauth), clientSecret = (value as Extract<McpCommand, { type: "save" }>).clientSecret;
	if (clientSecret !== undefined && (!oauth?.clientId || !line(clientSecret, 4000))) throw new Error("An OAuth client secret needs a client ID, and must be a single line of up to 4,000 characters.");
	return { type: "save", connection: { ...common, transport: "http", url: url.href, ...(names.length ? { secretHeaders: [...names] } : {}), ...(oauth ? { oauth } : {}) }, ...(Object.keys(values).length ? { headers: { ...values } } : {}), ...(clientSecret ? { clientSecret } : {}) };
}

/** Saved servers a chat in `projectId` can use: not archived, global or the project's own. Never the orchestration server. */
export const mcpInScope = (connection: McpConnection, projectId?: string) => !connection.archived && !connection.orchestration && (!connection.projectId || connection.projectId === projectId);
/** Whether a chat uses a server: its own choice (Task.mcpServers), else whether Settings has it on. */
export const mcpOnForChat = (connection: McpConnection, task: { projectId?: string; mcpServers?: Record<string, boolean> }) => mcpInScope(connection, task.projectId) && (task.mcpServers?.[connection.id] ?? connection.enabled);
/**
 * The saved servers as a chat's turn gets them: `enabled` is the chat's choice over Settings' default, so every adapter's
 * enabled-archived-project filter keeps only the chosen ones. Out-of-scope servers pass through unchanged (and are still
 * filtered out), so harnesses that keep servers between turns (OpenCode) can remove one turned off.
 */
export function chatMcpConnections<T extends McpConnection>(connections: T[], task: { projectId?: string; mcpServers?: Record<string, boolean> }): T[] {
	return connections.map(connection => { const choice = task.mcpServers?.[connection.id]; return choice === undefined || !mcpInScope(connection, task.projectId) ? connection : { ...connection, enabled: choice }; });
}
/** A chat's server choices from a command: up to 100 saved-connection IDs, each on or off. */
export function validateMcpChoices(value: unknown): Record<string, boolean> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid MCP server choice.");
	const entries = Object.entries(value);
	if (entries.length > 100 || entries.some(([id, on]) => !connectionId.test(id) || typeof on !== "boolean")) throw new Error("Invalid MCP server choice.");
	return Object.fromEntries(entries) as Record<string, boolean>;
}

export const nativeMcpName = (connection: McpConnection) => `phaseo_${connection.id.replaceAll("-", "")}`;

/** Whether a chat in this project, run by this Orbit (if any), can use the connection (mcpInScope's project rule plus the Orbit's own servers). */
export const mcpInOrbitScope = (connection: McpConnection, projectId: string | undefined, orbitId: string | undefined) => (!connection.projectId || connection.projectId === projectId) && (!connection.orbitId || connection.orbitId === orbitId);
/** The connections as one chat sees them: another Orbit's servers are switched off, so every harness leaves them out (and OpenCode removes them from a shared folder). */
export const mcpForOrbit = (connections: McpConnection[], orbitId: string | undefined) => connections.map(connection => connection.orbitId && connection.orbitId !== orbitId ? { ...connection, enabled: false } : connection);
