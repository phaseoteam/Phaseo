import { directoryPrivacy, type verificationLabels, type trainingLabels, type retentionLabels } from "./directoryPrivacy";
import type { APIProviderCard } from "@/lib/fetchers/api-providers/providerDataTypes";

export type ProviderCoverageFilter = "active" | "free" | "inactive";

export type ProviderPolicyFilter =
	| "byok"
	| "privacy"
	| "terms"
	| `training:${keyof typeof trainingLabels}`
	| `retention:${keyof typeof retentionLabels}`
	| `verification:${keyof typeof verificationLabels}`
	| "data_policy:private"
	| "data_policy:safety"
	| "data_policy:logs"
	| "data_policy:trains"
	| "data_policy:unknown"
	| "zdr:true"
	| "zdr:false"
	| "retention:none"
	| "retention:published"
	| "retention:zdr"
	| "retention:unknown";

export function toggleProviderCoverage(
	values: string[],
	value: string,
): string[] {
	if (value === "active" || value === "inactive") {
		if (values.includes(value)) return values.filter((item) => item !== value);
		return [
			...values.filter((item) => item !== "active" && item !== "inactive"),
			value,
		];
	}

	return values.includes(value)
		? values.filter((item) => item !== value)
		: [...values, value];
}

export function matchesProviderCoverage(
	provider: APIProviderCard,
	filter: string,
): boolean {
	switch (filter as ProviderCoverageFilter) {
		case "active":
			return provider.is_gateway_provider;
		case "free":
			return provider.free_models > 0;
		case "inactive":
			return !provider.is_gateway_provider && provider.active_models === 0;
		default:
			return false;
	}
}

export function matchesProviderPolicy(
	provider: APIProviderCard,
	filter: string,
): boolean {
	if (filter.startsWith("reported:")) {
		return provider.reported_datacenters?.countries.includes(filter.slice("reported:".length).toUpperCase()) ?? false;
	}
	if (filter.startsWith("claim:")) {
		return provider.claims?.some(claim => filter === ["claim", claim.kind, claim.name].join(":")) ?? false;
	}
	if (filter.startsWith("residency:")) {
		return (provider.default_data_regions ?? []).some(region => filter === "residency:" + region.toLowerCase());
	}
	if (filter.startsWith("training:")) return filter === "training:" + directoryPrivacy(provider).training;
	if (filter.startsWith("verification:")) {
		return provider.privacy_evidence?.length
			? provider.privacy_evidence.some(item => filter === "verification:" + item.verification)
			: filter === "verification:unverified";
	}
	switch (filter as ProviderPolicyFilter) {
		case "byok":
			return provider.byok_available === true;
		case "privacy":
			return Boolean(provider.privacy_policy_url);
		case "terms":
			return Boolean(provider.terms_of_service_url);
		case "data_policy:private":
			return provider.data_policy_tier === "private";
		case "data_policy:safety":
			return provider.data_policy_tier === "safety";
		case "data_policy:logs":
			return provider.data_policy_tier === "logs";
		case "data_policy:trains":
			return provider.data_policy_tier === "trains";
		case "data_policy:unknown":
			return !provider.data_policy_tier || provider.data_policy_tier === "unknown";
		case "zdr:true":
			return provider.zero_data_retention === true;
		case "zdr:false":
			return provider.zero_data_retention === false;
		case "retention:none":
			return provider.data_retention_days === 0 && provider.zero_data_retention === true;
		case "retention:published":
			return typeof provider.data_retention_days === "number" && provider.data_retention_days > 0;
		case "retention:zdr":
			return provider.zero_data_retention === true;
		default:
			return filter.startsWith("retention:") && filter === "retention:" + directoryPrivacy(provider).retention;
	}
}

export function matchesProviderDatacenter(
	provider: APIProviderCard,
	filter: string,
): boolean {
	const regions = (provider.default_execution_regions ?? [])
		.map((region) => region.trim().toLowerCase())
		.filter(Boolean);
	return filter === "unknown" ? regions.length === 0 : regions.includes(filter.trim().toLowerCase());
}

export function matchesSelectedPolicies(provider: APIProviderCard, filters: string[]) {
	return filters.every(filter => {
		const group = filter.split(":")[0];
		if (!["verification", "training", "retention"].includes(group)) return matchesProviderPolicy(provider, filter);
		return filters.some(value => value.startsWith(group + ":") && matchesProviderPolicy(provider, value));
	});
}
