import { z } from "zod";
import { ISO_COUNTRY_CODE_SET } from "@/lib/countryCodes";

const kinds = new Set(["certification", "attestation", "alignment", "contract", "control"]);

export function publicLink(value: unknown) {
	if (typeof value !== "string") return null;
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
	} catch { return null; }
}

function date(value: unknown) {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value) ? ms : null;
}

// These are provider statements. Never infer compliance for a model or a regional sibling.
export function publicClaims(input: unknown, now = Date.now()) {
	if (!Array.isArray(input)) return [];
	return input.flatMap(item => {
		if (!item || item.evidence !== "provider" || !kinds.has(item.kind)) return [];
		const source = publicLink(item.source);
		const checked = date(item.checked_at);
		const expiry = date(item.expires_at);
		if (!source || checked == null || checked > now || now - checked >= 180 * 86400000) return [];
		if (item.expires_at != null && (expiry == null || expiry <= now)) return [];
		if (typeof item.name !== "string" || !item.name.trim() || typeof item.scope !== "string" || !item.scope.trim()) return [];
		return [{ name: item.name, kind: item.kind, scope: item.scope, source,
			checked_at: item.checked_at, expires_at: item.expires_at ?? null, evidence: "provider" }];
	});
}

// Only manually reviewed provider disclosures are eligible. Never use these countries for routing or residency.
export function reportedDatacenters(value: unknown, now = Date.now()) {
	if (!value || typeof value !== "object") return null;
	const { countries, source, checked_at, scope, evidence } = value as Record<string, unknown>;
	const checked = date(checked_at);
	const url = publicLink(source);
	if (evidence !== "provider" || !url || typeof scope !== "string" || !scope.trim()) return null;
	if (checked == null || checked > now || now - checked >= 180 * 86400000) return null;
	if (!Array.isArray(countries) || !countries.length || !countries.every(code => typeof code === "string" && ISO_COUNTRY_CODE_SET.has(code))) return null;
	const overrides = (value as Record<string, unknown>).country_sources;
	const sources: Record<string, string> = {};
	if (overrides != null) {
		if (typeof overrides !== "object" || Array.isArray(overrides)) return null;
		for (const [code, link] of Object.entries(overrides)) {
			const href = publicLink(link);
			if (!countries.includes(code) || !href) return null;
			sources[code] = href;
		}
	}
	return {
		countries: [...new Set(countries)], source: url, checked_at, scope: scope.trim(), evidence,
		...(Object.keys(sources).length ? { country_sources: sources } : {}),
	};
}

export function profileLinks(metadata: Record<string, unknown>) {
	return {
		website: publicLink(metadata.website_url) ?? publicLink(metadata.link),
		documentation: publicLink(metadata.docs_url) ?? publicLink(metadata.documentation_url),
		trainingSource: publicLink(metadata.prompt_training_source_url),
		retentionSource: publicLink(metadata.data_retention_source_url),
		residencySource: publicLink(metadata.residency_source_url),
		statusPage: publicLink(metadata.status_page_url),
		privacyPolicy: publicLink(metadata.privacy_policy_url),
		termsOfService: publicLink(metadata.terms_of_service_url),
	};
}

// Display evidence only. Routing reads the independently verified gateway policy.
const privacyStatement = z.object({
	scope: z.string().trim().min(1).max(400),
	verification: z.enum(["provider", "contract", "third_party", "provisional", "unverified"]),
	training: z.enum(["no_train", "may_train", "opt_in", "opt_out_available", "enterprise_no_train", "provider_dependent", "deployment_dependent", "unknown"]).optional(),
	retention: z.enum(["zero", "safety", "limited", "retained", "configurable", "provider_dependent", "deployment_dependent", "unknown"]).optional(),
	days: z.number().int().positive().optional(),
	source: z.string().transform(publicLink),
	checked_at: z.string(),
	summary: z.boolean().default(false),
});

export function publicPrivacyEvidence(input: unknown, now = Date.now()) {
	if (!Array.isArray(input)) return [];
	const statements = input.flatMap(raw => {
		const result = privacyStatement.safeParse(raw);
		if (!result.success) return [];
		const item = result.data;
		const checked = date(item.checked_at);
		if (!item.source || checked == null || checked > now || now - checked >= 180 * 86400000) return [];
		if (!item.training && !item.retention) return [];
		if ((item.retention === "limited") !== (item.days != null)) return [];
		if (item.summary && item.verification !== "provider" && item.verification !== "contract") return [];
		return [{ ...item, source: item.source }];
	});
	// Ambiguous summaries cannot replace the provider's existing labels.
	const summaries = statements.filter(row => row.summary).length;
	return statements.filter(item => !item.summary || summaries === 1);
}
