---
"@phaseo/gateway-api": patch
---

Provider keys can now arrive in up to three bundle secrets (`GATEWAY_PROVIDER_KEYS`, `_2`, `_3`) so they fit Cloudflare's 5 KB secret limit, and the global gateway's own provider-key secrets are now bundled from Infisical as well. A Worker secret that is set still takes precedence, so nothing changes until those secrets are removed. OpenAI image and audio generation and the Anthropic user-profile sync now read keys through the gateway bindings, so they also see bundled keys.
