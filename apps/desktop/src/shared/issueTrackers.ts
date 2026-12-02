import { validRepository } from "./pullRequestView";

/** Where the Issues page reads issues: the projects' GitHub repositories, and connected Linear workspaces and Jira sites. */
export type IssueTrackerKind = "github" | "linear" | "jira";
export const issueTrackerNames: Record<IssueTrackerKind, string> = { github: "GitHub", linear: "Linear", jira: "Jira" };

/** A connected Linear workspace or Jira Cloud site. Its key stays in the credential vault; only this reaches the window. */
export type IssueTrackerAccount = { id: string; kind: "linear" | "jira"; name: string; /** Linear's workspace URL key, or the Jira site's https origin. */ site: string; /** Who the key signs in as. */ user?: string; savedAt: string };
export type IssueTrackerSettings = { accounts: IssueTrackerAccount[] };
export type IssueTrackerConnectRequest = { kind: "linear"; apiKey: string } | { kind: "jira"; site: string; email: string; token: string };
export const maximumTrackerAccounts = 20;

/** `acme`, `acme.atlassian.net` or any page of the site, as the https origin requests go to. The token rides on every request, so never plain http. */
export function jiraSiteOrigin(site: string): string | undefined {
	const trimmed = site.trim(), named = /^[a-z0-9-]+$/i.test(trimmed) ? `${trimmed}.atlassian.net` : trimmed;
	let url: URL;
	try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `https://${named}`); } catch { return; }
	if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") || url.port) return;
	return url.origin;
}
const secret = (value: unknown, label: string) => {
	const text = typeof value === "string" ? value.trim() : "";
	if (!text || text.length > 4096 || /\s/.test(text)) throw new Error(`Paste the ${label} on its own, without spaces.`);
	return text;
};
export function validateIssueTrackerConnect(value: unknown): IssueTrackerConnectRequest {
	const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
	if (input.kind === "linear") return { kind: "linear", apiKey: secret(input.apiKey, "API key") };
	if (input.kind !== "jira") throw new Error("Choose Linear or Jira.");
	const site = jiraSiteOrigin(typeof input.site === "string" ? input.site : "");
	if (!site) throw new Error("Enter the Jira site as yourteam.atlassian.net.");
	const email = typeof input.email === "string" ? input.email.trim() : "";
	if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error("Enter the email address of your Atlassian account.");
	return { kind: "jira", site, email, token: secret(input.token, "API token") };
}

export type IssueState = "open" | "closed";
/**
 * One row of the Issues page. `sourceId` is where it came from: `github:owner/repo`, or a tracker account's id. `key` is
 * the issue's name there: the number on GitHub, the identifier (ENG-12) on Linear and Jira. `project` is the repository,
 * Linear team or Jira project.
 */
export type TrackerIssue = {
	tracker: IssueTrackerKind; sourceId: string; sourceName: string; key: string; title: string; url: string;
	state: IssueState; /** The tracker's own name for the state, such as In progress. */ status: string;
	labels: string[]; assignees: string[]; /** Assigned to whoever the tracker's key signs in as. */ mine: boolean;
	project: string; author: string | null; createdAt: string; updatedAt: string; commentCount?: number;
};
export type TrackerIssueComment = { id: string; author: string | null; body: string; createdAt: string; url?: string };
/** One issue with its Markdown body and its latest comments, oldest first. */
export type TrackerIssueDetails = TrackerIssue & { body: string; comments: TrackerIssueComment[]; commentCount: number };
export type IssueDirectoryQuery = { state: "open" | "closed" | "all"; mine: boolean; limit: number };
export type IssueDirectorySource = { id: string; tracker: IssueTrackerKind; name: string; /** A GitHub source's project, where a chat about its issues starts. */ projectId?: string };
export type IssueDirectoryResult = { entries: TrackerIssue[]; sources: IssueDirectorySource[]; errors: { sourceId: string; sourceName: string; message: string }[]; truncated: boolean };
/** An issue the window asks main for by where it lives and its key; main finds the key or repository from its own records. */
export type TrackerIssueRef = { sourceId: string; key: string };
export const issuePageSize = 50, maximumIssuePageSize = 200, maximumIssueComment = 65536;

export function validateIssueDirectoryQuery(value: unknown): IssueDirectoryQuery {
	const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
	if (input.state !== "open" && input.state !== "closed" && input.state !== "all") throw new Error("Invalid issue state.");
	if (input.mine !== undefined && typeof input.mine !== "boolean") throw new Error("Invalid assignee filter.");
	const limit = input.limit === undefined ? issuePageSize : Number(input.limit);
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximumIssuePageSize) throw new Error("Invalid issue page size.");
	return { state: input.state, mine: input.mine === true, limit };
}
const sourcePattern = /^(?:github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|[a-f0-9-]{36})$/, keyPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export function validateTrackerIssueRef(value: unknown): TrackerIssueRef {
	const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
	if (typeof input.sourceId !== "string" || !sourcePattern.test(input.sourceId) || (input.sourceId.startsWith("github:") && !validRepository(input.sourceId.slice(7)))) throw new Error("Invalid issue source.");
	if (typeof input.key !== "string" || !keyPattern.test(input.key) || (input.sourceId.startsWith("github:") && !/^\d{1,10}$/.test(input.key))) throw new Error("Invalid issue.");
	return { sourceId: input.sourceId, key: input.key };
}
export function validateIssueComment(value: unknown) {
	if (typeof value !== "string" || !value.trim() || value.length > maximumIssueComment) throw new Error("Write a comment first.");
	return value;
}
export const githubSourceId = (repository: string) => `github:${repository}`;

/** A chat's link to a Linear or Jira issue. GitHub issues keep their own links (issueView.ts), with watching. */
export type TrackerIssueLink = { tracker: "linear" | "jira"; accountId: string; key: string; url: string; title?: string; linkedAt: string; source: "agent" | "user" };
export const maximumTrackerIssueLinks = 50;
export const sameTrackerIssue = (left: { accountId: string; key: string }, right: { accountId: string; key: string }) => left.accountId === right.accountId && left.key.toUpperCase() === right.key.toUpperCase();
export function validateTrackerIssueLinks(value: unknown): TrackerIssueLink[] | undefined {
	if (!Array.isArray(value)) return;
	const links: TrackerIssueLink[] = [];
	for (const entry of value.slice(0, maximumTrackerIssueLinks)) {
		const link = entry as Partial<TrackerIssueLink> | null;
		if (!link || (link.tracker !== "linear" && link.tracker !== "jira") || typeof link.accountId !== "string" || !/^[a-f0-9-]{36}$/.test(link.accountId) || typeof link.key !== "string" || !keyPattern.test(link.key) || typeof link.linkedAt !== "string" || !parseTrackerIssueUrl(link.url)) continue;
		if (links.some(other => sameTrackerIssue(other, link as TrackerIssueLink))) continue;
		links.push({ tracker: link.tracker, accountId: link.accountId, key: link.key, url: link.url!, ...(typeof link.title === "string" ? { title: link.title.slice(0, 500) } : {}), linkedAt: link.linkedAt, source: link.source === "agent" ? "agent" : "user" });
	}
	return links;
}

/** Whether two addresses name the same issue: same tracker, key, and Linear workspace or Jira site. */
export function sameTrackerAddress(left: TrackerIssueAddress, right: TrackerIssueAddress) {
	if (left.key !== right.key) return false;
	if (left.tracker === "linear") return right.tracker === "linear" && left.workspace === right.workspace;
	return right.tracker === "jira" && left.origin === right.origin;
}
/** A comment was saved; reading the issue again afterwards may still fail, and that must not invite a second post. */
export type TrackerIssueCommentResult = { issue?: TrackerIssueDetails; refreshError?: string };

/** A Linear (linear.app/team/issue/ENG-12) or Jira Cloud (site/browse/ENG-12) issue address. */
export type TrackerIssueAddress = { tracker: "linear"; workspace: string; key: string } | { tracker: "jira"; origin: string; key: string };
export function parseTrackerIssueUrl(value: unknown): TrackerIssueAddress | undefined {
	if (typeof value !== "string" || value.length > 2048) return;
	let url: URL;
	try { url = new URL(value.trim()); } catch { return; }
	if (url.protocol !== "https:" || url.username || url.password) return;
	const linear = url.hostname === "linear.app" ? /^\/([A-Za-z0-9_-]{1,64})\/issue\/([A-Za-z0-9]{1,20}-\d{1,10})(?:\/[^/]*)?\/?$/.exec(url.pathname) : null;
	if (linear) return { tracker: "linear", workspace: linear[1].toLowerCase(), key: linear[2].toUpperCase() };
	const jira = /^\/browse\/([A-Za-z][A-Za-z0-9_]{0,49}-\d{1,10})\/?$/.exec(url.pathname);
	if (jira && !url.port) return { tracker: "jira", origin: url.origin, key: jira[1].toUpperCase() };
}
