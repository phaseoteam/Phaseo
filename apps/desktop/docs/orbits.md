# Orbits

An Orbit is a long-running agent that owns a goal ("own checkout", "keep the Android app at parity with iOS") for days or weeks. It plans the work, runs worker agents in parallel, remembers what it learns, and asks the person only for what only they can decide.

## Subscriptions or API

An Orbit's home chat is an ordinary Code chat on any harness and account, so it can run on the person's own subscription (Claude, Codex, Cursor, Grok, OpenCode, Pi) or on their Phaseo API key. Workers start on the Orbit's own harness, account and model, or on separate worker defaults (`Orbit.workers`): for example, the Orbit on a Claude subscription and its workers on a cheaper model through the Phaseo API. The Orbit can still pick another model for one piece of work through `list_agents` and `delegate_task`. Each turn is billed to the account it runs on.

## How it is built

An Orbit adds no loop of its own. It is a home chat with these pieces:

- **State** (`shared/orbits.ts`, `main/orbitStore.ts`): the name, the goal, the person's instructions, the worker defaults, a plan, memory the Orbit writes, and requests for the person (decision, review, permission, FYI). Each Orbit is one JSON row in the workspace database (`orbits`). Every change runs in one transaction.
- **Tools** (`orbitTools` in `main/threadTools.ts`): `orbit_read`, `orbit_update_plan`, `orbit_remember`, `orbit_forget`, `orbit_ask` and `orbit_resolve`. Only the home chat gets them (`ThreadTools.orbit`). They reach every harness the way the orchestration tools do: in-process for Phaseo, and over the orchestration MCP server and the Pi bridge for the others. None of them needs approval, because they change only the Orbit's own state.
- **State block** (`orbitPrompt`): each home-chat turn gets the Orbit's state appended to its prompt. The person never sees this block as their own message. A turn that starts a fresh native session gets the full block: the guide, goal, instructions, worker defaults, memory, plan and open requests. A turn that continues a session gets only the plan and open requests. This is how persistence lives outside the context window.
- **Wakes**: the runtime already wakes the home chat when something happens:
  - a worker's result is delivered (background `delegate_task`);
  - a scheduled task posts its run in the chat (`schedule_task` with `postInThisChat`);
  - a watched pull request or issue changes;
  - the person answers a request (`OrbitService` sends the answer as a message).
- **Pause** (`WorkspaceRuntime.orbitHeld`): while an Orbit is paused, delivered results wait in its queue instead of waking it. Nothing is sent on its behalf except the person's own answers. Resume starts the queue.
- **Recycle** (`WorkspaceRuntime.recycleSession`): this clears the native session, so the next turn starts fresh with the full state block. It is how an Orbit that has run for weeks drops an old context without losing its plan or memory.

The home chat runs in Code mode with full access, so delegating, launching and scheduling need no approval. Workers inherit that ceiling, and `maxActiveAgents` still caps how many run at once.

## Interface

- **Sidebar → Orbits** (`views/OrbitsPage.tsx`): what the Orbits wait on, each Orbit with its status and plan progress, archived Orbits, and New Orbit. New Orbit asks for the name, the goal, the project, the Orbit's model, optional worker defaults and optional instructions. Both model pickers are the composer's picker, so subscriptions and API accounts are offered side by side.
- **Orbit panel** (`chat/OrbitPanel.tsx`), beside the home chat:
  - Waiting on you: answer, using the recommended option, any other option or your own words. You can also snooze, dismiss, or approve a review.
  - The plan, with links to each worker and pull request.
  - Memory, which you can add to and remove from.
  - Settings: the goal, the instructions and the worker defaults.
  - Pause or resume, Start a fresh session, and Archive.
- Home chats are kept out of the project chat lists. They are still found by search and the command palette.

## Not yet

- Triggers beyond the existing wakes: an Orbit cannot yet be woken by new issues with a label or by CI on main without watching a specific pull request.
- A budget per Orbit. The spend cap is still per chat (Autopilot). A gateway key per Orbit would also give cost per finished item.
- Reaching an Orbit from Slack or the phone, other than through the phone app's chat access.
- Live runs: the tests use fixture adapters only.
