# Settings

Settings is a full page. The sidebar becomes its navigation, with a search box that filters pages by name and by what they contain.

## Version and updates

**Settings → General → About** shows the app version, with the commit it was built from when the build knew it, and **Copy** puts `Phaseo <version>` on the clipboard for a bug report. Its **Updates** row says what the last check found (or that nothing has been checked since Phaseo started) and has **Check for updates**. When an update has downloaded, a toast says so, **Restart to update** shows in the title bar beside the menu, and the About row offers it too.

## Code chats

**Settings → General → Pull requests** has **Open pull requests in Phaseo** (on by default: pull request links in chats open in the pull request pane, and Ctrl-click, ⌘-click or middle-click opens them on GitHub; off, they open like any other link) and **Default merge method** (Last selected, Merge, Squash and merge, or Rebase and merge; a project can choose its own in Project settings). **Settings → General → Panes → Default diff file state** starts the Diff and a pull request's Code tab with files expanded or collapsed.

**Settings → General → Worktrees** holds the worktree cleanup rules for the worktrees Phaseo makes: remove one when its pull request merged at its current commit, when it has no commits beyond the default branch, when no chat has used it for a day, after every chat in it has been settled or archived for a number of days (7 by default), or after it has been inactive for a number of days (30 by default). A worktree is always kept while it has any uncommitted change or untracked file, has commits that are on no remote (unless GitHub merged exactly that commit), has a running chat, a queued message, an open terminal or a Git action, has worktrees started from it, or is on a different branch from the one it was made with. **Clean up automatically** (off by default) applies the rules at startup and every six hours. **Clean up now** lists what the rules would remove and what they keep, with the reason for each, and removes nothing until you confirm; each worktree is checked again just before it goes. Under each worktree to remove it then shows its size on disk, with what dependencies (`node_modules`, virtual environments and the like) and build output (`dist`, `.next`, `target` and the like) take, and the dialog says how much removing them frees. Sizes are measured one worktree at a time after the list appears, so Remove does not wait for them; a count that stops early (very large checkouts, after 20 seconds or 400,000 entries) reads "at least". Removing a worktree deletes its checkout and ignored files; the branch and the chats stay. The last run's result is shown until the app quits.

**Settings → General → Code chats** sets when Code chats settle on their own (merged pull requests, keeping chats that have one, and days without activity) and **Show a Working section**, which folds working chats into a Working section above Snoozed (off by default, kept per window). Each project can change the auto-settle settings in its own **Project settings**.

## Experimental

**Settings → Experimental** holds features still being built, each off until you turn it on. **Allow Autopilot** adds an Autopilot switch to Code chats. **Thread groups** keeps related chats together in the sidebar, across projects, and lets agents read and change groups; see [Thread groups](chats-and-tools.md#thread-groups). While it is off, chats keep their groups but nothing shows them, and agents can neither see nor change them.

## Project settings

Each project has a page under **Projects** in the settings sidebar, also opened from a Code chat's menu, the chat header and the project menu. It holds the project's name and icon (a Lucide icon with a colour, an emoji or a monogram; an automatic monogram until you choose), its auto-settle settings (each follows General until changed), its actions (with when each runs on its own, a shortcut and a preview URL, and scripts to import from the checkout's project file, `t3.json`) and **Remove project**, which deletes the project entry and its chats but never files on disk. Worktrees use their project's page. Settings are stored with the project in the workspace database and checked by the app before they are saved.

## Usage and limits

**Usage & limits** reads each subscription's plan and limit windows when the page opens, and again on **Check again**. Each check starts the agent briefly; nothing is sent to a model.

**Usage access** comes first: Phaseo reads an agent's limits, and Claude Code and Codex session history for the Usage page, only after you allow it for that agent. Nobody is allowed until they answer, including people who used Phaseo before this setting existed. Usage & limits asks once for each agent with a login here (**Allow** or **Don't allow**); the chat **Usage** command and **Check status** on Accounts ask with **Allow**. **Settings → Usage sources → Usage access** has a switch per agent (Codex, Claude Code and Antigravity, the agents Phaseo reads usage for). Without access, a limit check starts nothing; **Check status** still checks sign-in, plan and email but skips the limit read; transcript folders are listed but not opened; and usage-limit recovery doesn't read reset times. Turning access off stops that agent's checks and history reads in progress and forgets its readings in every window; **Usage sources** then says "Usage access not allowed" for its logins, and turning it on again checks them at once. History already counted stays on the Usage page. Usage hubs don't use these switches: adding a hub, typed or found, is the permission to read what it reports.

- **Codex**: the 5-hour and weekly windows from the Codex app server (`account/rateLimits/read`), and the ChatGPT plan.
- **Claude Code**: the 5-hour and weekly windows, per-model weekly windows and extra usage, from the Agent SDK's usage call (the data behind Claude Code's `/usage`). Logins made with a long-lived token (`claude setup-token`), API keys and cloud providers have no plan limits to read; a normal `/login` sign-in does.
- **Antigravity** reads each signed-in Phaseo account's model-group limits and reset times using `agy usage --json` (1.5.22 or later). The sidebar shows the lowest remaining 5-hour and weekly windows.
- Choose **Usage** in a Codex, Claude Code or Antigravity chat's command menu to see that account's limits above the composer.

On Windows, Codex installed with npm is started from its bundled `codex.exe` rather than its `codex.js` launcher, which would otherwise open a console window for every check or run.

### Usage hubs

A usage hub is a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) server that holds many accounts. If another app on this computer is already set up with hubs, **Usage sources** lists each one it finds with **Add**, which copies that hub and reads its management key from that app's local secret store. Found hubs are never connected on their own, so nothing is read from them until you add them; hubs you added before stay connected. Otherwise add one with **Add hub**, its address and management key; Phaseo lists its accounts once to check the key before saving it. The key is kept in the device's secure credential storage, never in settings files.

For every Codex and Claude account on the hub that isn't disabled, Phaseo asks the hub to call the provider's own usage endpoint with that account's token (`POST /v0/management/api-call`): ChatGPT's `wham/usage` and Anthropic's `oauth/usage`. Accounts for other providers are counted but not read. Claude accounts that list their windows only in `limits[]` (a `session` window and per-model `weekly_scoped` windows, with `seven_day` empty) are read from there. Errors are specific: a rejected key, management access refused (turn on `allow-remote` for a hub on another computer), no management API, or a hub that can't be reached. CLIProxyAPI blocks an address for 30 minutes after five wrong keys.

## Code hosts

Settings ▸ Code hosts saves tokens for GitLab, Forgejo or Gitea, Bitbucket and Azure DevOps, shows whether glab, tea
and az are installed, and names self-hosted servers whose address doesn't say what they run. Saved tokens can't be
viewed again; save a new one to replace it or Remove to delete it. See [Other code hosts](pull-requests.md#other-code-hosts).

## Issue trackers

Settings ▸ Issue trackers connects Linear workspaces (a personal API key each; add one key per workspace) and Jira Cloud
sites (site, Atlassian email and API token) for the Issues page. Phaseo asks who the key signs in as before saving it,
keeps the key in the credential vault and lists only the workspace or site name in `issue-trackers.json`. GitHub issues
need nothing here: they come from each project's repository through GitHub CLI. See [Issues page](chats-and-tools.md#issues-page).

## Outside agents

Settings ▸ Outside agents turns on the local MCP server for agents you run yourself, sets its port, and makes and
revokes tokens. A new token is shown once, with a command that adds it to Claude Code. See
[Outside agents](orchestration-v2.md#outside-agents).

## Remote access

Settings ▸ Remote access lets the Phaseo phone app use this computer. It is off by default; with it off nothing listens and
Phaseo Connect is disconnected.

- **Addresses.** The phone server listens on port 47917, only on the addresses turned on: this Wi-Fi (off by default),
  the Tailscale IP and Tailscale HTTPS (both on). It never listens on every network. A 100.64.0.0/10 address counts as
  Tailscale only when its adapter is Tailscale's or `tailscale status` lists it, since other VPNs share that range.
  Set up HTTPS runs `tailscale serve --bg --https=443 http://127.0.0.1:47917`, so the server also listens on loopback
  while it serves; turning off phone access or the HTTPS address runs `tailscale serve --https=443 off`.
- **Pairing.** Pair a phone shows a QR code and the same `phaseo://pair` link. Its code works once, for ten minutes. A
  paired phone keeps its own X25519 key pair and gets a relay token for Phaseo Connect; `phone.json` keeps the phone's
  public key and only the token's hash, and the desktop's X25519 key stays in the credential vault. Remove revokes
  both and closes the phone's connections.
- **Encryption on direct addresses.** Wi-Fi and Tailscale IPs are plain `http`/`ws`, so `POST /pair` is sealed both
  ways with the QR code's key, and a `/v1/phone` session starts with a random challenge the phone answers sealed under
  the paired key (no token); every frame after that is sealed like Phaseo Connect's. Only the health check and the
  challenge are readable on the network.
- **What a phone can do.** Read and answer chats, approve or decline (never "always" or "never"), answer questions,
  stop, and start chats. Every action goes through the same commands as the window. A new chat uses the project's
  default model and permissions, else the latest chat's model; with neither it is refused.
- **Phaseo Connect.** $1 a month from Phaseo credits, charged for the days it's on, billed to the first Phaseo
  sign-in. The switch starts or stops the charge on phaseo.app first, then the desktop keeps one WebSocket to the relay,
  signed in with that sign-in's gateway key. Frames are end-to-end encrypted; changed entries go out at most every
  250 ms; attention, and a phone's sends and answers, are held by the relay for whoever is offline. Settings shows
  this month's days and charge so far, and the estimate to the month's end. An unpaid month shows **Payment due** with the
  amount: the relay closes Connect (4402) and the desktop stops reconnecting until Check again finds it paid. Only
  workspace owners and admins can switch it.

The frames and envelopes are in `packages/shared/phone-protocol`; the server is `src/main/phone`.

## Sleep

**Settings → Maintenance → Keep the computer awake while agents work** (on by default) stops the computer from sleeping while any chat is working or waiting on its own work, which includes scheduled tasks, Factory stages and delegated chats. It uses Electron's `prevent-app-suspension` power-save blocker, held once however many chats run and released a minute after the last one stops or the setting is turned off (so back-to-back runs don't let it sleep in between), and at once when Phaseo quits. The screen can still turn off, and closing a laptop lid still puts it to sleep. The on/off logic is `src/main/keepAwake.ts`.

## Notifications

**Settings → Notifications → Desktop alerts** sends a system notification when a chat needs you (Needs attention) or for every update, while Phaseo is in the background; **Show chat titles** names the chat in them. Under **In the app**, **In-app notices** (on by default) shows a toast while Phaseo has focus when a chat other than the open one finishes or needs you, with **Open**; several at once become one toast. **Unread count on the app icon** (on by default) counts chats with an unread reply or a request waiting on you on the dock (macOS), the launcher (Linux) or the taskbar button (Windows, as a small badge).

## Appearance

Choose System, Light or Dark, and a colour theme. Every theme has a light and a dark side. The built-ins are Phaseo, themes inspired by ChatGPT, Codex, Claude, Gemini, Grok, Mistral and Perplexity (approximations of their palettes, not official ones), and Graphite.

**New theme** starts from the current theme: pick a background and an accent for each side, and the app previews the result as you edit. Other colours are derived from those two. A theme can be exported as a `.phaseo-theme.json` file or copied as a one-line `phaseo-theme:` share code; **Import** takes either, as well as VS Code colour themes and theme files that set a canvas and accent colour.

## Keyboard shortcuts

**Settings → Keyboard shortcuts** lists every shortcut by area (General, Chats, Composer, Panes, Browser, Pull requests, View, and Project actions). Click a shortcut and press new keys to change it, then Save; Escape cancels and Backspace leaves it unassigned. Each shortcut can have a **When** condition built from `chatMode`, `codeMode`, `chatOpen`, `paneOpen`, `settingsOpen`, `textFocused`, `composerFocused` and `terminalFocused` with `&&`, `||`, `!` and brackets; it runs only while the condition holds. A warning marks keys used by another command. The row menu resets a changed shortcut to its default or removes it, and **Add keybinding** gives a command an extra shortcut. **Project actions** lists every project action (see Project settings) with its shortcut, if it has one; an action's shortcut is saved as `script.<project id>.<action id>.run` and works only while a chat in that project is open, so different projects' actions may share keys without a warning.

Changes are saved in `keybindings.json` in the app's settings folder (the file button opens it). It is a list of `{ "command", "key", "when" }` entries: a command listed there uses those keys instead of its defaults, and an empty key unassigns it. Edits made by hand apply straight away; if the file cannot be read, the defaults stay in use and the page says why. Menus and tooltips show the keys currently bound.

Among the defaults: `F6` and `Shift+F6` (also with `Ctrl`/`⌘`) move focus between the sidebar, the conversation, the message box and the right pane; `Ctrl+Shift+M` opens the model picker; `Ctrl+Shift+P` pins or unpins the open chat; `Ctrl+Shift+C` copies its ID (on a pull request it copies the pull request's link instead); `Ctrl+U` opens Usage; `Ctrl+Alt+A` opens Appearance to choose a theme; and `Ctrl+Alt+N` starts a chat without a project, in Chat. On macOS, `⌘` replaces `Ctrl`.

## Message box

**Settings → General → Message box → Send with** chooses Enter (Shift+Enter adds a line) or Ctrl+Enter / ⌘Enter (Enter adds a line). It is kept on this device. With Enter chosen, `Ctrl+Enter` (`⌘Enter`) while a turn runs sends into that turn instead of queueing. The message box's other keys (send into the running turn, edit the last queued message, send and start a new chat, send and go to the next chat, prompt history and stash) are under **Composer** in Keyboard shortcuts.

## Chat titles

**Settings → General → Chat titles** chooses how new chats are named: after their first message (the default), or written by a model. With a model, pick a Phaseo model under **Title model**; each new chat is named from its first message through your Phaseo account (a small request per chat), unless you rename it first. **Regenerate title** in a chat's menu writes a new title from the first message and the latest reply.

## Diagnostics

**Settings → Diagnostics**, under **Advanced** at the bottom of the settings sidebar (also in the command palette), is the diagnostics page for this app. Everything on it stays on this computer.

- **Live processes**: Phaseo's main process and everything below it: its windows, browser tabs and Electron helpers, agent CLIs, terminals (named after the terminal and its chat), Git and MCP servers. Each row shows CPU, memory, process ID, how long it has run and its command line; a chevron folds a process's children away. The stop button ends a process Phaseo started, after you confirm. Phaseo first checks again that the process ID still belongs to the same process (by its start time) and is still below Phaseo; if not, it says the process already exited. The main process and Electron's own processes cannot be stopped here.
- **Resource history**: CPU time, average and peak CPU and peak memory for each process over the last 5, 15 or 30 minutes or hour, with bars for the whole app and for each process. Processes are sampled only while this page is open (every 5 seconds on Windows, 3 elsewhere) or when it is refreshed. Samples are kept in memory only, for at most an hour, at most 1,800 samples and about 8 MB, and are forgotten when Phaseo quits. With the page closed nothing reads the process table.
- **Trace diagnostics** and the tables below it read the main process's trace file: counts of spans, failures, slow spans (a second or longer) and unreadable lines; the latest 20 failures; the 10 most common failures; the 10 slowest spans; the latest 20 warnings and errors (from spans and from the main process's console); and the 10 most frequent span names with their total, average and longest time.

Traces are written to `logs/traces.ndjson` in the app's data folder (**Open logs folder** opens it), one JSON line per span, in batches about once a second. At 10 MB the file is renamed to `traces.ndjson.1` (and that one to `.2`), so at most 30 MB is kept. Spans cover chat turns and their set-up, workspace commands, model catalogue fetches, credential reads (never their values), Git snapshots and diffs, GitHub CLI calls, MCP start-up, file search, chat titles and scheduled tasks; other requests from the window, and database writes, are recorded only when they take 50 ms or more or fail. Common token formats are hidden from messages before they are written.

## Welcome page

The Welcome page lists Claude Code, Codex and Antigravity, says whether each is installed and signed in, and offers the one next step: **Install**, **Sign in** or, for Phaseo's copy of Antigravity, **Update**. **Phaseo API** signs in to Phaseo. It replaces a new chat while no agent is signed in (so a first launch opens on it), and opens from the app menu (**Set up agents**) and **Settings → Accounts → Set up agents**. **Skip for now** hides it until Phaseo restarts.

- **Install** runs the vendor's own script: `irm https://claude.ai/install.ps1 | iex`, `https://chatgpt.com/codex/install.ps1` and `https://antigravity.google/cli/install.ps1` in Windows PowerShell (`curl … | bash` on macOS and Linux). Each installs for the current user only, so nothing asks for administrator rights. A CLI that is already installed is never reinstalled. The scripts' folders (`~\.local\bin`, `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`, `%LOCALAPPDATA%\agy\bin`) are added to Phaseo's PATH so a new CLI is found without restarting. Script output is never shown; a failure reports its exit code.
- **Sign in** uses the same sign-in as Settings → Accounts, in an account named for the agent (an existing one still waiting for its sign-in is used again). Codex and Claude Code count as signed in when their own login on this computer is.
- **Antigravity** runs the `agy` on PATH when it reports 1.5.1 or later (or no version). Otherwise it runs Phaseo's own copy in `<user data>/tools/antigravity`, which Install falls back to when Google's script fails: Phaseo reads Google's update manifest, accepts only a file on `https://storage.googleapis.com/antigravity-public/antigravity-cli/` for this computer, checks its SHA-512 and that it reports the expected version, and only then switches to it. Each release has its own folder, so a running chat's copy is never overwritten. **Update** appears when Phaseo's copy is older than 1.5.22 (needed for Usage & limits) or Google has a newer release, and when the `agy` on PATH is too old for Phaseo.
- When Antigravity stops before printing its sign-in link or answering a status check and no `node` is on PATH, the error says Antigravity needs Node.js. Phaseo's Antigravity profiles don't start a Node.js helper themselves, so Phaseo doesn't refuse to start without it.
