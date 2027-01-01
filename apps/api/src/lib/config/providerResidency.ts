export type ResidencyMode =
	| "unknown"
	| "provider_managed"
	| "customer_selectable"
	| "account_selected";

export type ZeroDataRetentionMode = boolean;

export type ProviderResidencyMetadata = {
	residencyMode: ResidencyMode | null;
	executionRegions: string[] | null;
	dataRegions: string[] | null;
	zeroDataRetention: ZeroDataRetentionMode | null;
	/**
	 * The offer runs requests in a hardware-attested trusted execution environment
	 * (confidential computing). Comes from the catalogue only; absent means no.
	 */
	trustedExecution?: boolean | null;
	residencyNotes: string | null;
	residencySourceUrl: string | null;
};

export type ResidencyRequirement = {
	requiredExecutionRegion?: string | null;
	requiredDataRegion?: string | null;
	requireZeroDataRetention?: boolean | null;
	requireTrustedExecution?: boolean | null;
};

export type ProviderResidencyOverride = Partial<ProviderResidencyMetadata>;

const PROVIDER_RESIDENCY_DEFAULTS: Record<string, ProviderResidencyMetadata> = {
	openai: {
		residencyMode: "customer_selectable",
		executionRegions: null,
		dataRegions: null,
		zeroDataRetention: false,
		residencyNotes:
			"OpenAI data residency requires a region-bound project and the corresponding regional API domain on supported endpoints/models. The default gateway OpenAI integration does not switch regions per request.",
		residencySourceUrl: "https://developers.openai.com/api/docs/guides/your-data",
	},
	"openai-eu": {
		residencyMode: "provider_managed",
		executionRegions: ["eu"],
		dataRegions: ["eu"],
		zeroDataRetention: false,
		residencyNotes:
			"OpenAI EU regional storage and processing require eligibility, an approved retention control, a Modified Retention amendment, and the eu.api.openai.com domain on supported endpoints/models. Requests may use an EU project or an eligible Global project with per-request regional selection.",
		residencySourceUrl: "https://developers.openai.com/api/docs/guides/your-data",
	},
	anthropic: {
		residencyMode: "customer_selectable",
		executionRegions: ["global"],
		dataRegions: ["us"],
		zeroDataRetention: false,
		residencyNotes:
			"Anthropic supports global or US-only inference on supported 4.6+ models via inference_geo, but the default gateway Anthropic provider routes globally unless a US-specific offer is selected.",
		residencySourceUrl:
			"https://platform.claude.com/docs/en/manage-claude/data-residency",
	},
	"anthropic-us": {
		residencyMode: "provider_managed",
		executionRegions: ["us"],
		dataRegions: ["us"],
		zeroDataRetention: false,
		residencyNotes:
			"US-only inference offer for Anthropic first-party API requests. Selected requests must send inference_geo=us.",
		residencySourceUrl:
			"https://platform.claude.com/docs/en/manage-claude/data-residency",
	},
	"anthropic-aws": {
		residencyMode: "customer_selectable",
		executionRegions: ["global", "us"],
		dataRegions: null,
		zeroDataRetention: false,
		residencyNotes:
			"Claude Platform on AWS uses Anthropic-operated infrastructure. Inference defaults to global and can be pinned to US with inference_geo on supported models.",
		residencySourceUrl:
			"https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws",
	},
	"anthropic-aws-us": {
		residencyMode: "provider_managed",
		executionRegions: ["us"],
		dataRegions: null,
		zeroDataRetention: false,
		residencyNotes:
			"US-only inference offer for Claude Platform on AWS on supported 4.6+ models.",
		residencySourceUrl:
			"https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws",
	},
	"google-vertex": {
		residencyMode: "customer_selectable",
		executionRegions: null,
		dataRegions: null,
		zeroDataRetention: false,
		residencyNotes:
			"Vertex AI generative workloads run in the location or multi-region used for the request. The default gateway Vertex integration uses a single configured location and does not switch locations per request.",
		residencySourceUrl:
			"https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/data-residency",
	},
	"google-vertex-us": {
		residencyMode: "provider_managed",
		executionRegions: ["us"],
		dataRegions: ["us"],
		zeroDataRetention: false,
		residencyNotes: "Vertex AI processes inference in the US multi-region.",
		residencySourceUrl: "https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/data-residency",
	},
	"google-vertex-eu": {
		residencyMode: "provider_managed",
		executionRegions: ["eu"],
		dataRegions: ["eu"],
		zeroDataRetention: false,
		residencyNotes:
			"Modeled EU Vertex AI offer. ML processing occurs in the EU location or multi-region used for the request.",
		residencySourceUrl:
			"https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/data-residency",
	},
	tensorix: {
		residencyMode: "provider_managed",
		executionRegions: ["eu"],
		dataRegions: ["eu"],
		zeroDataRetention: true,
		residencyNotes: "EU-hosted infrastructure with zero data retention.",
		residencySourceUrl: "https://tensorx.ai/pricing/",
	},
};

const PROVIDER_MODEL_RESIDENCY_OVERRIDES: Record<string, ProviderResidencyOverride> = {};

const BEDROCK_PROFILE_RESIDENCY_SOURCE_URL =
	"https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html";

// Amazon Bedrock cross-Region inference profile prefixes and where they run.
// A geographic profile (`us.`, `eu.`, ...) keeps requests inside that
// geography; a `global.` profile can run in any commercial Region.
const BEDROCK_PROFILE_REGIONS: Record<string, string> = {
	us: "us",
	"us-gov": "us",
	eu: "eu",
	apac: "apac",
	jp: "jp",
	au: "au",
	global: "global",
};

/**
 * On Amazon Bedrock the model ID decides where a request runs, so a route on a
 * cross-Region inference profile carries the profile's geography. Plain model
 * IDs (Mantle or In-Region) keep the provider defaults.
 */
function bedrockProfileResidency(providerModelSlug: string): ProviderResidencyOverride | null {
	const prefix = /^([a-z-]+)\./.exec(providerModelSlug)?.[1];
	const region = prefix ? BEDROCK_PROFILE_REGIONS[prefix] : undefined;
	if (!region) return null;
	if (region === "global") {
		// "global" matches no regional requirement, so a residency-bound
		// request never lands on a profile that can leave its region.
		return {
			residencyMode: "provider_managed",
			executionRegions: ["global"],
			dataRegions: ["global"],
			residencyNotes: "Global cross-Region inference profile: requests can run in any commercial AWS Region.",
			residencySourceUrl: BEDROCK_PROFILE_RESIDENCY_SOURCE_URL,
		};
	}
	return {
		residencyMode: "provider_managed",
		executionRegions: [region],
		dataRegions: [region],
		residencyNotes: `Geographic cross-Region inference profile: requests stay within the ${region.toUpperCase()} geography.`,
		residencySourceUrl: BEDROCK_PROFILE_RESIDENCY_SOURCE_URL,
	};
}

function normalizeRegionList(value: string[] | null | undefined): string[] | null {
	if (!Array.isArray(value)) return null;
	const normalized = Array.from(
		new Set(
			value
				.map((entry) => String(entry ?? "").trim().toLowerCase())
				.filter(Boolean),
		),
	);
	return normalized.length > 0 ? normalized : null;
}

function mergeMetadata(
	base: ProviderResidencyMetadata,
	override: ProviderResidencyOverride | null | undefined,
): ProviderResidencyMetadata {
	if (!override) return base;
	return {
		residencyMode: override.residencyMode ?? base.residencyMode,
		executionRegions:
			normalizeRegionList(override.executionRegions) ?? base.executionRegions,
		dataRegions: normalizeRegionList(override.dataRegions) ?? base.dataRegions,
		zeroDataRetention: override.zeroDataRetention ?? base.zeroDataRetention,
		residencyNotes: override.residencyNotes ?? base.residencyNotes,
		residencySourceUrl: override.residencySourceUrl ?? base.residencySourceUrl,
	};
}

export function getProviderResidencyMetadata(args: {
	providerId: string;
	providerModelSlug?: string | null;
}): ProviderResidencyMetadata {
	const providerId = String(args.providerId ?? "").trim().toLowerCase();
	const providerModelSlug = String(args.providerModelSlug ?? "").trim().toLowerCase();
	const base =
		PROVIDER_RESIDENCY_DEFAULTS[providerId] ?? {
			residencyMode: "unknown",
			executionRegions: null,
			dataRegions: null,
			zeroDataRetention: false,
			residencyNotes: null,
			residencySourceUrl: null,
		};
	return mergeMetadata(base, getRouteResidencyOverride(args));
}

/**
 * Residency fixed by the route itself (its upstream model ID), as opposed to
 * the provider's defaults. Callers must apply it ahead of provider-level
 * regions from the catalogue, which describe the provider as a whole.
 */
export function getRouteResidencyOverride(args: {
	providerId: string;
	providerModelSlug?: string | null;
}): ProviderResidencyOverride | null {
	const providerId = String(args.providerId ?? "").trim().toLowerCase();
	const providerModelSlug = String(args.providerModelSlug ?? "").trim().toLowerCase();
	return (
		PROVIDER_MODEL_RESIDENCY_OVERRIDES[`${providerId}::${providerModelSlug}`] ??
		(providerId === "amazon-bedrock" ? bedrockProfileResidency(providerModelSlug) : null)
	);
}

function includesRegion(
	regions: string[] | null | undefined,
	requiredRegion: string | null | undefined,
): boolean {
	if (!requiredRegion) return true;
	const normalizedRequired = String(requiredRegion).trim().toLowerCase();
	if (!normalizedRequired) return true;
	if (!Array.isArray(regions) || regions.length === 0) return false;
	return regions.some((region) => region.toLowerCase() === normalizedRequired);
}

export function providerMeetsResidencyRequirement(
	metadata: ProviderResidencyMetadata,
	requirement: ResidencyRequirement,
): { ok: boolean; reason: string | null } {
	if (
		requirement.requiredExecutionRegion &&
		!includesRegion(metadata.executionRegions, requirement.requiredExecutionRegion)
	) {
		return { ok: false, reason: "execution_region_mismatch" };
	}
	if (
		requirement.requiredDataRegion &&
		!includesRegion(metadata.dataRegions, requirement.requiredDataRegion)
	) {
		return { ok: false, reason: "data_region_mismatch" };
	}
	if (requirement.requireZeroDataRetention) {
		if (metadata.zeroDataRetention !== true) {
			return { ok: false, reason: "zero_data_retention_unsupported" };
		}
	}
	if (requirement.requireTrustedExecution && metadata.trustedExecution !== true) {
		return { ok: false, reason: "trusted_execution_unsupported" };
	}
	return { ok: true, reason: null };
}
