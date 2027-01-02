import { utf8Length } from "./base64url";

/**
 * The frames a phone and a desktop exchange, the same over a direct WebSocket and inside Phaseo Connect envelopes.
 * Requests carry an id; the answer echoes the id and type with `ok` and a result, or `ok: false` and an error.
 */
/**
 * 2 added list_projects, projects_changed and hello's capabilities; 3 added update_chat, set_chat, queue and the
 * archived list; 4 added git_status, read_diff, read_diff_file, the access event and forbidden; 5 added list_files and
 * read_file; 6 added list_branches, git_action, commit_message, the pull request frames, git_status's pullRequest and
 * new_chat's workspace; 7 added the terminal and server frames, terminal_output and terminal_updated; 8 added triage,
 * issue_draft and the chat's issueDraft; 9 added list_orbits, orbit_action and orbits_changed; 10 added a model's
 * settings (speed, thinking, context and the like) to list_models, and settings to new_chat, set_chat and the chat;
 * 11 added create_orbit, read_orbit, update_orbit, orbit_action's remember, forget, unwatch, remove_webhook,
 * make_primary and archive, and a chat's orbitId.
 * A phone gates each newer frame on hello.protocol, since an older computer answers an unknown request with invalid_frame.
 */
export const phoneProtocolVersion = 11;
export const phoneLimits = {
	/** Largest frame either side accepts, before or after decryption. */
	frameBytes: 1024 * 1024,
	/** Most chats or entries one page returns. */
	pageSize: 50,
	/** Requests one device may send each second, across its sockets. */
	requestsPerSecond: 50,
	/** Longest message the phone may send. */
	textChars: 100_000,
	/** Most chats one subscribe names. */
	subscriptions: 100,
	/** How often the desktop sends a chat's changed entries at most. */
	entriesBatchMs: 250,
	/** Most of one file's patch read_diff_file sends; the rest is cut at a line. */
	diffFileBytes: 512 * 1024,
	/** Most of a file read_file sends: text past it is cut at a line, and a larger image isn't sent. */
	fileBytes: 512 * 1024,
	/** Most of a pull request's description, and of each comment, read_pull_request sends; the rest is on GitHub. */
	pullRequestTextChars: 20_000,
	/** Most of a terminal's recent output attach_terminal sends; the window keeps more. */
	terminalReplayBytes: 64 * 1024,
	/** Most output one terminal_output frame carries, measured as JSON; anything older in the same batch is skipped. */
	terminalFrameBytes: 256 * 1024,
	/** Longest answer a phone may give an Orbit's request. */
	orbitAnswerChars: 8000,
	/** An Orbit's name, job, instructions and one memory, as the computer limits them. */
	orbitNameChars: 80,
	orbitJobChars: 8000,
	orbitInstructionsChars: 16_000,
	orbitMemoryChars: 2000,
	/** Longest terminal_input; a longer paste goes in pieces. */
	terminalInputChars: 16 * 1024,
	/** Longest diagnostics a triage request carries. */
	triageDiagnosticsChars: 20_000,
} as const;

export type PhoneChatStatus = "idle" | "running" | "waiting" | "limited" | "failed" | "interrupted" | "completed";
export type PhoneChatMode = "chat" | "code" | "plan";
/** A chat as the phone's list shows it. needsYou is set while it waits on the person (an approval, a question, a failure). */
export type PhoneChat = {
	id: string; title: string; mode: PhoneChatMode; status: PhoneChatStatus; updatedAt: string; unread: boolean; needsYou: boolean; /** Why it needs the person, in words. */ attention?: string; projectId?: string; project?: string;
	/** A worktree chat's own project, where Git, files and terminals act; projectId is the project it's listed under. */ workProjectId?: string;
	/** The model's id on the computer. */ model?: string; /** The worktree branch it works on. */ branch?: string; /** Settled on the computer: done with, kept at the foot of the list. */ settled?: true;
	/** From protocol 3. */ pinned?: true; /** Hidden until then, unless it needs the person sooner. */ snoozedUntil?: string; /** Only in the archived list, or in the update that archived it. */ archived?: true;
	/** From protocol 11: the Orbit whose chat this is. A phone shows it with its Orbit, not among Code's threads. */ orbitId?: string;
};
/**
 * "Until I wake it": a snooze with no end, which the computer stores (and sends as `snoozedUntil`) as the last day of year
 * 9999. Matches `snoozeForever` in the desktop app's threadLifecycle.ts; show it as "until you wake it", never as a date.
 */
export const snoozeForever = "9999-12-31T00:00:00.000Z";
export const isSnoozedForever = (until?: string) => Boolean(until) && Date.parse(until!) >= Date.parse(snoozeForever);
export type PhoneApproval = { id: string; title: string; description: string; /** A proposed plan: its Markdown is the description. */ plan?: true };
/** `value` is what answer_question sends for it, when it differs from the label (MCP choices, yes/no questions). */
export type PhoneQuestionOption = { label: string; value?: string; description?: string };
/** What a phone sends when an option is chosen. */
export const phoneOptionValue = (option: PhoneQuestionOption) => option.value ?? option.label;
export type PhoneQuestion = { id: string; header: string; question: string; multiSelect?: true; isOther?: true; isSecret?: true; options?: PhoneQuestionOption[] };
/** One set of questions; answer_question names it by id and answers each question by its own id. */
export type PhoneQuestionRequest = { id: string; questions: PhoneQuestion[] };
/** A pull request linked to a chat, as last read. */
export type PhoneLinkedPullRequest = { repository: string; number: number; url: string; title?: string; state?: "open" | "closed" | "merged" };
/** A chat with what it is waiting on, for the chat screen. */
export type PhoneChatDetail = PhoneChat & {
	approvals: PhoneApproval[]; questions: PhoneQuestionRequest[]; /** The effort the model runs at, when the chat set one. */ reasoningEffort?: string;
	/** From protocol 3: messages waiting for the turn to end, in order; the agent the chat runs on (set_chat stays within it); its permissions, which a phone can't change; linked pull requests. A queued message cut for the phone is `truncated`, and the computer won't take an edit of it. */
	queue?: { id: string; text: string; truncated?: true }[]; harness?: string; accountId?: string; permissionMode?: PhonePermissionMode; pullRequests?: PhoneLinkedPullRequest[];
	/** From protocol 8: the issue a triage chat's agent drafted. Only the person files it, with issue_draft. */
	issueDraft?: PhoneIssueDraft;
	/** From protocol 10: the model's settings that differ from its defaults (its effort is reasoningEffort). */
	settings?: PhoneSettingValues;
};
/** An issue a triage chat drafted for `repository`: waiting, filed (with its number and link) or discarded. */
export type PhoneIssueDraft = { repository: string; title: string; body: string; status: "draft" | "filed" | "discarded"; number?: number; url?: string; /** The body was cut for the phone; the computer files all of it. */ truncated?: true; /** When the agent drafted it; issue_draft sends it back so only the draft the person read is filed. */ draftedAt?: string };
/**
 * The phone app's own build, for triage: the computer fetches the app's source at `commit` (all 40 characters) and
 * tells the agent the rest. A build without a commit is triaged against main.
 */
export type PhoneBuild = { version: string; commit?: string; /** Built from a working tree with uncommitted changes. */ dirty?: true; buildNumber?: number; builtAt?: string; platform: string; osVersion?: string; device?: string; runtime?: string };
/** A model a phone may start a chat with: the efforts it offers, in order, and the one it uses unless asked. */
export type PhoneModel = {
	id: string; name: string; efforts?: { id: string; label: string }[]; defaultEffort?: string;
	/** From protocol 2: an older model, listed behind "N older"; when it came out; its lab, for the logo; whether it has a fast tier. */
	legacy?: true; releaseDate?: string; organisationId?: string; fast?: true;
	/** From protocol 10: the model's other settings, as the window's settings menu lists them after its effort. */
	settings?: PhoneModelSetting[];
};
/**
 * One of a model's settings besides its effort: a choice among options (Speed, Context window) or on and off (Fast
 * mode, Thinking). Without a value set, the model runs at `default` (a select's first option when it names none).
 */
export type PhoneModelSetting =
	| { id: string; label: string; type: "select"; options: { id: string; label: string; description?: string }[]; default?: string }
	| { id: string; label: string; type: "boolean"; default?: boolean };
/** A model's settings by id, each only when it isn't the model's default. */
export type PhoneSettingValues = Record<string, string | boolean>;
/**
 * One agent a new chat can run on, from protocol 2: Phaseo (source "phaseo", with the computer's Phaseo account) or a
 * coding agent on the computer (source "local"). `error` says why its models couldn't be read; it then has none.
 */
export type PhoneAgent = { harness: string; name: string; accountId?: string; agentId?: string; source: "phaseo" | "local"; models: PhoneModel[]; error?: string };
/** The agent and model a new chat starts with, and the effort when it sets one. */
export type PhoneModelChoice = { harness?: string; accountId?: string; agentId?: string; model: string; reasoningEffort?: string; /** From protocol 10: its settings that aren't the model's default. */ settings?: PhoneSettingValues };
export type PhonePermissionMode = "supervised" | "accept-edits" | "full-access";
/** What a turn changed in the project, from its snapshots; lines are -1 when only binary files changed. */
export type PhoneTurnChanges = { files: number; additions: number; deletions: number };
export type PhoneMessage = {
	kind: "message"; id: string; role: "user" | "assistant" | "system" | "tool"; text: string; createdAt: string; completedAt?: string; delivery?: "steer" | "subagent"; notice?: string; attachments?: { name: string; kind: string }[]; /** The text was cut for the phone. */ truncated?: true;
	/** From protocol 3, on a person's message: the files the turn it started changed, once the computer has read them. */ changes?: PhoneTurnChanges;
};
export type PhoneActivity = { kind: "activity"; id: string; type: "tool" | "reasoning" | "plan" | "usage" | "compaction"; title: string; text: string; status?: "running" | "completed" | "failed"; summary?: string; steps?: { text: string; status: string }[]; truncated?: true };
export type PhoneEntry = PhoneMessage | PhoneActivity;
/** A project on the computer. A worktree names the project it came from, whose folder lists its chats. */
export type PhoneProject = { id: string; name: string; /** The checked-out branch, when the computer read it. */ branch?: string; worktreeOf?: string; pinned?: true; archived?: true; /** A git checkout. */ repository: boolean };
/**
 * Powers a paired phone has beyond threads, switched on per phone on the computer: `code` reads git status and diffs
 * (from protocol 4), files (from 5) and pull requests (from 6); `changes` commits, pushes, pulls, switches and creates
 * branches, starts worktrees, and creates, merges, reviews, comments on and closes pull requests (from 6); `terminal`
 * opens, watches, types in and closes a chat's terminals, runs its project's scripts, and lists and stops the servers
 * the chat started (from 7). Empty from a computer before 4.
 */
export type PhoneCapability = "code" | "changes" | "terminal";
export const phoneCapabilities: readonly PhoneCapability[] = ["code", "changes", "terminal"];
/** What a review compares: uncommitted work, the branch since it left its base, or what one turn of a chat changed. */
export type PhoneDiffScope = "uncommitted" | "branch" | "turn";
/**
 * Which diff: a chat's (in the chat's own folder, its worktree's when it has one) or a project's. A turn needs the chat
 * and names the person's message that started it, else the latest that has snapshots; the computer reads the
 * snapshots from that message, so the phone never sends tree ids.
 */
export type PhoneDiffTarget = { scope: PhoneDiffScope; projectId?: string; chatId?: string; messageId?: string; /** For branch: compare against this ref instead of the computer's guess. */ baseRef?: string };
export type PhoneGitFileStatus = "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflicted";
export type PhoneGitFile = { path: string; oldPath?: string; status: PhoneGitFileStatus; /** Some of it is staged. */ staged: boolean };
/**
 * One file of a diff. `patch` is its part of the unified diff, from `diff --git` on. It's left out for a binary file,
 * and when the frame had no room for it (read it with read_diff_file). Lines are -1 for a binary file.
 */
export type PhoneDiffFile = { path: string; oldPath?: string; status: "added" | "modified" | "deleted" | "renamed"; additions: number; deletions: number; binary?: true; patch?: string; /** read_diff_file cut the patch at diffFileBytes. */ truncated?: true };
/** Which folder a file request reads: a chat's (its worktree's when it has one) or a project's. */
export type PhoneFileTarget = { projectId?: string; chatId?: string };
/** A file or folder, by its path from the project's folder with forward slashes. */
export type PhoneFileEntry = { name: string; path: string; directory: boolean };
/**
 * A file as the phone can show it: text (cut at a line past phoneLimits.fileBytes, `truncated`), an image up to that
 * size, `too-large` for a larger image, or `unsupported` for anything else (binary files and PDFs).
 */
export type PhoneFilePreview =
	| { kind: "text"; text: string; size: number; truncated: boolean }
	| { kind: "image"; mimeType: string; dataUrl: string; size: number }
	| { kind: "too-large"; size: number }
	| { kind: "unsupported"; size: number };
/** What git_action does, as the window's Git menu does it; each runs the window's own Git command. */
export const gitActions = ["stage", "unstage", "commit", "push", "pull", "create-branch", "switch-branch"] as const;
export type PhoneGitAction = typeof gitActions[number];
/** The pull request of a checkout's branch, open or not, as git_status { pullRequest: true } reads it. */
export type PhoneBranchPullRequest = { repository: string; number: number; url: string; title: string; state: "open" | "closed" | "merged"; draft: boolean };
export type PhoneReviewState = "approved" | "changes-requested" | "required" | "none";
export type PhoneChecksState = "passing" | "pending" | "failed" | "none" | "unknown";
/** A pull request row, as the window's list has it. */
export type PhonePullRequest = { number: number; title: string; url: string; author: string; draft: boolean; head: string; base: string; updatedAt: string; review: PhoneReviewState; checks: PhoneChecksState };
export type PhoneMergeMethod = "merge" | "squash" | "rebase";
export const phoneMergeMethods: readonly PhoneMergeMethod[] = ["squash", "merge", "rebase"];
export type PhonePullRequestCheck = { name: string; status: "passing" | "pending" | "failed" | "skipped" | "neutral"; url?: string };
export type PhonePullRequestEvent = { id: string; kind: "comment" | "review" | "review-comment" | "commit"; author?: string; body: string; createdAt: string; reviewState?: string; path?: string; truncated?: true };
/**
 * A pull request slimmed for a phone: its description and each comment cut at phoneLimits.pullRequestTextChars
 * (`truncated`), the latest 100 events of its activity, and the merge methods the repository allows with the one the
 * computer would pick (`mergeMethod`). `headOid` goes back with pr_action, so an action on a branch that moved is refused.
 */
export type PhonePullRequestView = PhonePullRequest & {
	repository: string; state: "open" | "closed" | "merged"; body: string; bodyTruncated?: true; headOid: string; baseOid: string;
	additions: number; deletions: number; changedFiles: number; mergeable: "mergeable" | "conflicting" | "unknown";
	checkRuns: PhonePullRequestCheck[]; reviews: { author?: string; state: string; submittedAt: string }[]; reviewers: string[];
	events: PhonePullRequestEvent[]; eventsTruncated: boolean; mergeMethods: PhoneMergeMethod[]; mergeMethod?: PhoneMergeMethod;
	viewer: { canMerge: boolean; canUpdate: boolean };
};
/** What pr_action does: merge with a method, close or reopen, comment, or a review without line comments. */
export type PhonePullRequestAction =
	| { type: "merge"; method: PhoneMergeMethod }
	| { type: "close" | "reopen" }
	| { type: "comment"; body: string }
	| { type: "review"; event: "approve" | "request-changes" | "comment"; body: string };
/** A chat's terminal on the computer, from protocol 7. `scriptId` names the project script it was opened to run. */
export type PhoneTerminal = { id: string; title: string; chatId?: string; projectId?: string; scriptId?: string; status: "running" | "exited" | "interrupted"; exitCode?: number; createdAt: string };
/** A project script a terminal can be opened to run, as the window's Run menu lists it. */
export type PhoneScript = { id: string; name: string; command: string };
/** A local web server a chat's terminal or background command started, as the window's Running servers lists it. */
export type PhoneServer = { port: number; url: string; process?: string; startedBy: string };
export type AttentionKind = "approval" | "question" | "done" | "failed";
/**
 * From protocol 9: an Orbit, a long-running agent on the computer, as a phone lists it. Its chat (chatId) is a top-level
 * chat like any other, so the phone opens it as a thread. `color` is the picture's tint as a hex colour.
 */
export type PhoneOrbitPicture = { kind: "icon"; icon: string; color: string } | { kind: "emoji"; emoji: string; color: string };
/** Something an Orbit asked the person, open until answered, dismissed or snoozed. */
export type PhoneOrbitRequest = { id: string; kind: "decision" | "review" | "permission" | "fyi"; title: string; detail?: string; options?: string[]; recommended?: string; url?: string; createdAt: string };
/** needs-you: it has open requests; working: its chat is running; waiting: idle until something wakes it. */
export type PhoneOrbitStatus = "needs-you" | "working" | "waiting" | "paused";
export type PhoneOrbit = {
	id: string; name: string; picture: PhoneOrbitPicture; primary?: true; status: PhoneOrbitStatus; job: string; chatId: string;
	/** Plan items done of all (dropped ones left out), and the one in progress. */
	plan: { done: number; total: number; current?: string };
	/** Open requests, oldest first; snoozed ones are left out until they're due. */
	requests: PhoneOrbitRequest[];
	updatedAt: string;
};
/**
 * From protocol 11: an Orbit in full, as its screen shows it. `model` is its lead's; `watches` are what wakes it from
 * its MCP servers, in words; `webhook` is its address on Phaseo Connect, when it has one.
 */
export type PhoneOrbitDetail = PhoneOrbit & {
	instructions: string; notify: boolean; model: { harness: string; model: string; reasoningEffort?: string };
	projectId?: string; project?: string;
	memory: { id: string; text: string; createdAt: string }[];
	watches: { id: string; label: string; note?: string; problem?: string }[];
	webhook?: { url: string; lastAt?: string };
};
/** Picture colours an Orbit can have: their names, and the colour each is drawn in (PhoneOrbitPicture.color). */
export const orbitPictureColors = { blue: "#2f7cf6", violet: "#7c5cf2", pink: "#e2499a", red: "#e5484d", orange: "#f2762e", amber: "#c99700", green: "#2fa86b", teal: "#1a9e9e", slate: "#64748b" } as const;
export type OrbitPictureColor = keyof typeof orbitPictureColors;
/** A picture a phone gives an Orbit: an emoji or a Lucide icon's name, on one of orbitPictureColors. */
export type PhoneOrbitPictureInput = { kind: "icon"; icon: string; color: OrbitPictureColor } | { kind: "emoji"; emoji: string; color: OrbitPictureColor };
/**
 * What orbit_action does: answer, dismiss or snooze one request (requestId), or pause or resume the Orbit. From
 * protocol 11: remember (text) or forget (memoryId) a memory, unwatch (watchId), remove_webhook, make_primary, archive.
 */
export const orbitActions = ["answer", "dismiss", "snooze", "pause", "resume", "remember", "forget", "unwatch", "remove_webhook", "make_primary", "archive"] as const;
export type PhoneOrbitAction = typeof orbitActions[number];
/** What update_chat does, as the window's sidebar menu does it; each has its reverse, so a phone can undo. */
export const chatActions = ["settle", "unsettle", "wake", "mark-unread", "archive", "unarchive", "pin", "unpin", "rename", "snooze"] as const;
export type PhoneChatAction = typeof chatActions[number];
export const queueActions = ["remove", "edit", "up", "down", "steer"] as const;
export type PhoneQueueAction = typeof queueActions[number];

export type PhoneRequest =
	| { id: string; type: "hello"; deviceId: string; appVersion: string; /** The phone's phoneProtocolVersion; phones from before 2 leave it out. */ protocol?: number }
	| { id: string; type: "list_chats"; cursor?: string; limit?: number; /** From protocol 3: the archived chats instead. */ archived?: true }
	| { id: string; type: "read_chat"; chatId: string; before?: string; limit?: number }
	| { id: string; type: "send"; chatId: string; text: string; steer?: boolean }
	| { id: string; type: "answer_approval"; chatId: string; approvalId: string; decision: "accept" | "decline" }
	| { id: string; type: "answer_question"; chatId: string; questionId: string; answers: Record<string, string[]> }
	| { id: string; type: "stop"; chatId: string }
	| { id: string; type: "new_chat"; text: string; projectId?: string; mode: PhoneChatMode; /** One of list_models' ids; the computer's choice without it. */ model?: string; reasoningEffort?: string;
		/** From protocol 2: the agent (one of list_models' agents) the model belongs to; without it, the model is the default agent's. */ harness?: string; accountId?: string; agentId?: string;
		/** From protocol 6, with the changes capability: a new worktree from `base` (one of list_branches'), as the window's New worktree does. */ workspace?: { kind: "worktree"; base: string };
		/** From protocol 10, with model: the model's settings that aren't its default. */ settings?: PhoneSettingValues }
	| { id: string; type: "list_models"; projectId?: string; /** From protocol 2: some agents run only in Code (Grok). */ mode?: PhoneChatMode }
	| { id: string; type: "list_projects" }
	| { id: string; type: "subscribe"; chatIds: string[] }
	/** From protocol 3. `title` goes with rename, `until` (an ISO time) with snooze. */
	| { id: string; type: "update_chat"; chatId: string; action: PhoneChatAction; title?: string; until?: string }
	/** From protocol 3: a stopped chat's mode (Code or Plan; a Chat stays one), model (one of its own agent's) or effort; `defaultEffort` goes back to the model's own. */
	| { id: string; type: "set_chat"; chatId: string; mode?: PhoneChatMode; model?: string; reasoningEffort?: string; defaultEffort?: true; /** From protocol 10: all of the model's settings that aren't its default; {} puts them back. */ settings?: PhoneSettingValues }
	/** From protocol 3: a queued message removed, edited (`text`), moved, or sent into the running turn now. */
	| { id: string; type: "queue"; chatId: string; messageId: string; action: PhoneQueueAction; text?: string }
	/** From protocol 4, with the code capability: a project's branch and changed files, without their text. */
	| { id: string; type: "git_status"; projectId: string; /** From protocol 6: also the branch's pull request, which asks GitHub (cached for 30 s). */ pullRequest?: true }
	/** From protocol 4, with the code capability: a diff split by file (see PhoneDiffTarget). */
	| ({ id: string; type: "read_diff" } & PhoneDiffTarget)
	/** One file of the diff read_diff answered with `hash`; refused as rejected once the diff has changed. */
	| ({ id: string; type: "read_diff_file"; path: string; hash: string } & PhoneDiffTarget)
	/**
	 * From protocol 5, with the code capability: one folder's files and folders (`directory`, "" for the top), or a
	 * search across the project (`query`). Git-ignored files are left out, as in the window's file tree.
	 */
	| ({ id: string; type: "list_files"; directory?: string; query?: string } & PhoneFileTarget)
	/** From protocol 5, with the code capability: one file to preview, read-only. */
	| ({ id: string; type: "read_file"; path: string } & PhoneFileTarget)
	/** From protocol 6, with the code capability: a project's local and remote branches, newest first. */
	| { id: string; type: "list_branches"; projectId: string }
	/**
	 * From protocol 6, with the changes capability: the window's Git command. stage and unstage take `filename`; commit
	 * takes `message`, `all` (everything when nothing is staged) and `push`; the branch actions take `name`.
	 */
	| { id: string; type: "git_action"; projectId: string; action: PhoneGitAction; filename?: string; message?: string; all?: true; push?: true; name?: string }
	/** From protocol 6, with the changes capability: a commit message the computer's title model writes from the changes. */
	| { id: string; type: "commit_message"; projectId: string }
	/** From protocol 6, with the changes capability: a pull request for the branch, linked to `chatId` when given. */
	| { id: string; type: "create_pull_request"; projectId: string; chatId?: string }
	/** From protocol 6, with the code capability: the repository's open pull requests, a page at a time. */
	| { id: string; type: "list_pull_requests"; projectId: string; cursor?: string }
	| { id: string; type: "read_pull_request"; projectId: string; number: number }
	/** One page (from 1) of a pull request's changed files, at the head and base read_pull_request answered with. */
	| { id: string; type: "pull_request_files"; projectId: string; number: number; headOid: string; baseOid: string; page?: number }
	/** From protocol 6, with the changes capability; refused once the pull request's head is no longer `headOid`. */
	| { id: string; type: "pr_action"; projectId: string; number: number; headOid: string; action: PhonePullRequestAction }
	/** From protocol 7, with the terminal capability: the chat's terminals, and its project's scripts. */
	| { id: string; type: "list_terminals"; chatId: string }
	/** A new terminal in the chat's folder (its worktree's when it has one), running a project script when one is named. */
	| { id: string; type: "open_terminal"; chatId: string; scriptId?: string }
	/**
	 * Its recent output, then terminal_output events as it writes, until detach_terminal, the connection ends or the
	 * terminal capability goes. The phone wraps at its own width; it never resizes the window's terminal.
	 */
	| { id: string; type: "attach_terminal"; terminalId: string }
	| { id: string; type: "detach_terminal"; terminalId: string }
	/** Keys or a paste for a running terminal. Never held by Phaseo Connect: a command typed now must not run hours later. */
	| { id: string; type: "terminal_input"; terminalId: string; data: string }
	/** Stops the terminal's process, as the window's close does; terminal_updated follows when it exits. */
	| { id: string; type: "close_terminal"; terminalId: string }
	/** From protocol 7, with the terminal capability: the local servers the chat started, and Stop for one by its port. */
	| { id: string; type: "list_servers"; chatId: string }
	| { id: string; type: "stop_server"; chatId: string; port: number }
	/**
	 * From protocol 8, with the code and changes capabilities: a Code chat that debugs the phone app from its own source.
	 * The computer fetches the source at `build.commit` (minutes the first time), adds it as a project and starts the chat
	 * with `text`, the person's description. `diagnostics` is the phone's own recent slow operations, as plain lines it
	 * already stripped of anything personal. The model fields are new_chat's. Never held by Phaseo Connect.
	 */
	| { id: string; type: "triage"; text: string; build: PhoneBuild; diagnostics?: string; model?: string; reasoningEffort?: string; harness?: string; accountId?: string; agentId?: string }
	/** From protocol 8, with the changes capability: files the chat's issue draft on GitHub, or discards it. */
	/** From protocol 9: the computer's Orbits (not archived), primary first. */
	| { id: string; type: "list_orbits" }
	/** From protocol 9: answer (with answer), dismiss or snooze (until, an ISO time) a request, or pause or resume an Orbit. */
	| { id: string; type: "orbit_action"; orbitId: string; action: PhoneOrbitAction; requestId?: string; answer?: string; until?: string; /** remember */ text?: string; /** forget */ memoryId?: string; /** unwatch */ watchId?: string }
	/** From protocol 11: a new Orbit, its model chosen as new_chat's is (from list_models with mode code); job is optional. */
	| { id: string; type: "create_orbit"; name: string; picture?: PhoneOrbitPictureInput; projectId?: string; primary?: true; job?: string; model?: string; reasoningEffort?: string; harness?: string; accountId?: string; settings?: PhoneSettingValues }
	/** From protocol 11: one Orbit in full. */
	| { id: string; type: "read_orbit"; orbitId: string }
	/** From protocol 11: an Orbit's name, picture, job, standing instructions or alerts (notify) changed. */
	| { id: string; type: "update_orbit"; orbitId: string; name?: string; picture?: PhoneOrbitPictureInput; job?: string; instructions?: string; notify?: boolean }
	| { id: string; type: "issue_draft"; chatId: string; action: "file" | "discard"; /** The draft the person read; the computer refuses if the agent has replaced it since. */ draftedAt?: string };
export type PhoneFrame = PhoneRequest | { id?: string; type: "ping" } | { id?: string; type: "pong" };

export type PhoneResults = {
	/** protocol is the lower of the two sides' versions, so a phone from before 2 (which refuses a higher one) keeps working. */
	hello: { desktopName: string; appVersion: string; protocol: number; /** From protocol 2. */ capabilities?: PhoneCapability[] };
	list_chats: { chats: PhoneChat[]; cursor?: string };
	read_chat: { chat: PhoneChatDetail; entries: PhoneEntry[]; /** Messages before these; pass the first message's id (not an activity's) as `before` to read them. */ earlier: number };
	send: { chatId: string };
	answer_approval: { chatId: string };
	answer_question: { chatId: string };
	stop: { chatId: string };
	new_chat: { chat: PhoneChat };
	/** The models of the agent a new chat (in that project) would use, and the model and effort it would start with. */
	/**
	 * `models` are the selected agent's (all a computer from before protocol 2 sends). From 2, `agents` lists every agent
	 * the chat could run on, `selected` names its agent, `favourites` are the window's (`harness:model` keys), and
	 * `permissionMode` is what the chat will run with: the project's default, else the latest chat's. A phone can't change it.
	 */
	list_models: { models: PhoneModel[]; selected: PhoneModelChoice; agents?: PhoneAgent[]; favourites?: string[]; permissionMode?: PhonePermissionMode };
	subscribe: { chatIds: string[] };
	/** Every project, worktrees and archived ones included, so the phone can fold and hide them as the window does. */
	list_projects: { projects: PhoneProject[] };
	/** The chat as it is now, so the phone shows it at once and can offer the reverse action. */
	update_chat: { chat: PhoneChat };
	set_chat: { chat: PhoneChatDetail };
	queue: { chatId: string };
	/** `repository` false: the folder isn't a git checkout, and the rest is empty. */
	/** From protocol 6, `pullRequest` when asked: the branch's (null: none, or no GitHub remote). */
	git_status: { repository: boolean; branch: string; upstream?: { name: string; ahead: number; behind: number }; hasRemote: boolean; files: PhoneGitFile[]; pullRequest?: PhoneBranchPullRequest | null };
	/**
	 * `hash` names this diff for read_diff_file. `truncated`: the computer stopped reading a very large diff, so files
	 * are missing. headRef and baseRef say what a branch review compared.
	 */
	read_diff: { repository: boolean; files: PhoneDiffFile[]; hash: string; truncated: boolean; headRef?: string; baseRef?: string };
	read_diff_file: { file: PhoneDiffFile };
	/** `truncated`: more matched, or the folder holds more, than the computer sends. */
	list_files: { entries: PhoneFileEntry[]; truncated: boolean };
	read_file: PhoneFilePreview;
	list_branches: { current: string; local: string[]; remote: string[] };
	/** The project's git status after the action. */
	git_action: PhoneResults["git_status"];
	commit_message: { message: string };
	/** `status` opened_existing: the branch already had one, which is now linked. */
	create_pull_request: { repository: string; number: number; url: string; status: "created" | "opened_existing" };
	list_pull_requests: { repository: string; pullRequests: PhonePullRequest[]; cursor?: string; limitReached: boolean };
	read_pull_request: PhonePullRequestView;
	/** Files as read_diff has them; a patch GitHub didn't send, or that didn't fit, is left out with `truncated`. */
	pull_request_files: { files: PhoneDiffFile[]; total: number; hasNext: boolean };
	/** The pull request after the action. */
	pr_action: PhonePullRequestView;
	/** Running terminals first, then finished ones, oldest first within each. */
	list_terminals: { terminals: PhoneTerminal[]; scripts: PhoneScript[] };
	open_terminal: { terminal: PhoneTerminal };
	/** The latest phoneLimits.terminalReplayBytes of output; `truncated` when the terminal had written more. */
	attach_terminal: { terminal: PhoneTerminal; output: string; truncated: boolean };
	detach_terminal: { terminalId: string };
	terminal_input: { terminalId: string };
	close_terminal: { terminalId: string };
	list_servers: { servers: PhoneServer[] };
	/** The chat's servers after the one asked for stopped. */
	stop_server: { servers: PhoneServer[] };
	/** The new chat; `exact` false when the build's commit couldn't be fetched and the source is main at `commit`. */
	triage: { chat: PhoneChat; commit: string; exact: boolean };
	/** The chat after the draft was filed or discarded. */
	issue_draft: { chat: PhoneChatDetail };
	list_orbits: { orbits: PhoneOrbit[] };
	/** The Orbit after the action. */
	orbit_action: { orbit: PhoneOrbit };
	create_orbit: { orbit: PhoneOrbit };
	read_orbit: { orbit: PhoneOrbitDetail };
	update_orbit: { orbit: PhoneOrbitDetail };
};
/** forbidden (from protocol 4): the phone lacks the capability; the person allows it on the computer. */
export type PhoneErrorCode = "invalid_frame" | "too_large" | "rate_limited" | "unauthorized" | "not_found" | "rejected" | "forbidden" | "internal";
export type PhoneResponse<T extends PhoneRequest["type"] = PhoneRequest["type"]> =
	| { id: string; type: T; ok: true; result: PhoneResults[T] }
	| { id: string; type: T; ok: false; error: { code: PhoneErrorCode; message: string } };
export type DesktopEvent =
	| { type: "chat_updated"; chat: PhoneChat | PhoneChatDetail }
	| { type: "entries"; chatId: string; entries: PhoneEntry[] }
	| { type: "attention"; chatId: string; kind: AttentionKind; summary: string }
	/** The project list changed. Sent only to a phone that has asked list_projects, so older phones never get it. */
	| { type: "projects_changed"; projects: PhoneProject[] }
	/** From protocol 4: the person changed this phone's capabilities on the computer; they apply at once. */
	| { type: "access"; capabilities: PhoneCapability[] }
	/**
	 * From protocol 7: what an attached terminal wrote, at most every phoneLimits.entriesBatchMs and within
	 * phoneLimits.terminalFrameBytes. `skipped`: it wrote more than that in one batch, and the older part isn't sent.
	 */
	| { type: "terminal_output"; terminalId: string; data: string; skipped?: true }
	/** An attached terminal exited or was renamed. */
	| { type: "terminal_updated"; terminal: PhoneTerminal }
	/** From protocol 9: the Orbits changed. Sent only to a phone that has asked list_orbits. */
	| { type: "orbits_changed"; orbits: PhoneOrbit[] }
	| { id?: string; type: "ping" } | { id?: string; type: "pong" };
export type DesktopFrame = PhoneResponse | DesktopEvent;

export class PhoneProtocolError extends Error {
	constructor(readonly code: PhoneErrorCode, message: string, readonly id?: string, readonly type?: string) { super(message); this.name = "PhoneProtocolError"; }
}

const requestTypes = new Set(["hello", "list_chats", "read_chat", "send", "answer_approval", "answer_question", "stop", "new_chat", "list_models", "subscribe", "list_projects", "update_chat", "set_chat", "queue", "git_status", "read_diff", "read_diff_file", "list_files", "read_file", "list_branches", "git_action", "commit_message", "create_pull_request", "list_pull_requests", "read_pull_request", "pull_request_files", "pr_action", "list_terminals", "open_terminal", "attach_terminal", "detach_terminal", "terminal_input", "close_terminal", "list_servers", "stop_server", "triage", "issue_draft", "list_orbits", "orbit_action", "create_orbit", "read_orbit", "update_orbit"]);
/** A branch name as git takes one on the command line: no leading dash, spaces, control characters or ref syntax. */
const refName = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 250 && !value.startsWith("-") && !/[\u0000-\u0020\u007f~^:?*[\\]|\.\.|@\{/.test(value);
const pullNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 2147483647;
const commitId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/i.test(value);
/** A path in a project as a phone names it: forward slashes, not absolute, no `.` or `..` segments ("" is the top). */
const projectPath = (value: unknown, top = false): value is string => typeof value === "string" && value.length <= 4096 && !/[\u0000-\u001f\\]/.test(value)
	&& (value === "" ? top : !/^[a-zA-Z]:/.test(value) && value.split("/").every(segment => segment !== "" && segment !== "." && segment !== ".."));
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const orbitPicture = (value: unknown) => plain(value) && typeof value.color === "string" && Object.hasOwn(orbitPictureColors, value.color)
	&& (value.kind === "emoji" ? typeof value.emoji === "string" && value.emoji.length >= 1 && value.emoji.length <= 16 && Object.keys(value).length === 3
		: value.kind === "icon" && typeof value.icon === "string" && /^[a-z0-9-]{1,60}$/.test(value.icon) && Object.keys(value).length === 3);
const validId = (value: unknown, max = 200): value is string => typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);
/** A model's settings as a phone sends them: up to 16, each a short id set to a short string or true/false. */
const settingValues = (value: unknown): value is PhoneSettingValues => plain(value) && Object.keys(value).length <= 16
	&& Object.entries(value).every(([key, setting]) => validId(key, 100) && (typeof setting === "boolean" || validId(setting, 100)));

/** The JSON a frame carries, refused when larger than phoneLimits.frameBytes or not an object with a type. */
export function readFrameObject(text: string): Record<string, unknown> {
	// Each UTF-16 unit is at most 3 UTF-8 bytes, so only long text needs measuring.
	if (text.length * 3 > phoneLimits.frameBytes && utf8Length(text) > phoneLimits.frameBytes) throw new PhoneProtocolError("too_large", "Frames are limited to 1 MiB.");
	let value: unknown;
	try { value = JSON.parse(text); } catch { throw new PhoneProtocolError("invalid_frame", "Frames must be JSON."); }
	if (!plain(value) || typeof value.type !== "string") throw new PhoneProtocolError("invalid_frame", "Frames must be objects with a type.");
	return value;
}

/** A frame from a phone, checked field by field; anything unexpected is refused with the request's id where it had one. */
export function parsePhoneFrame(text: string): PhoneFrame {
	const frame = readFrameObject(text), type = frame.type as string;
	const id = validId(frame.id, 64) ? frame.id : undefined;
	if (type === "ping" || type === "pong") return { type, ...id ? { id } : {} };
	const fail = (message: string): never => { throw new PhoneProtocolError("invalid_frame", message, id, type); };
	if (!requestTypes.has(type)) fail("Unknown frame type.");
	if (!id) fail("Requests need an id of up to 64 characters.");
	const request = id as string;
	const chatId = () => validId(frame.chatId) ? frame.chatId : fail("chatId is required.");
	const limit = () => {
		if (frame.limit === undefined) return {};
		if (!Number.isSafeInteger(frame.limit) || (frame.limit as number) < 1 || (frame.limit as number) > phoneLimits.pageSize) fail(`limit must be a whole number from 1 to ${phoneLimits.pageSize}.`);
		return { limit: frame.limit as number };
	};
	const projectId = () => {
		if (frame.projectId === undefined) return {};
		if (!validId(frame.projectId)) fail("Invalid projectId.");
		return { projectId: frame.projectId as string };
	};
	const optional = (key: string, max = 200) => {
		if (frame[key] === undefined) return undefined;
		if (!validId(frame[key], max)) fail(`Invalid ${key}.`);
		return frame[key] as string;
	};
	const text_ = (key: string) => {
		const value = frame[key];
		if (typeof value !== "string" || !value.trim()) fail(`${key} is required.`);
		if ((value as string).length > phoneLimits.textChars) fail(`${key} is limited to ${phoneLimits.textChars} characters.`);
		return value as string;
	};
	switch (type) {
		case "hello": {
			if (!validId(frame.deviceId)) fail("deviceId is required.");
			if (typeof frame.appVersion !== "string" || frame.appVersion.length > 64) fail("appVersion is required.");
			if (frame.protocol !== undefined && (!Number.isSafeInteger(frame.protocol) || (frame.protocol as number) < 1)) fail("protocol must be a whole number.");
			return { id: request, type, deviceId: frame.deviceId as string, appVersion: frame.appVersion as string, ...frame.protocol !== undefined ? { protocol: frame.protocol as number } : {} };
		}
		case "list_chats": {
			if (frame.cursor !== undefined && !validId(frame.cursor, 400)) fail("Invalid cursor.");
			if (frame.archived !== undefined && typeof frame.archived !== "boolean") fail("archived must be true or false.");
			return { id: request, type, ...frame.cursor !== undefined ? { cursor: frame.cursor as string } : {}, ...limit(), ...frame.archived ? { archived: true as const } : {} };
		}
		case "read_chat": {
			if (frame.before !== undefined && !validId(frame.before)) fail("Invalid before.");
			return { id: request, type, chatId: chatId(), ...frame.before !== undefined ? { before: frame.before as string } : {}, ...limit() };
		}
		case "send": {
			if (frame.steer !== undefined && typeof frame.steer !== "boolean") fail("steer must be true or false.");
			return { id: request, type, chatId: chatId(), text: text_("text"), ...frame.steer ? { steer: true } : {} };
		}
		case "answer_approval": {
			if (!validId(frame.approvalId)) fail("approvalId is required.");
			// Lasting choices (always, never) change permissions, which the phone can't do.
			if (frame.decision !== "accept" && frame.decision !== "decline") fail("decision must be accept or decline.");
			return { id: request, type, chatId: chatId(), approvalId: frame.approvalId as string, decision: frame.decision as "accept" | "decline" };
		}
		case "answer_question": {
			if (!validId(frame.questionId)) fail("questionId is required.");
			const answers = frame.answers;
			if (!plain(answers) || Object.keys(answers).length > 50) fail("answers must map each question id to its answers.");
			for (const [key, value] of Object.entries(answers as Record<string, unknown>)) {
				if (!validId(key) || !Array.isArray(value) || value.length > 50 || value.some(item => typeof item !== "string" || item.length > 10_000)) fail("answers must map each question id to its answers.");
			}
			return { id: request, type, chatId: chatId(), questionId: frame.questionId as string, answers: answers as Record<string, string[]> };
		}
		case "stop": return { id: request, type, chatId: chatId() };
		case "new_chat": {
			if (frame.mode !== "chat" && frame.mode !== "code" && frame.mode !== "plan") fail("mode must be chat, code or plan.");
			if (frame.model !== undefined && !validId(frame.model)) fail("Invalid model.");
			if (frame.reasoningEffort !== undefined && !validId(frame.reasoningEffort, 100)) fail("Invalid reasoningEffort.");
			const agent = optional("harness", 40), accountId = optional("accountId"), agentId = optional("agentId");
			if ((accountId || agentId) && !agent) fail("accountId and agentId need a harness.");
			if (agent && frame.model === undefined) fail("A harness needs its model.");
			const workspace = frame.workspace;
			if (workspace !== undefined && (!plain(workspace) || workspace.kind !== "worktree" || !refName(workspace.base) || Object.keys(workspace).length !== 2)) fail("workspace must be a worktree with a base branch.");
			if (workspace !== undefined && frame.projectId === undefined) fail("A worktree needs its projectId.");
			if (frame.settings !== undefined && !settingValues(frame.settings)) fail("settings must map up to 16 setting ids to their values.");
			if (frame.settings !== undefined && frame.model === undefined) fail("settings need their model.");
			return {
				id: request, type, text: text_("text"), mode: frame.mode as PhoneChatMode, ...projectId(),
				...frame.model !== undefined ? { model: frame.model as string } : {}, ...frame.reasoningEffort !== undefined ? { reasoningEffort: frame.reasoningEffort as string } : {},
				...agent ? { harness: agent } : {}, ...accountId ? { accountId } : {}, ...agentId ? { agentId } : {},
				...workspace !== undefined ? { workspace: { kind: "worktree" as const, base: (workspace as { base: string }).base } } : {},
				...frame.settings !== undefined ? { settings: { ...frame.settings as PhoneSettingValues } } : {},
			};
		}
		case "list_models": {
			if (frame.mode !== undefined && frame.mode !== "chat" && frame.mode !== "code" && frame.mode !== "plan") fail("mode must be chat, code or plan.");
			return { id: request, type, ...projectId(), ...frame.mode !== undefined ? { mode: frame.mode as PhoneChatMode } : {} };
		}
		case "list_projects": return { id: request, type };
		case "update_chat": {
			const action = frame.action as PhoneChatAction;
			if (!chatActions.includes(action)) fail(`action must be one of ${chatActions.join(", ")}.`);
			if (action === "rename") {
				if (typeof frame.title !== "string" || !frame.title.trim() || frame.title.length > 200 || /[\u0000-\u001f]/.test(frame.title)) fail("rename needs a title of up to 200 characters.");
			} else if (frame.title !== undefined) fail("Only rename takes a title.");
			if (action === "snooze") {
				if (typeof frame.until !== "string" || frame.until.length > 40 || Number.isNaN(Date.parse(frame.until))) fail("snooze needs until, an ISO time.");
			} else if (frame.until !== undefined) fail("Only snooze takes until.");
			return { id: request, type, chatId: chatId(), action, ...action === "rename" ? { title: (frame.title as string).trim() } : {}, ...action === "snooze" ? { until: frame.until as string } : {} };
		}
		case "set_chat": {
			if (frame.mode !== undefined && frame.mode !== "chat" && frame.mode !== "code" && frame.mode !== "plan") fail("mode must be chat, code or plan.");
			const model = optional("model"), reasoningEffort = optional("reasoningEffort", 100);
			if (frame.defaultEffort !== undefined && frame.defaultEffort !== true) fail("defaultEffort must be true.");
			const defaultEffort = frame.defaultEffort === true;
			if (defaultEffort && reasoningEffort) fail("Send reasoningEffort or defaultEffort, not both.");
			if (frame.settings !== undefined && !settingValues(frame.settings)) fail("settings must map up to 16 setting ids to their values.");
			const settings = frame.settings as PhoneSettingValues | undefined;
			if (frame.mode === undefined && !model && !reasoningEffort && !defaultEffort && !settings) fail("set_chat needs a mode, model, reasoningEffort or settings.");
			return { id: request, type, chatId: chatId(), ...frame.mode !== undefined ? { mode: frame.mode as PhoneChatMode } : {}, ...model ? { model } : {}, ...reasoningEffort ? { reasoningEffort } : {}, ...defaultEffort ? { defaultEffort: true as const } : {}, ...settings ? { settings: { ...settings } } : {} };
		}
		case "queue": {
			const action = frame.action as PhoneQueueAction;
			if (!queueActions.includes(action)) fail(`action must be one of ${queueActions.join(", ")}.`);
			if (!validId(frame.messageId)) fail("messageId is required.");
			if (action === "edit") return { id: request, type, chatId: chatId(), messageId: frame.messageId as string, action, text: text_("text") };
			if (frame.text !== undefined) fail("Only edit takes text.");
			return { id: request, type, chatId: chatId(), messageId: frame.messageId as string, action };
		}
		case "git_status": {
			if (!validId(frame.projectId)) fail("projectId is required.");
			if (frame.pullRequest !== undefined && frame.pullRequest !== true) fail("pullRequest must be true.");
			return { id: request, type, projectId: frame.projectId as string, ...frame.pullRequest ? { pullRequest: true as const } : {} };
		}
		case "list_branches": case "commit_message": {
			if (!validId(frame.projectId)) fail("projectId is required.");
			return { id: request, type, projectId: frame.projectId as string };
		}
		case "git_action": {
			if (!validId(frame.projectId)) fail("projectId is required.");
			const action = frame.action as PhoneGitAction, projectId = frame.projectId as string;
			if (!gitActions.includes(action)) fail(`action must be one of ${gitActions.join(", ")}.`);
			const takes: Record<PhoneGitAction, string[]> = { stage: ["filename"], unstage: ["filename"], commit: ["message", "all", "push"], push: [], pull: [], "create-branch": ["name"], "switch-branch": ["name"] };
			for (const key of ["filename", "message", "all", "push", "name"]) if (frame[key] !== undefined && !takes[action].includes(key)) fail(`${action} doesn't take ${key}.`);
			if (action === "stage" || action === "unstage") {
				if (!projectPath(frame.filename)) fail("filename must be a file inside the project, such as src/app.ts.");
				return { id: request, type, projectId, action, filename: frame.filename as string };
			}
			if (action === "commit") {
				if (typeof frame.message !== "string" || !frame.message.trim() || frame.message.length > 10_000 || frame.message.includes("\0")) fail("commit needs a message of up to 10,000 characters.");
				if ((frame.all !== undefined && frame.all !== true) || (frame.push !== undefined && frame.push !== true)) fail("all and push must be true.");
				return { id: request, type, projectId, action, message: frame.message as string, ...frame.all ? { all: true as const } : {}, ...frame.push ? { push: true as const } : {} };
			}
			if (action === "create-branch" || action === "switch-branch") {
				if (!refName(frame.name)) fail("name must be a branch name, such as fix/login.");
				return { id: request, type, projectId, action, name: frame.name as string };
			}
			return { id: request, type, projectId, action };
		}
		case "create_pull_request": {
			if (!validId(frame.projectId)) fail("projectId is required.");
			const chat = optional("chatId");
			return { id: request, type, projectId: frame.projectId as string, ...chat ? { chatId: chat } : {} };
		}
		case "list_pull_requests": {
			if (!validId(frame.projectId)) fail("projectId is required.");
			if (frame.cursor !== undefined && !validId(frame.cursor, 400)) fail("Invalid cursor.");
			return { id: request, type, projectId: frame.projectId as string, ...frame.cursor !== undefined ? { cursor: frame.cursor as string } : {} };
		}
		case "read_pull_request": case "pull_request_files": case "pr_action": {
			if (!validId(frame.projectId)) fail("projectId is required.");
			if (!pullNumber(frame.number)) fail("number must be a pull request number.");
			const base = { id: request, projectId: frame.projectId as string, number: frame.number as number };
			if (type === "read_pull_request") return { ...base, type };
			if (!commitId(frame.headOid)) fail("headOid must be a commit id.");
			if (type === "pull_request_files") {
				if (!commitId(frame.baseOid)) fail("baseOid must be a commit id.");
				if (frame.page !== undefined && (!Number.isSafeInteger(frame.page) || (frame.page as number) < 1 || (frame.page as number) > 30)) fail("page must be a whole number from 1 to 30.");
				return { ...base, type, headOid: frame.headOid as string, baseOid: frame.baseOid as string, ...frame.page !== undefined ? { page: frame.page as number } : {} };
			}
			if (!plain(frame.action)) fail("action is required.");
			const act = frame.action as Record<string, unknown>;
			const words = (value: unknown, what: string, required: boolean) => {
				if (typeof value !== "string" || value.length > 65_536 || value.includes("\0") || (required && !value.trim())) fail(`${what} needs text of up to 65,536 characters.`);
				return value as string;
			};
			let action: PhonePullRequestAction;
			switch (act.type) {
				case "merge":
					if (!phoneMergeMethods.includes(act.method as PhoneMergeMethod)) fail("merge needs a method: squash, merge or rebase.");
					action = { type: "merge", method: act.method as PhoneMergeMethod }; break;
				case "close": case "reopen": action = { type: act.type }; break;
				case "comment": action = { type: "comment", body: words(act.body, "A comment", true) }; break;
				case "review":
					if (act.event !== "approve" && act.event !== "request-changes" && act.event !== "comment") fail("review needs an event: approve, request-changes or comment.");
					// GitHub needs words for anything but an approval.
					action = { type: "review", event: act.event as "approve" | "request-changes" | "comment", body: words(act.body ?? "", "A review", act.event !== "approve") }; break;
				default: return fail("action must be merge, close, reopen, comment or review.");
			}
			return { ...base, type, headOid: frame.headOid as string, action };
		}
		case "read_diff": case "read_diff_file": {
			if (frame.scope !== "uncommitted" && frame.scope !== "branch" && frame.scope !== "turn") fail("scope must be uncommitted, branch or turn.");
			const scope = frame.scope as PhoneDiffScope, chat = optional("chatId"), messageId = optional("messageId"), baseRef = optional("baseRef", 250);
			const target = projectId();
			if (!chat && !target.projectId) fail("A diff needs a chatId or a projectId.");
			if (chat && target.projectId) fail("Name a chatId or a projectId, not both.");
			if (scope === "turn" && !chat) fail("A turn's diff needs its chatId.");
			if (messageId && scope !== "turn") fail("Only a turn takes messageId.");
			if (baseRef && scope !== "branch") fail("Only branch takes baseRef.");
			const fields = { scope, ...target, ...chat ? { chatId: chat } : {}, ...messageId ? { messageId } : {}, ...baseRef ? { baseRef } : {} };
			if (type === "read_diff") return { id: request, type, ...fields };
			if (typeof frame.path !== "string" || !frame.path || frame.path.length > 4096 || /[\u0000-\u001f]/.test(frame.path)) fail("path is required.");
			if (typeof frame.hash !== "string" || !/^[a-f0-9]{64}$/.test(frame.hash)) fail("hash is required.");
			return { id: request, type, ...fields, path: frame.path as string, hash: frame.hash as string };
		}
		case "list_files": case "read_file": {
			const chat = optional("chatId"), target = projectId();
			if (!chat && !target.projectId) fail("Name a chatId or a projectId.");
			if (chat && target.projectId) fail("Name a chatId or a projectId, not both.");
			const fields = { ...target, ...chat ? { chatId: chat } : {} };
			if (type === "read_file") {
				if (!projectPath(frame.path)) fail("path must be a file inside the project, such as src/app.ts.");
				return { id: request, type, ...fields, path: frame.path as string };
			}
			if ((frame.directory === undefined) === (frame.query === undefined)) fail("Name a directory or a query, not both.");
			if (frame.directory !== undefined) {
				if (!projectPath(frame.directory, true)) fail("directory must be a folder inside the project, such as src (\"\" for the top).");
				return { id: request, type, ...fields, directory: frame.directory as string };
			}
			if (typeof frame.query !== "string" || !frame.query.trim() || frame.query.length > 500 || /[\u0000-\u001f]/.test(frame.query)) fail("query must be up to 500 characters.");
			return { id: request, type, ...fields, query: frame.query as string };
		}
		case "list_terminals": case "list_servers": return { id: request, type, chatId: chatId() };
		case "open_terminal": {
			const scriptId = optional("scriptId");
			return { id: request, type, chatId: chatId(), ...scriptId ? { scriptId } : {} };
		}
		case "attach_terminal": case "detach_terminal": case "close_terminal": case "terminal_input": {
			if (!validId(frame.terminalId)) fail("terminalId is required.");
			const terminalId = frame.terminalId as string;
			if (type !== "terminal_input") return { id: request, type, terminalId };
			// Control characters are what a key bar sends (Esc, Ctrl+C), so only the length is checked.
			if (typeof frame.data !== "string" || !frame.data || frame.data.length > phoneLimits.terminalInputChars) fail(`data must be 1 to ${phoneLimits.terminalInputChars} characters.`);
			return { id: request, type, terminalId, data: frame.data as string };
		}
		case "stop_server": {
			if (!Number.isSafeInteger(frame.port) || (frame.port as number) < 1 || (frame.port as number) > 65535) fail("port must be from 1 to 65535.");
			return { id: request, type, chatId: chatId(), port: frame.port as number };
		}
		case "triage": {
			if (!plain(frame.build)) fail("build is required.");
			const build = frame.build as Record<string, unknown>;
			const field = (key: string, max = 100) => {
				if (build[key] === undefined) return {};
				if (!validId(build[key], max)) fail(`Invalid build.${key}.`);
				return { [key]: build[key] as string };
			};
			if (!validId(build.version, 64)) fail("build.version is required.");
			if (!validId(build.platform, 40)) fail("build.platform is required.");
			if (build.commit !== undefined && !commitId(build.commit)) fail("build.commit must be a full commit id.");
			if (build.buildNumber !== undefined && (!Number.isSafeInteger(build.buildNumber) || (build.buildNumber as number) < 0)) fail("build.buildNumber must be a whole number.");
			if (build.dirty !== undefined && typeof build.dirty !== "boolean") fail("build.dirty must be true or false.");
			if (frame.diagnostics !== undefined && (typeof frame.diagnostics !== "string" || frame.diagnostics.length > phoneLimits.triageDiagnosticsChars)) fail(`diagnostics is limited to ${phoneLimits.triageDiagnosticsChars} characters.`);
			if (frame.model !== undefined && !validId(frame.model)) fail("Invalid model.");
			if (frame.reasoningEffort !== undefined && !validId(frame.reasoningEffort, 100)) fail("Invalid reasoningEffort.");
			const agent = optional("harness", 40), accountId = optional("accountId"), agentId = optional("agentId");
			if ((accountId || agentId) && !agent) fail("accountId and agentId need a harness.");
			if (agent && frame.model === undefined) fail("A harness needs its model.");
			return {
				id: request, type, text: text_("text"), ...typeof frame.diagnostics === "string" && frame.diagnostics.trim() ? { diagnostics: frame.diagnostics } : {},
				build: {
					version: build.version as string, platform: build.platform as string, ...build.commit !== undefined ? { commit: (build.commit as string).toLowerCase() } : {}, ...build.dirty ? { dirty: true as const } : {},
					...build.buildNumber !== undefined ? { buildNumber: build.buildNumber as number } : {}, ...field("builtAt", 40), ...field("osVersion"), ...field("device"), ...field("runtime"),
				},
				...frame.model !== undefined ? { model: frame.model as string } : {}, ...frame.reasoningEffort !== undefined ? { reasoningEffort: frame.reasoningEffort as string } : {},
				...agent ? { harness: agent } : {}, ...accountId ? { accountId } : {}, ...agentId ? { agentId } : {},
			};
		}
		case "issue_draft": {
			if (frame.action !== "file" && frame.action !== "discard") fail("action must be file or discard.");
			if (frame.draftedAt !== undefined && (typeof frame.draftedAt !== "string" || !frame.draftedAt || frame.draftedAt.length > 64)) fail("draftedAt must be a short string.");
			return { id: request, type, chatId: chatId(), action: frame.action as "file" | "discard", ...frame.draftedAt !== undefined ? { draftedAt: frame.draftedAt as string } : {} };
		}
		case "list_orbits": return { id: request, type };
		case "orbit_action": {
			if (!validId(frame.orbitId)) fail("orbitId is required.");
			if (!orbitActions.includes(frame.action as PhoneOrbitAction)) fail(`action must be one of ${orbitActions.join(", ")}.`);
			const action = frame.action as PhoneOrbitAction, requestId = optional("requestId");
			if (["answer", "dismiss", "snooze"].includes(action) && !requestId) fail(`${action} needs a requestId.`);
			if (action === "answer" && (typeof frame.answer !== "string" || !frame.answer.trim() || frame.answer.length > phoneLimits.orbitAnswerChars)) fail(`answer must be 1 to ${phoneLimits.orbitAnswerChars} characters.`);
			if (action === "snooze" && (typeof frame.until !== "string" || frame.until.length > 40 || Number.isNaN(Date.parse(frame.until)))) fail("until must be an ISO time.");
			if (action === "remember" && (typeof frame.text !== "string" || !frame.text.trim() || frame.text.length > phoneLimits.orbitMemoryChars)) fail(`text must be 1 to ${phoneLimits.orbitMemoryChars} characters.`);
			const memoryId = optional("memoryId", 100), watchId = optional("watchId", 100);
			if (action === "forget" && !memoryId) fail("forget needs a memoryId.");
			if (action === "unwatch" && !watchId) fail("unwatch needs a watchId.");
			return {
				id: request, type, orbitId: frame.orbitId as string, action, ...requestId ? { requestId } : {}, ...action === "answer" ? { answer: frame.answer as string } : {}, ...action === "snooze" ? { until: frame.until as string } : {},
				...action === "remember" ? { text: (frame.text as string).trim() } : {}, ...action === "forget" ? { memoryId } : {}, ...action === "unwatch" ? { watchId } : {},
			};
		}
		case "read_orbit": {
			if (!validId(frame.orbitId)) fail("orbitId is required.");
			return { id: request, type, orbitId: frame.orbitId as string };
		}
		case "create_orbit": case "update_orbit": {
			const words = (key: string, max: number, empty = false) => {
				const value = frame[key];
				if (value === undefined) return {};
				if (typeof value !== "string" || value.length > max || (!empty && !value.trim())) fail(`${key} must be ${empty ? "up to" : "1 to"} ${max} characters.`);
				return { [key]: (value as string).trim() };
			};
			const picture = frame.picture;
			if (picture !== undefined && !orbitPicture(picture)) fail("picture must be an emoji or an icon name on one of the Orbit colours.");
			const shown = picture !== undefined ? { picture: picture as PhoneOrbitPictureInput } : {};
			if (type === "update_orbit") {
				if (!validId(frame.orbitId)) fail("orbitId is required.");
				if (frame.notify !== undefined && typeof frame.notify !== "boolean") fail("notify must be true or false.");
				const change = { ...words("name", phoneLimits.orbitNameChars), ...shown, ...words("job", phoneLimits.orbitJobChars, true), ...words("instructions", phoneLimits.orbitInstructionsChars, true), ...frame.notify !== undefined ? { notify: frame.notify as boolean } : {} };
				if (!Object.keys(change).length) fail("update_orbit needs something to change.");
				return { id: request, type, orbitId: frame.orbitId as string, ...change };
			}
			if (typeof frame.name !== "string" || !frame.name.trim()) fail("name is required.");
			if (frame.primary !== undefined && frame.primary !== true) fail("primary must be true or left out.");
			if (frame.model !== undefined && !validId(frame.model)) fail("Invalid model.");
			if (frame.reasoningEffort !== undefined && !validId(frame.reasoningEffort, 100)) fail("Invalid reasoningEffort.");
			const agent = optional("harness", 40), accountId = optional("accountId");
			if (accountId && !agent) fail("accountId needs a harness.");
			if (agent && frame.model === undefined) fail("A harness needs its model.");
			if (frame.settings !== undefined && !settingValues(frame.settings)) fail("settings must map up to 16 setting ids to their values.");
			if (frame.settings !== undefined && frame.model === undefined) fail("settings need their model.");
			const job = words("job", phoneLimits.orbitJobChars, true) as { job?: string };
			return {
				id: request, type, name: (words("name", phoneLimits.orbitNameChars) as { name: string }).name, ...shown, ...projectId(), ...frame.primary ? { primary: true as const } : {}, ...job.job ? { job: job.job } : {},
				...frame.model !== undefined ? { model: frame.model as string } : {}, ...frame.reasoningEffort !== undefined ? { reasoningEffort: frame.reasoningEffort as string } : {},
				...agent ? { harness: agent } : {}, ...accountId ? { accountId } : {}, ...frame.settings !== undefined ? { settings: { ...frame.settings as PhoneSettingValues } } : {},
			};
		}
		case "subscribe": {
			const ids = frame.chatIds;
			if (!Array.isArray(ids) || ids.length > phoneLimits.subscriptions || ids.some(value => !validId(value))) fail(`chatIds must list up to ${phoneLimits.subscriptions} chat ids.`);
			return { id: request, type, chatIds: [...new Set(ids as string[])] };
		}
	}
	return fail("Unknown frame type.");
}

/** A frame from the desktop, for the phone: its shape is checked, and the desktop is trusted for the contents. */
export function parseDesktopFrame(text: string): DesktopFrame {
	const frame = readFrameObject(text);
	if (typeof frame.ok === "boolean") {
		if (!validId(frame.id, 64)) throw new PhoneProtocolError("invalid_frame", "Responses need the request's id.");
		if (frame.ok ? !plain(frame.result) : !plain(frame.error) || typeof frame.error.message !== "string") throw new PhoneProtocolError("invalid_frame", "Invalid response.");
		return frame as unknown as PhoneResponse;
	}
	switch (frame.type) {
		case "chat_updated": if (plain(frame.chat) && validId(frame.chat.id)) return frame as unknown as DesktopEvent; break;
		case "entries": if (validId(frame.chatId) && Array.isArray(frame.entries)) return frame as unknown as DesktopEvent; break;
		case "attention": if (validId(frame.chatId) && ["approval", "question", "done", "failed"].includes(frame.kind as string) && typeof frame.summary === "string") return frame as unknown as DesktopEvent; break;
		case "projects_changed": if (Array.isArray(frame.projects)) return frame as unknown as DesktopEvent; break;
		case "access": if (Array.isArray(frame.capabilities)) return { type: "access", capabilities: frame.capabilities.filter((value): value is PhoneCapability => phoneCapabilities.includes(value as PhoneCapability)) }; break;
		case "terminal_output": if (validId(frame.terminalId) && typeof frame.data === "string") return frame as unknown as DesktopEvent; break;
		case "terminal_updated": if (plain(frame.terminal) && validId(frame.terminal.id)) return frame as unknown as DesktopEvent; break;
		case "orbits_changed": if (Array.isArray(frame.orbits)) return frame as unknown as DesktopEvent; break;
		case "ping": case "pong": return { type: frame.type, ...validId(frame.id, 64) ? { id: frame.id as string } : {} };
	}
	throw new PhoneProtocolError("invalid_frame", "Unknown or invalid desktop frame.");
}

const effortWords: Record<string, string> = { none: "None", instant: "Instant", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra" };
/** The word both apps show for an effort id ("xhigh" is "Extra high"); other ids are capitalised. */
export const effortLabel = (id: string) => effortWords[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

export const okResponse = <T extends PhoneRequest["type"]>(request: { id: string; type: T }, result: PhoneResults[T]): PhoneResponse<T> => ({ id: request.id, type: request.type, ok: true, result });
export const errorResponse = (id: string, type: string, code: PhoneErrorCode, message: string) => ({ id, type, ok: false as const, error: { code, message } });

/**
 * A token bucket per device: `requestsPerSecond` a second on average, bursts up to the same. take() is false when the
 * device is over, so its request is answered with rate_limited rather than run.
 */
export class RequestRate {
	private tokens: number = phoneLimits.requestsPerSecond;
	private at: number;
	constructor(private readonly now: () => number = Date.now, private readonly perSecond: number = phoneLimits.requestsPerSecond) { this.at = now(); this.tokens = perSecond; }
	take() {
		const now = this.now();
		this.tokens = Math.min(this.perSecond, this.tokens + (now - this.at) / 1000 * this.perSecond); this.at = now;
		if (this.tokens < 1) return false;
		this.tokens -= 1; return true;
	}
}
