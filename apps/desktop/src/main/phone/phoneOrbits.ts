import type { PhoneOrbit, PhoneOrbitDetail, PhoneOrbitRequest, PhoneRequest } from "@phaseo/phone-protocol";
import { orbitAvatarOf, orbitColors, watchLabel, type Orbit, type OrbitCommand, type OrbitCreate } from "../../shared/orbits";
import type { WorkspaceOverview } from "../../shared/workspaceOverview";

/** What the phone link needs from Orbits (OrbitService): its list and its commands, which validate as the window's do. */
export type PhoneOrbitsHost = { list(): Orbit[]; command(command: OrbitCommand): Promise<unknown> };

/** A request is open for the phone unless answered, dismissed or snoozed until later. */
const open = (now: number) => (request: Orbit["requests"][number]) => request.status === "open" && !(request.snoozedUntil && Date.parse(request.snoozedUntil) > now);

function phoneRequest(request: Orbit["requests"][number]): PhoneOrbitRequest {
	return {
		id: request.id, kind: request.kind, title: request.title, createdAt: request.createdAt,
		...request.detail ? { detail: request.detail } : {}, ...request.options?.length ? { options: request.options } : {},
		...request.recommended ? { recommended: request.recommended } : {}, ...request.url ? { url: request.url } : {},
	};
}

/** One Orbit as a phone lists it: its picture, status, job, plan progress and open requests. */
export function phoneOrbit(orbit: Orbit, overview: WorkspaceOverview, now = Date.now()): PhoneOrbit {
	const avatar = orbitAvatarOf(orbit.avatar), color = orbitColors[avatar.color];
	const requests = orbit.requests.filter(open(now)).map(phoneRequest);
	const running = overview.tasks.find(task => task.id === orbit.homeTaskId)?.status === "running";
	const counted = orbit.plan.filter(item => item.status !== "dropped"), current = orbit.plan.find(item => item.status === "doing");
	return {
		id: orbit.id, name: orbit.name, chatId: orbit.homeTaskId, job: orbit.goal, updatedAt: orbit.updatedAt,
		picture: avatar.kind === "icon" ? { kind: "icon", icon: avatar.icon, color } : { kind: "emoji", emoji: avatar.emoji, color },
		...orbit.primary ? { primary: true as const } : {},
		status: orbit.paused ? "paused" : requests.length ? "needs-you" : running ? "working" : "waiting",
		plan: { done: counted.filter(item => item.status === "done").length, total: counted.length, ...current ? { current: current.title } : {} },
		requests,
	};
}

/** The Orbits a phone lists: not archived, primary first, then the most recently active. */
export function phoneOrbits(orbits: readonly Orbit[], overview: WorkspaceOverview, now = Date.now()) {
	return orbits.filter(orbit => !orbit.archived)
		.sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)) || b.updatedAt.localeCompare(a.updatedAt))
		.map(orbit => phoneOrbit(orbit, overview, now));
}

/**
 * One Orbit in full for its screen (protocol 11): with its instructions, model, memory, what it watches in words (and
 * why a watch isn't working), and its webhook address. `orbit` is OrbitService.list()'s, with watchStatus and inboxUrl.
 */
export function phoneOrbitDetail(orbit: Orbit, overview: WorkspaceOverview, now = Date.now()): PhoneOrbitDetail {
	const home = overview.tasks.find(task => task.id === orbit.homeTaskId), project = orbit.projectId ? overview.projects.find(value => value.id === orbit.projectId) : undefined;
	const server = (id: string) => overview.mcpConnections.find(connection => connection.id === id)?.name ?? "A removed server";
	return {
		...phoneOrbit(orbit, overview, now),
		instructions: orbit.instructions, notify: orbit.notify !== false,
		model: { harness: home?.harness ?? "", model: home?.model ?? "" },
		...orbit.projectId ? { projectId: orbit.projectId } : {}, ...project ? { project: project.name } : {},
		memory: orbit.memory.map(item => ({ id: item.id, text: item.text, createdAt: item.createdAt })),
		watches: (orbit.watches ?? []).map(watch => {
			const status = orbit.watchStatus?.[watch.connectionId];
			return { id: watch.id, label: watchLabel(watch, server(watch.connectionId)), ...watch.note ? { note: watch.note } : {}, ...status?.state === "failed" && status.error ? { problem: status.error } : {} };
		}),
		...orbit.inbox && orbit.inboxUrl ? { webhook: { url: orbit.inboxUrl, ...orbit.inbox.lastAt ? { lastAt: orbit.inbox.lastAt } : {} } } : {},
	};
}

/** The Orbit command a phone's orbit_action stands for. */
export function orbitCommand(request: Extract<PhoneRequest, { type: "orbit_action" }>): OrbitCommand {
	const id = request.orbitId;
	switch (request.action) {
		case "answer": return { type: "answer", id, requestId: request.requestId!, answer: request.answer! };
		case "dismiss": return { type: "dismiss", id, requestId: request.requestId! };
		case "snooze": return { type: "snooze", id, requestId: request.requestId!, until: request.until! };
		case "pause": case "resume": case "archive": return { type: request.action, id };
		case "remember": return { type: "remember", id, text: request.text! };
		case "forget": return { type: "forget", id, memoryId: request.memoryId! };
		case "unwatch": return { type: "unwatch", id, watchId: request.watchId! };
		case "remove_webhook": return { type: "inbox-remove", id };
		case "make_primary": return { type: "make-primary", id };
	}
}

/** The Orbit command a phone's update_orbit stands for: the window's edit of the same fields. */
export function orbitUpdate(request: Extract<PhoneRequest, { type: "update_orbit" }>): OrbitCommand {
	return {
		type: "update", id: request.orbitId, ...request.name !== undefined ? { name: request.name } : {}, ...request.picture ? { avatar: request.picture } : {},
		...request.job !== undefined ? { goal: request.job } : {}, ...request.instructions !== undefined ? { instructions: request.instructions } : {}, ...request.notify !== undefined ? { notify: request.notify } : {},
	};
}

/** The create command for a phone's create_orbit, with the lead model the computer resolved from the phone's choice. */
export function orbitCreate(request: Extract<PhoneRequest, { type: "create_orbit" }>, lead: OrbitCreate["lead"]): OrbitCreate {
	return { type: "create", name: request.name, lead, ...request.picture ? { avatar: request.picture } : {}, ...request.primary ? { primary: true } : {}, ...request.job ? { goal: request.job } : {}, ...request.projectId ? { projectId: request.projectId } : {} };
}

/** Requests opened since `seen`: each becomes a "needs you" on the phones, as a question in the Orbit's chat. */
export function newOrbitRequests(orbits: readonly Orbit[], seen: ReadonlySet<string>, now = Date.now()) {
	const fresh: { chatId: string; key: string; summary: string }[] = [];
	for (const orbit of orbits) {
		if (orbit.archived || orbit.notify === false) continue;
		for (const request of orbit.requests.filter(open(now))) {
			const key = `${orbit.id}:${request.id}`;
			if (!seen.has(key)) fresh.push({ chatId: orbit.homeTaskId, key, summary: `${orbit.name} needs you: ${request.title}` });
		}
	}
	return fresh;
}
