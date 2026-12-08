import type { TrackerIssue, TrackerIssueDetails } from "../../shared/issueTrackers";
import { IssueTrackerError, list, record, text, trackerRequest, type IssueTracker } from "./common";

/** Jira's search allows 100 a page; 50 keeps each answer small. */
export const jiraPageSize = 50;
const commentLimit = 50;
const fields = ["summary", "status", "project", "reporter", "assignee", "labels", "created", "updated"];
export type JiraCredential = { origin: string; email: string; token: string };
export type JiraMyself = { accountId: string; displayName: string };

/** Jira Cloud's REST API v3 on the site's own https origin, signed with the Atlassian email and API token. */
export function jiraClient(credential: JiraCredential, fetcher: typeof fetch = fetch, timeoutMs?: number) {
	const authorization = `Basic ${Buffer.from(`${credential.email}:${credential.token}`).toString("base64")}`;
	return (method: "GET" | "POST", path: string, body?: unknown) => {
		if (!path.startsWith("/rest/api/3/")) throw new IssueTrackerError("Invalid Jira path.");
		return trackerRequest("Jira", `${credential.origin}${path}`, { method, headers: { Authorization: authorization }, ...(body === undefined ? {} : { body }) }, [credential.token, authorization.slice(6)], fetcher, timeoutMs);
	};
}
type JiraRequest = ReturnType<typeof jiraClient>;

export async function jiraMyself(request: JiraRequest): Promise<JiraMyself> {
	const value = record(await request("GET", "/rest/api/3/myself"));
	if (typeof value.accountId !== "string") throw new IssueTrackerError("Jira did not say who this token belongs to.");
	return { accountId: value.accountId, displayName: text(value.displayName, 200) || text(value.emailAddress, 320) };
}

/** Open is any status Jira doesn't count as done; mine is assigned to the token's account. Newest updates first. */
export function jiraJql(state: "open" | "closed" | "all", mine: boolean) {
	const clauses = [state === "open" ? "statusCategory != Done" : state === "closed" ? "statusCategory = Done" : "", mine ? "assignee = currentUser()" : ""].filter(Boolean);
	return `${clauses.join(" AND ")}${clauses.length ? " " : ""}ORDER BY updated DESC`;
}

/** Atlassian Document Format to Markdown: the nodes issues and comments use; anything else keeps its text. */
export function adfToMarkdown(node: unknown, depth = 0): string {
	const value = record(node);
	if (depth > 40) return "";
	const children = (separator = "") => list(value.content).map(child => adfToMarkdown(child, depth + 1)).join(separator);
	const attrs = record(value.attrs);
	switch (value.type) {
		case "doc": return children("\n\n").trim();
		case "paragraph": return children();
		case "text": {
			let result = text(value.text);
			for (const mark of list(value.marks)) {
				if (mark.type === "strong") result = `**${result}**`;
				else if (mark.type === "em") result = `_${result}_`;
				else if (mark.type === "code") result = `\`${result}\``;
				else if (mark.type === "strike") result = `~~${result}~~`;
				else if (mark.type === "link" && /^https?:\/\//.test(text(record(mark.attrs).href))) result = `[${result}](${text(record(mark.attrs).href)})`;
			}
			return result;
		}
		case "hardBreak": return "\n";
		case "heading": return `${"#".repeat(Math.min(6, Math.max(1, Number(attrs.level) || 1)))} ${children()}`;
		case "bulletList": return list(value.content).map(item => `- ${adfToMarkdown(item, depth + 1).replace(/\n/g, "\n  ")}`).join("\n");
		case "orderedList": return list(value.content).map((item, index) => `${index + 1}. ${adfToMarkdown(item, depth + 1).replace(/\n/g, "\n   ")}`).join("\n");
		case "listItem": return children("\n");
		case "codeBlock": return `\`\`\`${text(attrs.language, 30)}\n${children()}\n\`\`\``;
		case "blockquote": return children("\n\n").replace(/^/gm, "> ");
		case "rule": return "---";
		case "mention": return text(attrs.text, 200) || "@someone";
		case "emoji": return text(attrs.text, 20) || text(attrs.shortName, 50);
		case "inlineCard": case "blockCard": return text(attrs.url, 2048);
		case "status": return text(attrs.text, 100);
		default: return children(value.type === "table" || value.type === "tableRow" ? "\n" : "\n\n");
	}
}
/** A plain-text comment as Jira's document: paragraphs on blank lines, line breaks inside them. */
export function markdownToAdf(body: string) {
	const paragraphs = body.replace(/\r\n/g, "\n").split(/\n{2,}/).map(part => part.trim()).filter(Boolean);
	return { type: "doc", version: 1, content: paragraphs.map(paragraph => ({ type: "paragraph", content: paragraph.split("\n").flatMap((line, index) => [...(index ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line }] : [])]) })) };
}

function issue(source: { id: string; name: string; origin: string }, me: string | undefined, item: Record<string, unknown>): TrackerIssue | undefined {
	const key = text(item.key, 64), values = record(item.fields);
	if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)) return;
	const status = record(values.status), assignee = record(values.assignee), reporter = record(values.reporter), project = record(values.project);
	return {
		tracker: "jira", sourceId: source.id, sourceName: source.name, key, title: text(values.summary, 500), url: `${source.origin}/browse/${encodeURIComponent(key)}`,
		state: text(record(status.statusCategory).key) === "done" ? "closed" : "open", status: text(status.name, 100),
		labels: Array.isArray(values.labels) ? values.labels.filter((label): label is string => typeof label === "string").slice(0, 20) : [],
		assignees: text(assignee.displayName, 200) ? [text(assignee.displayName, 200)] : [], mine: Boolean(me) && assignee.accountId === me,
		project: text(project.name, 200) || text(project.key, 50), author: text(reporter.displayName, 200) || null,
		createdAt: text(values.created, 100), updatedAt: text(values.updated, 100),
	};
}

/** One connected Jira Cloud site. */
export function jiraTracker(source: { id: string; name: string; origin: string }, request: JiraRequest): IssueTracker {
	let myself: Promise<string | undefined> | undefined;
	const me = () => myself ??= jiraMyself(request).then(value => value.accountId, () => { myself = undefined; return undefined; });
	return {
		async list({ state, mine, limit }) {
			const issues: TrackerIssue[] = [], account = await me(), jql = jiraJql(state, mine);
			let token: string | undefined, more = true;
			while (more && issues.length < limit) {
				const page = record(await request("POST", "/rest/api/3/search/jql", { jql, maxResults: Math.min(jiraPageSize, limit - issues.length), fields, ...(token ? { nextPageToken: token } : {}) }));
				for (const item of list(page.issues)) { const value = issue(source, account, item); if (value) issues.push(mine ? { ...value, mine: true } : value); }
				const next = typeof page.nextPageToken === "string" && page.nextPageToken && page.nextPageToken !== token ? page.nextPageToken : undefined;
				more = Boolean(next) && page.isLast !== true; token = next;
			}
			return { issues: issues.slice(0, limit), truncated: more };
		},
		async get(key) {
			const path = `/rest/api/3/issue/${encodeURIComponent(key)}`;
			const [item, page] = await Promise.all([request("GET", `${path}?fields=${[...fields, "description"].join(",")}`), request("GET", `${path}/comment?orderBy=-created&maxResults=${commentLimit}`)]);
			const value = issue(source, await me(), record(item));
			if (!value) throw new IssueTrackerError(`Jira has no issue ${key}.`, 404);
			const comments = record(page);
			return {
				...value, body: adfToMarkdown(record(record(item).fields).description),
				comments: list(comments.comments).map(comment => ({ id: text(comment.id, 100), author: text(record(comment.author).displayName, 200) || null, body: adfToMarkdown(comment.body), createdAt: text(comment.created, 100) })).reverse(),
				commentCount: Number.isSafeInteger(comments.total) ? Number(comments.total) : list(comments.comments).length,
			} satisfies TrackerIssueDetails;
		},
		async comment(key, body) {
			await request("POST", `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: markdownToAdf(body) });
		},
	};
}
