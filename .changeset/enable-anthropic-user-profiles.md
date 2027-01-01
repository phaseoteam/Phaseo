---
"@phaseo/gateway-api": patch
---

Send a per-workspace Anthropic user profile on every Claude API request made with Phaseo's own key, so an Anthropic restriction or ban applies to one workspace instead of every Phaseo customer. There is no longer a flag; profiles are on whenever the gateway has an Anthropic key.
