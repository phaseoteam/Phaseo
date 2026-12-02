import { describe, expect, it } from "vitest";
import type { TrackerIssue } from "../../../shared/issueTrackers";
import { parseTrackerIssueUrl, validateIssueTrackerConnect, validateTrackerIssueRef } from "../../../shared/issueTrackers";
import { defaultIssueListPreferences, filterIssues, groupIssues, issueChatPrompt, issueFacets, issueProjectKey, linkedChats, sortIssues, validIssueListPreferences } from "./issueList.logic";

const accountId = "0f8fad5b-d9cb-469f-a165-70867728950e";
const issue = (patch: Partial<TrackerIssue>): TrackerIssue => ({ tracker: "github", sourceId: "github:o/r", sourceName: "o/r", key: "1", title: "Crash on start", url: "https://github.com/o/r/issues/1", state: "open", status: "Open", labels: [], assignees: [], mine: false, project: "o/r", author: "ann", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z", ...patch });
const rows = [
	issue({ key: "1", labels: ["bug"], mine: true }),
	issue({ key: "2", title: "Docs typo", state: "closed", labels: ["docs"], createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-04T00:00:00Z" }),
	issue({ tracker: "linear", sourceId: accountId, sourceName: "Acme", key: "ENG-7", title: "Billing bug", url: "https://linear.app/acme/issue/ENG-7", project: "Engineering", labels: ["Bug", "billing"], createdAt: "2026-11-04T00:00:00Z", updatedAt: "2026-11-06T00:00:00Z" }),
	issue({ tracker: "jira", sourceId: "1b4e28ba-2fa1-11d2-883f-0016d3cca427", sourceName: "acme", key: "OPS-3", title: "Rotate keys", url: "https://acme.atlassian.net/browse/OPS-3", project: "Operations", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", mine: true }),
];

describe("issue list", () => {
	it("filters by state, mine, every chosen label, project and words", () => {
		const keys = (patch: Partial<typeof defaultIssueListPreferences>) => filterIssues(rows, { ...defaultIssueListPreferences, ...patch }).map(row => row.key);
		expect(keys({})).toEqual(["1", "ENG-7", "OPS-3"]);
		expect(keys({ state: "all" })).toEqual(["1", "2", "ENG-7", "OPS-3"]);
		expect(keys({ mine: true })).toEqual(["1", "OPS-3"]);
		expect(keys({ labels: ["bug"] })).toEqual(["1", "ENG-7"]);
		expect(keys({ labels: ["bug", "billing"] })).toEqual(["ENG-7"]);
		expect(keys({ project: issueProjectKey(rows[2]) })).toEqual(["ENG-7"]);
		expect(keys({ q: "eng-7" })).toEqual(["ENG-7"]);
		expect(keys({ q: "#1 crash" })).toEqual(["1"]);
		expect(keys({ q: "operations" })).toEqual(["OPS-3"]);
	});
	it("sorts by updated or created, newest first", () => {
		expect(sortIssues(rows, "updated").map(row => row.key)).toEqual(["ENG-7", "1", "2", "OPS-3"]);
		expect(sortIssues(rows, "created").map(row => row.key)).toEqual(["ENG-7", "2", "1", "OPS-3"]);
	});
	it("groups by tracker or by project, GitHub first", () => {
		expect(groupIssues(rows, "tracker").map(group => [group.label, group.entries.length])).toEqual([["o/r", 2], ["Linear Acme", 1], ["Jira acme", 1]]);
		expect(groupIssues(rows, "project").map(group => group.label)).toEqual(["o/r", "Engineering (Linear)", "Operations (Jira)"]);
	});
	it("counts labels case-insensitively and lists projects", () => {
		const facets = issueFacets(rows);
		expect(facets.labels[0]).toEqual({ value: "bug", label: "bug", count: 2 });
		expect(facets.projects.map(project => project.label)).toEqual(["o/r", "Engineering (Linear)", "Operations (Jira)"]);
	});
	it("restores remembered preferences and drops anything malformed", () => {
		expect(validIssueListPreferences({ state: "closed", mine: true, labels: ["a", 3], groupBy: "project", sort: "created", q: "x" })).toEqual({ q: "x", state: "closed", mine: true, labels: ["a"], groupBy: "project", sort: "created" });
		expect(validIssueListPreferences("nonsense")).toEqual(defaultIssueListPreferences);
	});
	it("finds the chats linked to an issue on each tracker", () => {
		const tasks = [
			{ id: "a", title: "A", updatedAt: "2026-11-01", issues: [{ repository: "O/R", number: 1, url: "", linkedAt: "", source: "user" as const }] },
			{ id: "b", title: "B", updatedAt: "2026-11-03", trackerIssues: [{ tracker: "linear" as const, accountId, key: "eng-7", url: "https://linear.app/acme/issue/ENG-7", linkedAt: "", source: "user" as const }] },
			{ id: "c", title: "C", updatedAt: "2026-11-02", issues: [{ repository: "o/r", number: 1, url: "", linkedAt: "", source: "agent" as const }] },
		];
		expect(linkedChats(tasks, rows[0]).map(task => task.id)).toEqual(["c", "a"]);
		expect(linkedChats(tasks, rows[2]).map(task => task.id)).toEqual(["b"]);
	});
	it("writes the chat prompt with the address and a quoted, shortened body", () => {
		const prompt = issueChatPrompt({ ...rows[2], body: "Steps\n<!-- hidden -->\nmore" });
		expect(prompt).toContain("Work on Linear issue ENG-7: Billing bug\nhttps://linear.app/acme/issue/ENG-7\n");
		expect(prompt).toContain("> Steps");
		expect(prompt).not.toContain("hidden");
		expect(issueChatPrompt({ ...rows[0], body: "" })).toContain("read_issue");
	});
});

describe("tracker inputs", () => {
	it("reads Linear and Jira issue addresses, https only", () => {
		expect(parseTrackerIssueUrl("https://linear.app/Acme/issue/eng-12/fix-it")).toEqual({ tracker: "linear", workspace: "acme", key: "ENG-12" });
		expect(parseTrackerIssueUrl("https://acme.atlassian.net/browse/OPS-3")).toEqual({ tracker: "jira", origin: "https://acme.atlassian.net", key: "OPS-3" });
		expect(parseTrackerIssueUrl("http://acme.atlassian.net/browse/OPS-3")).toBeUndefined();
		expect(parseTrackerIssueUrl("https://github.com/o/r/issues/1")).toBeUndefined();
	});
	it("validates connect requests and issue references", () => {
		expect(validateIssueTrackerConnect({ kind: "jira", site: "acme", email: "me@example.com", token: "t" })).toEqual({ kind: "jira", site: "https://acme.atlassian.net", email: "me@example.com", token: "t" });
		expect(() => validateIssueTrackerConnect({ kind: "linear", apiKey: "has space" })).toThrow(/without spaces/);
		expect(() => validateIssueTrackerConnect({ kind: "jira", site: "https://acme.atlassian.net:8443", email: "me@example.com", token: "t" })).toThrow(/atlassian/);
		expect(validateTrackerIssueRef({ sourceId: "github:o/r", key: "12" })).toEqual({ sourceId: "github:o/r", key: "12" });
		expect(() => validateTrackerIssueRef({ sourceId: "github:o/r", key: "ENG-1" })).toThrow();
		expect(() => validateTrackerIssueRef({ sourceId: "../x", key: "1" })).toThrow();
	});
});
