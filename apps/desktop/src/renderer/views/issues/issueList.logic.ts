import { issueTrackerNames, type IssueTrackerKind, type TrackerIssue, type TrackerIssueDetails } from "../../../shared/issueTrackers";
import { sameIssue, type TaskIssueLink } from "../../../shared/issueView";
import type { TrackerIssueLink } from "../../../shared/issueTrackers";

export type IssueGroupBy = "tracker" | "project";
export type IssueSort = "updated" | "created";
/** What the Issues page remembers between visits. State and "mine" are asked of the trackers; the rest narrows the loaded rows. */
export type IssueListPreferences = { q?: string; state: "open" | "closed" | "all"; mine: boolean; labels?: string[]; project?: string; groupBy: IssueGroupBy; sort: IssueSort };
export const defaultIssueListPreferences: IssueListPreferences = { state: "open", mine: false, groupBy: "tracker", sort: "updated" };
const preferencesKey = "phaseo.desktop.issueList";

export function validIssueListPreferences(value: unknown): IssueListPreferences {
	const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
	const labels = Array.isArray(input.labels) ? input.labels.filter((label): label is string => typeof label === "string" && label.length <= 200).slice(0, 10) : [];
	return {
		...(typeof input.q === "string" && input.q.length <= 200 && input.q ? { q: input.q } : {}),
		state: input.state === "closed" || input.state === "all" ? input.state : "open", mine: input.mine === true,
		...(labels.length ? { labels } : {}), ...(typeof input.project === "string" && input.project.length <= 500 && input.project ? { project: input.project } : {}),
		groupBy: input.groupBy === "project" ? "project" : "tracker", sort: input.sort === "created" ? "created" : "updated",
	};
}
export function readIssueListPreferences(): IssueListPreferences {
	try { return validIssueListPreferences(JSON.parse(window.localStorage.getItem(preferencesKey) ?? "{}")); } catch { return { ...defaultIssueListPreferences }; }
}
export function writeIssueListPreferences(value: IssueListPreferences) { try { window.localStorage.setItem(preferencesKey, JSON.stringify(value)); } catch { /* Remembered for this visit only. */ } }

export const issueEntryKey = (issue: Pick<TrackerIssue, "sourceId" | "key">) => `${issue.sourceId}#${issue.key}`;
/** A project across trackers: a repository, a Linear team or a Jira project, under the source it came from. */
export const issueProjectKey = (issue: Pick<TrackerIssue, "sourceId" | "project">) => `${issue.sourceId}/${issue.project}`;
/** How the row names the issue: `#12` on GitHub, `ENG-12` elsewhere. */
export const issueLabel = (issue: Pick<TrackerIssue, "tracker" | "key">) => issue.tracker === "github" ? `#${issue.key}` : issue.key;

export function matchesIssueQuery(issue: TrackerIssue, query: string) {
	const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return true;
	const haystack = [issue.title, issue.key, issueLabel(issue), issue.project, issue.sourceName, issue.status, issue.author ?? "", ...issue.labels, ...issue.assignees].join(" ").toLowerCase();
	return words.every(word => haystack.includes(word.replace(/^#/, "")));
}
/** The loaded rows narrowed by state, "mine", labels (all of them), project and search, so a change shows at once. */
export function filterIssues(entries: readonly TrackerIssue[], preferences: IssueListPreferences) {
	const labels = (preferences.labels ?? []).map(label => label.toLowerCase());
	return entries.filter(issue => (preferences.state === "all" || issue.state === preferences.state)
		&& (!preferences.mine || issue.mine)
		&& labels.every(label => issue.labels.some(name => name.toLowerCase() === label))
		&& (!preferences.project || issueProjectKey(issue) === preferences.project)
		&& matchesIssueQuery(issue, preferences.q ?? ""));
}
export function sortIssues(entries: readonly TrackerIssue[], sort: IssueSort) {
	const field = sort === "created" ? "createdAt" : "updatedAt";
	return [...entries].sort((left, right) => (Date.parse(right[field]) || 0) - (Date.parse(left[field]) || 0) || issueEntryKey(left).localeCompare(issueEntryKey(right)));
}
export type IssueGroup = { key: string; label: string; tracker: IssueTrackerKind; entries: TrackerIssue[] };
/** Groups in a stable order (GitHub, Linear, Jira, then by name); rows keep the order they came in. */
export function groupIssues(entries: readonly TrackerIssue[], groupBy: IssueGroupBy): IssueGroup[] {
	const groups = new Map<string, IssueGroup>();
	for (const issue of entries) {
		const key = groupBy === "tracker" ? issue.sourceId : issueProjectKey(issue);
		const label = groupBy === "tracker" ? (issue.tracker === "github" ? issue.sourceName : `${issueTrackerNames[issue.tracker]} ${issue.sourceName}`) : issue.tracker === "github" ? issue.project : `${issue.project} (${issueTrackerNames[issue.tracker]})`;
		const group = groups.get(key) ?? { key, label, tracker: issue.tracker, entries: [] };
		group.entries.push(issue); groups.set(key, group);
	}
	const order: IssueTrackerKind[] = ["github", "linear", "jira"];
	return [...groups.values()].sort((left, right) => order.indexOf(left.tracker) - order.indexOf(right.tracker) || left.label.localeCompare(right.label));
}
export type IssueFacet = { value: string; label: string; count: number };
/** Labels and projects among the loaded rows, most used first, for the filter menus. */
export function issueFacets(entries: readonly TrackerIssue[]) {
	const labels = new Map<string, IssueFacet>(), projects = new Map<string, IssueFacet>();
	for (const issue of entries) {
		for (const name of new Set(issue.labels)) { const key = name.toLowerCase(), facet = labels.get(key) ?? { value: name, label: name, count: 0 }; facet.count++; labels.set(key, facet); }
		const key = issueProjectKey(issue), facet = projects.get(key) ?? { value: key, label: issue.tracker === "github" ? issue.project : `${issue.project} (${issueTrackerNames[issue.tracker]})`, count: 0 };
		facet.count++; projects.set(key, facet);
	}
	const order = (left: IssueFacet, right: IssueFacet) => right.count - left.count || left.label.localeCompare(right.label);
	return { labels: [...labels.values()].sort(order).slice(0, 50), projects: [...projects.values()].sort(order) };
}

type ChatLinks = { id: string; title: string; updatedAt: string; archived?: boolean; issues?: TaskIssueLink[]; trackerIssues?: TrackerIssueLink[] };
/** The chats linked to this issue, most recently active first. */
export function linkedChats<T extends ChatLinks>(tasks: readonly T[], issue: Pick<TrackerIssue, "tracker" | "sourceId" | "key">): T[] {
	const linked = tasks.filter(task => issue.tracker === "github"
		? (task.issues ?? []).some(link => sameIssue(link, { repository: issue.sourceId.slice(7), number: Number(issue.key) }))
		: (task.trackerIssues ?? []).some(link => link.accountId === issue.sourceId && link.key.toUpperCase() === issue.key.toUpperCase()));
	return linked.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

const promptBodyLimit = 4000;
/** The new chat's first message for "Start a chat": the issue, its address and its description for the person to read over and send. */
export function issueChatPrompt(issue: Pick<TrackerIssueDetails, "tracker" | "key" | "title" | "url" | "body">) {
	// Template comments are dropped until none are left, then any unclosed opener: the text only feeds a prompt, never HTML.
	let body = issue.body;
	for (let previous = ""; previous !== body;) { previous = body; body = body.replace(/<!--[\s\S]*?-->/g, ""); }
	body = body.replaceAll("<!--", "").trim();
	const excerpt = body.length > promptBodyLimit ? `${body.slice(0, promptBodyLimit - 3)}...` : body;
	const reader = issue.tracker === "github" ? " Read it in full with read_issue." : "";
	return `Work on ${issueTrackerNames[issue.tracker]} issue ${issueLabel(issue)}: ${issue.title}\n${issue.url}${reader}\n${excerpt ? `\nThe issue says:\n\n${excerpt.replace(/^/gm, "> ")}\n` : ""}`;
}
