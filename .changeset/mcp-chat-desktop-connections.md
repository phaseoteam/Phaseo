---
"@phaseo/desktop": minor
"@phaseo/gateway-api": minor
"@phaseo/app-kit": minor
"@phaseo/web": patch
---

Use connections in Phaseo Chat on desktop, as on the web. A Connections control in the message box (also `/connections`) ticks which connected services a chat may use, up to five, with each service's icon, name and handle; connections that need a new sign-in are disabled, changed tools show a warning, and "Connect a service" opens Settings > Connections on the web. The choice is saved with the chat. A turn with connections uses the Responses API: calls the gateway runs show as rows ("Linear: Create issue") that expand to their arguments and result, and a call the gateway hands back for approval asks in the chat's approval card (with "Always allow this tool in this chat") before the reply carries on. The desktop app now asks for `connections:use` when it signs in; `POST /oauth/desktop/key` accepts `scope: "connections:use"`. A sign-in from before asks the person to sign in again the first time they turn a connection on. The rules shared by web and desktop moved to `@phaseo/app-kit/mcp-connections`. Hidden unless the `mcp_connections` gate is on for the person: the app reads it from Statsig, and the connections list (web-api) and the gateway check it on the server.
