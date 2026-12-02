---
"@phaseo/desktop": minor
---

Move a chat to another project.

- **Move to project…** in a chat's menu and the command palette moves a stopped chat to another project, or to No project. The conversation moves with it; files stay where they were, and a worktree is detached, never deleted.
- The next turn starts a fresh agent session in the new folder with the conversation as context, and the chat shows where it moved.
- A chat whose project folder is missing, or whose worktree was removed, says so, with **Choose folder…** to point the project at its new location and **Move to another project**.
