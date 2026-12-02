---
"@phaseo/desktop": minor
---

Add `/clear` to start a fresh session in the same chat. The messages stay, with a "Context cleared" line where the new session begins. The next message goes to a new agent session that sees nothing above that line, and the context meter starts again. It works for Claude Code, Codex, Phaseo's own agent and every other agent, and is also in the `/` menu as Clear context.
