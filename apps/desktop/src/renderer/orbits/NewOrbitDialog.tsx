import { useEffect, useState } from "react";
import { Check, ChevronDown, FolderOpen } from "lucide-react";
import { orbitColors, orbitShapes, type OrbitAvatar as Avatar, type OrbitColor } from "../../shared/orbits";
import { pickerProjects } from "../../shared/projectShelf";
import { isFactoryWorktree } from "../../shared/factory/projects";
import { usablePhaseoAccounts, useWorkspace } from "../app/workspace";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Checkbox } from "../components/ui/checkbox";
import { ProjectIcon } from "../components/ProjectIcon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { ModelControl } from "../chat/ModelSettings";
import { selectionSettings } from "../chat/startChat";
import { useModelPreferences, type ModelSelection } from "../lib/modelPreferences";
import { useModels } from "../lib/useModels";
import { cn } from "../lib/utils";
import { OrbitAvatar, orbitShapeNames } from "./OrbitAvatar";
import { onNewOrbit, useOrbits } from "./orbitsData";

const colorNames: Record<OrbitColor, string> = { blue: "Blue", violet: "Violet", pink: "Pink", red: "Red", orange: "Orange", amber: "Amber", green: "Green", teal: "Teal", slate: "Slate" };
const randomAvatar = (): Avatar => {
	const colors = Object.keys(orbitColors) as OrbitColor[];
	return { shape: orbitShapes[Math.floor(Math.random() * orbitShapes.length)], color: colors[Math.floor(Math.random() * colors.length)] };
};

/**
 * New Orbit, like adding a teammate: a name, a picture and the model it runs on (one of the person's subscriptions or their
 * Phaseo API key), and optionally a project. Its job comes from the person's first message in its chat.
 */
export function NewOrbitDialog() {
	const [open, setOpen] = useState(false);
	const [asPrimary, setAsPrimary] = useState(false);
	useEffect(() => onNewOrbit(options => { setAsPrimary(Boolean(options.primary)); setOpen(true); }), []);
	return <Dialog open={open} onOpenChange={setOpen}>
		{open && <DialogContent className="sm:max-w-md"><NewOrbitForm asPrimary={asPrimary} onDone={() => setOpen(false)} /></DialogContent>}
	</Dialog>;
}

function NewOrbitForm({ asPrimary, onDone }: { asPrimary: boolean; onDone: () => void }) {
	const { overview, newChatProjectId, setMode, select } = useWorkspace();
	const { orbits, error, run } = useOrbits();
	const preferences = useModelPreferences();
	const phaseoAccount = usablePhaseoAccounts(overview)[0];
	const { models: phaseoModels } = useModels("phaseo", phaseoAccount?.id, undefined, undefined, !!phaseoAccount);
	const remembered = preferences.defaultSelection ?? preferences.recentSelection;
	const [name, setName] = useState("");
	const [avatar, setAvatar] = useState<Avatar>(randomAvatar);
	const [model, setModel] = useState<ModelSelection[]>(remembered ? [remembered] : []);
	const projects = pickerProjects(overview.projects.filter(project => !project.worktree && !isFactoryWorktree(project)), newChatProjectId);
	const [projectId, setProjectId] = useState<string>();
	const project = projects.find(value => value.id === projectId);
	const hasPrimary = orbits.some(orbit => orbit.primary && !orbit.archived);
	const [primary, setPrimary] = useState(asPrimary);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (model.length || !phaseoAccount || !phaseoModels.length) return;
		const value = phaseoModels.find(item => item.default) ?? phaseoModels[0];
		setModel([{ harness: "phaseo", accountId: phaseoAccount.id, model: value.id }]);
	}, [model.length, phaseoAccount, phaseoModels]);
	const canCreate = !busy && name.trim().length > 0 && model.length === 1;
	const create = async () => {
		if (!canCreate) return;
		setBusy(true);
		const selection = model[0];
		const result = await run({ type: "create", name: name.trim(), avatar, ...primary || !hasPrimary ? { primary: true } : {}, ...projectId ? { projectId } : {},
			lead: { harness: selection.harness, model: selection.model, ...selection.accountId ? { accountId: selection.accountId } : {}, ...selectionSettings(selection) } });
		setBusy(false);
		if (!result?.homeTaskId) return;
		onDone();
		setMode("orbits"); select(result.homeTaskId);
	};
	const label = "text-[13px] font-semibold";
	return <form className="contents" onSubmit={event => { event.preventDefault(); void create(); }}>
		<DialogHeader>
			<DialogTitle>{asPrimary ? "Create your primary Orbit" : "New Orbit"}</DialogTitle>
			<DialogDescription>{asPrimary ? "Your primary Orbit is the one you talk to first. It checks in, keeps an eye on your other Orbits and hands them work." : "An Orbit is a teammate that owns a job for days or weeks. Tell it the job in its chat."}</DialogDescription>
		</DialogHeader>
		<div className="flex flex-col gap-4">
			<div className="flex items-end gap-3">
				<OrbitAvatar avatar={avatar} className="size-12 rounded-lg" />
				<label className="flex min-w-0 flex-1 flex-col gap-1.5"><span className={label}>Name</span>
					<Input autoFocus value={name} maxLength={80} disabled={busy} placeholder={asPrimary || !hasPrimary ? "Atlas" : "Releases"} onChange={event => setName(event.target.value)} />
				</label>
			</div>
			<div className="flex flex-col gap-1.5">
				<span className={label}>Picture</span>
				<div role="radiogroup" aria-label="Shape" className="flex flex-wrap gap-1">
					{orbitShapes.map(shape => <button key={shape} type="button" role="radio" aria-checked={avatar.shape === shape} aria-label={orbitShapeNames[shape]} title={orbitShapeNames[shape]} disabled={busy} onClick={() => setAvatar(value => ({ ...value, shape }))}
						className={cn("grid size-8 place-items-center rounded-md outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40", avatar.shape === shape && "bg-muted ring-1 ring-border")}>
						<OrbitAvatar avatar={{ shape, color: avatar.color }} className="size-6" />
					</button>)}
				</div>
				<div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5 pt-0.5">
					{(Object.keys(orbitColors) as OrbitColor[]).map(color => <button key={color} type="button" role="radio" aria-checked={avatar.color === color} aria-label={colorNames[color]} title={colorNames[color]} disabled={busy} onClick={() => setAvatar(value => ({ ...value, color }))}
						style={{ backgroundColor: orbitColors[color] }} className={cn("grid size-6 place-items-center rounded-md text-white outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background", avatar.color === color && "ring-2 ring-foreground/70 ring-offset-1 ring-offset-background")}>
						{avatar.color === color && <Check className="size-3.5" />}
					</button>)}
				</div>
			</div>
			<div className="flex flex-col gap-1.5"><span className={label}>Model</span>
				<div className="w-fit"><ModelControl selections={model} onChange={next => setModel(next.slice(0, 1))} onSettings={next => setModel([next])} agents disabled={busy} openEvent="phaseo:new-orbit-model" /></div>
				<span className="text-xs text-muted-foreground">One of your subscriptions or your Phaseo API key. Its workers use the same model unless you pick another in its details.</span>
			</div>
			<div className="flex flex-col gap-1.5"><span className={label}>Project <span className="font-normal text-muted-foreground">(optional)</span></span>
				<DropdownMenu>
					<DropdownMenuTrigger disabled={busy} render={<button type="button" className={cn("flex h-8 w-fit items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[13px] hover:bg-muted", !project && "text-muted-foreground")} />}>
						{project ? <ProjectIcon project={project} className="size-4" /> : <FolderOpen className="size-4" />}{project?.name ?? "No project"}<ChevronDown className="size-3.5 text-muted-foreground" />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start" className="w-60">
						<DropdownMenuItem onClick={() => setProjectId(undefined)}><FolderOpen />No project{!projectId && <Check className="ml-auto" />}</DropdownMenuItem>
						{projects.length > 0 && <DropdownMenuSeparator />}
						{projects.map(value => <DropdownMenuItem key={value.id} onClick={() => setProjectId(value.id)}><ProjectIcon project={value} />{value.name}{value.id === projectId && <Check className="ml-auto" />}</DropdownMenuItem>)}
					</DropdownMenuContent>
				</DropdownMenu>
				<span className="text-xs text-muted-foreground">{project ? "Its home folder. Workers get their own worktrees of it." : "It finds the projects its job needs as it goes."}</span>
			</div>
			{hasPrimary && <label className="flex items-center gap-2 text-[13px]"><Checkbox checked={primary} disabled={busy} onCheckedChange={checked => setPrimary(Boolean(checked))} />Make it your primary Orbit</label>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</div>
		<DialogFooter>
			<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onDone}>Cancel</Button>
			<Button type="submit" size="sm" disabled={!canCreate}>{busy ? "Creating…" : "Create"}</Button>
		</DialogFooter>
	</form>;
}
