import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trackerRequest } from "./common";
import { githubSearch, githubTracker } from "./github";
import { IssueTrackers } from "./index";
import { adfToMarkdown, jiraClient, jiraJql, jiraTracker, markdownToAdf } from "./jira";
import { linearClient, linearFilter, linearTracker } from "./linear";

const linearKey = "lin_api_SECRETSECRETSECRET123";
const jiraToken = "ATATT3xFfGF0SECRETTOKEN";
type Call = { url: string; init: RequestInit; body: Record<string, unknown> };
/** A fetch that records every call and answers from the script in order. */
function fakeFetch(...answers: (Response | (() => Response) | Error)[]) {
	const calls: Call[] = [];
	const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} });
		const answer = answers.shift();
		if (!answer) throw new Error("unexpected request");
		if (answer instanceof Error) throw answer;
		return typeof answer === "function" ? answer() : answer;
	});
	return { fetcher: fetcher as unknown as typeof fetch, calls };
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const linearIssue = (identifier: string, extra: Record<string, unknown> = {}) => ({ id: `id-${identifier}`, identifier, title: `Title ${identifier}`, url: `https://linear.app/acme/issue/${identifier}/slug`, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", state: { name: "In Progress", type: "started" }, team: { key: "ENG", name: "Engineering" }, creator: { name: "Ann" }, assignee: { id: "me", name: "Me" }, labels: { nodes: [{ name: "bug" }] }, ...extra });
const viewer = () => json({ data: { viewer: { id: "me", name: "Me", displayName: "me", organization: { name: "Acme", urlKey: "acme" } } } });

afterEach(() => { vi.restoreAllMocks(); });

describe("tracker requests", () => {
	it("refuses plain http and redirects, and times out with a plain message", async () => {
		const { fetcher, calls } = fakeFetch(new DOMException("The operation timed out.", "TimeoutError"));
		await expect(trackerRequest("Linear", "http://api.linear.app/graphql", { method: "GET", headers: {} }, [], fetcher)).rejects.toThrow("must use https");
		await expect(trackerRequest("Linear", "https://api.linear.app/graphql", { method: "GET", headers: {} }, [], fetcher)).rejects.toThrow("Linear did not answer within 20 seconds.");
		expect(calls[0].init.redirect).toBe("error");
		expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
	});
	it("names the status and hides the key when the tracker echoes it", async () => {
		const log = vi.spyOn(console, "error"), warn = vi.spyOn(console, "warn"), info = vi.spyOn(console, "log");
		const { fetcher } = fakeFetch(json({ errors: [{ message: `bad key ${linearKey}` }] }, 400), json({}, 401), json({}, 429));
		const request = linearClient(linearKey, fetcher);
		const failure = await request("query{viewer{id}}").catch((reason: Error) => reason);
		expect(failure.message).toMatch(/HTTP 400/);
		expect(failure.message).not.toContain(linearKey);
		await expect(request("query{viewer{id}}")).rejects.toThrow(/rejected the saved key/);
		await expect(request("query{viewer{id}}")).rejects.toThrow(/rate limit/);
		for (const spy of [log, warn, info]) expect(JSON.stringify(spy.mock.calls)).not.toContain(linearKey);
	});
});

describe("Linear", () => {
	it("sends the key as Authorization and filters open issues assigned to the key's user", async () => {
		const { fetcher, calls } = fakeFetch(viewer, json({ data: { issues: { nodes: [linearIssue("ENG-1")], pageInfo: { hasNextPage: false, endCursor: "c1" } } } }));
		const result = await linearTracker({ id: "a", name: "Acme" }, linearClient(linearKey, fetcher)).list({ state: "open", mine: true, limit: 50 });
		expect(calls[1].url).toBe("https://api.linear.app/graphql");
		expect((calls[1].init.headers as Record<string, string>).Authorization).toBe(linearKey);
		expect(calls[1].body.variables).toEqual({ first: 50, after: null, filter: { state: { type: { nin: ["completed", "canceled"] } }, assignee: { isMe: { eq: true } } } });
		expect(result.issues).toEqual([expect.objectContaining({ tracker: "linear", key: "ENG-1", state: "open", status: "In Progress", project: "Engineering", labels: ["bug"], mine: true, assignees: ["Me"] })]);
		expect(result.truncated).toBe(false);
	});
	it("follows cursors until the limit, and says when more remain", async () => {
		const page = (keys: string[], cursor: string) => json({ data: { issues: { nodes: keys.map(key => linearIssue(key)), pageInfo: { hasNextPage: true, endCursor: cursor } } } });
		const { fetcher, calls } = fakeFetch(viewer, page(["ENG-1", "ENG-2"], "c1"), page(["ENG-3"], "c2"));
		const result = await linearTracker({ id: "a", name: "Acme" }, linearClient(linearKey, fetcher)).list({ state: "all", mine: false, limit: 3 });
		expect(result.issues.map(issue => issue.key)).toEqual(["ENG-1", "ENG-2", "ENG-3"]);
		expect(result.truncated).toBe(true);
		expect(calls[2].body.variables).toMatchObject({ first: 1, after: "c1", filter: {} });
	});
	it("stops on a cursor that does not move", async () => {
		const page = json({ data: { issues: { nodes: [linearIssue("ENG-1")], pageInfo: { hasNextPage: true, endCursor: "same" } } } });
		const again = json({ data: { issues: { nodes: [linearIssue("ENG-2")], pageInfo: { hasNextPage: true, endCursor: "same" } } } });
		const { fetcher, calls } = fakeFetch(viewer, page, again);
		const result = await linearTracker({ id: "a", name: "Acme" }, linearClient(linearKey, fetcher)).list({ state: "all", mine: false, limit: 10 });
		expect(calls).toHaveLength(3);
		expect(result.truncated).toBe(false);
	});
	it("reads an issue with its comments oldest first, and comments on it by id", async () => {
		const { fetcher, calls } = fakeFetch(
			json({ data: { issue: { ...linearIssue("ENG-7"), description: "**Body**", comments: { nodes: [{ id: "c2", body: "second", createdAt: "2026-11-03T00:00:00Z", user: { name: "B" } }, { id: "c1", body: "first", createdAt: "2026-11-02T00:00:00Z", user: { name: "A" } }] } } } }),
			viewer,
			json({ data: { issue: { id: "uuid-7" } } }),
			json({ data: { commentCreate: { success: true } } }),
		);
		const tracker = linearTracker({ id: "a", name: "Acme" }, linearClient(linearKey, fetcher));
		const issue = await tracker.get("ENG-7");
		expect(issue.body).toBe("**Body**");
		expect(issue.comments.map(comment => comment.body)).toEqual(["first", "second"]);
		await tracker.comment("ENG-7", "Looks good");
		expect(calls[3].body.variables).toEqual({ input: { issueId: "uuid-7", body: "Looks good" } });
	});
	it("maps states to filters", () => {
		expect(linearFilter("closed", false)).toEqual({ state: { type: { in: ["completed", "canceled"] } } });
		expect(linearFilter("all", false)).toEqual({});
	});
});

describe("Jira", () => {
	const credential = { origin: "https://acme.atlassian.net", email: "me@example.com", token: jiraToken };
	const jiraIssue = (key: string, done = false) => ({ key, fields: { summary: `Summary ${key}`, status: { name: done ? "Done" : "To Do", statusCategory: { key: done ? "done" : "new" } }, project: { key: "ENG", name: "Engineering" }, reporter: { displayName: "Ann" }, assignee: { accountId: "acc-me", displayName: "Me" }, labels: ["backend"], created: "2026-11-01T00:00:00.000+0000", updated: "2026-11-02T00:00:00.000+0000" } });
	const myself = () => json({ accountId: "acc-me", displayName: "Me" });

	it("searches with JQL on the site, signed with basic auth, and follows page tokens", async () => {
		const { fetcher, calls } = fakeFetch(myself(), json({ issues: [jiraIssue("ENG-1"), jiraIssue("ENG-2")], nextPageToken: "t1" }), json({ issues: [jiraIssue("ENG-3", true)], isLast: true }));
		const result = await jiraTracker({ id: "j", name: "acme", origin: credential.origin }, jiraClient(credential, fetcher)).list({ state: "all", mine: true, limit: 120 });
		expect(calls[1].url).toBe("https://acme.atlassian.net/rest/api/3/search/jql");
		expect((calls[1].init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`me@example.com:${jiraToken}`).toString("base64")}`);
		expect(calls[1].body).toMatchObject({ jql: "assignee = currentUser() ORDER BY updated DESC", maxResults: 50 });
		expect(calls[2].body).toMatchObject({ nextPageToken: "t1", maxResults: 50 });
		expect(result.issues.map(issue => [issue.key, issue.state, issue.mine])).toEqual([["ENG-1", "open", true], ["ENG-2", "open", true], ["ENG-3", "closed", true]]);
		expect(result.issues[0].url).toBe("https://acme.atlassian.net/browse/ENG-1");
		expect(result.truncated).toBe(false);
	});
	it("writes JQL for each state", () => {
		expect(jiraJql("open", false)).toBe("statusCategory != Done ORDER BY updated DESC");
		expect(jiraJql("closed", true)).toBe("statusCategory = Done AND assignee = currentUser() ORDER BY updated DESC");
	});
	it("reads the description and comments as Markdown, newest page reversed to oldest first", async () => {
		const description = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello " }, { type: "text", text: "world", marks: [{ type: "strong" }] }] }, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }] }] };
		const { fetcher, calls } = fakeFetch(json({ ...jiraIssue("ENG-9"), fields: { ...jiraIssue("ENG-9").fields, description } }), json({ total: 2, comments: [{ id: "2", author: { displayName: "B" }, created: "2026-11-03", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "newer" }] }] } }, { id: "1", author: { displayName: "A" }, created: "2026-11-02", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "older" }] }] } }] }), myself());
		const issue = await jiraTracker({ id: "j", name: "acme", origin: credential.origin }, jiraClient(credential, fetcher)).get("ENG-9");
		expect(issue.body).toBe("Hello **world**\n\n- one");
		expect(issue.comments.map(comment => comment.body)).toEqual(["older", "newer"]);
		expect(issue.commentCount).toBe(2);
		expect(calls[1].url).toBe("https://acme.atlassian.net/rest/api/3/issue/ENG-9/comment?orderBy=-created&maxResults=50");
	});
	it("posts comments as Atlassian documents", async () => {
		const { fetcher, calls } = fakeFetch(json({ id: "3" }, 201));
		await jiraTracker({ id: "j", name: "acme", origin: credential.origin }, jiraClient(credential, fetcher)).comment("ENG-9", "Line one\nline two\n\nNext");
		expect(calls[0].body).toEqual({ body: markdownToAdf("Line one\nline two\n\nNext") });
		expect(markdownToAdf("a\nb").content[0].content).toEqual([{ type: "text", text: "a" }, { type: "hardBreak" }, { type: "text", text: "b" }]);
	});
	it("passes Jira's own refusal through without the token", async () => {
		const { fetcher } = fakeFetch(json({ errorMessages: [`Issue does not exist ${jiraToken}`] }, 404));
		const failure = await jiraTracker({ id: "j", name: "acme", origin: credential.origin }, jiraClient(credential, fetcher)).comment("ENG-404", "x").then(() => new Error("no failure"), (reason: Error) => reason);
		expect(failure.message).toMatch(/HTTP 404: Issue does not exist/);
		expect(failure.message).not.toContain(jiraToken);
	});
	it("keeps unknown document nodes' text", () => {
		expect(adfToMarkdown({ type: "doc", content: [{ type: "panel", content: [{ type: "paragraph", content: [{ type: "text", text: "inside" }] }] }] })).toBe("inside");
	});
});

describe("GitHub", () => {
	it("searches the repository's issues through gh with literal variables", async () => {
		const gh = vi.fn<(root: string, args: string[]) => Promise<string>>(async () => JSON.stringify({ data: { viewer: { login: "me" }, search: { nodes: [{ number: 4, title: "Bug", url: "x", state: "OPEN", createdAt: "2026-11-01", updatedAt: "2026-11-02", author: { login: "ann" }, labels: { nodes: [{ name: "bug" }] }, assignees: { nodes: [{ login: "Me" }] }, comments: { totalCount: 3 } }, {}], pageInfo: { hasNextPage: false, endCursor: null } } } }));
		const result = await githubTracker("o/r", "C:/repo", gh).list({ state: "open", mine: true, limit: 50 });
		expect(gh.mock.calls[0][1]).toContain("q=repo:o/r is:issue is:open assignee:@me sort:updated-desc");
		expect(result.issues).toEqual([expect.objectContaining({ key: "4", url: "https://github.com/o/r/issues/4", mine: true, commentCount: 3, project: "o/r" })]);
		expect(githubSearch("o/r", "all", false)).toBe("repo:o/r is:issue sort:updated-desc");
	});
	it("posts comments on stdin", async () => {
		const gh = vi.fn(async () => "{}");
		await githubTracker("o/r", "C:/repo", gh).comment("4", "Hi");
		expect(gh).toHaveBeenCalledWith("C:/repo", ["api", "--hostname", "github.com", "--method", "POST", "repos/o/r/issues/4/comments", "-F", "body=@-"], "Hi");
	});
});

describe("IssueTrackers", () => {
	const directories: string[] = [];
	afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
	const make = (fetcher: typeof fetch, remote = async () => "git@github.com:o/r.git") => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-trackers-")); directories.push(directory);
		const secrets = new Map<string, string>();
		const vault = { set: async (id: string, value: string) => { secrets.set(id, value); }, get: async (id: string) => { const value = secrets.get(id); if (value === undefined) throw new Error("missing"); return value; }, remove: (id: string) => { secrets.delete(id); } };
		return { trackers: new IssueTrackers(directory, { vault, fetcher, remote }), secrets, directory };
	};
	it("keeps keys in the vault and only names in the settings file, one entry per workspace", async () => {
		const { fetcher } = fakeFetch(viewer, json({ data: { viewer: { id: "me", name: "Me", organization: { name: "Acme", urlKey: "acme" } } } }), json({ data: { viewer: { id: "x", name: "X", organization: { name: "Beta", urlKey: "beta" } } } }));
		const { trackers, secrets, directory } = make(fetcher);
		await trackers.connect({ kind: "linear", apiKey: linearKey });
		await trackers.connect({ kind: "linear", apiKey: linearKey });
		const settings = await trackers.connect({ kind: "linear", apiKey: "lin_api_other" });
		expect(settings.accounts.map(account => [account.kind, account.site])).toEqual([["linear", "acme"], ["linear", "beta"]]);
		expect(readFileSync(path.join(directory, "issue-trackers.json"), "utf8")).not.toContain(linearKey);
		expect(JSON.stringify(settings)).not.toContain(linearKey);
		expect([...secrets.values()]).toContain(linearKey);
		trackers.disconnect(settings.accounts[0].id);
		expect(secrets.size).toBe(1);
	});
	it("does not save a key the tracker rejects", async () => {
		const { fetcher } = fakeFetch(json({}, 401));
		const { trackers, secrets } = make(fetcher);
		await expect(trackers.connect({ kind: "jira", site: "acme", email: "me@example.com", token: jiraToken })).rejects.toThrow(/rejected/);
		expect(secrets.size).toBe(0);
		await expect(trackers.connect({ kind: "jira", site: "http://acme.atlassian.net", email: "me@example.com", token: jiraToken })).rejects.toThrow(/yourteam\.atlassian\.net/);
	});
	it("lists every source together and reports a failing one beside the rest", async () => {
		const { fetcher } = fakeFetch(viewer, viewer, new TypeError("network down"));
		const { trackers } = make(fetcher);
		await trackers.connect({ kind: "linear", apiKey: linearKey });
		const github = { list: async () => ({ issues: [{ tracker: "github" as const, sourceId: "github:o/r", sourceName: "o/r", key: "1", title: "A", url: "https://github.com/o/r/issues/1", state: "open" as const, status: "Open", labels: [], assignees: [], mine: false, project: "o/r", author: null, createdAt: "2026-11-01", updatedAt: "2026-11-05" }], truncated: true }), get: async () => { throw new Error("unused"); }, comment: async () => undefined };
		const result = await trackers.directory([{ id: "p", directory: "C:/repo" }, { id: "w", directory: "C:/repo-wt", worktree: {} }], { state: "open", mine: false, limit: 50 }, () => github);
		expect(result.sources.map(source => source.tracker)).toEqual(["github", "linear"]);
		expect(result.entries.map(entry => entry.key)).toEqual(["1"]);
		expect(result.errors).toEqual([expect.objectContaining({ sourceName: "Linear Acme", message: "Could not reach Linear. Check your connection." })]);
		expect(result.truncated).toBe(true);
	});
	it("reports a saved comment even when reading the issue again fails", async () => {
		const { fetcher } = fakeFetch(viewer, json({ data: { issue: { id: "uuid-7" } } }), json({ data: { commentCreate: { success: true } } }), json({}, 429));
		const { trackers } = make(fetcher);
		const { accounts: [account] } = await trackers.connect({ kind: "linear", apiKey: linearKey });
		expect(await trackers.comment([], { sourceId: account.id, key: "ENG-7" }, "Hi")).toEqual({ refreshError: expect.stringMatching(/rate limit/) });
	});
	it("resolves a Linear URL to its connected workspace and refuses others", async () => {
		const { fetcher } = fakeFetch(viewer, json({ data: { issue: { ...linearIssue("ENG-7"), description: "", comments: { nodes: [] } } } }), viewer);
		const { trackers } = make(fetcher);
		const { accounts: [account] } = await trackers.connect({ kind: "linear", apiKey: linearKey });
		expect(await trackers.resolve("https://linear.app/acme/issue/ENG-7/some-title")).toEqual({ tracker: "linear", accountId: account.id, key: "ENG-7", url: "https://linear.app/acme/issue/ENG-7/slug", title: "Title ENG-7" });
		await expect(trackers.resolve("https://linear.app/other/issue/ENG-7")).rejects.toThrow(/Connect this Linear workspace/);
		await expect(trackers.resolve("https://example.com/x")).rejects.toThrow(/Linear or Jira issue URL/);
	});
});
