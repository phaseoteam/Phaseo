---
"@phaseo/gateway-api": minor
"@phaseo/web-api": minor
"@phaseo/web": minor
"@phaseo/mcp": minor
---

Add Connections: connect remote MCP servers such as Linear, Notion or Sentry once in Settings > Connections, then use their tools from any MCP client through Phaseo's MCP server. Each connection has a handle (linear, linear-2) that you can rename and that prefixes its tools (linear__create_issue). Settings flags servers whose tools changed since you last reviewed them. Connections are personal, tokens and secret server URLs are encrypted, calls run as the person who connected, and each call is recorded without its content. Off until the Statsig gate mcp_connections is on for a person; it is decided per user on the server (gateway and web-api), and with it on the encryption key MCP_CONNECTIONS_KEY_V1 must be set.
