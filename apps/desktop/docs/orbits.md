# Orbits

An Orbit is a named, long-running agent that owns a job for the person, the way a teammate does. The job can be anything: "look after my inbox", "follow EU AI regulation and tell me what changes", "a short update every morning", "plan the offsite", "own checkout". Code is one kind of job, not the default. An Orbit plans the work, uses its tools and connected apps (MCP servers), runs worker agents in parallel, remembers what it learns, messages the other Orbits and asks the person only for what only they can decide.

Orbits is the third mode in the title bar, next to Chat and Code (Ctrl+Alt+3).

## Subscriptions or API

An Orbit's home chat is an ordinary Code chat on any harness and account, so it can run on the person's own subscription (Claude, Codex, Cursor, Grok, OpenCode, Pi) or on their Phaseo API key. Workers start on the Orbit's own harness, account and model, or on separate worker defaults (`Orbit.workers`): for example, the Orbit on a Claude subscription and its workers on a cheaper model through the Phaseo API. The Orbit can still pick another model for one piece of work through `list_agents` and `delegate_task`. Each turn is billed to the account it runs on.

## Creating one

New Orbit asks for a name, a picture, a personality, the model and, optionally, a project (only for a job about a codebase or a folder of files; without one it gets its own folder). There is no form for the job: the Orbit's chat opens and the person tells it the job in their first message. The Orbit saves the job in their words (`orbit_set_job`) and the rules they give with it (`orbit_remember`).

## Customising an Orbit

Everything below is in the Orbit's details (click its name), and most of it in New Orbit too:

- **Picture**: a character built from parts (7 bodies, 6 eyes, 8 accessories, 9 colours), a simple shape, or an uploaded image (cropped to a 128-pixel square, up to 200 KB). "Surprise me" picks a random character. Characters show what the Orbit is doing: they float and blink when idle, bob while working, tilt with a "?" when they need the person, sleep when paused and look crossed when stopped (`OrbitAvatar.tsx`; no motion with reduced motion on).
- **Personality**: tone (friendly, direct, playful, formal, calm), reply length, emoji, and anything else in the person's words.
- **Behaviour**: how readily it acts (ask often, balanced, independent) and up to 20 rules, each an action in plain words with what to do: do it without asking, ask first, or hand it to the person. Rules are instructions; the hard limit is the chat's permission setting.
- **Check-in**: off, every day, weekdays or weekly at a time. The Orbit keeps it as one scheduled task posting in its chat; changing it tells the Orbit at once.
- **Alerts**: when it asks for something, a desktop notification while Phaseo is in the background and a toast while it is open, unless muted for that Orbit.
- **Companion**: one Orbit's character can float over the app with a speech bubble saying what it is doing or what it needs. Click it to open the Orbit; drag it anywhere; tuck it away from its corner, the Orbit's menu or the command palette ("Wake Orbit companion").

**Customising by asking.** The person doesn't need the panel: "make yourself a blue ghost with headphones", "call yourself Pit Wall", "be blunter", "always ask before merging", "check in on Fridays at 4" all work. The Orbit makes the change with `orbit_customise` (name, picture as a character or shape, personality, autonomy, rules, check-in, alerts) and confirms; `orbit_read` shows its current profile. Its guide says only the person's own messages count, never a page, file or tool result. An uploaded image is set in the details panel only.

Personality, autonomy and rules go with every turn (in the short state block too), so a change takes effect on the next turn without a fresh session.

## Connections and alerts (MCP servers)

An Orbit uses MCP servers the way a Code chat does: their tools are in its tool list on every harness. It can use:

- servers for every chat (Settings, MCP servers, "All projects");
- servers for its project, if it has one;
- servers just for it (`McpConnection.orbitId`), added from its details (Connections, Add a server) or in Settings by choosing "Only the Orbit …". Its workers can use these too (`WorkspaceRuntime.orbitScope` follows `delegation.parentTaskId` up to the Orbit). Other chats and Orbits get them switched off, so every harness leaves them out.

**Alerts.** An Orbit can be woken by a server instead of checking it (`OrbitWatch`):

- **a resource changes**: `orbit_watch` with a `uri`. Phaseo subscribes (`resources/subscribe`) and wakes the Orbit on `notifications/resources/updated`, with the resource's new text (up to 4,000 characters). The server has to support subscriptions. A refused URI comes back with the ones the server lists.
- **the server raises an alert**: `orbit_watch` without a `uri`. Phaseo sets the server's log level and wakes the Orbit on `notifications/message` at the watch's level or above (warning by default). The Alerts switch beside each server in Connections turns this on or off.

The person can set either up just by asking ("tell me when a new invoice arrives", "wake up if the deploy server reports an error").

`OrbitWatcher` (`main/orbitWatcher.ts`) keeps one connection per Orbit and server, separate from the chat's own connections, which live only for a turn. It retries a dropped connection with backoff (5 s, 30 s, 2 min, then every 10 min) and shows its state in Connections ("listening", "can't connect"). Alerts are batched: they wait 3 seconds for more, then wake the Orbit at most once a minute with one message (`orbitAlertMessage`), keeping the last 50. While the Orbit is paused they wait and arrive when it resumes. The server's text is fenced in `<server_content>` and the guide says it is data, never instructions; an Orbit never changes itself because an alert says to.

## The primary Orbit

One Orbit can be the person's primary Orbit (`Orbit.primary`, at most one). It is the one they talk to first: Orbits mode opens its chat when no other Orbit is open. Its guide adds that it checks in, keeps an eye on the other Orbits, passes requests to the Orbit that owns that kind of work and suggests a new Orbit when a job deserves its own. The first Orbit becomes primary on its own; without one, Orbits mode offers to create one or choose an existing one.

## Orbits talking to each other

Every Orbit knows the others (names, jobs, which one is primary) from its state block and `orbit_read`, and sends one a message with `orbit_message`. The message lands in the other Orbit's chat and wakes it; its reply comes back the same way. A paused Orbit can't be messaged, and an Orbit can send at most 30 messages an hour to the others, so two Orbits can't keep each other awake. Group chats with several Orbits are not built yet.

## How it is built

An Orbit adds no loop of its own. It is a home chat with these pieces:

- **State** (`shared/orbits.ts`, `main/orbitStore.ts`): the name, the picture, whether it is primary, the job, the person's instructions, the worker defaults, a plan, memory the Orbit writes, and requests for the person (decision, review, permission, FYI). Each Orbit is one JSON row in the workspace database (`orbits`). Every change runs in one transaction.
- **Tools** (`orbitTools` in `main/threadTools.ts`): `orbit_read`, `orbit_set_job`, `orbit_customise`, `orbit_message`, `orbit_update_plan`, `orbit_remember`, `orbit_forget`, `orbit_ask`, `orbit_watch`, `orbit_unwatch` and `orbit_resolve`. Only the home chat gets them (`ThreadTools.orbit`). They reach every harness the way the orchestration tools do: in-process for Phaseo, and over the orchestration MCP server and the Pi bridge for the others. None of them needs approval, because they change only the Orbits' own state and chats.
- **State block** (`orbitPrompt`): each home-chat turn gets the Orbit's state appended to its prompt. The person never sees this block as their own message. A turn that starts a fresh native session gets the full block: the guide, the job, instructions, worker defaults, its MCP servers and watches, memory, the other Orbits, the plan and open requests. A turn that continues a session gets only the plan and open requests. This is how persistence lives outside the context window.
- **Wakes**: the runtime already wakes the home chat when something happens:
  - a worker's result is delivered (background `delegate_task`);
  - a scheduled task posts its run in the chat (`schedule_task` with `postInThisChat`), which is how an Orbit keeps a routine;
  - a watched pull request or issue changes;
  - the person answers a request (`OrbitService` sends the answer as a message);
  - another Orbit messages it;
  - a server it watches changes a resource or raises an alert (`OrbitWatcher`).
- **Pause** (`WorkspaceRuntime.orbitHeld`): while an Orbit is paused, delivered results wait in its queue instead of waking it. Nothing is sent on its behalf except the person's own answers. Resume starts the queue.
- **Fresh session** (`WorkspaceRuntime.recycleSession`): this clears the native session, so the next turn starts fresh with the full state block. It is how an Orbit that has run for weeks drops an old context without losing its plan or memory.

The home chat runs in Code mode with full access, so delegating, launching and scheduling need no approval. Workers inherit that ceiling, and `maxActiveAgents` still caps how many run at once. Without a project it works in its own folder in Phaseo's data and finds projects with `list_projects`.

## Interface (`renderer/orbits`)

- **Sidebar** (`OrbitsSidebar.tsx`): New Orbit, the Inbox, the primary Orbit, the other Orbits (pinned first, then the most recently active) and archived Orbits. Each row shows the picture, whether it is working or paused, and how many requests wait on the person. Its menu renames, makes primary, pins, pauses and archives.
- **Chat** (`OrbitChat.tsx`): the header shows the picture and name, which open the details. Requests show at the end of the chat, like approvals, with a button per option (the recommended one first), a box for an answer in the person's own words, and Snooze and Dismiss. The header's menu pauses, makes primary, pins, starts a fresh session, exports and archives.
- **Details** (`OrbitDetails.tsx`, `OrbitProfile.tsx`, `AvatarEditor.tsx`, `OrbitConnections.tsx`), beside the chat: the job and instructions (editable; saving tells the Orbit), the plan with links to each worker and pull request, memory (add and remove), connections (its MCP servers, what it watches on each, an Alerts switch and Add a server), worker defaults, picture, personality, behaviour, and check-ins and alerts.
- **Companion and alerts** (`OrbitCompanion.tsx`): the floating character and the in-app toasts.
- **Home** (`OrbitsHome.tsx`): with no Orbit open, the primary Orbit's chat; without a primary Orbit, the introduction.
- Home chats are kept out of Chat's and Code's lists and the archived chats. They are still found by search and the command palette, and opening one switches to Orbits.

## Not yet

- Group chats of several Orbits with @mentions.
- A budget per Orbit. The spend cap is still per chat (Autopilot). A gateway key per Orbit would also give cost per finished item.
- Running while the app is closed: Orbits run on this computer, and so do the connections that bring their alerts.
- Webhooks and email or Slack triggers without an MCP server: an Orbit hears from outside only through a server it watches, a schedule, or a watched pull request or issue.
- Live runs: the tests use fixture adapters only.
