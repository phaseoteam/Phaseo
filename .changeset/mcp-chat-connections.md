---
"@phaseo/gateway-api": minor
"@phaseo/web-api": minor
"@phaseo/web": minor
---

Use connections in Chat on the web. A Connections panel in the composer menu ticks which connected services a chat may use; the choice is saved with the chat and sent as `phaseo:mcp` tools by handle. Each MCP call shows as a compact row ("Linear: Create issue") that expands to its arguments and result. Tools a server doesn't mark read-only wait for an inline approval with Approve, Deny and "always allow this tool in this chat". On `/v1/responses`, a `phaseo:mcp` server now takes `require_approval` (`"always"`, `"unless_read_only"` or `{ never, always, mode }`): a call that needs approval ends the response as its `function_call`, and the next request answers it with an `mcp_approval_response` input item (`approval_request_id` is the call's `call_id`), after which the gateway runs or declines it. Chat's own key gets "Use my connections" the first time a chat uses connections. Hidden unless the `mcp_connections` gate and MCP_HUB_ENABLED are on.
