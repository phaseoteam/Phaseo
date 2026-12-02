import { readIssue } from "../projectIssues";
import { ghFailure, runGh } from "../projectPullRequestView";
import { githubSourceId, type TrackerIssue, type TrackerIssueDetails } from "../../shared/issueTrackers";
import { issueUrl } from "../../shared/issueView";
import { untrustedLabel } from "../../shared/untrustedContent";
import { IssueTrackerError, list, record, text, type IssueTracker } from "./common";

type Gh = (root: string, args: string[], input?: string) => Promise<string>;
/** GitHub's search answers up to 100 a page. */
export const githubPageSize = 50;
const stderr = (reason: unknown) => (reason as { stderr?: unknown })?.stderr;

export function githubSearch(repository: string, state: "open" | "closed" | "all", mine: boolean) {
	return [`repo:${repository}`, "is:issue", state === "all" ? "" : `is:${state}`, mine ? "assignee:@me" : "", "sort:updated-desc"].filter(Boolean).join(" ");
}

/** One project's GitHub repository, read through GitHub CLI's own sign-in from the project's folder. */
export function githubTracker(repository: string, root: string, gh: Gh = runGh): IssueTracker {
	const source = { id: githubSourceId(repository), name: repository };
	const graphql = async (query: string, variables: Record<string, string | number>, fallback: string) => {
		let output: string;
		try { output = await gh(root, ["api", "graphql", "--hostname", "github.com", "-f", `query=${query}`, ...Object.entries(variables).flatMap(([name, value]) => [typeof value === "number" ? "-F" : "-f", `${name}=${value}`])]); }
		catch (reason) { throw new IssueTrackerError(ghFailure(stderr(reason), fallback)); }
		let parsed: Record<string, unknown>;
		try { parsed = record(JSON.parse(output)); } catch { throw new IssueTrackerError(fallback); }
		if (!parsed.data && parsed.errors) throw new IssueTrackerError(`${fallback} GitHub said: ${untrustedLabel(JSON.stringify(parsed.errors), 240)}`);
		return record(parsed.data);
	};
	return {
		async list({ state, mine, limit }) {
			const query = githubSearch(repository, state, mine), issues: TrackerIssue[] = [];
			let after: string | undefined, more = true, viewer = "";
			while (more && issues.length < limit) {
				const data = await graphql(`query($q:String!,$first:Int!${after ? ",$after:String" : ""}){viewer{login} search(query:$q,type:ISSUE,first:$first${after ? ",after:$after" : ""}){nodes{... on Issue{number title url state createdAt updatedAt author{login} labels(first:20){nodes{name}} assignees(first:10){nodes{login}} comments{totalCount}}} pageInfo{hasNextPage endCursor}}}`, { q: query, first: Math.min(githubPageSize, limit - issues.length), ...(after ? { after } : {}) }, `Could not list ${repository}'s issues.`);
				viewer = text(record(data.viewer).login, 100);
				const search = record(data.search), info = record(search.pageInfo);
				for (const item of list(search.nodes)) {
					const number = Number(item.number);
					if (!Number.isSafeInteger(number) || number < 1) continue;
					const assignees = list(record(item.assignees).nodes).map(person => text(person.login, 100)).filter(Boolean);
					issues.push({
						tracker: "github", sourceId: source.id, sourceName: source.name, key: String(number), title: text(item.title, 500), url: issueUrl(repository, number),
						state: item.state === "CLOSED" ? "closed" : "open", status: item.state === "CLOSED" ? "Closed" : "Open",
						labels: list(record(item.labels).nodes).map(label => text(label.name, 200)).filter(Boolean), assignees,
						mine: mine || Boolean(viewer) && assignees.some(login => login.toLowerCase() === viewer.toLowerCase()),
						project: repository, author: text(record(item.author).login, 100) || null, createdAt: text(item.createdAt, 100), updatedAt: text(item.updatedAt, 100),
						...(Number.isSafeInteger(record(item.comments).totalCount) ? { commentCount: Number(record(item.comments).totalCount) } : {}),
					});
				}
				more = info.hasNextPage === true && typeof info.endCursor === "string" && info.endCursor !== after;
				after = typeof info.endCursor === "string" ? info.endCursor : undefined;
			}
			return { issues: issues.slice(0, limit), truncated: more };
		},
		async get(key) {
			const details = await readIssue(root, repository, Number(key), gh);
			return {
				tracker: "github", sourceId: source.id, sourceName: source.name, key: String(details.number), title: details.title, url: details.url,
				state: details.state, status: details.state === "closed" ? "Closed" : "Open", labels: details.labels, assignees: details.assignees,
				mine: Boolean(details.viewer) && details.assignees.some(login => login.toLowerCase() === details.viewer!.toLowerCase()),
				project: repository, author: details.author, createdAt: details.createdAt, updatedAt: details.updatedAt,
				body: details.body, comments: details.comments.map(comment => ({ id: comment.id, author: comment.author, body: comment.body, createdAt: comment.createdAt, ...(comment.url ? { url: comment.url } : {}) })), commentCount: details.commentCount,
			} satisfies TrackerIssueDetails;
		},
		async comment(key, body) {
			// The body travels on stdin so it never shows in a process list.
			try { await gh(root, ["api", "--hostname", "github.com", "--method", "POST", `repos/${repository}/issues/${Number(key)}/comments`, "-F", "body=@-"], body); }
			catch (reason) { throw new IssueTrackerError(ghFailure(stderr(reason), `Could not comment on ${repository}#${key}.`)); }
		},
	};
}
