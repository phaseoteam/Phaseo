import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { pickerProjects } from "../../shared/projectShelf";
import { BookOpen, Box, Bug, Check, ChevronDown, CircleDot, Code2, Columns3, LoaderCircle, FolderOpen, FolderPlus, Gauge, GitFork, Layers, Lightbulb, ListChecks, PenLine, Plug, PowerOff, Search, ShieldCheck, UserRound } from "lucide-react";
import { isFactoryWorktree } from "../../shared/factory/projects";
import { settingsProject } from "../../shared/projectSettings";
import { ProjectIcon } from "../components/ProjectIcon";
import { ScrollArea } from "../components/ui/scroll-area";
import { retiredHarnesses, type Task } from "../../shared/workspace";
import { errorText, usablePhaseoAccounts, useWorkspace } from "../app/workspace";
import { useModelPreferences, type ModelSelection } from "../lib/modelPreferences";
import { useModels } from "../lib/useModels";
import { usePersistedState } from "../lib/persistedState";
import { useConnectedHarnessesState } from "../lib/useConnectedHarnesses";
import { cn } from "../lib/utils";
import { ModelLogo } from "../components/ModelLogo";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Composer, ComposerChip } from "./Composer";
import { ComposerNotice } from "./ComposerBanner";
import { ComposerOverflowMenu, ModeBlock, PermissionMenu, PermissionsFooterMenu, PlanIndicator, type PermissionMode } from "./ComposerControls";
import { useComposerMenu } from "./ComposerMenu";
import { openModelPickerEvent, useModelSettingActions, type ComposerAction } from "./composerActions";
import { useComposerEditor } from "./composerEditor";
import { composeMessage, mentionToken, type Mention } from "../lib/mentions";
import { endTriage, startTriage, useTriage } from "../shell/Triage";
import { triageTitle, withoutPlaybookLink, type TriagePreparation } from "../../shared/triage";
import { Switch } from "../components/ui/switch";
import { Button } from "../components/ui/button";
import { MAX_COMPARE, harnessNames, knownModel, modelLabel, sameSelection } from "./ModelPicker";
import { ModelControl } from "./ModelSettings";
import { SignInCard } from "./SignInCard";
import { startChat } from "./startChat";
import { AutopilotControl, type AutopilotSetting } from "./Autopilot";
import { useWorkspacePreferences } from "../lib/workspacePreferences";
import { newChatDraftEvent, newChatDraftKey, newChatIssueKey, type NewChatIssueLink } from "../lib/newChatDraft";
import { useWorktreeTarget, WorktreeTargetControls } from "./WorktreeTarget";
import { OutOfUsageOffer } from "./OutOfUsageOffer";
import { attachmentLimitBytes, fileMentionLabel, sortDroppedFiles } from "../../shared/attachmentLimits";

// Loaded when first shown: most windows never need it.
const Welcome = lazy(() => import("../views/Welcome").then(module => ({ default: module.Welcome })));

const suggestions = [
	{ icon: PenLine, label: "Write", prompt: "Help me write " },
	{ icon: Search, label: "Research a topic", prompt: "Research and summarise what's known about " },
	{ icon: BookOpen, label: "Explain", prompt: "Explain in simple terms how " },
	{ icon: Lightbulb, label: "Brainstorm", prompt: "Brainstorm ten ideas for " },
	{ icon: ListChecks, label: "Make a plan", prompt: "Make a step-by-step plan to " },
];

function greeting() {
	const hour = new Date().getHours();
	return hour < 5 ? "Working late?" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

export function NewChat() {
	const { api, overview, ready, command, setOverview, setError, mode, select, openCompare, saveCompareGroup, newChatGroup: chosenGroup, setNewChatGroup, newChatProjectId, setNewChatProjectId, openSettings, openUsage, welcome, welcomeSkipped, closeWelcome } = useWorkspace();
	const [draft, setDraft] = usePersistedState(newChatDraftKey, "");
	// "Start a chat" on the Issues page: the issue the new chat links once it exists.
	const [issueLink, setIssueLink] = usePersistedState<NewChatIssueLink | undefined>(newChatIssueKey, undefined);
	// Images wait here until the chat exists; the draft holds a chip for each, keyed by a local id.
	const [images, setImages] = useState<Record<string, File>>({});
	const [busy, setBusy] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);

	const [planMode, setPlanMode] = usePersistedState<Task["mode"]>("phaseo.desktop.draftMode", "code");
	const [permissionMode, setPermissionMode] = usePersistedState<NonNullable<Task["permissionMode"]>>("phaseo.desktop.draftPermissions", "supervised");
	// Autopilot is chosen afresh for each new chat, never remembered.
	const [autopilot, setAutopilot] = useState<AutopilotSetting>();
	const workspacePreferences = useWorkspacePreferences();
	// While Thread groups is off, the chosen group is neither shown nor joined; it is kept for when the setting is back on.
	const newChatGroup = workspacePreferences.threadGroups ? chosenGroup : undefined;
	const preferences = useModelPreferences();
	const phaseoAccount = usablePhaseoAccounts(overview)[0];
	const { harnesses: connected, loaded: connectedLoaded } = useConnectedHarnessesState();
	const hasAgent = !!phaseoAccount || [...connected].some(harness => harness !== "phaseo");
	// Checking the local agents takes seconds at startup, so the last answer stands in until this one arrives.
	const [hadAgent, setHadAgent] = usePersistedState("phaseo.desktop.hadConnectedAgent", false);
	const known = ready && connectedLoaded;
	useEffect(() => { if (known || hasAgent) setHadAgent(hasAgent); }, [known, hasAgent, setHadAgent]);
	const { models: phaseoModels } = useModels("phaseo", phaseoAccount?.id, undefined, undefined, !!phaseoAccount);
	const remembered = preferences.defaultSelection ?? preferences.recentSelection;
	const [selections, setSelections] = useState<ModelSelection[]>(remembered ? [remembered] : []);
	const code = mode === "code";
	// Factory's per-item worktrees stay out of the picker; their threads still list.
	const projects = pickerProjects(overview.projects.filter(project => !project.worktree?.removedAt && !isFactoryWorktree(project)), newChatProjectId);
	const project = projects.find(value => value.id === newChatProjectId);
	const worktree = useWorktreeTarget(api, code ? project?.id : undefined, setOverview);
	// Project defaults apply when a project is chosen; the person can still change each one before sending.
	const projectDefaults = code ? settingsProject(overview.projects, project?.id)?.settings : undefined;
	const hidden = projectDefaults?.disabledHarnesses;
	const turnedOff = selections.find(value => hidden?.includes(value.harness));
	const defaultsFor = useRef<string>(undefined);
	useEffect(() => {
		if (!code || !project || defaultsFor.current === project.id) return;
		defaultsFor.current = project.id;
		const settings = settingsProject(overview.projects, project.id)?.settings;
		// A project default on a retired agent (Grok CLI) is skipped; new chats start with the last model picked instead.
		if (settings?.defaultModel && !retiredHarnesses.includes(settings.defaultModel.harness)) setSelections([settings.defaultModel]);
		if (settings?.defaultPermissionMode) setPermissionMode(settings.defaultPermissionMode);
		if (settings?.defaultWorkspace) worktree.setMode(settings.defaultWorkspace);
	}, [code, project, overview.projects, setPermissionMode, worktree]);
	// Triage (from the command palette) runs in the build's own source, which the main process fetches first.
	const triage = useTriage(), triaging = code && triage.status !== "idle";
	const preparation = triage.status === "ready" ? triage.preparation : undefined;
	const [offerPullRequest, setOfferPullRequest] = useState(false);
	const prefilled = useRef<TriagePreparation>(undefined);

	useEffect(() => {
		if (selections.length || !phaseoAccount || !phaseoModels.length) return;
		const model = phaseoModels.find(value => value.default) ?? phaseoModels.find(value => /claude-sonnet|gpt-6\b/i.test(value.id)) ?? phaseoModels[0];
		setSelections([{ harness: "phaseo", accountId: phaseoAccount.id, model: model.id }]);
	}, [selections.length, phaseoAccount, phaseoModels]);
	const compare = !code && selections.length > 1;
	// Code fans one prompt out to several models, each in its own worktree from the chosen base, and compares them.
	const fanOut = code && selections.length > 1;
	const editor = useComposerEditor({ value: draft, onChange: setDraft, disabled: busy, onFiles: files => addImages(files),
		placeholder: compare ? "Ask every model the same question…" : fanOut ? "Describe a change for every model to make…" : triaging ? "Describe what went wrong (optional)…" : code ? (project ? `Describe a change to ${project.name}…` : "Choose a project, then describe what to build…") : "Message Phaseo…" });
	// Native commands depend on one agent, so comparing models offers saved prompts, chats and files only.
	const plan = planMode === "plan", full = permissionMode === "full-access", edits = permissionMode === "accept-edits";
	const settingActions = useModelSettingActions(selections.length === 1 ? selections[0] : undefined, next => setSelections([next]));
	const actions: ComposerAction[] = [
		{ id: "mcp", label: "MCP", description: "Manage MCP servers", icon: <Plug />, run: () => openSettings("mcp") },
		{ id: "model", label: "Model", description: compare ? "Choose the models to compare" : "Choose the model", icon: <Box />, run: () => window.dispatchEvent(new Event(openModelPickerEvent)) },
		...code ? [
			{ id: "plan", label: "Plan mode", description: plan ? "Turn plan mode off" : "Turn plan mode on: the agent proposes a plan before changing anything", icon: <ListChecks />, checked: plan, run: () => setPlanMode(plan ? "code" : "plan") },
			{ id: "permissions", label: "Permissions", hint: full ? "Full access" : edits ? "Accept edits" : "Ask first", icon: <ShieldCheck />, options: [
				{ id: "permissions:supervised", label: "Ask first", description: "Approve commands and file changes before they run", icon: null, checked: !full && !edits, run: () => setPermissionMode("supervised") },
				{ id: "permissions:accept-edits", label: "Accept edits", description: "File changes apply without asking; commands still ask first", icon: null, checked: edits, run: () => setPermissionMode("accept-edits") },
				{ id: "permissions:full-access", label: "Full access", description: "The agent runs commands and edits files without asking", icon: null, checked: full, run: () => setPermissionMode("full-access") },
			] },
		] : [],
		{ id: "accounts", label: "Accounts", description: "Manage accounts and usage", icon: <UserRound />, run: () => openSettings("accounts") },
		{ id: "usage", label: "Usage", description: "Open usage and limits", icon: <Gauge />, run: () => openUsage() },
		...settingActions,
	];
	const menu = useComposerMenu({ editor, harness: compare || fanOut ? undefined : selections[0]?.harness, accountId: selections[0]?.accountId, projectId: code ? project?.id : undefined, actions });
	const message = composeMessage(draft);
	useEffect(() => { editor.focus(); }, [mode, editor.editor]); // Focus follows the mode switch and the editor's first mount.
	// A pull request hand-off (Ask, Explain, Fix findings) puts its task here for the person to read over and send.
	useEffect(() => {
		const receive = (event: Event) => { const detail = (event as CustomEvent<{ text?: unknown; issue?: NewChatIssueLink }>).detail, text = detail?.text; if (typeof text !== "string") return; setDraft(text); setIssueLink(detail.issue); setPlanMode("code"); requestAnimationFrame(() => editor.focus("end")); };
		window.addEventListener(newChatDraftEvent, receive); return () => window.removeEventListener(newChatDraftEvent, receive);
	}, [editor, setDraft, setPlanMode, setIssueLink]);
	// Once the source is ready, the message box points the agent at the playbook and the person adds what went wrong.
	useEffect(() => {
		if (!preparation || prefilled.current === preparation) return;
		prefilled.current = preparation;
		setOverview(preparation.workspace); setNewChatProjectId(preparation.projectId); setOfferPullRequest(false);
		// Keeps what the person typed while the source was fetching; a retry swaps the earlier playbook link for this one.
		const link = `Read ${mentionToken({ kind: "file", ref: preparation.playbook, label: "triage-playbook.md" })} and follow it.\n\n`;
		setDraft(current => link + withoutPlaybookLink(current));
		requestAnimationFrame(() => editor.focus("end"));
	}, [preparation, editor, setDraft, setOverview, setNewChatProjectId]);
	const leaveTriage = () => { endTriage(); setDraft(withoutPlaybookLink); };
	// Autopilot runs with full access, so choosing anything less turns it off.
	const changePermission = (value: PermissionMode) => { setPermissionMode(value); if (value !== "full-access") setAutopilot(undefined); };
	const shownPermission = autopilot ? "full-access" : permissionMode;
	const attached = message.images.flatMap(id => images[id] ? [images[id]] : []);
	useEffect(() => { if (code) setSelections(current => current.length > 1 ? current.slice(0, 1) : current); }, [code]);

	const recent = useMemo(() => {
		const seen: ModelSelection[] = [];
		for (const value of [preferences.defaultSelection, ...preferences.recent]) if (value && !seen.some(item => sameSelection(item, value))) seen.push(value);
		return seen.slice(0, 3);
	}, [preferences]);

	// Until the accounts and local agents have been read, "none connected" isn't known: the composer shows if there was an
	// agent last time, and otherwise nothing, rather than a sign-in card that may vanish a moment later.
	const signInUnknown = !known && !hasAgent && !hadAgent;
	const needsSignIn = known && !hasAgent;
	const showWelcome = needsSignIn && !welcomeSkipped;
	const canSend = !busy && (!!message.text || attached.length > 0) && selections.length > 0 && !turnedOff && (!code || !!project) && (!fanOut || (!!worktree.createInWorktree && !triaging)) && (!triaging || (!!preparation && project?.id === preparation.projectId));

	async function submit() {
		if (!api || !canSend) return;
		setBusy(true);
		const known = new Set(overview.tasks.map(task => task.id));
		try {
			const prepared = await menu.prepare(message.text), shared = { text: prepared.text, images: attached, threadReferences: message.threadReferences, githubReferences: message.githubReferences, nativeAction: prepared.nativeAction };
			if (compare || fanOut) {
				const ids: string[] = [];
				for (const selection of selections) { const id = await startChat(api, command, known, fanOut ? { selection, mode: planMode, projectId: project?.id, permissionMode, create: worktree.createInWorktree, ...shared } : { selection, mode: "chat", ...shared }); if (id) ids.push(id); }
				if (ids.length) {
					const group = { id: crypto.randomUUID(), title: draft.trim().split("\n")[0].slice(0, 80) || (fanOut ? "Code comparison" : "Model comparison"), taskIds: ids, createdAt: new Date().toISOString() };
					await linkIssue(ids);
					await saveCompareGroup(group); setDraft(""); setImages({}); openCompare(group.id, fanOut ? "code" : "chat");
				}
			} else {
				// The playbook is written now, so its diagnostics are as fresh as the message; triage works in the checkout itself, never a new worktree.
				if (triaging && preparation) await api.writeTriagePlaybook(preparation.projectId, preparation.playbook, { offerPullRequest });
				const id = await startChat(api, command, known, { selection: selections[0], mode: code ? planMode : "chat", projectId: code ? project?.id : undefined, permissionMode: code ? permissionMode : undefined, create: code && !triaging ? worktree.create : undefined, ...code && autopilot && workspacePreferences.autopilot ? { autopilot } : {}, ...shared });
				if (id) {
					// Named for the problem, not for the playbook link the message starts with.
					if (triaging) { endTriage(); void command({ type: "update-task", id, title: triageTitle(prepared.text) }); }
					await linkIssue([id]);
					// "New chat in group": the chat joins the group once it exists. The group is made again if it emptied meanwhile.
					if (newChatGroup) { const joined = await command({ type: "set-group", ids: [id], group: newChatGroup }); if (joined) setNewChatGroup(undefined); }
					setDraft(""); setImages({}); setAutopilot(undefined); select(id);
				}
			}
		} catch (reason) { setError(errorText(reason)); }
		finally { setBusy(false); }
	}

	/** Links the handed-over issue to the new chats; a failure shows in the error banner and the chats stand. */
	async function linkIssue(ids: string[]) {
		const issue = issueLink;
		if (!issue) return;
		setIssueLink(undefined);
		for (const id of ids) await command(issue.reference ? { type: "link-issue", id, reference: issue.reference } : { type: "link-tracker-issue", id, url: issue.url ?? "" });
	}

	/** A drawn-on image takes the original's place under a new id, so its chips and thumbnail show the drawing. */
	async function replaceImage(image: Mention, file: File) {
		if (file.size > attachmentLimitBytes) { setError(`The drawn-on ${file.name} is larger than 10 MB.`); return false; }
		const id = crypto.randomUUID();
		// The original stays while the draft lasts: undo in the message box brings its chip back. Only images whose chips
		// are in the message are sent, so a kept original costs nothing.
		setImages(current => ({ ...current, [id]: file }));
		editor.replace(image.ref, { kind: "image", ref: id, label: file.name });
		return true;
	}

	function addImages(files: File[]) {
		// Images, PDFs and text upload once the chat exists; the main process checks each then.
		const added = files.filter(file => file.size > 0 || file.type);
		if (!added.length) return;
		// A file over the limit goes in as its path in Code, where the agent reads it from disk.
		const sorted = sortDroppedFiles(added, code, file => window.phaseoDesktop?.pathForFile?.(file) ?? "");
		if (sorted.paths.length) editor.insert(sorted.paths.map(path => ({ kind: "file", ref: path, label: fileMentionLabel(path) })));
		if (sorted.errors.length) setError(sorted.errors.join("\n"));
		if (!sorted.files.length) return;
		if (sorted.files.length + attached.length > 10) { setError("Attach up to 10 files."); return; }
		const entries = sorted.files.map(file => [crypto.randomUUID(), file] as const);
		setImages(current => ({ ...current, ...Object.fromEntries(entries) }));
		editor.insert(entries.map(([id, file]) => ({ kind: "image", ref: id, label: file.name })));
	}

	const addProject = () => { if (api) void api.chooseProject().then(state => { setOverview(state); const added = state.projects.find(value => !overview.projects.some(existing => existing.id === value.id)); if (added) setNewChatProjectId(added.id); }, reason => setError(errorText(reason))); };

	if (signInUnknown && !welcome) return <div className="h-full" />;
	// The Welcome page sets up agents and Phaseo while none is signed in (a first launch), or when asked for.
	if (welcome || showWelcome) return <Suspense fallback={<div className="h-full" />}><Welcome onClose={() => closeWelcome()} /></Suspense>;
	if (needsSignIn) return <div className="flex h-full items-center justify-center p-8"><SignInCard onOpenSettings={() => openSettings("accounts")} /></div>;

	const projectMenu = <DropdownMenu>
		<DropdownMenuTrigger render={<button type="button" className={cn("flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[13px] font-semibold shadow-xs hover:bg-muted", !project && "text-muted-foreground")} />}>
			{project ? <ProjectIcon project={project} className="size-4" /> : <FolderOpen className="size-4" />}{project?.name ?? "Choose a project"}<ChevronDown className="size-3.5 text-muted-foreground" />
		</DropdownMenuTrigger>
		<DropdownMenuContent align="center" className="w-60">
			{projects.map(value => <DropdownMenuItem key={value.id} onClick={() => setNewChatProjectId(value.id)}><ProjectIcon project={value} />{value.name}{value.id === project?.id && <Check className="ml-auto" />}</DropdownMenuItem>)}
			{projects.length > 0 && <DropdownMenuSeparator />}
			<DropdownMenuItem onClick={addProject}><FolderPlus />Open folder…</DropdownMenuItem>
		</DropdownMenuContent>
	</DropdownMenu>;

	return <ScrollArea className="h-full" viewportClassName="[&>div]:min-h-full [&>div]:flex [&>div]:flex-col"><div className="flex flex-1 flex-col items-center px-8">
		<div className="flex w-full max-w-[720px] flex-1 flex-col justify-center gap-6 py-12">
			<div className="text-center">
				<h1 className="text-[28px] font-bold tracking-tight">{triaging ? "What went wrong?" : code ? "What should we build?" : greeting()}</h1>
				{triaging ? <TriageStatus onRetry={() => { if (api) { endTriage(); startTriage(api); } }} /> : code && <div className="mt-4 flex justify-center">{projectMenu}</div>}
			</div>
			<input ref={fileInput} type="file" multiple hidden onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; addImages(files); editor.focus("end"); }} />
			<Composer size="large" editor={editor} onSubmit={() => void submit()} disabled={busy} canSend={canSend} collapsible={false} files={images} onAnnotate={replaceImage}
				menu={menu}
				attach={{ onClick: () => fileInput.current?.click(), disabled: busy }}
				chips={(issueLink || newChatGroup) && !compare && !fanOut ? <>
					{issueLink && <ComposerChip title="Linked to the chat once it starts" onRemove={() => setIssueLink(undefined)}><CircleDot className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" />Links {issueLink.label}</ComposerChip>}
					{newChatGroup && <ComposerChip title="The chat joins this group once it starts" onRemove={() => setNewChatGroup(undefined)}><Layers className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" />Joins {newChatGroup.name}</ComposerChip>}
				</> : compare || fanOut ? <>
					{selections.map(value => <ComposerChip key={value.harness + value.model} onRemove={() => setSelections(current => current.filter(item => !sameSelection(item, value)))}>
						<span className="mr-1 inline-flex size-3.5 align-[-2px] [&_img]:size-3.5 [&_.harness-logo]:size-3.5"><ModelLogo model={knownModel(value.model) ?? { id: value.model, name: value.model }} harness={value.harness} /></span>{knownModel(value.model)?.name ?? modelLabel(value.model)}
					</ComposerChip>)}
				</> : undefined}
				banners={<>
					{compare && <ComposerNotice icon={<Columns3 />} title={`Sends to ${selections.length} models side by side`} description="Each answer is billed separately." />}
					{fanOut && <ComposerNotice icon={<GitFork />} title={`Starts ${selections.length} chats, each in its own new worktree from ${worktree.base}`} description="Then compares them. Each is billed separately." />}
					{turnedOff && <ComposerNotice variant="warning" role="status" icon={<PowerOff />} title={`${harnessNames[turnedOff.harness]} is turned off for ${project?.name ?? "this project"}`} description="Choose another model, or turn it back on in Project settings." />}
					{!compare && !fanOut && !turnedOff && selections.length === 1 && <OutOfUsageOffer selection={selections[0]} hidden={hidden} onChoose={next => setSelections([next])} />}
				</>}
				controls={<>
					<ModelControl selections={selections} onChange={setSelections} onSettings={next => setSelections([next])} multiple={!code || (!!worktree.createInWorktree && !triaging)} disabled={busy} openEvent={openModelPickerEvent} hidden={hidden}
						footer={code ? <PermissionsFooterMenu value={shownPermission} onChange={changePermission} /> : undefined} />
					{code && <ModeBlock menu={<ComposerOverflowMenu plan={plan} onPlan={on => setPlanMode(on ? "plan" : "code")} permission={shownPermission} onPermission={changePermission} />}>
						<PermissionMenu always={false} value={shownPermission} onChange={changePermission} />
						{plan && <PlanIndicator onClear={() => setPlanMode("code")} />}
						{workspacePreferences.autopilot && <AutopilotControl value={autopilot} onChange={value => setAutopilot(value ?? undefined)} />}
					</ModeBlock>}
				</>}
				context={code && project && !triaging && !fanOut ? <WorktreeTargetControls target={worktree} disabled={busy} /> : undefined} />
			{!code && <div className="flex flex-wrap justify-center gap-2">
				{suggestions.map(({ icon: Icon, label, prompt }) => <button key={label} type="button" onClick={() => { setDraft(prompt); requestAnimationFrame(() => editor.focus("end")); }}
					className="flex h-8 items-center gap-2 rounded-md border border-border px-3.5 text-[13px] text-foreground/85 transition-colors hover:bg-muted"><Icon className="size-3.5 text-muted-foreground" />{label}</button>)}
			</div>}
			{!code && recent.length > 0 && <div className="flex flex-wrap items-center justify-center gap-1">
				<span className="mr-1 text-xs font-semibold text-muted-foreground">Recent</span>
				{recent.map(value => {
					const active = selections.some(item => sameSelection(item, value));
					return <button key={value.harness + value.model} type="button" title={`${window.phaseoDesktop?.platform === "darwin" ? "⌘" : "Ctrl"}-click to compare`}
						onClick={event => setSelections(event.ctrlKey || event.metaKey ? (active ? (selections.length > 1 ? selections.filter(item => !sameSelection(item, value)) : selections) : [...selections, value].slice(0, MAX_COMPARE)) : [value])}
						className={cn("flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground", active && "text-foreground")}>
						<span className="flex size-4 items-center justify-center [&_img]:size-3.5 [&_.harness-logo]:size-3.5"><ModelLogo model={knownModel(value.model) ?? { id: value.model, name: value.model }} harness={value.harness} /></span>
						{knownModel(value.model)?.name ?? modelLabel(value.model)}
					</button>;
				})}
			</div>}
			{code && !triaging && !projects.length && <p className="text-center text-sm text-muted-foreground"><button type="button" onClick={addProject} className="font-semibold text-primary hover:underline">Open a folder</button> to give the agent a project to work in.</p>}
			{triaging && <div className="flex flex-col items-center gap-3">
				<label className="flex items-center gap-2.5 text-[13px]"><Switch checked={offerPullRequest} disabled={busy} onCheckedChange={setOfferPullRequest} aria-label="Offer a pull request with the fix" /><span>Offer a pull request with the fix<span className="block text-xs text-muted-foreground">{offerPullRequest ? "The agent asks before opening one." : "The fix stays in the checkout."}</span></span></label>
				<p className="flex max-w-[560px] items-start gap-1.5 text-center text-xs text-muted-foreground"><Bug className="mt-px size-3.5 shrink-0" />The agent works in a copy of this version's source in Phaseo's data folder and can draft an issue{preparation ? ` for ${preparation.triage.repository}` : ""}. Nothing is filed unless you choose to file it.</p>
				<Button variant="ghost" size="sm" disabled={busy} onClick={leaveTriage}>Cancel triage</Button>
			</div>}
			{code && !triaging && <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground"><Code2 className="size-3.5" />Code chats can read and edit files, run commands and use your MCP tools.</p>}
		</div>
	</div></ScrollArea>;
}

/** Under "What went wrong?": fetching the source, the build it is for, or why it failed. */
function TriageStatus({ onRetry }: { onRetry: () => void }) {
	const triage = useTriage();
	if (triage.status === "preparing") return <p role="status" className="mt-3 flex items-center justify-center gap-1.5 text-sm text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />Getting the Phaseo source for this version…</p>;
	if (triage.status === "failed") return <div className="mt-3 flex flex-col items-center gap-2"><p role="alert" className="max-w-[560px] text-sm text-destructive">{triage.error}</p><Button variant="outline" size="sm" onClick={onRetry}>Try again</Button></div>;
	if (triage.status !== "ready") return null;
	const { build, triage: source } = triage.preparation;
	return <div className="mt-3 text-sm text-muted-foreground">
		<p><span className="font-semibold text-foreground">Phaseo</span> {build.version} · <span className="font-mono text-[12.5px]">{source.commit.slice(0, 7)}</span>{build.dirty ? " · built with local changes" : ""}</p>
		{!source.exact && <p className="mt-1 text-xs text-warning">{build.commit ? "This build's commit is not on GitHub" : "This build does not record its commit"}, so the agent works from main at {source.commit.slice(0, 7)}.</p>}
	</div>;
}
