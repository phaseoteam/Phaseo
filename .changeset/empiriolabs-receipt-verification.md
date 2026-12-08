---
"@phaseo/gateway-api": minor
---

Check EmpirioLabs' signed receipt on every successful response from EmpirioLabs (error responses are not checked). The gateway checks the Ed25519 signature and both SHA-256 hashes against the exact request it sent and the exact bytes it received, before rewriting the response. The outcome is saved on the request log as `detail_metadata.provider_receipt` (`verified`, `invalid`, `missing` or `unchecked`). Failed checks are logged as warnings. Responses are never blocked or changed.
