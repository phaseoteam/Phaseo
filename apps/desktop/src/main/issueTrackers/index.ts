import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git } from "../gitProcess";
import { githubRepository } from "../projectPullRequests";
import { type TrackerIssueCommentResult, githubSourceId, issueTrackerNames, jiraSiteOrigin, maximumTrackerAccounts, parseTrackerIssueUrl, validateIssueComment, validateIssueDirectoryQuery, validateIssueTrackerConnect, validateTrackerIssueRef, type IssueDirectoryResult, type IssueDirectorySource, type IssueTrackerAccount, type IssueTrackerSettings, type TrackerIssue, type TrackerIssueDetails } from "../../shared/issueTrackers";
import { byUpdated, IssueTrackerError, type IssueTracker } from "./common";
import { githubTracker } from "./github";
import { jiraClient, jiraMyself, jiraTracker, type JiraCredential } from "./jira";
import { linearClient, linearTracker, linearViewer } from "./linear";

export type { IssueTracker } from "./common";
type Vault = { set: (id: string, value: string) => Promise<void>; get: (id: string) => Promise<string>; remove: (id: string) => void };
type Project = { id: string; directory: string; worktree?: unknown };
export type IssueTrackerPorts = { vault: Vault; fetcher?: typeof fetch; remote?: (directory: string) => Promise<string> };

const secretId = (id: string) => `issue-tracker-${id}`;
function validAccount(value: unknown): IssueTrackerAccount | undefined {
	const account = value as Partial<IssueTrackerAccount> | null;
	if (!account || typeof account.id !== "string" || !/^[a-f0-9-]{36}$/.test(account.id) || (account.kind !== "linear" && account.kind !== "jira") || typeof account.name !== "string" || typeof account.site !== "string" || typeof account.savedAt !== "string") return;
	if (account.kind === "jira" && jiraSiteOrigin(account.site) !== account.site) return;
	return { id: account.id, kind: account.kind, name: account.name.slice(0, 200), site: account.site, ...(typeof account.user === "string" ? { user: account.user.slice(0, 320) } : {}), savedAt: account.savedAt };
}

/**
 * Settings ▸ Issue trackers and the Issues page. Keys live in the credential vault; `issue-trackers.json` only lists the
 * connected Linear workspaces and Jira sites. GitHub needs nothing saved: each project's repository is read with GitHub CLI.
 */
export class IssueTrackers {
	private accounts: IssueTrackerAccount[] = [];
	private readonly file: string;
	private readonly repositories = new Map<string, { remote: string; repository?: string }>();
	constructor(directory: string, private readonly ports: IssueTrackerPorts) {
		this.file = path.join(directory, "issue-trackers.json");
		try {
			const value = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) as { accounts?: unknown } : {};
			this.accounts = (Array.isArray(value.accounts) ? value.accounts : []).map(validAccount).filter((account): account is IssueTrackerAccount => Boolean(account)).slice(0, maximumTrackerAccounts);
		} catch { this.accounts = []; }
	}
	private persist() { writeFileSync(`${this.file}.tmp`, JSON.stringify({ accounts: this.accounts }, null, "\t")); renameSync(`${this.file}.tmp`, this.file); }
	settings(): IssueTrackerSettings { return { accounts: this.accounts.map(account => ({ ...account })) }; }

	/** Proves the key works by asking who it signs in as, then saves it. The same workspace or site again replaces its key. */
	async connect(value: unknown): Promise<IssueTrackerSettings> {
		const request = validateIssueTrackerConnect(value), fetcher = this.ports.fetcher;
		let account: Omit<IssueTrackerAccount, "id" | "savedAt">, secret: string;
		if (request.kind === "linear") {
			const viewer = await linearViewer(linearClient(request.apiKey, fetcher));
			account = { kind: "linear", name: viewer.organization.name, site: viewer.organization.urlKey, user: viewer.name || viewer.email };
			secret = request.apiKey;
		} else {
			const credential: JiraCredential = { origin: request.site, email: request.email, token: request.token };
			const myself = await jiraMyself(jiraClient(credential, fetcher));
			account = { kind: "jira", name: new URL(request.site).hostname.replace(/\.atlassian\.net$/, ""), site: request.site, user: myself.displayName || request.email };
			secret = JSON.stringify({ email: request.email, token: request.token });
		}
		const existing = this.accounts.find(entry => entry.kind === account.kind && entry.site === account.site);
		if (!existing && this.accounts.length >= maximumTrackerAccounts) throw new Error(`Connect up to ${maximumTrackerAccounts} issue trackers.`);
		const id = existing?.id ?? randomUUID();
		await this.ports.vault.set(secretId(id), secret);
		this.accounts = [...this.accounts.filter(entry => entry.id !== id), { ...account, id, savedAt: new Date().toISOString() }];
		this.persist();
		return this.settings();
	}
	disconnect(id: unknown): IssueTrackerSettings {
		if (typeof id !== "string" || !this.accounts.some(account => account.id === id)) throw new Error("This issue tracker is not connected.");
		this.ports.vault.remove(secretId(id));
		this.accounts = this.accounts.filter(account => account.id !== id);
		this.persist();
		return this.settings();
	}

	private async accountTracker(account: IssueTrackerAccount): Promise<IssueTracker> {
		let secret: string;
		try { secret = await this.ports.vault.get(secretId(account.id)); } catch { throw new IssueTrackerError(`The key for ${account.name} is missing. Connect it again in Settings, Issue trackers.`); }
		if (account.kind === "linear") return linearTracker({ id: account.id, name: account.name }, linearClient(secret, this.ports.fetcher));
		let stored: { email?: unknown; token?: unknown };
		try { stored = JSON.parse(secret) as typeof stored; } catch { stored = {}; }
		if (typeof stored.email !== "string" || typeof stored.token !== "string") throw new IssueTrackerError(`The token for ${account.name} is unreadable. Connect it again in Settings, Issue trackers.`);
		return jiraTracker({ id: account.id, name: account.name, origin: account.site }, jiraClient({ origin: account.site, email: stored.email, token: stored.token }, this.ports.fetcher));
	}
	/** Each project's GitHub repository from its origin, read once per remote; projects without one have no GitHub issues. */
	private async githubSources(projects: Project[]) {
		const read = this.ports.remote ?? (directory => git(directory, ["remote", "get-url", "origin"]));
		const found = new Map<string, [repository: string, root: string, projectId: string]>();
		await Promise.all(projects.filter(project => !project.worktree).map(async project => {
			let remote: string;
			try { remote = (await read(project.directory)).trim(); } catch { return; }
			const cached = this.repositories.get(project.directory);
			let repository = cached?.remote === remote ? cached.repository : undefined;
			if (cached?.remote !== remote) { try { repository = githubRepository(remote); } catch { repository = undefined; } this.repositories.set(project.directory, { remote, ...(repository ? { repository } : {}) }); }
			if (repository && !found.has(repository.toLowerCase())) found.set(repository.toLowerCase(), [repository, project.directory, project.id]);
		}));
		return [...found.values()].sort(([left], [right]) => left.localeCompare(right));
	}
	private async tracker(projects: Project[], sourceId: string): Promise<IssueTracker> {
		if (sourceId.startsWith("github:")) {
			const repository = sourceId.slice(7), match = (await this.githubSources(projects)).find(([name]) => name.toLowerCase() === repository.toLowerCase());
			if (!match) throw new Error(`No project in this workspace has ${repository} as its origin.`);
			return githubTracker(match[0], match[1]);
		}
		const account = this.accounts.find(entry => entry.id === sourceId);
		if (!account) throw new Error("This issue tracker is no longer connected.");
		return await this.accountTracker(account);
	}

	/** Every source's issues at once; a source that fails is reported beside the others rather than failing the page. */
	async directory(projects: Project[], value: unknown, githubFor: (repository: string, root: string) => IssueTracker = githubTracker): Promise<IssueDirectoryResult> {
		const query = validateIssueDirectoryQuery(value);
		const github = await this.githubSources(projects);
		const sources: (IssueDirectorySource & { open: () => Promise<IssueTracker> })[] = [
			...github.map(([repository, root, projectId]) => ({ id: githubSourceId(repository), tracker: "github" as const, name: repository, projectId, open: async () => githubFor(repository, root) })),
			...this.accounts.map(account => ({ id: account.id, tracker: account.kind, name: `${issueTrackerNames[account.kind]} ${account.name}`, open: () => this.accountTracker(account) })),
		];
		const results = await Promise.all(sources.map(async source => {
			try { return { source, ...await (await source.open()).list(query) }; }
			catch (reason) { return { source, issues: [] as TrackerIssue[], truncated: false, error: reason instanceof Error ? reason.message : String(reason) }; }
		}));
		return {
			entries: results.flatMap(result => result.issues).sort(byUpdated),
			sources: sources.map(({ id, tracker, name, ...rest }) => ({ id, tracker, name, ...("projectId" in rest ? { projectId: rest.projectId } : {}) })),
			errors: results.flatMap(result => "error" in result && result.error ? [{ sourceId: result.source.id, sourceName: result.source.name, message: result.error }] : []),
			truncated: results.some(result => result.truncated),
		};
	}
	async issue(projects: Project[], ref: unknown): Promise<TrackerIssueDetails> {
		const { sourceId, key } = validateTrackerIssueRef(ref);
		return await (await this.tracker(projects, sourceId)).get(key);
	}
	async comment(projects: Project[], ref: unknown, body: unknown): Promise<TrackerIssueCommentResult> {
		const { sourceId, key } = validateTrackerIssueRef(ref), text = validateIssueComment(body), tracker = await this.tracker(projects, sourceId);
		await tracker.comment(key, text);
		try { return { issue: await tracker.get(key) }; }
		catch (reason) { return { refreshError: reason instanceof Error ? reason.message : String(reason) }; }
	}
	/** A Linear or Jira issue URL as a connected account's issue, read to prove it exists; for linking it to a chat. */
	async resolve(url: string): Promise<{ tracker: "linear" | "jira"; accountId: string; key: string; url: string; title: string }> {
		const address = parseTrackerIssueUrl(url);
		if (!address) throw new Error("Pass a Linear or Jira issue URL.");
		const account = this.accounts.find(entry => entry.kind === address.tracker && (address.tracker === "linear" ? entry.site.toLowerCase() === address.workspace : entry.site === address.origin));
		if (!account) throw new Error(`Connect this ${issueTrackerNames[address.tracker]} ${address.tracker === "linear" ? "workspace" : "site"} in Settings, Issue trackers, first.`);
		const issue = await (await this.accountTracker(account)).get(address.key);
		return { tracker: account.kind, accountId: account.id, key: issue.key, url: issue.url, title: issue.title };
	}
}
