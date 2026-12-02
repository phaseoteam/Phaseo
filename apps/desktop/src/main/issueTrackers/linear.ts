import type { TrackerIssue, TrackerIssueDetails } from "../../shared/issueTrackers";
import { IssueTrackerError, list, record, text, trackerRequest, type IssueTracker } from "./common";

const endpoint = "https://api.linear.app/graphql";
/** Linear allows 250 a page; 50 keeps each answer small, and the page size cap bounds how many pages one read makes. */
export const linearPageSize = 50;
const commentLimit = 50;

const issueFields = "id identifier title url createdAt updatedAt state{name type} team{key name} creator{name displayName} assignee{id name displayName} labels(first:20){nodes{name}}";
type Source = { id: string; name: string };

export type LinearViewer = { id: string; name: string; email?: string; organization: { name: string; urlKey: string } };

/** Linear's GraphQL API with a personal API key, sent as the Authorization header on its own (Linear's form for personal keys). */
export function linearClient(apiKey: string, fetcher: typeof fetch = fetch, timeoutMs?: number) {
	return async (query: string, variables: Record<string, unknown> = {}) => {
		const value = record(await trackerRequest("Linear", endpoint, { method: "POST", headers: { Authorization: apiKey }, body: { query, variables } }, [apiKey], fetcher, timeoutMs));
		const errors = list(value.errors);
		if (errors.length && !value.data) {
			const message = text(errors[0].message, 240), code = text(record(errors[0].extensions).code, 100);
			if (code === "AUTHENTICATION_ERROR") throw new IssueTrackerError("Linear rejected the saved key. Connect it again in Settings, Issue trackers.", 401);
			throw new IssueTrackerError(`Linear said: ${message.split(apiKey).join("[hidden]") || "the request failed."}`);
		}
		return record(value.data);
	};
}
type LinearRequest = ReturnType<typeof linearClient>;

/** Who the key signs in as, and its workspace; connecting a key reads this first to prove it works. */
export async function linearViewer(request: LinearRequest): Promise<LinearViewer> {
	const data = await request("query{viewer{id name displayName email organization{name urlKey}}}");
	const viewer = record(data.viewer), organization = record(viewer.organization);
	if (typeof viewer.id !== "string" || typeof organization.urlKey !== "string") throw new IssueTrackerError("Linear did not say who this key belongs to.");
	return { id: viewer.id, name: text(viewer.displayName, 200) || text(viewer.name, 200), ...(typeof viewer.email === "string" ? { email: viewer.email } : {}), organization: { name: text(organization.name, 200) || organization.urlKey, urlKey: organization.urlKey } };
}

const closedTypes = ["completed", "canceled"];
export function linearFilter(state: "open" | "closed" | "all", mine: boolean) {
	return { ...(state === "open" ? { state: { type: { nin: closedTypes } } } : state === "closed" ? { state: { type: { in: closedTypes } } } : {}), ...(mine ? { assignee: { isMe: { eq: true } } } : {}) };
}

function issue(source: Source, viewerId: string | undefined, item: Record<string, unknown>): TrackerIssue | undefined {
	const key = text(item.identifier, 64), url = text(item.url, 2048);
	if (!key || !url.startsWith("https://linear.app/")) return;
	const state = record(item.state), team = record(item.team), assignee = record(item.assignee), creator = record(item.creator);
	const name = (person: Record<string, unknown>) => text(person.displayName, 200) || text(person.name, 200);
	return {
		tracker: "linear", sourceId: source.id, sourceName: source.name, key, title: text(item.title, 500), url,
		state: closedTypes.includes(text(state.type)) ? "closed" : "open", status: text(state.name, 100),
		labels: list(record(item.labels).nodes).map(label => text(label.name, 200)).filter(Boolean),
		assignees: name(assignee) ? [name(assignee)] : [], mine: Boolean(viewerId) && assignee.id === viewerId,
		project: text(team.name, 200) || text(team.key, 50), author: name(creator) || null,
		createdAt: text(item.createdAt, 100), updatedAt: text(item.updatedAt, 100),
	};
}

/** One connected Linear workspace. Several keys (several workspaces) are several trackers. */
export function linearTracker(source: Source, request: LinearRequest): IssueTracker {
	let viewer: Promise<string | undefined> | undefined;
	const viewerId = () => viewer ??= linearViewer(request).then(value => value.id, () => { viewer = undefined; return undefined; });
	return {
		async list({ state, mine, limit }) {
			const filter = linearFilter(state, mine), issues: TrackerIssue[] = [], me = await viewerId();
			let after: string | undefined, more = true;
			while (more && issues.length < limit) {
				const data = await request(`query($first:Int!,$after:String,$filter:IssueFilter){issues(first:$first,after:$after,filter:$filter,orderBy:updatedAt){nodes{${issueFields}} pageInfo{hasNextPage endCursor}}}`, { first: Math.min(linearPageSize, limit - issues.length), after: after ?? null, filter });
				const page = record(data.issues), info = record(page.pageInfo);
				for (const node of list(page.nodes)) { const value = issue(source, me, node); if (value) issues.push(mine ? { ...value, mine: true } : value); }
				more = info.hasNextPage === true && typeof info.endCursor === "string" && info.endCursor !== after;
				after = typeof info.endCursor === "string" ? info.endCursor : undefined;
			}
			return { issues: issues.slice(0, limit), truncated: more };
		},
		async get(key) {
			const data = await request(`query($id:String!){issue(id:$id){${issueFields} description comments(first:${commentLimit},orderBy:createdAt){nodes{id body createdAt url user{name displayName}}}}}`, { id: key });
			const item = record(data.issue), value = issue(source, await viewerId(), item);
			if (!value) throw new IssueTrackerError(`Linear has no issue ${key}.`, 404);
			const comments = record(item.comments);
			return {
				...value, body: text(item.description),
				comments: list(comments.nodes).map(comment => ({ id: text(comment.id, 100), author: text(record(comment.user).displayName, 200) || text(record(comment.user).name, 200) || null, body: text(comment.body), createdAt: text(comment.createdAt, 100), ...(typeof comment.url === "string" ? { url: comment.url } : {}) })).sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
				commentCount: list(comments.nodes).length,
			} satisfies TrackerIssueDetails;
		},
		async comment(key, body) {
			// commentCreate wants the issue's id; the identifier finds it.
			const found = record((await request("query($id:String!){issue(id:$id){id}}", { id: key })).issue);
			if (typeof found.id !== "string") throw new IssueTrackerError(`Linear has no issue ${key}.`, 404);
			const data = await request("mutation($input:CommentCreateInput!){commentCreate(input:$input){success}}", { input: { issueId: found.id, body } });
			if (record(data.commentCreate).success !== true) throw new IssueTrackerError("Linear did not save the comment.");
		},
	};
}
