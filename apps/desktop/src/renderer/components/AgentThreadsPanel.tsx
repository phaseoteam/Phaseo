import { useEffect, useState } from "react";
import { Bot, ChevronRight, CircleAlert, CircleCheck, CircleDashed, MessageCircleQuestion, Square } from "lucide-react";
import type { TaskOverview } from "../../shared/workspaceOverview";
import { harnessNames } from "../../shared/harnessNames";
import { isActiveAgent, needsInput, stopAllPlan, subagentTree, subagentTreeLines } from "../../shared/subagents";
import { useWorkspace } from "../app/workspace";
import { useSelectedTask } from "../lib/useSelectedTask";
import { cn } from "../lib/utils";
import { ModelStack, modelName } from "../chat/ModelPicker";
import { Tip } from "./ui/tooltip";

function elapsed(task: TaskOverview, now: number) {
	const seconds = Math.max(0, Math.round(((isActiveAgent(task) ? now : Date.parse(task.updatedAt)) - Date.parse(task.createdAt)) / 1000));
	return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}

/** The status at the end of a row: Needs input first, in the warning colour, then work, then how it ended. */
function AgentStatus({ task, now }: { task: TaskOverview; now: number }) {
	const [icon, text, tone] = needsInput(task) ? [<MessageCircleQuestion key="i" />, "Needs input", "text-warning"]
		: task.status === "running" ? [<CircleDashed key="i" className="animate-spin [animation-duration:3s]" />, "Working", "text-info"]
		: task.status === "idle" && task.queueCount ? [<CircleDashed key="i" />, "Queued", "text-muted-foreground"]
		: task.status === "completed" ? [<CircleCheck key="i" />, "Done", "text-success"]
		: task.status === "failed" ? [<CircleAlert key="i" />, "Failed", "text-destructive"]
		: task.status === "interrupted" ? [<Square key="i" className="fill-current" />, "Stopped", "text-muted-foreground"]
		: task.status === "limited" ? [<CircleAlert key="i" />, "Usage limit", "text-warning"]
		: [<CircleDashed key="i" />, "Idle", "text-muted-foreground"];
	return <span data-agent-status={needsInput(task) ? "needs-input" : task.status} className={cn("flex shrink-0 items-center gap-1 text-[11px] font-medium [&_svg]:size-3.5", tone)}>
		{icon}{text}<span className="font-normal tabular-nums text-muted-foreground">{elapsed(task, now)}</span>
	</span>;
}

/**
 * The right pane's Agents tab: every agent this chat started (and the agents they started), live. Each working agent
 * has Stop, which also stops the agents it started; Stop all asks first when it would stop more than one. Agents a
 * harness runs inside its own process (such as Claude Code's Task agents) are listed but can't be stopped one by one.
 */
/** How far each level of agents is indented, in px. A row's icon centre sits 16px in, so a parent's line runs 8px left of its child row. */
const treeIndent = 24;
const treeLine = "pointer-events-none absolute border-[color-mix(in_oklch,var(--muted-foreground)_45%,var(--background))]";
const elbow = 6;
/**
 * The tree lines into an agent started by another agent: a rounded elbow from under its parent's icon to its own icon,
 * the line carrying on down when the parent has more agents after it, and the lines of ancestor levels passing by.
 * Rows bridge the 2px gap below them, never above, so no two lines overlap.
 */
function AgentTreeLines({ depth, last, afterParent, rails }: { depth: number; last: boolean; afterParent: boolean; rails: boolean[] }) {
	const x = (level: number) => (level - 1) * treeIndent + 16 - depth * treeIndent;
	// Under the parent's icon: half its 44px row, less half the icon, plus the gap.
	const top = afterParent ? -14 : 0;
	return <>
		{rails.map((open, at) => open && <span key={at} aria-hidden className={cn(treeLine, "top-0 -bottom-0.5 border-l")} style={{ left: x(at + 1) }} />)}
		<span aria-hidden className={cn(treeLine, "w-3 border-b border-l")} style={{ left: x(depth), top, height: `calc(50% - ${top}px)`, borderBottomLeftRadius: elbow }} />
		{!last && <span aria-hidden className={cn(treeLine, "-bottom-0.5 border-l")} style={{ left: x(depth), top: `calc(50% - ${elbow}px)` }} />}
	</>;
}

export function AgentThreadsPanel({ id, onOpen }: { id?: string; onOpen: (id: string) => void }) {
	const { overview, command, api } = useWorkspace();
	const metadata = overview.tasks.find(task => task.id === id);
	const detail = useSelectedTask(api?.task, id, String(metadata?.revision ?? ""));
	const tree = id ? subagentTree(overview.tasks, id) : [];
	const native = detail.task?.activities?.filter(activity => activity.nativeAgent) ?? [];
	const plan = stopAllPlan(tree);
	const lines = subagentTreeLines(tree);
	const [confirming, setConfirming] = useState(false);
	const [stopping, setStopping] = useState<string[]>([]);
	const [now, setNow] = useState(Date.now());
	useEffect(() => { if (!plan.count) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [plan.count]);
	useEffect(() => { if (!plan.count) setConfirming(false); }, [plan.count]);
	useEffect(() => setConfirming(false), [id]);
	const stop = async (ids: string[]) => {
		setStopping(value => [...value, ...ids]); setConfirming(false);
		try { await Promise.all(ids.map(value => command({ type: "cancel", id: value }))); }
		finally { setStopping(value => value.filter(item => !ids.includes(item))); }
	};
	const waiting = tree.filter(({ task }) => needsInput(task)).length, working = tree.filter(({ task }) => isActiveAgent(task) && !needsInput(task)).length;
	if (!id) return <p className="p-4 text-xs text-muted-foreground">Open a chat to see its agents.</p>;
	return <section aria-label="Agents" className="flex flex-col gap-3 p-3">
		{tree.length > 0 && <div className="flex min-h-8 items-center gap-2 px-1">
			<div className="min-w-0 flex-1 text-[13px]">
				<span className="font-medium">{tree.length === 1 ? "1 agent" : `${tree.length} agents`}</span>
				<span className="text-muted-foreground">{working ? `, ${working} working` : ""}{waiting ? `, ${waiting} ${waiting === 1 ? "needs" : "need"} input` : ""}</span>
			</div>
			{plan.count > 0 && (confirming
				? <div role="group" aria-label="Confirm stopping agents" className="flex items-center gap-1">
					<span className="text-xs text-muted-foreground">Stop {plan.count} agents?</span>
					<button type="button" onClick={() => void stop(plan.ids)} className="flex h-7 items-center rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive hover:bg-destructive/20">Stop all</button>
					<button type="button" onClick={() => setConfirming(false)} className="flex h-7 items-center rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">Cancel</button>
				</div>
				: <button type="button" title="Stop every agent this chat started, and the agents they started" onClick={() => plan.count > 1 ? setConfirming(true) : void stop(plan.ids)}
					className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"><Square className="size-2.5 fill-current" />Stop all</button>)}
		</div>}
		{tree.length > 0 && <div className="flex flex-col gap-0.5">{tree.map(({ task, depth }, index) => {
			const active = isActiveAgent(task), pending = stopping.includes(task.id);
			return <div key={task.id} role="button" tabIndex={0} data-subagent={task.id} onClick={() => onOpen(task.id)} onKeyDown={event => { if (event.key === "Enter") onOpen(task.id); }}
				style={{ marginLeft: `${depth * treeIndent}px` }}
				className="group/agent relative flex min-h-11 min-w-0 items-center gap-2.5 rounded-md py-1.5 pr-1.5 pl-2 text-[13px] outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/40">
				{depth > 0 && <AgentTreeLines depth={depth} {...lines[index]} />}
				<ModelStack models={[task]} size="sm" ringClassName="ring-transparent" />
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="truncate font-medium">{task.title}</span>
					<span className="truncate text-xs text-muted-foreground">{modelName(task)}{task.delegation?.role ? `, ${task.delegation.role}` : ""}</span>
				</span>
				<AgentStatus task={task} now={now} />
				{active && <Tip label={pending ? "Stopping…" : "Stop this agent and the agents it started"}><button type="button" aria-label={`Stop ${task.title}`} disabled={pending} onClick={event => { event.stopPropagation(); void stop([task.id]); }}
					className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"><Square className="size-3 fill-current" /></button></Tip>}
				<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
			</div>;
		})}</div>}
		{native.length > 0 && <div className="flex flex-col gap-1">
			<div className="px-1 text-xs text-muted-foreground">Inside {metadata ? harnessNames[metadata.harness] : "this chat's agent"}. These stop when the chat stops.</div>
			{native.map(activity => <details key={activity.id} className="group/native rounded-md px-2 py-1.5 hover:bg-muted/40">
				<summary className="flex cursor-pointer list-none items-center gap-2.5 text-[13px]">
					<ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/native:rotate-90" />
					<Bot className="size-4 shrink-0 text-muted-foreground" />
					<span className="min-w-0 flex-1 truncate font-medium">{activity.title}</span>
					<span className="shrink-0 text-[11px] text-muted-foreground">{({ pending: "Queued", running: "Working", completed: "Done", failed: "Failed", interrupted: "Stopped" } as const)[activity.nativeAgent!.status]}</span>
				</summary>
				<div className="mt-1 ml-6 flex flex-col gap-1 text-xs text-muted-foreground">
					{activity.nativeAgent!.model && <span>{activity.nativeAgent!.model}</span>}
					{activity.text && <p className="whitespace-pre-wrap text-foreground/80">{activity.text}</p>}
				</div>
			</details>)}
		</div>}
		{!tree.length && !native.length && <p className="px-1 text-xs text-muted-foreground">No agents in this chat yet. When it starts some, they show here and this tab opens.</p>}
		{detail.error && <p role="alert" className="px-1 text-xs text-destructive">{detail.error}</p>}
	</section>;
}
