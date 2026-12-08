---
"@phaseo/gateway-api": minor
"@phaseo/docs": minor
---

Run MCP servers' tools in the gateway on Chat Completions, Responses and Messages. Name a server with `connection_id` (a server connected in Settings > Connections, used as the person who connected it) or a public `https` `url`, as a `phaseo:mcp` tool or Messages `mcp_servers`. Phaseo lists the tools as `<name>__<tool>`, runs the model's calls in its server-tool loop and returns the final answer; calls are counted in `usage.server_tool_use.mcp_tool_calls` and are free. A Responses `mcp` tool with `server_url` still goes to providers that run MCP themselves. Off until MCP_HUB_ENABLED is set.
