---
"@phaseo/gateway-api": patch
---

Amazon Bedrock routes now report residency from their inference profile. A `us.`, `eu.`, `apac.`, `jp.` or `au.` profile counts as running in that geography, and a `global.` profile no longer satisfies any regional requirement, so data-residency requests never land on a profile that can leave the region. This takes precedence over the provider-wide regions in the catalogue.
