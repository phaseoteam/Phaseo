import { useMemo, useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, ChevronRight, Crown, Ellipsis, Pause, Pencil, Pin, PinOff, Play } from "lucide-react";
import { waitingRequests, type Orbit } from "../../shared/orbits";
import type { TaskOverview } from "../../shared/workspaceOverview";
import { isUnread } from "../../shared/threadLifecycle";
import { useWorkspace } from "../app/workspace";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { prefetchTask } from "../lib/useSelectedTask";
import { usePersistedState } from "../lib/persistedState";
import { useNow } from "../lib/useNow";
import { cn } from "../lib/utils";
import { OrbitAvatar } from "./OrbitAvatar";
import { orbitMood, orbitStatus, useOrbits } from "./orbitsData";

function Label({ children }: { children: ReactNode }) {
	return <div className="flex h-8 items-center px-4 pt-2 text-xs font-bold text-sidebar-foreground/70">{children}</div>;
}

/** Orbits mode's sidebar: the primary Orbit, the others (pinned first, then the most recently active) and the archived ones. */
export function OrbitsSidebar() {
	const { overview } = useWorkspace();
	const { orbits, loaded, error, run } = useOrbits();
	const now = useNow();
	const byId = useMemo(() => new Map(overview.tasks.map(task => [task.id, task])), [overview.tasks]);
	const [showArchived, setShowArchived] = usePersistedState("phaseo.desktop.orbitsArchivedOpen", false);
	const active = orbits.filter(orbit => !orbit.archived), archived = orbits.filter(orbit => orbit.archived);
	const primary = active.find(orbit => orbit.primary);
	const others = active.filter(orbit => orbit !== primary).sort((a, b) => {
		const left = byId.get(a.homeTaskId), right = byId.get(b.homeTaskId);
		if (Boolean(left?.pinned) !== Boolean(right?.pinned)) return left?.pinned ? -1 : 1;
		return (right?.updatedAt ?? b.updatedAt).localeCompare(left?.updatedAt ?? a.updatedAt);
	});
	const row = (orbit: Orbit) => <OrbitRow key={orbit.id} orbit={orbit} home={byId.get(orbit.homeTaskId)} now={now} run={run} />;
	return <nav aria-label="Orbits" className="flex flex-col pb-3">
		{error && <p role="alert" className="px-4 py-1 text-xs text-destructive">{error}</p>}
		{primary && <><Label>Primary</Label>{row(primary)}</>}
		{others.length > 0 && <><Label>{primary ? "Your Orbits" : "Orbits"}</Label>{others.map(row)}</>}
		{loaded && !active.length && <p className="px-4 py-6 text-center text-xs text-muted-foreground">Your Orbits will appear here.</p>}
		{archived.length > 0 && <>
			<button type="button" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)} className="mx-2 mt-2 flex h-8 items-center gap-2 rounded-md px-2 text-[12.5px] text-muted-foreground hover:bg-sidebar-accent/70 hover:text-foreground">
				<ChevronRight className={cn("size-3.5 transition-transform", showArchived && "rotate-90")} />Archived Orbits<span className="ml-auto text-[11px] tabular-nums">{archived.length}</span>
			</button>
			{showArchived && archived.map(row)}
		</>}
	</nav>;
}

function OrbitRow({ orbit, home, now, run }: { orbit: Orbit; home?: TaskOverview; now: number; run: ReturnType<typeof useOrbits>["run"] }) {
	const { selectedId, select, command } = useWorkspace();
	const [renaming, setRenaming] = useState(false);
	const selected = orbit.homeTaskId === selectedId;
	const waiting = waitingRequests(orbit, now).length + (home?.approvalsCount ?? 0) + (home?.answersCount ?? 0);
	const working = home?.status === "running" && !orbit.paused;
	const unread = !!home && !working && !waiting && isUnread(home);
	const status = orbitStatus(orbit, home);
	const open = () => { if (!renaming) select(orbit.homeTaskId); };
	return <div role="button" tabIndex={0} aria-current={selected ? "page" : undefined} aria-label={`${orbit.name}, ${waiting ? `${waiting} waiting on you` : status}`} onPointerEnter={() => prefetchTask(orbit.homeTaskId)} onClick={open} onKeyDown={event => { if (event.key === "Enter") open(); }}
		className={cn("group/row mx-2 flex h-9 items-center gap-2.5 rounded-md px-2 text-[13px] text-sidebar-foreground/85 outline-none hover:bg-sidebar-accent/70 focus-visible:ring-2 focus-visible:ring-ring/40", selected && "bg-sidebar-accent text-sidebar-foreground", orbit.archived && "opacity-60")}>
		<span className="relative shrink-0">
			<OrbitAvatar avatar={orbit.avatar} mood={orbitMood(orbit, home, now)} motion="status" simple />
			{working && <span role="img" aria-label="Working" title="Working" className="absolute -right-0.5 -bottom-0.5 size-2 animate-pulse rounded-full bg-primary ring-2 ring-sidebar" />}
			{orbit.paused && <span role="img" aria-label="Paused" title="Paused" className="absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-sidebar text-muted-foreground"><Pause className="size-2.5" /></span>}
		</span>
		{renaming
			? <input autoFocus defaultValue={orbit.name} maxLength={80} aria-label="Orbit name" onClick={event => event.stopPropagation()} className="h-6 min-w-0 flex-1 rounded border border-ring bg-background px-1.5 text-[13px] outline-none"
				onBlur={event => { const name = event.target.value.trim(); setRenaming(false); if (name && name !== orbit.name) void run({ type: "update", id: orbit.id, name }); }}
				onKeyDown={event => { event.stopPropagation(); if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setRenaming(false); }} />
			: <span className={cn("min-w-0 flex-1 truncate", (unread || waiting > 0) && "font-semibold text-sidebar-foreground")}>{orbit.name}</span>}
		{!renaming && home?.pinned && <Pin aria-label="Pinned" className="size-3 shrink-0 text-muted-foreground/70" />}
		{!renaming && waiting > 0 && <span title={`${waiting} waiting on you`} className="shrink-0 text-[11px] font-semibold text-warning tabular-nums group-hover/row:hidden">{waiting}</span>}
		{!renaming && unread && <span role="img" aria-label="Unread" title="Unread" className="size-1.5 shrink-0 rounded-[2px] bg-primary group-hover/row:hidden" />}
		{!renaming && <DropdownMenu>
			<DropdownMenuTrigger render={<button type="button" aria-label={`Actions for ${orbit.name}`} onClick={event => event.stopPropagation()} className="hidden size-5 shrink-0 place-items-center rounded text-muted-foreground group-hover/row:grid group-has-[:focus-visible]/row:grid hover:bg-background/70 hover:text-foreground data-popup-open:grid [&_svg]:size-3.5" />}><Ellipsis /></DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-48">
				<DropdownMenuItem onClick={() => setRenaming(true)}><Pencil />Rename</DropdownMenuItem>
				{!orbit.archived && (orbit.primary
					? <DropdownMenuItem onClick={() => void run({ type: "unmake-primary", id: orbit.id })}><Crown />No longer primary</DropdownMenuItem>
					: <DropdownMenuItem onClick={() => void run({ type: "make-primary", id: orbit.id })}><Crown />Make primary</DropdownMenuItem>)}
				{home && !orbit.archived && <DropdownMenuItem onClick={() => void command({ type: "update-task", id: home.id, pinned: !home.pinned })}>{home.pinned ? <PinOff /> : <Pin />}{home.pinned ? "Unpin" : "Pin"}</DropdownMenuItem>}
				{!orbit.archived && (orbit.paused
					? <DropdownMenuItem onClick={() => void run({ type: "resume", id: orbit.id })}><Play />Resume</DropdownMenuItem>
					: <DropdownMenuItem onClick={() => void run({ type: "pause", id: orbit.id })}><Pause />Pause</DropdownMenuItem>)}
				<DropdownMenuSeparator />
				{orbit.archived
					? <DropdownMenuItem onClick={() => void run({ type: "unarchive", id: orbit.id })}><ArchiveRestore />Restore</DropdownMenuItem>
					: <DropdownMenuItem onClick={() => void run({ type: "archive", id: orbit.id }).then(result => { if (result && selected) select(undefined); })}><Archive />Archive</DropdownMenuItem>}
			</DropdownMenuContent>
		</DropdownMenu>}
	</div>;
}
