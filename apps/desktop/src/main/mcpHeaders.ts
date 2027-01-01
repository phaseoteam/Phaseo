import type { McpConnection } from "../shared/mcp";
import type { SecretVault } from "./secretVault";

type Vault = Pick<SecretVault, "available" | "get" | "set" | "remove">;
type Store = { getMcpConnections(): McpConnection[]; saveMcp(connection: McpConnection): void };
type Kind = "headers" | "environment";
const kindOf = (connection: McpConnection): Kind => connection.transport === "http" ? "headers" : "environment";
const secretId = (connectionId: string, kind: Kind = "headers") => kind === "headers" ? `mcp-headers-${connectionId}` : `mcp-environment-${connectionId}`;
const unavailable = () => new Error("Secure credential storage is unavailable on this device, so MCP header and environment values cannot be saved. Remove them or try again once it is available.");
/** The names whose values are in the vault: an HTTP server's headers, or a local server's environment variables. */
const headerNames = (connection: McpConnection | undefined) => connection?.transport === "http" ? connection.secretHeaders ?? [] : connection?.transport === "stdio" ? connection.secretEnvironment ?? [] : [];
const plaintext = (connection: McpConnection | undefined) => connection?.transport === "http" ? connection.headers ?? {} : {};

/**
 * MCP HTTP header values (bearer tokens and the like) and local servers' environment values in the credential vault, one
 * entry per connection. Settings keep only the names (`secretHeaders`, `secretEnvironment`); main reads the values right
 * before connecting.
 */
export class McpHeaderSecrets {
	constructor(private readonly vault?: Vault) {}
	private async read(connectionId: string, kind: Kind = "headers"): Promise<Record<string, string>> {
		if (!this.vault || !await this.vault.available()) throw unavailable();
		try { return JSON.parse(await this.vault.get(secretId(connectionId, kind))) as Record<string, string>; }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
	}

	/**
	 * Moves the values a save brings into the vault and returns the connection to store, with names only. A listed name
	 * without a new value keeps the saved one. Refuses rather than store a value in plaintext. Values the connection no
	 * longer uses stay in the vault until `forget` is called once the returned connection is stored.
	 */
	async save(connection: McpConnection, values: Record<string, string> = {}, previous?: McpConnection): Promise<McpConnection> {
		const kind = kindOf(connection), sameKind = previous && kindOf(previous) === kind ? previous : undefined;
		const names = headerNames(connection), before = headerNames(sameKind), legacy = plaintext(sameKind);
		const { headers: _headers, secretHeaders: _names, environment: _environment, secretEnvironment: _variables, ...rest } = connection as McpConnection & { headers?: unknown; secretHeaders?: unknown; environment?: unknown; secretEnvironment?: unknown };
		const stored = (names.length ? { ...rest, [kind === "headers" ? "secretHeaders" : "secretEnvironment"]: [...names] } : rest) as McpConnection;
		for (const name of names) if (values[name] === undefined && !before.includes(name) && legacy[name] === undefined) throw new Error(`Enter a value for the ${name} ${kind === "headers" ? "header" : "variable"}.`);
		const unchanged = !Object.keys(values).length && !Object.keys(legacy).length && names.length === before.length && names.every(name => before.includes(name));
		if (unchanged) return stored;
		if (!names.length) return stored;
		if (!this.vault || !await this.vault.available()) throw unavailable();
		const current = before.length ? await this.read(connection.id, kind) : {};
		await this.vault.set(secretId(connection.id, kind), JSON.stringify(Object.fromEntries(names.map(name => [name, values[name] ?? current[name] ?? legacy[name]]))));
		return stored;
	}

	/**
	 * Removes the values `saved` no longer uses, once it is stored: those of the kind it changed from (between HTTP and a
	 * local process), or all of its kind when it lists none. Until then a failed save leaves the old row its values.
	 */
	forget(previous: McpConnection | undefined, saved: McpConnection) {
		if (previous && kindOf(previous) !== kindOf(saved)) this.vault?.remove(secretId(previous.id, kindOf(previous)));
		if (!headerNames(saved).length) this.vault?.remove(secretId(saved.id, kindOf(saved)));
	}

	/** The connections with their header values, for connecting; those `wanted` rejects are returned as they are. */
	resolve(connections: McpConnection[], wanted: (connection: McpConnection) => boolean = () => true): Promise<McpConnection[]> {
		return Promise.all(connections.map(async connection => {
			const names = headerNames(connection), kind = kindOf(connection);
			if (!names.length || !wanted(connection)) return connection;
			const lost = new Error(`The saved ${kind === "headers" ? "headers" : "environment variables"} for MCP server “${connection.name}” could not be read. Enter them again in Settings → MCP servers.`);
			const values = await this.read(connection.id, kind).catch(error => { throw error instanceof Error && error.message === unavailable().message ? error : lost; });
			if (names.some(name => typeof values[name] !== "string")) throw lost;
			const filled = Object.fromEntries(names.map(name => [name, values[name]!]));
			return connection.transport === "http" ? { ...connection, headers: { ...connection.headers, ...filled } } : { ...connection, environment: { ...connection.environment, ...filled } };
		}));
	}

	/** Moves header values saved in plaintext by earlier builds into the vault. Without a vault they stay put, and are still never sent to a window. */
	async migrate(store: Store) {
		for (const connection of store.getMcpConnections()) {
			const legacy = plaintext(connection);
			if (!Object.keys(legacy).length) continue;
			if (!this.vault || !await this.vault.available()) return;
			const names = [...new Set([...headerNames(connection), ...Object.keys(legacy)])];
			const stored = await this.save({ ...connection, secretHeaders: names } as McpConnection, {}, connection);
			store.saveMcp(stored); this.forget(connection, stored);
		}
	}
}
