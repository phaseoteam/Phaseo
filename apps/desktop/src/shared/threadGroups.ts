/**
 * Thread groups (Settings → Experimental): related chats kept together in the sidebar, across projects. A group is not
 * an entity of its own: each member chat carries the same `{ id, name }`, the sidebar derives groups from the chats that
 * share an id, and a group is gone once its last chat leaves it.
 *
 * `kind: "compare"` marks the chats one prompt was sent to side by side (New chat with several models): Chat mode lists
 * them as one comparison row that opens the compare view, whether or not Thread groups is on. `since` is where the group
 * sits in the active list (the first chat's place when it formed), so the group stays put when that chat leaves it.
 */
export type TaskGroup = { id: string; name: string; kind?: "compare"; since?: string };
export const groupLimits = { id: 64, name: 80, members: 200 };
export const groupIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
/** The setting's refusal, for commands and agent tools while Thread groups is off. */
export const groupsOffMessage = "Turn on Thread groups in Settings → Experimental first.";

/** A group's name, trimmed: 1 to 80 characters with no control characters. */
export function groupName(value: unknown): string {
	const name = typeof value === "string" ? value.trim() : "";
	if (!name || name.length > groupLimits.name || [...name].some(character => { const code = character.charCodeAt(0); return code < 32 || code === 127; })) throw new Error(`Name the group in 1 to ${groupLimits.name} characters.`);
	return name;
}
/** A group name made from other text (a chat's title, a prompt's first line): control characters become spaces, cut to fit. */
export function cleanGroupName(text: string, fallback = "Group") {
	const spaced = [...text].map(character => { const code = character.charCodeAt(0); return code < 32 || code === 127 ? " " : character; }).join("");
	return spaced.replace(/\s+/g, " ").trim().slice(0, groupLimits.name).trim() || fallback;
}
export const validGroupId = (value: unknown): value is string => typeof value === "string" && groupIdPattern.test(value);

/** A stored group, as a chat carries it. */
export function validateGroup(value: unknown): TaskGroup {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid group.");
	const input = value as Record<string, unknown>;
	if (!validGroupId(input.id)) throw new Error("Invalid group.");
	if (input.kind !== undefined && input.kind !== "compare") throw new Error("Invalid group.");
	if (input.since !== undefined && (typeof input.since !== "string" || Number.isNaN(Date.parse(input.since)))) throw new Error("Invalid group.");
	return { id: input.id, name: groupName(input.name), ...input.kind ? { kind: "compare" as const } : {}, ...input.since ? { since: input.since as string } : {} };
}

/** What a set-group command asks for: an existing group by id, or one by name (joined if a group already has that name). */
export type GroupTarget = { id?: string; name?: string; kind?: "compare" };
export function validateGroupTarget(value: unknown): GroupTarget | null {
	if (value === null) return null;
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid group.");
	const input = value as Record<string, unknown>;
	if (input.id === undefined && input.name === undefined) throw new Error("Choose a group or name a new one.");
	if (input.id !== undefined && !validGroupId(input.id)) throw new Error("Invalid group.");
	if (input.kind !== undefined && input.kind !== "compare") throw new Error("Invalid group.");
	return { ...input.id !== undefined ? { id: input.id as string } : {}, ...input.name !== undefined ? { name: groupName(input.name) } : {}, ...input.kind ? { kind: "compare" as const } : {} };
}

/** Where a new group sits in the active list: its first chat's place there (when it started, or came back from Settled). */
export function groupSince(task: { createdAt: string; unsettledAt?: string }) {
	const at = Math.max(Date.parse(task.createdAt) || 0, Date.parse(task.unsettledAt ?? "") || 0);
	return new Date(at || Date.now()).toISOString();
}

/**
 * Where a group sits in a list sorted by time: its `since`, or its earliest chat's start. Never its chats' latest
 * activity, so a chat in it running doesn't move the heading.
 */
export function groupPlace(group: TaskGroup, members: readonly Pick<GroupMember, "createdAt">[]) {
	return group.since ?? members.map(task => task.createdAt).sort()[0];
}

/**
 * The pin a chat needs on joining a group from its heading (undefined: leave it). Any pinned chat pulls its whole group
 * into Pinned, so a pinned chat joining a group with no other pinned chat is unpinned; a pinned group brings it along.
 */
export function pinOnJoin(task: { id: string; pinned?: boolean }, members: readonly { id: string; pinned?: boolean }[]) {
	return task.pinned && !members.some(member => member.id !== task.id && member.pinned) ? false : undefined;
}

/** The fields groups are derived from. */
export type GroupMember = { id: string; createdAt: string; group?: TaskGroup; projectId?: string; model: string; harness: string; pullRequests?: { repository: string; number: number }[]; delegation?: { parentTaskId?: string } };

/** First created first; new chats join below the others. */
export const memberOrder = (a: GroupMember, b: GroupMember) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Every group in the list with its chats, first created first, in the order groups first appear. */
export function groupsIn<T extends GroupMember>(tasks: readonly T[], include: (task: T) => boolean = () => true) {
	const groups = new Map<string, { group: TaskGroup; members: T[] }>();
	for (const task of tasks) {
		if (!task.group || task.delegation?.parentTaskId || !include(task)) continue;
		const entry = groups.get(task.group.id);
		if (entry) entry.members.push(task); else groups.set(task.group.id, { group: task.group, members: [task] });
	}
	for (const entry of groups.values()) entry.members.sort(memberOrder);
	return [...groups.values()];
}

export type GroupedRow<T> = { kind: "task"; task: T } | { kind: "group"; group: TaskGroup; members: T[] };
/**
 * A sorted list with each group's chats pulled together under one heading, at the place of the group's first chat in the
 * list; the chats under it are first created first. `groupOf` says which group a row lists under, if any.
 */
export function groupRows<T extends GroupMember>(list: readonly T[], groupOf: (task: T) => TaskGroup | undefined): GroupedRow<T>[] {
	const members = new Map<string, T[]>();
	for (const task of list) { const group = groupOf(task); if (group) members.set(group.id, [...members.get(group.id) ?? [], task]); }
	const rows: GroupedRow<T>[] = [], placed = new Set<string>();
	for (const task of list) {
		const group = groupOf(task);
		if (!group) { rows.push({ kind: "task", task }); continue; }
		if (placed.has(group.id)) continue;
		placed.add(group.id);
		rows.push({ kind: "group", group, members: [...members.get(group.id)!].sort(memberOrder) });
	}
	return rows;
}

/**
 * Sorts a section as units: a chat on its own, or a group's chats together. `stand` is the row a group sorts as, built
 * from its members; the chats inside a group are first created first.
 */
export function sortUnits<T extends GroupMember>(list: readonly T[], compare: (a: T, b: T) => number, groupOf: (task: T) => TaskGroup | undefined, stand: (group: TaskGroup, members: T[]) => T): T[] {
	const groups = new Map<string, { group: TaskGroup; members: T[] }>(), units: { key: T; members: T[] }[] = [];
	for (const task of list) {
		const group = groupOf(task);
		if (!group) { units.push({ key: task, members: [task] }); continue; }
		const entry = groups.get(group.id);
		if (entry) entry.members.push(task); else groups.set(group.id, { group, members: [task] });
	}
	for (const { group, members } of groups.values()) { members.sort(memberOrder); units.push({ key: stand(group, members), members }); }
	return units.sort((a, b) => compare(a.key, b.key)).flatMap(unit => unit.members);
}

/** Which details differ between a group's chats: a member row shows only those, as the ones they share say nothing. */
export type GroupTraits = { project: boolean; branch: boolean; model: boolean; pullRequests: boolean };
export function groupTraits(members: readonly GroupMember[], branchOf: (task: GroupMember) => string | undefined = () => undefined): GroupTraits {
	const differs = (value: (task: GroupMember) => string) => new Set(members.map(value)).size > 1;
	return {
		project: differs(task => task.projectId ?? ""),
		branch: differs(task => branchOf(task) ?? ""),
		model: differs(task => `${task.harness}:${task.model}`),
		pullRequests: differs(task => (task.pullRequests ?? []).map(link => `${link.repository}#${link.number}`).sort().join(" ")),
	};
}

/** The projects a new chat in the group can start in: each project its chats are in, in their order; undefined is no project. */
export function groupDestinations(members: readonly GroupMember[]) {
	return [...new Set(members.map(task => task.projectId))];
}

/** The ids of collapsed groups, newest last, capped so the list never grows without bound. */
export const collapsedGroupsKey = "phaseo.desktop.sidebar.collapsedGroups";
export const collapsedGroupsLimit = 200;
export function toggleCollapsed(collapsed: readonly string[], id: string) {
	return collapsed.includes(id) ? collapsed.filter(value => value !== id) : [...collapsed, id].slice(-collapsedGroupsLimit);
}

/** The comparison groups that used to live only in this window's storage (before thread groups). */
export const legacyCompareGroupsKey = "phaseo.desktop.compareGroups";
export type LegacyCompareGroup = { id: string; title: string; taskIds: string[]; createdAt: string };
/**
 * What to send to turn the old comparisons into chat groups: one set-group per comparison, for its chats that still exist
 * and are in no group yet. Comparisons with nothing left to move are skipped; running it again moves nothing twice.
 */
export function compareMigration(stored: unknown, tasks: readonly Pick<GroupMember, "id" | "group">[]): { ids: string[]; group: { id: string; name: string; kind: "compare" } }[] {
	if (!Array.isArray(stored)) return [];
	const byId = new Map(tasks.map(task => [task.id, task]));
	return stored.flatMap(value => {
		const entry = value && typeof value === "object" ? value as Partial<LegacyCompareGroup> : undefined;
		if (!entry || !validGroupId(entry.id) || !Array.isArray(entry.taskIds)) return [];
		const ids = [...new Set(entry.taskIds.filter((id): id is string => typeof id === "string" && Boolean(byId.get(id)) && !byId.get(id)!.group))].slice(0, groupLimits.members);
		if (!ids.length) return [];
		return [{ ids, group: { id: entry.id, name: cleanGroupName(typeof entry.title === "string" ? entry.title : "", "Model comparison"), kind: "compare" as const } }];
	});
}
