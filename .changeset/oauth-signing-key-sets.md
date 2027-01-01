---
"@phaseo/gateway-api": patch
"@phaseo/web": patch
---

Support multiple OAuth signing keys with `kid` rotation and algorithm-aware JWT signing and verification (RS, PS and ES families), publish the configured signing algorithms in OAuth discovery, and verify Supabase JWKS tokens using the key's own algorithm instead of assuming RS256.
