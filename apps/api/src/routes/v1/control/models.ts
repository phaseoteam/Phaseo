// Purpose: Gateway models catalogue route.
// Why: Expose Phaseo-native model metadata for discovery and routing decisions.
// How: Loads catalogue rows, enriches each model, and returns paged results.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { guardAuth, type GuardErr } from "@pipeline/before/guards";
import { CAPABILITIES } from "@/lib/authz/capabilities";
import { fetchGatewayContext } from "@pipeline/before/context";
import { json, withRuntime, cacheHeaders } from "@/routes/utils";
import { requireCapability } from "./route-helpers";
import {
    fetchCatalogue,
    scopePricingSummary,
    type CatalogueModel,
    type OfferServiceTier,
    type PricingMeterSummary,
    type PricingSummary,
    type SupportedParamDetail,
    type SupportedParamDetails,
} from "./models.catalogue";
import { buildFeedResponse, parseFeedFormat, type FeedItem } from "./models.feeds";
import { getEndpointMetadata } from "./endpoint-metadata";
import { normalizeParameterSpecs } from "@core/model-parameters";
import { getBindingsIfConfigured, getSupabaseAdmin } from "@/runtime/env";
import { normalizeGatewayRoutingRegion } from "@pipeline/before/deployment-region";
import { fetchMemberWorkspacePolicy, fetchWorkspacePolicy } from "@pipeline/before/workspacePolicy";
import type { WorkspacePolicy } from "@pipeline/before/types";
import { modelAccessSummary, modelsForPolicy, type PolicyRouteFacts } from "./models.policy";

type LifecycleStatus = "active" | "deprecated" | "retired" | null;
type AvailabilityMode = "active" | "all";

type ModelVariantLink = {
    model_id: string;
    name: string;
};

type ModelVariantLinks = Record<string, ModelVariantLink>;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 250;
const MAX_OFFSET = 5000;
const MAX_EXACT_MODEL_IDS = 250;
const MAX_MODEL_ID_LENGTH = 200;
const MAX_MODEL_IDS_TOTAL_LENGTH = 10_000;
const FREE_ROUTER_MODEL_ID = "phaseo/free";
const FREE_ROUTER_NAME = "Phaseo Free Router";
const FREE_ROUTER_ENDPOINTS = ["chat/completions", "responses", "messages"] as const;

// Keep the authenticated models API aligned with the public /models catalogue:
// five minutes fresh, followed by five minutes of stale-while-revalidate.
const MODEL_CATALOGUE_CACHE_TTL_SECONDS = 5 * 60;
const MODEL_CATALOGUE_CACHE_STALE_SECONDS = 5 * 60;
const MY_MODELS_CACHE_TTL_SECONDS = 60;

// Bump when the ETag input changes shape so old validators stop matching.
const MODEL_LIST_ETAG_VERSION = 1;

/** JSON with object keys sorted, so equal content hashes equally whatever its key order. */
function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== "object") {
        return JSON.stringify(value) ?? "null";
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined || typeof item === "function" ? "null" : canonicalJson(item))).join(",")}]`;
    }
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
        .sort()
        .flatMap((key) => {
            const entry = record[key];
            if (entry === undefined || typeof entry === "function") return [];
            return [`${JSON.stringify(key)}:${canonicalJson(entry)}`];
        });
    return `{${entries.join(",")}}`;
}

function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Weak ETag (RFC 9110 §8.8.1) over the catalogue-describing parts of a model
 * list response. Callers leave out volatile fields such as `gateway_region`,
 * so the same catalogue served from another region keeps the same ETag. The
 * bytes can therefore differ between responses that share a validator, which
 * is exactly what a weak validator promises: semantic, not byte, equivalence.
 */
export async function computeModelListEtag(parts: Record<string, unknown>): Promise<string> {
    const input = canonicalJson({ etag_version: MODEL_LIST_ETAG_VERSION, ...parts });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    return `W/"${toBase64Url(new Uint8Array(digest))}"`;
}

/**
 * `If-None-Match` evaluation (RFC 9110 §13.1.2): weak comparison, so `W/`
 * prefixes are ignored; accepts a comma-separated list and `*`.
 */
export function ifNoneMatchMatches(header: string | null | undefined, etag: string): boolean {
    if (!header) return false;
    const opaque = (tag: string) => tag.trim().replace(/^W\//i, "").replace(/^"(.*)"$/, "$1");
    const target = opaque(etag);
    return header
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean)
        .some((tag) => tag === "*" || opaque(tag) === target);
}

/** 200 JSON with an ETag, or a body-less 304 when the client already holds it. */
async function jsonWithEtag(
    req: Request,
    body: unknown,
    etagParts: Record<string, unknown>,
    headers: Record<string, string>,
): Promise<Response> {
    const etag = await computeModelListEtag(etagParts);
    const responseHeaders = { ...headers, ETag: etag };
    if (ifNoneMatchMatches(req.headers.get("If-None-Match"), etag)) {
        return new Response(null, { status: 304, headers: responseHeaders });
    }
    return json(body, 200, responseHeaders);
}

function parsePaginationParam(raw: string | null, fallback: number, max: number): number {
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    const normalized = Math.floor(parsed);
    if (normalized <= 0) return fallback;
    if (normalized > max) return max;
    return normalized;
}

function parseOffsetParam(raw: string | null): number {
    if (!raw) return 0;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.floor(parsed);
}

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

function parseMultiValue(params: URLSearchParams, name: string): string[] {
    const values = params.getAll(name);
    if (!values.length) return [];
    return values.flatMap((value) => toStringArray(value));
}

function parseMultiValueAliases(params: URLSearchParams, names: string[]): string[] {
    return Array.from(new Set(names.flatMap((name) => parseMultiValue(params, name))));
}

function parsePathSegments(req: Request): string[] | null {
    try {
        return new URL(req.url).pathname
            .split("/")
            .map((segment) => decodeURIComponent(segment))
            .filter(Boolean);
    } catch (error) {
        if (error instanceof URIError) return null;
        throw error;
    }
}

function parseEndpointRouteModelId(req: Request): string | null {
    const segments = parsePathSegments(req);
    if (!segments) return null;
    const endpointsIndex = segments.lastIndexOf("endpoints");
    if (endpointsIndex < 2) return null;
    const author = segments[endpointsIndex - 2];
    const slug = segments[endpointsIndex - 1];
    return author && slug ? `${author}/${slug}` : null;
}

function findCatalogueModel(catalogue: CatalogueModel[], modelId: string): CatalogueModel | null {
    return catalogue.find(
        (model) => model.model_id === modelId || model.aliases.includes(modelId),
    ) ?? null;
}

function parseAvailabilityMode(raw: string | null): AvailabilityMode | null {
    if (!raw) return "active";
    const normalized = raw.trim().toLowerCase();
    if (normalized === "active" || normalized === "all") {
        return normalized;
    }
    return null;
}

function hasDeprecatedPrivacyScopeQuery(url: URL): boolean {
    return url.searchParams.has("privacy_scope") || url.searchParams.has("privacy");
}

function normalizeLifecycleStatus(
    status: string | null | undefined,
    deprecationDate: string | null | undefined,
    retirementDate: string | null | undefined
): LifecycleStatus {
    const now = Date.now();
    const retirement = toUnixSeconds(retirementDate);
    if (retirement !== null && retirement * 1000 <= now) return "retired";

    const normalized = (status ?? "").trim().toLowerCase();
    if (normalized === "retired") return "retired";

    const deprecation = toUnixSeconds(deprecationDate);
    if (deprecation !== null && deprecation * 1000 <= now) return "deprecated";
    if (normalized === "deprecated") return "deprecated";

    if (!normalized) return null;
    return "active";
}

function buildLifecycleMessage(
    lifecycleStatus: LifecycleStatus,
    deprecationDate: string | null,
    retirementDate: string | null,
    replacementModelId: string | null
): string | null {
    const replacement = replacementModelId ? ` Use "${replacementModelId}" instead.` : "";
    if (lifecycleStatus === "retired") {
        return retirementDate
            ? `Model retired on ${retirementDate}.${replacement}`
            : `Model is retired.${replacement}`;
    }
    if (lifecycleStatus === "deprecated") {
        return retirementDate
            ? `Model is deprecated and scheduled for retirement on ${retirementDate}.${replacement}`
            : deprecationDate
                ? `Model is deprecated since ${deprecationDate}.${replacement}`
                : `Model is deprecated.${replacement}`;
    }
    return null;
}

function buildReplacementByPreviousModel(catalogue: CatalogueModel[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const model of catalogue) {
        const previousModelId = String(model.previous_model_id ?? "").trim();
        const replacementModelId = String(model.model_id ?? "").trim();
        if (!previousModelId || !replacementModelId || map.has(previousModelId)) continue;
        map.set(previousModelId, replacementModelId);
    }
    return map;
}

function toUnixSeconds(value: string | null): number | null {
    if (!value) return null;
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return null;
    return Math.floor(parsed / 1000);
}

export function detailNumber(model: CatalogueModel, names: string[]): number | null {
    for (const name of names) {
        const value = model.details?.[name];
        if (typeof value !== "number" && typeof value !== "string") continue;
        if (typeof value === "string" && value.trim() === "") continue;
        const parsed = typeof value === "number" ? value : Number(value);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return null;
}

function buildDescription(model: CatalogueModel, regional = false): string {
    if (model.model_id === FREE_ROUTER_MODEL_ID) {
        return "Routes each request to an eligible free model pool with provider-aware balancing.";
    }
    const curatedDescription = model.description?.trim();
    if (curatedDescription) return curatedDescription;
    const displayName = model.name?.trim() || model.model_id;
    const organization = model.organisation_name?.trim();
    const owner = organization ? ` by ${organization}` : "";
    const input = regional ? "text" : model.input_types.length ? model.input_types.join(", ") : "unspecified";
    const output = regional ? "text" : model.output_types.length ? model.output_types.join(", ") : "unspecified";
    const availability = model.availability.active_provider_count > 0
        ? `${model.availability.active_provider_count} active provider${model.availability.active_provider_count === 1 ? "" : "s"}`
        : model.availability.status.replace(/_/g, " ");
    const endpoints = model.endpoints.length
        ? ` Supports ${model.endpoints.join(", ")}.`
        : "";
    return `${displayName}${owner} accepts ${input} input and produces ${output} output. ${availability} through Phaseo.${endpoints}`;
}

function canIncludeFreeRouter(endpoints: string[]): boolean {
    if (!endpoints.length) return true;
    const allowed = new Set(FREE_ROUTER_ENDPOINTS.map((endpoint) => endpoint.toLowerCase()));
    return endpoints.some((endpoint) => allowed.has(endpoint.trim().toLowerCase()));
}

function buildFreeRouterPricingMeters(args: {
    pricing: Record<string, any>;
    providers: Array<{ providerId: string; pricingKey: string }>;
}): PricingSummary["meters"] {
    const meters: PricingSummary["meters"] = {};
    for (const provider of args.providers) {
        const pricingCard = args.pricing?.[provider.pricingKey];
        const rules = Array.isArray(pricingCard?.rules) ? pricingCard.rules : [];
        for (const rule of rules) {
            const meter = typeof rule?.meter === "string" ? rule.meter.trim() : "";
            if (!meter || meter in meters) continue;
            const unitSize = Number(rule?.unit_size);
            meters[meter] = {
                provider_id: provider.providerId,
                unit: typeof rule?.unit === "string" ? rule.unit : "token",
                unit_size: Number.isFinite(unitSize) && unitSize > 0 ? unitSize : 1,
                price_per_unit: String(rule?.price_per_unit ?? "0"),
                currency: typeof rule?.currency === "string" ? rule.currency : null,
            };
        }
    }
    return meters;
}

function cloneJsonObject<T>(value: T): T {
    return JSON.parse(JSON.stringify(value ?? {}));
}

function toModelOffer(
    model: CatalogueModel,
    provider: CatalogueModel["providers"][number],
    regional = false,
    includeParameterSpecs = false,
) {
    return {
        provider: {
            id: provider.api_provider_id,
            name: provider.api_provider_name ?? null,
        },
        model: provider.provider_model_slug ?? null,
        status: provider.availability_status,
        status_reason: provider.availability_reason,
        routable: provider.is_active_gateway,
        endpoints: [...(provider.endpoints ?? [])],
        modalities: {
            input: regional ? ["text"] : provider.input_modalities?.length ? [...provider.input_modalities] : [...model.input_types],
            output: regional ? ["text"] : provider.output_modalities?.length ? [...provider.output_modalities] : [...model.output_types],
        },
        residency: {
            execution_regions: [...(provider.execution_regions ?? [])],
            data_regions: [...(provider.data_regions ?? [])],
        },
        capabilities: {
            parameters: [...(provider.params ?? [])],
            parameter_details: cloneJsonObject(provider.params_detail ?? {}),
            // The same details in one standard shape; opt-in on the list (?include=parameter_specs).
            ...(includeParameterSpecs ? { parameter_specs: normalizeParameterSpecs(provider.params_detail ?? {}) } : {}),
        },
        // Catalogue objects cached before this field existed lack it; those
        // routes were listed on standard pricing only.
        service_tiers: Array.isArray(provider.service_tiers)
            ? [...provider.service_tiers]
            : ["standard" as OfferServiceTier],
        routing: {
            provider: provider.provider_routing_status,
            model: provider.model_routing_status,
            capability: provider.capability_status,
        },
        effective: {
            from: provider.effective_from,
            to: provider.effective_to,
        },
        pricing: model.provider_pricing?.[provider.api_provider_id]
            ?? scopePricingSummary(model.pricing, new Set([provider.api_provider_id])),
    };
}

function mergeParamDetail(a: SupportedParamDetail, b: SupportedParamDetail): SupportedParamDetail {
    const merged: SupportedParamDetail = { ...a, ...b };
    const values = [
        ...(Array.isArray(a.values) ? a.values : []),
        ...(Array.isArray(b.values) ? b.values : []),
    ];
    if (values.length > 0) {
        merged.values = Array.from(new Set(values.map((value) => JSON.stringify(value))))
            .map((value) => JSON.parse(value))
            .sort((left, right) => String(left).localeCompare(String(right)));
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

function mergeParamDetails(...items: Array<SupportedParamDetails | undefined | null>): SupportedParamDetails {
    const out: SupportedParamDetails = {};
    for (const item of items) {
        if (!item) continue;
        for (const [name, detail] of Object.entries(item)) {
            out[name] = out[name] ? mergeParamDetail(out[name], detail) : { ...detail };
        }
    }
    return out;
}

function detailsForParamNames(params: string[], providerId: string): SupportedParamDetails {
    return Object.fromEntries(
        params.map((param) => [
            param,
            {
                supported: true,
                providers: [providerId],
            },
        ])
    );
}

async function buildFreeRouterCatalogueModel(args: {
    workspaceId: string;
    apiKeyId: string;
    endpoints: string[];
    catalogue: CatalogueModel[];
    freeContext?: Awaited<ReturnType<typeof fetchGatewayContext>> | null;
}): Promise<{ model: CatalogueModel; routes: Map<string, PolicyRouteFacts> } | null> {
    if (!canIncludeFreeRouter(args.endpoints)) return null;

    try {
        const freeContext = args.freeContext === undefined
            ? await fetchGatewayContext({
                workspaceId: args.workspaceId,
                apiKeyId: args.apiKeyId,
                model: FREE_ROUTER_MODEL_ID,
                endpoint: "text.generate",
            })
            : args.freeContext;
        if (!freeContext) return null;
        if (!Array.isArray(freeContext.providers) || freeContext.providers.length === 0) {
            return null;
        }

        const matchedConcreteModels: CatalogueModel[] = [];
        const providers: CatalogueModel["providers"] = [];
        const providerKeySet = new Set<string>();
        // Each offer's concrete model and data facts, as the request pipeline checks them (/models/me's policy check).
        const routes = new Map<string, PolicyRouteFacts>();
        for (const snapshot of freeContext.providers) {
            const providerId = String(snapshot.providerId ?? "").trim();
            const apiModelId = String(snapshot.apiModelId ?? "").trim();
            if (!providerId || !apiModelId || providerKeySet.has(providerId)) continue;

            const concreteModel = args.catalogue.find((model) => model.model_id === apiModelId);
            if (!concreteModel) continue;

            const concreteProvider = concreteModel.providers.find((provider) => provider.api_provider_id === providerId);
            if (!concreteProvider) continue;

            providerKeySet.add(providerId);
            matchedConcreteModels.push(concreteModel);
            routes.set(providerId, {
                apiModelId,
                capabilityParams: (snapshot.capabilityParams ?? {}) as Record<string, unknown>,
                facts: {
                    zeroDataRetention: snapshot.zeroDataRetention ?? null,
                    promptTrainingPolicy: snapshot.promptTrainingPolicy ?? null,
                    dataPolicyTier: snapshot.dataPolicyTier ?? null,
                    dataPolicyConfidence: snapshot.dataPolicyConfidence ?? null,
                    dataPolicyVariant: snapshot.dataPolicyVariant ?? null,
                },
            });
            providers.push({
                ...concreteProvider,
                params: Array.from(
                    new Set([
                        ...concreteProvider.params,
                        ...Object.keys(snapshot.capabilityParams ?? {}),
                    ])
                ).sort(),
                params_detail: mergeParamDetails(
                    concreteProvider.params_detail,
                    detailsForParamNames(Object.keys(snapshot.capabilityParams ?? {}), providerId)
                ),
            });
        }

        if (!providers.length || !matchedConcreteModels.length) {
            return null;
        }

        const endpoints = Array.from(
            new Set(
                matchedConcreteModels
                    .flatMap((model) => model.endpoints)
                    .filter((endpoint) => FREE_ROUTER_ENDPOINTS.includes(endpoint as (typeof FREE_ROUTER_ENDPOINTS)[number]))
            )
        );
        const inputTypes = Array.from(new Set(matchedConcreteModels.flatMap((model) => model.input_types))).sort();
        const outputTypes = Array.from(new Set(matchedConcreteModels.flatMap((model) => model.output_types))).sort();
        const supportedParams = Array.from(
            new Set([
                ...matchedConcreteModels.flatMap((model) => model.supported_params),
                ...providers.flatMap((provider) => provider.params),
            ])
        ).sort();
        const supportedParamsDetail = mergeParamDetails(
            ...matchedConcreteModels.map((model) => model.supported_params_detail),
            ...providers.map((provider) => provider.params_detail)
        );

        return { routes, model: {
            model_id: FREE_ROUTER_MODEL_ID,
            base_model_id: FREE_ROUTER_MODEL_ID,
            variant_kind: "standard",
            previous_model_id: null,
            replacement_model_id: null,
            name: FREE_ROUTER_NAME,
            description: null,
            release_date: null,
            deprecation_date: null,
            retirement_date: null,
            status: "active",
            organisation_id: "phaseo",
            organisation_name: "Phaseo",
            organisation_colour: null,
            aliases: [],
            endpoints,
            input_types: inputTypes,
            output_types: outputTypes,
            details: {},
            providers,
            provider_endpoint_capabilities: {},
            supported_params: supportedParams,
            supported_params_detail: supportedParamsDetail,
            top_provider: providers[0]?.api_provider_id ?? null,
            pricing: {
                pricing_plan: "standard",
                meters: buildFreeRouterPricingMeters({
                    pricing: freeContext.pricing ?? {},
                    providers: freeContext.providers.map((provider) => ({
                        providerId: provider.providerId,
                        pricingKey: provider.pricingKey,
                    })),
                }),
            },
            provider_pricing: {},
            provider_endpoint_pricing: {},
            availability: {
                status: "active",
                provider_count: providers.length,
                active_provider_count: providers.length,
                coming_soon_provider_count: 0,
                inactive_provider_count: 0,
            },
        } };
    } catch {
        return null;
    }
}

function buildModelVariants(catalogue: CatalogueModel[]): Map<string, ModelVariantLinks> {
    const byBaseModel = new Map<string, ModelVariantLinks>();
    for (const model of catalogue) {
        const baseModelId = model.base_model_id || model.model_id;
        const kind = model.variant_kind || "standard";
        const variants = byBaseModel.get(baseModelId) ?? {};
        variants[kind] = {
            model_id: model.model_id,
            name: model.name?.trim() || model.model_id,
        };
        byBaseModel.set(baseModelId, variants);
    }
    return byBaseModel;
}

function toPhaseoModel(
    model: CatalogueModel,
    replacementModelId: string | null,
    variants: ModelVariantLinks,
	regional = false,
    includeParameterSpecs = false,
) {
    const lifecycleStatus = normalizeLifecycleStatus(model.status, model.deprecation_date, model.retirement_date);
    return {
        id: model.model_id,
        base_model_id: model.base_model_id || model.model_id,
        variant: model.variant_kind || "standard",
        variants,
        name: model.name?.trim() || model.model_id,
        description: buildDescription(model, regional),
        organization: model.organisation_id ? {
            id: model.organisation_id,
            name: model.organisation_name,
            color: model.organisation_colour,
        } : null,
        aliases: [...model.aliases],
        lifecycle: {
            status: lifecycleStatus,
            released_at: model.release_date,
            deprecated_at: model.deprecation_date,
            retires_at: model.retirement_date,
            replacement_id: replacementModelId,
            message: buildLifecycleMessage(
                lifecycleStatus,
                model.deprecation_date,
                model.retirement_date,
                replacementModelId
            ),
        },
        modalities: {
            input: regional ? ["text"] : [...model.input_types],
            output: regional ? ["text"] : [...model.output_types],
        },
        limits: {
            input_tokens: detailNumber(model, ["input_context_length", "context_length"]),
            output_tokens: detailNumber(model, ["output_context_length", "max_output_tokens", "max_completion_tokens"]),
        },
        capabilities: {
            endpoints: [...model.endpoints],
            parameters: [...model.supported_params],
            parameter_details: cloneJsonObject(model.supported_params_detail ?? {}),
        },
        availability: {
            status: model.availability.status,
            provider_count: model.availability.provider_count,
            active_provider_count: model.availability.active_provider_count,
            coming_soon_provider_count: model.availability.coming_soon_provider_count ?? 0,
            inactive_provider_count: model.availability.inactive_provider_count,
        },
        pricing: cloneJsonObject(model.pricing),
        offers: model.providers.map((provider) => toModelOffer(model, provider, regional, includeParameterSpecs)),
    };
}

type ModelListSort = "relevance" | "input_price" | "output_price" | "context_length" | "provider_count";
type ModelListSortOrder = "asc" | "desc";
type PhaseoModel = ReturnType<typeof toPhaseoModel>;

function normalizeModelSearch(value: string | null | undefined): string {
    return value?.trim().toLowerCase() ?? "";
}

function modelTokenRate(model: PhaseoModel, meterNames: string[]): number | null {
    const meters = model.pricing.meters as Record<string, unknown>;
    const meter = meterNames.map((name) => meters[name]).find(Boolean);
    if (!meter || typeof meter !== "object") return null;
    const record = meter as Record<string, unknown>;
    if (String(record.currency ?? "").trim().toUpperCase() !== "USD") return null;
    const price = Number(record.price_per_unit);
    const unitSize = Number(record.unit_size);
    if (!Number.isFinite(price) || !Number.isFinite(unitSize) || unitSize <= 0) return null;
    return price / unitSize;
}

function modelSortValue(model: PhaseoModel, sortBy: Exclude<ModelListSort, "relevance">): number | null {
    switch (sortBy) {
        case "input_price":
            return modelTokenRate(model, ["input_tokens", "input_text_tokens"]);
        case "output_price":
            return modelTokenRate(model, ["output_tokens", "output_text_tokens"]);
        case "context_length":
            return model.limits.input_tokens;
        case "provider_count":
            return model.offers.filter((offer) => offer.routable).length;
    }
}

function filterAndSortModels(
    models: PhaseoModel[],
    filters: {
        search: string;
        provider: string;
        inputModality: string;
        minimumContextTokens: number | null;
        maximumInputPricePerMillion: number | null;
        gatewayAvailableOnly: boolean;
        sortBy: ModelListSort;
        sortOrder: ModelListSortOrder | null;
    },
): PhaseoModel[] {
    const queryTerms = normalizeModelSearch(filters.search).split(/\s+/).filter(Boolean);
    const providerQuery = normalizeModelSearch(filters.provider);
    const hasFilters = queryTerms.length > 0 || providerQuery || filters.inputModality
        || filters.minimumContextTokens !== null || filters.maximumInputPricePerMillion !== null
        || filters.gatewayAvailableOnly;
    const filtered = !hasFilters ? models : models.filter((model) => {
        if (queryTerms.length) {
            const searchable = normalizeModelSearch([
                model.id, model.name, model.description, model.organization?.name,
            ].filter(Boolean).join(" "));
            if (!queryTerms.every((term) => searchable.includes(term))) return false;
        }
        if (providerQuery && !normalizeModelSearch(model.organization?.name).includes(providerQuery)
            && !model.offers.some((offer) => offer.routable && normalizeModelSearch(offer.provider.name).includes(providerQuery))) {
            return false;
        }
        if (filters.inputModality && !model.modalities.input.some((input) => normalizeModelSearch(input) === filters.inputModality)) return false;
        if (filters.minimumContextTokens !== null && !((model.limits.input_tokens ?? 0) >= filters.minimumContextTokens)) return false;
        if (filters.maximumInputPricePerMillion !== null) {
            const inputPrice = modelTokenRate(model, ["input_tokens", "input_text_tokens"]);
            if (inputPrice === null || inputPrice * 1_000_000 > filters.maximumInputPricePerMillion) return false;
        }
        return !filters.gatewayAvailableOnly || model.offers.some((offer) => offer.routable);
    });
    const { sortBy } = filters;
    if (sortBy === "relevance" || filtered.length < 2) return filtered;
    const direction = filters.sortOrder ?? (sortBy === "input_price" || sortBy === "output_price" ? "asc" : "desc");
    const ranked = filtered.map((model) => ({ model, value: modelSortValue(model, sortBy) }));
    ranked.sort((left, right) => {
        if (left.value === null && right.value === null) return left.model.id.localeCompare(right.model.id);
        if (left.value === null) return 1;
        if (right.value === null) return -1;
        const comparison = left.value - right.value;
        return comparison === 0
            ? left.model.id.localeCompare(right.model.id)
            : direction === "asc" ? comparison : -comparison;
    });
    return ranked.map(({ model }) => model);
}

function parseOptionalNonNegativeNumber(raw: string | null): number | null | "invalid" {
    if (raw === null) return null;
    if (!raw.trim()) return "invalid";
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : "invalid";
}

async function fetchWorkspacePrivateCatalogue(args: {
    workspaceId: string;
    endpoints: string[];
    modelIds: string[];
    providerIds: string[];
    organisationIds: string[];
    inputTypes: string[];
    outputTypes: string[];
}) {
    if (args.providerIds.length && !args.providerIds.some((id) => id === "private" || id === "private-model")) return [];
    if (args.organisationIds.length && !args.organisationIds.includes("private")) return [];
    if (args.inputTypes.length && !args.inputTypes.includes("text")) return [];
    if (args.outputTypes.length && !args.outputTypes.includes("text")) return [];
    const { data, error } = await getSupabaseAdmin().from("workspace_private_models")
        .select("model_id,name,description,supports_responses,input_modalities,output_modalities,context_length,max_output_tokens,created_at")
        .eq("workspace_id", args.workspaceId)
        .eq("enabled", true)
        .order("model_id");
    if (error) throw new Error(`private_model_catalogue_failed:${error.message ?? "unknown"}`);
    return (data ?? []).flatMap((row: any) => {
        if (args.modelIds.length && !args.modelIds.includes(String(row.model_id))) return [];
        const availableEndpoints = ["chat/completions", "messages", ...(row.supports_responses ? ["responses"] : [])];
        if (args.endpoints.length && !args.endpoints.some((endpoint) => availableEndpoints.includes(endpoint))) return [];
        return [{
            id: String(row.model_id),
            base_model_id: String(row.model_id),
            variant: "standard",
            variants: {},
            name: String(row.name),
            description: String(row.description ?? "Workspace-owned private model."),
            organization: { id: "private", name: "Private", color: null },
            aliases: [],
            lifecycle: {
                status: "active",
                released_at: row.created_at ?? null,
                deprecated_at: null,
                retires_at: null,
                replacement_id: null,
                message: null,
            },
            modalities: {
                input: Array.isArray(row.input_modalities) ? row.input_modalities : ["text"],
                output: Array.isArray(row.output_modalities) ? row.output_modalities : ["text"],
            },
            limits: {
                input_tokens: row.context_length ?? null,
                output_tokens: row.max_output_tokens ?? null,
            },
            capabilities: { endpoints: availableEndpoints, parameters: [], parameter_details: {} },
            availability: {
                status: "active",
                provider_count: 1,
                active_provider_count: 1,
                coming_soon_provider_count: 0,
                inactive_provider_count: 0,
            },
            pricing: { pricing_plan: "byok", meters: {} },
            offers: [{
                provider: { id: "private-model", name: "Private" },
                model: String(row.model_id),
                status: "active",
                status_reason: null,
                routable: true,
                endpoints: availableEndpoints,
                modalities: {
                    input: Array.isArray(row.input_modalities) ? row.input_modalities : ["text"],
                    output: Array.isArray(row.output_modalities) ? row.output_modalities : ["text"],
                },
                residency: { execution_regions: [], data_regions: [] },
                capabilities: { parameters: [], parameter_details: {} },
                service_tiers: ["standard"],
                routing: { provider: "active", model: "active", capability: "active" },
                effective: { from: null, to: null },
                pricing: { pricing_plan: "byok", meters: {} },
            }],
        }];
    });
}

/** What one listing asks the catalogue for (GET /v1/models filters, or none for a whole-catalogue check). */
export type ModelListingQuery = {
    modelIds: string[];
    endpoints: string[];
    statuses: string[];
    providerIds: string[];
    providerStatuses: string[];
    providerRoutingStatuses: string[];
    modelRoutingStatuses: string[];
    capabilityStatuses: string[];
    providerAvailabilityStatuses: string[];
    providerAvailabilityReasons: string[];
    organisationIds: string[];
    inputTypes: string[];
    outputTypes: string[];
    params: string[];
    availability: AvailabilityMode;
    includeParameterSpecs: boolean;
    gatewayRegion: ReturnType<typeof normalizeGatewayRoutingRegion>;
};

/** The whole active catalogue, unfiltered: what a workspace member's model access is worked out over. */
export function wholeCatalogueQuery(gatewayRegion: ModelListingQuery["gatewayRegion"]): ModelListingQuery {
    return {
        modelIds: [], endpoints: [], statuses: [], providerIds: [], providerStatuses: [], providerRoutingStatuses: [],
        modelRoutingStatuses: [], capabilityStatuses: [], providerAvailabilityStatuses: [], providerAvailabilityReasons: [],
        organisationIds: [], inputTypes: [], outputTypes: [], params: [], availability: "active",
        includeParameterSpecs: false, gatewayRegion,
    };
}

/**
 * The models a workspace lists (the shared catalogue, the Free router as the key would get it, and the workspace's
 * private models), and what a policy permits of them. Shared by GET /v1/models(/me) and the web's model access
 * check (/internal/model-access), so both filter the same list the same way. Without a key (`apiKeyId` null) the
 * Free router is left out: which models it serves depends on the key.
 */
export async function loadModelListing(
    owner: { workspaceId: string; apiKeyId: string | null },
    query: ModelListingQuery,
    policyInput: WorkspacePolicy | Promise<WorkspacePolicy> | null,
): Promise<{ listed: PhaseoModel[]; permitted: PhaseoModel[]; policy: WorkspacePolicy | null }> {
    const {
        modelIds, endpoints, statuses, providerIds, providerStatuses, providerRoutingStatuses, modelRoutingStatuses,
        capabilityStatuses, providerAvailabilityStatuses, providerAvailabilityReasons, organisationIds, inputTypes,
        outputTypes, params, includeParameterSpecs, gatewayRegion,
    } = query;
    const availabilityMode = query.availability;
    // A rejected policy read must not go unhandled while the catalogue loads; it is awaited (and thrown) below.
    const policyPromise = Promise.resolve(policyInput);
    policyPromise.catch(() => undefined);
    let prefetchedFreeContext: Awaited<ReturnType<typeof fetchGatewayContext>> | null | undefined;
    let catalogueModelIds = modelIds;
    let freeRouterModelIds: string[] = [];
    if (owner.apiKeyId && modelIds.includes(FREE_ROUTER_MODEL_ID) && canIncludeFreeRouter(endpoints)) {
        try {
            prefetchedFreeContext = await fetchGatewayContext({
                workspaceId: owner.workspaceId,
                apiKeyId: owner.apiKeyId,
                model: FREE_ROUTER_MODEL_ID,
                endpoint: "text.generate",
            });
            catalogueModelIds = modelIds.filter((modelId) => modelId !== FREE_ROUTER_MODEL_ID);
            freeRouterModelIds = Array.from(new Set(
                prefetchedFreeContext.providers
                    .map((provider) => String(provider.apiModelId ?? "").trim())
                    .filter(Boolean)
            )).slice(0, MAX_EXACT_MODEL_IDS);
        } catch {
            prefetchedFreeContext = null;
            catalogueModelIds = modelIds.filter((modelId) => modelId !== FREE_ROUTER_MODEL_ID);
        }
    }
    const catalogueArgs = {
        modelIds: catalogueModelIds,
        endpoints,
        statuses,
        providerIds,
        providerStatuses,
        providerRoutingStatuses,
        modelRoutingStatuses,
        capabilityStatuses,
        providerAvailabilityStatuses,
        providerAvailabilityReasons,
        organisationIds,
        inputTypes,
        outputTypes,
        params,
        availability: availabilityMode,
			...(gatewayRegion ? { region: gatewayRegion, textOnly: true } : {}),
		};
    const catalogue = await fetchCatalogue(catalogueArgs);
    if (freeRouterModelIds.length) {
        const freeRouterCatalogue = await fetchCatalogue({
            ...catalogueArgs,
            modelIds: freeRouterModelIds,
        });
        const knownModelIds = new Set(catalogue.map((model) => model.model_id));
        catalogue.push(...freeRouterCatalogue.filter((model) => !knownModelIds.has(model.model_id)));
    }
    const freeRouter = owner.apiKeyId === null ? null : await buildFreeRouterCatalogueModel({
        workspaceId: owner.workspaceId,
        apiKeyId: owner.apiKeyId,
        endpoints,
        catalogue,
        freeContext: prefetchedFreeContext,
    });
    const freeRouterModel = freeRouter?.model ?? null;
    const enrichedCatalogue =
        freeRouterModel && !catalogue.some((model) => model.model_id === freeRouterModel.model_id)
            ? [freeRouterModel, ...catalogue]
            : catalogue;
    const replacementByPreviousModel = buildReplacementByPreviousModel(enrichedCatalogue);
    const variantsByBaseModel = buildModelVariants(enrichedCatalogue);
    const publicModels = enrichedCatalogue
        .filter((model) => !modelIds.length || modelIds.includes(model.model_id))
        .map((model) =>
            toPhaseoModel(
                model,
                model.replacement_model_id ?? replacementByPreviousModel.get(model.model_id) ?? null,
                variantsByBaseModel.get(model.base_model_id || model.model_id) ?? {},
					gatewayRegion !== null,
                includeParameterSpecs,
            )
        );
    const privateModels = await fetchWorkspacePrivateCatalogue({
        workspaceId: owner.workspaceId,
        endpoints,
        modelIds,
        providerIds,
        organisationIds,
        inputTypes,
        outputTypes,
    });
    const privateByModelId = new Map(privateModels.map((model) => [model.id, model]));
    const mergedPublicModels = publicModels.map((model) => {
        const privateModel = privateByModelId.get(model.id);
        if (!privateModel) return model;
        privateByModelId.delete(model.id);
        return {
            ...model,
            offers: [...model.offers, ...privateModel.offers],
            availability: {
                ...model.availability,
                provider_count: model.availability.provider_count + privateModel.availability.provider_count,
                active_provider_count: model.availability.active_provider_count + privateModel.availability.active_provider_count,
            },
        };
    });
    const listed = [...privateByModelId.values(), ...mergedPublicModels] as PhaseoModel[];
    const policy = await policyPromise;
    // What the request pipeline checks per route, which the listing doesn't show: the Free router's concrete
    // models and data facts, and each text route's id (its effective data policy is read by it).
    const routeFacts = new Map<string, Map<string, PolicyRouteFacts>>();
    if (policy) {
        for (const model of enrichedCatalogue) {
            if (model.model_id === FREE_ROUTER_MODEL_ID && freeRouter) { routeFacts.set(model.model_id, freeRouter.routes); continue; }
            routeFacts.set(model.model_id, new Map(model.providers.map((provider) => {
                const routeId = provider.route_id_by_endpoint?.["text.generate"];
                return [provider.api_provider_id, routeId ? { routeId } : {}];
            })));
        }
    }
    const permitted = policy ? await modelsForPolicy(listed, policy, routeFacts) : listed;
    return { listed, permitted, policy };
}

export function handleModels(req: Request) {
    return listModels(req, "shared");
}

/** GET /v1/models/me: the catalogue as this key may use it, after its workspace, department, member and key guardrails. */
export function handleMyModels(req: Request) {
    return listModels(req, "me");
}

async function listModels(req: Request, scope: "shared" | "me") {
    const url = new URL(req.url);
    const gatewayRegion = normalizeGatewayRoutingRegion(
		getBindingsIfConfigured()?.GATEWAY_ROUTING_REGION,
	);
    if (hasDeprecatedPrivacyScopeQuery(url)) {
        return json(
            {
                ok: false,
                error: "invalid_request",
                message: "privacy_scope query is no longer supported. Use /models.",
            },
            400,
            { "Cache-Control": "no-store" }
        );
    }
    const limit = parsePaginationParam(url.searchParams.get("limit"), DEFAULT_LIMIT, MAX_LIMIT);
    const offset = parseOffsetParam(url.searchParams.get("offset"));
    if (offset > MAX_OFFSET) {
        return json(
            {
                ok: false,
                error: "invalid_request",
                message: `offset must be <= ${MAX_OFFSET}`,
                max_offset: MAX_OFFSET,
            },
            400,
            { "Cache-Control": "no-store" }
        );
    }

    const search = url.searchParams.get("search")?.trim() ?? "";
    const providerSearch = url.searchParams.get("provider_search")?.trim() ?? "";
    const inputModality = normalizeModelSearch(url.searchParams.get("input_modality"));
    const minimumContextTokens = parseOptionalNonNegativeNumber(url.searchParams.get("minimum_context_tokens"));
    const maximumInputPricePerMillion = parseOptionalNonNegativeNumber(url.searchParams.get("maximum_input_price_per_million"));
    const gatewayAvailableRaw = url.searchParams.get("gateway_available_only");
    const gatewayAvailableOnly = gatewayAvailableRaw === "true";
    const sortByRaw = url.searchParams.get("sort_by") ?? "relevance";
    const sortOrderRaw = url.searchParams.get("sort_order");
    const validSorts: ModelListSort[] = ["relevance", "input_price", "output_price", "context_length", "provider_count"];
    if (
        search.length > 200
        || providerSearch.length > 100
        || (inputModality && !["text", "image", "audio", "video"].includes(inputModality))
        || minimumContextTokens === "invalid"
        || maximumInputPricePerMillion === "invalid"
        || (gatewayAvailableRaw !== null && gatewayAvailableRaw !== "true" && gatewayAvailableRaw !== "false")
        || !validSorts.includes(sortByRaw as ModelListSort)
        || (sortOrderRaw !== null && sortOrderRaw !== "asc" && sortOrderRaw !== "desc")
    ) {
        return json(
            { ok: false, error: "invalid_request", message: "Invalid model discovery filter." },
            400,
            { "Cache-Control": "no-store" },
        );
    }

    const auth = await guardAuth(req, { allowOAuthJwt: true });
    if (!auth.ok) {
        return (auth as GuardErr).response;
    }
    const scopeError = requireCapability(auth.value, CAPABILITIES.MODELS_READ);
    if (scopeError) return scopeError;
    // An OAuth access token (a CLI or app sign-in) is not a key: its apiKeyId is the client id. It gets the rules of
    // the person who signed in (the workspace, their departments and their own), as a key they create would.
    // An OAuth-delegated key (Phaseo desktop's, a third-party app's) is a real key and keeps the key path.
    const oauthUserId = auth.value.oauthAccessToken ? String(auth.value.userId ?? "").trim() : "";
    if (scope === "me" && auth.value.oauthAccessToken && !oauthUserId) {
        return json({ ok: false, error: "unauthorized", message: "This sign-in has no user. Sign in again." }, 401, { "Cache-Control": "no-store" });
    }

    const requestedFormat = url.searchParams.get("format")?.trim().toLowerCase() === "openai"
        ? { ok: true as const, format: "openai" as const }
        : parseFeedFormat(url);
    if (requestedFormat.ok === false) {
        return json(
            {
                ok: false,
                error: "invalid_request",
                message: "format must be one of: json, openai, rss, atom",
                provided: requestedFormat.raw,
            },
            400,
            { "Cache-Control": "no-store" }
        );
    }

    const cacheScope = scope === "me" ? "models:me:v1" : "models:shared:v1";

    // A key's own list follows guardrail edits, so clients re-check it after a minute (cheaply, with If-None-Match).
    const cacheOptions = scope === "me"
        ? { scope: cacheScope, ttlSeconds: MY_MODELS_CACHE_TTL_SECONDS, staleSeconds: 0, varyHeaders: [] }
        : {
            scope: cacheScope,
            ttlSeconds: MODEL_CATALOGUE_CACHE_TTL_SECONDS,
            staleSeconds: MODEL_CATALOGUE_CACHE_STALE_SECONDS,
            varyHeaders: [],
        };

    const endpoints = parseMultiValue(url.searchParams, "endpoints");
    const includeParameterSpecs = parseMultiValue(url.searchParams, "include").includes("parameter_specs");
    const statuses = parseMultiValue(url.searchParams, "status");
    const providerIds = parseMultiValue(url.searchParams, "provider");
    const providerStatuses = parseMultiValue(url.searchParams, "provider_status");
    const providerRoutingStatuses = parseMultiValue(
        url.searchParams,
        "provider_routing_status"
    );
    const modelRoutingStatuses = parseMultiValue(
        url.searchParams,
        "model_routing_status"
    );
    const capabilityStatuses = parseMultiValue(url.searchParams, "capability_status");
    const providerAvailabilityStatuses = parseMultiValue(
        url.searchParams,
        "provider_availability_status"
    );
    const providerAvailabilityReasons = parseMultiValue(
        url.searchParams,
        "provider_availability_reason"
    );
    const modelIds = Array.from(new Set([
        ...parseMultiValue(url.searchParams, "model_id"),
        ...parseMultiValue(url.searchParams, "id"),
    ]));
    if (
        modelIds.length > MAX_EXACT_MODEL_IDS
        || modelIds.some((modelId) => modelId.length > MAX_MODEL_ID_LENGTH)
        || modelIds.reduce((total, modelId) => total + modelId.length, 0) > MAX_MODEL_IDS_TOTAL_LENGTH
    ) {
        return json(
            { ok: false, error: "invalid_request", message: "Too many or oversized model identifiers." },
            400,
            { "Cache-Control": "no-store" },
        );
    }
    const organisationIds = parseMultiValue(url.searchParams, "organisation");
    const inputTypes = parseMultiValueAliases(url.searchParams, ["input_types", "input_modalities"]);
    const outputTypes = parseMultiValueAliases(url.searchParams, ["output_types", "output_modalities"]);
    const params = parseMultiValueAliases(url.searchParams, ["params", "supported_parameters"]);
    const availabilityMode = parseAvailabilityMode(url.searchParams.get("availability"));
    if (availabilityMode === null) {
        return json(
            {
                ok: false,
                error: "invalid_request",
                message: "availability must be one of: active, all",
            },
            400,
            { "Cache-Control": "no-store" }
        );
    }

    try {
        // The key's rules, read alongside the catalogue; the listing is filtered before search and paging, so totals
        // and pages count only what the key may use.
        const policy = scope !== "me"
            ? null
            : oauthUserId
                ? fetchMemberWorkspacePolicy({ workspaceId: auth.value.workspaceId, userId: oauthUserId })
                : fetchWorkspacePolicy({ workspaceId: auth.value.workspaceId, apiKeyId: auth.value.apiKeyId });
        const { listed, permitted, policy: appliedPolicy } = await loadModelListing(
            { workspaceId: auth.value.workspaceId, apiKeyId: auth.value.apiKeyId },
            {
                modelIds,
                endpoints,
                statuses,
                providerIds,
                providerStatuses,
                providerRoutingStatuses,
                modelRoutingStatuses,
                capabilityStatuses,
                providerAvailabilityStatuses,
                providerAvailabilityReasons,
                organisationIds,
                inputTypes,
                outputTypes,
                params,
                availability: availabilityMode,
                includeParameterSpecs,
                gatewayRegion,
            },
            policy,
        );
        // What the key's rules leave out of this listing (before search), so apps can say why a model is missing.
        const access = appliedPolicy ? modelAccessSummary(listed, permitted, appliedPolicy) : undefined;
        const models = filterAndSortModels(
            permitted,
            {
                search,
                provider: providerSearch,
                inputModality,
                minimumContextTokens,
                maximumInputPricePerMillion,
                gatewayAvailableOnly,
                sortBy: sortByRaw as ModelListSort,
                sortOrder: sortOrderRaw as ModelListSortOrder | null,
            },
        );
        // OpenAI model discovery has no pagination contract. Return all matches
        // unless the caller explicitly opts into Phaseo's limit parameter.
        const paged = models.slice(offset, requestedFormat.format === "openai" && !url.searchParams.has("limit")
            ? undefined : offset + limit);
        const headers = cacheHeaders({ ...cacheOptions, varyHeaders: ["Authorization"] });
        if (requestedFormat.format === "openai") {
            const data = paged.map(model => ({
                id: model.id,
                object: "model",
                created: Math.max(0, toUnixSeconds(model.lifecycle.released_at) ?? 0),
                owned_by: model.organization?.id ?? "phaseo",
            }));
            // The ETag covers what this format serves, so catalogue changes that
            // the OpenAI shape does not expose (prices, offers) keep it stable.
            return await jsonWithEtag(req, { object: "list", data }, {
                format: "openai",
                limit: url.searchParams.has("limit") ? limit : null,
                offset,
                total: models.length,
                models: data,
            }, headers);
        }
        if (requestedFormat.format !== "json") {
            const items: FeedItem[] = paged.map((model) => ({
                id: model.id,
                title: model.name,
                summary: model.description,
                updatedAt: model.lifecycle.released_at,
            }));
            return buildFeedResponse({
                url,
                format: requestedFormat.format,
                title: "Phaseo Gateway Models",
                description: "Gateway-served AI models available via Phaseo.",
                items,
                headers,
            });
        }
        return await jsonWithEtag(
            req,
            {
                ok: true,
                availability_mode: availabilityMode,
                gateway_region: gatewayRegion,
                limit,
                offset,
                total: models.length,
                models: paged,
                ...(access ? { access } : {}),
            },
            // gateway_region is deliberately left out: the same catalogue served
            // from another region keeps the same ETag. That is why the ETag is
            // weak: responses sharing it are equivalent, not byte-identical.
            {
                format: "json",
                availability_mode: availabilityMode,
                limit,
                offset,
                total: models.length,
                models: paged,
                ...(access ? { access } : {}),
            },
            headers,
        );
    } catch (error: any) {
        return json(
            { ok: false, error: "failed", message: String(error?.message ?? error) },
            500,
            { "Cache-Control": "no-store" }
        );
    }
}

export async function handleModelEndpoints(req: Request) {
    const url = new URL(req.url);
    const modelId = parseEndpointRouteModelId(req);
    if (!modelId) {
        return json(
            {
                ok: false,
                error: "invalid_request",
                message: "Model path must be /models/{author}/{slug}/endpoints.",
            },
            400,
            { "Cache-Control": "no-store" },
        );
    }

    const auth = await guardAuth(req, { allowOAuthJwt: true });
    if (!auth.ok) return (auth as GuardErr).response;
    const scopeError = requireCapability(auth.value, CAPABILITIES.MODELS_READ);
    if (scopeError) return scopeError;

    const availabilityMode = parseAvailabilityMode(url.searchParams.get("availability"));
    if (availabilityMode === null) {
        return json(
            {
                ok: false,
                error: "invalid_request",
                message: "availability must be one of: active, all",
            },
            400,
            { "Cache-Control": "no-store" },
        );
    }

    const providerIds = parseMultiValue(url.searchParams, "provider");
    const providerStatuses = parseMultiValue(url.searchParams, "provider_status");
    const providerRoutingStatuses = parseMultiValue(url.searchParams, "provider_routing_status");
    const modelRoutingStatuses = parseMultiValue(url.searchParams, "model_routing_status");
    const capabilityStatuses = parseMultiValue(url.searchParams, "capability_status");
    const providerAvailabilityStatuses = parseMultiValue(url.searchParams, "provider_availability_status");
    const providerAvailabilityReasons = parseMultiValue(url.searchParams, "provider_availability_reason");
    const statuses = parseMultiValue(url.searchParams, "status");
    const params = parseMultiValueAliases(url.searchParams, ["params", "supported_parameters"]);

    const sharedFilters = {
        providerIds,
        providerStatuses,
        providerRoutingStatuses,
        modelRoutingStatuses,
        capabilityStatuses,
        providerAvailabilityStatuses,
        providerAvailabilityReasons,
        statuses,
        availability: availabilityMode,
    } as const;

    try {
        const baseCatalogue = await fetchCatalogue(sharedFilters);
        const model = findCatalogueModel(baseCatalogue, modelId);
        if (!model) {
            return json(
                { ok: false, error: "not_found", message: `Model ${modelId} was not found.` },
                404,
                { "Cache-Control": "no-store" },
            );
        }

        const canonicalEndpoints = Array.from(new Set(
            model.endpoints.map((endpoint) => getEndpointMetadata(endpoint).id),
        ));
        const filteredCatalogue = await fetchCatalogue({
            ...sharedFilters,
            endpoints: canonicalEndpoints,
            params,
        });
        const filteredModel = findCatalogueModel(filteredCatalogue, model.model_id);
        const endpointModels = canonicalEndpoints.map((endpoint) => ({
            endpoint,
            model: filteredModel,
        }));

        const endpoints = endpointModels.flatMap(({ endpoint, model: endpointModel }) => {
            if (!endpointModel) return [];
            const metadata = getEndpointMetadata(endpoint);
            const endpointProviders = Object.entries(
                endpointModel.provider_endpoint_capabilities ?? {},
            ).flatMap(([providerId, capabilities]) =>
                Object.entries(capabilities)
                    .filter(([capabilityId]) => getEndpointMetadata(capabilityId).id === metadata.id)
                    .map(([capabilityId, provider]) => ({ providerId, capabilityId, provider })),
            );
            return endpointProviders.map(({ providerId, capabilityId, provider }) => {
                const pricing = endpointModel
                    .provider_endpoint_pricing?.[providerId]?.[capabilityId]
                    ?? endpointModel.provider_pricing?.[providerId]
                    ?? scopePricingSummary(endpointModel.pricing, new Set([providerId]));
                return {
                    id: `${providerId}:${metadata.id}`,
                    endpoint: metadata.id,
                    capability_id: capabilityId,
                    public_path: metadata.public_path,
                    collection: metadata.collection,
                    provider: {
                        id: providerId,
                        name: provider.api_provider_name,
                    },
                    model: provider.provider_model_slug,
                    routable: provider.is_active_gateway,
                    status: provider.availability_status,
                    status_reason: provider.availability_reason,
                    // Eligible for provider.require_trusted_execution.
                    trusted_execution: provider.trusted_execution === true,
                    modalities: {
                        input: provider.input_modalities.length
                            ? [...provider.input_modalities]
                            : [...model.input_types],
                        output: provider.output_modalities.length
                            ? [...provider.output_modalities]
                            : [...model.output_types],
                    },
                    capabilities: {
                        parameters: [...provider.params],
                        parameter_details: cloneJsonObject(provider.params_detail ?? {}),
                        parameter_specs: normalizeParameterSpecs(provider.params_detail ?? {}),
                    },
                    routing: {
                        provider: provider.provider_routing_status,
                        model: provider.model_routing_status,
                        capability: provider.capability_status,
                    },
                    effective: {
                        from: provider.effective_from,
                        to: provider.effective_to,
                    },
                    pricing,
                };
            });
        });

        return json(
            {
                ok: true,
                id: model.model_id,
                name: model.name?.trim() || model.model_id,
                description: buildDescription(model),
                organization: model.organisation_id ? {
                    id: model.organisation_id,
                    name: model.organisation_name,
                    color: model.organisation_colour,
                } : null,
                modalities: {
                    input: [...model.input_types],
                    output: [...model.output_types],
                },
                availability_mode: availabilityMode,
                endpoints,
            },
            200,
            cacheHeaders({
                scope: "models:endpoints:shared:v1",
                ttlSeconds: MODEL_CATALOGUE_CACHE_TTL_SECONDS,
                staleSeconds: MODEL_CATALOGUE_CACHE_STALE_SECONDS,
                varyHeaders: [],
            }),
        );
    } catch (error: any) {
        return json(
            { ok: false, error: "failed", message: String(error?.message ?? error) },
            500,
            { "Cache-Control": "no-store" },
        );
    }
}

export const modelsRoutes = new Hono<Env>();

modelsRoutes.get("/me", withRuntime((req) => handleMyModels(req)));
modelsRoutes.get("/:author/:slug/endpoints", withRuntime((req) => handleModelEndpoints(req)));
modelsRoutes.get("/", withRuntime((req) => handleModels(req)));
