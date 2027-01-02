import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { Client, Transport } from "@modelcontextprotocol/client";
import { closeMcpClient } from "./closeMcpClient";
import { mcpClientSdk, mcpTypes } from "./mcpSdk";
import type { McpConnection } from "../shared/mcp";
import { orbitAlertMessage, type Orbit, type OrbitAlert, type OrbitWatch, type OrbitWatchStatus } from "../shared/orbits";
import type { OrbitEventOffer } from "../shared/orchestration";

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
	/** Keeps how far an event watch has read, so it picks up from there after a restart. Ignores a watch that's gone. */
	saveCursor?(orbitId: string, watchId: string, cursor: string): void;
};
/** Makes the transport for one server; tests pass an in-memory one. */
export type OrbitTransportFactory = (connection: McpConnection, cwd: string) => Promise<{ transport: Transport; terminate?: () => Promise<void> }>;
/**
 * pollMs bounds how often an event is polled (the server suggests when, within these); heartbeatMs is what a stream asks
 * the server for, and a stream silent for three of them is opened again.
 */
export type OrbitWatcherTiming = { debounceMs: number; minIntervalMs: number; retryMs: number[]; readMs: number; pollMs?: { floor: number; fallback: number; ceiling: number }; heartbeatMs?: number };
const defaultTiming: OrbitWatcherTiming = { debounceMs: 3_000, minIntervalMs: 60_000, retryMs: [5_000, 30_000, 120_000, 600_000], readMs: 10_000 };
const defaultPollMs = { floor: 1_000, fallback: 30_000, ceiling: 600_000 }, defaultHeartbeatMs = 30_000;

/** The MCP Events extension (SEP-3415): servers that offer it list events a client can poll or stream. */
const eventsExtension = "io.modelcontextprotocol/events";
const subscriptionKey = "io.modelcontextprotocol/subscriptionId";
/** Marks an events/stream request so its notifications can be matched to the watch; taken off before it is sent. */
const watchTag = "dev.phaseo/watch";
const clientCapabilities = { extensions: { [eventsExtension]: {} } };
/** Servers on 2026-07-28 read the client's capabilities from each request. */
const requestMeta = () => ({ "io.modelcontextprotocol/clientCapabilities": clientCapabilities });
/** Errors that mean the watch itself is wrong (no such method or event, bad arguments, not allowed), so retrying won't help. */
const fatalCodes = new Set([-32601, -32602, -32023, -32024, -32026]);
const fatal = (error: unknown) => fatalCodes.has((error as { code?: number } | undefined)?.code as number);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const offersEvents = (client: Client) => Boolean((client.getServerCapabilities() as { extensions?: Record<string, unknown> } | undefined)?.extensions?.[eventsExtension]);
type EventType = { name: string; description?: string; delivery: string[]; inputSchema?: unknown };

/** The events a server lists (events/list, up to five pages). */
async function listEvents(client: Client, readMs: number): Promise<EventType[]> {
	const { ResultSchema } = await mcpTypes();
	const types: EventType[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < 5; page++) {
		const result = await client.request({ method: "events/list", params: { ...cursor ? { cursor } : {}, _meta: requestMeta() } }, ResultSchema, { timeout: readMs }) as { events?: unknown; nextCursor?: unknown };
		for (const entry of Array.isArray(result.events) ? result.events as Record<string, unknown>[] : []) {
			if (!entry || typeof entry.name !== "string") continue;
			types.push({ name: entry.name, ...typeof entry.description === "string" ? { description: entry.description } : {}, delivery: Array.isArray(entry.delivery) ? entry.delivery.filter((mode): mode is string => typeof mode === "string") : [], ...entry.inputSchema ? { inputSchema: entry.inputSchema } : {} });
		}
		if (typeof result.nextCursor !== "string") break;
		cursor = result.nextCursor;
	}
	return types;
}
/** An event as orbit_read shows it: its schema whole when small, or just the names of its arguments. */
function eventOffer(type: EventType): OrbitEventOffer {
	const schema = type.inputSchema as { properties?: Record<string, unknown> } | undefined;
	const small = schema && JSON.stringify(schema).length <= 3000;
	return { name: type.name, ...type.description ? { description: type.description.slice(0, 300) } : {}, delivery: type.delivery, ...schema?.properties && Object.keys(schema.properties).length ? { arguments: small ? schema : { properties: Object.keys(schema.properties) } } : {} };
}
/** Alerts kept for one Orbit while it can't take them; older ones are dropped and counted. */
const pendingLimit = 50;
const levels = ["debug", "info", "notice", "warning", "error", "critical", "alert", "emergency"];
const rank = (level: string) => Math.max(0, levels.indexOf(level));

async function defaultTransport(connection: McpConnection, cwd: string) {
	const { StdioClientTransport, getDefaultEnvironment, StreamableHTTPClientTransport } = await mcpClientSdk();
	// An Orbit without a project gets its folder on its first turn; a local server may start before that.
	if (connection.transport === "stdio") await mkdir(cwd, { recursive: true });
	if (connection.transport === "stdio") return { transport: new StdioClientTransport({ command: connection.executable, args: connection.arguments, cwd, env: { ...getDefaultEnvironment(), ELECTRON_RUN_AS_NODE: "1", ...connection.environment }, stderr: "ignore" }) };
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
	/** The events the server lists, once asked. */
	eventTypes?: EventType[];
	/** Event watches being polled or streamed, by watch id. */
	listeners: Map<string, Listener>;
	/** Open streams by their JSON-RPC request id (which the server's notifications carry), and by tag until sent. */
	streams: Map<string | number, Listener>; tags: Map<string, Listener>;
};
/** One event watch, polled or streamed from `cursor`. */
type Listener = {
	watchId: string; name: string; arguments?: Record<string, unknown>; signature: string; mode: "push" | "poll";
	cursor: string | null; savedCursor?: string; savedAt: number;
	/** Event ids already delivered, so a replay after a reconnect doesn't repeat them. */
	seen: string[];
	attempt: number; timer?: ReturnType<typeof setTimeout>; watchdog?: ReturnType<typeof setInterval>;
	controller?: AbortController; lastFrame: number; heartbeatMs: number;
	/** Resolves the first open of a stream: with a problem, or nothing once the server confirmed it. */
	opened?: (problem?: string) => void;
	stopped: boolean; problem?: string;
};
const eventSignature = (watch: Extract<OrbitWatch, { kind: "event" }>) => JSON.stringify([watch.name, watch.arguments ?? {}]);
/** What orbit_read shows of a server, so the Orbit can watch the right thing. */
export type OrbitServerOffers = { events?: OrbitEventOffer[]; resources: { uri: string; name?: string; description?: string }[]; subscriptions: boolean; logAlerts: boolean; error?: string };
type Pending = { alerts: OrbitAlert[]; dropped: number; timer?: ReturnType<typeof setTimeout>; lastSent: number };

/**
 * Keeps a connection open to each MCP server an Orbit watches (OrbitWatch), separate from the chat's own connections, which
 * live only for a turn. An event the server sends (MCP Events: streamed when the server can push it, polled otherwise, from
 * the cursor kept for the watch), a changed resource it subscribed to, or a log message at the watch's level becomes an alert; alerts
 * are batched (debounceMs, then at most one wake per minIntervalMs) and sent to the Orbit's chat as one message, which wakes
 * it. While the Orbit is paused they wait. A dropped connection is retried with backoff.
 */
export class OrbitWatcher {
	private readonly sessions = new Map<string, Session>();
	private readonly pending = new Map<string, Pending>();
	private readonly offered = new Map<string, { at: number; value: OrbitServerOffers }>();
	/** The latest cursor of each event watch, which outlives a reconnect. */
	private readonly cursors = new Map<string, { signature: string; cursor: string }>();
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
			const events = offersEvents(client) ? await listEvents(client, this.timing.readMs).catch(() => undefined) : undefined;
			return { ...events ? { events: events.slice(0, 50).map(eventOffer) } : {}, resources: (listed?.resources ?? []).slice(0, 50).map(resource => ({ uri: resource.uri, ...resource.name && resource.name !== resource.uri ? { name: resource.name } : {}, ...resource.description ? { description: resource.description.slice(0, 200) } : {} })), subscriptions: Boolean(capabilities.resources?.subscribe), logAlerts: Boolean(capabilities.logging) };
		};
		let value: OrbitServerOffers;
		const open = this.sessions.get(`${orbit.id}:${connection.id}`)?.client;
		if (open) value = await list(open);
		else {
			const { Client } = await mcpClientSdk();
			const client = new Client({ name: "phaseo-desktop-orbits", version: "0.1.0" }, { capabilities: clientCapabilities });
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
				session = { key, orbitId: entry.orbit.id, connection: entry.connection, signature: signature(entry.connection), status: { state: "connecting" }, subscribed: new Set(), problems: new Map(), attempt: 0, closed: false, listeners: new Map(), streams: new Map(), tags: new Map() };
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
		const client = new Client({ name: "phaseo-desktop-orbits", version: "0.1.0" }, { capabilities: clientCapabilities });
		client.fallbackNotificationHandler = async notification => this.eventNotification(session, notification);
		client.setNotificationHandler("notifications/resources/updated", notification => { void this.resourceChanged(session, notification.params.uri); });
		client.setNotificationHandler("notifications/message", notification => this.message(session, notification.params.level, notification.params.logger, notification.params.data));
		try {
			const { transport, terminate } = await this.transport(session.connection, this.host.directory(orbit));
			this.tagStreams(session, transport);
			await client.connect(transport, { timeout: 30_000 });
			if (session.closed) { await client.close().catch(() => undefined); return; }
			client.onclose = () => { if (!session.closed && session.client === client) this.failed(session, `${session.connection.name} closed the connection.`); };
			session.client = client; session.terminate = terminate; session.attempt = 0; session.subscribed = new Set(); delete session.logLevel; delete session.eventTypes;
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
		this.stopListeners(session);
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
		await this.listen(session, watches.filter((watch): watch is Extract<OrbitWatch, { kind: "event" }> => watch.kind === "event"));
	}

	/** Starts a stream or poll for each event watch that hasn't one, and stops those no longer wanted or changed. */
	private async listen(session: Session, watches: Extract<OrbitWatch, { kind: "event" }>[]) {
		const client = session.client!, server = session.connection.name;
		for (const [id, listener] of session.listeners) {
			const watch = watches.find(value => value.id === id);
			if (!watch || eventSignature(watch) !== listener.signature) { this.stopListener(session, listener); session.listeners.delete(id); }
		}
		if (!watches.length) return;
		if (!offersEvents(client)) {
			for (const watch of watches) session.problems.set(watch.id, `${server} doesn't send events (the MCP Events extension). Watch one of its resources or its alerts instead.`);
			return;
		}
		if (!session.eventTypes) {
			try { session.eventTypes = await listEvents(client, this.timing.readMs); }
			catch (error) { for (const watch of watches) session.problems.set(watch.id, `Could not list ${server}'s events: ${errorText(error)}`.slice(0, 500)); return; }
		}
		for (const watch of watches) {
			const running = session.listeners.get(watch.id);
			if (running) { if (running.problem) session.problems.set(watch.id, running.problem); continue; }
			const type = session.eventTypes.find(value => value.name === watch.name);
			if (!type) { session.problems.set(watch.id, `${server} doesn't offer an event called ${watch.name}. It offers: ${session.eventTypes.map(value => value.name).join(", ") || "none"}.`.slice(0, 1000)); continue; }
			const mode = type.delivery.includes("push") ? "push" : type.delivery.includes("poll") ? "poll" : undefined;
			if (!mode) { session.problems.set(watch.id, `${server} only sends ${watch.name} to a web address (a webhook), which Phaseo on this computer can't receive yet. Watch another event, a resource or its alerts instead.`); continue; }
			const signature = eventSignature(watch), kept = this.cursors.get(watch.id);
			const cursor = kept?.signature === signature ? kept.cursor : watch.cursor ?? null;
			const listener: Listener = { watchId: watch.id, name: watch.name, ...watch.arguments ? { arguments: watch.arguments } : {}, signature, mode, cursor, ...cursor ? { savedCursor: cursor } : {}, savedAt: Date.now(), seen: [], attempt: 0, lastFrame: Date.now(), heartbeatMs: this.timing.heartbeatMs ?? defaultHeartbeatMs, stopped: false };
			session.listeners.set(watch.id, listener);
			// The first poll, or the stream's confirmation, is awaited so a wrong event or argument reaches orbit_watch now.
			const problem = await (mode === "push" ? this.stream(session, listener) : this.poll(session, listener));
			if (problem) session.problems.set(watch.id, problem);
		}
	}

	/** Lets a stream's notifications be matched to it: the tag on an events/stream request becomes its JSON-RPC id. */
	private tagStreams(session: Session, transport: Transport) {
		const send = transport.send.bind(transport);
		transport.send = (message, options) => {
			const request = message as { method?: string; id?: string | number; params?: { _meta?: Record<string, unknown> } };
			const tag = request.method === "events/stream" ? request.params?._meta?.[watchTag] : undefined;
			if (typeof tag !== "string" || request.id === undefined) return send(message, options);
			const listener = session.tags.get(tag);
			if (listener) session.streams.set(request.id, listener);
			const { [watchTag]: _tag, ...meta } = request.params!._meta!;
			return send({ ...message, params: { ...request.params, _meta: meta } } as typeof message, options);
		};
	}

	private later(listener: Listener, run: () => void, delay: number) {
		clearTimeout(listener.timer);
		if (listener.stopped) return;
		listener.timer = setTimeout(run, delay);
		listener.timer.unref?.();
	}

	/** A watch that can't work: kept as its problem, not retried. */
	private refused(session: Session, listener: Listener, problem: string) {
		listener.stopped = true; listener.problem = problem.slice(0, 1000);
		session.problems.set(listener.watchId, listener.problem);
		this.host.changed();
		return listener.problem;
	}

	/** One events/poll, then the next when the server suggests (at once while it has more). */
	private async poll(session: Session, listener: Listener): Promise<string | undefined> {
		const client = session.client, bounds = this.timing.pollMs ?? defaultPollMs;
		if (!client || listener.stopped) return undefined;
		const { ResultSchema } = await mcpTypes();
		try {
			const result = await client.request({ method: "events/poll", params: { name: listener.name, ...listener.arguments ? { arguments: listener.arguments } : {}, cursor: listener.cursor, maxEvents: 50, _meta: requestMeta() } }, ResultSchema, { timeout: this.timing.readMs }) as Record<string, unknown>;
			if (listener.stopped || session.client !== client) return undefined;
			listener.attempt = 0;
			const events = Array.isArray(result.events) ? result.events : [];
			if (result.truncated === true && listener.cursor !== null) this.skipped(session, listener);
			for (const event of events) this.event(session, listener, event);
			this.advance(session, listener, result.cursor, events.length > 0);
			const suggested = typeof result.nextPollMs === "number" && Number.isFinite(result.nextPollMs) ? result.nextPollMs : bounds.fallback;
			this.later(listener, () => void this.poll(session, listener), result.hasMore === true ? bounds.floor : Math.min(bounds.ceiling, Math.max(bounds.floor, suggested)));
			return undefined;
		} catch (error) {
			if (listener.stopped || session.client !== client) return undefined;
			if (fatal(error)) return this.refused(session, listener, `${session.connection.name} refused to send ${listener.name}: ${errorText(error)}`);
			this.later(listener, () => void this.poll(session, listener), this.timing.retryMs[Math.min(listener.attempt++, this.timing.retryMs.length - 1)]);
			return undefined;
		}
	}

	/**
	 * Opens an events/stream, which stays open while events arrive as notifications. Resolves once the server confirms it
	 * (or refuses it, or after readMs without a word). A stream that ends, drops or goes quiet is opened again from its cursor.
	 */
	private stream(session: Session, listener: Listener): Promise<string | undefined> {
		const client = session.client;
		if (!client || listener.stopped) return Promise.resolve(undefined);
		const opened = new Promise<string | undefined>(resolve => { listener.opened = problem => { listener.opened = undefined; resolve(problem); }; });
		const waiting = setTimeout(() => listener.opened?.(), this.timing.readMs);
		const controller = new AbortController(), tag = randomUUID();
		listener.controller = controller; listener.lastFrame = Date.now();
		session.tags.set(tag, listener);
		const requested = this.timing.heartbeatMs ?? defaultHeartbeatMs;
		clearInterval(listener.watchdog);
		listener.watchdog = setInterval(() => { if (Date.now() - listener.lastFrame > 3 * listener.heartbeatMs) controller.abort(); }, requested);
		listener.watchdog.unref?.();
		void mcpTypes().then(({ ResultSchema }) => client.request({ method: "events/stream", params: { name: listener.name, ...listener.arguments ? { arguments: listener.arguments } : {}, cursor: listener.cursor, heartbeatMs: requested, _meta: { ...requestMeta(), [watchTag]: tag } } }, ResultSchema, { signal: controller.signal, timeout: 86_400_000 }))
			.then(() => undefined, (error: unknown) => error ?? new Error("The stream failed."))
			.then(error => {
				clearTimeout(waiting); clearInterval(listener.watchdog);
				session.tags.delete(tag);
				for (const [id, value] of session.streams) if (value === listener) session.streams.delete(id);
				if (listener.stopped || session.closed || session.client !== client) { listener.opened?.(listener.problem); return; }
				if (error && fatal(error)) { listener.opened?.(this.refused(session, listener, `${session.connection.name} refused to send ${listener.name}: ${errorText(error)}`)); return; }
				listener.opened?.();
				// Ended by the server, dropped or gone quiet: open it again from where it got to.
				const delay = error ? this.timing.retryMs[Math.min(listener.attempt++, this.timing.retryMs.length - 1)] : (this.timing.pollMs ?? defaultPollMs).floor;
				this.later(listener, () => void this.stream(session, listener), delay);
			});
		return opened;
	}

	/** What a stream sends: confirmed, an event, a heartbeat, or ended by the server. */
	private eventNotification(session: Session, notification: { method: string; params?: Record<string, unknown> }) {
		if (notification.method === "notifications/events/list_changed") { delete session.eventTypes; this.offered.clear(); void this.reconcile(); return; }
		if (!notification.method.startsWith("notifications/events/")) return;
		const params = notification.params ?? {}, id = (params._meta as Record<string, unknown> | undefined)?.[subscriptionKey];
		const listener = typeof id === "string" || typeof id === "number" ? session.streams.get(id) : undefined;
		if (!listener || listener.stopped) return;
		listener.lastFrame = Date.now();
		switch (notification.method) {
			case "notifications/events/active":
				if (typeof params.heartbeatMs === "number" && params.heartbeatMs > 0) listener.heartbeatMs = params.heartbeatMs;
				listener.attempt = 0;
				if (params.truncated === true && listener.cursor !== null) this.skipped(session, listener);
				this.advance(session, listener, params.cursor);
				listener.opened?.();
				return;
			case "notifications/events/event": this.event(session, listener, params); return;
			case "notifications/events/heartbeat": this.advance(session, listener, params.cursor); return;
			case "notifications/events/terminated": {
				const error = params.error as { message?: string; data?: { reason?: string } } | undefined;
				const problem = this.refused(session, listener, `${session.connection.name} stopped sending ${listener.name}: ${[error?.message, error?.data?.reason].filter(Boolean).join(", ") || "no reason given"}.`);
				listener.controller?.abort(); listener.opened?.(problem);
				return;
			}
		}
	}

	private event(session: Session, listener: Listener, raw: unknown) {
		const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
		const eventId = typeof value.eventId === "string" ? value.eventId : undefined;
		if (eventId) {
			if (listener.seen.includes(eventId)) return;
			listener.seen.push(eventId);
			if (listener.seen.length > 500) listener.seen.shift();
		}
		const { orbit, watches } = this.watchesFor(session);
		if (orbit && watches.some(watch => watch.id === listener.watchId)) {
			const data = value.data === undefined ? "" : typeof value.data === "string" ? value.data : JSON.stringify(value.data) ?? String(value.data);
			this.queue(orbit, { kind: "event", server: session.connection.name, name: typeof value.name === "string" ? value.name : listener.name, data: data.slice(0, 4000), at: typeof value.timestamp === "string" ? value.timestamp : new Date().toISOString(), watchIds: [listener.watchId] }, session);
		}
		this.advance(session, listener, value.cursor, true);
	}

	/** The server skipped events (too many, or older than it keeps): the Orbit is told, so it can check for itself. */
	private skipped(session: Session, listener: Listener) {
		const { orbit } = this.watchesFor(session);
		if (orbit) this.queue(orbit, { kind: "event", server: session.connection.name, name: listener.name, data: "Some events were skipped (too many at once, or older than the server keeps). Check the server directly for anything missed.", at: new Date().toISOString(), watchIds: [listener.watchId] }, session);
	}

	/** Moves the watch's cursor on; saved at once after events, otherwise at most once a minute. */
	private advance(session: Session, listener: Listener, cursor: unknown, now = false) {
		if (typeof cursor !== "string" || !cursor || cursor === listener.cursor) return;
		listener.cursor = cursor;
		this.cursors.set(listener.watchId, { signature: listener.signature, cursor });
		if (now || Date.now() - listener.savedAt >= 60_000) this.saveCursor(session, listener);
	}
	private saveCursor(session: Session, listener: Listener) {
		if (!listener.cursor || listener.cursor === listener.savedCursor) return;
		listener.savedCursor = listener.cursor; listener.savedAt = Date.now();
		try { this.host.saveCursor?.(session.orbitId, listener.watchId, listener.cursor); } catch { /* The watch was removed meanwhile. */ }
	}

	private stopListener(session: Session, listener: Listener) {
		listener.stopped = true;
		clearTimeout(listener.timer); clearInterval(listener.watchdog);
		listener.controller?.abort();
		listener.opened?.(listener.problem);
		this.saveCursor(session, listener);
	}
	private stopListeners(session: Session) {
		for (const listener of session.listeners.values()) this.stopListener(session, listener);
		session.listeners.clear(); session.streams.clear(); session.tags.clear();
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

	/** An alert from outside the MCP servers (a webhook), batched and held like theirs. */
	alert(orbit: Orbit, alert: OrbitAlert) { this.queue(orbit, alert); }

	private queue(orbit: Orbit, alert: OrbitAlert, session?: Session) {
		if (session) { session.status = { ...session.status, lastAlertAt: alert.at }; this.host.changed(); }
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
		pending.alerts = []; pending.dropped = 0;
		if (!await this.host.deliver(orbit, orbitAlertMessage(alerts, dropped)).catch(() => false)) {
			// Put the unsent batch back ahead of anything that arrived while delivery was pending.
			const merged = [...alerts, ...pending.alerts], overflow = Math.max(0, merged.length - pendingLimit);
			pending.alerts = overflow ? merged.slice(overflow) : merged;
			pending.dropped = dropped + pending.dropped + overflow;
			return;
		}
		pending.lastSent = Date.now();
		if (pending.alerts.length) this.schedule(orbitId, pending, this.timing.debounceMs);
	}

	private async stop(session: Session) {
		session.closed = true; clearTimeout(session.retry); this.sessions.delete(session.key);
		this.stopListeners(session);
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
