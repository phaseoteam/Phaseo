---
"@phaseo/desktop": patch
---

- Antigravity usage limits sent as a JSON error body now keep their reset time, so the chat resumes when the limit resets.
- Codex chats now run at the selected reasoning effort after a chat is resumed or forked, not only on its first turn.
- Antigravity shell commands that exit with an error now show as failed instead of completed.
- Claude chats whose saved conversation no longer exists now continue in a new session with the conversation so far, instead of getting stuck.
