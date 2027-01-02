import type { RememberedModels } from "./rememberedModels";
import type { UsageAccess, UsageAccessAnswer, UsageAccessChange, UsageAccessProvider } from "./usageAccess";
import type { HtmlRenderActivity } from "./htmlRender";
import type { Delegation, Launch } from "./orchestration";
import type { CodeHostKind, CustomCodeHost } from "./codeHosts";
import type { CodeHostSettings, CodeHostTokenRequest } from "./codeHostSettings";
import type { CreatedOutsideAgentToken, OutsideAgentAccess, OutsideAgentSettings } from "./outsideAgents";
import type { PhoneAccess, PhonePairingView, PhoneSettingsUpdate, PhoneState } from "./phone";
import type { IssueDraft, TriagePreparation, TriageProject } from "./triage";
import type { AutopilotDecision } from "./inbox";
import type { UsageFolder, UsagePeriod, UsageReport } from "./usageLedger";
import type { PullRequestThreadsQuery, PullRequestThreadsPage } from "./pullRequestThreads";
import type { ImportableHub, UsageHub, UsageHubRequest, UsageHubSnapshot } from "./usageHubs";
import { nativeActionText, validateNativeAction, type NativeAction, type NativeActionCatalog } from "./nativeActions";
import type { PromptCommandCatalog, PromptCommandPreview, PromptCommandRequest } from "./promptCommands";
import type { McpPromptCatalog, McpPromptPreview, McpPromptRequest } from "./mcpPrompts";
import type { PullRequestContents, PullRequestContentsQuery } from "./pullRequestContents";
import type { PullRequestFilesPage, PullRequestFilesQuery, PullRequestFilesViewed, PullRequestSetFilesViewed } from "./pullRequestFiles";
import type { BranchPullRequest, CreatedPullRequestResult, ProjectPullRequests, PullRequestDetails } from "./pullRequests";
import type { PullRequestDirectoryQuery, PullRequestDirectoryResult } from "./pullRequestDirectory";
import { parsePullRequestReference, validRepository, type PullRequestActionRequest, type PullRequestActionResult, type PullRequestCandidates, type PullRequestView, type TaskPullRequestLink } from "./pullRequestView";
import { parseIssueReference, validGithubReferences, type GithubReferenceSearch, type TaskIssueLink } from "./issueView";
import { parseTrackerIssueUrl, type IssueDirectoryQuery, type IssueDirectoryResult, type IssueTrackerConnectRequest, type IssueTrackerSettings, type TrackerIssueCommentResult, type TrackerIssueDetails, type TrackerIssueLink, type TrackerIssueRef } from "./issueTrackers";
import type { AgentForm, FormAnswer } from "./agentForms";
import { validateMcpChoices, type McpCommand, type McpConnection } from "./mcp";
import type { AgentMcpServer } from "./agentMcp";
import type { WorkspacePreferences } from "./preferences";
import type { InstructionDocument, InstructionEdit } from "./instructions";
import type { Mission, MissionCommand } from "./missions";
import type { Orbit, OrbitCommand } from "./orbits";
import type { TaskHistoryPage, TaskHistoryQuery } from "./taskHistory";
import type { ProjectContentSearch } from "./projectSearch";
import type { ConversationFindQuery, ConversationFindResult, MessageSearchHit, MessageSearchQuery } from "./conversationSearch";
import type { ConversationPage, ConversationPageQuery } from "./conversationPage";
import type { WorkspaceOverview } from "./workspaceOverview";
import type { EditorInstallation, ProjectOpenRequest } from "./editors";
import type { PlanStep } from "./planSteps";
import { normalizeTags } from "./tags";
import { groupLimits, validGroupId, groupName, validateGroupTarget, type GroupTarget, type TaskGroup } from "./threadGroups";
import type { CheckpointChange, TurnFileChange, GitCommitSummary, GitDiffRequest, GitDiffResult, GitRefs, TurnCheckpoint } from "./gitDiff";
import type { ProjectTreeRequest, ProjectTreeResult } from "./projectTree";
import type { FilePreview } from "./filePreview";
import type { ProjectFileState, ProjectSettings, ProjectUpdate } from "./projectSettings";
import type { PullRequestGuideResult } from "./pullRequestGuide";
import type { PullRequestStackActionRequest, PullRequestStackRead } from "./pullRequestStacks";
import type { WorktreeChatRequest, WorktreeSetup } from "./worktreeChat";
import type { PublishRepositoryRequest, PublishRepositoryResult } from "./gitWorkflow";
import type { WorktreeCleanupReport, WorktreeCleanupRequest, WorktreeSize } from "./worktreeCleanup";
import type { UsageLimitState } from "./usageLimitRecovery";
import type { SecretRequest } from "./secretRequests";
import type { ThreadServer } from "./threadServers";
import type { NativeSession, NativeSessionImport } from "./sessionImport";
export const harnesses = ["phaseo", "codex", "claude", "opencode", "pi", "cursor", "grok", "antigravity", "acp"] as const;
export type Harness = typeof harnesses[number];
/** Harnesses kept only so their old chats and accounts stay readable: Grok CLI (`grok`), retired for Grok Build (`cursor`). */
export const retiredHarnesses: readonly Harness[] = ["grok"];
/** Harnesses a chat can run on. */
export const runnableHarnesses: readonly Harness[] = harnesses.filter(harness => !retiredHarnesses.includes(harness));
/** Why a retired harness's chat can't continue, and where it can go instead. */
export const retiredHarnessNotice = "Grok CLI is no longer supported. Continue this chat with Grok Build or another agent.";
export type TaskStatus = "idle" | "running" | "waiting" | "limited" | "failed" | "interrupted" | "completed";
export type Project = { id: string; name: string; directory: string; createdAt: string; worktree?: { sourceProjectId: string; branch: string; baseCommit: string; removedAt?: string; /** The folder it was made in, so it can be removed after the worktree location changes; absent for older worktrees, made in the default folder. */ root?: string; /** Why Settings → Worktrees → Submodules could not check them out when the worktree was made; shown in the chat's Git section. */ submoduleError?: string }; /** Auto-settle overrides and scripts (Project settings). Worktrees use their source project's. */ settings?: ProjectSettings; /** A checkout of the app's own source made by Triage (shared/triage.ts). */ triage?: TriageProject; /** Pinned projects lead the project picker; archived ones, and their chats, leave the sidebar and pickers until unarchived. */ pinned?: boolean; archived?: boolean };
export type PhaseoSignInMethod = { provider: "github" | "google" | "gitlab" } | { email: string; password: string };
export type PhaseoSignInResult = { workspace: WorkspaceOverview; accountId: string } | { secondFactor: true };
export type Account = { id: string; name: string; harness: Harness; kind: "native" | "api"; endpoint?: string; configDirectory?: string; configured: boolean; archived?: boolean; secretId?: string; oauthExpiresAt?: string; /** For a Phaseo login (not an older OAuth sign-in): the vault entry holding the login, and the Phaseo workspace its key is for. */ sessionSecretId?: string; phaseoWorkspaceId?: string; /** For a Phaseo sign-in, who it belongs to, from its Phaseo profile. */ profile?: { name?: string; givenName?: string; email?: string; picture?: string; checkedAt: string } };
export type AgentConnection = { id: string; name: string; executable: string; arguments: string[]; archived?: boolean };
export type AgentStatus = { checkedAt: string; name?: string; version?: string; protocolVersion: number; capabilities: string[]; authMethods: string[] };
export type BackgroundCommandView = { id: string; command: string; directory: string; running: boolean; durationMs: number; output: string };
export type Attachment = { id: string; taskId: string; name: string; kind: "text" | "image" | "audio" | "video"; mimeType: string; size: number; pages?: number };
export type Message = { startedAt?: string; completedAt?: string; /** Working-tree snapshots around the turn this message started (user messages in a project). */ checkpoint?: TurnCheckpoint; timelineOrder?: number; threadReferences?: string[]; /** Issue and pull request URLs the person referenced with `#`. */ githubReferences?: string[]; nativeAction?: NativeAction; id: string; role: "user" | "assistant" | "system" | "tool"; text: string; attachments?: Attachment[]; delivery?: "steer" | "subagent"; /** On a continuation of a streamed answer that an accepted steer split: the id of the answer's first entry. */ item?: string; /** Sent by Autopilot to keep the task going, not by the person. */ autopilot?: true; /** A wake the app sent (a watched pull request changed): shown as a compact notice, not as the person's message. */ notice?: MessageNotice; /** Delegated results: the first child, and every child batched into this message. */ sourceTaskId?: string; sourceTaskIds?: string[]; createdAt: string };
/**
 * The text of the last assistant answer matching `include`. A steer accepted mid-answer splits one answer into entries
 * placed around it (see `item`): the final response is all of them, while separate answers before it are never joined.
 */
export function finalResponse(messages: readonly Message[], include: (message: Message) => boolean = () => true) {
	const last = messages.findLast(message => message.role === "assistant" && include(message));
	if (!last?.item) return last?.text;
	return messages.filter(message => message.role === "assistant" && (message.id === last.item || message.item === last.item)).map(message => message.text).join("");
}
/** `outside-agent` is a prompt an agent outside Phaseo sent through its MCP server; the summary names the agent. `side-chat` is what the person brought back from a side chat. `moved` marks where the chat moved to another project; it is never a turn of its own. */
export type MessageNotice = { kind: "pull-request" | "issue" | "outside-agent" | "side-chat" | "context-cleared" | "moved"; summary: string; outcome: "failed" | "completed" | "updated"; url?: string; /** The side chat it came from. */ taskId?: string };
export type QueuedMessage = { autopilot?: true; notice?: MessageNotice; sourceTaskId?: string; sourceTaskIds?: string[]; threadReferences?: string[]; githubReferences?: string[]; nativeAction?: NativeAction; id: string; text: string; attachments?: Attachment[]; createdAt: string };
export type SteeringMessage = QueuedMessage & { status: "sending" | "rejected" | "unconfirmed"; error?: string };
export type AgentActivity = { timelineOrder?: number; /** When the app first saw it running, for a live timer. */ startedAt?: string; nativeAgent?: { id: string; model?: string; status: "pending" | "running" | "completed" | "failed" | "interrupted" }; id: string; type: "tool" | "reasoning" | "plan" | "usage" | "compaction"; title: string; text: string; status?: "running" | "completed" | "failed"; steps?: PlanStep[]; explanation?: string; summary?: string; compaction?: { beforeTokens: number; afterTokens?: number; durationMs?: number }; /** A plan the agent proposed (its Markdown is the text), and what the person did with it. */ proposed?: { outcome?: "implemented" | "revised" | "declined"; feedback?: string };
	/** A page an agent showed with html_render (its HTML is the text), shown above the reply. */ htmlRender?: HtmlRenderActivity;
	/** Set when a window page left the text out (shared/activityPreview.ts): its full length; the row reads the text when opened. */ textLength?: number };
/** How the person's own answer is typed: text by default, or a typed control with bounds. */
export type AgentQuestionInput = { kind: "text" | "multiline" | "number" | "integer" | "boolean" | "email" | "uri" | "date" | "date-time"; min?: number; max?: number; minLength?: number; maxLength?: number };
export type AgentQuestionOption = { label: string; description?: string; preview?: string; /** Sent instead of the label when set; it may be empty. */ value?: string };
export type AgentQuestion = { id: string; header: string; question: string; isOther?: boolean; isSecret?: boolean; multiSelect?: boolean; options?: AgentQuestionOption[] | null;
	/** Editable starting text for the person's own answer; its whitespace is kept and it may be sent empty. */ initialAnswer?: string;
	/** false lets the person send an empty answer (Pi). Defaults to true. */ required?: boolean;
	input?: AgentQuestionInput };
/** One set of questions. "message" requests are answered with a user message, even after the turn ends (Codex async questions). */
export type QuestionRequest = { id: string; questions: AgentQuestion[]; responseMode?: "live" | "message"; /** Who is asking, such as an MCP server or ACP agent. */ origin?: string };
/** A pending approval. Plans show as a proposed-plan card; always and never carry the agent's labels for its lasting choices. */
export type ApprovalRequest = { id: string; method: string; description: string; kind?: "plan"; always?: string; never?: string };
export type ApprovalDecision = "accept" | "decline" | "always" | "never";
/**
 * Autopilot (experimental): models answer the agent and keep the task going until a model judges it done. capNanos
 * stops it at that Phaseo spend for the chat and its agents (null for no cap); a delegated agent inherits its parent's
 * and counts towards the parent's cap. handback is why it last returned the chat to the person, cleared by their next message.
 */
export type AutopilotState = { capNanos: number | null; since: string; inherited?: true; stalls?: number; handback?: { reason: "done" | "blocked" | "stalled" | "cap"; summary: string; at: string } };
export const autopilotCap = { minimumNanos: 10_000_000, maximumNanos: 10_000_000_000_000 };
/** Tokens, and the gateway's price in nanodollars. */
export type UsageTotals = { tokens: number; costNanos: number };
export type Task = {
	delegation?: Delegation;
	/** Top-level chats started by an agent's launch_thread; not orchestration children. */
	launch?: Launch;
	conversationCounts?: { messages: number; activities: number };
	revision?: number;
	id: string; projectId?: string; title: string; harness: Harness; accountId?: string;
	agentId?: string;
	reasoningEffort?: string;
	serviceTier?: string;
	/** Per-model settings beyond effort and speed, keyed by option id (Claude Code effort, context window, fast mode, …). */
	modelOptions?: ModelOptionValues;
	nativeModels?: ModelOption[];
	nativeModes?: ModelOption[];
	nativeMode?: string;
	authTerminalId?: string;
	authInputId?: string;
	/** accept-edits applies file changes without asking but still asks before commands (Phaseo harness; others treat it as supervised). */
	permissionMode?: "supervised" | "accept-edits" | "full-access";
	/**
	 * The checkout holds code the person didn't open themselves (Factory's worktree of an issue or a pull request, maybe a fork's),
	 * so the harness loads only the person's own settings: never the repository's hooks, settings, plugins or MCP configs.
	 * Delegated threads and handoffs keep it; nothing turns it off.
	 */
	untrustedCheckout?: true;
	/**
	 * The checkout is a pull request from a fork (Factory's thread for one, or one delegated, launched, forked or handed off
	 * from it), so it runs only on harnesses that honour untrustedCheckout (forkSafeHarnesses). Kept like untrustedCheckout.
	 */
	forkCheckout?: true;
	model: string; mode: "chat" | "code" | "plan"; status: TaskStatus; pinned: boolean;
	/** Labels for grouping and filtering chats, set by the person or the chat's agent. */
	tags?: string[];
	/** The thread group it lists under (shared/threadGroups.ts); never on agents a chat delegated or side chats. */
	group?: TaskGroup;
	/** What the chat's Phaseo turns have used, kept as they stream; filled in from its history for older chats. */
	usageTotals?: UsageTotals;
	autopilot?: AutopilotState;
	/** Code-mode lifecycle (see shared/threadLifecycle.ts). */
	settledOverride?: "settled" | "active"; settledAt?: string; unsettledAt?: string;
	snoozedUntil?: string; snoozedAt?: string; lastSnoozeWakeAt?: string;
	/** The person last had this chat open; turns finished after it are unread. */
	lastVisitedAt?: string;
	/** false opts this chat out of auto-settle. */
	autoSettle?: boolean;
	/** Where the person dragged this chat within its sidebar section (pinned or active); lower comes first. */
	orderKey?: number;
	/** The chat's own agent asked to settle mid-turn; it settles if the turn completes. */
	settleWhenTurnEnds?: boolean;
	archived: boolean; messages: Message[]; queue: QueuedMessage[]; nativeSessionId?: string;
	parentId?: string; nativeForkFrom?: string; createdAt: string; updatedAt: string; error?: string;
	handoffFrom?: Harness;
	/** The agent's saved session was found gone; until a new one is saved, handoffs trim history and files to fit rather than fail. */
	sessionLost?: true;
	approvals?: ApprovalRequest[];
	questions?: QuestionRequest[];
	forms?: { id: string; form: AgentForm }[];
	steering?: SteeringMessage[];
	activities?: AgentActivity[];
	inboxReadAt?: string;
	missionId?: string;
	/** The Orbit whose home chat this is (shared/orbits.ts). */
	orbitId?: string;
	/** Pull requests linked to this chat. */
	pullRequests?: TaskPullRequestLink[];
	/** GitHub issues linked to this chat, beside its pull requests. */
	issues?: TaskIssueLink[];
	/** Linear and Jira issues linked to this chat. */
	trackerIssues?: TrackerIssueLink[];
	/** An issue a triage chat's agent drafted (draft_issue); filed only when the person chooses to. */
	issueDraft?: IssueDraft;
	/** Started in a new worktree from the new-chat composer: its setup, shown until the agent starts (shared/worktreeChat.ts). */
	worktreeSetup?: WorktreeSetup;
	/** A Claude or Codex turn stopped on a plan limit (status "limited"); see shared/usageLimitRecovery.ts. */
	usageLimit?: UsageLimitState;
	/** The app quit during this chat's turn; startup offers to continue it. */
	interruptedByQuit?: true;
	/** When the chat was last stopped, so a run queued before then can tell its own stop from an earlier one. */
	interruptedAt?: string;
	/** The agent's request_secret asks and their outcomes; never the values (shared/secretRequests.ts). */
	secretRequests?: SecretRequest[];
	/** MCP servers this chat turned on or off, by connection ID, over Settings' default; others follow Settings (shared/mcp.ts). */
	mcpServers?: Record<string, boolean>;
};
export type ProjectFolderState = "present" | "missing" | "removed";
export type Workspace = { version: 1; projects: Project[]; accounts: Account[]; agents: AgentConnection[]; tasks: Task[]; mcpConnections: McpConnection[] };
export type HarnessInstallation = { harness: Harness; installed: boolean; version?: string; error?: string; /** A newer published version, when Provider update checks is on. */ latestVersion?: string; maintenance?: { method: "npm" | "native" | "manual"; canUpdate: boolean } };
/** The agents the Welcome page sets up. */
export type SetupHarness = "claude" | "codex" | "antigravity";
/** An install or update the Welcome page started, while it runs or after it ended. */
export type AgentInstallProgress = { harness: SetupHarness; phase: "installing" | "downloading" | "extracting" | "verifying" | "done" | "failed"; downloadedBytes?: number; totalBytes?: number; error?: string };
/** One agent on the Welcome page: whether its CLI is installed and signed in, and for Antigravity which copy runs. */
export type AgentSetupState = {
	harness: SetupHarness;
	installed: boolean;
	version?: string;
	/** Antigravity only: the agy on PATH, or Phaseo's own copy. */
	source?: "path" | "managed";
	signedIn: boolean;
	/** Antigravity only: a newer copy Phaseo can install; required when the one that runs is older than Phaseo needs. */
	update?: { version?: string; required: boolean };
	/** The CLI is there but its version check failed or timed out: Check again, not Install. */
	checkFailed?: boolean;
	/** Why Antigravity's version needs attention when no update can fix it, or why Phaseo's copy is offered. */
	notice?: string;
	error?: string;
};
/** One per-model setting a harness accepts, shown in the composer's settings menu. */
export type ModelOptionDescriptor =
	| { id: string; label: string; type: "select"; options: { id: string; label: string; description?: string; isDefault?: boolean }[] }
	| { id: string; label: string; type: "boolean"; default?: boolean };
export type ModelOptionValues = Record<string, string | boolean>;
/** What Phaseo's catalog says about a model, for its info card. Prices are USD per million tokens from the cheapest routable offer. */
export type ModelFacts = { contextTokens?: number; outputTokens?: number; input?: string[]; inputPrice?: number; outputPrice?: number; /** USD per million cached input tokens read, and written. */ cacheReadPrice?: number; cacheWritePrice?: number; providers?: string[] };
/** What the account's workspace rules (guardrails, Settings → Privacy on phaseo.app) leave out of its Phaseo model list. */
export type ModelAccess = { restricted: boolean; hiddenModelCount: number; hiddenModels: { id: string; name: string }[]; limitedModelCount: number };
export type ModelOption = { id: string; name: string; description?: string; facts?: ModelFacts;/** An older model, listed only when searching. */ legacy?: boolean; options?: ModelOptionDescriptor[]; organisationId?: string; organisationName?: string; releaseDate?: string; default?: boolean; reasoningEfforts?: { id: string; description: string }[]; defaultReasoningEffort?: string; serviceTiers?: { id: string; name: string; description: string }[]; defaultServiceTier?: string };
export type ModelsChange = { harness: Harness; accountId?: string };
export type UsageWindow = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null };
export type AccountStatus = { checkedAt: string; authenticated: boolean | null; method?: string; identity?: string; plan?: string; ordinaryUsageAllowed?: boolean | null; usage?: { id: string; name: string; primary: UsageWindow | null; secondary: UsageWindow | null; spendControlReached: boolean | null }[]; usageError?: string; /** The login works but its plan has no limit windows (an API key, a cloud provider or a long-lived token), so usageError is a note rather than a failure. */ noPlanLimits?: boolean; /** Paid usage beyond the plan, where the plan offers it (Claude). */ extraUsage?: { enabled: boolean; used: number | null; limit: number | null; currency?: string }; /** Limits weren't read because the person hasn't allowed usage access for this agent (shared/usageAccess.ts). */ needsUsageAccess?: true };
export type ProjectFile = { name: string; path: string; directory: boolean };
export type GitFile = { path: string; oldPath?: string; indexStatus: string; worktreeStatus: string };
export type GitReview = { status: string; files: GitFile[]; diff: string; stagedDiff: string; diffHash: string; stagedDiffHash: string; branch: string; /** The tracked remote branch and how many local commits it lacks; absent when the branch has none. */ upstream?: { name: string; ahead: number; behind: number }; /** A remote exists to publish the branch to. */ hasRemote?: boolean };
export type GitDiffContentsRequest = { filename: string; staged: boolean; hash: string };
export type GitDiffContents = { oldFile: { name: string; contents: string }; newFile: { name: string; contents: string } };
export type GitHunkReview = { filename: string; staged: boolean; hash: string; hunks: { index: number; heading: string; text: string; patch: string }[] };
export type GitCommand = { type: "stage" | "unstage"; filename: string } | { type: "stage-hunk" | "unstage-hunk"; filename: string; index: number; hash: string } | { type: "create-branch" | "switch-branch"; name: string } | { type: "commit"; message: string; /** Stages every change first when nothing is staged. */ all?: boolean; /** Pushes after committing (Commit & push). */ push?: boolean } | { type: "push" | "pull" };
export type TerminalSession = { id: string; projectId?: string; /** The project action it runs, if any. */ scriptId?: string; title: string; cwd: string; output: string; ephemeral?: boolean; taskId?: string; status: "running" | "exited" | "interrupted"; exitCode?: number; createdAt: string; updatedAt: string;
	/** The paired phones watching it now, by name; never saved with the transcript. */ phones?: string[] };
export type TerminalCommand = { type: "open"; projectId?: string; /** The chat the terminal belongs to, for its drawer and tab titles. */ taskId?: string; /** Runs this project script in the new terminal, named after it. */ scriptId?: string } | { type: "write"; id: string; data: string } | { type: "resize"; id: string; columns: number; rows: number } | { type: "close" | "delete"; id: string };
export type TerminalEvent = { sessionId: string; data?: string; session?: TerminalSession };
export type WorkspaceCommand =
	| { type: "inbox-read"; id: string; revision: string }
	| { type: "settle" | "unsettle" | "wake" | "mark-unread"; id: string }
	/** onlyIfUnused deletes a side chat only if nothing was ever sent in it (closing its tab). */
	| { type: "delete-task"; id: string; onlyIfUnused?: boolean }
	/** Opens a side chat beside the chat `id`, copied from its conversation, and sends it `text` when there is one. */
	| { type: "side-chat"; id: string; text: string; /** Names the side chat when it starts without a question (Ask in side chat names it after the passage). */ title?: string }
	/** /clear: the chat's next message starts a fresh agent session that doesn't see the messages before it, which stay in the chat (contextClear.ts). */
	| { type: "clear-context"; id: string }
	/** Queues the side chat `id`'s questions and replies in its main chat, which runs them when it is free. */
	| { type: "bring-back"; id: string }
	/** Removes a project entry, its worktree entries and their chats. Files on disk are not touched. */
	| { type: "remove-project"; id: string }
	/** Pins or archives a project (not a worktree); its chats are untouched. */
	| { type: "organize-project"; id: string; pinned?: boolean; archived?: boolean }
	/** Moves a stopped chat to another project, or to none (null). Files stay where they are; the next turn starts a fresh native session with the conversation as context. */
	| { type: "move-task-project"; id: string; projectId: string | null }
	| { type: "regenerate-title"; id: string }
	/** The chats of one sidebar section in the order the person dragged them into. */
	| { type: "reorder"; ids: string[] }
	/**
	 * Puts chats in a group (joining one by id, or by name when a group already has it, else making it), or takes them out
	 * (null). With expected, every chat must still be in that group (null: in none), so racing edits fail rather than mix.
	 */
	| { type: "set-group"; ids: string[]; group: GroupTarget | null; expected?: string | null }
	/** Renames every chat's copy of a group, or takes every chat out of it, at once. */
	| { type: "rename-group"; groupId: string; name: string }
	| { type: "ungroup"; groupId: string }
	| { type: "snooze"; id: string; until: string }
	| { type: "visit"; id: string; at: string }
	| { type: "auto-settle"; id: string; enabled: boolean }
	/** `reference` is a GitHub URL, `owner/repo#42`, `#42` or `42`; the main process resolves it against the chat's project. */
	| { type: "link-pull-request"; id: string; reference: string; repository?: string; number?: number; /** Set only in the main process (agent tools, pull requests this chat created); the renderer's links are manual. */ source?: "agent" | "created" }
	| { type: "unlink-pull-request"; id: string; repository: string; number: number }
	| { type: "watch-pull-request"; id: string; repository: string; number: number; watching: boolean }
	/** `reference` is a GitHub issue URL, `owner/repo#12`, `#12` or `12`; the main process resolves it against the chat's project and reads the issue. */
	| { type: "link-issue"; id: string; reference: string; repository?: string; number?: number; /** Set only in the main process (agent tools). */ source?: "agent" }
	| { type: "unlink-issue"; id: string; repository: string; number: number }
	| { type: "watch-issue"; id: string; repository: string; number: number; watching: boolean }
	/** A Linear or Jira issue URL from a connected workspace or site; the main process reads the issue and fills in `resolved`. */
	| { type: "link-tracker-issue"; id: string; url: string; /** Set only in the main process. */ source?: "agent"; resolved?: Omit<TrackerIssueLink, "linkedAt" | "source"> }
	| { type: "unlink-tracker-issue"; id: string; accountId: string; key: string }
	| { type: "add-account"; name: string; harness: "codex" | "claude" | "phaseo" | "cursor" | "antigravity"; kind: "native" | "api"; endpoint?: string; apiKey?: string }
	| { type: "update-account"; id: string; name?: string; endpoint?: string; apiKey?: string; archived?: boolean }
	| { type: "add-agent"; name: string; executable: string; arguments: string[] }
	| { type: "update-agent"; id: string; name?: string; executable?: string; arguments?: string[]; archived?: boolean }
	| { type: "create-task"; projectId?: string; harness: Harness; accountId?: string; agentId?: string; model: string; mode: Task["mode"]; permissionMode?: Task["permissionMode"]; reasoningEffort?: string; serviceTier?: string; modelOptions?: ModelOptionValues; autopilot?: { capNanos: number | null }; untrustedCheckout?: true; forkCheckout?: true }
	| { type: "handoff"; id: string; projectId?: string; harness: Harness; accountId?: string; agentId?: string; model: string; mode: Task["mode"]; permissionMode?: Task["permissionMode"]; reasoningEffort?: string; serviceTier?: string; modelOptions?: ModelOptionValues }
	| { type: "update-task"; id: string; title?: string; pinned?: boolean; archived?: boolean; tags?: string[]; model?: string; mode?: Task["mode"]; permissionMode?: Task["permissionMode"]; serviceTier?: string; reasoningEffort?: string; nativeMode?: string; modelOptions?: ModelOptionValues; /** Turns Autopilot on with a spend cap, or off with null. */ autopilot?: { capNanos: number | null } | null; /** The chat's MCP server choices, replacing its earlier ones; {} follows Settings again. */ mcpServers?: Record<string, boolean> }
	| { type: "send"; id: string; text: string; threadReferences?: string[]; /** Issue and pull request URLs from `#` chips. */ githubReferences?: string[]; attachments?: string[]; nativeAction?: NativeAction }
	| { type: "steer"; id: string; text: string; attachments?: string[]; /** Sends this queued message into the running turn instead; it returns to the queue if the agent refuses it. */ queuedId?: string }
	| { type: "steer-queue" | "steer-discard"; id: string; messageId: string }
	| { type: "cancel"; id: string }
	| { type: "resume"; id: string }
	/** Resume at reset for a limited chat; cancel drops the scheduled resume. */
	| { type: "resume-at-reset"; id: string; cancel?: boolean }
	| { type: "fork"; id: string; messageId?: string }
	/** Edit from here: removes this message of the person's and everything after it; restoreFiles puts the project back to the turn's snapshot, resend sends the message again (Regenerate). */
	| { type: "rewind"; id: string; messageId: string; restoreFiles?: boolean; resend?: boolean }
	| { type: "approval"; id: string; approvalId: string; decision: ApprovalDecision; /** Plan revisions: what to change. */ feedback?: string }
	| { type: "answer"; id: string; requestId: string; answers: Record<string, string[]>; dismissed?: boolean }
	| { type: "form-answer"; id: string; requestId: string; answer: FormAnswer | null; declined?: boolean }
	| { type: "queue-remove"; id: string; messageId: string }
	| { type: "queue-edit"; id: string; messageId: string; text: string }
	| { type: "queue-move"; id: string; messageId: string; direction: "up" | "down" };
export type PullRequestGuideFinished = { projectId?: string; repository: string; number: number; title: string; error?: string };
export type WorkspaceApi = {
	/** A chat's native commands and skills, or a new chat's before it exists. */
	nativeActions: (target: string | { harness: Harness; accountId?: string; projectId?: string }) => Promise<NativeActionCatalog>;
	promptCommands: (projectId: string | undefined, request: PromptCommandRequest) => Promise<PromptCommandCatalog | PromptCommandPreview>;
	mcpPrompts: (taskId: string, request: McpPromptRequest) => Promise<McpPromptCatalog | McpPromptPreview>;
	mcpPromptAttachments: (taskId: string, messages: McpPromptPreview["messages"]) => Promise<{ text: string; attachments: Attachment[] }>;
	overview: () => Promise<WorkspaceOverview>;
	onOverviewChange: (listener: (workspace: WorkspaceOverview) => void) => () => void;
	task: (id: string) => Promise<Task>;
	/** What restoring the project to the snapshot before this message's turn would change (Edit from here). */
	checkpointChanges: (taskId: string, messageId: string) => Promise<CheckpointChange[]>;
	/** Files a turn changed between its two snapshots, for the changed-files row under the turn. */
	turnChanges: (projectId: string, from: string, to: string) => Promise<TurnFileChange[]>;
	taskHistory: (query: TaskHistoryQuery) => Promise<TaskHistoryPage>;
	conversationPage: (query: ConversationPageQuery) => Promise<ConversationPage>;
	/** The full text of an activity a page left out (its textLength is set). */
	activityText: (taskId: string, activityId: string) => Promise<string>;
	/** Find in chat across every page of one chat. */
	conversationFind: (query: ConversationFindQuery) => Promise<ConversationFindResult>;
	/** Each chat's latest message containing the text, for the command palette. */
	searchMessages: (query: MessageSearchQuery) => Promise<MessageSearchHit[]>;
	orbits: () => Promise<Orbit[]>;
	/** Create an Orbit (returns its home chat) or change one. */
	orbit: (command: OrbitCommand) => Promise<{ orbits: Orbit[]; homeTaskId?: string }>;
	onOrbitsChange: (listener: (orbits: Orbit[]) => void) => () => void;
	missions: () => Promise<Mission[]>;
	mission: (command: MissionCommand) => Promise<Mission[]>;
	onMissionsChange: (listener: (missions: Mission[]) => void) => () => void;
	/** Autopilot's latest decisions across chats, newest first (the Inbox's log). */
	autopilotLog: () => Promise<AutopilotDecision[]>;
	onAutopilotLogChange: (listener: () => void) => () => void;
	/** Spend through Phaseo today, over the last day and week, by hour, and where today's went (the Today page). */
	usageReport: (period: UsagePeriod) => Promise<UsageReport>;
	/** The Claude Code and Codex transcript folders the Usage page reads; "add" asks for a folder. */
	usageFolders: (request: { type: "list" } | { type: "add"; harness: "claude" | "codex" } | { type: "remove"; directory: string }) => Promise<UsageFolder[]>;
	/** New usage arrived from transcripts. */
	onUsageChange: (listener: () => void) => () => void;
	/** Allows or refuses reading an agent's usage; refusing stops reads in progress and forgets its readings. Returns every answer. */
	usageAccess: (provider: UsageAccessProvider, answer: UsageAccessAnswer) => Promise<UsageAccess>;
	/** An answer changed, in any window. */
	onUsageAccessChange: (listener: (change: UsageAccessChange) => void) => () => void;
	preferences: () => Promise<{ preferences: WorkspacePreferences; notificationsSupported: boolean }>;
	savePreferences: (preferences: WorkspacePreferences) => Promise<WorkspacePreferences>;
	globalInstructions: () => Promise<InstructionDocument>;
	saveGlobalInstructions: (edit: InstructionEdit) => Promise<InstructionDocument>;
	onOpenTask: (listener: (taskId?: string) => void) => () => void;
	get: () => Promise<Workspace>;
	command: (command: WorkspaceCommand) => Promise<WorkspaceOverview>;
	chooseProject: () => Promise<WorkspaceOverview>;
	/** Asks for the folder new worktrees go in, or the one Add project opens in (Settings → Worktrees and Source control); undefined if cancelled. Saving it is up to the page. */
	chooseSettingsFolder: (purpose: "worktrees" | "add-project") => Promise<string | undefined>;
	/** Asks for a folder, clones the repository into it and adds the checkout as a project; undefined if cancelled. */
	cloneProject: (url: string) => Promise<{ workspace: WorkspaceOverview; projectId: string } | undefined>;
	/** Triage: fetches the running build's source (or reuses it) and adds the checkout as a project. */
	prepareTriage: () => Promise<TriagePreparation>;
	/** Writes the playbook a triage chat's first message points at. */
	writeTriagePlaybook: (projectId: string, playbook: string, options: { offerPullRequest: boolean }) => Promise<void>;
	/** Files a chat's drafted issue (with the person's edits) and links it to the chat, or discards the draft. */
	issueDraft: (taskId: string, action: "file" | "discard", edit?: { title: string; body: string }) => Promise<void>;
	/** Renames a project or replaces its settings (Project settings). */
	updateProject: (update: ProjectUpdate) => Promise<WorkspaceOverview>;
	/** Whether a project's folder is still on disk; "removed" is a worktree Phaseo removed. */
	projectFolderState: (projectId: string) => Promise<ProjectFolderState>;
	/** Asks for a folder and points a project whose folder is missing at it; undefined if cancelled. */
	relinkProject: (projectId: string) => Promise<WorkspaceOverview | undefined>;
	/** The scripts in a project checkout's checked-in project file (t3.json). */
	projectFile: (projectId: string) => Promise<ProjectFileState>;
	createWorktree: (projectId: string, branch: string, base: string) => Promise<{ workspace: WorkspaceOverview; projectId: string }>;
	removeWorktree: (projectId: string) => Promise<WorkspaceOverview>;
	/** Chats the app's last quit interrupted, for the offer to continue them (cleared once they run again). */
	quitInterrupted: () => Promise<string[]>;
	/** Answers a secret request with the secret, or declines it with null. The value goes to the vault only. */
	answerSecret: (taskId: string, requestId: string, value: string | null) => Promise<WorkspaceOverview>;
	/** Worktree cleanup: list what the rules would remove, or remove the chosen ones after checking again. */
	worktreeCleanup: (request: WorktreeCleanupRequest) => Promise<{ report: WorktreeCleanupReport; last?: WorktreeCleanupReport; workspace: WorkspaceOverview }>;
	/** Measures worktrees on disk, one at a time, for the clean-up dialog. */
	worktreeSizes: (projectIds: string[]) => Promise<Record<string, WorktreeSize>>;
	/** New worktree workspace: makes a worktree from `base` and a chat in it; the first send waits for its setup. */
	startWorktreeChat: (request: WorktreeChatRequest & { create: Extract<WorkspaceCommand, { type: "create-task" }> }) => Promise<{ workspace: WorkspaceOverview; taskId: string }>;
	/** Fetches a pull request's head and makes a managed worktree on a new branch at it ("Check out in a separate worktree"). */
	pullRequestWorktree: (projectId: string, number: number) => Promise<{ workspace: WorkspaceOverview; projectId: string; branch: string }>;
	/** Switches the project's own checkout to the pull request's branch; refuses while it has uncommitted changes. */
	pullRequestCheckoutHere: (projectId: string, number: number) => Promise<{ workspace: WorkspaceOverview; projectId: string; branch: string }>;
	/** A pull request's stored review guide; with write, writes one for the current head first (the Guide tab). */
	pullRequestGuide: (projectId: string, number: number, write?: boolean) => Promise<PullRequestGuideResult>;
	pasteImage: (taskId: string, name: string, bytes: Uint8Array) => Promise<Attachment>;
	/** A dropped or pasted file, or a long paste: an image, audio, video, a PDF or UTF-8 text, as Attach files accepts. */
	pasteFile: (taskId: string, name: string, bytes: Uint8Array) => Promise<Attachment>;
	/** `paths`: files over the attachment limit, for the message to name by path (Code and Plan chats only). */
	chooseAttachments: (taskId: string) => Promise<{ attachments: Attachment[]; errors: string[]; paths?: string[] }>;
	exportTask: (taskId: string, format: "markdown" | "json") => Promise<boolean>;
	importTask: (configuration: Extract<WorkspaceCommand, { type: "create-task" }>) => Promise<{ workspace: WorkspaceOverview; taskId: string } | undefined>;
	/** Claude Code and Codex conversations from the last 30 days on this computer. */
	nativeSessions: () => Promise<NativeSession[]>;
	/** Imports listed conversations as chats that resume them; returns what failed and why. */
	importNativeSessions: (sessions: NativeSessionImport[]) => Promise<{ workspace: WorkspaceOverview; imported: number; failed: string[] }>;
	attachment: (taskId: string, id: string) => Promise<{ attachment: Attachment; text?: string; dataUrl?: string }>;
	/** A chat's running background commands (dev servers, watchers), with the end of their output. */
	backgroundCommands: (taskId: string) => Promise<BackgroundCommandView[]>;
	stopBackgroundCommand: (taskId: string, id: string) => Promise<void>;
	/** Fires with the chat's id when one of its background commands starts or ends. */
	onBackgroundChange: (listener: (taskId: string) => void) => () => void;
	/** Saves a copy of an attachment where the person chooses; false when they cancel. */
	saveAttachment: (taskId: string, id: string) => Promise<boolean>;
	installations: () => Promise<HarnessInstallation[]>;
	/** Local agents installed and signed in (or listing models), as main checks them for the window and phones; at most a minute old unless forced. */
	connectedHarnesses: (force?: boolean) => Promise<Harness[]>;
	/** Mirrors the model a new chat starts with, and the favourites, from the window's storage to main, for phones. */
	rememberModels: (value: RememberedModels) => Promise<void>;
	updateHarness: (harness: "codex" | "claude" | "pi") => Promise<void>;
	cancelHarnessUpdate: () => Promise<void>;
	harnessUpdateStatus: () => Promise<"codex" | "claude" | "pi" | undefined>;
	/** Claude Code, Codex and Antigravity for the Welcome page: installed, signed in, and any update for Phaseo's Antigravity copy. */
	agentSetup: () => Promise<AgentSetupState[]>;
	/** Installs an agent with its vendor's script (Antigravity falls back to Phaseo's own copy), or updates that copy. Resolves when it ends. */
	installAgent: (harness: SetupHarness, action: "install" | "update") => Promise<void>;
	/** The install running now, or the last one's result until another starts. */
	agentInstallStatus: () => Promise<AgentInstallProgress | undefined>;
	cancelAgentInstall: () => Promise<void>;
	checkAgent: (agentId: string) => Promise<AgentStatus>;
	mcp: (command: McpCommand) => Promise<WorkspaceOverview>;
	/** MCP servers other agents on this computer are set up with (Settings → MCP servers), names without values. */
	agentMcpServers: () => Promise<AgentMcpServer[]>;
	models: (harness: Harness, accountId?: string, projectId?: string) => Promise<ModelOption[]>;
	/** What workspace rules hide from a Phaseo account's model list, from its last download; undefined before one, or from a server that doesn't say. */
	modelAccess: (accountId: string) => Promise<ModelAccess | undefined>;
	/** Refetches a harness catalog now, ignoring the Phaseo disk cache freshness. */
	refreshModels: (harness: Harness, accountId?: string) => Promise<ModelOption[]>;
	/** Fires when a background refresh changes a cached catalog; call models() again for the new list. */
	onModelsChange: (listener: (change: ModelsChange) => void) => () => void;
	openLink: (url: string) => Promise<void>;
	linkTitle: (url: string) => Promise<string | undefined>;
	/** A public https image as a data URL (image types, up to 10 MB), or undefined. */
	remoteImage: (url: string) => Promise<string | undefined>;
	terminals: () => Promise<TerminalSession[]>;
	terminal: (command: TerminalCommand) => Promise<TerminalSession[]>;
	onTerminalEvent: (listener: (event: TerminalEvent) => void) => () => void;
	/** Signs in to Phaseo in the browser (GitHub, Google, GitLab) or with an email and password; an account with two-factor sign-in then needs verifyPhaseoSignIn. */
	signInPhaseo: (accountId: string | undefined, method: PhaseoSignInMethod) => Promise<PhaseoSignInResult>;
	verifyPhaseoSignIn: (code: string) => Promise<PhaseoSignInResult>;
	cancelPhaseoSignIn: () => Promise<void>;
	signIn: (accountId: string) => Promise<WorkspaceOverview>;
	/** Sign-in and, with usage access, limits. `limits` asks only for limits: without usage access it starts nothing and says access is needed. */
	accountStatus: (harness: "codex" | "claude" | "cursor" | "antigravity", accountId?: string, purpose?: "limits") => Promise<AccountStatus>;
	/** Antigravity's Google sign-in: the code the sign-in page shows, for the account signing in now. */
	submitSignInCode: (accountId: string, code: string) => Promise<void>;
	/** CLIProxyAPI hubs: list, add (checks the key first), remove, or read every account's limits. */
	usageHubs: <R extends UsageHubRequest>(request: R) => Promise<R extends { type: "check" } ? UsageHubSnapshot : R extends { type: "importable-hubs" } ? ImportableHub[] : UsageHub[]>;
	cancelSignIn: (accountId: string) => Promise<void>;
	listFiles: (projectId: string, directory: string) => Promise<ProjectFile[]>;
	/** Files and folders matching a query, best first, for `@` mentions. */
	searchFiles: (projectId: string, query: string) => Promise<ProjectFile[]>;
	/** Lines containing the text across the project's files Git does not ignore (Search in files). */
	searchContents: (projectId: string, query: string) => Promise<ProjectContentSearch>;
	editors: () => Promise<EditorInstallation[]>;
	openProject: (projectId: string, request: ProjectOpenRequest) => Promise<void>;
	readFile: (projectId: string, filename: string) => Promise<string>;
	readDocument: (projectId: string, filename: string) => Promise<{ text: string; hash: string }>;
	writeDocument: (projectId: string, filename: string, text: string, expectedHash: string) => Promise<{ hash: string }>;
	gitReview: (projectId: string) => Promise<GitReview>;
	pullRequestContents: (projectId: string, query: PullRequestContentsQuery) => Promise<PullRequestContents>;
	pullRequestFiles: (projectId: string, query: PullRequestFilesQuery) => Promise<PullRequestFilesPage>;
	pullRequestThreads: (projectId: string, query: PullRequestThreadsQuery) => Promise<PullRequestThreadsPage>;
	pullRequest: (projectId: string, number: number) => Promise<PullRequestDetails>;
	pullRequests: (projectId: string, cursor?: string) => Promise<ProjectPullRequests>;
	/** The project's issues and pull requests for the composer's `#` menu, open ones first. */
	githubReferences: (projectId: string, query: string) => Promise<GithubReferenceSearch>;
	/** Every project's pull requests for the Pull requests page, searched on GitHub. */
	pullRequestDirectory: (query: PullRequestDirectoryQuery) => Promise<PullRequestDirectoryResult>;
	/** One pull request with its checks, reviews, comments, commits and review threads. */
	pullRequestView: (projectId: string, number: number) => Promise<PullRequestView>;
	/** The labels or reviewers a Summary picker offers, read when it opens. */
	pullRequestCandidates: (projectId: string, query: { number: number; kind: "labels" | "reviewers" }) => Promise<PullRequestCandidates>;
	/** Merge, close, comment, review and the rest, through GitHub CLI; returns the pull request as it is afterwards. */
	pullRequestAction: (projectId: string, request: PullRequestActionRequest) => Promise<PullRequestActionResult>;
	/** How many commits the base has that the branch does not, for the out-of-date warning. */
	pullRequestBehind: (projectId: string, query: { base: string; headOid: string }) => Promise<{ behindBy: number }>;
	/** Which files GitHub has recorded this reader as having viewed. */
	pullRequestFilesViewed: (projectId: string, number: number) => Promise<PullRequestFilesViewed>;
	setPullRequestFilesViewed: (projectId: string, request: PullRequestSetFilesViewed) => Promise<void>;
	/** A review guide run ended (`opened` false), or its desktop notification was clicked (`opened` true). */
	onPullRequestGuideFinished: (listener: (event: PullRequestGuideFinished, opened: boolean) => void) => () => void;
	/** The pull request for the project checkout's current branch, linked or not; cached briefly unless `fresh`. */
	branchPullRequest: (projectId: string, fresh?: boolean) => Promise<BranchPullRequest>;
	/** Pushes the branch if needed and opens a pull request for it (or finds its open one), linked to `taskId` as created. */
	createPullRequest: (projectId: string, taskId?: string) => Promise<CreatedPullRequestResult & { /** Whether it was linked to the chat; only GitHub pull requests can be. */ linked: boolean; workspace: WorkspaceOverview }>;
	/** The project's GitHub repository (owner/repo) from its origin remote, or null when it has none. */
	projectRepository: (projectId: string) => Promise<string | null>;
	/** Settings ▸ Code hosts: saved self-hosted servers, which hosts have a token, and which host CLIs are installed. */
	codeHosts: () => Promise<CodeHostSettings>;
	/** Settings ▸ Outside agents: the local MCP server for agents Phaseo did not start, and its tokens. */
	outsideAgents: () => Promise<OutsideAgentSettings>;
	setOutsideAgentsEnabled: (enabled: boolean, port?: number) => Promise<OutsideAgentSettings>;
	createOutsideAgentToken: (request: { name: string; access: OutsideAgentAccess }) => Promise<CreatedOutsideAgentToken>;
	revokeOutsideAgentToken: (id: string) => Promise<OutsideAgentSettings>;
	onOutsideAgentsChanged: (listener: (settings: OutsideAgentSettings) => void) => () => void;
	/** Settings → Remote access: phone access, its addresses, paired phones and Phaseo Connect. */
	phone: () => Promise<PhoneState>;
	updatePhone: (update: PhoneSettingsUpdate) => Promise<PhoneState>;
	pairPhone: () => Promise<PhonePairingView>;
	removePhone: (id: string) => Promise<PhoneState>;
	/** Switches what one paired phone may do beyond its threads. */
	setPhoneAccess: (id: string, access: Partial<PhoneAccess>) => Promise<PhoneState>;
	setupPhoneHttps: () => Promise<PhoneState>;
	/** Starts or stops Phaseo Connect's monthly charge, then connects or disconnects. */
	setPhaseoConnect: (enabled: boolean) => Promise<PhoneState>;
	refreshPhaseoConnect: () => Promise<PhoneState>;
	onPhoneChanged: (listener: (state: PhoneState) => void) => () => void;
	/** A paired phone changed code on this computer (committed, pushed, merged…), so the window says so. */
	onPhoneNote: (listener: (note: { device: string; summary: string; projectId?: string; project?: string }) => void) => () => void;
	saveCodeHostToken: (request: CodeHostTokenRequest) => Promise<CodeHostSettings>;
	removeCodeHostToken: (kind: CodeHostKind, host: string) => Promise<CodeHostSettings>;
	saveCodeHostServers: (servers: CustomCodeHost[]) => Promise<CodeHostSettings>;
	/** Settings ▸ Issue trackers: the connected Linear workspaces and Jira sites. Keys never come back. */
	issueTrackers: () => Promise<IssueTrackerSettings>;
	connectIssueTracker: (request: IssueTrackerConnectRequest) => Promise<IssueTrackerSettings>;
	disconnectIssueTracker: (id: string) => Promise<IssueTrackerSettings>;
	/** The Issues page: issues from every project's GitHub repository and every connected tracker. */
	issueDirectory: (query: IssueDirectoryQuery) => Promise<IssueDirectoryResult>;
	trackerIssue: (ref: TrackerIssueRef) => Promise<TrackerIssueDetails>;
	commentOnTrackerIssue: (ref: TrackerIssueRef, body: string) => Promise<TrackerIssueCommentResult>;
	/** The native GitHub stack a pull request is in, cached for a minute unless `fresh`; linked chats pick up its layers. */
	pullRequestStack: (projectId: string, number: number, fresh?: boolean) => Promise<PullRequestStackRead>;
	/** Merge stack (through this layer) or Rebase stack (from the top), refused if any expected head moved. */
	pullRequestStackAction: (projectId: string, request: PullRequestStackActionRequest) => Promise<{ message: string }>;
	gitHunks: (projectId: string, filename: string, staged: boolean) => Promise<GitHunkReview>;
	gitDiffContents: (projectId: string, request: GitDiffContentsRequest) => Promise<GitDiffContents>;
	gitCommand: (projectId: string, command: GitCommand) => Promise<GitReview>;
	gitBranches: (projectId: string) => Promise<string[]>;
	/** A generated commit message: the title model reads the staged changes (or all of them) and writes one. */
	gitCommitMessage: (projectId: string) => Promise<string>;
	/** Initialise Git, for a project folder that is not a repository. */
	gitInit: (projectId: string) => Promise<GitReview>;
	/** The GitHub accounts a repository can be published to: the signed-in user first, then their organisations. */
	publishOwners: (projectId: string) => Promise<string[]>;
	/** Publish repository: creates it on GitHub, adds it as origin and pushes the branch. */
	publishRepository: (projectId: string, request: PublishRepositoryRequest) => Promise<PublishRepositoryResult & { review: GitReview }>;
	/** The branch against its base, uncommitted work, or one turn's snapshots. */
	gitDiff: (projectId: string, request: GitDiffRequest) => Promise<GitDiffResult>;
	/** Both sides of one file in a scoped diff, checked against the diff's hash. */
	gitDiffFile: (projectId: string, request: { diff: GitDiffRequest; filename: string; oldFilename?: string; hash: string }) => Promise<GitDiffContents>;
	gitRefs: (projectId: string) => Promise<GitRefs>;
	/** Local web servers this chat's terminals and background commands started. */
	threadServers: (taskId: string) => Promise<ThreadServer[]>;
	/** Stops one of them (the listening process and its children), checked against the chat again first. */
	stopThreadServer: (taskId: string, port: number) => Promise<ThreadServer>;
	/** The newest commits since the branch left `baseRef` (or its automatic base), for the Diff pane's Commits. */
	gitCommits: (projectId: string, baseRef?: string) => Promise<GitCommitSummary[]>;
	/** Folder listings and search that skip Git-ignored files; `refresh` re-reads the project. */
	projectTree: (projectId: string, request: ProjectTreeRequest, refresh?: boolean) => Promise<ProjectTreeResult>;
	filePreview: (projectId: string, filename: string) => Promise<FilePreview>;
};

export function emptyWorkspace(): Workspace {
	return { version: 1, projects: [], accounts: [], agents: [], tasks: [], mcpConnections: [] };
}

const safeText = (value: string, limit: number) => value.length > 0 && value.length <= limit && ![...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);

function validateModelOptions(value: unknown) {
	if (value === undefined) return;
	if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 16) throw new Error("Invalid model settings.");
	for (const [key, option] of Object.entries(value)) if (!safeText(key, 100) || (typeof option !== "boolean" && (typeof option !== "string" || !safeText(option, 100)))) throw new Error("Invalid model settings.");
}

function validateApiEndpoint(endpoint: string) {
	const url = new URL(endpoint);
	if (url.search || url.hash) throw new Error("Use an endpoint URL without query parameters or fragments.");
	if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new Error("Use HTTPS or a local model endpoint.");
}

/** An Autopilot setting: a spend cap of whole nanodollars from a cent to $10,000, or null for none. */
function validAutopilot(value: unknown) {
	if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => key !== "capNanos")) return false;
	const cap = (value as { capNanos?: unknown }).capNanos;
	return cap === null || (typeof cap === "number" && Number.isInteger(cap) && cap >= autopilotCap.minimumNanos && cap <= autopilotCap.maximumNanos);
}
export function validateCommand(value: unknown): WorkspaceCommand {
	if (!value || typeof value !== "object") throw new Error("Invalid workspace command.");
	const command = value as Record<string, unknown>;
	const string = (key: string, required = true, max = 1000) => {
		const input = command[key];
		if (!required && input === undefined) return;
		if (typeof input !== "string" || !input.trim() || input.length > max) throw new Error(`Invalid ${key}.`);
	};
	if (command.type === "add-agent") {
		string("name", true, 100); string("executable");
		if (!Array.isArray(command.arguments) || command.arguments.length > 100 || command.arguments.some(value => typeof value !== "string" || value.includes("\0") || value.length > 10000)) throw new Error("Invalid agent arguments.");
	} else if (command.type === "add-account") {
		string("name", true, 100);
		if (command.harness === "grok") throw new Error("Grok CLI is no longer supported. Add a Grok Build account instead.");
		if (!["codex", "claude", "phaseo", "cursor", "antigravity"].includes(command.harness as string)) throw new Error("Invalid account harness.");
		if (command.kind === "api" && command.harness === "phaseo") {
			string("endpoint"); string("apiKey", true, 10000);
			validateApiEndpoint(command.endpoint as string);
		} else if (command.kind === "api" && command.harness === "cursor") { string("apiKey", true, 10000); if (command.endpoint !== undefined) throw new Error("Grok Build accounts use the official SDK service."); }
		else if (command.kind !== "native" || command.harness === "phaseo") throw new Error("Invalid account type.");
	} else if (command.type === "reorder") {
		if (!Array.isArray(command.ids) || !command.ids.length || command.ids.length > 500 || command.ids.some(id => typeof id !== "string" || !id || id.length > 100) || new Set(command.ids).size !== command.ids.length) throw new Error("Invalid chat order.");
	} else if (command.type === "set-group") {
		if (!Array.isArray(command.ids) || !command.ids.length || command.ids.length > groupLimits.members || command.ids.some(id => typeof id !== "string" || !id || id.length > 100) || new Set(command.ids).size !== command.ids.length) throw new Error("Choose up to 200 chats.");
		command.group = validateGroupTarget(command.group);
		if (command.expected !== undefined && command.expected !== null && !validGroupId(command.expected)) throw new Error("Invalid group.");
	} else if (command.type === "rename-group" || command.type === "ungroup") {
		if (!validGroupId(command.groupId)) throw new Error("Invalid group.");
		if (command.type === "rename-group") command.name = groupName(command.name);
	} else if (command.type === "create-task" || command.type === "handoff") {
		if (command.type === "handoff") string("id");
		if (!harnesses.includes(command.harness as Harness)) throw new Error("Unknown harness.");
		if (command.permissionMode !== undefined && !["supervised", "accept-edits", "full-access"].includes(command.permissionMode as string)) throw new Error("Invalid permissions.");
		if (!["chat", "code", "plan"].includes(command.mode as string)) throw new Error("Invalid task mode.");
		string("model"); string("projectId", false); string("accountId", false); string("agentId", false);
		if (command.serviceTier !== undefined && (typeof command.serviceTier !== "string" || command.serviceTier.length > 100 || [...command.serviceTier].some(character => character.charCodeAt(0) < 32))) throw new Error("Invalid speed setting.");
		if (command.reasoningEffort !== undefined && (typeof command.reasoningEffort !== "string" || command.reasoningEffort.length > 100 || [...command.reasoningEffort].some(character => character.charCodeAt(0) < 32))) throw new Error("Invalid reasoning effort.");
		validateModelOptions(command.modelOptions);
		if (command.autopilot !== undefined && (command.type !== "create-task" || !validAutopilot(command.autopilot))) throw new Error("Invalid Autopilot setting.");
		if (command.untrustedCheckout !== undefined && (command.type !== "create-task" || command.untrustedCheckout !== true)) throw new Error("Invalid checkout setting.");
		if (command.forkCheckout !== undefined && (command.type !== "create-task" || command.forkCheckout !== true)) throw new Error("Invalid checkout setting.");
	} else {
		string("id");
		switch (command.type) {
			case "update-account":
				string("name", false, 100); string("endpoint", false); string("apiKey", false, 10000);
				if (command.endpoint !== undefined) validateApiEndpoint(command.endpoint as string);
				if (command.archived !== undefined && typeof command.archived !== "boolean") throw new Error("Invalid archived state.");
				break;
			case "update-agent":
				string("name", false, 100); string("executable", false);
				if (command.arguments !== undefined && (!Array.isArray(command.arguments) || command.arguments.length > 100 || command.arguments.some(value => typeof value !== "string" || value.includes("\0") || value.length > 10000))) throw new Error("Invalid agent arguments.");
				if (command.archived !== undefined && typeof command.archived !== "boolean") throw new Error("Invalid archived state.");
				break;
			case "update-task":
				if (command.autopilot !== undefined && command.autopilot !== null && !validAutopilot(command.autopilot)) throw new Error("Invalid Autopilot setting.");
				if (command.permissionMode !== undefined && !["supervised", "accept-edits", "full-access"].includes(command.permissionMode as string)) throw new Error("Invalid permissions.");
				string("title", false, 200);
				if (command.serviceTier !== undefined && (typeof command.serviceTier !== "string" || command.serviceTier.length > 100 || [...command.serviceTier].some(character => character.charCodeAt(0) < 32))) throw new Error("Invalid speed setting.");
				string("model", false);
				if (command.nativeMode !== undefined && (typeof command.nativeMode !== "string" || command.nativeMode.length > 1000 || [...command.nativeMode].some(character => character.charCodeAt(0) < 32))) throw new Error("Invalid native mode.");
				if (command.reasoningEffort !== undefined && (typeof command.reasoningEffort !== "string" || command.reasoningEffort.length > 100 || [...command.reasoningEffort].some(character => character.charCodeAt(0) < 32))) throw new Error("Invalid reasoning effort.");
				if (command.mode !== undefined && !["chat", "code", "plan"].includes(command.mode as string)) throw new Error("Invalid task mode.");
				validateModelOptions(command.modelOptions);
				for (const key of ["pinned", "archived"]) if (command[key] !== undefined && typeof command[key] !== "boolean") throw new Error(`Invalid ${key}.`);
				if (command.tags !== undefined) command.tags = normalizeTags(command.tags);
				if (command.mcpServers !== undefined) command.mcpServers = validateMcpChoices(command.mcpServers);
				break;
			case "send": case "steer":
				if (command.threadReferences !== undefined && (command.type !== "send" || !Array.isArray(command.threadReferences) || command.threadReferences.length > 10 || command.threadReferences.some(id => typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)))) throw new Error("Invalid chat references.");
				if (command.githubReferences !== undefined && (command.type !== "send" || !validGithubReferences(command.githubReferences))) throw new Error("Invalid issue or pull request references.");
				string("text", true, 100000);
				if (command.queuedId !== undefined && (command.type !== "steer" || typeof command.queuedId !== "string" || !command.queuedId || command.queuedId.length > 100)) throw new Error("Invalid queued message.");
				if (command.nativeAction !== undefined) { if (command.type !== "send") throw new Error("Native actions cannot steer a turn."); const action = validateNativeAction(command.nativeAction); if (nativeActionText(action) !== command.text) throw new Error("Native action does not match this message."); command.nativeAction = action; }
				if (command.attachments !== undefined && (!Array.isArray(command.attachments) || command.attachments.length > 10 || command.attachments.some(id => typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) || new Set(command.attachments).size !== command.attachments.length)) throw new Error("Invalid attachments.");
				break;
			case "cancel": case "resume": break;
			case "resume-at-reset": if (command.cancel !== undefined && typeof command.cancel !== "boolean") throw new Error("Invalid resume setting."); break;
			case "fork": string("messageId", false); break;
			case "rewind":
				string("messageId");
				for (const key of ["restoreFiles", "resend"]) if (command[key] !== undefined && typeof command[key] !== "boolean") throw new Error(`Invalid ${key}.`);
				break;
			case "approval":
				string("approvalId");
				if (!["accept", "decline", "always", "never"].includes(command.decision as string)) throw new Error("Invalid approval decision.");
				if (command.feedback !== undefined && (command.decision !== "decline" || typeof command.feedback !== "string" || command.feedback.length > 20000)) throw new Error("Invalid approval feedback.");
				break;
			case "form-answer": {
				string("requestId");
				if (command.declined !== undefined && (typeof command.declined !== "boolean" || (command.declined && command.answer !== null))) throw new Error("Invalid form decline.");
				if (command.answer === null) break;
				if (!command.answer || typeof command.answer !== "object" || Array.isArray(command.answer)) throw new Error("Invalid form answer.");
				const entries = Object.entries(command.answer);
				if (entries.length > 100 || entries.some(([key, value]) => !key || key.length > 1000 || !(typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value.length <= 10000) || (Array.isArray(value) && value.length <= 100 && value.every(item => typeof item === "string" && item.length <= 10000))))) throw new Error("Invalid form answer.");
				break;
			}
			case "answer": {
				string("requestId");
				if (command.dismissed !== undefined && typeof command.dismissed !== "boolean") throw new Error("Invalid dismissal.");
				if (command.dismissed === true) { if (!command.answers || typeof command.answers !== "object" || Array.isArray(command.answers) || Object.keys(command.answers).length) throw new Error("A dismissal has no answers."); break; }
				if (!command.answers || typeof command.answers !== "object" || Array.isArray(command.answers)) throw new Error("Invalid answers.");
				const entries = Object.entries(command.answers);
				// Empty answers pass here; the runtime checks each against its question (optional questions and editable text may be empty).
				if (!entries.length || entries.length > 100 || entries.some(([key, values]) => !key || !Array.isArray(values) || values.length > 100 || values.some(value => typeof value !== "string" || value.length > 10000))) throw new Error("Invalid answers.");
				break;
			}
			case "inbox-read": string("revision", true, 100); break;
			case "settle": case "unsettle": case "wake": case "mark-unread": case "remove-project": case "regenerate-title": case "bring-back": case "clear-context": break;
			case "delete-task": if (command.onlyIfUnused !== undefined && typeof command.onlyIfUnused !== "boolean") throw new Error("Invalid delete setting."); break;
			case "side-chat": if (typeof command.text !== "string" || command.text.length > 100000) throw new Error("Invalid text."); if (command.title !== undefined && (typeof command.title !== "string" || command.title.length > 10000)) throw new Error("Invalid title."); break;
			case "snooze": string("until", true, 100); if (Number.isNaN(Date.parse(command.until as string))) throw new Error("Invalid snooze time."); break;
			case "visit": string("at", true, 100); if (Number.isNaN(Date.parse(command.at as string))) throw new Error("Invalid visit time."); break;
			case "auto-settle": if (typeof command.enabled !== "boolean") throw new Error("Invalid auto-settle setting."); break;
			case "move-task-project": if (command.projectId !== null) string("projectId", true, 200); break;
			case "organize-project":
				if ((command.pinned === undefined && command.archived === undefined) || (command.pinned !== undefined && typeof command.pinned !== "boolean") || (command.archived !== undefined && typeof command.archived !== "boolean")) throw new Error("Invalid project change.");
				break;
			case "link-pull-request":
				if (typeof command.reference !== "string" || command.reference.length > 500 || !parsePullRequestReference(command.reference)) throw new Error("Paste a GitHub pull request URL or a number like #42.");
				// The main process fills these in from the reference.
				delete command.repository; delete command.number; delete command.source; break;
			case "unlink-pull-request": case "watch-pull-request":
				if (!validRepository(command.repository) || !Number.isSafeInteger(command.number) || Number(command.number) < 1 || Number(command.number) > 2147483647) throw new Error("Invalid pull request.");
				if (command.type === "watch-pull-request" && typeof command.watching !== "boolean") throw new Error("Invalid watch setting.");
				break;
			case "link-issue":
				if (typeof command.reference !== "string" || command.reference.length > 500 || !parseIssueReference(command.reference)) throw new Error("Paste a GitHub issue URL or a number like #12.");
				// The main process fills these in from the reference.
				delete command.repository; delete command.number; delete command.source; break;
			case "unlink-issue": case "watch-issue":
				if (!validRepository(command.repository) || !Number.isSafeInteger(command.number) || Number(command.number) < 1 || Number(command.number) > 2147483647) throw new Error("Invalid issue.");
				if (command.type === "watch-issue" && typeof command.watching !== "boolean") throw new Error("Invalid watch setting.");
				break;
			case "link-tracker-issue":
				if (!parseTrackerIssueUrl(command.url)) throw new Error("Paste a Linear or Jira issue URL.");
				delete command.source; delete command.resolved; break;
			case "unlink-tracker-issue":
				if (typeof command.accountId !== "string" || !/^[a-f0-9-]{36}$/.test(command.accountId) || typeof command.key !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(command.key)) throw new Error("Invalid issue.");
				break;
			case "queue-remove": case "steer-queue": case "steer-discard": string("messageId"); break;
			case "queue-edit": string("messageId"); string("text", true, 100000); break;
			case "queue-move":
				string("messageId");
				if (command.direction !== "up" && command.direction !== "down") throw new Error("Invalid queue direction.");
				break;
			default: throw new Error("Unknown workspace command.");
		}
	}
	return value as WorkspaceCommand;
}
