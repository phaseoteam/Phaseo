---
"@phaseo/gateway-api": patch
---

Prepare per-workspace Anthropic user profiles for Claude API requests made with Phaseo's own key, so an Anthropic restriction or ban applies to one workspace instead of every Phaseo customer. Off until `ANTHROPIC_USER_PROFILES_ENABLED` is `"true"`; requests are unchanged until then.
