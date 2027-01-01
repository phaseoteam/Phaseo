// Purpose: Catalogue loader for model listings.
// Why: Keeps /models route handler slim and reusable.
// How: Pulls model metadata, providers, capabilities, and pricing summaries.

import { getSupabaseAdmin } from "@/runtime/env";
import { tieredRead } from "@core/tiered-cache";
import { readProviderCatalogTier } from "@core/serviceTiers";
import type { Endpoint } from "@core/types";
import {
    normalizeCapabilityStatus,
    normalizeProviderStatus,
    normalizeRoutingStatus,
} from "@pipeline/before/context.shared";

type ProviderModelRow = {
    provider_api_model_id: string | null;
    provider_id: string | null;
    // Real provider slug, kept when a stealth route replaces `provider_id`.
    source_provider_id?: string | null;
    api_model_id: string | null;
    model_id: string | null;
    provider_model_slug?: string | null;
    is_stealth?: boolean | null;
    is_active_gateway: boolean | null;
    routing_status?: string | null;
    input_modalities?: unknown;
    output_modalities?: unknown;
    effective_from?: string | null;
    effective_to?: string | null;
    external_routing_override?: boolean;
};

export const STEALTH_PROVIDER_IDENTITY = "stealth";

export function publicCatalogueProviderRoute(row: ProviderModelRow): ProviderModelRow {
    if (row.is_stealth !== true) return row;
    const modelId = row.model_id ?? row.api_model_id;
    return {
        ...row,
        provider_id: STEALTH_PROVIDER_IDENTITY,
        provider_model_slug: modelId ?? null,
    };
}

type CapabilityRow = {
    provider_api_model_id: string | null;
    capability_id: string | null;
    status?: string | null;
    params?: unknown;
    effective_from?: string | null;
    effective_to?: string | null;
};

type PricingRuleRow = {
    model_key: string | null;
    capability_id: string | null;
    pricing_plan?: string | null;
    meter: string | null;
    unit: string | null;
    unit_size: number | string | null;
    price_per_unit: number | string | null;
    currency: string | null;
    effective_from?: string | null;
    effective_to?: string | null;
};

type PricingSkuRow = {
    sku_id: string;
    provider_model_id: string;
    operation: string;
    service_tier_slug: string | null;
    status?: string | null;
    currency: string | null;
    effective_from: string | null;
    effective_to: string | null;
    metadata: unknown;
    description: string | null;
};

/** Active and inside its effective window, whatever its service tier. */
export function isCurrentPricingSku(
    sku: Pick<PricingSkuRow, "status" | "effective_from" | "effective_to">,
    nowMs = Date.now(),
): boolean {
    if (sku.status && sku.status !== "active") return false;
    const effectiveFrom = sku.effective_from ? Date.parse(sku.effective_from) : Number.NaN;
    if (Number.isFinite(effectiveFrom) && effectiveFrom > nowMs) return false;
    const effectiveTo = sku.effective_to ? Date.parse(sku.effective_to) : Number.NaN;
    if (Number.isFinite(effectiveTo) && effectiveTo <= nowMs) return false;
    return true;
}

/**
 * Whether `loadPriceCard` (pipeline/pricing/loader.ts) turns this SKU into
 * price rules: active, inside its effective window and priced in USD (wallet
 * debits are USD; foreign-currency quotes are not executable). `status`,
 * `currency` and `effective_from` are NOT NULL in the database, so the lenient
 * null handling of `isCurrentPricingSku` matches the loader's SQL filters.
 * The loader also needs at least one billable meter with a finite price;
 * callers check that against the meter rows.
 */
export function isExecutablePricingSku(
    sku: Pick<PricingSkuRow, "status" | "currency" | "effective_from" | "effective_to">,
    nowMs = Date.now(),
): boolean {
    return sku.currency === "USD" && isCurrentPricingSku(sku, nowMs);
}

/** Meter the loader prices: billable (filtered in the query) with a finite price. */
function isExecutablePricingMeter(meter: Pick<PricingMeterRow, "price_nanos">): boolean {
    return Number.isFinite(Number(meter.price_nanos));
}

/**
 * Pricing plan of a SKU tier, as the loader and tier routing read it:
 * lower-cased, null and blank mean "standard", and "fast" means "priority".
 */
function normalizePricingPlan(tier: string | null | undefined): string {
    const plan = tier?.trim().toLowerCase() || "standard";
    return plan === "fast" ? "priority" : plan;
}

/** Pricing plan of a pricing SKU; null and blank mean "standard", "fast" means "priority". */
export function pricingSkuServiceTier(sku: Pick<PricingSkuRow, "service_tier_slug">): string {
    return normalizePricingPlan(sku.service_tier_slug);
}

export function isCurrentStandardPricingSku(
    sku: Pick<PricingSkuRow, "status" | "service_tier_slug" | "effective_from" | "effective_to">,
    nowMs = Date.now(),
): boolean {
    return pricingSkuServiceTier(sku) === "standard" && isCurrentPricingSku(sku, nowMs);
}

export const OFFER_SERVICE_TIERS = ["flex", "priority", "standard", "ultrafast"] as const;
export type OfferServiceTier = (typeof OFFER_SERVICE_TIERS)[number];

const NON_STANDARD_OFFER_TIERS = ["priority", "ultrafast", "flex"] as const;

// Pricing plans that make a route unusable without an explicit `service_tier`;
// mirrors `requiresExplicitServiceTier` in pipeline/pricing/service-tiers.ts.
const EXPLICIT_ONLY_PRICING_PLANS = new Set(["priority", "ultrafast", "flex", "batch"]);

/**
 * Service tiers one provider route serves for one operation. Mirrors
 * `applyServiceTierRouting` in pipeline/before/serviceTierRouting.ts. `skuTiers`
 * must hold only executable SKUs (see `isExecutablePricingSku`, plus a billable
 * meter), the ones `loadPriceCard` turns into price rules:
 * - standard: no executable SKUs, or at least one outside the explicit-only plans;
 * - priority, ultrafast, flex: an executable SKU priced on that plan;
 * - Mistral priority also needs a `service_tier`/`serviceTier` route capability param;
 * - a route catalogued as one tier (`params.service_tier.provider_catalog`) offers only that tier.
 * Hidden `-fast`/`-flex`/`-ultrafast` sibling routes are not considered.
 * Returns tiers in alphabetical order.
 */
export function deriveOfferServiceTiers(args: {
    providerId: string | null | undefined;
    skuTiers: Iterable<string> | null | undefined;
    capabilityParams: unknown;
}): OfferServiceTier[] {
    const skuTiers = new Set(Array.from(args.skuTiers ?? [], normalizePricingPlan));
    const params = args.capabilityParams && typeof args.capabilityParams === "object" && !Array.isArray(args.capabilityParams)
        ? args.capabilityParams as Record<string, unknown>
        : {};
    const tiers = new Set<OfferServiceTier>();
    if (skuTiers.size === 0 || Array.from(skuTiers).some((tier) => !EXPLICIT_ONLY_PRICING_PLANS.has(tier))) {
        tiers.add("standard");
    }
    for (const tier of NON_STANDARD_OFFER_TIERS) {
        if (skuTiers.has(tier)) tiers.add(tier);
    }

    const catalogTier = readProviderCatalogTier(params);
    if (catalogTier) {
        // The gateway skips the Mistral check for catalogued routes but still
        // requires pricing on the catalogued tier.
        const plan = catalogTier.name === "fast" ? "priority" : catalogTier.name;
        return Array.from(tiers).filter((tier) => tier === plan);
    }

    const providerId = String(args.providerId ?? "").trim().toLowerCase();
    if ((providerId === "mistral" || providerId === "mistral-eu" || providerId === "mistral-zdr") && !("service_tier" in params || "serviceTier" in params)) {
        tiers.delete("priority");
    }
    return Array.from(tiers).sort((a, b) => a.localeCompare(b));
}

export function mergeOfferServiceTiers(
    ...lists: Array<readonly OfferServiceTier[] | null | undefined>
): OfferServiceTier[] {
    return Array.from(new Set(lists.flatMap((list) => list ?? []))).sort((a, b) => a.localeCompare(b));
}

function routeOperationKey(providerModelId: string | null | undefined, operation: string | null | undefined): string {
    return `${providerModelId ?? ""}\u0000${operation ?? ""}`;
}

type PricingMeterRow = {
    sku_meter_id: string;
    sku_id: string;
    meter_key: string;
    unit: string;
    unit_quantity: number | string;
    price_nanos: number | string;
    meter_order: number | null;
    metadata: unknown;
};

type ModelDetailRow = {
    model_slug: string | null;
    detail_name: string | null;
    detail_value: unknown;
};

type ProviderDetails = {
    api_provider_id: string;
    api_provider_name: string | null;
    link: string | null;
    country_code: string | null;
    status: string | null;
    routing_status: string | null;
    routable: boolean;
    execution_regions: string[];
    data_regions: string[];
    trusted_execution: boolean;
};

type OrganisationDetails = {
    organisation_id: string | null;
    name: string | null;
    country_code: string | null;
    colour: string | null;
};

type CatalogueProvider = {
    api_provider_id: string;
    api_provider_name: string | null;
    link: string | null;
    country_code: string | null;
    execution_regions: string[];
    data_regions: string[];
    trusted_execution: boolean;
    endpoints: Endpoint[];
    provider_model_slug: string | null;
    is_active_gateway: boolean;
    availability_status: "active" | "coming_soon" | "inactive";
    availability_reason:
        | "active"
        | "preview_only"
        | "gated"
        | "access_limited"
        | "region_limited"
        | "project_limited"
        | "paused"
        | "soft_blocked"
        | "deranked"
        | "internal_testing"
        | "scheduled"
        | "coming_soon"
        | "provider_disabled"
        | "model_disabled"
        | "capability_disabled"
        | "provider_not_ready"
        | "provider_inactive"
        | "inactive"
        | "retired";
    provider_status:
        | "active"
        | "beta"
        | "alpha"
        | "external"
        | "not_ready"
        | "gated"
        | "access_limited"
        | "region_limited"
        | "project_limited"
        | "paused"
        | "soft_blocked";
    provider_routing_status: "active" | "deranked" | "disabled";
    model_routing_status: "active" | "deranked" | "disabled";
    capability_status:
        | "active"
        | "coming_soon"
        | "deranked"
        | "disabled"
        | "internal_testing";
    input_modalities: string[];
    output_modalities: string[];
    effective_from: string | null;
    effective_to: string | null;
    params: string[];
    params_detail: SupportedParamDetails;
    service_tiers: OfferServiceTier[];
    /** The route (v2 provider_model_id) this entry comes from; internal, for /models/me. */
    route_id: string | null;
};

export type SupportedParamDetail = Record<string, unknown>;
export type SupportedParamDetails = Record<string, SupportedParamDetail>;

export type ProviderInfo = {
    api_provider_id: string;
    api_provider_name: string | null;
    execution_regions: string[];
    data_regions: string[];
    /** Runs requests in a hardware-attested trusted execution environment. Absent in catalogues cached before it existed. */
    trusted_execution?: boolean;
    provider_model_slug: string | null;
    is_active_gateway: boolean;
    availability_status: "active" | "coming_soon" | "inactive";
    availability_reason:
        | "active"
        | "preview_only"
        | "gated"
        | "access_limited"
        | "region_limited"
        | "project_limited"
        | "paused"
        | "soft_blocked"
        | "deranked"
        | "internal_testing"
        | "scheduled"
        | "coming_soon"
        | "provider_disabled"
        | "model_disabled"
        | "capability_disabled"
        | "provider_not_ready"
        | "provider_inactive"
        | "inactive"
        | "retired";
    provider_status:
        | "active"
        | "beta"
        | "alpha"
        | "external"
        | "not_ready"
        | "gated"
        | "access_limited"
        | "region_limited"
        | "project_limited"
        | "paused"
        | "soft_blocked";
    provider_routing_status: "active" | "deranked" | "disabled";
    model_routing_status: "active" | "deranked" | "disabled";
    capability_status:
        | "active"
        | "coming_soon"
        | "deranked"
        | "disabled"
        | "internal_testing";
    effective_from: string | null;
    effective_to: string | null;
    endpoints: Endpoint[];
    input_modalities: string[];
    output_modalities: string[];
    params: string[];
    params_detail: SupportedParamDetails;
    /** Absent on catalogue objects cached before the field existed; read it as ["standard"]. */
    service_tiers?: OfferServiceTier[];
    /**
     * The route (v2 provider_model_id) behind each endpoint. Internal: /models/me reads each route's effective data
     * policy by it, as the request pipeline does; the listing never serialises it.
     */
    route_id_by_endpoint?: Record<string, string | null>;
};

export type PricingMeterSummary = {
    provider_id: string;
    unit: string;
    unit_size: number;
    price_per_unit: string;
    currency: string | null;
};

export type PricingSummary = {
    pricing_plan: "standard";
    meters: Record<string, PricingMeterSummary | null>;
};

export type CatalogueModel = {
    model_id: string;
    base_model_id: string;
    variant_kind: string;
    previous_model_id: string | null;
    replacement_model_id: string | null;
    name: string | null;
    description: string | null;
    release_date: string | null;
    deprecation_date: string | null;
    retirement_date: string | null;
    status: string | null;
    organisation_id: string | null;
    organisation_name: string | null;
    organisation_colour: string | null;
    aliases: string[];
    endpoints: Endpoint[];
    input_types: string[];
    output_types: string[];
    details: Record<string, unknown>;
    providers: ProviderInfo[];
    provider_endpoint_capabilities: Record<string, Record<string, ProviderInfo>>;
    supported_params: string[];
    supported_params_detail: SupportedParamDetails;
    top_provider: string | null;
    pricing: PricingSummary;
    provider_pricing: Record<string, PricingSummary>;
    provider_endpoint_pricing: Record<string, Record<string, PricingSummary>>;
    availability: {
        status: "active" | "coming_soon" | "inactive" | "not_listed";
        provider_count: number;
        active_provider_count: number;
        coming_soon_provider_count: number;
        inactive_provider_count: number;
    };
};

export type CatalogueFilters = {
    batchOnly?: boolean;
    modelIds?: string[];
    endpoints?: string[];
    providerIds?: string[];
    providerStatuses?: string[];
    providerRoutingStatuses?: string[];
    modelRoutingStatuses?: string[];
    capabilityStatuses?: string[];
    organisationIds?: string[];
    inputTypes?: string[];
    outputTypes?: string[];
    params?: string[];
    statuses?: string[];
    providerAvailabilityStatuses?: string[];
    providerAvailabilityReasons?: string[];
    availability?: "active" | "all";
    region?: "eu" | "us";
    textOnly?: boolean;
};

const PRICING_METERS = [
    "input_tokens",
    "input_characters",
    "input_text_bytes",
    "input_text_tokens",
    "input_image_tokens",
    "input_image",
    "input_video_tokens",
    "input_audio_tokens",
    "input_audio_seconds",
    "output_tokens",
    "output_text_tokens",
    "output_image_tokens",
    "output_image",
    "output_audio_tokens",
    "output_audio_seconds",
    "web_search",
    "implicit_cached_input_text_tokens",
    "cached_read_text_tokens",
    "cached_write_text_tokens",
    "cached_write_text_tokens_5m",
    "cached_write_text_tokens_1h",
];

const TOP_PROVIDER_METERS = [
    ["input_tokens", "input_text_tokens"],
    ["output_tokens", "output_text_tokens"],
] as const;

function toStringArray(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value
            .map((item) => (typeof item === "string" ? item.trim() : String(item)))
            .filter((item) => item.length > 0);
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (!trimmed) return [];
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            const inner = trimmed.slice(1, -1);
            if (!inner) return [];
            return inner
                .split(",")
                .map((part) => part.trim().replace(/^"|"$/g, ""))
                .filter((part) => part.length > 0);
        }
        return trimmed
            .split(/[,\s]+/)
            .map((part) => part.trim())
            .filter((part) => part.length > 0);
    }
    return [];
}

export function providerMatchesCatalogueRegion(
	provider: Pick<ProviderInfo, "execution_regions" | "data_regions">,
	region: "eu" | "us",
): boolean {
	return provider.execution_regions.includes(region) && provider.data_regions.includes(region);
}

function parseEffectiveDate(value: unknown): Date | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;

    const normalized = /^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(trimmed)
        ? `${trimmed}Z`
        : trimmed;
    const parsed = new Date(normalized);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function withinEffectiveWindow(
    effectiveFrom: string | null | undefined,
    effectiveTo: string | null | undefined,
    now: Date
): boolean {
    const from = parseEffectiveDate(effectiveFrom);
    const to = parseEffectiveDate(effectiveTo);
    if (from && Number.isFinite(from.getTime()) && now < from) return false;
    if (to && Number.isFinite(to.getTime()) && now >= to) return false;
    return true;
}

function isExpiredEffectiveWindow(
    effectiveTo: string | null | undefined,
    now: Date
): boolean {
    const to = parseEffectiveDate(effectiveTo);
    return Boolean(to && Number.isFinite(to.getTime()) && now >= to);
}

function isFutureEffectiveWindow(
    effectiveFrom: string | null | undefined,
    now: Date
): boolean {
    const from = parseEffectiveDate(effectiveFrom);
    return Boolean(from && Number.isFinite(from.getTime()) && now < from);
}

function toParamsList(value: unknown): string[] {
    const detailed = toParamsDetail(value);
    const detailedKeys = Object.keys(detailed);
    if (detailedKeys.length > 0) {
        return detailedKeys.sort((a, b) => a.localeCompare(b));
    }
    if (Array.isArray(value)) {
        return value
            .map((item) => (typeof item === "string" ? item.trim() : String(item)))
            .filter((item) => item.length > 0);
    }
    if (value && typeof value === "object") {
        return Object.keys(value as Record<string, unknown>);
    }
    return toStringArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function toParamNameList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter((item) => item.length > 0);
}

function normalizeParamArrayEntry(entry: unknown): { name: string; detail: unknown } | null {
    if (typeof entry === "string") {
        const name = entry.trim();
        return name ? { name, detail: true } : null;
    }
    if (!isPlainObject(entry)) return null;
    const rawName = entry.param_id ?? entry.name ?? entry.id;
    if (typeof rawName !== "string") return null;
    const name = rawName.trim();
    if (!name) return null;
    const detail = { ...entry };
    delete detail.param_id;
    delete detail.name;
    delete detail.id;
    return { name, detail };
}

function toSerializableParamValue(value: unknown): unknown {
    if (value == null) return null;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) {
        return value
            .map((item) => toSerializableParamValue(item))
            .filter((item) => item !== null && item !== undefined);
    }
    if (!isPlainObject(value)) return String(value);
    return Object.fromEntries(
        Object.entries(value)
            .map(([key, entry]) => [key, toSerializableParamValue(entry)] as const)
            .filter(([, entry]) => entry !== null && entry !== undefined)
    );
}

function normalizeParamDetail(name: string, value: unknown): SupportedParamDetail | null {
    if (!name.trim()) return null;
    if (typeof value === "boolean") return { supported: value };
    if (Array.isArray(value)) {
        return { supported: true, values: value.map(toSerializableParamValue).filter((entry) => entry != null) };
    }
    if (isPlainObject(value)) {
        const detail = toSerializableParamValue(value);
        if (!isPlainObject(detail)) return { supported: true };
        return {
            supported: true,
            ...detail,
        };
    }
    if (value == null) return { supported: true };
    return { supported: true, default: toSerializableParamValue(value) };
}

function addParamDetail(target: SupportedParamDetails, name: string, value: unknown): void {
    const normalized = normalizeParamDetail(name, value);
    if (!normalized) return;
    const current = target[name];
    target[name] = current ? mergeParamDetail(current, normalized) : normalized;
}

function mergeParamDetail(a: SupportedParamDetail, b: SupportedParamDetail): SupportedParamDetail {
    const merged: SupportedParamDetail = { ...a, ...b };
    const values = [
        ...(Array.isArray(a.values) ? a.values : []),
        ...(Array.isArray(b.values) ? b.values : []),
    ];
    if (values.length > 0) {
        const unique = values.every((value) => typeof value === "string")
            ? Array.from(new Set(values))
            : Array.from(new Set(values.map((value) => JSON.stringify(value)))).map((value) => JSON.parse(value));
        merged.values = unique.sort((left, right) => String(left).localeCompare(String(right)));
    }
    const providers = [
        ...(Array.isArray(a.providers) ? a.providers : []),
        ...(Array.isArray(b.providers) ? b.providers : []),
    ].filter((provider): provider is string => typeof provider === "string" && provider.length > 0);
    if (providers.length > 0) {
        merged.providers = Array.from(new Set(providers)).sort((left, right) => left.localeCompare(right));
    }
    return merged;
}

export function mergeParamDetails(...items: Array<SupportedParamDetails | undefined | null>): SupportedParamDetails {
    const out: SupportedParamDetails = {};
    for (const item of items) {
        if (!item) continue;
        for (const [name, detail] of Object.entries(item)) {
            out[name] = out[name] ? mergeParamDetail(out[name], detail) : { ...detail };
        }
    }
    return out;
}

export function withProviderOnParamDetails(details: SupportedParamDetails, providerId: string): SupportedParamDetails {
    return Object.fromEntries(
        Object.entries(details).map(([name, detail]) => [
            name,
            mergeParamDetail(detail, { providers: [providerId] }),
        ])
    );
}

function paramDetailAliases(detail: SupportedParamDetail | undefined): string[] {
    const aliases = detail?.aliases;
    if (!Array.isArray(aliases)) return [];
    return aliases
        .map((alias) => (typeof alias === "string" ? alias.trim() : ""))
        .filter((alias) => alias.length > 0);
}

export function providerEntrySupportsParam(entry: Pick<CatalogueProvider, "params" | "params_detail">, param: string): boolean {
    if (entry.params.includes(param)) return true;
    return Object.entries(entry.params_detail).some(([name, detail]) =>
        name === param || paramDetailAliases(detail).includes(param)
    );
}

function toParamsDetail(value: unknown): SupportedParamDetails {
    const out: SupportedParamDetails = {};
    if (Array.isArray(value)) {
        for (const entry of value) {
            const normalized = normalizeParamArrayEntry(entry);
            if (!normalized) continue;
            addParamDetail(out, normalized.name, normalized.detail);
        }
        return out;
    }
    if (typeof value === "string") {
        for (const name of toStringArray(value)) addParamDetail(out, name, true);
        return out;
    }
    if (!isPlainObject(value)) return out;

    const request = isPlainObject(value.request) ? value.request : null;
    for (const name of toParamNameList(request?.allowlist ?? request?.params)) {
        addParamDetail(out, name, true);
    }
    for (const name of toParamNameList(value.params)) {
        addParamDetail(out, name, true);
    }

    for (const [name, detail] of Object.entries(value)) {
        if (name === "request" || (name === "params" && Array.isArray(detail))) continue;
        addParamDetail(out, name, detail);
    }
    return out;
}

function parseDate(value: string | null): number | null {
    if (!value) return null;
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return null;
    return parsed;
}

function compareModels(a: CatalogueModel, b: CatalogueModel): number {
    const aPrimary = parseDate(a.release_date) ?? Number.NEGATIVE_INFINITY;
    const bPrimary = parseDate(b.release_date) ?? Number.NEGATIVE_INFINITY;
    if (aPrimary !== bPrimary) {
        return bPrimary - aPrimary;
    }
    const aName = (a.name ?? "").toLocaleLowerCase();
    const bName = (b.name ?? "").toLocaleLowerCase();
    if (aName !== bName) {
        return aName.localeCompare(bName);
    }
    return a.model_id.localeCompare(b.model_id);
}

function normalizeStringSet(values?: string[]): string[] | undefined {
    if (!values || !values.length) return undefined;
    const normalized = Array.from(new Set(values.map((value) => value.trim()).filter((value) => value.length > 0)));
    return normalized.length ? normalized : undefined;
}

const ENDPOINT_ALIASES: Record<string, string[]> = {
    "chat.completions": ["chat.completions", "chat/completions"],
    "chat/completions": ["chat/completions", "chat.completions"],
    "audio.speech": ["audio.speech", "audio/speech"],
    "audio/speech": ["audio/speech", "audio.speech"],
    "video.generation": ["video.generation", "video.generate", "video.generations", "videos", "/v1/videos"],
    "video.generate": ["video.generate", "video.generation", "video.generations", "videos", "/v1/videos"],
    "video.generations": ["video.generations", "video.generation", "video.generate", "videos", "/v1/videos"],
    "videos": ["videos", "/v1/videos", "video.generation", "video.generate", "video.generations"],
    "/v1/videos": ["/v1/videos", "videos", "video.generation", "video.generate", "video.generations"],
    "batch": ["batch", "batches", "/v1/batches"],
    "batches": ["batches", "batch", "/v1/batches"],
    "/v1/batches": ["/v1/batches", "batch", "batches"],
};

function expandEndpointAliases(endpoint: string): string[] {
    const normalized = endpoint.trim().toLowerCase();
    if (!normalized) return [];
    const aliases = ENDPOINT_ALIASES[normalized] ?? [];
    return Array.from(new Set([normalized, ...aliases]));
}

function expandEndpointFilters(endpoints?: string[]): Set<string> | null {
    const normalized = normalizeStringSet(endpoints);
    if (!normalized?.length) return null;
    return new Set(normalized.flatMap(expandEndpointAliases));
}

function matchesEndpointFilter(endpoint: string, filter: Set<string> | null): boolean {
    if (!filter) return true;
    return expandEndpointAliases(endpoint).some((candidate) => filter.has(candidate));
}

function toNormalizedStatus(value: string | null | undefined): string | null {
    if (!value) return null;
    const normalized = value.trim().toLowerCase();
    return normalized.length > 0 ? normalized : null;
}

const COMING_SOON_CAPABILITIES = new Set([
	"video.edit",
]);

function normalizeCapabilityStatusForPublicCatalogue(
    capabilityId: string | null | undefined,
    rawStatus: string | null | undefined
):
    | "active"
    | "coming_soon"
    | "deranked"
    | "disabled"
    | "internal_testing" {
    const normalized = normalizeCapabilityStatus(rawStatus);
    if (capabilityId && COMING_SOON_CAPABILITIES.has(capabilityId.trim().toLowerCase())) {
        return "coming_soon";
    }
    return normalized;
}

function matchesRequestedStatus(args: {
    requestedStatus: string;
    modelStatus: string | null;
    deprecationDate: string | null;
    retirementDate: string | null;
}): boolean {
    const requested = args.requestedStatus.trim().toLowerCase();
    const modelStatus = toNormalizedStatus(args.modelStatus);
    const now = Date.now();

    const retirementAt = parseDate(args.retirementDate);
    if (retirementAt !== null && retirementAt <= now) {
        return requested === "retired";
    }

    const deprecationAt = parseDate(args.deprecationDate);
    if (deprecationAt !== null && deprecationAt <= now) {
        return requested === "deprecated";
    }

    if (requested === "active") {
        if (!modelStatus) return true;
        return modelStatus === "active" || modelStatus === "available";
    }

    return modelStatus === requested;
}

/** PostgREST returns at most this many rows per request; larger reads must page. */
export const CATALOGUE_PAGE_SIZE = 1000;

/** A primary-key column, and the field it appears under when the select aliases it. */
export type CatalogueKey = { column: string; field?: string };

type PageQuery<T> = PromiseLike<{ data: T[] | null; error: { message?: string } | null }> & {
    order(column: string): PageQuery<T>;
    gt(column: string, value: unknown): PageQuery<T>;
    or(filters: string): PageQuery<T>;
    limit(count: number): PageQuery<T>;
};

/** Quotes a value for a PostgREST logical filter, where commas, dots and brackets are reserved. */
function filterValue(value: unknown): string {
    return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Reads every row of a query in primary-key order, one page past the last key
 * at a time. A single read stops silently at the PostgREST row cap (which once
 * dropped every model past the first thousand), and offset paging can skip a
 * row when an earlier one is deleted mid-read; a key cursor does neither.
 */
export async function selectAllRows<T>(label: string, keys: readonly CatalogueKey[], build: () => PageQuery<T>): Promise<T[]> {
    if (keys.length < 1 || keys.length > 2) throw new Error("selectAllRows supports one or two key columns.");
    const rows: T[] = [];
    let last: Record<string, unknown> | undefined;
    for (;;) {
        let query = build();
        for (const key of keys) query = query.order(key.column);
        if (last) {
            const [first, second] = keys.map((key) => ({ column: key.column, value: last![key.field ?? key.column] }));
            query = second
                ? query.or(`${first.column}.gt.${filterValue(first.value)},and(${first.column}.eq.${filterValue(first.value)},${second.column}.gt.${filterValue(second.value)})`)
                : query.gt(first.column, first.value);
        }
        const { data, error } = await query.limit(CATALOGUE_PAGE_SIZE);
        if (error) throw new Error(`Failed to load ${label}: ${error.message || "unknown error"}`);
        rows.push(...(data ?? []));
        if (!data || data.length < CATALOGUE_PAGE_SIZE) return rows;
        last = data[data.length - 1] as Record<string, unknown>;
    }
}

function chunkArray<T>(values: T[], size: number): T[][] {
    if (!values.length) return [];
    const chunkSize = Math.max(1, Math.floor(size));
    const chunks: T[][] = [];
    for (let i = 0; i < values.length; i += chunkSize) {
        chunks.push(values.slice(i, i + chunkSize));
    }
    return chunks;
}

function parseModelKey(value?: string | null): { providerId: string; apiModelId: string; capabilityId: string } | null {
    if (!value) return null;
    const parts = value.split(":");
    if (parts.length < 3) return null;
    const capabilityId = parts.pop() ?? "";
    const providerId = parts.shift() ?? "";
    const apiModelId = parts.join(":");
    if (!providerId || !apiModelId || !capabilityId) return null;
    return { providerId, apiModelId, capabilityId };
}

function parseNumeric(value: number | string | null | undefined): number | null {
    if (value === null || value === undefined) return null;
    const parsed = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(parsed)) return null;
    return parsed;
}

function comparePerUnit(candidate: PricingRuleRow, current?: PricingMeterSummary | null): PricingMeterSummary | null {
    const unitSize = parseNumeric(candidate.unit_size) ?? 1;
    const price = parseNumeric(candidate.price_per_unit);
    if (price === null || unitSize <= 0) return current ?? null;
    const perUnit = price / unitSize;
    const currentPerUnit = current ? ((parseNumeric(current.price_per_unit) ?? 0) / (current.unit_size || 1)) : null;
    if (current && currentPerUnit !== null && currentPerUnit <= perUnit) {
        return current;
    }
    return {
        provider_id: "",
        unit: candidate.unit ?? "token",
        unit_size: unitSize,
        price_per_unit: String(price),
        currency: candidate.currency ?? "USD",
    };
}

function initPricingSummary(): PricingSummary {
    const meters = PRICING_METERS.reduce<Record<string, PricingMeterSummary | null>>((acc, meter) => {
        acc[meter] = null;
        return acc;
    }, {});
    return { pricing_plan: "standard", meters };
}

/** Lower-cased filter values; the former deranked levels still match the single `deranked` status. */
function statusFilter(values: string[] | undefined): string[] | undefined {
    return normalizeStringSet(values)?.map((value) => {
        const status = value.toLowerCase();
        return /^deranked_lvl[123]$/.test(status) ? "deranked" : status;
    });
}

function isPublicRoutingStatus(
    status: "active" | "deranked" | "disabled"
): boolean {
    return status !== "disabled";
}

function isPublicCapabilityStatus(
    status:
        | "active"
        | "coming_soon"
        | "deranked"
        | "disabled"
        | "internal_testing"
): boolean {
    return status !== "disabled" && status !== "internal_testing" && status !== "coming_soon";
}

function resolveProviderAvailabilityStatus(args: {
    isActiveGateway: boolean;
    externalRoutingOverride: boolean;
    providerStatus:
        | "active"
        | "beta"
        | "alpha"
        | "external"
        | "not_ready"
        | "gated"
        | "access_limited"
        | "region_limited"
        | "project_limited"
        | "paused"
        | "soft_blocked";
    providerRoutingStatus: "active" | "deranked" | "disabled";
    modelRoutingStatus: "active" | "deranked" | "disabled";
    capabilityStatus:
        | "active"
        | "coming_soon"
        | "deranked"
        | "disabled"
        | "internal_testing";
    effectiveFrom: string | null;
    effectiveTo: string | null;
    now: Date;
}): "active" | "coming_soon" | "inactive" {
    if (isExpiredEffectiveWindow(args.effectiveTo, args.now)) {
        return "inactive";
    }

    if (
        args.isActiveGateway &&
        !isFutureEffectiveWindow(args.effectiveFrom, args.now) &&
        (args.providerStatus === "active" ||
            (args.providerStatus === "external" && args.externalRoutingOverride)) &&
        isPublicRoutingStatus(args.providerRoutingStatus) &&
        isPublicRoutingStatus(args.modelRoutingStatus) &&
        isPublicCapabilityStatus(args.capabilityStatus)
    ) {
        return "active";
    }

    if (
        isFutureEffectiveWindow(args.effectiveFrom, args.now) ||
        args.providerStatus === "beta" ||
        args.providerStatus === "alpha" ||
        args.capabilityStatus === "coming_soon" ||
        args.capabilityStatus === "internal_testing"
    ) {
        return "coming_soon";
    }

    return "inactive";
}

function resolveProviderAvailabilityReason(args: {
    isActiveGateway: boolean;
    externalRoutingOverride: boolean;
    providerStatus:
        | "active"
        | "beta"
        | "alpha"
        | "external"
        | "not_ready"
        | "gated"
        | "access_limited"
        | "region_limited"
        | "project_limited"
        | "paused"
        | "soft_blocked";
    providerRoutingStatus: "active" | "deranked" | "disabled";
    modelRoutingStatus: "active" | "deranked" | "disabled";
    capabilityStatus:
        | "active"
        | "coming_soon"
        | "deranked"
        | "disabled"
        | "internal_testing";
    effectiveFrom: string | null;
    effectiveTo: string | null;
    now: Date;
}):
    | "active"
    | "preview_only"
    | "gated"
    | "access_limited"
    | "region_limited"
    | "project_limited"
    | "paused"
    | "soft_blocked"
    | "deranked"
    | "internal_testing"
    | "scheduled"
    | "coming_soon"
    | "provider_disabled"
    | "model_disabled"
    | "capability_disabled"
    | "provider_not_ready"
    | "provider_inactive"
    | "inactive"
    | "retired" {
    if (isExpiredEffectiveWindow(args.effectiveTo, args.now)) {
        return "retired";
    }
    if (isFutureEffectiveWindow(args.effectiveFrom, args.now)) {
        return "scheduled";
    }
    if (args.providerStatus === "beta" || args.providerStatus === "alpha") {
        return "preview_only";
    }
    if (args.providerStatus === "not_ready") {
        return "provider_not_ready";
    }
    if (args.providerStatus === "gated") {
        return "gated";
    }
    if (args.providerStatus === "access_limited") {
        return "access_limited";
    }
    if (args.providerStatus === "region_limited") {
        return "region_limited";
    }
    if (args.providerStatus === "project_limited") {
        return "project_limited";
    }
    if (args.providerStatus === "paused") {
        return "paused";
    }
    if (args.providerStatus === "soft_blocked") {
        return "soft_blocked";
    }
    if (
        args.providerStatus !== "active" &&
        !(args.providerStatus === "external" && args.externalRoutingOverride)
    ) {
        return "provider_inactive";
    }
    if (args.providerRoutingStatus === "disabled") {
        return "provider_disabled";
    }
    if (args.modelRoutingStatus === "disabled") {
        return "model_disabled";
    }
    if (args.capabilityStatus === "disabled") {
        return "capability_disabled";
    }
    if (
        args.providerRoutingStatus === "deranked" ||
        args.modelRoutingStatus === "deranked" ||
        args.capabilityStatus === "deranked"
    ) {
        return "deranked";
    }
    if (args.capabilityStatus === "internal_testing") {
        return "internal_testing";
    }
    if (args.capabilityStatus === "coming_soon") {
        return "coming_soon";
    }
    if (!args.isActiveGateway) {
        return "inactive";
    }
    if (!isPublicCapabilityStatus(args.capabilityStatus)) {
        return "inactive";
    }
    if (!isPublicRoutingStatus(args.providerRoutingStatus) || !isPublicRoutingStatus(args.modelRoutingStatus)) {
        return "inactive";
    }
    return "active";
}

function isPubliclyRoutableProvider(provider: CatalogueProvider): boolean {
    return provider.availability_status === "active";
}

function availabilityPriority(value: "active" | "coming_soon" | "inactive"): number {
    if (value === "active") return 0;
    if (value === "coming_soon") return 1;
    return 2;
}

const AVAILABILITY_REASON_PRIORITY: Record<ProviderInfo["availability_reason"], number> = {
    deranked: 2,
    active: 3,
    internal_testing: 4,
    scheduled: 5,
    preview_only: 6,
    coming_soon: 7,
    provider_not_ready: 8,
    gated: 9,
    access_limited: 10,
    region_limited: 11,
    project_limited: 12,
    paused: 13,
    soft_blocked: 14,
    provider_disabled: 15,
    model_disabled: 16,
    capability_disabled: 17,
    provider_inactive: 18,
    retired: 19,
    inactive: 20,
};

const ROUTING_STATUS_PRIORITY: Record<ProviderInfo["provider_routing_status"], number> = {
    deranked: 2,
    active: 3,
    disabled: 4,
};

const CAPABILITY_STATUS_PRIORITY: Record<ProviderInfo["capability_status"], number> = {
    deranked: 2,
    active: 3,
    internal_testing: 4,
    coming_soon: 5,
    disabled: 6,
};

function compareNullableString(a: string | null | undefined, b: string | null | undefined): number {
    return (a ?? "").localeCompare(b ?? "");
}

function compareProviderInfoCandidate(
    candidate: Pick<
        ProviderInfo,
        | "availability_status"
        | "availability_reason"
        | "provider_routing_status"
        | "model_routing_status"
        | "capability_status"
        | "effective_from"
        | "effective_to"
        | "endpoints"
        | "params"
    >,
    current: Pick<
        ProviderInfo,
        | "availability_status"
        | "availability_reason"
        | "provider_routing_status"
        | "model_routing_status"
        | "capability_status"
        | "effective_from"
        | "effective_to"
        | "endpoints"
        | "params"
    >
): number {
    const availabilityDelta =
        availabilityPriority(candidate.availability_status) - availabilityPriority(current.availability_status);
    if (availabilityDelta !== 0) return availabilityDelta;

    const reasonDelta =
        AVAILABILITY_REASON_PRIORITY[candidate.availability_reason] -
        AVAILABILITY_REASON_PRIORITY[current.availability_reason];
    if (reasonDelta !== 0) return reasonDelta;

    const providerRoutingDelta =
        ROUTING_STATUS_PRIORITY[candidate.provider_routing_status] -
        ROUTING_STATUS_PRIORITY[current.provider_routing_status];
    if (providerRoutingDelta !== 0) return providerRoutingDelta;

    const modelRoutingDelta =
        ROUTING_STATUS_PRIORITY[candidate.model_routing_status] -
        ROUTING_STATUS_PRIORITY[current.model_routing_status];
    if (modelRoutingDelta !== 0) return modelRoutingDelta;

    const capabilityDelta =
        CAPABILITY_STATUS_PRIORITY[candidate.capability_status] -
        CAPABILITY_STATUS_PRIORITY[current.capability_status];
    if (capabilityDelta !== 0) return capabilityDelta;

    const effectiveFromDelta = compareNullableString(candidate.effective_from, current.effective_from);
    if (effectiveFromDelta !== 0) return effectiveFromDelta;

    const effectiveToDelta = compareNullableString(candidate.effective_to, current.effective_to);
    if (effectiveToDelta !== 0) return effectiveToDelta;

    const endpointsDelta = candidate.endpoints.join(",").localeCompare(current.endpoints.join(","));
    if (endpointsDelta !== 0) return endpointsDelta;

    return candidate.params.join(",").localeCompare(current.params.join(","));
}

export function scopePricingSummary(pricing: PricingSummary, visibleProviderIds: Set<string>): PricingSummary {
    const scopedMeters = Object.fromEntries(
        Object.entries(pricing.meters).map(([meter, summary]) => [
            meter,
            summary && visibleProviderIds.has(summary.provider_id) ? { ...summary } : null,
        ])
    ) as PricingSummary["meters"];

    return {
        pricing_plan: pricing.pricing_plan,
        meters: scopedMeters,
    };
}

function getTopProvider(providerMeters: Map<string, Map<string, number>>): string | null {
    let best: { provider: string; cost: number } | null = null;
    for (const [providerId, meters] of providerMeters) {
        let total = 0;
        let hasAny = false;
        for (const group of TOP_PROVIDER_METERS) {
            const price = group
                .map((meter) => meters.get(meter))
                .find((candidate): candidate is number => candidate !== undefined);
            if (price === undefined) continue;
            total += price;
            hasAny = true;
        }
        if (!hasAny) continue;
        if (!best || total < best.cost) {
            best = { provider: providerId, cost: total };
        }
    }
    return best?.provider ?? null;
}

// Building the catalogue costs about ten queries (~4 s). The catalogue revision changes
// several times a minute, so keying on it would rarely hit; instead the list is served
// stale-while-revalidate: served immediately, refreshed in the background once stale
// (below), and only rebuilt before serving once it is an hour old. It holds public
// catalogue data only (workspace-private models are fetched separately).
// Refreshes run per isolate with no distributed lock, so they are staggered instead: each
// isolate's own copy goes stale after a jittered 60-90 s and refreshes from the location
// copy (90 s), which refreshes from KV (150 s). Only a stale KV copy rebuilds from the
// database, and KV outlives its own cross-location propagation (about 60 s), so one
// location's rebuild is reused elsewhere rather than repeated.
const CATALOGUE_LIST_FRESH_S = 60;
const CATALOGUE_LIST_JITTER_S = 30;
const CATALOGUE_LIST_LOCATION_FRESH_S = 90;
const CATALOGUE_LIST_KV_FRESH_S = 150;
const CATALOGUE_LIST_MAX_STALE_S = 60 * 60;

function catalogueFilterKey(filter: CatalogueFilters): string {
    const normalized: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(filter).sort(([a], [b]) => a.localeCompare(b))) {
        if (value === undefined || value === null || value === false) continue;
        if (Array.isArray(value)) {
            if (!value.length) continue;
            normalized[name] = Array.from(new Set(value.map(String))).sort();
            continue;
        }
        normalized[name] = value;
    }
    return JSON.stringify(normalized);
}

async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Public catalogue for `filter`, served from cache. Returns a copy callers may mutate. */
export async function fetchCatalogue(filter: CatalogueFilters): Promise<CatalogueModel[]> {
    // v2: provider entries carry route_id_by_endpoint (for /models/me), so v1 entries without it are not reused.
    const key = `catalogue-list:v2:${await sha256Hex(catalogueFilterKey(filter))}`;
    const models = await tieredRead<CatalogueModel[]>({
        key,
        loader: () => loadCatalogue(filter),
        l1FreshMs: (CATALOGUE_LIST_FRESH_S + Math.random() * CATALOGUE_LIST_JITTER_S) * 1000,
        maxStaleMs: CATALOGUE_LIST_MAX_STALE_S * 1000,
        l2: { freshS: CATALOGUE_LIST_LOCATION_FRESH_S, storeS: CATALOGUE_LIST_MAX_STALE_S },
        l3: { freshS: CATALOGUE_LIST_KV_FRESH_S, expirationS: CATALOGUE_LIST_MAX_STALE_S },
        validate: (value): value is CatalogueModel[] => Array.isArray(value),
    });
    return structuredClone(models ?? []);
}

async function loadCatalogue(filter: CatalogueFilters): Promise<CatalogueModel[]> {
    const supabase = getSupabaseAdmin();
    const availabilityMode = filter.availability ?? "active";
    const includeNonRoutable = availabilityMode === "all";
    const modelSelection =
        "model_id:model_slug, base_model_id:base_model_slug, variant_kind, previous_model_id:previous_model_slug, replacement_model_id:replacement_model_slug, metadata, name, description, release_date:released_at, deprecation_date:deprecated_at, retirement_date:retired_at, status, organisation_id:lab_slug, input_types:input_modalities, output_types:output_modalities, organisation:v2_labs(lab_slug, name, country_code, metadata)";
    const requestedModelRows = await selectAllRows<any>("model metadata", [{ column: "model_slug", field: "model_id" }], () => {
        const modelQuery = supabase
            .from("v2_models")
            .select(modelSelection)
            .eq("hidden", false);
        return filter.modelIds?.length ? modelQuery.in("model_slug", filter.modelIds) : modelQuery;
    });

    let modelRows = requestedModelRows;
    if (filter.modelIds?.length && modelRows.length) {
        const dependencyQueries: Array<PromiseLike<{ data: any[] | null; error: any }>> = [];
        const baseModelIds = Array.from(new Set(modelRows.map((row: any) => row.base_model_id ?? row.model_id).filter(Boolean)));
        const replacementModelIds = Array.from(new Set(modelRows.map((row: any) => row.replacement_model_id).filter(Boolean)));
        if (baseModelIds.length) {
            dependencyQueries.push(supabase.from("v2_models").select(modelSelection).eq("hidden", false).in("base_model_slug", baseModelIds));
        }
        dependencyQueries.push(
            supabase.from("v2_models").select(modelSelection).eq("hidden", false).in("previous_model_slug", filter.modelIds),
        );
        if (replacementModelIds.length) {
            dependencyQueries.push(supabase.from("v2_models").select(modelSelection).eq("hidden", false).in("model_slug", replacementModelIds));
        }
        const dependencyResults = await Promise.all(dependencyQueries);
        const dependencyError = dependencyResults.find((result) => result.error)?.error;
        if (dependencyError) {
            throw new Error(`Failed to load model relationship metadata: ${dependencyError.message || "unknown error"}`);
        }
        const byModelId = new Map<string, any>();
        for (const row of [...modelRows, ...dependencyResults.flatMap((result) => result.data ?? [])]) {
            if (row?.model_id) byModelId.set(row.model_id, row);
        }
        modelRows = Array.from(byModelId.values());
    }

    const baseModels = new Map<
        string,
        {
            model_id: string;
            base_model_id: string;
            variant_kind: string;
            previous_model_id: string | null;
            replacement_model_id: string | null;
            name: string | null;
            description: string | null;
            release_date: string | null;
            deprecation_date: string | null;
            retirement_date: string | null;
            status: string | null;
            organisation: OrganisationDetails | null;
            organisation_id: string | null;
            input_types: string[];
            output_types: string[];
        }
    >();

    for (const model of modelRows ?? []) {
        if (!model?.model_id) continue;
        const organisation = Array.isArray(model.organisation) ? model.organisation[0] : model.organisation;
        baseModels.set(model.model_id, {
            model_id: model.model_id,
            base_model_id: model.base_model_id ?? model.model_id,
            variant_kind: model.variant_kind ?? "standard",
            previous_model_id: model.previous_model_id ?? null,
            replacement_model_id: model.replacement_model_id ?? (typeof model.metadata === "object" && model.metadata !== null && !Array.isArray(model.metadata) && typeof model.metadata.replacement_model_id === "string" ? model.metadata.replacement_model_id : null),
            name: model.name ?? null,
            description: model.description ?? null,
            release_date: model.release_date ?? null,
            deprecation_date: model.deprecation_date ?? null,
            retirement_date: model.retirement_date ?? null,
            status: model.status ?? null,
            organisation: organisation
                ? {
                    organisation_id: organisation.lab_slug ?? null,
                    name: organisation.name ?? null,
                    country_code: organisation.country_code ?? null,
                    colour: organisation.metadata && typeof organisation.metadata === "object"
                        ? String((organisation.metadata as Record<string, unknown>).colour ?? "") || null
                        : null,
                }
                : null,
            organisation_id: model.organisation_id ?? null,
            input_types: toStringArray(model.input_types),
            output_types: toStringArray(model.output_types),
        });
    }

    const modelIds = Array.from(baseModels.keys());
    if (!modelIds.length) {
        return [];
    }

    const detailsByModel = new Map<string, Record<string, unknown>>();
    for (const modelIdChunk of chunkArray(modelIds, 200)) {
        const data = await selectAllRows<ModelDetailRow>("model details", [{ column: "model_slug" }, { column: "detail_name" }], () => supabase
            .from("v2_model_details")
            .select("model_slug, detail_name, detail_value")
            .in("model_slug", modelIdChunk));
        for (const row of data) {
            if (!row.model_slug || !row.detail_name) continue;
            const details = detailsByModel.get(row.model_slug) ?? {};
            details[row.detail_name] = row.detail_value;
            detailsByModel.set(row.model_slug, details);
        }
    }

    const providerRows: ProviderModelRow[] = [];
    for (const modelIdChunk of chunkArray(modelIds, 200)) {
        const data = await selectAllRows<any>("provider models", [{ column: "provider_model_id" }], () => supabase
            .from("v2_model_provider_routes")
            .select(
                "provider_model_id, provider_slug, model_slug, provider_model_slug, is_stealth, routing_enabled, status, input_modalities, output_modalities, effective_from, effective_to, metadata"
            )
            .in("model_slug", modelIdChunk));

        const chunkRows = (data ?? []).map((row) => publicCatalogueProviderRoute({
            provider_api_model_id: row.provider_model_id,
            provider_id: row.provider_slug,
            source_provider_id: row.provider_slug,
            api_model_id: row.model_slug,
            model_id: row.model_slug,
            provider_model_slug: row.provider_model_slug,
            is_stealth: row.is_stealth,
            is_active_gateway: row.routing_enabled,
            routing_status: row.status,
            input_modalities: row.input_modalities,
            output_modalities: row.output_modalities,
            effective_from: row.effective_from ?? null,
            effective_to: row.effective_to ?? null,
            external_routing_override:
                row.metadata?.external_routing_override === true,
        })) as ProviderModelRow[];
        providerRows.push(...chunkRows);
    }

    const providerModelIds = providerRows
        .map((row) => row.provider_api_model_id)
        .filter((id): id is string => Boolean(id));
    let capabilityRows: CapabilityRow[] = [];
    for (const providerModelIdChunk of chunkArray(providerModelIds, 200)) {
        const capabilityRowsRaw = await selectAllRows<any>("provider capabilities", [{ column: "provider_model_id" }, { column: "capability_id" }], () => supabase
            .from("v2_route_capabilities")
            .select("provider_model_id, capability_id, status, params, effective_from, effective_to")
            .in("provider_model_id", providerModelIdChunk));
        capabilityRows.push(...capabilityRowsRaw.map((row) => ({
            provider_api_model_id: row.provider_model_id,
            capability_id: row.capability_id,
            status: row.status,
            params: row.params,
            effective_from: row.effective_from ?? null,
            effective_to: row.effective_to ?? null,
        })) as CapabilityRow[]);
    }

    const aliasMap = new Map<string, string[]>();
    const apiModelIds = Array.from(
        new Set(providerRows.map((row) => row.api_model_id).filter(Boolean))
    );
    if (apiModelIds.length) {
        const aliases: Array<{ alias_slug: string | null; api_model_id: string | null }> = [];
        for (const apiModelIdChunk of chunkArray(apiModelIds as string[], 200)) {
            aliases.push(...await selectAllRows<{ alias_slug: string | null; api_model_id: string | null }>("model aliases", [{ column: "alias_slug" }], () => supabase
                .from("v2_model_aliases")
                .select("alias_slug, api_model_id:model_slug")
                .eq("enabled", true)
                .in("model_slug", apiModelIdChunk)));
        }
        const aliasByApiModel = new Map<string, string[]>();
        for (const alias of aliases) {
            if (!alias?.api_model_id || !alias?.alias_slug) continue;
            const existing = aliasByApiModel.get(alias.api_model_id) ?? [];
            existing.push(alias.alias_slug);
            aliasByApiModel.set(alias.api_model_id, existing);
        }
        for (const row of providerRows) {
            const canonicalModelId = row.model_id ?? row.api_model_id;
            if (!canonicalModelId || !row.api_model_id) continue;
            const aliasesForApi = aliasByApiModel.get(row.api_model_id) ?? [];
            if (!aliasesForApi.length) continue;
            const existing = aliasMap.get(canonicalModelId) ?? [];
            for (const alias of aliasesForApi) {
                if (!existing.includes(alias)) existing.push(alias);
            }
            aliasMap.set(canonicalModelId, existing);
        }
        for (const [key, list] of aliasMap) {
            aliasMap.set(key, list.slice().sort((a, b) => a.localeCompare(b)));
        }
    }

    const now = new Date();
    const providersByModel = new Map<string, ProviderModelRow[]>();
    const providerIdSet = new Set<string>();
    for (const row of providerRows) {
        const canonicalModelId = row?.model_id ?? row?.api_model_id;
        if (!canonicalModelId || !row?.provider_id) continue;
        providerIdSet.add(row.provider_id);
        if (!includeNonRoutable && !withinEffectiveWindow(row.effective_from, row.effective_to, now)) continue;
        const existing = providersByModel.get(canonicalModelId) ?? [];
        existing.push(row as ProviderModelRow);
        providersByModel.set(canonicalModelId, existing);
    }

    const capabilitiesByProviderModel = new Map<string, CapabilityRow[]>();
    for (const cap of capabilityRows) {
        if (!cap?.provider_api_model_id || !cap?.capability_id) continue;
        if (!includeNonRoutable && !withinEffectiveWindow(cap.effective_from, cap.effective_to, now)) continue;
        const existing = capabilitiesByProviderModel.get(cap.provider_api_model_id) ?? [];
        existing.push(cap as CapabilityRow);
        capabilitiesByProviderModel.set(cap.provider_api_model_id, existing);
    }

    const providerMap = new Map<string, ProviderDetails>();
    if (providerIdSet.size) {
        const providerDetails: ProviderDetails[] = [];
        for (const providerIdChunk of chunkArray(Array.from(providerIdSet), 200)) {
            const { data, error: providerDetailsError } = await supabase
                .from("v2_providers")
                .select("provider_slug, name, metadata, country_code, status, routing_enabled, routable, default_execution_regions, default_data_regions, trusted_execution")
                .in("provider_slug", providerIdChunk);
            if (providerDetailsError) {
                throw new Error(`Failed to load provider metadata: ${providerDetailsError.message || "unknown error"}`);
            }
            providerDetails.push(...(data ?? []).map((row) => ({
                api_provider_id: row.provider_slug,
                api_provider_name: row.name,
                link: row.metadata?.link ?? null,
                country_code: row.country_code ?? null,
                status: row.status ?? null,
                routing_status: row.routing_enabled ? "active" : "disabled",
                routable: row.routable === true,
                execution_regions: toStringArray(row.default_execution_regions).map((region) => region.toLowerCase()),
                data_regions: toStringArray(row.default_data_regions).map((region) => region.toLowerCase()),
                trusted_execution: row.trusted_execution === true,
            })) as ProviderDetails[]);
        }
        for (const provider of providerDetails) {
            if (!provider?.api_provider_id) continue;
            providerMap.set(provider.api_provider_id, {
                api_provider_id: provider.api_provider_id,
                api_provider_name: provider.api_provider_name ?? null,
                link: provider.link ?? null,
                country_code: provider.country_code ?? null,
                status: (provider as any).status ?? null,
                routing_status: (provider as any).routing_status ?? null,
                routable: provider.routable,
                execution_regions: [...provider.execution_regions],
                data_regions: [...provider.data_regions],
                trusted_execution: provider.trusted_execution === true,
            });
        }
    }

    // One SKU query serves two purposes: current standard SKUs feed pricing
    // (unchanged), and SKUs the runtime loader would execute feed
    // `service_tiers` per route and operation (see below the meter load).
    const skuRows: PricingSkuRow[] = [];
    const executableSkuRows: PricingSkuRow[] = [];
    const skuNowMs = Date.now();
    for (const providerModelIdChunk of chunkArray(Array.from(new Set(providerModelIds)), 200)) {
        const data = await selectAllRows<PricingSkuRow>("pricing SKUs", [{ column: "sku_id" }], () => supabase
            .from("v2_pricing_skus")
            .select("sku_id,provider_model_id,operation,service_tier_slug,status,currency,effective_from,effective_to,metadata,description")
            .in("provider_model_id", providerModelIdChunk));
        for (const sku of data) {
            if (isCurrentStandardPricingSku(sku, skuNowMs)) skuRows.push(sku);
            if (isExecutablePricingSku(sku, skuNowMs)) executableSkuRows.push(sku);
        }
    }
    // Meters for standard pricing and for tier detection share one load; only
    // standard SKUs' meters reach `pricingRows` (via `skuById` below).
    const skuIds = [...skuRows, ...executableSkuRows].map((row) => row.sku_id).filter(Boolean);
    const meterRows: PricingMeterRow[] = [];
    for (const skuIdChunk of chunkArray(Array.from(new Set(skuIds)), 200)) {
        meterRows.push(...await selectAllRows<PricingMeterRow>("pricing meters", [{ column: "sku_meter_id" }], () => supabase
            .from("v2_pricing_sku_meters")
            .select("sku_meter_id,sku_id,meter_key,unit,unit_quantity,price_nanos,meter_order,metadata")
            .eq("billable", true)
            .in("sku_id", skuIdChunk)));
    }
    // A tier is offered only when the loader would build price rules for it:
    // an executable SKU with at least one billable, finitely priced meter.
    const pricedSkuIds = new Set(meterRows.filter(isExecutablePricingMeter).map((meter) => meter.sku_id));
    const skuTiersByRouteOperation = new Map<string, Set<string>>();
    for (const sku of executableSkuRows) {
        if (!pricedSkuIds.has(sku.sku_id)) continue;
        const key = routeOperationKey(sku.provider_model_id, sku.operation);
        const tiers = skuTiersByRouteOperation.get(key) ?? new Set<string>();
        tiers.add(pricingSkuServiceTier(sku));
        skuTiersByRouteOperation.set(key, tiers);
    }
    const routeByProviderModel = new Map(providerRows.map((row) => [row.provider_api_model_id, row]));
    const skuById = new Map((skuRows ?? []).map((row) => [row.sku_id, row]));
    const pricingRows = (meterRows ?? []).flatMap((meter) => {
        const sku = skuById.get(meter.sku_id);
        const route = sku ? routeByProviderModel.get(sku.provider_model_id) : null;
        if (!sku || !route) return [];
        const skuMetadata = sku.metadata && typeof sku.metadata === "object" ? sku.metadata as Record<string, any> : {};
        const meterMetadata = meter.metadata && typeof meter.metadata === "object" ? meter.metadata as Record<string, any> : {};
        return [{
            model_key: `${route.provider_id}:${route.api_model_id}:${sku.operation}`,
            capability_id: sku.operation,
            pricing_plan: sku.service_tier_slug ?? "standard",
            meter: meter.meter_key,
            unit: meter.unit,
            unit_size: meter.unit_quantity,
            price_per_unit: Number(meter.price_nanos) / 1_000_000_000,
            currency: sku.currency,
            effective_from: sku.effective_from ?? null,
            effective_to: sku.effective_to ?? null,
            rule_id: meter.sku_meter_id,
            priority: meter.meter_order,
			match: skuMetadata.match ?? meterMetadata.match ?? [],
			note: meterMetadata.note ?? sku.description ?? null,
		} as PricingRuleRow];
    });

    const comboMap = new Map<string, { model_id: string | null; provider_id: string }>();
    for (const cap of capabilityRows) {
        if (!cap?.provider_api_model_id || !cap?.capability_id) continue;
        const providerModel = providerRows.find(
            (row) => row.provider_api_model_id === cap.provider_api_model_id
        );
        if (!providerModel?.provider_id || !providerModel.api_model_id) continue;
        const comboKey = `${providerModel.provider_id}:${providerModel.api_model_id}:${cap.capability_id}`;
        comboMap.set(comboKey, {
            model_id:
                providerModel.model_id ??
                providerModel.api_model_id ??
                null,
            provider_id: providerModel.provider_id,
        });
    }

    const pricingByModel = new Map<string, PricingSummary>();
    const providerPricingByModel = new Map<string, Map<string, PricingSummary>>();
    const providerEndpointPricingByModel = new Map<
        string,
        Map<string, Map<string, PricingSummary>>
    >();
    const providerMeterByModel = new Map<string, Map<string, Map<string, number>>>();

    for (const rule of pricingRows ?? []) {
        const parsed = parseModelKey(rule.model_key);
        if (!parsed) continue;
        const capabilityId = parsed.capabilityId || rule.capability_id;
        if (!capabilityId) continue;
        const comboKey = `${parsed.providerId}:${parsed.apiModelId}:${capabilityId}`;
        const combo = comboMap.get(comboKey);
        if (!combo?.model_id) continue;
        const meter = rule.meter ?? "";
        if (!PRICING_METERS.includes(meter)) continue;

        const perUnitPrice = parseNumeric(rule.price_per_unit);
        const unitSize = parseNumeric(rule.unit_size) ?? 1;
        if (perUnitPrice === null || unitSize <= 0) continue;

        const perUnit = perUnitPrice / unitSize;
        const modelPricing = pricingByModel.get(combo.model_id) ?? initPricingSummary();
        const current = modelPricing.meters[meter];
        const candidate = comparePerUnit(rule, current);
        if (candidate) {
            candidate.provider_id = combo.provider_id;
            modelPricing.meters[meter] = candidate;
        }
        pricingByModel.set(combo.model_id, modelPricing);

        const providerPricing = providerPricingByModel.get(combo.model_id) ?? new Map<string, PricingSummary>();
        const providerSummary = providerPricing.get(combo.provider_id) ?? initPricingSummary();
        const providerCandidate = comparePerUnit(rule, providerSummary.meters[meter]);
        if (providerCandidate) {
            providerCandidate.provider_id = combo.provider_id;
            providerSummary.meters[meter] = providerCandidate;
        }
        providerPricing.set(combo.provider_id, providerSummary);
        providerPricingByModel.set(combo.model_id, providerPricing);

        const endpointPricing = providerEndpointPricingByModel.get(combo.model_id)
            ?? new Map<string, Map<string, PricingSummary>>();
        const providerEndpointPricing = endpointPricing.get(combo.provider_id)
            ?? new Map<string, PricingSummary>();
        const endpointSummary = providerEndpointPricing.get(capabilityId) ?? initPricingSummary();
        const endpointCandidate = comparePerUnit(rule, endpointSummary.meters[meter]);
        if (endpointCandidate) {
            endpointCandidate.provider_id = combo.provider_id;
            endpointSummary.meters[meter] = endpointCandidate;
        }
        providerEndpointPricing.set(capabilityId, endpointSummary);
        endpointPricing.set(combo.provider_id, providerEndpointPricing);
        providerEndpointPricingByModel.set(combo.model_id, endpointPricing);

        const providerMeters = providerMeterByModel.get(combo.model_id) ?? new Map<string, Map<string, number>>();
        const meterMap = providerMeters.get(combo.provider_id) ?? new Map<string, number>();
        const existing = meterMap.get(meter);
        if (existing === undefined || perUnit < existing) {
            meterMap.set(meter, perUnit);
        }
        providerMeters.set(combo.provider_id, meterMap);
        providerMeterByModel.set(combo.model_id, providerMeters);
    }

    const endpointsFilter = expandEndpointFilters(filter.endpoints);
    const providerIdsFilter = normalizeStringSet(filter.providerIds)?.map((value) => value.toLowerCase());
    const providerStatusesFilter = normalizeStringSet(filter.providerStatuses)?.map((value) => value.toLowerCase());
    const providerRoutingStatusesFilter = statusFilter(filter.providerRoutingStatuses);
    const modelRoutingStatusesFilter = statusFilter(filter.modelRoutingStatuses);
    const capabilityStatusesFilter = statusFilter(filter.capabilityStatuses);
    const organisationIds = normalizeStringSet(filter.organisationIds);
    const inputTypesFilter = normalizeStringSet(filter.inputTypes)?.map((value) => value.toLowerCase());
    const outputTypesFilter = normalizeStringSet(filter.outputTypes)?.map((value) => value.toLowerCase());
    const paramsFilter = normalizeStringSet(filter.params);
    const statusesFilter = normalizeStringSet(filter.statuses)?.map((value) => value.toLowerCase());
    const providerAvailabilityStatusesFilter = normalizeStringSet(filter.providerAvailabilityStatuses)?.map((value) => value.toLowerCase());
    const providerAvailabilityReasonsFilter = statusFilter(filter.providerAvailabilityReasons);

    const models: CatalogueModel[] = [];
    for (const [modelId, info] of baseModels) {
        if (statusesFilter?.length) {
            const matchesAny = statusesFilter.some((requestedStatus) =>
                matchesRequestedStatus({
                    requestedStatus,
                    modelStatus: info.status,
                    deprecationDate: info.deprecation_date,
                    retirementDate: info.retirement_date,
                })
            );
            if (!matchesAny) continue;
        }

        if (organisationIds?.length) {
            const organisationId = info.organisation?.organisation_id ?? info.organisation_id ?? null;
            if (!organisationId || !organisationIds.includes(organisationId)) continue;
        }

        const providers = providersByModel.get(modelId) ?? [];
        const providerEntries: CatalogueProvider[] = [];
        for (const row of providers) {
            if (!row.provider_api_model_id) continue;
            const caps = capabilitiesByProviderModel.get(row.provider_api_model_id) ?? [];
            const providerDetails = row.provider_id ? providerMap.get(row.provider_id) : null;
            for (const cap of caps) {
                if (!cap.capability_id) continue;
                if (filter.batchOnly && cap.capability_id !== "batch" &&
                    !skuTiersByRouteOperation.get(routeOperationKey(row.provider_api_model_id, cap.capability_id))?.has("batch")) continue;
                const providerStatus = normalizeProviderStatus(providerDetails?.status);
                const providerRoutingStatus = normalizeRoutingStatus(providerDetails?.routing_status);
                const externalRoutingOverride =
                    providerStatus === "external" && row.external_routing_override === true;
                const modelRoutingStatus = normalizeRoutingStatus(row.routing_status);
                const capabilityStatus = normalizeCapabilityStatusForPublicCatalogue(cap.capability_id, cap.status);
                const effectiveFrom = cap.effective_from ?? row.effective_from ?? null;
                const effectiveTo = cap.effective_to ?? row.effective_to ?? null;
                providerEntries.push({
                    api_provider_id: row.provider_id!,
                    api_provider_name: providerDetails?.api_provider_name ?? null,
                    link: providerDetails?.link ?? null,
                    country_code: providerDetails?.country_code ?? null,
                    execution_regions: [...(providerDetails?.execution_regions ?? [])],
                    data_regions: [...(providerDetails?.data_regions ?? [])],
                    trusted_execution: providerDetails?.trusted_execution === true,
                    endpoints: [String(cap.capability_id) as Endpoint],
                    provider_model_slug: row.provider_model_slug ?? null,
                    is_active_gateway: Boolean(row.is_active_gateway),
                    availability_status: resolveProviderAvailabilityStatus({
                        isActiveGateway: Boolean(row.is_active_gateway),
                        externalRoutingOverride,
                        providerStatus,
                        providerRoutingStatus,
                        modelRoutingStatus,
                        capabilityStatus,
                        effectiveFrom,
                        effectiveTo,
                        now,
                    }),
                    availability_reason: resolveProviderAvailabilityReason({
                        isActiveGateway: Boolean(row.is_active_gateway),
                        externalRoutingOverride,
                        providerStatus,
                        providerRoutingStatus,
                        modelRoutingStatus,
                        capabilityStatus,
                        effectiveFrom,
                        effectiveTo,
                        now,
                    }),
                    provider_status: providerStatus,
                    provider_routing_status: providerRoutingStatus,
                    model_routing_status: modelRoutingStatus,
                    capability_status: capabilityStatus,
                    input_modalities: toStringArray(row.input_modalities),
                    output_modalities: toStringArray(row.output_modalities),
                    effective_from: effectiveFrom,
                    effective_to: effectiveTo,
                    params: toParamsList(cap.params),
                    params_detail: toParamsDetail(cap.params),
                    route_id: typeof cap.provider_api_model_id === "string" ? cap.provider_api_model_id : null,
                    service_tiers: deriveOfferServiceTiers({
                        providerId: row.source_provider_id ?? row.provider_id,
                        skuTiers: skuTiersByRouteOperation.get(
                            routeOperationKey(row.provider_api_model_id, cap.capability_id),
                        ),
                        capabilityParams: cap.params,
                    }),
                });
            }
        }

        const visibleProviderEntries = includeNonRoutable
            ? providerEntries
            : providerEntries.filter(isPubliclyRoutableProvider);

        const filteredProviderEntries = visibleProviderEntries.filter((entry) => {
            if (filter.textOnly && !entry.endpoints.some((endpoint) =>
				String(endpoint) === "chat.completions" ||
				String(endpoint) === "chat/completions" ||
				endpoint === "responses" ||
				endpoint === "messages"
            )) {
                return false;
            }
            if (filter.region && !providerMatchesCatalogueRegion(entry, filter.region)) {
                return false;
            }
            if (
                endpointsFilter &&
                !entry.endpoints.some((endpoint) => matchesEndpointFilter(endpoint, endpointsFilter))
            ) {
                return false;
            }
            if (
                providerIdsFilter?.length &&
                !providerIdsFilter.includes(entry.api_provider_id.toLowerCase())
            ) {
                return false;
            }
            if (
                providerStatusesFilter?.length &&
                !providerStatusesFilter.includes(entry.provider_status.toLowerCase())
            ) {
                return false;
            }
            if (
                providerRoutingStatusesFilter?.length &&
                !providerRoutingStatusesFilter.includes(
                    entry.provider_routing_status.toLowerCase()
                )
            ) {
                return false;
            }
            if (
                modelRoutingStatusesFilter?.length &&
                !modelRoutingStatusesFilter.includes(
                    entry.model_routing_status.toLowerCase()
                )
            ) {
                return false;
            }
            if (
                capabilityStatusesFilter?.length &&
                !capabilityStatusesFilter.includes(entry.capability_status.toLowerCase())
            ) {
                return false;
            }
            if (
                providerAvailabilityStatusesFilter?.length &&
                !providerAvailabilityStatusesFilter.includes(
                    entry.availability_status.toLowerCase()
                )
            ) {
                return false;
            }
            if (
                providerAvailabilityReasonsFilter?.length &&
                !providerAvailabilityReasonsFilter.includes(
                    entry.availability_reason.toLowerCase()
                )
            ) {
                return false;
            }
            if (
                paramsFilter?.length &&
                !paramsFilter.some((param) => providerEntrySupportsParam(entry, param))
            ) {
                return false;
            }
            return true;
        });

        if (filteredProviderEntries.length === 0) {
            continue;
        }

        filteredProviderEntries.sort((a, b) => {
            const aName = (a.api_provider_name ?? a.api_provider_id).toLowerCase();
            const bName = (b.api_provider_name ?? b.api_provider_id).toLowerCase();
            if (aName !== bName) return aName.localeCompare(bName);
            if (a.endpoints[0] !== b.endpoints[0]) return a.endpoints[0].localeCompare(b.endpoints[0]);
            return (a.provider_model_slug ?? "").localeCompare(b.provider_model_slug ?? "");
        });

        const endpoints = Array.from(
            new Set(filteredProviderEntries.flatMap((entry) => entry.endpoints))
        ).sort();

        if (endpointsFilter) {
            const hasIncluded = endpoints.some((endpoint) => matchesEndpointFilter(endpoint, endpointsFilter));
            if (!hasIncluded) continue;
        }

        if (inputTypesFilter?.length) {
            const modelInputs = info.input_types.map((type) => type.toLowerCase());
            const hasInput = inputTypesFilter.some((type) => modelInputs.includes(type));
            if (!hasInput) continue;
        }

        if (outputTypesFilter?.length) {
            const modelOutputs = info.output_types.map((type) => type.toLowerCase());
            const hasOutput = outputTypesFilter.some((type) => modelOutputs.includes(type));
            if (!hasOutput) continue;
        }

        const aliases = aliasMap.get(modelId) ?? [];

        const providerEndpointCapabilities: Record<string, Record<string, ProviderInfo>> = {};
        for (const entry of filteredProviderEntries) {
            const providerEndpoints = providerEndpointCapabilities[entry.api_provider_id] ?? {};
            for (const endpoint of entry.endpoints) {
                providerEndpoints[endpoint] = {
                    api_provider_id: entry.api_provider_id,
                    api_provider_name: entry.api_provider_name,
                    execution_regions: [...entry.execution_regions],
                    data_regions: [...entry.data_regions],
                    trusted_execution: entry.trusted_execution,
                    provider_model_slug: entry.provider_model_slug,
                    is_active_gateway: entry.is_active_gateway,
                    availability_status: entry.availability_status,
                    availability_reason: entry.availability_reason,
                    provider_status: entry.provider_status,
                    provider_routing_status: entry.provider_routing_status,
                    model_routing_status: entry.model_routing_status,
                    capability_status: entry.capability_status,
                    effective_from: entry.effective_from,
                    effective_to: entry.effective_to,
                    endpoints: [endpoint],
                    input_modalities: [...entry.input_modalities],
                    output_modalities: [...entry.output_modalities],
                    params: [...entry.params].sort((a, b) => a.localeCompare(b)),
                    params_detail: { ...entry.params_detail },
                    service_tiers: [...entry.service_tiers],
                };
            }
            providerEndpointCapabilities[entry.api_provider_id] = providerEndpoints;
        }

        const providerMapForModel = new Map<string, ProviderInfo>();
        for (const entry of filteredProviderEntries) {
            const existing = providerMapForModel.get(entry.api_provider_id);
            if (!existing) {
                providerMapForModel.set(entry.api_provider_id, {
                    api_provider_id: entry.api_provider_id,
                    api_provider_name: entry.api_provider_name,
                    execution_regions: [...entry.execution_regions],
                    data_regions: [...entry.data_regions],
                    trusted_execution: entry.trusted_execution,
                    provider_model_slug: entry.provider_model_slug,
                    is_active_gateway: entry.is_active_gateway,
                    availability_status: entry.availability_status,
                    availability_reason: entry.availability_reason,
                    provider_status: entry.provider_status,
                    provider_routing_status: entry.provider_routing_status,
                    model_routing_status: entry.model_routing_status,
                    capability_status: entry.capability_status,
                    effective_from: entry.effective_from,
                    effective_to: entry.effective_to,
                    endpoints: [...entry.endpoints],
                    input_modalities: [...entry.input_modalities],
                    output_modalities: [...entry.output_modalities],
                    params: [...entry.params].sort((a, b) => a.localeCompare(b)),
                    params_detail: { ...entry.params_detail },
                    service_tiers: [...entry.service_tiers],
                    route_id_by_endpoint: Object.fromEntries(entry.endpoints.map((endpoint) => [endpoint, entry.route_id])),
                });
                continue;
            }
            existing.route_id_by_endpoint = {
                ...existing.route_id_by_endpoint,
                ...Object.fromEntries(entry.endpoints.map((endpoint) => [endpoint, entry.route_id])),
            };

            existing.endpoints = Array.from(new Set([...existing.endpoints, ...entry.endpoints])).sort();
            existing.input_modalities = Array.from(
                new Set([...existing.input_modalities, ...entry.input_modalities]),
            ).sort();
            existing.output_modalities = Array.from(
                new Set([...existing.output_modalities, ...entry.output_modalities]),
            ).sort();
            existing.params = Array.from(new Set([...existing.params, ...entry.params])).sort((a, b) => a.localeCompare(b));
            existing.params_detail = mergeParamDetails(existing.params_detail, entry.params_detail);
            existing.service_tiers = mergeOfferServiceTiers(existing.service_tiers, entry.service_tiers);
            if (compareProviderInfoCandidate(entry, existing) < 0) {
                existing.is_active_gateway = entry.is_active_gateway;
                existing.availability_status = entry.availability_status;
                existing.availability_reason = entry.availability_reason;
                existing.provider_status = entry.provider_status;
                existing.provider_routing_status = entry.provider_routing_status;
                existing.model_routing_status = entry.model_routing_status;
                existing.capability_status = entry.capability_status;
                existing.effective_from = entry.effective_from;
                existing.effective_to = entry.effective_to;
            }
        }
        const providerInfos: ProviderInfo[] = Array.from(providerMapForModel.values()).sort((a, b) =>
            a.api_provider_id.localeCompare(b.api_provider_id)
        );

        const supportedParams = Array.from(
            new Set(filteredProviderEntries.flatMap((entry) => entry.params))
        ).sort((a, b) => a.localeCompare(b));
        const supportedParamsDetail = mergeParamDetails(
            ...filteredProviderEntries.map((entry) =>
                withProviderOnParamDetails(entry.params_detail, entry.api_provider_id)
            )
        );

        const activeProviderCount = providerInfos.filter((provider) => provider.availability_status === "active").length;
        const comingSoonProviderCount = providerInfos.filter((provider) => provider.availability_status === "coming_soon").length;
        const inactiveProviderCount = providerInfos.filter((provider) => provider.availability_status === "inactive").length;
        const availabilityStatus: CatalogueModel["availability"]["status"] =
            activeProviderCount > 0
                ? "active"
                : comingSoonProviderCount > 0
                    ? "coming_soon"
                    : inactiveProviderCount > 0
                        ? "inactive"
                        : "not_listed";

        const pricing = pricingByModel.get(modelId) ?? initPricingSummary();
        const filteredProviderIds = new Set(providerInfos.map((provider) => provider.api_provider_id));
        const scopedPricing = scopePricingSummary(pricing, filteredProviderIds);
        const providerPricing = Object.fromEntries(
            providerInfos.map((provider) => [
                provider.api_provider_id,
                providerPricingByModel.get(modelId)?.get(provider.api_provider_id) ?? initPricingSummary(),
            ])
        );
        const providerEndpointPricing = Object.fromEntries(
            providerInfos.map((provider) => [
                provider.api_provider_id,
                Object.fromEntries(
                    provider.endpoints.map((endpoint) => [
                        endpoint,
                        providerEndpointPricingByModel
                            .get(modelId)
                            ?.get(provider.api_provider_id)
                            ?.get(endpoint) ?? initPricingSummary(),
                    ]),
                ),
            ]),
        );
        const filteredProviderMeters = new Map(
            Array.from(providerMeterByModel.get(modelId) ?? new Map()).filter(([providerId]) =>
                filteredProviderIds.has(providerId)
            )
        );
        const topProvider = getTopProvider(filteredProviderMeters);

        const model: CatalogueModel = {
            model_id: info.model_id,
            base_model_id: info.base_model_id,
            variant_kind: info.variant_kind,
            previous_model_id: info.previous_model_id,
            replacement_model_id: info.replacement_model_id,
            name: info.name,
            description: info.description,
            release_date: info.release_date,
            deprecation_date: info.deprecation_date,
            retirement_date: info.retirement_date,
            status: info.status ?? null,
            organisation_id: info.organisation?.organisation_id ?? info.organisation_id ?? null,
            organisation_name: info.organisation?.name ?? null,
            organisation_colour: info.organisation?.colour ?? null,
            aliases,
            endpoints,
            input_types: [...info.input_types],
            output_types: [...info.output_types],
            details: { ...(detailsByModel.get(modelId) ?? {}) },
            providers: providerInfos,
            provider_endpoint_capabilities: providerEndpointCapabilities,
            supported_params: supportedParams,
            supported_params_detail: supportedParamsDetail,
            top_provider: topProvider,
            pricing: scopedPricing,
            provider_pricing: providerPricing,
            provider_endpoint_pricing: providerEndpointPricing,
            availability: {
                status: availabilityStatus,
                provider_count: providerInfos.length,
                active_provider_count: activeProviderCount,
                coming_soon_provider_count: comingSoonProviderCount,
                inactive_provider_count: inactiveProviderCount,
            },
        };

        models.push(model);
    }

    return models.sort(compareModels);
}
