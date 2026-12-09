import { useMemo, useState, useSyncExternalStore, type DragEvent } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { AlarmClockOff, ChevronRight, CircleCheck, Clock, Ellipsis, Layers, MessageSquare, Pencil, Pin, PinOff, Plus, SquarePen, Undo2, Ungroup, X } from "lucide-react";
import { groupDestinations, groupName, groupsIn, type GroupMember, type TaskGroup } from "../../shared/threadGroups";
import { isSettled, isSnoozed, settleBlocker, snoozeBlocker } from "../../shared/threadLifecycle";
import type { TaskOverview } from "../../shared/workspaceOverview";
import { useWorkspace } from "../app/workspace";
import { ProjectIcon } from "../components/ProjectIcon";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Tip } from "../components/ui/tooltip";
import { useWorkspacePreferences } from "../lib/workspacePreferences";
import { cn } from "../lib/utils";
import { SettingsButton, settingsInput } from "../settings/SettingsLayout";
import { CustomSnoozeDialog, SnoozeItems, useThreadActions } from "./threadActions";

/** The sidebar's groups while Thread groups is on: every group with its chats still in the sidebar, comparisons aside. */
export function useThreadGroups() {
	const { overview } = useWorkspace();
	const enabled = useWorkspacePreferences().threadGroups;
	const groups = useMemo(() => enabled ? groupsIn(overview.tasks, task => !task.archived && task.group?.kind !== "compare") : [], [enabled, overview.tasks]);
	return { enabled, groups, membersOf: (id: string) => groups.find(entry => entry.group.id === id)?.members ?? [] };
}

/** Putting chats in a group, or taking them out; each is one command, refused if a chat's group changed meanwhile. */
export function useGroupActions() {
	const { command } = useWorkspace();
	return {
		join: (tasks: readonly TaskOverview[], group: Pick<TaskGroup, "id" | "name">) => {
			const moving = tasks.filter(task => task.group?.id !== group.id);
			const from = new Set(moving.map(task => task.group?.id ?? null));
			return moving.length ? command({ type: "set-group", ids: moving.map(task => task.id), group: { id: group.id, name: group.name }, ...from.size === 1 ? { expected: [...from][0] } : {} }) : Promise.resolve(undefined);
		},
		leave: (tasks: readonly TaskOverview[]) => {
			const grouped = tasks.filter(task => task.group);
			const from = new Set(grouped.map(task => task.group!.id));
			return grouped.length ? command({ type: "set-group", ids: grouped.map(task => task.id), group: null, ...from.size === 1 ? { expected: [...from][0] } : {} }) : Promise.resolve(undefined);
		},
		rename: (group: TaskGroup, name: string) => command({ type: "rename-group", groupId: group.id, name }),
		ungroup: (group: TaskGroup) => command({ type: "ungroup", groupId: group.id }),
	};
}

type DialogRequest = { kind: "new"; ids: string[] } | { kind: "rename"; group: TaskGroup };
let request: DialogRequest | undefined;
const listeners = new Set<() => void>();
/** Opens the group dialog: name a new group for chats (typing an existing name joins it), or rename one. */
export function openGroupDialog(next?: DialogRequest) { request = next; for (const listener of listeners) listener(); }
const useRequest = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => request);

export function GroupDialog() {
	const current = useRequest();
	return current ? <GroupDialogBody key={current.kind === "rename" ? `rename:${current.group.id}` : `new:${current.ids.join(",")}`} request={current} /> : null;
}

function GroupDialogBody({ request: current }: { request: DialogRequest }) {
	const { overview, command } = useWorkspace();
	const { groups } = useThreadGroups();
	const actions = useGroupActions();
	const [name, setName] = useState(current.kind === "rename" ? current.group.name : "");
	const [busy, setBusy] = useState(false);
	const tasks = current.kind === "new" ? overview.tasks.filter(task => current.ids.includes(task.id)) : [];
	let error = "";
	try { groupName(name); } catch (reason) { error = (reason as Error).message; }
	// Typing an existing group's name joins it.
	const existing = current.kind === "new" ? groups.find(entry => entry.group.name.toLowerCase() === name.trim().toLowerCase())?.group : undefined;
	const close = () => { if (!busy) openGroupDialog(undefined); };
	const submit = async () => {
		if (error || busy) return;
		setBusy(true);
		try {
			const from = new Set(tasks.map(task => task.group?.id ?? null));
			const done = current.kind === "rename" ? await actions.rename(current.group, name.trim())
				: existing ? await actions.join(tasks, existing)
				: await command({ type: "set-group", ids: tasks.map(task => task.id), group: { id: crypto.randomUUID(), name: name.trim() }, ...from.size === 1 ? { expected: [...from][0] } : {} });
			if (done) openGroupDialog(undefined);
		} finally { setBusy(false); }
	};
	const title = current.kind === "rename" ? "Rename group" : "New group";
	const description = current.kind === "rename" ? "Every chat in the group gets the new name." : tasks.length === 1 ? `“${tasks[0].title}” joins the group.` : `${tasks.length} chats join the group.`;
	return <Dialog open onOpenChange={open => { if (!open) close(); }}>
		<DialogContent className="sm:max-w-sm">
			<DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
			<form onSubmit={event => { event.preventDefault(); void submit(); }} className="flex flex-col gap-1.5">
				<input autoFocus aria-label="Group name" value={name} maxLength={80} placeholder="Group name" onChange={event => setName(event.target.value)} className={cn(settingsInput, "h-9")} />
				<p className="min-h-4 text-xs text-muted-foreground">{existing ? `Joins the existing group “${existing.name}”.` : name.trim() && error ? error : ""}</p>
			</form>
			<DialogFooter>
				<SettingsButton variant="ghost" disabled={busy} onClick={close}>Cancel</SettingsButton>
				<SettingsButton variant="primary" disabled={busy || Boolean(error)} onClick={() => void submit()}>{current.kind === "rename" ? "Rename" : existing ? "Join group" : "Create group"}</SettingsButton>
			</DialogFooter>
		</DialogContent>
	</Dialog>;
}

/**
 * Group items for a chat's menu, or for several picked chats: Add to group (or Move to group) with the groups and
 * New group…, and Remove from group. Nothing while Thread groups is off; agents never join groups.
 */
export function ThreadGroupItems({ tasks, onDone, trailing }: { tasks: TaskOverview[]; onDone?: () => void; trailing?: boolean }) {
	const { enabled, groups } = useThreadGroups();
	const actions = useGroupActions();
	const eligible = tasks.filter(task => !task.delegation?.parentTaskId && !task.archived);
	if (!enabled || !eligible.length) return null;
	const grouped = eligible.filter(task => task.group);
	const own = new Set(grouped.map(task => task.group!.id));
	const count = eligible.length > 1 ? ` (${eligible.length})` : "";
	const choices = groups.filter(entry => !(own.size === 1 && grouped.length === eligible.length && own.has(entry.group.id)));
	return <>
		<DropdownMenuSeparator />
		<DropdownMenuSub>
			<DropdownMenuSubTrigger><Layers />{grouped.length ? "Move to group" : "Add to group"}{count}</DropdownMenuSubTrigger>
			<DropdownMenuSubContent className="w-56">
				{choices.slice(0, 30).map(({ group, members }) => <DropdownMenuItem key={group.id} onClick={() => { onDone?.(); void actions.join(eligible, group); }}>
					<span className="min-w-0 flex-1 truncate">{group.name}</span><span className="pl-3 text-xs text-muted-foreground tabular-nums">{members.length}</span>
				</DropdownMenuItem>)}
				{choices.length > 0 && <DropdownMenuSeparator />}
				<DropdownMenuItem onClick={() => { onDone?.(); openGroupDialog({ kind: "new", ids: eligible.map(task => task.id) }); }}><Plus />New group…</DropdownMenuItem>
			</DropdownMenuSubContent>
		</DropdownMenuSub>
		{grouped.length > 0 && <DropdownMenuItem onClick={() => { onDone?.(); void actions.leave(grouped); }}><X />Remove from group{grouped.length > 1 ? ` (${grouped.length})` : ""}</DropdownMenuItem>}
		{trailing && <DropdownMenuSeparator />}
	</>;
}

/**
 * The group's menu, on its heading's ⋯ button and on right-click. `members` are the chats under this heading; pinning,
 * settling and snoozing act on them, while Unpin group unpins every pinned chat in the group. Chat mode has no settle or snooze.
 */
export function GroupMenuItems({ group, members, mode }: { group: TaskGroup; members: TaskOverview[]; mode: "code" | "chat" }) {
	const { overview, setNewChatProjectId, setNewChatGroup, select, setMode } = useWorkspace();
	const { membersOf } = useThreadGroups();
	const thread = useThreadActions();
	const actions = useGroupActions();
	const all = membersOf(group.id).length ? membersOf(group.id) : members;
	const pinnable = members.filter(task => !task.pinned && !isSettled(task) && !isSnoozed(task)), pinned = all.filter(task => task.pinned);
	const settleable = members.filter(task => !isSettled(task) && !settleBlocker(task)), settled = members.filter(task => isSettled(task));
	const snoozed = members.filter(task => isSnoozed(task)), snoozable = members.filter(task => !isSnoozed(task) && !isSettled(task) && !snoozeBlocker(task, new Date(Date.now() + 60_000).toISOString()));
	const each = (list: TaskOverview[], run: (task: TaskOverview) => Promise<unknown>) => void (async () => { for (const task of list) await run(task); })();
	// A new chat in the group starts in one of the projects its chats are in (or with no project, in Chat).
	const destinations = groupDestinations(all as GroupMember[]);
	// select(undefined) leaves any earlier group, so the group is set after it.
	const start = (projectId?: string) => { select(undefined); setMode(projectId ? "code" : "chat"); setNewChatProjectId(projectId ?? ""); setNewChatGroup({ id: group.id, name: group.name }); };
	const projectName = (id?: string) => id ? overview.projects.find(project => project.id === id)?.name ?? "Project" : "No project";
	return <>
		{destinations.length > 1
			? <DropdownMenuSub>
				<DropdownMenuSubTrigger><SquarePen />New chat in group</DropdownMenuSubTrigger>
				<DropdownMenuSubContent className="w-56">{destinations.map(id => { const project = overview.projects.find(value => value.id === id); return <DropdownMenuItem key={id ?? "none"} onClick={() => start(id)}>{project ? <ProjectIcon project={project} /> : <MessageSquare />}<span className="min-w-0 truncate">{projectName(id)}</span></DropdownMenuItem>; })}</DropdownMenuSubContent>
			</DropdownMenuSub>
			: <DropdownMenuItem onClick={() => start(destinations[0])}><SquarePen />New chat in group</DropdownMenuItem>}
		<DropdownMenuSeparator />
		{pinnable.length > 0 && <DropdownMenuItem onClick={() => each(pinnable, task => thread.pin(task))}><Pin />Pin group</DropdownMenuItem>}
		{pinned.length > 0 && <DropdownMenuItem onClick={() => each(pinned, task => thread.pin(task))}><PinOff />Unpin group</DropdownMenuItem>}
		{mode === "code" && <>
			{settleable.length > 0 && <DropdownMenuItem onClick={() => each(settleable, task => thread.settle(task))}><CircleCheck />Settle group</DropdownMenuItem>}
			{settled.length > 0 && <DropdownMenuItem onClick={() => each(settled, task => thread.unsettle(task))}><Undo2 />Reopen group</DropdownMenuItem>}
			{snoozed.length > 0 && <DropdownMenuItem onClick={() => each(snoozed, task => thread.wake(task))}><AlarmClockOff />Wake group</DropdownMenuItem>}
			{snoozable.length > 0 && <DropdownMenuSub>
				<DropdownMenuSubTrigger><Clock />Snooze group</DropdownMenuSubTrigger>
				<DropdownMenuSubContent className="w-56"><SnoozeItems onSnooze={until => each(snoozable, task => thread.snooze(task, until))} onCustom={() => openGroupSnooze(snoozable.map(task => task.id))} /></DropdownMenuSubContent>
			</DropdownMenuSub>}
		</>}
		<DropdownMenuSeparator />
		<DropdownMenuItem onClick={() => openGroupDialog({ kind: "rename", group })}><Pencil />Rename group…</DropdownMenuItem>
		<DropdownMenuItem onClick={() => void actions.ungroup(group)}><Ungroup />Ungroup chats</DropdownMenuItem>
	</>;
}

let snoozing: string[] | undefined;
const snoozeListeners = new Set<() => void>();
function openGroupSnooze(ids?: string[]) { snoozing = ids; for (const listener of snoozeListeners) listener(); }
/** The custom snooze for a group's chats, mounted once beside the group dialog. */
export function GroupSnoozeDialog() {
	const ids = useSyncExternalStore(listener => { snoozeListeners.add(listener); return () => { snoozeListeners.delete(listener); }; }, () => snoozing);
	const { overview } = useWorkspace();
	const thread = useThreadActions();
	const tasks = overview.tasks.filter(task => ids?.includes(task.id));
	return <CustomSnoozeDialog open={Boolean(ids)} onOpenChange={open => { if (!open) openGroupSnooze(undefined); }} onSnooze={until => void (async () => { for (const task of tasks) await thread.snooze(task, until); })()} />;
}

/** Corner radius of a group line's elbow, in px. */
const elbow = 6;
/**
 * The tree lines joining a group's chats to its heading: a rail down the left with a rounded elbow out to each chat's
 * title. Each row draws its own part. Above the last chat, the rail carries on from where the elbow starts to curve,
 * down across the gap to the next row. The colour is solid, so where the rail and an elbow meet there's no bright spot.
 * `branch` is how far down the row the title's middle sits.
 */
export function GroupConnector({ last, branch = "50%" }: { last: boolean; branch?: string }) {
	const line = "pointer-events-none absolute border-[color-mix(in_oklch,var(--muted-foreground)_45%,var(--sidebar))]";
	return <>
		<span aria-hidden className={cn(line, "left-4 top-0 w-3 border-b border-l")} style={{ height: branch, borderBottomLeftRadius: elbow }} />
		{!last && <span aria-hidden className={cn(line, "left-4 -bottom-0.5 border-l")} style={{ top: `calc(${branch} - ${elbow}px)` }} />}
	</>;
}

export type GroupDrop = { active: boolean; onDragOver: (event: DragEvent) => void; onDragLeave: () => void; onDrop: (event: DragEvent) => void };

/** A group's heading: chevron, name and how many chats it lists, with its menu on ⋯ and on right-click. Dropping a chat on it adds the chat. */
export function GroupHeading({ group, members, open, onToggle, mode, drop }: { group: TaskGroup; members: TaskOverview[]; open: boolean; onToggle: () => void; mode: "code" | "chat"; drop?: GroupDrop }) {
	const label = `${group.name}, ${members.length} ${members.length === 1 ? "chat" : "chats"}`;
	return <ContextMenu.Root>
		<ContextMenu.Trigger render={<div role="button" tabIndex={0} aria-expanded={open} aria-label={label} data-group-id={group.id} onClick={onToggle} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onToggle(); } }}
			onDragOver={drop?.onDragOver} onDragLeave={drop?.onDragLeave} onDrop={drop?.onDrop} />}
			className={cn("group/heading mx-2 flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] outline-none hover:bg-sidebar-accent/70 focus-visible:ring-2 focus-visible:ring-ring/40", drop?.active && "bg-primary/10 ring-1 ring-primary/30 ring-inset")}>
			<ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
			<span className="min-w-0 truncate font-medium text-sidebar-foreground">{group.name}</span>
			<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{members.length}</span>
			<DropdownMenu>
				<Tip label="Group actions"><DropdownMenuTrigger render={<button type="button" aria-label={`Actions for ${group.name}`} onClick={event => event.stopPropagation()} className="ml-auto hidden size-5 shrink-0 place-items-center rounded text-muted-foreground group-hover/heading:grid group-has-[:focus-visible]/heading:grid hover:bg-background/70 hover:text-foreground data-popup-open:grid [&_svg]:size-3.5" />}><Ellipsis /></DropdownMenuTrigger></Tip>
				{/* Opens beside the sidebar, so it doesn't cover the group's own chats. */}
				<DropdownMenuContent side="right" align="start" sideOffset={10} className="w-56"><GroupMenuItems group={group} members={members} mode={mode} /></DropdownMenuContent>
			</DropdownMenu>
		</ContextMenu.Trigger>
		<DropdownMenuContent className="w-56"><GroupMenuItems group={group} members={members} mode={mode} /></DropdownMenuContent>
	</ContextMenu.Root>;
}

