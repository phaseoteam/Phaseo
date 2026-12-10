import type {
    PricingRule,
    ProviderModel,
    ProviderPricing,
} from "@/lib/fetchers/models/getModelPricing";
import {
    backgroundWindowHours,
    backgroundWindowPlan,
    isBackgroundWindowPlan,
    parseBackgroundCompletionWindows,
} from "@/lib/models/backgroundWindows";

const PLAN_ORDER = ["free", "standard", "priority", "ultrafast", "flex", "batch"] as const;

function normalizePlan(value: string | null | undefined): string {
    return String(value ?? "").trim().toLowerCase() || "standard";
}

function extractModelIdFromModelKey(modelKey: string): string {
    const firstColon = modelKey.indexOf(":");
    const lastColon = modelKey.lastIndexOf(":");
    if (firstColon < 0 || lastColon <= firstColon) return "";
    return modelKey.slice(firstColon + 1, lastColon).trim();
}

function getSiblingSuffixForPlan(plan: string): string | null {
    if (plan === "priority") return "-fast";
    if (plan === "ultrafast") return "-ultrafast";
    if (plan === "flex") return "-flex";
    return null;
}

function isSiblingModelIdForPlan(
    modelId: string | null | undefined,
    plan: string,
): boolean {
    const suffix = getSiblingSuffixForPlan(plan);
    if (!suffix) return false;
    return String(modelId ?? "").trim().toLowerCase().endsWith(suffix);
}

function buildProviderModelKey(model: ProviderModel): string {
    return `${model.api_provider_id}:${model.model_id}:${model.endpoint}`;
}

function getSiblingModelKeys(provider: ProviderPricing): Set<string> {
    return new Set(
        provider.provider_models
            .filter((model) =>
                isSiblingModelIdForPlan(model.model_id, "priority") ||
                isSiblingModelIdForPlan(model.model_id, "ultrafast") ||
                isSiblingModelIdForPlan(model.model_id, "flex"),
            )
            .map((model) => buildProviderModelKey(model)),
    );
}

function getExplicitPricingRulesForPlan(
    provider: ProviderPricing,
    normalizedPlan: string,
): PricingRule[] {
    const explicitRules = provider.pricing_rules.filter(
        (rule) => normalizePlan(rule.pricing_plan) === normalizedPlan,
    );
    if (normalizedPlan !== "standard" || explicitRules.length === 0) {
        return explicitRules;
    }

    const siblingModelKeys = getSiblingModelKeys(provider);
    if (!siblingModelKeys.size) return explicitRules;

    const baseModelRules = explicitRules.filter(
        (rule) => !siblingModelKeys.has(rule.model_key),
    );
    return baseModelRules.length > 0 ? baseModelRules : explicitRules;
}

function getDerivedSiblingPlanRules(
    provider: ProviderPricing,
    plan: string,
): PricingRule[] {
    const siblingModelKeys = new Set(
        provider.provider_models
            .filter((model) => isSiblingModelIdForPlan(model.model_id, plan))
            .map((model) => buildProviderModelKey(model)),
    );
    if (!siblingModelKeys.size) return [];

    return provider.pricing_rules.filter((rule) => {
        if (normalizePlan(rule.pricing_plan) !== "standard") return false;
        const ruleModelId = extractModelIdFromModelKey(rule.model_key);
        if (!isSiblingModelIdForPlan(ruleModelId, plan)) return false;
        return siblingModelKeys.has(rule.model_key);
    });
}

/** Each background window the provider's routes offer, by plan, with the routes that offer it. */
function getBackgroundWindowRoutes(
    provider: ProviderPricing,
): Map<string, { multiplier: number; routePrefixes: Set<string> }> {
    const plans = new Map<string, { multiplier: number; routePrefixes: Set<string> }>();
    for (const model of provider.provider_models) {
        const windows = parseBackgroundCompletionWindows(model.background_completion_windows);
        if (!windows) continue;
        const routePrefix = `${model.api_provider_id}:${model.model_id}:`;
        for (const { window, standard_multiplier } of windows.windows) {
            const plan = backgroundWindowPlan(window);
            const entry = plans.get(plan);
            // Routes of one provider share a window's discount; the first one listed wins on conflict.
            if (entry && entry.multiplier !== standard_multiplier) continue;
            const next = entry ?? { multiplier: standard_multiplier, routePrefixes: new Set<string>() };
            next.routePrefixes.add(routePrefix);
            plans.set(plan, next);
        }
    }
    return plans;
}

/** How far below Standard a background window is priced, in whole percent (30 for 0.7), or null. */
export function getBackgroundWindowDiscountPercent(
    provider: ProviderPricing,
    plan: string,
): number | null {
    const entry = getBackgroundWindowRoutes(provider).get(normalizePlan(plan));
    return entry ? Math.round((1 - entry.multiplier) * 100) : null;
}

/** The discount for each background window the provider offers, keyed by plan. */
export function getBackgroundWindowDiscountPercents(provider: ProviderPricing): Record<string, number> {
    return Object.fromEntries(
        [...getBackgroundWindowRoutes(provider).entries()].map(([plan, entry]) => [
            plan,
            Math.round((1 - entry.multiplier) * 100),
        ]),
    );
}

function scalePrice(value: number, multiplier: number): number {
    // 12 significant digits drop float noise such as 0.06999999999999999.
    return Number((value * multiplier).toPrecision(12));
}

/**
 * A background window's prices: the route's current Standard rules (every meter and context band,
 * with their match conditions) times the window's multiplier. Nothing is stored for these plans.
 */
function getDerivedBackgroundWindowRules(
    provider: ProviderPricing,
    plan: string,
): PricingRule[] {
    const entry = getBackgroundWindowRoutes(provider).get(plan);
    if (!entry) return [];
    return getExplicitPricingRulesForPlan(provider, "standard").flatMap((rule) => {
        const lastColon = rule.model_key.lastIndexOf(":");
        const prefix = lastColon > 0 ? rule.model_key.slice(0, lastColon + 1) : "";
        if (!entry.routePrefixes.has(prefix)) return [];
        const price = Number(rule.price_per_unit);
        if (!Number.isFinite(price)) return [];
        return [{
            ...rule,
            id: `${rule.id}:${plan}`,
            pricing_plan: plan,
            price_per_unit: scalePrice(price, entry.multiplier),
            time_windows: rule.time_windows?.map((timeWindow) => {
                const windowPrice = timeWindow.price_per_unit == null ? NaN : Number(timeWindow.price_per_unit);
                return Number.isFinite(windowPrice)
                    ? { ...timeWindow, price_per_unit: scalePrice(windowPrice, entry.multiplier) }
                    : timeWindow;
            }),
        }];
    });
}

export function getProviderPricingRulesForPlan(
    provider: ProviderPricing,
    plan: string,
): PricingRule[] {
    const normalizedPlan = normalizePlan(plan);
    const explicitRules = getExplicitPricingRulesForPlan(provider, normalizedPlan);
    if (explicitRules.length > 0) return explicitRules;

    if (normalizedPlan === "priority" || normalizedPlan === "ultrafast" || normalizedPlan === "flex") {
        return getDerivedSiblingPlanRules(provider, normalizedPlan);
    }
    if (isBackgroundWindowPlan(normalizedPlan)) {
        return getDerivedBackgroundWindowRules(provider, normalizedPlan);
    }

    return [];
}

export function hasPricingForPlan(provider: ProviderPricing, plan: string): boolean {
    return getProviderPricingRulesForPlan(provider, plan).length > 0;
}

export function getProviderAvailablePlans(provider: ProviderPricing): string[] {
    const set = new Set<string>();
    for (const rule of provider.pricing_rules) {
        set.add(normalizePlan(rule.pricing_plan));
    }
    if (!set.has("priority") && getDerivedSiblingPlanRules(provider, "priority").length > 0) {
        set.add("priority");
    }
    if (!set.has("ultrafast") && getDerivedSiblingPlanRules(provider, "ultrafast").length > 0) {
        set.add("ultrafast");
    }
    if (!set.has("flex") && getDerivedSiblingPlanRules(provider, "flex").length > 0) {
        set.add("flex");
    }
    for (const plan of getBackgroundWindowRoutes(provider).keys()) {
        if (getDerivedBackgroundWindowRules(provider, plan).length > 0) set.add(plan);
    }
    const ordered = PLAN_ORDER.filter((plan) => set.has(plan));
    // Background windows follow Batch, shortest window first.
    const backgroundWindows = Array.from(set)
        .filter((plan) => isBackgroundWindowPlan(plan))
        .sort((a, b) => (backgroundWindowHours(a) ?? 0) - (backgroundWindowHours(b) ?? 0));
    const extras = Array.from(set)
        .filter((plan) => !PLAN_ORDER.includes(plan as never) && !isBackgroundWindowPlan(plan))
        .sort();
    const plans = [...ordered, ...backgroundWindows, ...extras];
    return plans.length > 0 || provider.provider_models.length === 0 ? plans : ["standard"];
}

export function getProviderPlanComparisonBase(
    availablePlans: string[],
    fallbackPlan: string,
): string {
    const standardPlan = availablePlans.find(
        (plan) => normalizePlan(plan) === "standard",
    );
    if (standardPlan) return standardPlan;

    const normalizedFallback = normalizePlan(fallbackPlan);
    return (
        availablePlans.find(
            (plan) => normalizePlan(plan) === normalizedFallback,
        ) ??
        availablePlans[0] ??
        normalizedFallback
    );
}

export function hasSelectedAlternativeServiceTier(
    selectedPlan: string,
    comparisonBasePlan: string,
): boolean {
    return normalizePlan(selectedPlan) !== normalizePlan(comparisonBasePlan);
}

export function getProviderModelScopeForPlan(
    provider: ProviderPricing,
    plan: string,
): ProviderPricing["provider_models"] {
    const planRules = getProviderPricingRulesForPlan(provider, plan);
    if (!planRules.length) return provider.provider_models;
    const planModelKeys = new Set(planRules.map((rule) => rule.model_key));
    const matchingProviderModels = provider.provider_models.filter((model) =>
        planModelKeys.has(buildProviderModelKey(model)),
    );
    // A background window runs on Standard processing, so it describes the Standard route.
    const scopeTier = isBackgroundWindowPlan(normalizePlan(plan)) ? "standard" : normalizePlan(plan);
    const tierModels = matchingProviderModels.filter(
        (model) => model.service_tier != null && normalizePlan(model.service_tier) === scopeTier,
    );
    if (tierModels.length > 0) return tierModels;
    return matchingProviderModels.length > 0
        ? matchingProviderModels
        : provider.provider_models;
}

export function isProviderVisibleForPlan(provider: ProviderPricing, plan: string): boolean {
    if (!provider.pricing_rules.length) return provider.provider_models.length > 0;
    return hasPricingForPlan(provider, plan);
}
