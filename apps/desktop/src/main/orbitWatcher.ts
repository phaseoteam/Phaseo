import { mkdir } from "node:fs/promises";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { closeMcpClient } from "./closeMcpClient";
import { mcpClientSdk, mcpTypes } from "./mcpSdk";
import type { McpConnection } from "../shared/mcp";
import { orbitAlertMessage, type Orbit, type OrbitAlert, type OrbitWatch, type OrbitWatchStatus } from "../shared/orbits";

/** What the watcher needs from the app: the Orbits, the servers each one may use (with header values) and a way to wake one. */
export type OrbitWatcherHost = {
	orbits(): Orbit[];
	/** The Orbit's enabled servers, resolved for connecting. */
	connections(orbit: Orbit): Promise<McpConnection[]>;
	/** The folder a local server starts in: the Orbit's home folder. */
	directory(orbit: Orbit): string;
	/** Sends the alerts to the Orbit's chat; false while it can't take them (paused), so they wait. */
	deliver(orbit: Orbit, text: string): Promise<boolean>;
	/** A status changed, for the renderer. */
	changed(): void;
};
/** Makes the transport for one server; tests pass an in-memory one. */
export type OrbitTransportFactory = (connection: McpConnection, cwd: string) => Promise<{ transport: Transport; terminate?: () => Promise<void> }>;
export type OrbitWatcherTiming = { debounceMs: number; minIntervalMs: number; retryMs: number[]; readMs: number };
const defaultTiming: OrbitWatcherTiming = { debounceMs: 3_000, minIntervalMs: 60_000, retryMs: [5_000, 30_000, 120_000, 600_000], readMs: 10_000 };
/** Alerts kept for one Orbit while it can't take them; older ones are dropped and counted. */
const pendingLimit = 50;
const levels = ["debug", "info", "notice", "warning", "error", "critical", "alert", "emergency"];
const rank = (level: string) => Math.max(0, levels.indexOf(level));

async function defaultTransport(connection: McpConnection, cwd: string) {
	const { StdioClientTransport, getDefaultEnvironment, StreamableHTTPClientTransport } = await mcpClientSdk();
	// An Orbit without a project gets its folder on its first turn; a local server may start before that.
	if (connection.transport === "stdio") await mkdir(cwd, { recursive: true });
	if (connection.transport === "stdio") return { transport: new StdioClientTransport({ command: connection.executable, args: connection.arguments, cwd, env: { ...getDefaultEnvironment(), ELECTRON_RUN_AS_NODE: "1" }, stderr: "ignore" }) };
	const http = new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } });
	return { transport: http, terminate: () => http.terminateSession() };
}

type Session = {
	key: string; orbitId: string; connection: McpConnection; signature: string;
	client?: Client; terminate?: () => Promise<void>;
	status: OrbitWatchStatus; subscribed: Set<string>; logLevel?: string;
	/** Watch id → why it can't work (a subscription the server refused). */
	problems: Map<string, string>;
	attempt: number; retry?: ReturnType<typeof setTimeout>; closed: boolean;
	ready?: Promise<void>;
};
/** What orbit_read shows of a server, so the Orbit can watch the right thing. */
export type OrbitServerOffers = { resources: { uri: string; name?: string; description?: string }[]; subscriptions: boolean; logAlerts: boolean; error?: string };
type Pending = { alerts: OrbitAlert[]; dropped: number; timer?: ReturnType<typeof setTimeout>; lastSent: number };

/**
 * Keeps a connection open to each MCP server an Orbit watches (OrbitWatch), separate from the chat's own connections, which
 * live only for a turn. A changed resource it subscribed to, or a log message at the watch's level, becomes an alert; alerts
 * are batched (debounceMs, then at most one wake per minIntervalMs) and sent to the Orbit's chat as one message, which wakes
 * it. While the Orbit is paused they wait. A dropped connection is retried with backoff.
 */
export class OrbitWatcher {
	private readonly sessions = new Map<string, Session>();
	private readonly pending = new Map<string, Pending>();
	private readonly offered = new Map<string, { at: number; value: OrbitServerOffers }>();
	private reconciling: Promise<void> = Promise.resolve();
	private closed = false;
	constructor(private readonly host: OrbitWatcherHost, private readonly transport: OrbitTransportFactory = defaultTransport, private readonly timing: OrbitWatcherTiming = defaultTiming) {}

	/** Connection states by connection id, for one Orbit. */
	status(orbitId: string): Record<string, OrbitWatchStatus> {
		return Object.fromEntries([...this.sessions.values()].filter(session => session.orbitId === orbitId).map(session => [session.connection.id, { ...session.status }]));
	}
	/** Why a watch can't work, if it can't. */
	problem(orbitId: string, watchId: string) {
		for (const session of this.sessions.values()) if (session.orbitId === orbitId && session.problems.has(watchId)) return session.problems.get(watchId);
		return undefined;
	}
	/**
	 * What a server offers to watch: its resources (up to 50) and whether it supports subscriptions and log alerts. Uses the
	 * open connection when there is one, or connects briefly. Kept for a minute so orbit_read doesn't restart a local server.
	 */
	async offers(orbit: Orbit, connection: McpConnection): Promise<OrbitServerOffers> {
		const key = `${orbit.id}:${connection.id}:${signature(connection)}`, cached = this.offered.get(key);
		if (cached && Date.now() - cached.at < 60_000) return cached.value;
		const list = async (client: Client): Promise<OrbitServerOffers> => {
			const capabilities = client.getServerCapabilities() ?? {};
			const listed = capabilities.resources ? await client.listResources({}, { timeout: this.timing.readMs }).catch(() => undefined) : undefined;
			return { resources: (listed?.resources ?? []).slice(0, 50).map(resource => ({ uri: resource.uri, ...resource.name && resource.name !== resource.uri ? { name: resource.name } : {}, ...resource.description ? { description: resource.description.slice(0, 200) } : {} })), subscriptions: Boolean(capabilities.resources?.subscribe), logAlerts: Boolean(capabilities.logging) };
		};
		let value: OrbitServerOffers;
		const open = this.sessions.get(`${orbit.id}:${connection.id}`)?.client;
		if (open) value = await list(open);
		else {
			const { Client } = await mcpClientSdk();
			const client = new Client({ name: "phaseo-desktop-orbits", version: "0.1.0" }, { capabilities: {} });
			let terminate: (() => Promise<void>) | undefined;
			try {
				const made = await this.transport(connection, this.host.directory(orbit));
				terminate = made.terminate;
				await client.connect(made.transport, { timeout: this.timing.readMs });
				value = await list(client);
			} catch (error) {
				value = { resources: [], subscriptions: false, logAlerts: false, error: `Could not connect: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) };
			} finally {
				await terminate?.().catch(() => undefined);
				await client.close().catch(() => undefined);
			}
		}
		this.offered.set(key, { at: Date.now(), value });
		return value;
	}

	/** Resource URIs the server lists (up to 50), to help an Orbit that named a wrong one. */
	async resources(orbitId: string, connectionId: string): Promise<string[]> {
		const client = this.sessions.get(`${orbitId}:${connectionId}`)?.client;
		if (!client?.getServerCapabilities()?.resources) return [];
		const listed = await client.listResources({}, { timeout: this.timing.readMs }).catch(() => undefined);
		return (listed?.resources ?? []).slice(0, 50).map(resource => resource.uri);
	}

	/** Brings the open connections and subscriptions in line with every Orbit's watches. Calls run one at a time. */
	reconcile(): Promise<void> {
		const next = this.reconciling.catch(() => undefined).then(() => this.apply());
		this.reconciling = next;
		return next;
	}

	private async apply() {
		if (this.closed) return;
		const wanted = new Map<string, { orbit: Orbit; connection: McpConnection; watches: OrbitWatch[] }>();
		for (const orbit of this.host.orbits()) {
			if (orbit.archived || !orbit.watches?.length) continue;
			const connections = await this.host.connections(orbit).catch(() => [] as McpConnection[]);
			for (const watch of orbit.watches) {
				const connection = connections.find(value => value.id === watch.connectionId);
				if (!connection) continue;
				const key = `${orbit.id}:${connection.id}`, entry = wanted.get(key) ?? { orbit, connection, watches: [] };
				entry.watches.push(watch); wanted.set(key, entry);
			}
		}
		for (const [key, session] of this.sessions) {
			const entry = wanted.get(key);
			if (!entry || entry.connection && signature(entry.connection) !== session.signature) await this.stop(session);
		}
		for (const [key, entry] of wanted) {
			let session = this.sessions.get(key);
			if (!session) {
				session = { key, orbitId: entry.orbit.id, connection: entry.connection, signature: signature(entry.connection), status: { state: "connecting" }, subscribed: new Set(), problems: new Map(), attempt: 0, closed: false };
				this.sessions.set(key, session);
				session.ready = this.start(session, entry.orbit);
				this.host.changed();
			}
			await session.ready;
			if (session.client) await this.subscribe(session, entry.watches);
		}
	}

	private async start(session: Session, orbit: Orbit) {
		const { Client } = await mcpClientSdk();
		const { ResourceUpdatedNotificationSchema, LoggingMessageNotificationSchema } = await mcpTypes();
		const client = new Client({ name: "phaseo-desktop-orbits", version: "0.1.0" }, { capabilities: {} });
		client.setNotificationHandler(ResourceUpdatedNotificationSchema, notification => { void this.resourceChanged(session, notification.params.uri); });
		client.setNotificationHandler(LoggingMessageNotificationSchema, notification => this.message(session, notification.params.level, notification.params.logger, notification.params.data));
		try {
			const { transport, terminate } = await this.transport(session.connection, this.host.directory(orbit));
			await client.connect(transport, { timeout: 30_000 });
			if (session.closed) { await client.close().catch(() => undefined); return; }
			client.onclose = () => { if (!session.closed && session.client === client) this.failed(session, `${session.connection.name} closed the connection.`); };
			session.client = client; session.terminate = terminate; session.attempt = 0; session.subscribed = new Set(); delete session.logLevel;
			session.status = { ...session.status, state: "connected" }; delete session.status.error;
			this.host.changed();
		} catch (error) {
			await client.close().catch(() => undefined);
			this.failed(session, error instanceof Error ? error.message : String(error));
		}
	}

	private failed(session: Session, error: string) {
		if (session.closed) return;
		session.client = undefined;
		session.status = { ...session.status, state: "failed", error: `Could not stay connected to ${session.connection.name}: ${error}`.slice(0, 500) };
		this.host.changed();
		clearTimeout(session.retry);
		const delay = this.timing.retryMs[Math.min(session.attempt, this.timing.retryMs.length - 1)];
		session.attempt++;
		session.retry = setTimeout(() => {
			if (session.closed || this.sessions.get(session.key) !== session) return;
			this.sessions.delete(session.key);
			void this.reconcile();
		}, delay);
		session.retry.unref?.();
	}

	private async subscribe(session: Session, watches: OrbitWatch[]) {
		const client = session.client!, capabilities = client.getServerCapabilities();
		session.problems.clear();
		const uris = new Set(watches.flatMap(watch => watch.kind === "resource" ? [watch.uri] : []));
		for (const watch of watches) if (watch.kind === "resource" && !capabilities?.resources?.subscribe) session.problems.set(watch.id, `${session.connection.name} doesn't send resource changes. Watch its alerts instead, or check it on a schedule.`);
		if (capabilities?.resources?.subscribe) {
			for (const uri of uris) if (!session.subscribed.has(uri)) {
				try { await client.subscribeResource({ uri }, { timeout: this.timing.readMs }); session.subscribed.add(uri); }
				catch (error) { for (const watch of watches) if (watch.kind === "resource" && watch.uri === uri) session.problems.set(watch.id, `${session.connection.name} refused to watch ${uri}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500)); }
			}
			for (const uri of [...session.subscribed]) if (!uris.has(uri)) { session.subscribed.delete(uri); await client.unsubscribeResource({ uri }, { timeout: this.timing.readMs }).catch(() => undefined); }
		}
		const messageLevels = watches.flatMap(watch => watch.kind === "messages" ? [watch.level] : []);
		const level = messageLevels.length ? messageLevels.reduce((lowest, value) => rank(value) < rank(lowest) ? value : lowest) : undefined;
		if (level && level !== session.logLevel && capabilities?.logging) {
			await client.setLoggingLevel(level as "info", { timeout: this.timing.readMs }).catch(() => undefined);
			session.logLevel = level;
		}
	}

	private watchesFor(session: Session) {
		const orbit = this.host.orbits().find(value => value.id === session.orbitId);
		return { orbit, watches: (orbit?.watches ?? []).filter(watch => watch.connectionId === session.connection.id) };
	}

	private async resourceChanged(session: Session, uri: string) {
		const { orbit, watches } = this.watchesFor(session), matched = watches.filter(watch => watch.kind === "resource" && watch.uri === uri);
		if (!orbit || !matched.length) return;
		let content: string | undefined;
		const read = await session.client?.readResource({ uri }, { timeout: this.timing.readMs }).catch(() => undefined);
		if (read) content = read.contents.map(item => "text" in item && typeof item.text === "string" ? item.text : `(${item.mimeType ?? "binary"} content)`).join("\n").slice(0, 4000) || undefined;
		this.queue(orbit, { kind: "resource", server: session.connection.name, uri, at: new Date().toISOString(), watchIds: matched.map(watch => watch.id), ...content ? { content } : {} }, session);
	}

	private message(session: Session, level: string, logger: string | undefined, data: unknown) {
		const { orbit, watches } = this.watchesFor(session), matched = watches.filter(watch => watch.kind === "messages" && rank(level) >= rank(watch.level));
		if (!orbit || !matched.length) return;
		const text = typeof data === "string" ? data : JSON.stringify(data) ?? String(data);
		this.queue(orbit, { kind: "messages", server: session.connection.name, level, ...logger ? { logger } : {}, data: text.slice(0, 4000), at: new Date().toISOString(), watchIds: matched.map(watch => watch.id) }, session);
	}

	private queue(orbit: Orbit, alert: OrbitAlert, session: Session) {
		session.status = { ...session.status, lastAlertAt: alert.at }; this.host.changed();
		const pending = this.pending.get(orbit.id) ?? { alerts: [], dropped: 0, lastSent: 0 };
		this.pending.set(orbit.id, pending);
		pending.alerts.push(alert);
		if (pending.alerts.length > pendingLimit) { pending.alerts.shift(); pending.dropped++; }
		this.schedule(orbit.id, pending, this.timing.debounceMs);
	}

	private schedule(orbitId: string, pending: Pending, after: number) {
		if (pending.timer || this.closed) return;
		const wait = Math.max(after, pending.lastSent + this.timing.minIntervalMs - Date.now());
		pending.timer = setTimeout(() => { pending.timer = undefined; void this.flush(orbitId); }, wait);
		pending.timer.unref?.();
	}

	/** Delivers what is waiting for an Orbit now (for example when it is resumed), unless it can't take it yet. */
	async flush(orbitId: string) {
		const pending = this.pending.get(orbitId), orbit = this.host.orbits().find(value => value.id === orbitId);
		if (!pending?.alerts.length || !orbit || this.closed) return;
		if (orbit.archived) { this.pending.delete(orbitId); return; }
		clearTimeout(pending.timer); pending.timer = undefined;
		const alerts = pending.alerts, dropped = pending.dropped;
		if (!await this.host.deliver(orbit, orbitAlertMessage(alerts, dropped)).catch(() => false)) return;
		pending.alerts = pending.alerts.slice(alerts.length); pending.dropped = 0; pending.lastSent = Date.now();
		if (pending.alerts.length) this.schedule(orbitId, pending, this.timing.debounceMs);
	}

	private async stop(session: Session) {
		session.closed = true; clearTimeout(session.retry); this.sessions.delete(session.key);
		const client = session.client; session.client = undefined;
		if (client) await closeMcpClient(client, session.terminate).catch(() => undefined);
		this.host.changed();
	}

	async close() {
		this.closed = true;
		for (const pending of this.pending.values()) clearTimeout(pending.timer);
		await this.reconciling.catch(() => undefined);
		await Promise.allSettled([...this.sessions.values()].map(session => this.stop(session)));
	}
}

const signature = (connection: McpConnection) => JSON.stringify(connection);
