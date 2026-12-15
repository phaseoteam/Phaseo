import type { ProviderInfo, ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import { formatProviderOfferDisplayName } from "@/lib/providers/providerOffers";
import { getProviderServiceTierLabel } from "./providerServiceTierLabel";
import { getServiceTierVisualPlan, isBackgroundWindowPlan } from "@/lib/models/backgroundWindows";
import { normalizeGatewayStatusValue, type CanonicalGatewayStatus } from "./providerGatewayStatus";

export function getProviderListingCategory(provider: ProviderInfo, status: CanonicalGatewayStatus): "routable" | "preview" | "inactive" | "external" {
    // Catalogue identity remains external even when an offer has a preview lifecycle.
    if (normalizeGatewayStatusValue(provider.status) === "external" || status === "external") return "external";
    if (["active", "deranked"].includes(status)) return "routable";
    if (["coming_soon", "internal_testing"].includes(status)) return "preview";
    return "inactive";
}

// An external provider that Phaseo cannot route to is shown only as "available there":
// its data policy and regions describe a platform Phaseo never sends requests to.
export function isExternalListing(provider: ProviderPricing): boolean {
    return normalizeGatewayStatusValue(provider.provider.status) === "external" &&
        !provider.provider_models.some((providerModel) => providerModel.is_active_gateway);
}

export function getProviderRoutePresentation(provider: ProviderInfo, plan = "standard", nameOverride?: string) {
    const id = provider.api_provider_id.toLowerCase();
    const region = id.endsWith("-eu") ? "eu" : id.endsWith("-us") ? "us" : null;
    let name = nameOverride || formatProviderOfferDisplayName({
        providerId: provider.api_provider_id,
        providerName: provider.api_provider_name || provider.api_provider_id,
        offerLabel: provider.offer_label,
        offerScope: provider.offer_scope,
    });
    if (region) name = name.replace(/\s*\((?:EU|US)\)$/i, "");
    const semanticPlan = getServiceTierVisualPlan(plan);
    const tier = semanticPlan !== "standard" && semanticPlan !== "free"
        ? getProviderServiceTierLabel(provider.service_tier_labels, plan) ?? (semanticPlan === "priority" ? "Fast" : plan.replace(/[_-]+/g, " ").replace(/\b\w/g, character => character.toUpperCase()))
        : null;
    return { name, region, tier };
}

export function isSelectableServiceTier(plan: string): boolean {
    return ["priority", "ultrafast", "flex", "batch"].includes(getServiceTierVisualPlan(plan)) || isBackgroundWindowPlan(plan);
}

// These sections describe route variants, not live health or availability.
export function isProviderRouteVariant(provider: ProviderInfo, plan: string) {
    // Claude Platform on AWS is an Anthropic-operated platform, not a regional route.
    if (provider.api_provider_id === "anthropic-aws" && !isSelectableServiceTier(plan)) return false;
    return provider.offer_scope === "regional" ||
        provider.offer_scope === "specialized" ||
        getProviderRoutePresentation(provider).region !== null ||
        isSelectableServiceTier(plan);
}
