---
"@phaseo/gateway-api": minor
"@phaseo/web-api": minor
"@phaseo/web": minor
---

Add workspace restricted mode. Staff can restrict a workspace with a reason: its members can still sign in but only see an "account under review" page with a way to contact support, changes to the workspace are refused, and every API request from its keys, free models included, gets a 403 `workspace_restricted` error. Workspaces whose owner signs up with an email domain on the new sign-up blocklist start restricted and get no welcome email. Unrestricting restores full access, and nothing is deleted.
