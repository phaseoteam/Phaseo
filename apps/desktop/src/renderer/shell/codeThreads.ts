import { activeOrder, sidebarSection, type SidebarSection } from "../../shared/threadLifecycle";
import type { Project } from "../../shared/workspace";
import type { TaskOverview } from "../../shared/workspaceOverview";
import { isProjectArchived, projectScopes } from "../../shared/projectShelf";
import { sortUnits, type TaskGroup } from "../../shared/threadGroups";

/** The Working section's setting (Settings → General), kept per window and off by default while it is in beta. */
export const workingSectionKey = "phaseo.desktop.sidebar.workingSection";
/** Settings → General: group the sidebar's active chats into project folders, off by default. */
export const projectFoldersKey = "phaseo.desktop.sidebar.projectFolders";
/** The sidebar's project filter (a list of project ids, empty for all); it replaced a single id kept under codeProjectScope. */
export const projectScopeKey = "phaseo.desktop.codeProjectScopes";
export type CodeSections = Record<SidebarSection | "working", TaskOverview[]>;
const time = (value?: string) => value ? Date.parse(value) || 0 : 0;

/**
 * The Working section (beta): a chat busy with work that needs nothing from the person. It is running (or about to,
 * with a queued message), or it stopped with background work that will wake it: agents it started still working.
 * Approvals, questions, failures and stops stay in the list.
 */
export function isWorking(task: TaskOverview, background: ReadonlySet<string>) {
	if (task.approvalsCount || task.answersCount || task.steeringReviewCount) return false;
	if (task.status === "running") return true;
	if (!["idle", "completed"].includes(task.status)) return false;
	return (task.status === "idle" && Boolean(task.queueCount)) || background.has(task.id);
}

/** Chats with agents still working for them. */
export const withBackgroundWork = (tasks: readonly TaskOverview[]) => new Set(tasks.filter(child => child.delegation?.parentTaskId && child.delegation.kind !== "side" && !child.archived && (child.status === "running" || child.status === "waiting" || (child.status === "idle" && Boolean(child.queueCount)))).map(child => child.delegation!.parentTaskId!));

/** Working chats newest first by the last message the person sent: finishing and waking do not move a row. */
export const workingOrder = (task: TaskOverview) => Math.max(time(task.createdAt), time(task.lastUserMessageAt));
/** With the Working section on, the list sorts by when each chat last came back to the person, so one leaving Working lands on top. */
export const returnOrder = (task: TaskOverview, returnedAt?: number) => Math.max(time(task.createdAt), time(task.unsettledAt), time(task.lastUserMessageAt), time(task.lastCompletedAt), returnedAt ?? 0);

/** groups: Thread groups is on, so a group's chats list together (shared/threadGroups.ts). */
export type CodeSectionOptions = { working?: boolean; returnedAt?: (id: string) => number | undefined; groups?: boolean };

/** The group a Code row lists under while Thread groups is on: any but an agent's. */
export const codeGroup = (task: TaskOverview) => task.delegation?.parentTaskId ? undefined : task.group;

/**
 * The row a group sorts as in the pinned and active lists: at its `since` (where its first chat was when it formed, so it
 * stays put when that chat leaves), a dragged place when any of its chats has one, and brought up by a chat's return
 * from Settled. Its chats running, asking or finishing never move it.
 */
function groupStand(group: TaskGroup, members: TaskOverview[]): TaskOverview {
	const keys = members.flatMap(task => task.orderKey === undefined ? [] : [task.orderKey]);
	const unsettled = members.map(task => task.unsettledAt ?? "").sort().at(-1) || undefined;
	return { ...members[0], id: `group:${group.id}`, orderKey: keys.length ? Math.min(...keys) : undefined, createdAt: group.since ?? members[0].createdAt, unsettledAt: unsettled, lastUserMessageAt: undefined, lastCompletedAt: undefined };
}

/**
 * Code chats in sidebar order: pinned, active (newest start or return first), then Working when it is on,
 * snoozed (soonest wake) and settled (latest first). With groups on, a group's pinned and active chats list together
 * (in Pinned when any of them is pinned) and never fold into Working, so a group does not jump while its chats run.
 */
export function codeSections(tasks: TaskOverview[], projects: Project[], scope: string | readonly string[], now = Date.now(), options: CodeSectionOptions = {}): CodeSections {
	// Archived projects keep their chats, out of the sidebar until the project is unarchived.
	const live = new Set(projects.filter(project => !project.worktree?.removedAt && !isProjectArchived(project, projects)).map(project => project.id));
	const scopes = new Set(projectScopes(scope));
	const sections: CodeSections = { pinned: [], active: [], working: [], snoozed: [], settled: [] };
	const background = options.working ? withBackgroundWork(tasks) : new Set<string>();
	const groupOf = (task: TaskOverview) => options.groups ? codeGroup(task) : undefined;
	const listed = tasks.filter(task => task.projectId && live.has(task.projectId) && !task.delegation?.parentTaskId && !task.archived && !task.orbitId && (!scopes.size || scopes.has(task.projectId)));
	// Pinning any chat in a group pulls the group's active chats into Pinned.
	const pinnedGroups = new Set(listed.flatMap(task => { const group = groupOf(task); return group && sidebarSection(task, now) === "pinned" ? [group.id] : []; }));
	for (const task of listed) {
		const group = groupOf(task), section = sidebarSection(task, now);
		if (section === "active" && group && pinnedGroups.has(group.id)) { sections.pinned.push(task); continue; }
		// Only the active list folds away: pins stay where the person put them, and snoozed and settled keep their shelves.
		sections[section === "active" && options.working && !group && isWorking(task, background) ? "working" : section].push(task);
	}
	// Dragged pinned chats first in their order, then the rest newest first; in the active list, chats never dragged come first.
	const keyed = (a: TaskOverview, b: TaskOverview) => (a.orderKey ?? 0) - (b.orderKey ?? 0);
	const sort = (list: TaskOverview[], compare: (a: TaskOverview, b: TaskOverview) => number) => options.groups ? sortUnits(list, compare, groupOf, groupStand) : list.sort(compare);
	sections.pinned = sort(sections.pinned, (a, b) => Number(a.orderKey === undefined) - Number(b.orderKey === undefined) || keyed(a, b) || b.createdAt.localeCompare(a.createdAt));
	// With the Working section on, the list is ordered by time, so dragged places are ignored (and kept).
	if (options.working) sections.active = sort(sections.active, (a, b) => returnOrder(b, options.returnedAt?.(b.id)) - returnOrder(a, options.returnedAt?.(a.id)) || a.id.localeCompare(b.id));
	else sections.active = sort(sections.active, (a, b) => Number(b.orderKey === undefined) - Number(a.orderKey === undefined) || keyed(a, b) || activeOrder(b) - activeOrder(a) || b.createdAt.localeCompare(a.createdAt));
	sections.working.sort((a, b) => workingOrder(b) - workingOrder(a) || a.id.localeCompare(b.id));
	sections.snoozed.sort((a, b) => time(a.snoozedUntil) - time(b.snoozedUntil));
	if (sections.settled.length > 1) {
		sections.settled = sections.settled
			.map(task => ({ task, at: time(task.settledAt) || time(task.updatedAt) }))
			.sort((a, b) => b.at - a.at)
			.map(entry => entry.task);
	}
	return sections;
}

/** The project menu's label: all projects, the one project, or how many are picked. */
export function scopeLabel(scoped: readonly Pick<Project, "name">[]) { return !scoped.length ? "All projects" : scoped.length === 1 ? scoped[0].name : `${scoped.length} projects`; }

export type CodeFolder = { project: Project; tasks: TaskOverview[] };
/**
 * Project folders: the active chats grouped by project (a worktree's chats under the project it came from), the
 * folder holding your latest message first. Projects with no active chats have no folder. Chats keep the list's order.
 */
export function codeFolders(tasks: readonly TaskOverview[], projects: readonly Project[]): CodeFolder[] {
	const byId = new Map(projects.map(project => [project.id, project]));
	const folders = new Map<string, CodeFolder & { latest: number }>();
	for (const task of tasks) {
		const own = task.projectId ? byId.get(task.projectId) : undefined, project = own?.worktree ? byId.get(own.worktree.sourceProjectId) ?? own : own;
		if (!project) continue;
		const folder = folders.get(project.id) ?? { project, tasks: [], latest: 0 };
		folder.tasks.push(task); folder.latest = Math.max(folder.latest, workingOrder(task));
		folders.set(project.id, folder);
	}
	return [...folders.values()].sort((a, b) => b.latest - a.latest || a.project.name.localeCompare(b.project.name)).map(({ project, tasks }) => ({ project, tasks }));
}

/**
 * Remembers when this window saw each chat leave Working, a return nothing stamps
 * (an approval asked mid-turn, background work ending). The first observation only takes a baseline; null resets.
 */
export function createReturnTracker(clock = () => Date.now()) {
	let lastWorking: Set<string> | undefined;
	const returns = new Map<string, number>();
	return {
		observe(tasks: readonly TaskOverview[] | null) {
			if (!tasks) { lastWorking = undefined; returns.clear(); return; }
			const background = withBackgroundWork(tasks);
			const present = new Set(tasks.map(task => task.id)), working = new Set(tasks.filter(task => isWorking(task, background)).map(task => task.id));
			for (const id of returns.keys()) if (!present.has(id)) returns.delete(id);
			const at = clock();
			for (const id of lastWorking ?? []) if (present.has(id) && !working.has(id)) returns.set(id, at);
			lastWorking = working;
		},
		returnedAt: (id: string) => returns.get(id),
	};
}

/** After parking the open chat, the next one still in the list opens, else the one before it. */
export function nextAfterParking(sections: Pick<CodeSections, "pinned" | "active">, id: string, parking: Iterable<string> = [id]) {
	const visible = [...sections.pinned, ...sections.active];
	const index = visible.findIndex(task => task.id === id);
	if (index < 0) return undefined;
	// Several chats parked together (a group, picked chats): the first chat below that stays, else the nearest above.
	const leaving = new Set(parking);
	return visible.slice(index + 1).find(task => !leaving.has(task.id)) ?? visible.slice(0, index).reverse().find(task => !leaving.has(task.id));
}
