---
"@phaseo/gateway-api": minor
"@phaseo/docs": minor
---

Run MCP servers' tools in the gateway on Chat Completions, Responses and Messages. Name a connected server with `server`: its handle (`"server": "linear"`) or connection ID; `connection_id` still works as the older name, and `allowed_tools` narrows what the model is offered. An unknown handle returns 400 with your handles. Phaseo lists the tools as `<handle>__<tool>`, runs the model's calls in its server-tool loop and returns the final answer; calls are counted in `usage.server_tool_use.mcp_tool_calls` and are free. API keys use their creator's connections only after the creator turns on "Use my connections" for the key; OAuth tokens need `connections:use`. A request's MCP calls share a 120-second budget. Tool definitions and results, including embedded resources, get the prompt-injection check, and MCP credentials are kept out of logs and telemetry. A Responses `mcp` tool with `server_url` still goes to providers that run MCP themselves. Off until MCP_HUB_ENABLED is set; servers given by `url` also need MCP_URL_SERVERS_ENABLED.
