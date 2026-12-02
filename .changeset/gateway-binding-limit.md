---
"@phaseo/gateway-api": patch
---

The global gateway deploy is under Cloudflare's 200-binding limit again. Two `wrangler.toml` variables that only repeated their code defaults (`PRICING_MONITOR_ENABLED = "false"`, `PRICING_PAGE_MONITOR_ENABLED = "true"`) have been removed.
