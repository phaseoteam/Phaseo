import type { PhoneOrbit, PhoneOrbitRequest, PhoneRequest } from "@phaseo/phone-protocol";
import { orbitAvatarOf, orbitColors, type Orbit, type OrbitCommand } from "../../shared/orbits";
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

/** The Orbit command a phone's orbit_action stands for. */
export function orbitCommand(request: Extract<PhoneRequest, { type: "orbit_action" }>): OrbitCommand {
	switch (request.action) {
		case "answer": return { type: "answer", id: request.orbitId, requestId: request.requestId!, answer: request.answer! };
		case "dismiss": return { type: "dismiss", id: request.orbitId, requestId: request.requestId! };
		case "snooze": return { type: "snooze", id: request.orbitId, requestId: request.requestId!, until: request.until! };
		case "pause": case "resume": return { type: request.action, id: request.orbitId };
	}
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
