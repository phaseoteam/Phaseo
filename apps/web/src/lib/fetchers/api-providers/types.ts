export type ProviderClaim = {
	name: string;
	kind: "certification" | "attestation" | "alignment" | "contract" | "control";
	scope: string;
	source: string;
	checked_at: string;
	expires_at: string | null;
	evidence: "provider";
};

export type APIProviderHeader = {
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
