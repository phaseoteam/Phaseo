---
"@phaseo/gateway-api": patch
"@phaseo/web-api": patch
"@phaseo/slack-agent": patch
"@phaseo/devtools-viewer": patch
---

Upgrade Hono to v5. Route templates in gateway error logs and web API request logs now come from `hono/route`, and web API request logs still name the route that produced the response.
