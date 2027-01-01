---
"@phaseo/desktop": minor
---

- HTTP MCP servers that need an OAuth sign-in, such as Linear or Notion, now connect: choose **Sign in** in Settings → MCP servers and finish in your browser. Phaseo registers itself when the server allows it, or uses an OAuth client you registered. Tokens are stored encrypted on this device, refreshed before they expire, and Settings warns when a sign-in has expired or was revoked.
- Turn MCP servers on or off for a single chat from the plug button in the message box. New chats start from the servers turned on in Settings and the project.
