---
"@phaseo/gateway-api": patch
---

Return a retryable `503 service_unavailable` with `Retry-After: 2` instead of `500 gateway_error` when loading the request context hits a database statement or lock timeout, or the database runs out of connections. Nothing has run or been charged at that point, so the client can safely retry.
