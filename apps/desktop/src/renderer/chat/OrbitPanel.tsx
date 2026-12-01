import { useEffect, useState, type ReactNode } from "react";
import { Archive, Ban, Brain, Check, ChevronRight, Circle, CircleCheck, CircleDashed, CircleDot, Clock, Ellipsis, ExternalLink, ListChecks, Orbit as OrbitIcon, PanelRightClose, Pause, Play, RefreshCw, Settings2, X } from "lucide-react";
import { openRequests, type Orbit, type OrbitPlanItem, type OrbitRequest } from "../../shared/orbits";
import { useWorkspace } from "../app/workspace";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Switch } from "../components/ui/switch";
import { ScrollArea } from "../components/ui/scroll-area";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { usePersistedState } from "../lib/persistedState";
import { cn } from "../lib/utils";
import { useOrbits } from "../views/orbitsData";
import { orbitStatus, planProgress, requestGlyphs } from "../views/OrbitsPage";
import { ModelControl } from "./ModelSettings";
import type { ModelSelection } from "../lib/modelPreferences";
import { formatAgoShort } from "@phaseo/app-kit/format";

const planGlyphs: Record<OrbitPlanItem["status"], { Icon: typeof Circle; tone?: string; label: string }> = {
	todo: { Icon: Circle, label: "To do" },
	doing: { Icon: CircleDot, tone: "text-primary", label: "In progress" },
	blocked: { Icon: CircleDashed, tone: "text-warning", label: "Blocked" },
	done: { Icon: CircleCheck, tone: "text-success", label: "Done" },
	dropped: { Icon: Ban, label: "Dropped" },
};

function Section({ Icon, title, count, children, defaultOpen = true }: { Icon: typeof Circle; title: string; count?: number; children: ReactNode; defaultOpen?: boolean }) {
	const [open, setOpen] = usePersistedState(`phaseo.desktop.orbitPanel.${title}`, defaultOpen);
	return <section aria-label={title} className="flex flex-col gap-1 px-3 py-2">
		<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-2 rounded-md px-1 py-1 text-left text-xs font-semibold text-muted-foreground hover:text-foreground">
			<ChevronRight aria-hidden className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} /><Icon aria-hidden className="size-3.5 shrink-0" />{title}
			{count !== undefined && <span className="font-normal text-muted-foreground/60 tabular-nums">{count}</span>}
		</button>
		{open && <div className="flex flex-col gap-1">{children}</div>}
	</section>;
}

/** Beside an Orbit's home chat: what it waits on, its plan, its memory and its settings. */
export function OrbitPanel({ taskId }: { taskId: string }) {
	const { overview, select } = useWorkspace();
	const { orbits, error, run } = useOrbits();
	const [hidden, setHidden] = usePersistedState("phaseo.desktop.orbitPanelHidden", false);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
	const orbit = orbits.find(value => value.homeTaskId === taskId);
	if (!orbit) return null;
	const home = overview.tasks.find(task => task.id === taskId);
	const open = openRequests(orbit, now), snoozed = orbit.requests.filter(request => request.status === "open" && request.snoozedUntil && Date.parse(request.snoozedUntil) > now);
	if (hidden) return <button type="button" title="Show the Orbit panel" aria-label="Show the Orbit panel" onClick={() => setHidden(false)}
		className="flex w-9 shrink-0 flex-col items-center gap-2 border-l border-border pt-3 text-muted-foreground hover:bg-muted/40 hover:text-foreground">
		<OrbitIcon className="size-4" />{open.length > 0 && <span className="text-[11px] font-semibold text-warning tabular-nums">{open.length}</span>}
	</button>;
	const active = orbit.plan.filter(item => item.status !== "done" && item.status !== "dropped"), finished = orbit.plan.filter(item => item.status === "done" || item.status === "dropped");
	return <aside aria-label={`Orbit ${orbit.name}`} className="flex w-80 shrink-0 flex-col border-l border-border bg-background">
		<header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
			<OrbitIcon aria-hidden className={cn("size-4 shrink-0", home?.status === "running" && !orbit.paused ? "text-primary" : "text-muted-foreground")} />
			<div className="min-w-0 flex-1"><p className="truncate text-[13px] font-semibold">{orbit.name}</p><p className="truncate text-2xs text-muted-foreground">{orbitStatus(orbit, home)}, {planProgress(orbit).toLowerCase()}</p></div>
			<DropdownMenu>
				<DropdownMenuTrigger render={<button type="button" aria-label="Orbit actions" className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" />}><Ellipsis className="size-4" /></DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-56">
					{orbit.paused ? <DropdownMenuItem onClick={() => void run({ type: "resume", id: orbit.id })}><Play />Resume</DropdownMenuItem> : <DropdownMenuItem onClick={() => void run({ type: "pause", id: orbit.id })}><Pause />Pause</DropdownMenuItem>}
					<DropdownMenuItem disabled={home?.status === "running" || home?.status === "waiting"} onClick={() => void run({ type: "recycle", id: orbit.id })}><RefreshCw />Start a fresh session</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => void run({ type: "archive", id: orbit.id }).then(result => { if (result) select(undefined); })}><Archive />Archive Orbit</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<button type="button" aria-label="Hide the Orbit panel" title="Hide the Orbit panel" onClick={() => setHidden(true)} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><PanelRightClose className="size-4" /></button>
		</header>
		{error && <p role="alert" className="border-b border-border px-3 py-1.5 text-xs text-destructive">{error}</p>}
		{orbit.paused && <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">Paused. Workers' results wait in its queue until you resume it; you can still message it.</p>}
		<ScrollArea className="min-h-0 flex-1">
			<Section Icon={Clock} title="Waiting on you" count={open.length}>
				{open.length ? open.map(request => <RequestItem key={request.id} orbit={orbit} request={request} now={now} run={run} />) : <p className="px-2 text-xs text-muted-foreground">Nothing right now.</p>}
				{snoozed.length > 0 && <p className="px-2 text-2xs text-muted-foreground">{snoozed.length} snoozed</p>}
			</Section>
			<Section Icon={ListChecks} title="Plan" count={orbit.plan.length}>
				{orbit.plan.length ? [...active, ...finished].map(item => <PlanRow key={item.id} item={item} onOpenThread={item.threadId && overview.tasks.some(task => task.id === item.threadId) ? () => select(item.threadId) : undefined} />) : <p className="px-2 text-xs text-muted-foreground">The Orbit writes its plan here as it starts.</p>}
			</Section>
			<Section Icon={Brain} title="Memory" count={orbit.memory.length} defaultOpen={false}>
				<MemoryList orbit={orbit} run={run} />
			</Section>
			<Section Icon={Settings2} title="Settings" defaultOpen={false}>
				<OrbitSettings orbit={orbit} run={run} />
			</Section>
		</ScrollArea>
	</aside>;
}

type Run = ReturnType<typeof useOrbits>["run"];

function RequestItem({ orbit, request, now, run }: { orbit: Orbit; request: OrbitRequest; now: number; run: Run }) {
	const [reply, setReply] = useState("");
	const [busy, setBusy] = useState(false);
	const glyph = requestGlyphs[request.kind];
	const act = async (work: Promise<unknown>) => { setBusy(true); await work; setBusy(false); };
	const answer = (text: string) => act(run({ type: "answer", id: orbit.id, requestId: request.id, answer: text }));
	return <div className="flex flex-col gap-1.5 rounded-md px-2 py-2 hover:bg-accent/40">
		<div className="flex items-start gap-2">
			<glyph.Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground", glyph.tone)} />
			<div className="min-w-0 flex-1"><p className="text-[13px] leading-snug">{request.title}</p><p className="text-2xs text-muted-foreground">{glyph.label}, {formatAgoShort(request.createdAt, now)}</p></div>
		</div>
		{request.detail && <p className="pl-5.5 text-xs leading-relaxed whitespace-pre-line text-muted-foreground">{request.detail}</p>}
		{request.url && <a href={request.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 pl-5.5 text-xs text-primary hover:underline"><ExternalLink className="size-3" /><span className="truncate">{request.url.replace(/^https:\/\/(www\.)?github\.com\//, "")}</span></a>}
		{request.options && <div className="flex flex-col gap-1 pl-5.5">
			{request.options.map(option => <Button key={option} size="xs" variant={option === request.recommended ? "secondary" : "ghost"} disabled={busy} className="h-auto justify-start py-1 text-left whitespace-normal" onClick={() => void answer(option)}>
				{option}{option === request.recommended && <span className="ml-auto shrink-0 text-2xs text-muted-foreground">Recommended</span>}
			</Button>)}
		</div>}
		{request.kind !== "fyi" && <div className="flex flex-col gap-1 pl-5.5">
			<Textarea value={reply} rows={2} disabled={busy} placeholder={request.options ? "Or answer in your own words…" : request.kind === "review" ? "Approve, or say what to change…" : "Your answer…"} className="min-h-14 text-xs" onChange={event => setReply(event.target.value)}
				onKeyDown={event => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && reply.trim()) { event.preventDefault(); void answer(reply.trim()).then(() => setReply("")); } }} />
		</div>}
		<div className="flex flex-wrap items-center gap-1 pl-5.5">
			{request.kind !== "fyi" && <Button size="xs" disabled={busy || !reply.trim()} onClick={() => void answer(reply.trim()).then(() => setReply(""))}><Check />Send</Button>}
			{request.kind === "review" && !reply.trim() && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void answer("Approved.")}>Approve</Button>}
			{request.kind !== "fyi" && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act(run({ type: "snooze", id: orbit.id, requestId: request.id, until: new Date(now + 24 * 60 * 60 * 1000).toISOString() }))}>Snooze a day</Button>}
			<Button size="xs" variant="ghost" disabled={busy} className="ml-auto text-muted-foreground" onClick={() => void act(run({ type: "dismiss", id: orbit.id, requestId: request.id }))}>{request.kind === "fyi" ? "Got it" : "Dismiss"}</Button>
		</div>
	</div>;
}

function PlanRow({ item, onOpenThread }: { item: OrbitPlanItem; onOpenThread?: () => void }) {
	const glyph = planGlyphs[item.status];
	return <div className={cn("flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/40", (item.status === "done" || item.status === "dropped") && "opacity-70")}>
		<glyph.Icon aria-label={glyph.label} className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground", glyph.tone)} />
		<div className="min-w-0 flex-1">
			<p className={cn("text-[13px] leading-snug", item.status === "dropped" && "line-through")}>{item.title}</p>
			{item.note && <p className="line-clamp-3 text-2xs text-muted-foreground">{item.note}</p>}
			{(onOpenThread || item.pullRequest) && <div className="mt-0.5 flex items-center gap-2 text-2xs">
				{onOpenThread && <button type="button" onClick={onOpenThread} className="text-primary hover:underline">Open worker</button>}
				{item.pullRequest && <a href={item.pullRequest} target="_blank" rel="noreferrer" className="truncate text-primary hover:underline">{item.pullRequest.replace(/^https:\/\/(www\.)?github\.com\//, "")}</a>}
			</div>}
		</div>
	</div>;
}

function MemoryList({ orbit, run }: { orbit: Orbit; run: Run }) {
	const [text, setText] = useState("");
	const add = () => { const value = text.trim(); if (value) void run({ type: "remember", id: orbit.id, text: value }).then(result => { if (result) setText(""); }); };
	return <>
		{orbit.memory.length ? orbit.memory.map(item => <div key={item.id} className="group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/40">
			<p className="min-w-0 flex-1 text-xs leading-relaxed">{item.text}</p>
			<button type="button" aria-label="Forget this" title="Forget this" onClick={() => void run({ type: "forget", id: orbit.id, memoryId: item.id })} className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100"><X className="size-3" /></button>
		</div>) : <p className="px-2 text-xs text-muted-foreground">The Orbit saves what it learns here, such as your preferences and how things are done in this project.</p>}
		<div className="flex items-center gap-1 px-1 pt-1">
			<Input value={text} maxLength={2000} placeholder="Tell it something to remember" className="h-7 text-xs" onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
			<Button size="xs" variant="ghost" disabled={!text.trim()} onClick={add}>Add</Button>
		</div>
	</>;
}

function OrbitSettings({ orbit, run }: { orbit: Orbit; run: Run }) {
	const [goal, setGoal] = useState(orbit.goal);
	const [instructions, setInstructions] = useState(orbit.instructions);
	useEffect(() => { setGoal(orbit.goal); setInstructions(orbit.instructions); }, [orbit.id, orbit.goal, orbit.instructions]);
	const workers: ModelSelection[] = orbit.workers ? [{ harness: orbit.workers.harness, model: orbit.workers.model, ...orbit.workers.accountId ? { accountId: orbit.workers.accountId } : {}, ...orbit.workers.modelOptions ? { options: orbit.workers.modelOptions } : {} }] : [];
	const saveWorkers = (next?: ModelSelection) => void run({ type: "update", id: orbit.id, workers: next ? { harness: next.harness, model: next.model, ...next.accountId ? { accountId: next.accountId } : {}, ...next.options && Object.keys(next.options).length ? { modelOptions: next.options } : {} } : null });
	const changed = goal.trim() !== orbit.goal || instructions !== orbit.instructions;
	return <div className="flex flex-col gap-3 px-2 pb-2">
		<label className="flex flex-col gap-1"><span className="text-xs font-semibold">Goal</span><Textarea value={goal} rows={4} maxLength={8000} className="text-xs" onChange={event => setGoal(event.target.value)} /></label>
		<label className="flex flex-col gap-1"><span className="text-xs font-semibold">Instructions</span><Textarea value={instructions} rows={4} maxLength={16000} className="text-xs" placeholder="Read at the start of every session." onChange={event => setInstructions(event.target.value)} /></label>
		{changed && <div className="flex gap-1"><Button size="xs" disabled={!goal.trim()} onClick={() => void run({ type: "update", id: orbit.id, ...goal.trim() !== orbit.goal ? { goal: goal.trim() } : {}, ...instructions !== orbit.instructions ? { instructions } : {} })}>Save and tell the Orbit</Button><Button size="xs" variant="ghost" onClick={() => { setGoal(orbit.goal); setInstructions(orbit.instructions); }}>Cancel</Button></div>}
		<div className="flex flex-col gap-1.5">
			<span className="text-xs font-semibold">Workers</span>
			<label className="flex items-center gap-2 text-xs"><Switch checked={!orbit.workers} onCheckedChange={same => { if (same) saveWorkers(undefined); }} disabled={!orbit.workers} aria-label="Workers use the Orbit's model" />Use the Orbit's model</label>
			<div className="w-fit"><ModelControl selections={workers} onChange={next => { if (next[0]) saveWorkers(next[0]); }} onSettings={next => saveWorkers(next)} agents openEvent={`phaseo:orbit-workers-${orbit.id}`} /></div>
			<span className="text-2xs text-muted-foreground">{orbit.workers ? "New workers start on this model unless the work needs another." : "Pick a model to start workers on a different one, such as a subscription for routine changes."}</span>
		</div>
	</div>;
}
