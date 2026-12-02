---
"@phaseo/gateway-api": patch
---

The ScaleDown executor now supports Toolcall. Requests must include function tools and can set `tool_choice`. The model returns exactly one tool call and no text. The gateway rejects requests that Toolcall can't serve before they reach ScaleDown: no tools, more than 64 tools, `tool_choice: "none"`, parallel tool calls, or a non-text `response_format`. ScaleDown requests now go to `api.scaledown.ai`.
