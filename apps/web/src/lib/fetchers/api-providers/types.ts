export type ProviderClaim = {
	name: string;
	kind: "certification" | "attestation" | "alignment" | "contract" | "control";
	scope: string;
	source: string;
	checked_at: string;
	expires_at: string | null;
	evidence: "provider";
};

export type PrivacyStatement = {
	scope: string;
	verification: "provider" | "contract" | "third_party" | "provisional" | "unverified";
	training?: string;
	retention?: string;
	days?: number;
	source: string;
	checked_at: string;
	summary: boolean;
};

export type ProviderInfrastructure = {
	privacy_evidence?: PrivacyStatement[];
	data_policy_tier?: string | null;
	reported_datacenters?: { countries: string[]; source: string; country_sources?: Record<string, string>; checked_at: string; scope: string; evidence: "provider" } | null;
	default_execution_regions?: string[];
	default_data_regions?: string[];
	prompt_training_policy?: string | null;
	data_retention_days?: number | null;
	zero_data_retention?: boolean | null;
};

export type APIProviderHeader = ProviderInfrastructure & {
	coming_soon?: boolean;
	formats?: string[];
	claims?: ProviderClaim[];
	links?: Partial<Record<"website" | "documentation" | "statusPage" | "privacyPolicy" | "termsOfService" | "trainingSource" | "retentionSource" | "residencySource", string | null>>;
	api_provider_id: string;
	api_provider_name: string;
	country_code: string | null;
	subdivision_code: string | null;
	retirement_notice?: string | null;
	successor_provider_id?: string | null;
	successor_provider_name?: string | null;
};
