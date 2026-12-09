---
"@phaseo/mobile": minor
"@phaseo/web-api": patch
"@phaseo/app-kit": patch
---

Use connections in mobile Chat. "Connections" in the composer's attachment menu opens a sheet listing your connected services (logo, name, handle and a checkbox, up to five). It shows when a service's tools changed, disables connections that need signing in again, and links to Settings > Connections on phaseo.app to connect a service. The choice is saved with each chat. Answers that use connections go to the Responses route, so calls that can change data wait for an inline approval card with Approve, Deny and "Always allow this tool in this chat". Each call shows as an expandable row with its details and result. The pure rules now live in `@phaseo/app-kit/mcp-chat`, shared with web Chat. `GET /api/account/settings/connections?for=chat` also reports `chatEnabled` (the `mcp_connections` gate), because the mobile app has no Statsig client. Hidden unless that gate is on for the person; web-api decides it on the server.
