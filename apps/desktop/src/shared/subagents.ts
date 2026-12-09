import type { TaskOverview } from "./workspaceOverview";

/**
 * The agents a chat delegated (and the agents they delegated): what the right pane's Agents tab lists and stops, and
 * what the sidebar marks on the parent's row. Side chats are the person's own and are never counted.
 */
type Lineage = Pick<TaskOverview, "id" | "status" | "archived" | "delegation" | "approvalsCount" | "answersCount" | "queueCount" | "createdAt">;

const isSubagent = (task: Lineage) => Boolean(task.delegation?.parentTaskId) && task.delegation?.kind !== "side" && !task.archived;
/** An agent waiting on the person: an approval, a question or a form, or a turn paused for one. */
export const needsInput = (task: Pick<TaskOverview, "status" | "approvalsCount" | "answersCount">) => Boolean(task.approvalsCount || task.answersCount || task.status === "waiting");
/** An agent still doing (or about to do) work that Stop would end. */
export const isActiveAgent = (task: Lineage) => task.status === "running" || needsInput(task) || (task.status === "idle" && Boolean(task.queueCount));

/** A chat's agents, depth first in the order they started; `depth` 0 for the ones it delegated itself. */
export function subagentTree<T extends Lineage>(tasks: readonly T[], parentId: string): { task: T; depth: number }[] {
	const byParent = new Map<string, T[]>();
	for (const task of tasks) if (isSubagent(task)) byParent.set(task.delegation!.parentTaskId!, [...byParent.get(task.delegation!.parentTaskId!) ?? [], task]);
	const result: { task: T; depth: number }[] = [], seen = new Set<string>([parentId]);
	const visit = (id: string, depth: number) => {
		for (const child of [...byParent.get(id) ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
			if (seen.has(child.id)) continue;
			seen.add(child.id); result.push({ task: child, depth }); visit(child.id, depth + 1);
		}
	};
	visit(parentId, 0);
	return result;
}

/**
 * The tree lines for each row of `subagentTree`: whether it is its parent's last agent (its branch ends in an elbow),
 * whether the row above is its parent (its line starts inside that row, under the parent's icon), and, for each
 * ancestor level from 1 to depth - 1, whether that level's line carries on past this row to a later sibling.
 */
export function subagentTreeLines(tree: readonly { depth: number }[]) {
	const lastAt = (index: number) => {
		const depth = tree[index].depth;
		for (let next = index + 1; next < tree.length; next++) { if (tree[next].depth < depth) return true; if (tree[next].depth === depth) return false; }
		return true;
	};
	const last = tree.map((_, index) => lastAt(index));
	const open: boolean[] = [];
	return tree.map(({ depth }, index) => {
		open.length = depth; // levels deeper than this row are finished
		const rails = open.slice(1, depth).map(Boolean);
		open[depth] = !last[index];
		return { last: last[index], afterParent: depth > 0 && index > 0 && tree[index - 1].depth === depth - 1, rails };
	});
}

const inputCache = new WeakMap<readonly Lineage[], Map<string, number>>();
/** How many agents below each chat need input, counted for every chat above them. Cached per overview. */
function subagentInput(tasks: readonly Lineage[]) {
	let counts = inputCache.get(tasks);
	if (counts) return counts;
	counts = new Map();
	const byId = new Map(tasks.map(task => [task.id, task]));
	for (const task of tasks) {
		if (!isSubagent(task) || !needsInput(task)) continue;
		const seen = new Set<string>([task.id]);
		for (let parent = task.delegation?.parentTaskId; parent && !seen.has(parent); parent = byId.get(parent)?.delegation?.kind === "side" ? undefined : byId.get(parent)?.delegation?.parentTaskId) {
			seen.add(parent); counts.set(parent, (counts.get(parent) ?? 0) + 1);
		}
	}
	inputCache.set(tasks, counts);
	return counts;
}
export const subagentInputFor = (tasks: readonly Lineage[], id: string) => subagentInput(tasks).get(id) ?? 0;

/**
 * What Stop all does: stop each working agent whose own parent isn't working (stopping one stops the agents it
 * started), and how many working agents that ends, so more than one can be confirmed first.
 */
export function stopAllPlan(tree: readonly { task: Lineage; depth: number }[]) {
	const active = new Set(tree.filter(({ task }) => isActiveAgent(task)).map(({ task }) => task.id));
	return { ids: tree.filter(({ task }) => active.has(task.id) && !active.has(task.delegation!.parentTaskId!)).map(({ task }) => task.id), count: active.size };
}

/** One look at a chat's agents: the working ones' ids, and how many below it need input. */
export type SubagentLook = { active: readonly string[]; waiting: number };

/**
 * Whether the Agents tab should open by itself, comparing this look at a chat with the last one. The first look
 * (`previous` undefined) only notes what was there. "focus": an agent began needing input, so the tab comes to the
 * front even if it was closed. "open": an agent started that wasn't working before, once per batch: while agents from
 * the batch it opened for (`openedBefore`) still work, closing it sticks; a batch started after all of them finished
 * opens it again.
 */
export function autoOpenSubagents(previous: SubagentLook | undefined, next: SubagentLook, openedBefore: boolean): "open" | "focus" | undefined {
	if (!previous) return undefined;
	if (next.waiting > 0 && previous.waiting === 0) return "focus";
	if (openedBefore && previous.active.length) return undefined;
	const before = new Set(previous.active);
	return next.active.some(id => !before.has(id)) ? "open" : undefined;
}
