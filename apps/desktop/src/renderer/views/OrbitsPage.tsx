import { useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, CircleQuestionMark, Eye, GitPullRequestArrow, Inbox as InboxIcon, Megaphone, Orbit as OrbitIcon, Pause, Plus, ShieldAlert } from "lucide-react";
import { openRequests, waitingRequests, type Orbit, type OrbitRequest, type OrbitWorkers } from "../../shared/orbits";
import type { TaskOverview } from "../../shared/workspaceOverview";
import { usablePhaseoAccounts, useWorkspace } from "../app/workspace";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Switch } from "../components/ui/switch";
import { ScrollArea } from "../components/ui/scroll-area";
import { ProjectIcon } from "../components/ProjectIcon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { ModelControl } from "../chat/ModelSettings";
import { harnessNames, knownModel, modelLabel } from "../chat/ModelPicker";
import { selectionSettings } from "../chat/startChat";
import { useModelPreferences, type ModelSelection } from "../lib/modelPreferences";
import { useModels } from "../lib/useModels";
import { pickerProjects } from "../../shared/projectShelf";
import { isFactoryWorktree } from "../../shared/factory/projects";
import { cn } from "../lib/utils";
import { Group, Row, type Glyph } from "./Inbox";
import { useOrbits } from "./orbitsData";
import { formatAgoShort } from "@phaseo/app-kit/format";
import { Check, ChevronDown, FolderOpen } from "lucide-react";

export const requestGlyphs: Record<OrbitRequest["kind"], Glyph & { label: string }> = {
	decision: { Icon: CircleQuestionMark, tone: "text-warning", label: "Decision" },
	review: { Icon: GitPullRequestArrow, tone: "text-warning", label: "Review" },
	permission: { Icon: ShieldAlert, tone: "text-warning", label: "Permission" },
	fyi: { Icon: Megaphone, label: "For your information" },
};

/** What an Orbit is doing, from its home chat. */
export function orbitStatus(orbit: Orbit, home: TaskOverview | undefined) {
	if (orbit.archived) return "Archived";
	if (orbit.paused) return "Paused";
	if (!home) return "Home chat missing";
	if (home.status === "running") return "Working";
	if (home.status === "waiting") return "Waiting for you in its chat";
	if (home.status === "failed") return "Stopped with an error";
	if (home.status === "limited") return "Usage limit reached";
	if (home.status === "interrupted") return "Stopped";
	return "Idle";
}
export function planProgress(orbit: Orbit) {
	const counted = orbit.plan.filter(item => item.status !== "dropped");
	return counted.length ? `${counted.filter(item => item.status === "done").length} of ${counted.length} done` : "No plan yet";
}

/** The Orbits page: what the Orbits wait on, each Orbit, and New Orbit. Answering happens in the Orbit's own panel. */
export function OrbitsPage() {
	const { overview, select } = useWorkspace();
	const { orbits, error, run } = useOrbits();
	const [creating, setCreating] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
	const byId = useMemo(() => new Map(overview.tasks.map(task => [task.id, task])), [overview.tasks]);
	const active = orbits.filter(orbit => !orbit.archived), archived = orbits.filter(orbit => orbit.archived);
	const waiting = active.flatMap(orbit => openRequests(orbit, now).map(request => ({ orbit, request })));
	const count = active.reduce((total, orbit) => total + waitingRequests(orbit, now).length, 0);
	const showForm = creating || (!orbits.length && !error);
	return <div className="flex h-full min-h-0 w-full flex-col bg-background" data-orbits-page="">
		<header className="flex h-10 min-h-10 shrink-0 items-center gap-2 border-b border-border/60 px-4">
			<h1 className="text-xs font-medium">Orbits</h1>
			<span className="min-w-0 truncate text-2xs text-muted-foreground">{count ? `${count} waiting on you` : active.length ? `${active.length} in orbit` : "None yet"}</span>
			{!showForm && <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setCreating(true)}><Plus />New Orbit</Button>}
		</header>
		{error && <p role="alert" className="shrink-0 border-b border-border/60 px-4 py-1.5 text-xs text-destructive">{error}</p>}
		<ScrollArea className="min-h-0 flex-1">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-4 pb-8">
				{showForm && <NewOrbit onCancel={orbits.length ? () => setCreating(false) : undefined} onCreated={id => { setCreating(false); select(id); }} run={run} />}
				{active.length > 0 && <Group Icon={InboxIcon} label="Waiting on you" count={count}>
					{waiting.length ? waiting.map(({ orbit, request }) => {
						const glyph = requestGlyphs[request.kind];
						return <Row key={`${orbit.id}:${request.id}`} label={`${orbit.name}: ${request.title}`} onOpen={() => select(orbit.homeTaskId)} glyph={glyph} title={request.title}
							aside={formatAgoShort(request.createdAt, now)} meta={<><span className="shrink-0 text-foreground/80">{glyph.label}</span><span className="truncate">{orbit.name}</span></>}
							detail={request.recommended ? `Recommends: ${request.recommended}` : undefined} />;
					}) : <p className="px-3 py-2 text-xs text-muted-foreground">Nothing waits on you. Your Orbits are working.</p>}
				</Group>}
				{active.length > 0 && <Group Icon={OrbitIcon} label="In orbit" count={active.length}>
					{active.map(orbit => <OrbitRow key={orbit.id} orbit={orbit} home={byId.get(orbit.homeTaskId)} now={now} onOpen={() => select(orbit.homeTaskId)} />)}
				</Group>}
				{archived.length > 0 && <Group Icon={Archive} label="Archived" count={archived.length}>
					{archived.map(orbit => <div key={orbit.id} className="flex items-center gap-2">
						<div className="min-w-0 flex-1"><OrbitRow orbit={orbit} home={byId.get(orbit.homeTaskId)} now={now} onOpen={() => select(orbit.homeTaskId)} /></div>
						<Button size="xs" variant="ghost" onClick={() => void run({ type: "unarchive", id: orbit.id })}><ArchiveRestore />Unarchive</Button>
					</div>)}
				</Group>}
			</div>
		</ScrollArea>
	</div>;
}

function OrbitRow({ orbit, home, now, onOpen }: { orbit: Orbit; home?: TaskOverview; now: number; onOpen: () => void }) {
	const waiting = waitingRequests(orbit, now).length;
	return <Row label={orbit.name} onOpen={onOpen} glyph={{ Icon: orbit.paused ? Pause : OrbitIcon, tone: home?.status === "running" && !orbit.paused ? "text-primary" : waiting ? "text-warning" : undefined }}
		title={orbit.name} aside={formatAgoShort(orbit.updatedAt, now)}
		meta={<><span className="shrink-0 text-foreground/80">{waiting ? `${waiting} waiting on you` : orbitStatus(orbit, home)}</span><span className="shrink-0">{planProgress(orbit)}</span>{home && <span className="truncate">{knownModel(home.model)?.name ?? modelLabel(home.model)} on {harnessNames[home.harness]}</span>}</>}
		detail={orbit.goal} />;
}

/**
 * New Orbit: a name, what it owns, a project, the model its home chat runs on and the model its workers start on. Both models
 * come from the same picker as a new chat, so either can be the person's own subscription (Claude, Codex, Cursor…) or their
 * Phaseo API key.
 */
function NewOrbit({ onCancel, onCreated, run }: { onCancel?: () => void; onCreated: (homeTaskId: string) => void; run: ReturnType<typeof useOrbits>["run"] }) {
	const { overview, newChatProjectId } = useWorkspace();
	const preferences = useModelPreferences();
	const phaseoAccount = usablePhaseoAccounts(overview)[0];
	const { models: phaseoModels } = useModels("phaseo", phaseoAccount?.id, undefined, undefined, !!phaseoAccount);
	const remembered = preferences.defaultSelection ?? preferences.recentSelection;
	const [name, setName] = useState("");
	const [goal, setGoal] = useState("");
	const [instructions, setInstructions] = useState("");
	const projects = pickerProjects(overview.projects.filter(project => !project.worktree && !isFactoryWorktree(project)), newChatProjectId);
	const [projectId, setProjectId] = useState<string | undefined>(() => projects.find(project => project.id === newChatProjectId)?.id ?? projects[0]?.id);
	const project = projects.find(value => value.id === projectId);
	const [lead, setLead] = useState<ModelSelection[]>(remembered ? [remembered] : []);
	const [sameWorkers, setSameWorkers] = useState(true);
	const [workers, setWorkers] = useState<ModelSelection[]>([]);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (lead.length || !phaseoAccount || !phaseoModels.length) return;
		const model = phaseoModels.find(value => value.default) ?? phaseoModels[0];
		setLead([{ harness: "phaseo", accountId: phaseoAccount.id, model: model.id }]);
	}, [lead.length, phaseoAccount, phaseoModels]);
	const canCreate = !busy && name.trim().length > 0 && goal.trim().length > 0 && lead.length === 1 && (sameWorkers || workers.length === 1);
	const create = async () => {
		if (!canCreate) return;
		setBusy(true);
		const selection = lead[0], settings = selectionSettings(selection), worker = sameWorkers ? undefined : workers[0];
		const workerDefaults: OrbitWorkers | undefined = worker ? { harness: worker.harness, model: worker.model, ...worker.accountId ? { accountId: worker.accountId } : {}, ...worker.options && Object.keys(worker.options).length ? { modelOptions: worker.options } : {} } : undefined;
		const result = await run({ type: "create", name: name.trim(), goal: goal.trim(), ...instructions.trim() ? { instructions: instructions.trim() } : {}, ...projectId ? { projectId } : {},
			lead: { harness: selection.harness, model: selection.model, ...selection.accountId ? { accountId: selection.accountId } : {}, ...settings },
			...workerDefaults ? { workers: workerDefaults } : {} });
		setBusy(false);
		if (result?.homeTaskId) onCreated(result.homeTaskId);
	};
	const label = "text-[13px] font-semibold";
	return <section aria-label="New Orbit" className="flex flex-col gap-4 border-b border-border/60 px-3 pb-6">
		<div className="flex items-start gap-3">
			<OrbitIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
			<div className="min-w-0 flex-1">
				<h2 className="text-sm font-semibold">New Orbit</h2>
				<p className="text-xs text-muted-foreground">An Orbit owns a goal for days or weeks. It plans the work, runs agents in parallel, remembers what it learns and asks you only when it needs you.</p>
			</div>
		</div>
		<label className="flex flex-col gap-1.5"><span className={label}>Name</span><Input value={name} maxLength={80} disabled={busy} placeholder="Checkout" onChange={event => setName(event.target.value)} /></label>
		<label className="flex flex-col gap-1.5"><span className={label}>What should it own?</span>
			<Textarea value={goal} maxLength={8000} disabled={busy} rows={4} placeholder="Own checkout: keep it fast, fix what breaks, and land the new payment methods." onChange={event => setGoal(event.target.value)} />
			<span className="text-xs text-muted-foreground">Give it a responsibility, not a single fix.</span>
		</label>
		<div className="flex flex-col gap-1.5"><span className={label}>Project</span>
			<DropdownMenu>
				<DropdownMenuTrigger disabled={busy} render={<button type="button" className={cn("flex h-8 w-fit items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[13px] hover:bg-muted", !project && "text-muted-foreground")} />}>
					{project ? <ProjectIcon project={project} className="size-4" /> : <FolderOpen className="size-4" />}{project?.name ?? "No project"}<ChevronDown className="size-3.5 text-muted-foreground" />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-60">
					{projects.map(value => <DropdownMenuItem key={value.id} onClick={() => setProjectId(value.id)}><ProjectIcon project={value} />{value.name}{value.id === projectId && <Check className="ml-auto" />}</DropdownMenuItem>)}
					{projects.length > 0 && <DropdownMenuSeparator />}
					<DropdownMenuItem onClick={() => setProjectId(undefined)}><FolderOpen />No project{!projectId && <Check className="ml-auto" />}</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<span className="text-xs text-muted-foreground">{project ? "Workers each get their own worktree of it, so they can work in parallel." : "Without a project, workers share one folder in Phaseo's data."}</span>
		</div>
		<div className="flex flex-col gap-1.5"><span className={label}>Orbit model</span>
			<div className="w-fit"><ModelControl selections={lead} onChange={next => setLead(next.slice(0, 1))} onSettings={next => setLead([next])} agents disabled={busy} openEvent="phaseo:orbit-lead-model" /></div>
			<span className="text-xs text-muted-foreground">Plans, reviews and talks to you. Use one of your subscriptions or your Phaseo API key.</span>
		</div>
		<div className="flex flex-col gap-2">
			<label className="flex items-center gap-2.5 text-[13px]"><Switch checked={sameWorkers} disabled={busy} onCheckedChange={setSameWorkers} aria-label="Workers use the Orbit's model" /><span>Workers use the Orbit's model</span></label>
			{!sameWorkers && <div className="flex flex-col gap-1.5 pl-1">
				<div className="w-fit"><ModelControl selections={workers} onChange={next => setWorkers(next.slice(0, 1))} onSettings={next => setWorkers([next])} agents disabled={busy} openEvent="phaseo:orbit-worker-model" /></div>
				<span className="text-xs text-muted-foreground">The model workers start on, for example a faster one for routine changes. The Orbit can still pick another for a piece of work that needs it.</span>
			</div>}
		</div>
		<label className="flex flex-col gap-1.5"><span className={label}>Instructions <span className="font-normal text-muted-foreground">(optional)</span></span>
			<Textarea value={instructions} maxLength={16000} disabled={busy} rows={3} placeholder="Open draft pull requests. Ask before changing the database schema." onChange={event => setInstructions(event.target.value)} />
		</label>
		<p className="text-xs text-muted-foreground">The Orbit runs with full access in its project and uses {lead[0] ? `${harnessNames[lead[0].harness]}` : "the chosen account"} for its own turns. Each worker is billed to the account it runs on.</p>
		<div className="flex items-center gap-2">
			<Button size="sm" disabled={!canCreate} onClick={() => void create()}><OrbitIcon />{busy ? "Starting…" : "Put in orbit"}</Button>
			{onCancel && <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
		</div>
		<p className="flex items-center gap-1.5 text-2xs text-muted-foreground"><Eye className="size-3" />Its plan, memory and requests show beside its chat, and you can change any of them.</p>
	</section>;
}
