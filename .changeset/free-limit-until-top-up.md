---
"@phaseo/gateway-api": minor
"@phaseo/web": patch
"@phaseo/docs": patch
---

Free models now allow 50 requests per user per day until the workspace makes its first paid credit top-up, then 1,500 a day as before. Promotional credit doesn't count as a top-up, and invoiced workspaces always get 1,500. The higher allowance applies within a few minutes of the first top-up, and the limit error tells people that adding credits raises it. The reduced allowance can be tuned with `unpaidFreeRequestsPerDay` in `CUSTOMER_RATE_LIMIT_LADDER`. The pricing page and docs show the new limits.
