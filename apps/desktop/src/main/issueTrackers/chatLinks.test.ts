import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceRuntime } from "../workspaceRuntime";
import { validateCommand } from "../../shared/workspace";

const accountId = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("Linear and Jira issues linked to chats", () => {
	it("links through the connected account, from the window and from link_issue, and refuses watches", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-tracker-links-"));
		const runtime = new WorkspaceRuntime(directory, () => ({ run: async () => {}, cancel: async () => {} }));
		const resolve = vi.fn(async (url: string) => ({ tracker: "linear" as const, accountId, key: "ENG-7", url: "https://linear.app/acme/issue/ENG-7/slug", title: `Read ${url.length}` }));
		runtime.issueTrackers = { resolve };
		try {
			const task = runtime.store.apply({ type: "create-task", harness: "codex", model: "owned", mode: "code" });
			// The window can't hand over its own resolution: validation drops it, and main reads the issue.
			const sent = validateCommand({ type: "link-tracker-issue", id: task.id, url: "https://linear.app/acme/issue/ENG-7", resolved: { tracker: "jira", accountId, key: "X-1", url: "https://evil.example/browse/X-1" } });
			expect(sent).toEqual({ type: "link-tracker-issue", id: task.id, url: "https://linear.app/acme/issue/ENG-7" });
			await runtime.command(sent);
			expect(runtime.store.getTask(task.id).trackerIssues).toEqual([expect.objectContaining({ tracker: "linear", accountId, key: "ENG-7", source: "user" })]);
			expect(runtime.store.getOverview().tasks.find(value => value.id === task.id)?.trackerIssues).toHaveLength(1);

			const tools = runtime.threadTools(task.id);
			expect(await tools.issue!(undefined, "link", { url: "https://linear.app/acme/issue/ENG-7" })).toEqual({ tracker: "linear", key: "ENG-7", url: "https://linear.app/acme/issue/ENG-7/slug", alreadyLinked: true });
			await expect(tools.issue!(undefined, "watch", { url: "https://linear.app/acme/issue/ENG-7" })).rejects.toThrow(/Only GitHub issues can be watched/);
			expect(await tools.issue!(undefined, "unlink", { url: "https://linear.app/acme/issue/ENG-7" })).toMatchObject({ wasLinked: true });
			expect(runtime.store.getTask(task.id).trackerIssues).toBeUndefined();
			expect(() => validateCommand({ type: "link-tracker-issue", id: task.id, url: "http://linear.app/acme/issue/ENG-7" })).toThrow(/Linear or Jira/);
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});

	it("unlinks only the issue on the named Jira site, not the same key on another", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo-tracker-sites-"));
		const runtime = new WorkspaceRuntime(directory, () => ({ run: async () => {}, cancel: async () => {} }));
		runtime.issueTrackers = { resolve: async url => ({ tracker: "jira" as const, accountId, key: "ENG-7", url, title: "T" }) };
		try {
			const task = runtime.store.apply({ type: "create-task", harness: "codex", model: "owned", mode: "code" });
			const tools = runtime.threadTools(task.id);
			await tools.issue!(undefined, "link", { url: "https://acme.atlassian.net/browse/ENG-7" });
			expect(await tools.issue!(undefined, "unlink", { url: "https://beta.atlassian.net/browse/ENG-7" })).toMatchObject({ wasLinked: false });
			expect(runtime.store.getTask(task.id).trackerIssues).toHaveLength(1);
			expect(await tools.issue!(undefined, "unlink", { url: "https://acme.atlassian.net/browse/ENG-7" })).toMatchObject({ wasLinked: true });
		} finally { await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
	});
});
