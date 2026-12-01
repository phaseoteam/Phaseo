import { useEffect, useState, type ReactNode } from "react";
import { Ban, Brain, Briefcase, ChevronRight, Circle, CircleCheck, CircleDashed, CircleDot, ListChecks, Palette, Users, X } from "lucide-react";
import { orbitColors, orbitShapes, type Orbit, type OrbitColor, type OrbitPlanItem } from "../../shared/orbits";
import { useWorkspace } from "../app/workspace";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Switch } from "../components/ui/switch";
import { ScrollArea } from "../components/ui/scroll-area";
import { usePersistedState } from "../lib/persistedState";
import { cn } from "../lib/utils";
import { ModelControl } from "../chat/ModelSettings";
import type { ModelSelection } from "../lib/modelPreferences";
import { OrbitAvatar, orbitShapeNames } from "./OrbitAvatar";
import { orbitDetailsKey, orbitStatus, planProgress, useOrbits } from "./orbitsData";

const planGlyphs: Record<OrbitPlanItem["status"], { Icon: typeof Circle; tone?: string; label: string }> = {
	todo: { Icon: Circle, label: "To do" },
	doing: { Icon: CircleDot, tone: "text-primary", label: "In progress" },
	blocked: { Icon: CircleDashed, tone: "text-warning", label: "Blocked" },
	done: { Icon: CircleCheck, tone: "text-success", label: "Done" },
	dropped: { Icon: Ban, label: "Dropped" },
};

function Section({ Icon, title, count, children, defaultOpen = true }: { Icon: typeof Circle; title: string; count?: number; children: ReactNode; defaultOpen?: boolean }) {
	const [open, setOpen] = usePersistedState(`phaseo.desktop.orbitDetails.${title}`, defaultOpen);
	return <section aria-label={title} className="flex flex-col gap-1 px-3 py-2">
		<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-2 rounded-md px-1 py-1 text-left text-xs font-semibold text-muted-foreground hover:text-foreground">
			<ChevronRight aria-hidden className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} /><Icon aria-hidden className="size-3.5 shrink-0" />{title}
			{count !== undefined && <span className="font-normal text-muted-foreground/60 tabular-nums">{count}</span>}
		</button>
		{open && <div className="flex flex-col gap-1">{children}</div>}
	</section>;
}

/**
 * Beside an Orbit's chat when its name is clicked: its job, plan, memory, workers and picture. Requests show in the chat
 * itself (OrbitChat.tsx); the actions are in the chat header's menu.
 */
export function OrbitDetails({ taskId }: { taskId: string }) {
	const { overview, select } = useWorkspace();
	const { orbits, error, run } = useOrbits();
	const [open, setOpen] = usePersistedState(orbitDetailsKey, true);
	const orbit = orbits.find(value => value.homeTaskId === taskId);
	if (!orbit || !open) return null;
	const home = overview.tasks.find(task => task.id === taskId);
	const active = orbit.plan.filter(item => item.status !== "done" && item.status !== "dropped"), finished = orbit.plan.filter(item => item.status === "done" || item.status === "dropped");
	const teammates = orbits.filter(value => value.id !== orbit.id && !value.archived);
	return <aside aria-label={`${orbit.name} details`} className="flex w-80 shrink-0 flex-col border-l border-border bg-background">
		<header className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-3">
			<OrbitAvatar avatar={orbit.avatar} className="size-10 rounded-lg" />
			<div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{orbit.name}</p><p className="truncate text-2xs text-muted-foreground">{orbit.primary ? "Primary Orbit, " : ""}{orbitStatus(orbit, home).toLowerCase()}, {planProgress(orbit).toLowerCase()}</p></div>
			<button type="button" aria-label="Hide details" title="Hide details" onClick={() => setOpen(false)} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><X className="size-4" /></button>
		</header>
		{error && <p role="alert" className="border-b border-border px-4 py-1.5 text-xs text-destructive">{error}</p>}
		{orbit.paused && <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">Paused. Its workers' results wait until you resume it; you can still message it.</p>}
		<ScrollArea className="min-h-0 flex-1">
			<Section Icon={Briefcase} title="Job">
				<JobEditor orbit={orbit} run={run} />
			</Section>
			<Section Icon={ListChecks} title="Plan" count={orbit.plan.length}>
				{orbit.plan.length ? [...active, ...finished].map(item => <PlanRow key={item.id} item={item} onOpenThread={item.threadId && overview.tasks.some(task => task.id === item.threadId) ? () => select(item.threadId) : undefined} />) : <p className="px-2 text-xs text-muted-foreground">It writes its plan here once it knows its job.</p>}
			</Section>
			<Section Icon={Brain} title="Memory" count={orbit.memory.length} defaultOpen={false}>
				<MemoryList orbit={orbit} run={run} />
			</Section>
			<Section Icon={Users} title="Workers" defaultOpen={false}>
				<WorkerSettings orbit={orbit} run={run} />
				{teammates.length > 0 && <p className="px-2 pt-1 text-2xs text-muted-foreground">It can also message {teammates.map(value => value.name).join(", ")}.</p>}
			</Section>
			<Section Icon={Palette} title="Picture" defaultOpen={false}>
				<PicturePicker orbit={orbit} run={run} />
			</Section>
		</ScrollArea>
	</aside>;
}

type Run = ReturnType<typeof useOrbits>["run"];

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

function JobEditor({ orbit, run }: { orbit: Orbit; run: Run }) {
	const [job, setJob] = useState(orbit.goal);
	const [instructions, setInstructions] = useState(orbit.instructions);
	useEffect(() => { setJob(orbit.goal); setInstructions(orbit.instructions); }, [orbit.id, orbit.goal, orbit.instructions]);
	const changed = job.trim() !== orbit.goal || instructions !== orbit.instructions;
	return <div className="flex flex-col gap-3 px-2 pb-1">
		<Textarea value={job} rows={4} maxLength={8000} aria-label="Job" className="text-xs" placeholder="Not set yet. Tell it its job in the chat, or write it here." onChange={event => setJob(event.target.value)} />
		<label className="flex flex-col gap-1"><span className="text-xs font-semibold">Instructions</span><Textarea value={instructions} rows={3} maxLength={16000} className="text-xs" placeholder="Rules it reads at the start of every session." onChange={event => setInstructions(event.target.value)} /></label>
		{changed && <div className="flex gap-1"><Button size="xs" disabled={!job.trim() && job !== orbit.goal} onClick={() => void run({ type: "update", id: orbit.id, ...job.trim() !== orbit.goal && job.trim() ? { goal: job.trim() } : {}, ...instructions !== orbit.instructions ? { instructions } : {} })}>Save and tell it</Button><Button size="xs" variant="ghost" onClick={() => { setJob(orbit.goal); setInstructions(orbit.instructions); }}>Cancel</Button></div>}
	</div>;
}

function WorkerSettings({ orbit, run }: { orbit: Orbit; run: Run }) {
	const workers: ModelSelection[] = orbit.workers ? [{ harness: orbit.workers.harness, model: orbit.workers.model, ...orbit.workers.accountId ? { accountId: orbit.workers.accountId } : {}, ...orbit.workers.modelOptions ? { options: orbit.workers.modelOptions } : {} }] : [];
	const save = (next?: ModelSelection) => void run({ type: "update", id: orbit.id, workers: next ? { harness: next.harness, model: next.model, ...next.accountId ? { accountId: next.accountId } : {}, ...next.options && Object.keys(next.options).length ? { modelOptions: next.options } : {} } : null });
	return <div className="flex flex-col gap-1.5 px-2 pb-1">
		<label className="flex items-center gap-2 text-xs"><Switch checked={!orbit.workers} onCheckedChange={same => { if (same) save(undefined); }} disabled={!orbit.workers} aria-label="Workers use the Orbit's model" />Use the Orbit's model</label>
		<div className="w-fit"><ModelControl selections={workers} onChange={next => { if (next[0]) save(next[0]); }} onSettings={next => save(next)} agents openEvent={`phaseo:orbit-workers-${orbit.id}`} /></div>
		<span className="text-2xs text-muted-foreground">{orbit.workers ? "New workers start on this model unless the work needs another." : "The Orbit's own model is in its message box. Pick a model here to start workers on another, such as your Phaseo API key for routine changes."}</span>
	</div>;
}

function PicturePicker({ orbit, run }: { orbit: Orbit; run: Run }) {
	const current = orbit.avatar ?? { shape: "orbit" as const, color: "blue" as const };
	return <div className="flex flex-col gap-2 px-2 pb-1">
		<div role="radiogroup" aria-label="Shape" className="flex flex-wrap gap-1">
			{orbitShapes.map(shape => <button key={shape} type="button" role="radio" aria-checked={current.shape === shape} aria-label={orbitShapeNames[shape]} title={orbitShapeNames[shape]} onClick={() => void run({ type: "update", id: orbit.id, avatar: { ...current, shape } })}
				className={cn("grid size-7 place-items-center rounded-md hover:bg-muted", current.shape === shape && "bg-muted ring-1 ring-border")}><OrbitAvatar avatar={{ shape, color: current.color }} className="size-5" /></button>)}
		</div>
		<div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5">
			{(Object.keys(orbitColors) as OrbitColor[]).map(color => <button key={color} type="button" role="radio" aria-checked={current.color === color} aria-label={color} title={color} onClick={() => void run({ type: "update", id: orbit.id, avatar: { ...current, color } })}
				style={{ backgroundColor: orbitColors[color] }} className={cn("size-5 rounded-md", current.color === color && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-background")} />)}
		</div>
	</div>;
}
