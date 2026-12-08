---
"@phaseo/cli": patch
---

`phaseo mcp` now works with MCP clients on the 2026-07-28 protocol. Each modern message is sent with its own `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers, with no initialize or session. The server's JSON-RPC errors are passed through unchanged, so clients can negotiate a protocol version. Clients on the 2025 protocol work as before.
