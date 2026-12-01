import { useState } from "react";
import { Archive, Check, Crown, Ghost, Download, Ellipsis, ExternalLink, PanelRight, Pause, Pin, PinOff, Play, RefreshCw } from "lucide-react";
import { openRequests, type Orbit, type OrbitRequest } from "../../shared/orbits";
import type { Task } from "../../shared/workspace";
import { errorText, useWorkspace } from "../app/workspace";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { StatusDot } from "../shell/Sidebar";
import { useNow } from "../lib/useNow";
import { cn } from "../lib/utils";
import { formatAgoShort } from "@phaseo/app-kit/format";
import { OrbitAvatar } from "./OrbitAvatar";
import { orbitMood, orbitStatus, requestGlyphs, useCompanion, useOrbitDetailsOpen, useOrbits } from "./orbitsData";

/** An Orbit's chat header: its picture and name (which open its details), what it is doing, and its actions. */
export function OrbitChatHeader({ task }: { task: Task }) {
	const { overview, command, select, api, setError } = useWorkspace();
	const { orbits, run } = useOrbits();
	const [details, setDetails] = useOrbitDetailsOpen();
	const [companion, setCompanion] = useCompanion();
	const orbit = orbits.find(value => value.homeTaskId === task.id);
	const snapshot = overview.tasks.find(value => value.id === task.id);
	const busy = task.status === "running" || task.status === "waiting";
	return <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
		<button type="button" title={details ? "Hide details" : "Show details"} aria-expanded={details} onClick={() => setDetails(!details)} className="flex min-w-0 items-center gap-2 rounded-md py-0.5 pr-2 pl-1 hover:bg-muted">
			<OrbitAvatar avatar={orbit?.avatar} mood={orbit ? orbitMood(orbit, snapshot) : "idle"} motion="all" className="size-7" />
			<span className="truncate text-sm font-semibold">{orbit?.name ?? task.title}</span>
		</button>
		{orbit?.primary && <span className="shrink-0 text-xs text-muted-foreground">Primary</span>}
		<div className="ml-auto flex items-center gap-1.5">
			{orbit && snapshot && <span className="flex h-6 items-center gap-1.5 rounded-md px-1.5 text-[11.5px] text-muted-foreground">{orbit.paused ? <Pause className="size-3" /> : <StatusDot task={snapshot} />}{orbitStatus(orbit, snapshot)}</span>}
			<button type="button" aria-label={details ? "Hide details" : "Show details"} title={details ? "Hide details" : "Show details"} aria-pressed={details} onClick={() => setDetails(!details)}
				className={cn("grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground", details && "text-foreground")}><PanelRight className="size-4" /></button>
			{orbit && <DropdownMenu>
				<DropdownMenuTrigger render={<button type="button" aria-label="Orbit actions" className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" />}><Ellipsis className="size-4" /></DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-56">
					{orbit.paused ? <DropdownMenuItem onClick={() => void run({ type: "resume", id: orbit.id })}><Play />Resume</DropdownMenuItem> : <DropdownMenuItem onClick={() => void run({ type: "pause", id: orbit.id })}><Pause />Pause</DropdownMenuItem>}
					{orbit.primary ? <DropdownMenuItem onClick={() => void run({ type: "unmake-primary", id: orbit.id })}><Crown />No longer primary</DropdownMenuItem> : <DropdownMenuItem onClick={() => void run({ type: "make-primary", id: orbit.id })}><Crown />Make primary</DropdownMenuItem>}
					<DropdownMenuItem onClick={() => void command({ type: "update-task", id: task.id, pinned: !task.pinned })}>{task.pinned ? <PinOff /> : <Pin />}{task.pinned ? "Unpin" : "Pin"}</DropdownMenuItem>
					<DropdownMenuItem onClick={() => setCompanion(companion.awake && companion.orbitId === orbit.id ? { ...companion, awake: false } : { ...companion, awake: true, orbitId: orbit.id })}><Ghost />{companion.awake && companion.orbitId === orbit.id ? "Tuck away companion" : "Show as companion"}</DropdownMenuItem>
					<DropdownMenuItem disabled={busy} onClick={() => void run({ type: "recycle", id: orbit.id })}><RefreshCw />Start a fresh session</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => void api?.exportTask(task.id, "markdown").catch(reason => setError(errorText(reason)))}><Download />Export chat</DropdownMenuItem>
					<DropdownMenuItem onClick={() => void run({ type: "archive", id: orbit.id }).then(result => { if (result) select(undefined); })}><Archive />Archive Orbit</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>}
		</div>
	</header>;
}

/** What the Orbit asks the person, at the end of its chat like an approval: answer with a button or in words, snooze or dismiss. */
export function OrbitRequests({ taskId }: { taskId: string }) {
	const { orbits, error, run } = useOrbits();
	const now = useNow();
	const orbit = orbits.find(value => value.homeTaskId === taskId);
	if (!orbit || orbit.archived) return null;
	const open = openRequests(orbit, now);
	if (!open.length && !error) return null;
	return <div className="flex flex-col gap-3">
		{[...open].reverse().map(request => <RequestCard key={request.id} orbit={orbit} request={request} now={now} run={run} />)}
		{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
	</div>;
}

function RequestCard({ orbit, request, now, run }: { orbit: Orbit; request: OrbitRequest; now: number; run: ReturnType<typeof useOrbits>["run"] }) {
	const [reply, setReply] = useState("");
	const [busy, setBusy] = useState(false);
	const glyph = requestGlyphs[request.kind];
	const act = async (work: Promise<unknown>) => { setBusy(true); await work; setBusy(false); };
	const answer = (text: string) => act(run({ type: "answer", id: orbit.id, requestId: request.id, answer: text }));
	const send = () => { const text = reply.trim(); if (text) void answer(text).then(() => setReply("")); };
	return <section aria-label={glyph.label} aria-busy={busy} className={cn("border-l-2 py-1 pl-3.5", request.kind === "fyi" ? "border-border" : "border-warning")}>
		<div className="flex items-center gap-2 text-[13px] font-semibold">
			<glyph.Icon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", glyph.tone)} /><span className="min-w-0 flex-1">{request.title}</span>
			<span className="shrink-0 text-2xs font-normal text-muted-foreground">{glyph.label}, {formatAgoShort(request.createdAt, now)}</span>
		</div>
		{request.detail && <p data-selectable className="mt-1.5 text-[13px] leading-relaxed whitespace-pre-line text-foreground/85">{request.detail}</p>}
		{request.url && <a href={request.url} target="_blank" rel="noreferrer" className="mt-1.5 flex w-fit items-center gap-1 text-[13px] text-primary hover:underline"><ExternalLink className="size-3.5" />{request.url.replace(/^https:\/\/(www\.)?github\.com\//, "")}</a>}
		{request.options && <div className="mt-2.5 flex flex-wrap gap-1.5">
			{request.options.map(option => <Button key={option} size="sm" variant={option === request.recommended ? "default" : "outline"} disabled={busy} className="h-auto min-h-8 py-1.5 text-left whitespace-normal" title={option === request.recommended ? "Recommended" : undefined} aria-label={option === request.recommended ? `${option} (recommended)` : undefined} onClick={() => void answer(option)}>
				{option === request.recommended && <Check />}{option}
			</Button>)}
		</div>}
		{request.kind !== "fyi" && <Textarea value={reply} rows={2} disabled={busy} aria-label="Your answer" placeholder={request.options ? "Or answer in your own words" : request.kind === "review" ? "Approve, or say what to change" : "Your answer"}
			className="mt-2.5 min-h-14 text-[13px]" onChange={event => setReply(event.target.value)}
			onKeyDown={event => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send(); } }} />}
		<div className="mt-2 flex flex-wrap items-center gap-1.5">
			{request.kind !== "fyi" && <Button size="sm" disabled={busy || !reply.trim()} onClick={send}>Send</Button>}
			{request.kind === "review" && !reply.trim() && <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer("Approved.")}>Approve</Button>}
			{request.kind !== "fyi" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(run({ type: "snooze", id: orbit.id, requestId: request.id, until: new Date(now + 24 * 60 * 60 * 1000).toISOString() }))}>Snooze a day</Button>}
			<Button size="sm" variant="ghost" disabled={busy} className="text-muted-foreground" onClick={() => void act(run({ type: "dismiss", id: orbit.id, requestId: request.id }))}>{request.kind === "fyi" ? "Got it" : "Dismiss"}</Button>
		</div>
	</section>;
}
