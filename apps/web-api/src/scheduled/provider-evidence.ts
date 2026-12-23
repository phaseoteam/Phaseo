import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { publicPrivacyEvidence, publicClaims, reportedDatacenters } from "@/routes/public/provider-trust";

// Never follow arbitrary catalogue URLs from a Worker. A successful HEAD only
// confirms reachability. A human must read the evidence to renew checked_at.
const sources = new Set([
  "https://bfl.ai/legal/privacy-policy",
  "https://canopywave.com/",
  "https://cohere.com/security",
  "https://console.nace.ai/dpa",
  "https://dev.runway.com/",
  "https://docs.perplexity.ai/docs/resources/privacy-security",
  "https://docs.sailresearch.com",
  "https://fireworks.ai/security",
  "https://gradium.ai/",
  "https://huggingface.co/docs/inference-providers/security",
  "https://inference.net/docs/api/quickstart/",
  "https://inference.net/models/",
  "https://inworld.ai/security",
  "https://modal.com/docs/guide/security",
  "https://neon.com/docs/security/compliance.md",
  "https://openai.com/business-data/",
  "https://runware.ai/models",
  "https://smallest.ai",
  "https://soniox.com",
  "https://telnyx.com",
  "https://tinfoil.sh/privacy",
  "https://vercel.com/security",
  "https://www.assemblyai.com/security",
  "https://www.baseten.co/security/",
  "https://www.bland.ai/",
  "https://www.cloudflare.com/trust-hub/compliance-resources/",
  "https://www.databricks.com/trust/compliance",
  "https://www.heygen.com",
  "https://www.recraft.ai/docs/trust-and-security/compliance-and-certifications",
  "https://www.requesty.ai/security",
  "https://www.rime.ai/",
].map(source => new URL(source).href));

export async function reviewProviderEvidence(env: Env, now: number) {
	const result = await getDataClient(env).from("v2_providers")
		.select("provider_slug,privacy:metadata->privacy_evidence,claims:metadata->trust_claims,centers:metadata->verified_datacenters")
		.or("metadata->privacy_evidence.not.is.null,metadata->trust_claims.not.is.null,metadata->verified_datacenters.not.is.null");
	if (result.error) throw result.error;
	const due = new Set<string>();
	const checks = new Map<string, Promise<boolean>>();
	const evaluations: Promise<void>[] = [];
	for (const row of result.data ?? []) {
		if (row.centers != null && (!reportedDatacenters(row.centers, now)
			|| !reportedDatacenters(row.centers, now + 30 * 86400000))) due.add(row.provider_slug);
		if (row.privacy != null && (!Array.isArray(row.privacy)
			|| publicPrivacyEvidence(row.privacy, now).length !== row.privacy.length
			|| publicPrivacyEvidence(row.privacy, now + 30 * 86400000).length !== row.privacy.length)) {
			due.add(row.provider_slug);
		}
		if (row.claims == null) continue;
		const current = publicClaims(row.claims, now);
		if (!Array.isArray(row.claims) || current.length !== row.claims.length
			|| publicClaims(current, now + 30 * 86400000).length !== current.length) {
			due.add(row.provider_slug);
		}
		for (const { source } of current) {
			if (!sources.has(source)) { due.add(row.provider_slug); continue; }
			if (!checks.has(source)) {
				checks.set(source, fetch(source, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(8000) })
					.then(response => response.ok).catch(() => false));
			}
			evaluations.push(checks.get(source)!.then(ok => { if (!ok) due.add(row.provider_slug); }));
		}
	}
	await Promise.all(evaluations);
	if (due.size) console.warn("provider_evidence_review_due", [...due]);
	return due.size;
}
