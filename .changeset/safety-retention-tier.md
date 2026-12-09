---
"@phaseo/web": minor
"@phaseo/gateway-api": minor
"@phaseo/sdk": minor
---

Add a "safety retention" data-policy tier for providers that keep prompts only for abuse and safety checks, for a stated time, and never train on them. Turning off prompt logging no longer drops these routes. A new privacy setting turns them off, and a second one allows them alongside zero data retention.
