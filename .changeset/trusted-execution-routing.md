---
"@phaseo/gateway-api": minor
"@phaseo/web-api": patch
"@phaseo/docs": patch
"@phaseo/sdk": minor
"@phaseo/py-sdk": minor
"@phaseo/go-sdk": minor
"@phaseo/csharp-sdk": minor
"@phaseo/php-sdk": minor
"@phaseo/ruby-sdk": minor
"@phaseo/java-sdk": minor
"@phaseo/cpp-sdk": minor
"@phaseo/rust-sdk": minor
---

Add a trusted execution routing preference. A request that sets `provider.require_trusted_execution: true` (or `tee: true`, under `provider` or `routing`, or in its preset) runs only on provider routes that execute inside a hardware-attested trusted execution environment, which the catalogue now marks with `v2_providers.trusted_execution`. When a model has no such route, the request fails before any provider is called with the new error code `403 trusted_execution_unavailable`, reason `no_trusted_execution_provider` and `unmet_requirements.trusted_execution: true`; combined with region or zero data retention requirements, the error stays `model_region_unavailable` with reason `no_provider_meets_residency_requirements` and lists every unmet requirement. Auto routing skips models without a qualifying route, classifier side requests carry the requirement, and these responses are never stored in the response cache. A dynamic route action can set `requireTrustedExecution: true` to require it for every request on the keys it is attached to; a request cannot turn that off. `GET /v1/models/{author}/{slug}/endpoints` shows `trusted_execution` on every route.
