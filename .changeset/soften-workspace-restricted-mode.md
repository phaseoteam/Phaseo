---
"@phaseo/gateway-api": minor
"@phaseo/web-api": minor
"@phaseo/web": minor
---

Soften workspace restricted mode. A restricted workspace now keeps its dashboard: members can read logs and usage, change settings, profile and preferences, create and delete API keys, management keys and BYOK keys, and delete things. Only inference (the gateway and chat), money in (top-ups, checkout, saved-card charges, credit codes, turning on auto top-up) and actions with outbound side effects (team invites and join approvals, OAuth apps, webhooks, observability and notification destinations, Slack connections, and their test sends) are refused with 403 `workspace_restricted`, and they fail closed with a retryable 503 when the workspace's status can't be read. The full-page review takeover is replaced by a slim banner, with the review notice shown in place of the chat composer and the buy, top-up and redeem actions.
