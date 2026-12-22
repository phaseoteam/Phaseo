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

// Third-party catalogue evidence only. Never use these countries for routing or residency.
export function reportedDatacenters(value: unknown, now = Date.now()) {
	if (!value || typeof value !== "object") return null;
	const { countries, source, checked_at } = value as Record<string, unknown>;
	const checked = date(checked_at);
	if (source !== "https://openrouter.ai/api/v1/providers" || checked == null || checked > now || now - checked >= 180 * 86400000) return null;
	if (!Array.isArray(countries) || !countries.length || !countries.every(code => typeof code === "string" && /^[A-Z]{2}$/.test(code))) return null;
	return { countries: [...new Set(countries)], source, checked_at };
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
