---
"@phaseo/gateway-api": minor
"@phaseo/web-api": minor
"@phaseo/web": minor
"@phaseo/mcp": minor
---

Add Connections: connect remote MCP servers such as Linear, Notion or Sentry once in Settings > Connections, then use their tools from any MCP client through Phaseo's MCP server. Each connection has a handle (linear, linear-2) that you can rename and that prefixes its tools (linear__create_issue). Settings flags servers whose tools changed since you last reviewed them. Connections are personal, tokens and secret server URLs are encrypted, calls run as the person who connected, and each call is recorded without its content. Off until MCP_HUB_ENABLED and the mcp_connections gate are turned on.
