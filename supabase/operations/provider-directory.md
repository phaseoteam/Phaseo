# Provider directory review

Use the public provider index for routing coverage. A catalog-only profile needs
a confirmed identity, a source in v2_providers.metadata.sources, the boolean
directory_listing flag, not_ready status, and both routing_enabled and routable
set to false. Do not create routes just to make a profile discoverable. Check
regional brands, cloud-specific products and resellers before adding a slug.
The web directory limits these listings to the non-gateway view. Clear the
listing flag on activation and verify the real routes in the coverage RPC.

## Evidence

Record provider disclosures in v2_providers.metadata.trust_claims as an array.
Each entry has a name, kind, scope, HTTPS source, evidence set to provider,
checked_at in YYYY-MM-DD format, and an optional expires_at in the same format.
Use certification for an explicit certificate, attestation for a report,
contract for a contractual option, alignment for a stated alignment, and control
for a technical feature. Keep exceptions and plan limits in scope. Never infer
that a corporate report covers a specific model, route or subprocessor.

The public API drops expired evidence and claims older than 180 days. The web
API checks on Mondays at 04:15 UTC and logs provider_evidence_review_due for
missing or unapproved sources, HTTP failures, invalid records and claims due
within 30 days. Review the source allowlist in the scheduled provider-evidence
module for newly approved pages. Some sites block HEAD requests. Inspect their
published evidence manually before renewing a date. Review failed checks in
provider_evidence_review_failed. A reachable page alone cannot renew a claim.

## Corrections

Remove disputed claims or links from the affected provider metadata while
preserving unrelated keys. To withdraw an unlaunched directory listing, remove
directory_listing. Verify the public directory and provider header again after
cache expiry. Do not change billing, credentials, routing or retention policy
when correcting descriptive information.

## Verified provider locations

Publish only first-party disclosures reviewed against the provider and service.
Use metadata.verified_datacenters with countries (an array of uppercase
ISO 3166-1 alpha-2 codes such as `["US", "CA"]`), scope
(the specific service and any restrictions), evidence set to provider, source
(the exact HTTPS disclosure) and checked_at (YYYY-MM-DD). Keep imported leads
private. Never infer hosting from a company address, an access endpoint, a
privacy transfer clause or a broad region. A country list need not be exhaustive.
When disclosures are split across pages, use `country_sources` to map listed
country codes to their HTTPS sources. The primary source covers the remaining
countries. Recheck the disclosures before renewal. The weekly evidence job
warns when a report is within 30 days of expiry. Reports are hidden after
180 days. This field has no bearing on routing, eligibility, inference or storage policy.
