// Purpose: Per-endpoint model lists (GET /v1/embeddings/models, /v1/rerank/models, /v1/audio/*/models, /v1/images/models).
// Why: Callers want to discover which models an API accepts next to that API, with what each one costs and takes.
// How: Reads the same cached whole catalogue as an unfiltered GET /v1/models and narrows it in memory to the
//      providers offering the endpoint, using each provider's per-endpoint capability and pricing entries.

import { guardAuth, type GuardErr } from "@pipeline/before/guards";
import { CAPABILITIES } from "@/lib/authz/capabilities";
import { capabilityToEndpoints, resolveCapabilityFromEndpoint } from "@/lib/config/capabilityToEndpoints";
import { normalizeParameterSpecs } from "@core/model-parameters";
import { getBindingsIfConfigured } from "@/runtime/env";
import { normalizeGatewayRoutingRegion } from "@pipeline/before/deployment-region";
import { cacheHeaders, json } from "@/routes/utils";
import { requireCapability } from "./route-helpers";
import {
    fetchCatalogue,
    mergeParamDetails,
    providerEntrySupportsParam,
    withProviderOnParamDetails,
    type CatalogueFilters,
    type CatalogueModel,
    type PricingMeterSummary,
    type PricingSummary,
    type ProviderInfo,
    type SupportedParamDetails,
} from "./models.catalogue";
import { computeModelListEtag, detailNumber, ifNoneMatchMatches } from "./models";

/** The public API paths each list covers; a model is listed when one of its providers serves one of them. */
export const ENDPOINT_MODEL_LISTS = {
    embeddings: ["/embeddings"],
    rerank: ["/rerank"],
    "audio.transcriptions": ["/audio/transcriptions"],
    "audio.speech": ["/audio/speech"],
    images: ["/images/generations", "/images/edits"],
} as const satisfies Record<string, readonly string[]>;

export type EndpointModelList = keyof typeof ENDPOINT_MODEL_LISTS;

// Same browser/client cache window as GET /v1/models.
const CACHE_TTL_SECONDS = 5 * 60;
const CACHE_STALE_SECONDS = 5 * 60;

/** The public paths (`/embeddings`, ...) a catalogue endpoint or capability id (`text.embed`, `embeddings`) serves. */
function publicPathsFor(endpoint: string): string[] {
    const capability = resolveCapabilityFromEndpoint(String(endpoint));
    return capabilityToEndpoints[capability] ?? [];
}

function servesList(endpoint: string, list: EndpointModelList): boolean {
    const wanted: readonly string[] = ENDPOINT_MODEL_LISTS[list];
    return publicPathsFor(endpoint).some((path) => wanted.includes(path));
}

function unionSorted(values: Iterable<string>): string[] {
    return Array.from(new Set(values)).sort((a, b) => a.localeCompare(b));
}

function meterRate(meter: PricingMeterSummary): number | null {
    const price = Number(meter.price_per_unit);
    const unitSize = Number(meter.unit_size);
    if (!Number.isFinite(price) || !Number.isFinite(unitSize) || unitSize <= 0) return null;
    return price / unitSize;
}

/** Per meter, the cheapest offer across providers (the same "from" price the model-level summary shows). */
function cheapestPricing(summaries: PricingSummary[]): PricingSummary {
    const meters: Record<string, PricingMeterSummary | null> = {};
    for (const summary of summaries) {
        for (const [name, meter] of Object.entries(summary.meters ?? {})) {
            if (!meter) {
                if (!(name in meters)) meters[name] = null;
                continue;
            }
            const current = meters[name];
            const rate = meterRate(meter);
            const currentRate = current ? meterRate(current) : null;
            if (!current || (rate !== null && (currentRate === null || rate < currentRate))) {
                meters[name] = { ...meter };
            }
        }
    }
    return { pricing_plan: "standard", meters };
}

type EndpointProviderView = {
    info: ProviderInfo;
    endpoints: string[];
    inputModalities: string[];
    outputModalities: string[];
    params: string[];
    paramsDetail: SupportedParamDetails;
    pricing: PricingSummary;
};

/** One provider's offer narrowed to the endpoints of `list`, or null when it serves none of them. */
function providerView(model: CatalogueModel, provider: ProviderInfo, list: EndpointModelList): EndpointProviderView | null {
    const endpoints = provider.endpoints.map(String).filter((endpoint) => servesList(endpoint, list));
    if (!endpoints.length) return null;
    const perEndpoint = model.provider_endpoint_capabilities?.[provider.api_provider_id] ?? {};
    const caps = endpoints.map((endpoint) => perEndpoint[endpoint]).filter((cap): cap is ProviderInfo => Boolean(cap));
    // Older cached catalogue objects may lack the per-endpoint map; the provider's merged entry is the fallback.
    const sources = caps.length ? caps : [provider];
    const endpointPricing = model.provider_endpoint_pricing?.[provider.api_provider_id] ?? {};
    const pricingSummaries = endpoints
        .map((endpoint) => endpointPricing[endpoint])
        .filter((summary): summary is PricingSummary => Boolean(summary));
    // Provider-wide pricing spans every operation (e.g. chat token rates), so it is only a safe stand-in for
    // older cached catalogue objects that predate the per-endpoint map. When the map exists but has no entry
    // for these endpoints, the price is unknown and stays empty.
    const fallbackPricing = model.provider_endpoint_pricing ? undefined : model.provider_pricing?.[provider.api_provider_id];
    return {
        info: provider,
        endpoints: unionSorted(endpoints.flatMap(publicPathsFor).filter((path) =>
            (ENDPOINT_MODEL_LISTS[list] as readonly string[]).includes(path)).map((path) => `/v1${path}`)),
        inputModalities: unionSorted(sources.flatMap((source) => source.input_modalities ?? [])),
        outputModalities: unionSorted(sources.flatMap((source) => source.output_modalities ?? [])),
        params: unionSorted(sources.flatMap((source) => source.params ?? [])),
        paramsDetail: mergeParamDetails(...sources.map((source) => source.params_detail ?? {})),
        pricing: pricingSummaries.length
            ? cheapestPricing(pricingSummaries)
            : fallbackPricing ? cheapestPricing([fallbackPricing]) : { pricing_plan: "standard", meters: {} },
    };
}

function toEndpointModel(model: CatalogueModel, providers: EndpointProviderView[]) {
    const inputModalities = unionSorted(providers.flatMap((provider) => provider.inputModalities));
    const outputModalities = unionSorted(providers.flatMap((provider) => provider.outputModalities));
    const input = inputModalities.length ? inputModalities : [...model.input_types];
    const output = outputModalities.length ? outputModalities : [...model.output_types];
    const supportedParams = unionSorted(providers.flatMap((provider) => provider.params));
    const supportedParamsDetail = mergeParamDetails(
        ...providers.map((provider) => withProviderOnParamDetails(provider.paramsDetail, provider.info.api_provider_id)),
    );
    return {
        id: model.model_id,
        model: model.model_id,
        object: "model" as const,
        name: model.name?.trim() || model.model_id,
        organization: model.organisation_id ? { id: model.organisation_id, name: model.organisation_name } : null,
        status: model.status,
        endpoints: unionSorted(providers.flatMap((provider) => provider.endpoints)),
        input_modalities: input,
        output_modalities: output,
        input_types: input,
        output_types: output,
        limits: {
            input_tokens: detailNumber(model, ["input_context_length", "context_length"]),
            output_tokens: detailNumber(model, ["output_context_length", "max_output_tokens", "max_completion_tokens"]),
        },
        supported_params: supportedParams,
        supported_parameters: supportedParams,
        supported_params_detail: supportedParamsDetail,
        supported_parameters_detail: supportedParamsDetail,
        parameter_specs: normalizeParameterSpecs(supportedParamsDetail),
        providers: providers.map((provider) => ({
            id: provider.info.api_provider_id,
            name: provider.info.api_provider_name ?? null,
            status: provider.info.availability_status,
            routable: provider.info.is_active_gateway,
            endpoints: provider.endpoints,
            input_modalities: provider.inputModalities.length ? provider.inputModalities : input,
            output_modalities: provider.outputModalities.length ? provider.outputModalities : output,
            supported_params: provider.params,
            supported_parameters: provider.params,
            supported_params_detail: provider.paramsDetail,
            supported_parameters_detail: provider.paramsDetail,
            parameter_specs: normalizeParameterSpecs(provider.paramsDetail),
            pricing: provider.pricing,
        })),
        pricing: cheapestPricing(providers.map((provider) => provider.pricing)),
    };
}

export type EndpointModel = ReturnType<typeof toEndpointModel>;

/** The catalogue narrowed to `list`, optionally to providers supporting one of `params`. */
export function buildEndpointModels(
    catalogue: CatalogueModel[],
    list: EndpointModelList,
    params: string[] = [],
): EndpointModel[] {
    const models: EndpointModel[] = [];
    for (const model of catalogue) {
        const providers = model.providers
            .map((provider) => providerView(model, provider, list))
            .filter((view): view is EndpointProviderView => view !== null)
            .filter((view) => !params.length || params.some((param) =>
                providerEntrySupportsParam({ params: view.params, params_detail: view.paramsDetail }, param)));
        if (providers.length) models.push(toEndpointModel(model, providers));
    }
    return models;
}

/**
 * The same filter an unfiltered GET /v1/models passes, so both share one cached catalogue entry
 * (catalogue reads are the main database egress; a per-endpoint filter would add a cold read per list).
 */
function sharedCatalogueFilter(): CatalogueFilters {
    const gatewayRegion = normalizeGatewayRoutingRegion(getBindingsIfConfigured()?.GATEWAY_ROUTING_REGION);
    return {
        availability: "active",
        ...(gatewayRegion ? { region: gatewayRegion, textOnly: true } : {}),
    };
}

function parseParams(url: URL): string[] {
    return Array.from(new Set(
        url.searchParams.getAll("params")
            .flatMap((value) => value.split(","))
            .map((value) => value.trim())
            .filter(Boolean),
    ));
}

async function authorise(req: Request): Promise<Response | null> {
    const auth = await guardAuth(req, { allowOAuthJwt: true });
    if (!auth.ok) return (auth as GuardErr).response;
    return requireCapability(auth.value, CAPABILITIES.MODELS_READ);
}

async function jsonWithEtag(req: Request, body: unknown): Promise<Response> {
    const etag = await computeModelListEtag({ format: "endpoint_models", body });
    const headers = {
        ...cacheHeaders({ scope: "models:endpoint:v1", ttlSeconds: CACHE_TTL_SECONDS, staleSeconds: CACHE_STALE_SECONDS, varyHeaders: ["Authorization"] }),
        ETag: etag,
    };
    if (ifNoneMatchMatches(req.headers.get("If-None-Match"), etag)) {
        return new Response(null, { status: 304, headers });
    }
    return json(body, 200, headers);
}

function failed(error: unknown): Response {
    return json(
        { ok: false, error: "failed", message: String((error as any)?.message ?? error) },
        500,
        { "Cache-Control": "no-store" },
    );
}

/** GET /v1/<api>/models: the models usable on that API. */
export function endpointModelsHandler(list: EndpointModelList) {
    return async (req: Request): Promise<Response> => {
        const denied = await authorise(req);
        if (denied) return denied;
        try {
            const params = parseParams(new URL(req.url));
            const catalogue = await fetchCatalogue(sharedCatalogueFilter());
            return await jsonWithEtag(req, { object: "list", data: buildEndpointModels(catalogue, list, params) });
        } catch (error) {
            return failed(error);
        }
    };
}

/** The `{author}/{slug}` after `/models/` in the request path. */
function modelIdFromPath(req: Request): string | null {
    let segments: string[];
    try {
        segments = new URL(req.url).pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
    } catch {
        return null;
    }
    const index = segments.lastIndexOf("models");
    const author = segments[index + 1];
    const slug = segments[index + 2];
    return index >= 0 && author && slug && segments.length === index + 3 ? `${author}/${slug}` : null;
}

/** GET /v1/<api>/models/{author}/{slug}: one model as that API serves it. Aliases resolve to the Phaseo model id. */
export function endpointModelHandler(list: EndpointModelList) {
    return async (req: Request): Promise<Response> => {
        const denied = await authorise(req);
        if (denied) return denied;
        const modelId = modelIdFromPath(req);
        if (!modelId) {
            return json({ ok: false, error: "invalid_request", message: "Expected /models/{author}/{slug}." }, 400, { "Cache-Control": "no-store" });
        }
        try {
            const catalogue = await fetchCatalogue(sharedCatalogueFilter());
            const match = catalogue.find((model) => model.model_id === modelId)
                ?? catalogue.find((model) => model.aliases.includes(modelId));
            const [item] = match ? buildEndpointModels([match], list) : [];
            if (!item) {
                return json(
                    { ok: false, error: "not_found", message: `Model ${modelId} is not available on this endpoint.` },
                    404,
                    { "Cache-Control": "no-store" },
                );
            }
            return await jsonWithEtag(req, item);
        } catch (error) {
            return failed(error);
        }
    };
}
