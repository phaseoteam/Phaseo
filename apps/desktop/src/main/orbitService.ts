import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { WorkspaceRuntime } from "./workspaceRuntime";
import type { OrbitAgentTools, OrbitAsk, OrbitPlanUpdate, OrbitServer, OrbitWatchRequest } from "../shared/orchestration";
import { checkInLabel, defaultOrbitAvatar, eventArguments, orbitAvatarOf, validateOrbitCommand, orbitAnswerMessage, orbitLimits, orbitPrompt, orbitTeammateMessage, watchLabel, type Orbit, type OrbitCommand, type OrbitCreate, type OrbitRequest, type OrbitWatchInput } from "../shared/orbits";
import { mcpInOrbitScope, type McpConnection } from "../shared/mcp";
import type { Task } from "../shared/workspace";
import { OrbitWatcher, type OrbitTransportFactory, type OrbitWatcherTiming } from "./orbitWatcher";

const now = () => new Date().toISOString();
const busy = (task: Task) => task.status === "running" || task.status === "waiting";
/** What sent a webhook, from the headers services set, for the Orbit to read first. */
function webhookSource(headers: Record<string, string>) {
	if (headers["x-github-event"]) return `GitHub ${headers["x-github-event"]}`;
	if (headers["x-gitlab-event"]) return `GitLab ${headers["x-gitlab-event"]}`;
	if (headers["linear-event"]) return `Linear ${headers["linear-event"]}`;
	if (headers["stripe-signature"]) return "Stripe";
	if (headers["x-slack-signature"]) return "Slack";
	if (headers["x-mcp-subscription-id"]) return "MCP event";
	if (headers["x-event-type"]) return headers["x-event-type"].slice(0, 80);
	return undefined;
}
/** How many messages one Orbit may send other Orbits in an hour, so two Orbits can't keep each other awake. */
const teammateMessagesPerHour = 30;

/**
 * Orbits (shared/orbits.ts) over the workspace runtime: creating one makes its home chat, the person's commands change it, and
 * its home chat gets the Orbit's tools and state. Everything else (workers, their delivered results, scheduled runs posted in
 * the chat, watched pull requests) is the runtime's own orchestration.
 */
export class OrbitService {
	onChange: () => void = () => {};
	/** An Orbit asked the person for something (an alert, unless the person muted that Orbit). */
	onRequest: (orbit: Orbit, request: OrbitRequest) => void = () => {};
	private readonly sent = new Map<string, number[]>();
	/** Connections to the MCP servers Orbits watch, and the alerts they raise. */
	readonly watcher: OrbitWatcher;
	/**
	 * Phaseo Connect, for webhook addresses: the address for a token, why one can't be made now (Connect off), and a way
	 * to tell the relay the Orbits' inboxes changed. Unset where there is no Connect (tests, or before it starts).
	 */
	inboxHost?: { url: (token: string) => string; unavailable: () => string | undefined; changed: () => void };
	constructor(private readonly runtime: WorkspaceRuntime, options: { mcpTransport?: OrbitTransportFactory; watchTiming?: OrbitWatcherTiming } = {}) {
		runtime.orbitTools = taskId => this.agentTools(taskId);
		runtime.orbitPrompt = task => this.prompt(task);
		runtime.orbitHeld = taskId => Boolean(this.store.forTask(taskId)?.paused);
		runtime.onMcpChange = () => { void this.watcher.reconcile(); };
		this.watcher = new OrbitWatcher({
			orbits: () => this.store.list(),
			connections: async orbit => (await this.runtime.resolvedMcpConnections(orbit.projectId, undefined, undefined, orbit.id)).filter(connection => this.usable(connection, orbit)),
			directory: orbit => this.runtime.chatDirectory(this.runtime.store.getTask(orbit.homeTaskId)),
			deliver: async (orbit, text) => {
				const current = this.store.get(orbit.id);
				if (current.archived) return true;
				if (current.paused) return false;
				await this.send(current, text);
				return true;
			},
			changed: () => this.onChange(),
			// Not a change the renderer shows, so no onChange.
			saveCursor: (orbitId, watchId, cursor) => {
				if (!this.store.list().some(value => value.id === orbitId)) return;
				this.store.update(orbitId, value => { const watch = value.watches?.find(item => item.id === watchId); if (watch) watch.cursor = cursor; });
			},
		}, options.mcpTransport, options.watchTiming);
		void this.watcher.reconcile();
	}
	private get store() { return this.runtime.store.orbits; }
	/** The Orbits, with the state of the servers they watch. */
	list() {
		return this.store.list().map(orbit => {
			const status = this.watcher.status(orbit.id), url = orbit.inbox && this.inboxHost?.url(orbit.inbox.token);
			return { ...orbit, ...Object.keys(status).length ? { watchStatus: status } : {}, ...url ? { inboxUrl: url } : {} };
		});
	}

	/** The webhook inboxes the relay should take, by id and the SHA-256 of their token. Archived Orbits' are left out. */
	inboxes() {
		return this.store.list().flatMap(orbit => orbit.inbox && !orbit.archived ? [{ inboxId: orbit.inbox.id, tokenHash: createHash("sha256").update(orbit.inbox.token).digest("hex") }] : []);
	}
	/** A webhook from the relay: an alert for its Orbit, held while paused like a server's. True once it's taken (or its Orbit is gone). */
	deliverInbox(delivery: { inboxId: string; receivedAt: number; headers: Record<string, string>; body: string }) {
		const orbit = this.store.list().find(value => value.inbox?.id === delivery.inboxId);
		if (!orbit || orbit.archived) return true;
		const at = new Date(delivery.receivedAt).toISOString();
		this.store.update(orbit.id, value => { if (value.inbox) value.inbox.lastAt = at; });
		this.watcher.alert(orbit, { kind: "webhook", server: "Webhook", at, watchIds: [], data: delivery.body.slice(0, 4000), ...webhookSource(delivery.headers) ? { source: webhookSource(delivery.headers) } : {} });
		this.onChange();
		return true;
	}
	close() { this.runtime.orbitTools = undefined; this.runtime.orbitPrompt = undefined; this.runtime.orbitHeld = undefined; this.runtime.onMcpChange = undefined; return this.watcher.close(); }

	/** An MCP server this Orbit can use: on, not the per-turn orchestration server, and for every chat, its project or itself. */
	private usable(connection: McpConnection, orbit: Pick<Orbit, "id" | "projectId">) { return connection.enabled && !connection.archived && !connection.orchestration && mcpInOrbitScope(connection, orbit.projectId, orbit.id); }
	private servers(orbit: Pick<Orbit, "id" | "projectId">) { return this.runtime.store.getMcpConnections().filter(connection => this.usable(connection, orbit)); }

	/** Adds a watch after checking the server is one this Orbit can use; the same watch twice is one watch. */
	private async addWatch(orbit: Orbit, input: OrbitWatchInput) {
		const server = this.servers(orbit).find(connection => connection.id === input.connectionId);
		if (!server) throw new Error("That MCP server is not connected to this Orbit, or is turned off.");
		const { result: watch } = this.store.update(orbit.id, value => {
			const watches = value.watches ?? [];
			const same = watches.find(item => item.connectionId === input.connectionId && item.kind === input.kind && (input.kind === "resource" ? item.kind === "resource" && item.uri === input.uri : input.kind === "event" ? item.kind === "event" && item.name === input.name : true));
			if (same) {
				// Other arguments are another stream of events, so it starts from now rather than the old position.
				if (same.kind === "event" && input.kind === "event" && JSON.stringify(same.arguments ?? {}) !== JSON.stringify(input.arguments ?? {})) { delete same.cursor; delete same.arguments; }
				Object.assign(same, input);
				return same;
			}
			if (watches.length >= orbitLimits.watches) throw new Error(`An Orbit watches at most ${orbitLimits.watches} things. Remove one first.`);
			const created = { ...input, id: randomUUID().slice(0, 8), createdAt: now() };
			value.watches = [...watches, created];
			return created;
		});
		await this.watcher.reconcile();
		return { watch, server };
	}
	private removeWatch(orbit: Orbit, watchId: string) {
		this.store.update(orbit.id, value => {
			if (!value.watches?.some(item => item.id === watchId)) throw new Error(`No watch ${watchId}.`);
			value.watches = value.watches.filter(item => item.id !== watchId);
			if (!value.watches.length) delete value.watches;
		});
		void this.watcher.reconcile();
	}

	async command(command: OrbitCommand): Promise<{ orbits: Orbit[]; homeTaskId?: string }> {
		if (command.type === "create") { const orbit = await this.create(command); return { orbits: this.list(), homeTaskId: orbit.homeTaskId }; }
		const orbit = this.store.get(command.id);
		switch (command.type) {
			case "update": await this.applyUpdate(orbit, command, true); break;
			case "answer": {
				const { result: request } = this.store.update(orbit.id, value => {
					const found = value.requests.find(item => item.id === command.requestId);
					if (!found) throw new Error("This request no longer exists.");
					if (found.status !== "open") throw new Error("This request has already been answered or dismissed.");
					found.status = "answered"; found.answer = command.answer; found.resolvedAt = now(); delete found.snoozedUntil;
					return found;
				});
				await this.send(orbit, orbitAnswerMessage(request, command.answer), true);
				break;
			}
			case "dismiss": this.store.update(orbit.id, value => { const found = value.requests.find(item => item.id === command.requestId); if (found && found.status === "open") { found.status = "dismissed"; found.resolvedAt = now(); } }); break;
			case "snooze": this.store.update(orbit.id, value => { const found = value.requests.find(item => item.id === command.requestId); if (found && found.status === "open") found.snoozedUntil = command.until; }); break;
			case "remember": this.store.update(orbit.id, value => this.addMemory(value, command.text)); break;
			case "watch": await this.addWatch(orbit, command.watch); break;
			case "unwatch": this.removeWatch(orbit, command.watchId); break;
			case "inbox-create": {
				const reason = this.inboxHost ? this.inboxHost.unavailable() : "Webhook addresses need Phaseo Connect, which isn't running.";
				if (reason) throw new Error(reason);
				this.store.update(orbit.id, value => { value.inbox = { id: randomUUID().replace(/-/g, "").slice(0, 16), token: randomBytes(32).toString("base64url"), createdAt: now() }; });
				this.inboxHost?.changed();
				break;
			}
			case "inbox-remove": this.store.update(orbit.id, value => { delete value.inbox; }); this.inboxHost?.changed(); break;
			case "forget": this.store.update(orbit.id, value => { value.memory = value.memory.filter(item => item.id !== command.memoryId); }); break;
			case "pause": {
				this.store.update(orbit.id, value => { value.paused = true; });
				const home = this.runtime.store.getTask(orbit.homeTaskId);
				if (busy(home)) await this.runtime.command({ type: "cancel", id: home.id });
				break;
			}
			case "resume": {
				const { orbit: resumed } = this.store.update(orbit.id, value => { delete value.paused; });
				const home = this.runtime.store.getTask(orbit.homeTaskId);
				// Results delivered while it was paused wait in its queue.
				if (!busy(home) && home.queue.length) await this.runtime.command({ type: "resume", id: home.id });
				else await this.send(resumed, "The person resumed this Orbit. Check on your workers and carry on.");
				// Alerts from its servers waited while it was paused.
				await this.watcher.flush(orbit.id);
				break;
			}
			case "recycle": {
				const home = this.runtime.store.getTask(orbit.homeTaskId);
				if (busy(home)) throw new Error("Wait for the Orbit's turn to finish, or stop it, before recycling.");
				this.runtime.recycleSession(home.id);
				this.store.update(orbit.id, value => { value.recycledAt = now(); });
				break;
			}
			case "make-primary": case "unmake-primary": this.setPrimary(command.type === "make-primary" ? orbit.id : undefined, orbit.id); break;
			case "archive": case "unarchive": {
				this.store.update(orbit.id, value => { if (command.type === "archive") { value.archived = true; delete value.primary; } else delete value.archived; });
				await this.runtime.command({ type: "update-task", id: orbit.homeTaskId, archived: command.type === "archive" });
				// An archived Orbit keeps its watches and webhook address, but no connections, and the address stops taking webhooks.
				await this.watcher.reconcile();
				if (this.store.get(orbit.id).inbox) this.inboxHost?.changed();
				break;
			}
		}
		this.onChange();
		return { orbits: this.list() };
	}

	/** Applies a change to an Orbit. From the person, a new check-in is announced to the Orbit; from the Orbit itself (orbit_customise) it isn't. */
	private async applyUpdate(orbit: Orbit, command: Extract<OrbitCommand, { type: "update" }>, fromPerson: boolean) {
		this.store.update(orbit.id, value => {
			if (command.name !== undefined) value.name = command.name;
			if (command.avatar !== undefined) value.avatar = command.avatar;
			if (command.personality !== undefined) { if (command.personality === null) delete value.personality; else value.personality = command.personality; }
			if (command.autonomy !== undefined) value.autonomy = command.autonomy;
			if (command.rules !== undefined) { if (command.rules.length) value.rules = command.rules; else delete value.rules; }
			if (command.checkIn !== undefined) value.checkIn = command.checkIn;
			if (command.notify !== undefined) { if (command.notify) delete value.notify; else value.notify = false; }
			if (command.goal !== undefined) value.goal = command.goal;
			if (command.instructions !== undefined) value.instructions = command.instructions;
			if (command.workers !== undefined) { if (command.workers === null) delete value.workers; else value.workers = command.workers; }
		});
		if (command.name !== undefined) await this.runtime.command({ type: "update-task", id: orbit.homeTaskId, title: command.name });
		// The check-in is a scheduled task the Orbit keeps, so it hears about a change at once. Personality, autonomy and rules go with every turn.
		if (fromPerson && command.checkIn !== undefined && checkInLabel(command.checkIn) !== checkInLabel(orbit.checkIn)) await this.send(orbit, command.checkIn.cadence === "off"
			? "The person turned off your regular check-in. Delete the scheduled task you keep for it, if any."
			: `The person set your regular check-in to: ${checkInLabel(command.checkIn)} (their local time). Create or update the one scheduled task you keep for it (schedule_task with postInThisChat), and delete any other check-in schedule.`);
		// A new goal or new instructions reach the Orbit at once; renaming and worker defaults show in its next state block.
		if (command.goal !== undefined || (command.instructions !== undefined && command.instructions !== orbit.instructions)) await this.send(orbit, `The person changed this Orbit's ${command.goal !== undefined ? "job" : "instructions"}. ${command.goal !== undefined ? `New job:\n\n${command.goal}` : `New instructions:\n\n${command.instructions || "(none)"}`}\n\nAdjust the plan if it needs to change.`);
	}

	private async create(command: OrbitCreate) {
		const id = randomUUID(), at = now();
		const home = this.runtime.createThread({ type: "create-task", harness: command.lead.harness, model: command.lead.model, mode: "code", permissionMode: "full-access",
			...command.projectId ? { projectId: command.projectId } : {}, ...command.lead.accountId ? { accountId: command.lead.accountId } : {},
			...command.lead.modelOptions ? { modelOptions: command.lead.modelOptions } : {}, ...command.lead.reasoningEffort ? { reasoningEffort: command.lead.reasoningEffort } : {}, ...command.lead.serviceTier ? { serviceTier: command.lead.serviceTier } : {} }, command.name);
		const orbit: Orbit = { id, name: command.name, avatar: command.avatar ?? defaultOrbitAvatar, ...command.personality ? { personality: command.personality } : {}, goal: command.goal ?? "", instructions: command.instructions ?? "", homeTaskId: home.id, ...command.projectId ? { projectId: command.projectId } : {}, ...command.workers ? { workers: command.workers } : {}, plan: [], memory: [], requests: [], createdAt: at, updatedAt: at };
		this.store.put(orbit);
		const task = this.runtime.store.getTask(home.id); task.orbitId = id; this.runtime.store.saveTask(task);
		// The first Orbit is the primary one unless the person says otherwise.
		if (command.primary || !this.list().some(value => value.primary && !value.archived && value.id !== id)) this.setPrimary(id);
		// Like a new teammate, it waits for the person to tell it its job; a job given up front starts it at once.
		if (command.goal) await this.runtime.command({ type: "send", id: home.id, text: command.goal });
		this.onChange();
		return orbit;
	}

	/** Makes one Orbit the primary one (none when `id` is undefined, which clears only `clear`). */
	private setPrimary(id: string | undefined, clear?: string) {
		for (const value of this.list()) {
			const primary = id !== undefined && value.id === id;
			if (Boolean(value.primary) === primary || (id === undefined && value.id !== clear)) continue;
			this.store.update(value.id, next => { if (primary) next.primary = true; else delete next.primary; });
		}
	}

	/** What orbit_read and orbit_customise show of the Orbit's own settings. */
	private profile(orbit: Orbit) {
		return { name: orbit.name, picture: orbitAvatarOf(orbit.avatar), personality: orbit.personality ?? null, autonomy: orbit.autonomy ?? "balanced", rules: orbit.rules ?? [], checkIn: orbit.checkIn ?? { cadence: "off", time: "09:00" }, alerts: orbit.notify !== false };
	}

	private teammates(orbit: Orbit) { return this.list().filter(value => value.id !== orbit.id && !value.archived); }

	/** Sends a message to the home chat on the Orbit's behalf; a paused Orbit only gets the person's own answers. */
	private async send(orbit: Orbit, text: string, fromPerson = false) {
		if (orbit.archived || (orbit.paused && !fromPerson)) return;
		await this.runtime.command({ type: "send", id: orbit.homeTaskId, text });
	}

	private addMemory(orbit: Orbit, text: string) {
		const value = text.trim();
		if (!value || value.length > orbitLimits.memoryText) throw new Error(`A memory is 1 to ${orbitLimits.memoryText} characters.`);
		const existing = orbit.memory.find(item => item.text === value);
		if (existing) return existing.id;
		if (orbit.memory.length >= orbitLimits.memoryItems) throw new Error(`This Orbit already has ${orbitLimits.memoryItems} memories. Remove ones that are no longer true with orbit_forget, or merge several into one.`);
		const id = randomUUID().slice(0, 8);
		orbit.memory.push({ id, text: value, createdAt: now() });
		return id;
	}

	/** The block appended to a home-chat turn: in full when the harness starts a fresh session (new, recycled, handed off). */
	prompt(task: Task): string | undefined {
		if (!task.orbitId) return undefined;
		const orbit = this.store.forTask(task.id);
		if (!orbit || orbit.archived) return undefined;
		const accounts = this.runtime.store.getAccounts();
		return orbitPrompt(orbit, { full: !task.nativeSessionId, accountName: accountId => accounts.find(account => account.id === accountId)?.name, teammates: this.teammates(orbit), servers: this.servers(orbit).map(server => ({ id: server.id, name: server.name })) });
	}

	agentTools(taskId: string): OrbitAgentTools | undefined {
		const orbit = this.store.forTask(taskId);
		if (!orbit || orbit.archived) return undefined;
		const update = <T>(change: (value: Orbit) => T) => { const { result } = this.store.update(orbit.id, change); this.onChange(); return result; };
		return {
			read: async () => {
				const value = this.store.get(orbit.id), servers = this.servers(value), status = this.watcher.status(value.id);
				// What each server offers to watch, so the Orbit can pick a resource instead of guessing one.
				const resolved = await this.runtime.resolvedMcpConnections(value.projectId, undefined, undefined, value.id).catch(() => []);
				const offers = new Map(await Promise.all(servers.map(async server => { const connection = resolved.find(item => item.id === server.id && item.enabled); return [server.id, connection ? await this.watcher.offers(value, connection) : undefined] as const; })));
				const serverName = (id: string) => servers.find(server => server.id === id)?.name ?? "(removed or turned off)";
				return { name: value.name, primary: Boolean(value.primary), job: value.goal, profile: this.profile(value), instructions: value.instructions, plan: value.plan, memory: value.memory, requests: value.requests,
					teammates: this.teammates(value).map(other => ({ name: other.name, job: other.goal, primary: Boolean(other.primary), paused: Boolean(other.paused), homeThreadId: other.homeTaskId })),
					servers: servers.map((server): OrbitServer => ({ name: server.name, scope: server.orbitId ? "this Orbit" : server.projectId ? "project" : "all", status: status[server.id]?.state ?? "not watched", ...status[server.id]?.error ? { error: status[server.id].error } : {}, ...offers.get(server.id) ? { offers: offers.get(server.id) } : {} })),
					watches: (value.watches ?? []).map(watch => ({ ...watch, server: serverName(watch.connectionId), ...this.watcher.problem(value.id, watch.id) ? { problem: this.watcher.problem(value.id, watch.id) } : {} })) };
			},
			watch: async (request: OrbitWatchRequest) => {
				const current = this.store.get(orbit.id), servers = this.servers(current), name = request.server.trim().toLowerCase();
				const server = servers.find(connection => connection.name.toLowerCase() === name);
				if (!server) throw new Error(`No MCP server named "${request.server}" is connected to you. Connected: ${servers.map(connection => connection.name).join(", ") || "none (the person adds them in your details, under Connections)"}.`);
				const note = request.note ? { note: request.note } : {};
				const input: OrbitWatchInput = request.event ? { connectionId: server.id, kind: "event", name: request.event, ...eventArguments(request.arguments), ...note } : request.uri ? { connectionId: server.id, kind: "resource", uri: request.uri, ...note } : { connectionId: server.id, kind: "messages", level: request.level ?? "warning", ...note };
				const { watch } = await this.addWatch(current, input);
				this.onChange();
				const status = this.watcher.status(current.id)[server.id], problem = this.watcher.problem(current.id, watch.id);
				if (status?.state === "failed") return { id: watch.id, watching: watchLabel(watch, server.name), note: `Saved, but ${status.error ?? "the server could not be reached"} Phaseo keeps retrying.` };
				if (problem) {
					const known = input.kind === "resource" ? await this.watcher.resources(current.id, server.id) : [];
					this.removeWatch(current, watch.id); this.onChange();
					throw new Error(`${problem}${known.length ? ` Resources it lists: ${known.join(", ")}.` : ""}`);
				}
				// Log alerts only cover warnings and errors: point at the events, or resources, that say when something new arrives.
				if (input.kind === "messages") {
					const connection = (await this.runtime.resolvedMcpConnections(current.projectId, undefined, undefined, current.id).catch(() => [])).find(item => item.id === server.id && item.enabled);
					const offers = connection ? await this.watcher.offers(current, connection).catch(() => undefined) : undefined;
					if (offers?.events?.length) return { id: watch.id, watching: watchLabel(watch, server.name), note: `This only wakes you for the server's ${input.level} messages. To be woken when something happens (new mail, a new item), also watch one of its events with event: ${offers.events.slice(0, 10).map(event => event.name).join(", ")}.` };
					if (offers?.subscriptions && offers.resources.length) return { id: watch.id, watching: watchLabel(watch, server.name), note: `This only wakes you for the server's ${input.level} messages. To be woken when something changes (new mail, a new item), also watch one of its resources with uri: ${offers.resources.slice(0, 10).map(resource => resource.name ? `${resource.uri} (${resource.name})` : resource.uri).join(", ")}.` };
				}
				return { id: watch.id, watching: watchLabel(watch, server.name) };
			},
			unwatch: (id: string) => { this.removeWatch(this.store.get(orbit.id), id); this.onChange(); return { id, removed: true as const }; },
			customise: async (raw: Record<string, unknown>) => {
				const { picture, alerts, ...rest } = raw;
				const rules = Array.isArray(rest.rules) ? rest.rules.map(rule => ({ id: randomUUID().slice(0, 8), ...rule as object })) : rest.rules;
				const command = validateOrbitCommand({ type: "update", id: orbit.id, ...rest, ...rules !== undefined ? { rules } : {}, ...picture !== undefined ? { avatar: picture } : {}, ...alerts !== undefined ? { notify: alerts } : {} });
				if (command.type !== "update") throw new Error("Invalid change.");
				const changed = (["name", "avatar", "personality", "autonomy", "rules", "checkIn", "notify"] as const).filter(key => command[key] !== undefined).map(key => key === "avatar" ? "picture" : key === "notify" ? "alerts" : key);
				if (!changed.length) throw new Error("Pass at least one thing to change.");
				const before = this.store.get(orbit.id);
				await this.applyUpdate(before, command, false);
				this.onChange();
				const checkIn = command.checkIn && checkInLabel(command.checkIn) !== checkInLabel(before.checkIn) ? command.checkIn : undefined;
				return { changed, profile: this.profile(this.store.get(orbit.id)), ...checkIn ? { next: checkIn.cadence === "off" ? "Delete the scheduled task you keep for check-ins, if any." : `Now create or update the one scheduled task you keep for check-ins (${checkInLabel(checkIn)}, schedule_task with postInThisChat).` } : {} };
			},
			setJob: (job: string) => update(value => { value.goal = job.trim(); return { job: value.goal, saved: true as const }; }),
			message: async (to: string, text: string) => {
				const from = this.store.get(orbit.id);
				const name = to.trim().toLowerCase();
				const target = this.teammates(from).find(value => value.name.toLowerCase() === name);
				if (!target) throw new Error(`No Orbit named "${to}". Teammates: ${this.teammates(from).map(value => value.name).join(", ") || "none"}.`);
				if (target.paused) throw new Error(`${target.name} is paused; the person has to resume it first.`);
				const hour = Date.now() - 60 * 60 * 1000, recent = (this.sent.get(from.id) ?? []).filter(at => at > hour);
				if (recent.length >= teammateMessagesPerHour) throw new Error(`You have sent ${teammateMessagesPerHour} messages to other Orbits in the last hour. Wait, or ask the person.`);
				this.sent.set(from.id, [...recent, Date.now()]);
				await this.send(target, orbitTeammateMessage(from, text));
				return { to: target.name, sent: true as const };
			},
			updatePlan: (items: OrbitPlanUpdate[]) => update(value => {
				const at = now();
				for (const item of items) {
					if (item.id) {
						const index = value.plan.findIndex(entry => entry.id === item.id);
						if (index < 0) throw new Error(`No plan item ${item.id}; omit id to add one.`);
						if (item.remove) { value.plan.splice(index, 1); continue; }
						const entry = value.plan[index];
						if (item.title !== undefined) entry.title = item.title;
						if (item.status !== undefined) entry.status = item.status;
						if (item.note !== undefined) { if (item.note.trim()) entry.note = item.note.trim(); else delete entry.note; }
						if (item.threadId !== undefined) entry.threadId = item.threadId;
						if (item.pullRequest !== undefined) entry.pullRequest = item.pullRequest;
						entry.updatedAt = at;
					} else {
						if (value.plan.length >= orbitLimits.planItems) {
							// Finished items make room before the plan refuses new ones.
							const finished = value.plan.findIndex(entry => entry.status === "done" || entry.status === "dropped");
							if (finished < 0) throw new Error(`The plan has ${orbitLimits.planItems} open items. Finish, drop or remove some first.`);
							value.plan.splice(finished, 1);
						}
						value.plan.push({ id: randomUUID().slice(0, 8), title: item.title!, status: item.status ?? "todo", ...item.note?.trim() ? { note: item.note.trim() } : {}, ...item.threadId ? { threadId: item.threadId } : {}, ...item.pullRequest ? { pullRequest: item.pullRequest } : {}, updatedAt: at });
					}
				}
				return { plan: value.plan };
			}),
			remember: (text: string) => ({ id: update(value => this.addMemory(value, text)), saved: true as const }),
			forget: (id: string) => update(value => { if (!value.memory.some(item => item.id === id)) throw new Error(`No memory ${id}.`); value.memory = value.memory.filter(item => item.id !== id); return { id, forgotten: true as const }; }),
			ask: (request: OrbitAsk) => update(value => {
				const open = value.requests.filter(item => item.status === "open");
				if (open.some(item => item.title === request.title && item.kind === request.kind)) throw new Error("You already asked this; it is still open.");
				const id = randomUUID().slice(0, 8);
				const created: OrbitRequest = { id, ...request, status: "open", createdAt: now() };
				value.requests.push(created);
				if (value.notify !== false) queueMicrotask(() => this.onRequest(value, created));
				// Old answered and dismissed requests make room; open ones are never dropped.
				while (value.requests.length > orbitLimits.requests) { const index = value.requests.findIndex(item => item.status !== "open"); if (index < 0) break; value.requests.splice(index, 1); }
				return { id, message: request.kind === "fyi" ? "Shown to the person. No answer is expected." : "The person sees this as a card in this chat. Their answer will arrive in this chat as a message; carry on with other work meanwhile." };
			}),
			resolve: (id: string) => update(value => { const found = value.requests.find(item => item.id === id); if (!found) throw new Error(`No request ${id}.`); if (found.status === "open") { found.status = "dismissed"; found.resolvedAt = now(); } return { id, resolved: true as const }; }),
		};
	}
}
