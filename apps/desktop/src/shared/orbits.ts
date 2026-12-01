import { runnableHarnesses, type Harness, type ModelOptionValues } from "./workspace";

/**
 * An Orbit is a long-running, named agent that owns a job, the way a teammate does. It lives in one home chat (a Code chat on
 * any harness and account: the person's own subscription or their Phaseo API key). The person creates it with a name, a
 * picture and a model, then tells it its job in their first message; it saves the job, keeps a plan, memory it writes itself
 * and requests for the person, starts worker agents (delegate_task) and messages other Orbits. One Orbit can be the person's
 * primary Orbit: the one they talk to first, which coordinates the others. Events that already wake a chat (a worker's result, a scheduled run posted in the chat, a watched pull request or issue) wake the Orbit.
 *
 * Persistence lives outside the context window: each turn gets the Orbit's state appended to its prompt (in full when the
 * harness starts a fresh session, otherwise the plan and open requests only), so a recycled session carries on where the
 * last one stopped.
 */

/** The harness, account and model an Orbit's workers start on unless a piece of work needs another. */
export type OrbitWorkers = { harness: Harness; accountId?: string; model: string; modelOptions?: ModelOptionValues };
export type OrbitPlanStatus = "todo" | "doing" | "blocked" | "done" | "dropped";
export type OrbitPlanItem = { id: string; title: string; status: OrbitPlanStatus; note?: string; threadId?: string; pullRequest?: string; updatedAt: string };
export type OrbitMemory = { id: string; text: string; createdAt: string };
export type OrbitRequestKind = "decision" | "review" | "permission" | "fyi";
export type OrbitRequestStatus = "open" | "answered" | "dismissed";
export type OrbitRequest = {
	id: string; kind: OrbitRequestKind; title: string; detail?: string;
	/** Choices for a decision; the Orbit marks the one it recommends. */
	options?: string[]; recommended?: string;
	/** A pull request to review or merge. */
	url?: string;
	status: OrbitRequestStatus; answer?: string; createdAt: string; resolvedAt?: string;
	/** Hidden from the person's list until then. */
	snoozedUntil?: string;
};
/** An Orbit's picture: a shape on a colour, like a contact's. */
export const orbitShapes = ["orbit", "circle", "square", "diamond", "hexagon", "triangle", "star"] as const;
export type OrbitShape = typeof orbitShapes[number];
export const orbitColors = { blue: "#2f7cf6", violet: "#7c5cf2", pink: "#e2499a", red: "#e5484d", orange: "#f2762e", amber: "#c99700", green: "#2fa86b", teal: "#1a9e9e", slate: "#64748b" } as const;
export type OrbitColor = keyof typeof orbitColors;
export type OrbitAvatar = { shape: OrbitShape; color: OrbitColor };
export const defaultOrbitAvatar: OrbitAvatar = { shape: "orbit", color: "blue" };

export type Orbit = {
	id: string; name: string;
	avatar?: OrbitAvatar;
	/** The person's primary Orbit: the one they talk to first, which checks in and coordinates the others. At most one. */
	primary?: boolean;
	/** The job the Orbit owns, which it saves (orbit_set_job) from the person's first message. Empty until then. */
	goal: string;
	/** The person's standing instructions, read at the start of every session. */
	instructions: string;
	homeTaskId: string; projectId?: string;
	workers?: OrbitWorkers;
	plan: OrbitPlanItem[]; memory: OrbitMemory[]; requests: OrbitRequest[];
	/** Paused: nothing is sent to the home chat on the Orbit's behalf; the person can still message it. */
	paused?: boolean;
	archived?: boolean;
	createdAt: string; updatedAt: string;
	/** When the home chat last started a fresh session (Recycle). */
	recycledAt?: string;
};

export const orbitLimits = { name: 80, goal: 8000, instructions: 16000, planItems: 100, planTitle: 300, note: 2000, memoryItems: 200, memoryText: 2000, requests: 200, requestTitle: 300, requestDetail: 8000, options: 8, option: 300 };

export type OrbitCreate = { type: "create"; name: string; avatar?: OrbitAvatar; primary?: boolean; goal?: string; instructions?: string; projectId?: string; lead: { harness: Harness; accountId?: string; model: string; modelOptions?: ModelOptionValues; reasoningEffort?: string; serviceTier?: string }; workers?: OrbitWorkers };
export type OrbitCommand =
	| OrbitCreate
	| { type: "update"; id: string; name?: string; avatar?: OrbitAvatar; goal?: string; instructions?: string; workers?: OrbitWorkers | null }
	| { type: "answer"; id: string; requestId: string; answer: string }
	| { type: "dismiss"; id: string; requestId: string }
	| { type: "snooze"; id: string; requestId: string; until: string }
	| { type: "forget"; id: string; memoryId: string }
	| { type: "remember"; id: string; text: string }
	| { type: "pause" | "resume" | "recycle" | "archive" | "unarchive" | "make-primary" | "unmake-primary"; id: string };

function record(value: unknown, what: string): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${what}.`);
	return value as Record<string, unknown>;
}
function text(input: Record<string, unknown>, key: string, maximum: number, optional = false) {
	const value = input[key];
	if (optional && (value === undefined || value === null)) return undefined;
	if (typeof value !== "string" || !value.trim() || value.length > maximum) throw new Error(`Invalid ${key}.`);
	return value.trim();
}
function modelOptions(value: unknown) {
	if (value === undefined) return undefined;
	const options = record(value, "model settings");
	if (Object.keys(options).length > 20 || Object.entries(options).some(([key, item]) => !key || key.length > 100 || !(typeof item === "boolean" || (typeof item === "string" && item.length <= 200)))) throw new Error("Invalid model settings.");
	return options as ModelOptionValues;
}
function harness(value: unknown): Harness {
	if (!runnableHarnesses.includes(value as Harness)) throw new Error("Unknown harness.");
	return value as Harness;
}
export function validateOrbitAvatar(value: unknown): OrbitAvatar {
	const input = record(value, "picture");
	if (!orbitShapes.includes(input.shape as OrbitShape) || typeof input.color !== "string" || !Object.hasOwn(orbitColors, input.color)) throw new Error("Invalid picture.");
	return { shape: input.shape as OrbitShape, color: input.color as OrbitColor };
}
export function validateOrbitWorkers(value: unknown): OrbitWorkers {
	const input = record(value, "workers");
	const options = modelOptions(input.modelOptions);
	return { harness: harness(input.harness), model: text(input, "model", 500)!, ...input.accountId !== undefined ? { accountId: text(input, "accountId", 100)! } : {}, ...options ? { modelOptions: options } : {} };
}

export function validateOrbitCommand(value: unknown): OrbitCommand {
	const input = record(value, "Orbit request");
	const id = () => text(input, "id", 100)!;
	switch (input.type) {
		case "create": {
			const lead = record(input.lead, "lead model"), options = modelOptions(lead.modelOptions);
			return {
				type: "create", name: text(input, "name", orbitLimits.name)!,
				...input.goal !== undefined && input.goal !== "" ? { goal: text(input, "goal", orbitLimits.goal)! } : {},
				...input.avatar !== undefined ? { avatar: validateOrbitAvatar(input.avatar) } : {},
				...input.primary === true ? { primary: true } : {},
				...input.instructions !== undefined && input.instructions !== "" ? { instructions: text(input, "instructions", orbitLimits.instructions)! } : {},
				...input.projectId !== undefined ? { projectId: text(input, "projectId", 100)! } : {},
				lead: { harness: harness(lead.harness), model: text(lead, "model", 500)!, ...lead.accountId !== undefined ? { accountId: text(lead, "accountId", 100)! } : {}, ...options ? { modelOptions: options } : {}, ...lead.reasoningEffort !== undefined ? { reasoningEffort: text(lead, "reasoningEffort", 50)! } : {}, ...lead.serviceTier !== undefined ? { serviceTier: text(lead, "serviceTier", 50)! } : {} },
				...input.workers !== undefined ? { workers: validateOrbitWorkers(input.workers) } : {},
			};
		}
		case "update": {
			const update: Extract<OrbitCommand, { type: "update" }> = { type: "update", id: id() };
			if (input.name !== undefined) update.name = text(input, "name", orbitLimits.name)!;
			if (input.avatar !== undefined) update.avatar = validateOrbitAvatar(input.avatar);
			if (input.goal !== undefined) update.goal = text(input, "goal", orbitLimits.goal)!;
			// Instructions may be cleared.
			if (input.instructions !== undefined) { if (typeof input.instructions !== "string" || input.instructions.length > orbitLimits.instructions) throw new Error("Invalid instructions."); update.instructions = input.instructions; }
			if (input.workers !== undefined) update.workers = input.workers === null ? null : validateOrbitWorkers(input.workers);
			return update;
		}
		case "answer": return { type: "answer", id: id(), requestId: text(input, "requestId", 100)!, answer: text(input, "answer", orbitLimits.requestDetail)! };
		case "dismiss": return { type: "dismiss", id: id(), requestId: text(input, "requestId", 100)! };
		case "snooze": {
			const until = text(input, "until", 100)!;
			if (!Number.isFinite(Date.parse(until))) throw new Error("Invalid until.");
			return { type: "snooze", id: id(), requestId: text(input, "requestId", 100)!, until };
		}
		case "forget": return { type: "forget", id: id(), memoryId: text(input, "memoryId", 100)! };
		case "remember": return { type: "remember", id: id(), text: text(input, "text", orbitLimits.memoryText)! };
		case "pause": case "resume": case "recycle": case "archive": case "unarchive": case "make-primary": case "unmake-primary": return { type: input.type, id: id() };
		default: throw new Error("Unknown Orbit request.");
	}
}

/** Requests the person still has to act on, newest first; snoozed ones come back when their time passes. */
export function openRequests(orbit: Pick<Orbit, "requests">, now = Date.now()) {
	return orbit.requests.filter(request => request.status === "open" && (!request.snoozedUntil || Date.parse(request.snoozedUntil) <= now)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
/** Requests that wait on the person (an FYI does not). */
export function waitingRequests(orbit: Pick<Orbit, "requests">, now = Date.now()) {
	return openRequests(orbit, now).filter(request => request.kind !== "fyi");
}

const clip = (value: string, maximum: number) => value.length > maximum ? `${value.slice(0, maximum)}… (cut)` : value;
const planLine = (item: OrbitPlanItem) => `- [${item.status}] ${item.title} (id ${item.id})${item.threadId ? `, worker ${item.threadId}` : ""}${item.pullRequest ? `, ${item.pullRequest}` : ""}${item.note ? `: ${clip(item.note, 300)}` : ""}`;
const workersLine = (workers: OrbitWorkers | undefined, accountName?: (id: string) => string | undefined) => workers
	? `Start workers on harness ${workers.harness}, model ${workers.model}${workers.accountId ? `, account ${accountName?.(workers.accountId) ?? workers.accountId} (accountId ${workers.accountId})` : ""}, unless a piece of work clearly needs another model (check list_agents).`
	: "Start workers on this chat's own harness, account and model unless a piece of work clearly needs another (check list_agents).";

export const orbitGuide = `You are an Orbit in the Phaseo desktop app: a named, long-running agent that owns a job for the person, the way a teammate does. You are not a one-off chat: this chat is your home, and you keep working here for days or weeks.
How you work:
- Your job: if it is not set yet, the person's message tells you (or ask them briefly). Save it in their words with orbit_set_job, and save the rules they give you (sources, limits, when to check with them) with orbit_remember. Change the job only when the person does.
- Keep a plan with orbit_update_plan. Break the job into pieces of work, each small enough for one worker and, for code, one pull request. The plan is your memory of what you are doing; keep it current.
- Do the work through workers: delegate_task with background true, isolation worktree for code changes, a self-contained prompt and a stable requestId. Run independent pieces in parallel. Record each worker's thread id on its plan item. Results arrive here as messages and wake you; end your turn while workers run instead of waiting. Quick, small things you may do yourself.
- If you have no project and the work needs one, find it with list_projects (or add_project) and start workers there (launch_thread or delegate_task with a workspace).
- Review what a worker reports before you mark its item done: read its result, check its pull request, ask for fixes with send_thread.
- When a worker asks a question, answer it yourself with answer_question if the job, the instructions or your memory settle it.
- Ask the person only for what only they can decide, with orbit_ask. It shows as a card in this chat with buttons: a decision (give options and the one you recommend), a pull request to review or merge, or a permission (new access, a secret, spending more). Use kind fyi for a short report that needs no answer. Carry on with other work while a request is open; the answer arrives here as a message.
- Save what you learn that a future session needs with orbit_remember: the person's preferences and corrections, facts about the work, how things are done here. You save on your own; the person can ask what you remember and tell you to forget things (orbit_forget).
- Other Orbits are your teammates. Hand them work that is theirs, or ask them something, with orbit_message; their replies arrive here as messages. Don't hand off your own job, and don't message back and forth without need.
- Use schedule_task with postInThisChat for recurring work (a routine), and watch_pull_request to be woken by a pull request's checks and reviews.
- Each turn starts with an Orbit state block (your plan, open requests and, in a new session, your job, instructions, memory and teammates). Trust it over older messages.
- Keep replies to the person short: what you did, what is running, what you need from them.`;

/** Added to the guide for the person's primary Orbit. */
export const primaryOrbitGuide = `You are the person's primary Orbit: the first one they talk to. Besides your own job, keep an eye on the other Orbits (orbit_message them; read_thread reads their chats), pass the person's requests to the Orbit that owns that kind of work, and suggest a new Orbit when a long-running job deserves its own. When there is no other Orbit for something, do it yourself.`;

/** What an Orbit knows about the others. */
export type OrbitTeammate = Pick<Orbit, "name" | "goal" | "primary" | "paused">;

/**
 * The Orbit block appended to each turn's prompt. `full` (a fresh native session, or a harness that resends the conversation
 * itself) adds the guide, goal, instructions and memory; otherwise only the plan and open requests, which change between turns.
 */
export function orbitPrompt(orbit: Orbit, options: { full: boolean; accountName?: (id: string) => string | undefined; now?: number; teammates?: OrbitTeammate[] }) {
	const open = openRequests(orbit, options.now);
	const active = orbit.plan.filter(item => item.status !== "done" && item.status !== "dropped");
	const finished = orbit.plan.filter(item => item.status === "done" || item.status === "dropped").slice(-10);
	const plan = orbit.plan.length ? [...active, ...finished].map(planLine).join("\n") + (orbit.plan.length - active.length > finished.length ? `\n(${orbit.plan.length - active.length - finished.length} older finished items not shown)` : "") : "(no plan yet: make one with orbit_update_plan)";
	const requests = open.length ? open.map(request => `- ${request.kind}: ${request.title} (id ${request.id})`).join("\n") : "(none)";
	const state = `Plan:\n${plan}\n\nWaiting on the person:\n${requests}`;
	if (!options.full) return `\n\n<orbit_state name="${orbit.name}">\n${state}\n</orbit_state>`;
	const memory = orbit.memory.length ? orbit.memory.map(item => `- ${item.text} (id ${item.id})`).join("\n") : "(nothing yet)";
	const teammates = options.teammates?.length ? options.teammates.map(other => `- ${other.name}${other.primary ? " (primary)" : ""}${other.paused ? " (paused)" : ""}: ${other.goal.trim() ? clip(other.goal.trim().replace(/\s+/g, " "), 200) : "(no job yet)"}`).join("\n") : "(none yet)";
	const job = orbit.goal.trim() || "(not set yet: learn it from the person and save it with orbit_set_job)";
	return `\n\n<orbit name="${orbit.name}">\n${orbitGuide}${orbit.primary ? `\n\n${primaryOrbitGuide}` : ""}\n\nJob:\n${job}\n\n${orbit.instructions.trim() ? `The person's instructions:\n${orbit.instructions.trim()}\n\n` : ""}${workersLine(orbit.workers, options.accountName)}\n\nMemory (yours, from earlier sessions):\n${memory}\n\nOther Orbits (message them with orbit_message):\n${teammates}\n\n${state}\n</orbit>`;
}

/** The message that delivers the person's answer to a request. */
export function orbitAnswerMessage(request: Pick<OrbitRequest, "id" | "kind" | "title">, answer: string) {
	return `Answer to your ${request.kind} "${request.title}" (request ${request.id}):\n\n${answer}`;
}

/** A message one Orbit sends another (orbit_message). */
export function orbitTeammateMessage(from: Pick<Orbit, "name">, text: string) {
	return `Message from the Orbit "${from.name}" (reply with orbit_message to "${from.name}" if it needs an answer):\n\n${text}`;
}
