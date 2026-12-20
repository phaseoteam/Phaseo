import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { publicClaims } from "@/routes/public/provider-trust";

// Never follow arbitrary catalogue URLs from a Worker. A successful HEAD only
// confirms reachability. A human must read the evidence to renew checked_at.
const sources = new Set([
  "https://openai.com/business-data/",
  "https://fireworks.ai/security",
  "https://www.cloudflare.com/trust-hub/compliance-resources/",
  "https://cohere.com/security",
  "https://www.baseten.co/security/",
  "https://inworld.ai/security",
  "https://www.assemblyai.com/security",
  "https://www.databricks.com/trust/compliance",
  "https://www.perplexity.ai/hub/security",
  "https://vercel.com/security"
]);

export async function reviewProviderEvidence(env: Env, now: number) {
	const result = await getDataClient(env).from("v2_providers")
		.select("provider_slug,claims:metadata->trust_claims").not("metadata->trust_claims", "is", null);
	if (result.error) throw result.error;
	const due = new Set<string>();
	const checks = new Map<string, Promise<boolean>>();
	const evaluations: Promise<void>[] = [];
	for (const row of result.data ?? []) {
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
