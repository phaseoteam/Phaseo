import { formatDateParts } from "@phaseo/app-kit/format";
import { useState } from "react";
import { AppWindow, PictureInPicture2, AlarmClock, AlarmClockOff, Archive, CircleCheck, Clock, Copy, Filter, Mail, Pencil, Pin, PinOff, Settings, SquarePen, Trash2, Undo2, RefreshCw, FolderInput } from "lucide-react";
import { hasWoken, isSettled, isSnoozed, settleBlocker, snoozeBlocker, snoozeForever, snoozePresets } from "../../shared/threadLifecycle";
import type { TaskOverview } from "../../shared/workspaceOverview";
import { useWorkspace } from "../app/workspace";
import { TagMenu } from "../components/Tags";
import { Select } from "../components/Select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/ui/dropdown-menu";
import { revealSettingsSection, SettingsButton, settingsInput } from "../settings/SettingsLayout";
import { cn } from "../lib/utils";
import { codeSections, nextAfterParking } from "./codeThreads";
import { offerUndo } from "./threadUndo";
import { openMoveChat } from "./MoveChat";
import { useWorkspacePreferences } from "../lib/workspacePreferences";
import { ThreadGroupItems } from "./ThreadGroups";
import { popoutThreadId, threadWindows, usePoppedOutThreads } from "../lib/threadWindows";

export const snoozeTime = (date: Date) => formatDateParts(date, { weekday: date.getDate() === new Date().getDate() ? undefined : "short", hour: "2-digit", minute: "2-digit" });

/** Settle, snooze, pin and read actions for Code chats, with undo and "open the next chat". */
/** The sidebar's project filter: one id, a list of ids, or empty for all projects. */
type Scope = string | readonly string[];
export function useThreadActions() {
	const { overview, command, selectedId, select, setNewChatProjectId } = useWorkspace();
	const run = (value: Parameters<typeof command>[0]) => command(value);
	// Parking the open chat opens the next one in the list, or a new chat in the same project.
	const moveOn = (task: TaskOverview, scope: Scope) => {
		// A popped-out thread's window has nothing to move on to: it stays open (archiving or deleting the thread closes it).
		if (task.id !== selectedId || popoutThreadId) return;
		const next = nextAfterParking(codeSections(overview.tasks, overview.projects, scope), task.id);
		if (next) select(next.id); else { setNewChatProjectId(task.projectId ?? ""); select(undefined); }
	};
	// Parking several chats at once moves on from the open one at most once, past every chat being parked.
	const moveOnAll = (tasks: readonly TaskOverview[], scope: Scope) => {
		const open = tasks.find(task => task.id === selectedId);
		if (!open) return;
		const next = nextAfterParking(codeSections(overview.tasks, overview.projects, scope), open.id, tasks.map(task => task.id));
		if (next) select(next.id); else { setNewChatProjectId(open.projectId ?? ""); select(undefined); }
	};
	// Runs one command per chat, in turn; the chats it went through for.
	const each = async (tasks: readonly TaskOverview[], value: (task: TaskOverview) => Parameters<typeof command>[0]) => {
		const done: TaskOverview[] = [];
		for (const task of tasks) if (await run(value(task))) done.push(task);
		return done;
	};
	const restore = async (task: TaskOverview) => {
		await run({ type: "unsettle", id: task.id });
		if (task.pinned) await run({ type: "update-task", id: task.id, pinned: true });
		if (task.snoozedUntil && Date.parse(task.snoozedUntil) > Date.now()) await run({ type: "snooze", id: task.id, until: task.snoozedUntil });
	};
	const batch = {
		/** Settles the chats (none blocked) as one action: one "Settled N chats" notice whose Undo reopens every one. */
		settleAll: async (tasks: readonly TaskOverview[], scope: Scope = "") => {
			moveOnAll(tasks, scope);
			const done = await each(tasks, task => ({ type: "settle", id: task.id }));
			if (done.length) offerUndo("Settled", async () => { for (const task of done) await restore(task); }, undefined, done.length);
		},
		unsettleAll: (tasks: readonly TaskOverview[]) => each(tasks, task => ({ type: "unsettle", id: task.id })),
		snoozeAll: async (tasks: readonly TaskOverview[], until: Date, scope: Scope = "") => {
			moveOnAll(tasks, scope);
			const done = await each(tasks, task => ({ type: "snooze", id: task.id, until: until.toISOString() }));
			if (done.length) offerUndo("Snoozed", () => each(done, task => ({ type: "wake", id: task.id })), undefined, done.length);
		},
		wakeAll: (tasks: readonly TaskOverview[]) => each(tasks, task => ({ type: "wake", id: task.id })),
		/** Pins or unpins the chats; unpinning offers one Undo for all of them. */
		pinAll: async (tasks: readonly TaskOverview[], pinned: boolean) => {
			const done = await each(tasks.filter(task => task.pinned !== pinned), task => ({ type: "update-task", id: task.id, pinned }));
			if (!pinned && done.length) offerUndo("Unpinned", () => each(done, task => ({ type: "update-task", id: task.id, pinned: true })), undefined, done.length);
		},
		archiveAll: async (tasks: readonly TaskOverview[], scope: Scope = "") => {
			moveOnAll(tasks, scope);
			const done = await each(tasks, task => ({ type: "update-task", id: task.id, archived: true }));
			if (done.length) offerUndo("Archived", () => each(done, task => ({ type: "update-task", id: task.id, archived: false })), undefined, done.length);
		},
	};
	return {
		...batch,
		settle: async (task: TaskOverview, scope: Scope = "") => {
			const blocked = settleBlocker(task); if (blocked) { await run({ type: "settle", id: task.id }); return; }
			const wasPinned = task.pinned, wasSnoozed = task.snoozedUntil;
			moveOn(task, scope);
			if (!await run({ type: "settle", id: task.id })) return;
			offerUndo("Settled", async () => {
				await run({ type: "unsettle", id: task.id });
				if (wasPinned) await run({ type: "update-task", id: task.id, pinned: true });
				if (wasSnoozed && Date.parse(wasSnoozed) > Date.now()) await run({ type: "snooze", id: task.id, until: wasSnoozed });
			});
		},
		unsettle: (task: TaskOverview) => run({ type: "unsettle", id: task.id }),
		snooze: async (task: TaskOverview, until: Date, scope: Scope = "") => {
			moveOn(task, scope);
			if (await run({ type: "snooze", id: task.id, until: until.toISOString() })) offerUndo("Snoozed", () => run({ type: "wake", id: task.id }));
		},
		wake: (task: TaskOverview) => run({ type: "wake", id: task.id }),
		pin: async (task: TaskOverview) => {
			if (!await run({ type: "update-task", id: task.id, pinned: !task.pinned })) return;
			if (task.pinned) offerUndo("Unpinned", () => run({ type: "update-task", id: task.id, pinned: true }));
		},
		remove: async (task: TaskOverview, scope: Scope = "") => {
			moveOn(task, scope);
			return run({ type: "delete-task", id: task.id });
		},
		archive: async (task: TaskOverview, scope: Scope = "") => {
			moveOn(task, scope);
			if (await run({ type: "update-task", id: task.id, archived: true })) offerUndo("Archived", () => run({ type: "update-task", id: task.id, archived: false }));
		},
		markUnread: (task: TaskOverview) => run({ type: "mark-unread", id: task.id }),
		regenerateTitle: (task: TaskOverview) => run({ type: "regenerate-title", id: task.id }),
		autoSettle: (task: TaskOverview, enabled: boolean) => run({ type: "auto-settle", id: task.id, enabled }),
	};
}

/** The snooze choices (Settings → Threads → Snooze options) as menu items, then Custom… */
export function SnoozeItems({ onSnooze, onCustom }: { onSnooze: (until: Date) => void; onCustom: () => void }) {
	const presets = useWorkspacePreferences().threads.snoozePresets;
	return <>
		{snoozePresets(new Date(), presets).map(preset => <DropdownMenuItem key={preset.id} onClick={() => onSnooze(preset.until)}>{preset.label}<span className="ml-auto pl-4 text-xs text-muted-foreground">{snoozeTime(preset.until)}</span></DropdownMenuItem>)}
		<DropdownMenuItem onClick={() => onSnooze(new Date(snoozeForever))}>Until I wake it</DropdownMenuItem>
		<DropdownMenuSeparator />
		<DropdownMenuItem onClick={onCustom}>Custom…</DropdownMenuItem>
	</>;
}

/** A custom snooze: a date and time, or a duration from now. */
export function CustomSnoozeDialog({ open, onOpenChange, onSnooze }: { open: boolean; onOpenChange: (open: boolean) => void; onSnooze: (until: Date) => void }) {
	const { openSettings } = useWorkspace();
	const [mode, setMode] = useState<"date" | "duration">("date");
	const local = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
	const [when, setWhen] = useState(() => local(new Date(Date.now() + 2 * 3_600_000)));
	const [amount, setAmount] = useState(2);
	const [unit, setUnit] = useState<"minutes" | "hours" | "days">("hours");
	const until = mode === "date" ? new Date(when) : new Date(Date.now() + amount * { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[unit]);
	const valid = !Number.isNaN(until.getTime()) && until.getTime() > Date.now();
	return <Dialog open={open} onOpenChange={onOpenChange}>
		<DialogContent className="sm:max-w-sm">
			<DialogHeader><DialogTitle>Custom snooze</DialogTitle><DialogDescription>Choose when snoozed chats return to your list.</DialogDescription></DialogHeader>
			<div className="flex gap-1 rounded-lg bg-muted p-0.5 text-xs font-medium">{(["date", "duration"] as const).map(value => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)} className={cn("h-7 flex-1 rounded-md", mode === value ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground")}>{value === "date" ? "Date and time" : "Duration"}</button>)}</div>
			{mode === "date"
				? <input type="datetime-local" aria-label="Snooze until" value={when} min={local(new Date())} onChange={event => setWhen(event.target.value)} className={cn(settingsInput, "h-9")} />
				: <div className="flex gap-2"><input type="number" aria-label="Snooze for" min={1} max={999} value={amount} onChange={event => setAmount(Number(event.target.value))} className={cn(settingsInput, "h-9 w-24")} />
					<div className="flex-1"><Select label="Snooze unit" value={unit} onValueChange={value => setUnit(value as typeof unit)} options={[{ value: "minutes", label: "Minutes" }, { value: "hours", label: "Hours" }, { value: "days", label: "Days" }]} /></div></div>}
			<DialogFooter>
				{/* The everyday choices live in Settings, so changing them is one click from here. */}
				<span className="sm:mr-auto"><SettingsButton variant="ghost" onClick={() => { onOpenChange(false); openSettings("threads"); revealSettingsSection("Snooze options"); }}><Settings />Edit snooze options</SettingsButton></span>
				<SettingsButton variant="ghost" onClick={() => onOpenChange(false)}>Cancel</SettingsButton><SettingsButton variant="primary" disabled={!valid} onClick={() => { onSnooze(until); onOpenChange(false); }}>Snooze</SettingsButton></DialogFooter>
		</DialogContent>
	</Dialog>;
}

/** The chat menu, in order: pin, settle, snooze; rename, tags, unread, project filter, project settings, move to project, auto-settle; copy; archive. */
export function ThreadMenuItems({ task, scope, onScope, onRename, onDelete, onCustomSnooze }: { task: TaskOverview; scope?: Scope; onScope?: (id: string) => void; onRename?: () => void; onDelete?: () => void; onCustomSnooze: () => void }) {
	const actions = useThreadActions();
	const { overview, select, setNewChatProjectId, openProjectSettings } = useWorkspace();
	const project = overview.projects.find(value => value.id === task.projectId);
	const settled = isSettled(task), snoozed = isSnoozed(task), woke = hasWoken(task);
	const copy = (text: string) => void navigator.clipboard.writeText(text);
	return <>
		<PopOutItem taskId={task.id} />
		{project && <DropdownMenuItem onClick={() => { setNewChatProjectId(project.id); select(undefined); }}><SquarePen />{project.worktree ? `New chat on ${project.worktree.branch}` : `New chat in ${project.name}`}</DropdownMenuItem>}
		<DropdownMenuItem onClick={() => void actions.pin(task)}>{task.pinned ? <PinOff /> : <Pin />}{task.pinned ? "Unpin chat" : "Pin chat"}</DropdownMenuItem>
		{settled
			? <DropdownMenuItem onClick={() => void actions.unsettle(task)}><Undo2 />Un-settle chat</DropdownMenuItem>
			: <DropdownMenuItem disabled={Boolean(settleBlocker(task))} onClick={() => void actions.settle(task, scope)}><CircleCheck />Settle chat</DropdownMenuItem>}
		{snoozed || woke
			? <DropdownMenuItem onClick={() => void actions.wake(task)}>{snoozed ? <AlarmClockOff /> : <AlarmClock />}{snoozed ? "Wake chat" : "Dismiss wake"}</DropdownMenuItem>
			: <DropdownMenuSub>
				<DropdownMenuSubTrigger disabled={Boolean(snoozeBlocker(task, new Date(Date.now() + 60_000).toISOString()))}><Clock />Snooze</DropdownMenuSubTrigger>
				<DropdownMenuSubContent className="w-56"><SnoozeItems onSnooze={until => void actions.snooze(task, until, scope)} onCustom={onCustomSnooze} /></DropdownMenuSubContent>
			</DropdownMenuSub>}
		<DropdownMenuSeparator />
		{onRename && <DropdownMenuItem onClick={onRename}><Pencil />Rename chat</DropdownMenuItem>}
		<DropdownMenuItem onClick={() => void actions.regenerateTitle(task)}><RefreshCw />Regenerate title</DropdownMenuItem>
		<TagMenu task={task} />
		<DropdownMenuItem disabled={!task.lastCompletedAt} onClick={() => void actions.markUnread(task)}><Mail />Mark unread</DropdownMenuItem>
		<ThreadGroupItems tasks={[task]} trailing />
		{onScope && project && <DropdownMenuItem onClick={() => onScope(scope?.length ? "" : project.id)}><Filter />{scope?.length ? "Show all projects" : `Filter by ${project.name}`}</DropdownMenuItem>}
		{project && <DropdownMenuItem onClick={() => openProjectSettings(project.id)}><Settings />Project settings</DropdownMenuItem>}
		{!task.delegation?.parentTaskId && <DropdownMenuItem disabled={task.archived || ["running", "waiting"].includes(task.status)} onClick={() => openMoveChat(task.id)}><FolderInput />Move to project…</DropdownMenuItem>}
		<DropdownMenuSub>
			<DropdownMenuSubTrigger><Archive />Auto-settle behaviour</DropdownMenuSubTrigger>
			<DropdownMenuSubContent className="w-40">
				<DropdownMenuCheckboxItem checked={task.autoSettle !== false} onCheckedChange={() => void actions.autoSettle(task, true)}>Enabled</DropdownMenuCheckboxItem>
				<DropdownMenuCheckboxItem checked={task.autoSettle === false} onCheckedChange={() => void actions.autoSettle(task, false)}>Disabled</DropdownMenuCheckboxItem>
			</DropdownMenuSubContent>
		</DropdownMenuSub>
		<DropdownMenuSeparator />
		<DropdownMenuSub>
			<DropdownMenuSubTrigger><Copy />Copy</DropdownMenuSubTrigger>
			<DropdownMenuSubContent className="w-40">
				{project && <DropdownMenuItem onClick={() => copy(project.directory)}>Path</DropdownMenuItem>}
				{project?.worktree && <DropdownMenuItem onClick={() => copy(project.worktree!.branch)}>Branch</DropdownMenuItem>}
				<DropdownMenuItem onClick={() => copy(task.id)}>Chat ID</DropdownMenuItem>
			</DropdownMenuSubContent>
		</DropdownMenuSub>
		<DropdownMenuSeparator />
		<DropdownMenuItem disabled={["running", "waiting"].includes(task.status)} onClick={() => void actions.archive(task, scope)}><Archive />Archive chat</DropdownMenuItem>
		{onDelete && <DropdownMenuItem variant="destructive" disabled={["running", "waiting"].includes(task.status)} onClick={onDelete}><Trash2 />Delete chat</DropdownMenuItem>}
	</>;
}

/** Pop out, or Bring back once the chat is in its own window. Hidden inside that window, which has its own way back. */
export function PopOutItem({ taskId }: { taskId: string }) {
	const poppedOut = usePoppedOutThreads().has(taskId);
	if (popoutThreadId || !window.phaseoDesktop?.threadWindows) return null;
	return <>
		{poppedOut
			? <DropdownMenuItem onClick={() => threadWindows.close(taskId)}><AppWindow />Bring back here</DropdownMenuItem>
			: <DropdownMenuItem onClick={() => threadWindows.popOut(taskId)}><PictureInPicture2 />Pop out</DropdownMenuItem>}
		<DropdownMenuSeparator />
	</>;
}

/** Deleting is permanent, so it asks first, naming the chat. */
export function DeleteChatDialog({ task, scope, open, onOpenChange }: { task: TaskOverview; scope?: Scope; open: boolean; onOpenChange: (open: boolean) => void }) {
	const actions = useThreadActions();
	const [busy, setBusy] = useState(false);
	return <Dialog open={open} onOpenChange={onOpenChange}>
		<DialogContent className="sm:max-w-sm">
			<DialogHeader><DialogTitle>Delete this chat?</DialogTitle><DialogDescription>“{task.title}” and any agents it started are deleted with their messages and attachments. This cannot be undone.</DialogDescription></DialogHeader>
			<DialogFooter><SettingsButton variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</SettingsButton><SettingsButton variant="danger" disabled={busy} onClick={() => { setBusy(true); void actions.remove(task, scope).finally(() => { setBusy(false); onOpenChange(false); }); }}>Delete</SettingsButton></DialogFooter>
		</DialogContent>
	</Dialog>;
}

/** Inline title editing for sidebar rows. */
export function RenameInput({ task, onDone, className }: { task: TaskOverview; onDone: () => void; className?: string }) {
	const { command } = useWorkspace();
	return <input autoFocus defaultValue={task.title} maxLength={200} aria-label="Chat title" onClick={event => event.stopPropagation()}
		onBlur={event => { const title = event.target.value.trim(); onDone(); if (title && title !== task.title) void command({ type: "update-task", id: task.id, title }); }}
		onKeyDown={event => { event.stopPropagation(); if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") onDone(); }}
		className={cn("h-6 min-w-0 flex-1 rounded border border-ring bg-background px-1.5 text-[13px] outline-none", className)} />;
}

/** The menu for several picked chats: each action says how many chats it applies to. */
export function BulkMenuItems({ tasks, scope, onDone }: { tasks: TaskOverview[]; scope?: Scope; onDone: () => void }) {
	const actions = useThreadActions();
	const presets = useWorkspacePreferences().threads.snoozePresets;
	const [deleting, setDeleting] = useState(false);
	const pinned = tasks.filter(task => task.pinned), settleable = tasks.filter(task => !settleBlocker(task) && !isSettled(task));
	const snoozable = tasks.every(task => !snoozeBlocker(task, new Date(Date.now() + 60_000).toISOString()));
	const finished = tasks.filter(task => task.lastCompletedAt), stopped = tasks.filter(task => !["running", "waiting"].includes(task.status));
	const each = (list: TaskOverview[], run: (task: TaskOverview) => Promise<unknown>) => { onDone(); void (async () => { for (const task of list) await run(task); })(); };
	const once = (run: () => Promise<unknown>) => { onDone(); void run(); };
	return <>
		{pinned.length > 0 && <DropdownMenuItem onClick={() => once(() => actions.pinAll(pinned, false))}><PinOff />Unpin ({pinned.length})</DropdownMenuItem>}
		<DropdownMenuItem disabled={!settleable.length} onClick={() => once(() => actions.settleAll(settleable, scope))}><CircleCheck />Settle ({settleable.length})</DropdownMenuItem>
		<DropdownMenuSub>
			<DropdownMenuSubTrigger disabled={!snoozable}><Clock />Snooze ({tasks.length})</DropdownMenuSubTrigger>
			<DropdownMenuSubContent className="w-56">{snoozePresets(new Date(), presets).map(preset => <DropdownMenuItem key={preset.id} onClick={() => once(() => actions.snoozeAll(tasks, preset.until, scope))}>{preset.label}<span className="ml-auto pl-4 text-xs text-muted-foreground">{snoozeTime(preset.until)}</span></DropdownMenuItem>)}
				<DropdownMenuItem onClick={() => once(() => actions.snoozeAll(tasks, new Date(snoozeForever), scope))}>Until I wake it</DropdownMenuItem></DropdownMenuSubContent>
		</DropdownMenuSub>
		<DropdownMenuItem disabled={!finished.length} onClick={() => each(finished, task => actions.markUnread(task))}><Mail />Mark unread ({finished.length})</DropdownMenuItem>
		<ThreadGroupItems tasks={tasks} onDone={onDone} />
		<DropdownMenuSeparator />
		<DropdownMenuItem disabled={!stopped.length} onClick={() => once(() => actions.archiveAll(stopped, scope))}><Archive />Archive ({stopped.length})</DropdownMenuItem>
		<DropdownMenuItem variant="destructive" disabled={!stopped.length} closeOnClick={false} onClick={() => setDeleting(true)}><Trash2 />Delete ({stopped.length})</DropdownMenuItem>
		<Dialog open={deleting} onOpenChange={setDeleting}>
			<DialogContent className="sm:max-w-sm">
				<DialogHeader><DialogTitle>Delete {stopped.length === 1 ? "this chat" : `${stopped.length} chats`}?</DialogTitle><DialogDescription>They are deleted with their agents, messages and attachments. This cannot be undone.</DialogDescription></DialogHeader>
				<DialogFooter><SettingsButton variant="ghost" onClick={() => setDeleting(false)}>Cancel</SettingsButton><SettingsButton variant="danger" onClick={() => { setDeleting(false); each(stopped, task => actions.remove(task, scope)); }}>Delete</SettingsButton></DialogFooter>
			</DialogContent>
		</Dialog>
	</>;
}
