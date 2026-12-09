---
"@phaseo/web": minor
"@phaseo/web-api": minor
"@phaseo/gateway-api": minor
---

Spike protection for API keys, on by default. Every 5 minutes Phaseo compares each dashboard key's spend in the last hour with its usual hourly spend. At 5 times usual and $20, owners and admins get an email; at 10 times usual and $100 the key is also paused (recorded in the audit log) until someone turns it back on. Keys under a day old are never paused, and a key turned back on is only alerted about for 24 hours. Choose pause (default), alert only or off under Settings > Key Security, which also lists the last 30 days of alerts and pauses.
