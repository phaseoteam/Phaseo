import { formatAgoShort } from "@phaseo/app-kit/format";
import { Callout } from "@phaseo/ui/callout";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ArrowDownUp, CalendarArrowDown, CircleCheck, CircleDot, Clock, FolderGit2, Layers, ListFilter, RefreshCw, Search, Settings, Tag, UserRound, Users } from "lucide-react";
import { issuePageSize, maximumIssuePageSize, type IssueDirectoryQuery, type IssueDirectoryResult, type TrackerIssue } from "../../../shared/issueTrackers";
import { errorText, useWorkspace } from "../../app/workspace";
import { Button } from "../../components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { ScrollArea } from "../../components/ui/scroll-area";
import { TooltipProvider } from "../../components/ui/tooltip";
import { useBackgroundRefresh } from "../../lib/useBackgroundRefresh";
import { cn } from "../../lib/utils";
import { PullRequestListGhost, Tip } from "../pullRequests/presentation";
import { IssueDetailPanel } from "./IssueDetailPanel";
import { filterIssues, groupIssues, issueEntryKey, issueFacets, issueLabel, readIssueListPreferences, sortIssues, writeIssueListPreferences, type IssueFacet, type IssueGroupBy, type IssueListPreferences, type IssueSort } from "./issueList.logic";
import { issueStatePresentation } from "./presentation";

type Option<Value extends string> = { value: Value; label: string; Icon: ComponentType<{ className?: string }> };
const stateOptions: Option<IssueListPreferences["state"]>[] = [{ value: "open", label: "Open", Icon: CircleDot }, { value: "closed", label: "Closed", Icon: CircleCheck }, { value: "all", label: "All", Icon: Layers }];
const assigneeOptions: Option<"anyone" | "me">[] = [{ value: "anyone", label: "Anyone", Icon: Users }, { value: "me", label: "Assigned to me", Icon: UserRound }];
const sortOptions: Option<IssueSort>[] = [{ value: "updated", label: "Recently updated", Icon: Clock }, { value: "created", label: "Newest created", Icon: CalendarArrowDown }];
const groupOptions: Option<IssueGroupBy>[] = [{ value: "tracker", label: "By tracker", Icon: Layers }, { value: "project", label: "By project", Icon: FolderGit2 }];

/** Answers kept for the session, so coming back to the page draws the last list at once while it reads again. */
const answers = new Map<string, IssueDirectoryResult>();
function useIssueDirectory(request: IssueDirectoryQuery) {
	const api = window.phaseoDesktop?.workspace;
	const key = JSON.stringify(request);
	const [state, setState] = useState<{ key: string; data?: IssueDirectoryResult; error?: string; loading: boolean }>(() => ({ key, data: answers.get(key), loading: true }));
	const generation = useRef(0);
	const load = useCallback(async () => {
		if (!api) { setState(current => ({ ...current, key, loading: false, error: "Open the desktop app to see issues." })); return; }
		const current = ++generation.current;
		setState(previous => ({ key, data: answers.get(key) ?? previous.data, loading: true }));
		try { const data = await api.issueDirectory(JSON.parse(key) as IssueDirectoryQuery); answers.set(key, data); if (current === generation.current) setState({ key, data, loading: false }); }
		catch (reason) { if (current === generation.current) setState(previous => ({ ...previous, key, loading: false, error: errorText(reason) })); }
	}, [api, key]);
	useEffect(() => { void load(); }, [load]);
	return { data: state.data, error: state.key === key ? state.error : undefined, loading: state.loading || state.key !== key, refresh: load };
}

function RadioOptions<Value extends string>({ label, value, options, onChange }: { label?: string; value: Value; options: Option<Value>[]; onChange: (value: Value) => void }) {
	return <DropdownMenuRadioGroup value={value} onValueChange={next => { if (next !== value) onChange(next as Value); }}>
		{label && <DropdownMenuLabel>{label}</DropdownMenuLabel>}
		{options.map(option => <DropdownMenuRadioItem key={option.value} value={option.value} className="text-xs"><span className="flex min-w-0 items-center gap-2"><option.Icon aria-hidden className="size-3.5" /><span className="min-w-0 flex-1 truncate">{option.label}</span></span></DropdownMenuRadioItem>)}
	</DropdownMenuRadioGroup>;
}
function RadioSubmenu<Value extends string>({ label, value, options, onChange }: { label: string; value: Value; options: Option<Value>[]; onChange: (value: Value) => void }) {
	const current = options.find(option => option.value === value) ?? options[0];
	return <DropdownMenuSub>
		<DropdownMenuSubTrigger className="text-xs"><current.Icon aria-hidden className="size-3.5" /><span className="flex-1">{label}</span><span className="max-w-32 min-w-0 truncate text-xs text-muted-foreground">{current.label}</span></DropdownMenuSubTrigger>
		<DropdownMenuSubContent className="min-w-52"><RadioOptions label={label} value={value} options={options} onChange={onChange} /></DropdownMenuSubContent>
	</DropdownMenuSub>;
}
function CompactMenu<Value extends string>({ label, value, options, onChange, icon }: { label: string; value: Value; options: Option<Value>[]; onChange: (value: Value) => void; icon: ReactNode }) {
	const current = options.find(option => option.value === value) ?? options[0];
	return <DropdownMenu>
		<DropdownMenuTrigger aria-label={`${label}: ${current.label}`} render={<Button variant="outline" size="sm" />}>{icon}<span>{label}</span></DropdownMenuTrigger>
		<DropdownMenuContent align="end" className="w-52"><RadioOptions value={value} options={options} onChange={onChange} /></DropdownMenuContent>
	</DropdownMenu>;
}

function FiltersMenu({ preferences, update, labels, projects }: { preferences: IssueListPreferences; update: (patch: Partial<IssueListPreferences>) => void; labels: IssueFacet[]; projects: IssueFacet[] }) {
	const chosen = preferences.labels ?? [], selected = new Set(chosen.map(name => name.toLowerCase()));
	const count = Number(preferences.state !== "open") + Number(preferences.mine) + chosen.length + Number(Boolean(preferences.project));
	const projectOptions: Option<string>[] = [{ value: "", label: "All projects", Icon: Layers }, ...projects.map(project => ({ value: project.value, label: project.label, Icon: FolderGit2 }))];
	const visibleLabels: IssueFacet[] = [...chosen.filter(name => !labels.some(label => label.value.toLowerCase() === name.toLowerCase())).map(name => ({ value: name, label: name, count: 0 })), ...labels];
	return <DropdownMenu>
		<DropdownMenuTrigger render={<Button variant="outline" size="sm" aria-label={count ? `Filters, ${count} on` : "Filters"} />}><ListFilter className="size-4" /><span>Filters</span>{count > 0 && <span className="rounded-[4px] bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">{count}</span>}</DropdownMenuTrigger>
		<DropdownMenuContent align="end" className="w-60">
			<RadioSubmenu label="State" value={preferences.state} options={stateOptions} onChange={state => update({ state })} />
			<RadioSubmenu label="Assignee" value={preferences.mine ? "me" : "anyone"} options={assigneeOptions} onChange={value => update({ mine: value === "me" })} />
			<DropdownMenuSeparator />
			<DropdownMenuSub>
				<DropdownMenuSubTrigger className="text-xs"><Tag className="size-3.5" /><span className="flex-1">Labels</span><span className="text-xs text-muted-foreground">{chosen.length ? `${chosen.length} selected` : "Any"}</span></DropdownMenuSubTrigger>
				<DropdownMenuSubContent className="min-w-52">
					{!visibleLabels.length ? <DropdownMenuItem disabled className="text-xs">No labels in this view</DropdownMenuItem> : visibleLabels.map(label => <DropdownMenuCheckboxItem key={label.value.toLowerCase()} className="text-xs" checked={selected.has(label.value.toLowerCase())} onCheckedChange={next => { const labelsNext = next ? [...chosen, label.value].slice(0, 10) : chosen.filter(name => name.toLowerCase() !== label.value.toLowerCase()); update({ labels: labelsNext.length ? labelsNext : undefined }); }}>
						<span className="flex min-w-0 items-center gap-2"><span className="min-w-0 flex-1 truncate">{label.label}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{label.count}</span></span>
					</DropdownMenuCheckboxItem>)}
				</DropdownMenuSubContent>
			</DropdownMenuSub>
			<RadioSubmenu label="Project" value={preferences.project ?? ""} options={projectOptions} onChange={project => update({ project: project || undefined })} />
		</DropdownMenuContent>
	</DropdownMenu>;
}

/** A row: state, key and title over status, project, labels, assignee and when it last changed. */
const IssueRow = memo(function IssueRow({ issue, selected, onSelect }: { issue: TrackerIssue; selected: boolean; onSelect: (issue: TrackerIssue) => void }) {
	const state = issueStatePresentation(issue.state);
	return <button type="button" aria-current={selected ? "true" : undefined} onClick={() => onSelect(issue)} className={cn("flex w-full min-w-0 items-start gap-2 rounded-md px-3 py-2.5 text-left transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset [contain-intrinsic-block-size:56px] [content-visibility:auto]", selected ? "bg-accent" : "hover:bg-accent/60")}>
		<Tip label={issue.status || state.label}><span className={cn("mt-0.5 shrink-0", state.toneClassName)}><state.Icon aria-hidden className="size-4" /></span></Tip>
		<span className="min-w-0 flex-1">
			<span className="flex min-w-0 items-center gap-1.5">
				<span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{issueLabel(issue)}</span>
				<span className="min-w-0 truncate text-sm">{issue.title}</span>
			</span>
			<span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground">
				{issue.tracker !== "github" && issue.status && <span className="shrink-0">{issue.status}</span>}
				<span className="truncate">{issue.project}</span>
				{issue.labels.slice(0, 3).map(label => <span key={label} className="inline-flex h-4 max-w-32 shrink-0 items-center rounded-[4px] bg-secondary px-1 text-[10px] leading-none font-medium text-secondary-foreground"><span className="truncate">{label}</span></span>)}
				{issue.labels.length > 3 && <span className="shrink-0">+{issue.labels.length - 3}</span>}
				{issue.assignees[0] && <span className="inline-flex shrink-0 items-center gap-1"><UserRound aria-hidden className="size-3" /><span className="max-w-28 truncate">{issue.assignees[0]}</span></span>}
				<span className="ml-auto shrink-0 whitespace-nowrap tabular-nums">{formatAgoShort(issue.updatedAt)}</span>
			</span>
		</span>
	</button>;
});

function Empty({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
	return <div className="flex flex-col items-center justify-center gap-4 px-6 py-16 text-center"><CircleDot aria-hidden className="size-10 text-muted-foreground/40" /><div className="space-y-1"><p className="text-sm font-medium">{title}</p><p className="mx-auto max-w-80 text-xs text-muted-foreground">{description}</p></div>{children && <div className="flex flex-wrap justify-center gap-2">{children}</div>}</div>;
}

/**
 * The Issues page: issues from every project's GitHub repository and every connected Linear workspace and Jira site in
 * one list, grouped by tracker or by project, with search, filters and a sort that are remembered. A row opens the issue
 * in a column beside the list.
 */
export function IssuesPage() {
	const { openSettings } = useWorkspace();
	const [preferences, setPreferences] = useState(() => readIssueListPreferences());
	const update = useCallback((patch: Partial<IssueListPreferences>) => setPreferences(current => { const next = { ...current, ...patch }; for (const key of Object.keys(next) as (keyof IssueListPreferences)[]) if (next[key] === undefined) delete next[key]; writeIssueListPreferences(next); return next; }), []);
	const [limit, setLimit] = useState(issuePageSize);
	const [selected, setSelected] = useState<string>();
	const request = useMemo((): IssueDirectoryQuery => ({ state: preferences.state, mine: preferences.mine, limit }), [preferences.state, preferences.mine, limit]);
	useEffect(() => setLimit(issuePageSize), [preferences.state, preferences.mine]);
	const directory = useIssueDirectory(request), { data } = directory;
	useBackgroundRefresh(() => void directory.refresh());

	const entries = useMemo(() => sortIssues(filterIssues(data?.entries ?? [], preferences), preferences.sort), [data, preferences]);
	const groups = useMemo(() => groupIssues(entries, preferences.groupBy), [entries, preferences.groupBy]);
	const facets = useMemo(() => issueFacets(data?.entries ?? []), [data]);
	const chosen = selected ? (entries.find(entry => issueEntryKey(entry) === selected) ?? data?.entries.find(entry => issueEntryKey(entry) === selected)) : undefined;
	const select = useCallback((issue: TrackerIssue) => setSelected(issueEntryKey(issue)), []);
	const refreshing = directory.loading;
	const canLoadMore = Boolean(data?.truncated) && limit < maximumIssuePageSize;
	const filtered = Boolean(preferences.q || preferences.labels?.length || preferences.project) || preferences.state !== "open" || preferences.mine;

	let body: ReactNode;
	if (!data && directory.loading) body = <PullRequestListGhost rows={7} />;
	else if (directory.error && !data) body = <Empty title="Issues unavailable" description={directory.error}><Button size="sm" variant="outline" disabled={refreshing} onClick={() => void directory.refresh()}>Retry</Button></Empty>;
	else if (!data?.sources.length) body = <Empty title="No issue trackers yet" description="Issues come from the GitHub repository of each project here, and from the Linear workspaces and Jira sites you connect."><Button size="sm" onClick={() => openSettings("issue-trackers")}><Settings className="size-3.5" />Connect Linear or Jira</Button></Empty>;
	else if (!entries.length) body = <Empty title={filtered ? "Nothing under these filters" : "No open issues"} description={filtered ? "Clear the search, or widen the state, assignee, label or project filter." : "Every connected tracker answered with no open issues."}>
		{preferences.q && <Button size="sm" variant="outline" onClick={() => update({ q: undefined })}>Clear search</Button>}
		<Button size="sm" variant="outline" disabled={refreshing} onClick={() => void directory.refresh()}><RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />Check again</Button>
	</Empty>;
	else body = <div className="space-y-3" aria-label="All issues">
		{groups.map(group => <section key={group.key} aria-label={group.label} className="space-y-0.5">
			<div className="flex items-center gap-2 px-3 pb-1 text-xs font-medium text-muted-foreground/70"><h2 className="min-w-0 truncate">{group.label}</h2><span className="shrink-0 text-muted-foreground/50 tabular-nums">{group.entries.length}</span><span aria-hidden className="h-px min-w-2 flex-1 bg-border/60" /></div>
			{group.entries.map(issue => <IssueRow key={issueEntryKey(issue)} issue={issue} selected={selected === issueEntryKey(issue)} onSelect={select} />)}
		</section>)}
	</div>;

	return <TooltipProvider delay={150}><div className="flex h-full min-h-0 w-full bg-background" aria-label="Issues page" data-issues-page="">
		<div className={cn("@container/issue-list flex min-h-0 min-w-0 flex-col", chosen ? "w-[min(44rem,45%)] shrink-0 border-r border-border/60" : "flex-1")}>
			<header className="flex h-10 min-h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-4">
				<h1 className="truncate text-xs font-medium">Issues</h1>
				<div className="min-w-0 flex-1" />
				<Tip label="Issue tracker settings"><Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label="Issue tracker settings" onClick={() => openSettings("issue-trackers")}><Settings className="size-3.5" /></Button></Tip>
			</header>
			<ScrollArea className="min-h-0 flex-1">
				<div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pt-4 pb-8">
					<div className="flex flex-wrap items-center gap-2">
						<InputGroup className="min-w-0 basis-full @lg/issue-list:flex-1 @lg/issue-list:basis-0">
							<InputGroupAddon><Search aria-hidden className="size-3.5" /></InputGroupAddon>
							<InputGroupInput type="search" value={preferences.q ?? ""} onChange={event => update({ q: event.currentTarget.value || undefined })} onKeyDown={event => { if (event.key === "Escape" && preferences.q) { event.preventDefault(); event.stopPropagation(); update({ q: undefined }); } }} placeholder="Search issues" aria-label="Search issues" className="text-xs" />
						</InputGroup>
						<CompactMenu label="Sort" value={preferences.sort} options={sortOptions} onChange={sort => update({ sort })} icon={<ArrowDownUp className="size-4" />} />
						<CompactMenu label="Group" value={preferences.groupBy} options={groupOptions} onChange={groupBy => update({ groupBy })} icon={<Layers className="size-4" />} />
						<FiltersMenu preferences={preferences} update={update} labels={facets.labels} projects={facets.projects} />
						<Tip label="Refresh issues"><Button size="icon-sm" variant="outline" aria-label="Refresh issues" disabled={refreshing} onClick={() => void directory.refresh()}><RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} /></Button></Tip>
					</div>
					{data && data.errors.length > 0 && <Callout tone="warning" role="status" title={data.errors.length === 1 ? `Could not read ${data.errors[0].sourceName}` : `Could not read ${data.errors.length} trackers`}>
						{data.errors.map(error => <p key={error.sourceId}>{data.errors.length > 1 ? `${error.sourceName}: ` : ""}{error.message}</p>)}
					</Callout>}
					{directory.error && data && <Callout tone="warning" role="alert" action={<Button size="xs" variant="outline" onClick={() => void directory.refresh()}>Retry</Button>}>{directory.error} Showing the last issues loaded.</Callout>}
					{body}
					{/* Filters only narrow loaded rows, so more pages stay reachable even when none of these match. */}
					{data?.truncated && <div className="flex justify-center py-3 text-xs text-muted-foreground">
						{canLoadMore ? <Button size="sm" variant="outline" disabled={directory.loading} onClick={() => setLimit(current => Math.min(maximumIssuePageSize, current + issuePageSize))}>{directory.loading ? "Loading…" : "Load more issues"}</Button>
							: <span>Narrow the filters to find more issues.</span>}
					</div>}
					{data && data.sources.length > 0 && <p className="px-3 text-2xs text-muted-foreground">From {data.sources.map(source => source.name).join(", ")}.</p>}
				</div>
			</ScrollArea>
		</div>
		{chosen && <IssueDetailPanel key={selected} entry={chosen} source={data?.sources.find(source => source.id === chosen.sourceId)} onClose={() => setSelected(undefined)} />}
	</div></TooltipProvider>;
}
