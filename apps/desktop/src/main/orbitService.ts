import { randomUUID } from "node:crypto";
import type { WorkspaceRuntime } from "./workspaceRuntime";
import type { OrbitAgentTools, OrbitAsk, OrbitPlanUpdate } from "../shared/orchestration";
import { checkInLabel, defaultOrbitAvatar, validateOrbitCommand, orbitAnswerMessage, orbitLimits, orbitPrompt, orbitTeammateMessage, type Orbit, type OrbitCommand, type OrbitCreate, type OrbitRequest } from "../shared/orbits";
import type { Task } from "../shared/workspace";

const now = () => new Date().toISOString();
const busy = (task: Task) => task.status === "running" || task.status === "waiting";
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
	constructor(private readonly runtime: WorkspaceRuntime) {
		runtime.orbitTools = taskId => this.agentTools(taskId);
		runtime.orbitPrompt = task => this.prompt(task);
		runtime.orbitHeld = taskId => Boolean(this.store.forTask(taskId)?.paused);
	}
	private get store() { return this.runtime.store.orbits; }
	list() { return this.store.list(); }
	close() { this.runtime.orbitTools = undefined; this.runtime.orbitPrompt = undefined; this.runtime.orbitHeld = undefined; }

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
		const avatar = orbit.avatar ?? defaultOrbitAvatar;
		return { name: orbit.name, picture: avatar.kind === "image" ? { kind: "image" } : avatar.kind === "character" ? avatar : { kind: "shape", shape: avatar.shape, color: avatar.color }, personality: orbit.personality ?? null, autonomy: orbit.autonomy ?? "balanced", rules: orbit.rules ?? [], checkIn: orbit.checkIn ?? { cadence: "off", time: "09:00" }, alerts: orbit.notify !== false };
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
		return orbitPrompt(orbit, { full: !task.nativeSessionId, accountName: accountId => accounts.find(account => account.id === accountId)?.name, teammates: this.teammates(orbit) });
	}

	agentTools(taskId: string): OrbitAgentTools | undefined {
		const orbit = this.store.forTask(taskId);
		if (!orbit || orbit.archived) return undefined;
		const update = <T>(change: (value: Orbit) => T) => { const { result } = this.store.update(orbit.id, change); this.onChange(); return result; };
		return {
			read: () => { const value = this.store.get(orbit.id); return { name: value.name, primary: Boolean(value.primary), job: value.goal, profile: this.profile(value), instructions: value.instructions, plan: value.plan, memory: value.memory, requests: value.requests, teammates: this.teammates(value).map(other => ({ name: other.name, job: other.goal, primary: Boolean(other.primary), paused: Boolean(other.paused), homeThreadId: other.homeTaskId })) }; },
			customise: async (raw: Record<string, unknown>) => {
				const { picture, alerts, ...rest } = raw;
				if (picture && typeof picture === "object" && (picture as { kind?: unknown }).kind === "image") throw new Error("Pictures from files are set by the person in the Orbit's details.");
				const rules = Array.isArray(rest.rules) ? rest.rules.map(rule => ({ id: randomUUID().slice(0, 8), ...rule as object })) : rest.rules;
				const command = validateOrbitCommand({ type: "update", id: orbit.id, ...rest, ...rules !== undefined ? { rules } : {}, ...picture !== undefined ? { avatar: (picture as { kind?: string }).kind === "shape" ? { ...picture as object, kind: undefined } : picture } : {}, ...alerts !== undefined ? { notify: alerts } : {} });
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
