import { digestValidatedPayload } from "@/cache/digestPayload";
import { sharedSubscriptionCatalogue } from "@/models/subscriptions";
import { Hono } from "hono";
import { normalizeCatalogueTier, normalizeCatalogueTiers } from "@/models/catalogue-tiers";
import { PUBLIC_DATA_POLICY_CACHE, PUBLIC_MODEL_CATALOGUE_CACHE, PUBLIC_MODEL_CATALOGUE_CACHE_TAGS } from "@/cache/catalogue";
import { PUBLIC_LIVE_DATA_CACHE } from "@/cache/publicLiveData";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { buildModelsPageFacets, fetchModelsPageCatalogue, fetchPublicModelWeeklyMetrics } from "@/models/page-catalogue";
import { fetchByokOnlyModelIdsSafely } from "@/models/byok-only";
import { composeGatewayMetadata, fetchGatewayMetadataSource } from "@/models/gateway-metadata";
import { publicPricingRouteIdentity, sharedModelPricingSources } from "@/models/pricing";
import { publicProviderDisplayName, publicProviderPayload, STEALTH_PROVIDER_DISPLAY_NAME } from "@/models/provider-identity";
import { buildFreeRouterCatalogueRow, fetchFreeRouterOverview } from "@/models/free-router";
import { normalizeModelLicense } from "@/models/license";
import { resolvePublicModelId } from "@/models/public-visibility";
import { sharedBackgroundCompletionWindows, sharedModelPricingRows, sharedProviderAttemptHealthRows, sharedStealthProviderIds } from "@/models/shared-model-queries";
import { attachBackgroundCompletionWindows } from "@/models/background-windows";
import { withPublicCache, type PublicCachePolicy } from "@/http/cache";
import { mapProfileRows } from "@/benchmarks/reader";
import {
	attemptHealthByHour,
	attemptHealthOverHours,
	attemptHealthRatesOnly,
	attemptHealthToWire,
	combineAttemptHealth,
	isMissingAttemptHealthRpcError,
	parseAttemptHealthRows,
	type ProviderAttemptHealth,
} from "./providerAttemptHealth";

// Public performance and usage telemetry is aggregated, cached, and excludes
// raw request timestamps, request content, and request identifiers. A view of
// all of a model's traffic publishes at any volume. A location, stream-mode or
// context filter can narrow a chart to one customer's requests, so filtered
// views, and the location menu that offers those filters, need 20 requests.
// App attribution remains opt-in and requires ten requests.
const PUBLIC_UNFILTERED_MIN_REQUESTS = 1;
const PUBLIC_FILTERED_MIN_REQUESTS = 20;
const PUBLIC_APP_ATTRIBUTION_MIN_REQUESTS = 10;
/** How long the pricing route waits for the optional background window lookup before returning prices without it. */
export const BACKGROUND_WINDOWS_TIMEOUT_MS = 2_000;

function publicPerformanceMinRequests(filters: { cloudflareColo: string | null; streamMode: string | undefined; contextBucket: string | undefined }) {
	const filtered = Boolean(filters.cloudflareColo)
		|| (filters.streamMode ?? "all") !== "all"
		|| (filters.contextBucket ?? "all") !== "all";
	return filtered ? PUBLIC_FILTERED_MIN_REQUESTS : PUBLIC_UNFILTERED_MIN_REQUESTS;
}

function hasPublicSample(value: unknown, minimumRequests: number) {
	return Number(value ?? 0) >= minimumRequests;
}

function suppressSmallPublicPerformanceCohorts(value: Record<string, any>, minimumRequests: number): Record<string, any> {
	const keep = (entry: unknown, field = "requests") => {
		if (!entry || typeof entry !== "object") return false;
		const row = entry as Record<string, unknown>;
		return hasPublicSample(row[field] ?? row.health_requests ?? row.sample_count, minimumRequests);
	};
	const last24h = value.last_24h && typeof value.last_24h === "object"
		&& hasPublicSample(value.last_24h.total_requests, minimumRequests)
		? value.last_24h
		: {};
	const prev24h = value.prev_24h && typeof value.prev_24h === "object"
		&& hasPublicSample(value.prev_24h.total_requests, minimumRequests)
		? value.prev_24h
		: {};
	return {
		...value,
		last_24h: last24h,
		prev_24h: prev24h,
		hourly_24h: Array.isArray(value.hourly_24h) ? value.hourly_24h.filter((entry: unknown) => keep(entry)) : [],
		provider_daily_7d: Array.isArray(value.provider_daily_7d) ? value.provider_daily_7d.filter((entry: unknown) => keep(entry)) : [],
		time_of_day_5d: Array.isArray(value.time_of_day_5d) ? value.time_of_day_5d.filter((entry: unknown) => keep(entry, "sample_count")) : [],
		quality_series: Array.isArray(value.quality_series) ? value.quality_series.filter((entry: unknown) => keep(entry)) : [],
	};
}

/**
 * Benchmark scores and release timelines hold no provider, price or policy
 * facts, and their edits purge these tags. Most model pages are rendered less
 * often than hourly, so a short TTL meant nearly every render reran the query.
 * Serve for 6 h, then stale for up to 18 h while refreshing.
 */
const PUBLIC_MODEL_INFO_CACHE = {
	edgeTtlSeconds: 6 * 60 * 60,
	staleWhileRevalidateSeconds: 18 * 60 * 60,
	staleIfErrorSeconds: 24 * 60 * 60,
} as const satisfies PublicCachePolicy;

const CACHE_PROFILES = {
	catalogue: PUBLIC_MODEL_CATALOGUE_CACHE,
	overview: {
		...PUBLIC_DATA_POLICY_CACHE,
		cacheTags: ["web-api-model-details"],
	},
	benchmarks: {
		...PUBLIC_MODEL_INFO_CACHE,
		cacheTags: ["web-api-model-benchmarks"],
	},
	timeline: {
		...PUBLIC_MODEL_INFO_CACHE,
		cacheTags: ["web-api-model-timelines"],
	},
	subscriptions: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-subscriptions"],
	},
	pricing: {
		...PUBLIC_DATA_POLICY_CACHE,
		cacheTags: ["web-api-model-pricing"],
	},
	performance: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-performance"],
	},
	pricingHistory: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-pricing-history"],
	},
	usageDaily: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-usage-daily"],
	},
	effectivePricing: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-effective-pricing"],
	},
	catalogPricing: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-catalog-pricing"],
	},
	freeRouter: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-free-router-overview"],
	},
	realtime: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-realtime"],
	},
	trajectory: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-token-trajectories"],
	},
	routingHealth: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-provider-routing-health"],
	},
	providerHealth: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-provider-health"],
	},
	notice: {
		...PUBLIC_LIVE_DATA_CACHE,
		cacheTags: ["web-api-model-notices"],
	},
	apps: { ...PUBLIC_LIVE_DATA_CACHE, cacheTags: ["web-api-model-apps"] },
} as const satisfies Record<string, PublicCachePolicy>;

// Provider fields an external listing keeps: who it is and where to find it. Phaseo never
// sends requests to a listing, so its data policy, regions and terms are not ours to show.
const EXTERNAL_LISTING_PROVIDER_FIELDS = [
	"api_provider_id", "api_provider_name", "provider_family_id", "offer_label", "offer_scope",
	"country_code", "colour", "link", "status", "routing_status", "service_tier_labels",
] as const;

function withoutExternalListingPolicy(row: Record<string, unknown>): Record<string, unknown> {
	const provider = row.provider as Record<string, unknown> | null | undefined;
	const providerModels = Array.isArray(row.provider_models) ? row.provider_models as Array<Record<string, unknown>> : [];
	if (provider?.status !== "external" || providerModels.some((model) => model.is_active_gateway === true)) return row;
	return {
		...row,
		provider: Object.fromEntries(EXTERNAL_LISTING_PROVIDER_FIELDS.filter((key) => key in provider).map((key) => [key, provider[key]])),
		provider_models: providerModels.map(({ data_policy: _dataPolicy, execution_region: _executionRegion, data_region: _dataRegion, ...model }) => model),
	};
}

function parseBoundedInt(value: string | null, fallback: number, maximum: number) {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.max(0, Math.min(maximum, Math.floor(parsed)));
}

/** Cloudflare colos are three-letter IATA codes. */
const CLOUDFLARE_COLO = /^[A-Z]{3}$/;

/**
 * Public query values passed to database RPCs are validated first: every distinct URL
 * misses the edge cache, so free text would let anyone run uncached aggregates at will.
 * Returns undefined when absent and null when invalid.
 */
function parseColo(value: string | undefined): string | null | undefined {
	const colo = value?.trim().toUpperCase();
	if (!colo) return undefined;
	return CLOUDFLARE_COLO.test(colo) ? colo : null;
}

/** A YYYY-MM-DD day (a longer ISO timestamp is cut to its day); undefined when absent, null when invalid. */
function parseDay(value: string | undefined): string | null | undefined {
	const day = value?.trim().slice(0, 10);
	if (!day) return undefined;
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
	const parsed = new Date(`${day}T00:00:00Z`);
	return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}

function parsePercentile(value: string | null, fallback = 50) {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.max(1, Math.min(99, Math.round(parsed)));
}

function modelTag(modelId: string) {
	return `web-api-model-${encodeURIComponent(modelId).replace(/%/g, "")}`.slice(0, 128);
}

const MODEL_CACHE_FAMILY: Partial<Record<keyof typeof CACHE_PROFILES, "info" | "providers" | "telemetry">> = {
	overview: "info", benchmarks: "info", timeline: "info", notice: "info", subscriptions: "info",
	catalogue: "providers", pricing: "providers", pricingHistory: "providers",
	performance: "telemetry", usageDaily: "telemetry", effectivePricing: "telemetry",
	realtime: "telemetry", trajectory: "telemetry", providerHealth: "telemetry", apps: "telemetry",
};

function modelFamilyTag(family: "info" | "providers" | "telemetry", modelId: string) {
	return `web-api-model-${family}-${encodeURIComponent(modelId).replace(/%/g, "")}`.slice(0, 128);
}

function toStringList(value: unknown): string[] {
	if (Array.isArray(value)) return value.map((item) => String(item ?? "").trim()).filter(Boolean);
	if (typeof value !== "string") return [];
	const trimmed = value.trim();
	if (!trimmed) return [];
	return (trimmed.startsWith("{") && trimmed.endsWith("}")
		? trimmed.slice(1, -1).split(",")
		: trimmed.split(/[\s,]+/))
		.map((item) => item.trim().replace(/^"|"$/g, ""))
		.filter(Boolean);
}

function normaliseGatewayStatus(value: unknown, isActive: unknown): string {
	const status = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (status === "disabled" || status === "inactive") return status;
	// A deranked (last-resort) route is stored as `degraded`; it counts only while routing is on.
	if (status === "degraded" || status === "de_ranked" || /^deranked(_lvl_?[123])?$/.test(status)) return isActive ? "deranked" : "inactive";
	if (status && status !== "active") return status;
	return isActive ? "active" : "inactive";
}

function collectJsonTokens(value: unknown, tokens: string[] = []): string[] {
	if (Array.isArray(value)) {
		for (const item of value) collectJsonTokens(item, tokens);
	} else if (value && typeof value === "object") {
		for (const [key, item] of Object.entries(value)) {
			tokens.push(key);
			collectJsonTokens(item, tokens);
		}
	} else if (value !== null && value !== undefined) {
		tokens.push(String(value));
	}
	return tokens;
}

function gatewayFeatures(params: unknown): string[] {
	const features = new Set<string>();
	for (const token of collectJsonTokens(params)) {
		const value = token.toLowerCase().replace(/[\s-]+/g, "_");
		if (value.includes("reasoning") || value.includes("thinking")) features.add("reasoning");
		if (value.includes("tool") || value.includes("function_call")) features.add("tools");
		if (value.includes("structured_output") || value.includes("json_schema")) features.add("structured_outputs");
		if (value.includes("web_search") || value.includes("websearch")) features.add("web_search");
	}
	return [...features].sort();
}

function supportedParameters(params: unknown): string[] {
	if (!params || typeof params !== "object") return [];
	const source = params as Record<string, unknown>;
	const properties = source.properties;
	if (properties && typeof properties === "object" && !Array.isArray(properties)) {
		return Object.keys(properties as Record<string, unknown>).sort();
	}
	return Object.keys(source)
		.filter((key) => !["type", "title", "description", "default", "required", "properties"].includes(key))
		.sort();
}

function numberOrNull(value: unknown): number | null {
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
}

// numberOrNull reads SQL null as 0; prices need to tell "not listed" from "$0".
function listedPrice(value: unknown): number | null {
	if (value === null || value === undefined || value === "") return null;
	const number = numberOrNull(value);
	return number !== null && number >= 0 ? number : null;
}

function median(values: number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0
		? (sorted[middle - 1] + sorted[middle]) / 2
		: sorted[middle];
}

function outputTokens(usage: unknown): number | null {
	if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
	const record = usage as Record<string, unknown>;
	for (const key of [
		"output_tokens",
		"completion_tokens",
		"generated_tokens",
		"response_tokens",
		"outputTokens",
		"completionTokens",
		"total_tokens",
		"totalTokens",
	]) {
		const value = numberOrNull(record[key]);
		if (value != null && value > 0) return value;
	}
	return null;
}

const USAGE_INTEGER_FIELDS: Record<string, string> = {
	requests: "requests", success_requests: "successRequests", failed_requests: "failedRequests", neutral_requests: "neutralRequests", rate_limited_requests: "rateLimitedRequests", total_tokens: "totalTokens", input_tokens: "inputTokens", output_tokens: "outputTokens", reasoning_tokens: "reasoningTokens", input_text_tokens: "inputTextTokens", output_text_tokens: "outputTextTokens", input_image_tokens: "inputImageTokens", output_image_tokens: "outputImageTokens", input_audio_tokens: "inputAudioTokens", output_audio_tokens: "outputAudioTokens", input_video_tokens: "inputVideoTokens", output_video_tokens: "outputVideoTokens", image_inputs: "imageInputs", image_outputs: "imageOutputs", audio_inputs: "audioInputs", audio_outputs: "audioOutputs", video_inputs: "videoInputs", video_outputs: "videoOutputs", cached_read_tokens: "cachedReadTokens", cached_write_tokens: "cachedWriteTokens", cached_read_text_tokens: "cachedReadTextTokens", cached_write_text_tokens: "cachedWriteTextTokens", cached_write_text_tokens_5m: "cachedWriteTextTokens5m", cached_write_text_tokens_1h: "cachedWriteTextTokens1h", cached_read_image_tokens: "cachedReadImageTokens", cached_write_image_tokens: "cachedWriteImageTokens", cached_read_audio_tokens: "cachedReadAudioTokens", cached_write_audio_tokens: "cachedWriteAudioTokens", cached_read_video_tokens: "cachedReadVideoTokens", cached_write_video_tokens: "cachedWriteVideoTokens", input_quad_tokens: "inputQuadTokens", output_quad_tokens: "outputQuadTokens", total_quad_tokens: "totalQuadTokens", text_quad_tokens: "textQuadTokens", rerank_quad_tokens: "rerankQuadTokens", embedding_quad_tokens: "embeddingQuadTokens", moderation_quad_tokens: "moderationQuadTokens", ocr_quad_tokens: "ocrQuadTokens", input_characters: "inputCharacters", output_characters: "outputCharacters", total_characters: "totalCharacters",
};

export function publicProviderId(value: unknown, stealthProviderIds: ReadonlySet<string>): string {
	const providerId = String(value ?? "").trim();
	return stealthProviderIds.has(providerId) ? "stealth" : providerId;
}

export function internalProviderFilters(
	requestedProviderIds: string[],
	stealthProviderIds: ReadonlySet<string>,
): string[] {
	return [...new Set(requestedProviderIds.flatMap((providerId) => {
		if (providerId === "stealth") return [...stealthProviderIds];
		return stealthProviderIds.has(providerId) ? [] : [providerId];
	}))].sort();
}

function stealthProviderIdsForModel(env: Env, modelId: string): Promise<Set<string>> {
	return sharedStealthProviderIds(env, modelId);
}

function mapUsageDailyRow(row: Record<string, unknown>, stealthProviderIds: ReadonlySet<string> = new Set()) {
	const mapped: Record<string, unknown> = { dayBucket: String(row.day_bucket ?? "").slice(0, 10), modelId: String(row.model_id ?? ""), providerId: publicProviderId(row.provider_id, stealthProviderIds), endpoint: String(row.endpoint ?? "") };
	for (const [source, target] of Object.entries(USAGE_INTEGER_FIELDS)) mapped[target] = Math.max(0, Math.trunc(Number(row[source] ?? 0) || 0));
	for (const [source, target] of [["image_megapixels", "imageMegapixels"], ["audio_seconds", "audioSeconds"], ["video_pixel_seconds", "videoPixelSeconds"]] as const) mapped[target] = Number(row[source] ?? 0) || 0;
	for (const [source, target] of [["avg_latency_ms", "avgLatencyMs"], ["avg_generation_ms", "avgGenerationMs"], ["avg_throughput", "avgThroughput"]] as const) mapped[target] = numberOrNull(row[source]);
	return mapped;
}

function mapEffectivePricingDailyRow(row: Record<string, unknown>, stealthProviderIds: ReadonlySet<string> = new Set()) {
	return {
		dayBucket: String(row.day_bucket ?? "").slice(0, 10),
		providerId: publicProviderId(row.provider_id, stealthProviderIds),
		pricingPlan: String(row.pricing_plan ?? "standard"),
		inputTokens: Math.max(0, Number(row.input_tokens ?? 0) || 0),
		outputTokens: Math.max(0, Number(row.output_tokens ?? 0) || 0),
		cachedReadTokens: Math.max(0, Number(row.cached_read_tokens ?? 0) || 0),
		cachedWriteTokens: Math.max(0, Number(row.cached_write_tokens ?? 0) || 0),
		inputCostNanos: Math.max(0, Number(row.input_cost_nanos ?? 0) || 0),
		outputCostNanos: Math.max(0, Number(row.output_cost_nanos ?? 0) || 0),
		totalCostNanos: Math.max(0, Number(row.total_cost_nanos ?? 0) || 0),
	};
}

async function modelAliases(env: Env, modelId: string): Promise<string[]> {
	const aliases = new Set([modelId]);
	const client = getDataClient(env);
	const [routeResult, aliasResult] = await Promise.all([
		client.from("v2_model_provider_routes").select("model_slug,provider_model_id,provider_model_slug").eq("model_slug", modelId).eq("is_stealth", false).eq("routing_enabled", true).in("status", ["active", "degraded"]),
		client.from("v2_model_aliases").select("alias_slug,model_slug").eq("model_slug", modelId).eq("enabled", true),
	]);
	for (const result of [routeResult, aliasResult]) {
		if (result.error) throw result.error;
	}
	for (const row of routeResult.data ?? []) for (const value of [row.model_slug, row.provider_model_id, row.provider_model_slug]) { const id = normalisedId(value); if (id) aliases.add(id); }
	for (const row of aliasResult.data ?? []) { const id = normalisedId(row.alias_slug); if (id) aliases.add(id); }
	return [...aliases];
}

function benchmarkType(value: unknown): "percentage" | "numerical" | null { const normalized = String(value ?? "").trim().toLowerCase(); return ["percentage", "percent", "pct", "%"].includes(normalized) ? "percentage" : ["numerical", "numeric", "number"].includes(normalized) ? "numerical" : null; }
/** Percentages on the 0-100 scale. Synced leaderboard results (source_id set) are stored in points already; hand-entered ones may be fractions. */
function benchmarkScore(value: unknown, percentage: boolean, sourceId?: unknown): number | null { const match = typeof value === "number" ? value : typeof value === "string" ? Number.parseFloat(value.match(/[-+]?[0-9]*\.?[0-9]+/)?.[0] ?? "") : Number.NaN; if (!Number.isFinite(match)) return null; if (sourceId) return match; return percentage && Math.abs(match) > 0 && Math.abs(match) <= 1 ? match * 100 : match; }
function scoreDisplay(value: number | null, percentage: boolean, fallback: unknown): string { if (value == null) return fallback == null ? "-" : String(fallback); const formatted = value % 1 === 0 || Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2); return percentage ? `${formatted}%` : formatted; }
function benchmarkHighlights(results: Array<Record<string, unknown>>) {
	const selected = new Map<string, Record<string, unknown>>();
	for (const result of results) {
		const benchmark = (Array.isArray(result.benchmark) ? result.benchmark[0] : result.benchmark) as Record<string, unknown> | null; const id = String(result.benchmark_id ?? benchmark?.id ?? ""); if (!id) continue;
		const type = benchmarkType(benchmark?.type); const percentage = type ? type === "percentage" : typeof result.score === "string" && result.score.includes("%"); const score = benchmarkScore(result.score, percentage, result.source_id); const candidate = { ...result, _benchmark: benchmark ?? {}, _score: score, _percentage: percentage };
		const previous = selected.get(id); if (!previous) { selected.set(id, candidate); continue; }
		const rank = typeof result.rank === "number" ? result.rank : null; const previousRank = typeof previous.rank === "number" ? previous.rank : null;
		if (rank != null && (previousRank == null || rank < previousRank)) { selected.set(id, candidate); continue; } if (rank != null && previousRank != null && rank > previousRank) continue;
		const oldScore = typeof previous._score === "number" ? previous._score : null; if (score != null && (oldScore == null || (benchmark?.ascending_order === false ? score < oldScore : score > oldScore))) selected.set(id, candidate);
	}
	return Array.from(selected.entries()).map(([id, result]) => { const benchmark = result._benchmark as Record<string, unknown>; const score = typeof result._score === "number" ? result._score : null; const percentage = Boolean(result._percentage); return { benchmarkId: id, benchmarkName: String(benchmark.name ?? id), totalModels: typeof benchmark.total_models === "number" ? benchmark.total_models : null, rank: typeof result.rank === "number" ? result.rank : null, score, scoreDisplay: scoreDisplay(score, percentage, result.score), isPercentage: percentage, isSelfReported: Boolean(result.is_self_reported), otherInfo: typeof result.other_info === "string" ? result.other_info : null, sourceLink: typeof result.source_link === "string" ? result.source_link : null }; }).sort((a, b) => (b.totalModels ?? -1) - (a.totalModels ?? -1) || (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.benchmarkName.localeCompare(b.benchmarkName));
}

function normalisedId(value: unknown): string | null {
	const id = String(value ?? "").trim();
	return id.length > 0 ? id : null;
}

async function resolveNoticeApiModelId(env: Env, modelId: string): Promise<string | null> {
	const client = getDataClient(env);
	const [aliasResult, modelResult, routeIdResult, routeSlugResult] = await Promise.all([
		client.from("v2_model_aliases").select("model_slug").eq("alias_slug", modelId).eq("enabled", true).maybeSingle(),
		client.from("v2_models").select("model_slug").eq("model_slug", modelId).eq("hidden", false).maybeSingle(),
		client.from("v2_model_provider_routes").select("model_slug").eq("provider_model_id", modelId).eq("is_stealth", false).eq("routing_enabled", true).in("status", ["active", "degraded"]).limit(1),
		client.from("v2_model_provider_routes").select("model_slug").eq("provider_model_slug", modelId).eq("is_stealth", false).eq("routing_enabled", true).in("status", ["active", "degraded"]).limit(1),
	]);
	for (const result of [aliasResult, modelResult, routeIdResult, routeSlugResult]) {
		if (result.error) throw result.error;
	}
	const resolved = normalisedId(aliasResult.data?.model_slug)
		?? normalisedId(modelResult.data?.model_slug)
		?? normalisedId(routeIdResult.data?.[0]?.model_slug)
		?? normalisedId(routeSlugResult.data?.[0]?.model_slug)
		?? null;
	if (!resolved) return null;
	const visible = await client.from("v2_models").select("model_slug").eq("model_slug", resolved).eq("hidden", false).neq("status", "disabled").maybeSingle();
	if (visible.error) throw visible.error;
	return normalisedId(visible.data?.model_slug);
}

type ModelsCatalogueVersion = "v1" | "v2";

async function fetchProviderExecutionRegions(env: Env, providerIds: string[], signal?: AbortSignal) {
	const regionsByProvider = new Map<string, string[]>();
	if (providerIds.length === 0) return regionsByProvider;
	const request = getDataClient(env).rpc("get_v2_provider_region_map", {
		p_provider_slugs: providerIds,
	});
	const { data, error } = await (signal ? request.abortSignal(signal) : request);
	if (error) throw error;
	for (const row of (data ?? []) as Record<string, unknown>[]) {
		const providerId = String(row.provider_slug ?? "").trim();
		if (!providerId) continue;
		const regions = toStringList(row.regions)
			.map((region) => region.toLowerCase())
			.filter(Boolean);
		regionsByProvider.set(providerId, [...new Set(regions)]);
	}
	return regionsByProvider;
}

async function fetchProviderStatuses(env: Env, providerIds: string[], signal?: AbortSignal) {
	const statusesByProvider = new Map<string, string>();
	const normalizedProviderIds = [
		...new Set(
			providerIds
				.map((providerId) => providerId.trim().toLowerCase())
				.filter(Boolean),
		),
	];
	if (normalizedProviderIds.length === 0) return statusesByProvider;
	const request = getDataClient(env)
		.from("v2_providers")
		.select("provider_slug,status")
		.in("provider_slug", normalizedProviderIds);
	const { data, error } = await (signal ? request.abortSignal(signal) : request);
	if (error) throw error;
	for (const row of data ?? []) {
		const providerId = String(row.provider_slug ?? "").trim();
		const status = String(row.status ?? "").trim().toLowerCase();
		if (providerId && status) statusesByProvider.set(providerId, status);
	}
	return statusesByProvider;
}

export async function fetchGatewayMonitorRows(
	env: Env,
	_catalogueVersion: ModelsCatalogueVersion = "v2",
	signal?: AbortSignal,
): Promise<Map<string, Record<string, unknown>[]>> {
	const client = getDataClient(env);
	const request = client.rpc("get_public_monitor_rows_payload");
	const { data, error } = await (signal ? request.abortSignal(signal) : request);
	if (error) throw error;
	if (!Array.isArray(data)) throw new Error("Invalid monitor catalogue payload");
	const rows = (data as Record<string, unknown>[]).filter(
		(row) => String(row.capability_status ?? "").toLowerCase() !== "internal_testing",
	);
	const monitorRouteIds = [...new Set(rows.map((row) => String(row.provider_api_model_id ?? "").trim()).filter(Boolean))];
	const stealthRouteIds = new Set<string>();
	const externalOverrideRouteIds = new Set<string>();
	// Thousands of routes span dozens of chunks; fetch them concurrently so the
	// lookups stay within the optional enrichment deadline.
	const routeChunks: string[][] = [];
	for (let offset = 0; offset < monitorRouteIds.length; offset += 200) {
		routeChunks.push(monitorRouteIds.slice(offset, offset + 200));
	}
	const routeResults = await Promise.all(routeChunks.map((routeIds) => {
		const routeRequest = client
			.from("v2_model_provider_routes")
			.select("provider_model_id,is_stealth,metadata")
			.in("provider_model_id", routeIds);
		return signal ? routeRequest.abortSignal(signal) : routeRequest;
	}));
	for (const result of routeResults) {
		if (result.error) throw result.error;
		for (const route of result.data ?? []) {
			const routeId = String(route.provider_model_id);
			if (route.is_stealth === true) stealthRouteIds.add(routeId);
			if (route.metadata?.external_routing_override === true) externalOverrideRouteIds.add(routeId);
		}
	}
	for (const row of rows) {
		if (!stealthRouteIds.has(String(row.provider_api_model_id ?? ""))) continue;
		row.provider_id = "stealth";
		row.api_provider_name = STEALTH_PROVIDER_DISPLAY_NAME;
		row.provider_model_slug = row.model_id ?? row.api_model_id;
		row.provider_api_model_id = `stealth:${String(row.model_id ?? row.api_model_id ?? "")}`;
	}
	const providerIds = Array.from(
		new Set(
			rows
				.map((row) => String(row.provider_id ?? "").trim().toLowerCase())
				.filter(Boolean),
		),
	);
	const [providerRegionsById, providerStatusesById] = await Promise.all([
		fetchProviderExecutionRegions(env, providerIds, signal),
		fetchProviderStatuses(env, providerIds, signal),
	]);

	// `:free` variants without a licence of their own use their base model's.
	const licenseByBaseModelId = new Map<string, string>();
	for (const row of rows) {
		const license = normalizeModelLicense(row.model_license);
		const baseId = String(row.model_id ?? row.api_model_id ?? "").trim().replace(/:free$/i, "");
		if (license && baseId && !licenseByBaseModelId.has(baseId)) licenseByBaseModelId.set(baseId, license);
	}

	const byModelId = new Map<string, Record<string, unknown>[]>();
	for (const row of rows) {
		const baseModelId = String(row.model_id ?? row.api_model_id ?? "").trim();
		const isFreeVariant = Boolean(row.is_free_variant)
			|| String(row.api_model_id ?? "").trim().toLowerCase().endsWith(":free");
		const modelId = isFreeVariant && !baseModelId.toLowerCase().endsWith(":free")
			? `${baseModelId}:free`
			: baseModelId;
		const providerId = String(row.provider_id ?? "").trim();
		const normalizedProviderId = providerId.toLowerCase();
		// The /models catalogue describes Phaseo availability. External catalogue
		// providers remain available on model detail pages, but must not inflate
		// this page's provider counts or hover lists.
		if (
			providerStatusesById.get(normalizedProviderId) === "external" &&
			!externalOverrideRouteIds.has(String(row.provider_api_model_id ?? ""))
		) continue;
		const apiModelId = String(row.api_model_id ?? "").trim();
		const providerModelId = String(
			row.provider_api_model_id ?? row.provider_model_slug ?? apiModelId,
		).trim();
		const capabilityId = String(row.capability_id ?? "").trim();
		if (!modelId || !providerId || !apiModelId || !providerModelId || !capabilityId) continue;
		const params = row.capability_params;
		const monitorRow = {
			id: `${modelId}::${providerId}::${providerModelId}::${capabilityId}`,
			model: (() => {
				const name = String(row.model_name ?? modelId).trim() || modelId;
				if (!isFreeVariant || /\(\s*free\s*\)$/i.test(name)) return name;
				return `${name} (Free)`;
			})(),
			modelId,
			apiModelId,
			organisationId: row.organisation_id ?? undefined,
			organisationName: row.organisation_name ?? undefined,
			license: normalizeModelLicense(row.model_license)
				?? licenseByBaseModelId.get(modelId.replace(/:free$/i, ""))
				?? undefined,
			provider: {
				name: publicProviderDisplayName(providerId, row.api_provider_name),
				id: providerId,
				inputPrice: numberOrNull(row.input_price) ?? 0,
				outputPrice: numberOrNull(row.output_price) ?? 0,
				standardInputPrice: numberOrNull(row.standard_input_price),
				standardOutputPrice: numberOrNull(row.standard_output_price),
				standardInputPriceLabel: row.standard_input_price_label ?? null,
				standardInputPriceUnit: row.standard_input_price_unit ?? null,
				standardOutputPriceLabel: row.standard_output_price_label ?? null,
				standardOutputPriceUnit: row.standard_output_price_unit ?? null,
				fromPrice: numberOrNull(row.from_price),
				fromPriceUnit: row.from_price_unit ?? null,
				// Standard per-1M token rates, preferring text and falling back to
				// audio, image or video tokens; null when the route lists none.
				listedInputPrice: listedPrice(row.input_price) ?? listedPrice(row.standard_input_price),
				listedOutputPrice: listedPrice(row.output_price) ?? listedPrice(row.standard_output_price),
				pricingDetailRows: [],
				features: gatewayFeatures(params),
				executionRegions: providerRegionsById.get(normalizedProviderId) ?? [],
			},
			endpoint: capabilityId,
			gatewayStatus: normaliseGatewayStatus(row.capability_status, row.is_active_gateway),
			inputModalities: toStringList(row.input_modalities).length ? toStringList(row.input_modalities) : toStringList(row.model_input_types),
			outputModalities: toStringList(row.output_modalities).length ? toStringList(row.output_modalities) : toStringList(row.model_output_types),
			context: numberOrNull(row.context_length) ?? numberOrNull(row.capability_max_input_tokens) ?? 0,
			maxOutput: numberOrNull(row.provider_max_output_tokens) ?? numberOrNull(row.capability_max_output_tokens) ?? 0,
			quantization: row.quantization_scheme ?? undefined,
			supportedParameters: supportedParameters(params),
			effectiveFrom: row.effective_from ?? undefined,
			tier: row.is_free_variant ? "free" : normalizeCatalogueTier(row.pricing_tier),
			added: row.model_release_date ?? undefined,
			retired: row.model_retirement_date ?? undefined,
			weeklyTokensModel: numberOrNull(row.weekly_tokens_model),
			weeklyTokensModelProvider: numberOrNull(row.weekly_tokens_model_provider),
			weeklyThroughputModel: numberOrNull(row.weekly_throughput_model),
			weeklyLatencyModel: numberOrNull(row.weekly_latency_model),
		};
		byModelId.set(modelId, [...(byModelId.get(modelId) ?? []), monitorRow]);
	}
	return byModelId;
}

function normaliseRankingKey(value: unknown): string {
	return String(value ?? "").trim().toLowerCase();
}

function buildModelsTablePayload(
	rowsByModelId: Map<string, Record<string, unknown>[]>,
) {
	const rows = [...rowsByModelId.values()].flat();
	const tokensByModel = new Map<string, number>();
	const tokensByModelProvider = new Map<string, number>();
	const endpoints = new Set<string>();
	const modalities = new Set<string>();
	const features = new Set<string>();
	const statuses = new Set<string>();

	for (const row of rows) {
		const modelKey = normaliseRankingKey(row.modelId);
		const provider = row.provider as Record<string, unknown> | undefined;
		const providerKey = normaliseRankingKey(provider?.id);
		const modelTokens = Number(row.weeklyTokensModel ?? 0);
		const providerTokens = Number(row.weeklyTokensModelProvider ?? 0);
		if (modelKey && modelKey !== "unknown" && modelKey !== "other") {
			if (Number.isFinite(modelTokens) && modelTokens >= 0) {
				tokensByModel.set(
					modelKey,
					Math.max(tokensByModel.get(modelKey) ?? 0, modelTokens),
				);
			}
			if (providerKey && Number.isFinite(providerTokens) && providerTokens >= 0) {
				const compositeKey = `${modelKey}::${providerKey}`;
				tokensByModelProvider.set(
					compositeKey,
					Math.max(tokensByModelProvider.get(compositeKey) ?? 0, providerTokens),
				);
			}
		}

		const endpoint = String(row.endpoint ?? "").trim();
		if (endpoint) endpoints.add(endpoint);
		for (const modality of [
			...toStringList(row.inputModalities),
			...toStringList(row.outputModalities),
		]) {
			modalities.add(modality);
		}
		for (const feature of toStringList(provider?.features)) features.add(feature);
		const status = String(row.gatewayStatus ?? "").trim();
		if (status) statuses.add(status);
	}

	const models = rows.map((row) => {
		const provider = (row.provider ?? {}) as Record<string, unknown>;
		const providerKey = normaliseRankingKey(provider.id);
		const modelKeys = [row.modelId, row.apiModelId]
			.map(normaliseRankingKey)
			.filter(Boolean);
		let popularityTokensWeek = 0;
		for (const modelKey of modelKeys) {
			const providerTokens = providerKey
				? tokensByModelProvider.get(`${modelKey}::${providerKey}`)
				: undefined;
			if (providerTokens !== undefined) {
				popularityTokensWeek = providerTokens;
				break;
			}
			popularityTokensWeek = Math.max(
				popularityTokensWeek,
				tokensByModel.get(modelKey) ?? 0,
			);
		}

		// A null token price means the route lists none, so the table must not
		// show $0. Free offers keep their genuine $0.
		const free = row.tier === "free";
		const tokenPrice = (value: unknown) => listedPrice(value) ?? (free ? 0 : null);
		// Per-image, per-second and similar charges have no token rate; the
		// cheapest such charge is shown instead when it uses a single unit.
		// Billing at provider cost ("usd") is not a listed price.
		const usageUnit = String(provider.fromPriceUnit ?? "").trim();
		const usagePrice = listedPrice(provider.fromPrice);
		const usage = !free && usageUnit && !["1m tokens", "usd"].includes(usageUnit.toLowerCase()) && usagePrice !== null
			? { usagePrice, usageUnit }
			: {};

		return {
			id: row.id,
			model: row.model,
			modelId: row.modelId,
			organisationId: row.organisationId,
			organisationName: row.organisationName,
			license: row.license,
			provider: {
				name: provider.name,
				id: provider.id,
				inputPrice: tokenPrice(provider.listedInputPrice),
				outputPrice: tokenPrice(provider.listedOutputPrice),
				...usage,
				features: provider.features,
				executionRegions: provider.executionRegions,
			},
			endpoint: row.endpoint,
			gatewayStatus: row.gatewayStatus,
			inputModalities: row.inputModalities,
			outputModalities: row.outputModalities,
			context: row.context,
			maxOutput: row.maxOutput,
			quantization: row.quantization,
			supportedParameters: row.supportedParameters,
			tier: row.tier,
			added: row.added,
			retired: row.retired,
			popularityTokensWeek,
		};
	});

	return {
		models,
		facets: {
			endpoints: [...endpoints].sort(),
			modalities: [...modalities].sort(),
			features: [...features].sort(),
			statuses: [...statuses].sort(),
		},
	};
}

function sectionPolicy(section: keyof typeof CACHE_PROFILES, modelId?: string): PublicCachePolicy {
	const profile = CACHE_PROFILES[section];
	const family = MODEL_CACHE_FAMILY[section];
	return {
		...profile,
		// Model purges can evict the shared cache, but cannot evict a visitor's
		// HTTP cache. Recheck the edge whenever a model section is requested.
		...(modelId ? { browserTtlSeconds: 0, browserStaleWhileRevalidateSeconds: 0 } : {}),
		cacheTags: modelId
			? [...profile.cacheTags, modelTag(modelId), ...(family ? [modelFamilyTag(family, modelId)] : [])]
			: profile.cacheTags,
	};
}

function cataloguePolicy(catalogueVersion: ModelsCatalogueVersion, includeVirtual = false): PublicCachePolicy {
	const policy = sectionPolicy("catalogue");
	const versionPolicy = catalogueVersion === "v2"
		? { ...policy, cacheTags: [...(policy.cacheTags ?? []), "web-api-models-v2"] }
		: policy;
	return includeVirtual
		? { ...versionPolicy, cacheTags: [...(versionPolicy.cacheTags ?? []), "web-api-free-router-overview"] }
		: versionPolicy;
}

// Gateway enrichment (monitor RPC plus route and provider lookups) averages
// ~1.5 s and peaks above 4 s. The web client waits 15 s, so allow 6 s.
export const GATEWAY_ENRICHMENT_TIMEOUT_MS = 6_000;

// If enrichment still misses its deadline, cache the metadata-only response
// for a minute without stale serving: a slow database then costs about one
// miss per minute per colo, and the full catalogue returns on the next miss.
export const DEGRADED_CATALOGUE_EDGE_TTL_SECONDS = 60;

function degradedCataloguePolicy(catalogueVersion: ModelsCatalogueVersion): PublicCachePolicy {
	return {
		...cataloguePolicy(catalogueVersion),
		edgeTtlSeconds: DEGRADED_CATALOGUE_EDGE_TTL_SECONDS,
		staleWhileRevalidateSeconds: 0,
		staleIfErrorSeconds: 0,
		browserTtlSeconds: 0,
		browserStaleWhileRevalidateSeconds: 0,
	};
}

function notFound(c: { json: (value: unknown, status: number) => Response }) {
	return c.json({ error: "model_not_found" }, 404);
}

/**
 * How long the edge keeps a per-model 404. Short and never served stale, so a
 * model unhidden at launch shows within a minute even if no purge reaches it.
 */
export const MODEL_NOT_FOUND_EDGE_TTL_SECONDS = 60;

function publicModelNotFound(c: { json: (value: unknown, status: number) => Response }, modelId: string) {
	return withPublicCache(notFound(c), {
		edgeTtlSeconds: MODEL_NOT_FOUND_EDGE_TTL_SECONDS,
		staleWhileRevalidateSeconds: 0,
		staleIfErrorSeconds: 0,
		browserTtlSeconds: 0,
		browserStaleWhileRevalidateSeconds: 0,
		// Catalogue edits (including unhiding) purge these tags.
		cacheTags: [...PUBLIC_MODEL_CATALOGUE_CACHE_TAGS, modelTag(modelId)],
	});
}

/** A cached 404 when the model is not public, otherwise null and the section continues. */
async function guardPublicModel(c: { env: Env; json: (value: unknown, status: number) => Response }, modelId: string): Promise<Response | null> {
	return (await resolvePublicModelId(c.env, modelId)) ? null : publicModelNotFound(c, modelId);
}

function v2ModelStatus(value: unknown): string {
	const status = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (status === "active" || status === "available") return "Available";
	if (status === "rumoured") return "Rumoured";
	if (status === "draft" || status === "announced") return "Announced";
	if (status === "preview") return "Preview";
	if (status === "limited_access") return "Limited Access";
	if (status === "deprecated") return "Deprecated";
	if (status === "retired") return "Retired";
	if (status === "unknown") return "Unknown";
	return "Withheld";
}

type ModelVariantSummary = {
	model_id: string;
	name: string;
	variant_kind: string;
};

function modelContextLengths(metadata: unknown): number[] {
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
	const limits = (metadata as Record<string, unknown>).limits;
	if (!limits || typeof limits !== "object" || Array.isArray(limits)) return [];
	const context = Number((limits as Record<string, unknown>).context);
	return Number.isFinite(context) && context > 0 ? [Math.trunc(context)] : [];
}

/**
 * The catalogue RPC intentionally composes a wide page projection. Keep the
 * model detail page available if that projection is slow or unavailable by
 * reading only the requested model, its lab and routing state.
 */
async function fetchTargetedModelOverview(
	env: Env,
	modelId: string,
): Promise<Record<string, unknown> | null> {
	const client = getDataClient(env);
	const modelResult = await client
		.from("v2_models")
		.select("model_slug,name,description,lab_slug,status,catalogue_status,released_at,announced_at,input_modalities,output_modalities,metadata,hidden")
		.eq("model_slug", modelId.trim().toLowerCase())
		.eq("hidden", false)
		.neq("status", "disabled")
		.maybeSingle();
	if (modelResult.error) throw modelResult.error;
	const model = modelResult.data as Record<string, unknown> | null;
	if (!model) return null;

	const slug = String(model.model_slug);
	const [labResult, routable, planned] = await Promise.all([
		client.from("v2_labs")
			.select("lab_slug,name,country_code")
			.eq("lab_slug", String(model.lab_slug ?? ""))
			.maybeSingle(),
		client.rpc("v2_model_has_routable_route", { p_model_slug: slug }),
		client.from("v2_model_provider_routes")
			.select("provider_model_id")
			.eq("model_slug", slug)
			.eq("access_scope", "public")
			.eq("is_stealth", false)
			.neq("status", "retired")
			.in("phaseo_status", ["planned", "implementing", "testing"])
			.or("effective_to.is.null,effective_to.gt." + new Date().toISOString())
			.limit(1),
	]);
	if (labResult.error) throw labResult.error;
	if (routable.error) throw routable.error;
	if (planned.error) throw planned.error;
	const lab = labResult.data as Record<string, unknown> | null;
	const catalogueStatus = String(model.catalogue_status ?? model.status ?? "unknown").toLowerCase();
	let gatewayStatus = "not_active";
	if (catalogueStatus === "retired" || catalogueStatus === "deprecated") gatewayStatus = catalogueStatus;
	else if (routable.data === true) gatewayStatus = "active";
	else if (planned.data?.length) gatewayStatus = "coming_soon";

	return {
		model_id: model.model_slug,
		name: model.name,
		description: model.description,
		organisation_id: model.lab_slug,
		organisation_name: lab?.name ?? model.lab_slug,
		catalogue_status: catalogueStatus,
		released_at: model.released_at,
		announced_at: model.announced_at,
		gateway_status: gatewayStatus,
		gateway_input_modalities: Array.isArray(model.input_modalities) ? model.input_modalities : [],
		gateway_output_modalities: Array.isArray(model.output_modalities) ? model.output_modalities : [],
		context_lengths: modelContextLengths(model.metadata),
	};
}

async function fetchModelVariants(
	env: Env,
	modelId: string,
): Promise<ModelVariantSummary[]> {
	const currentModelId = modelId.trim();
	if (!currentModelId) return [];
	const result = await getDataClient(env).rpc("get_v2_model_variants", {
		p_model_slug: currentModelId,
	});
	if (result.error) throw result.error;

	return (result.data ?? [])
		.map((model) => ({
			model_id: String(model.model_id),
			name: String(model.name),
			variant_kind: String(model.variant_kind ?? "standard"),
		}));
}

function v2ModelPageShape(
	row: Record<string, unknown>,
	aliases: string[],
	identity: Record<string, unknown> = {},
	variants: ModelVariantSummary[] = [],
	modelLinks: Array<Record<string, unknown>> = [],
	savedDetails: Array<{ detail_name: string; detail_value: unknown }> = [],
) {
	const inputTypes = Array.isArray(row.gateway_input_modalities) ? row.gateway_input_modalities : [];
	const outputTypes = Array.isArray(row.gateway_output_modalities) ? row.gateway_output_modalities : [];
	const contextLengths = Array.isArray(row.context_lengths) ? row.context_lengths : [];
	const modelDetails = [...savedDetails];
	if (contextLengths.length > 0 && !modelDetails.some((detail) => detail.detail_name === "input_context_length")) {
		modelDetails.push({ detail_name: "input_context_length", detail_value: contextLengths[contextLengths.length - 1] });
	}
	if ((identity.license ?? row.license) && !modelDetails.some((detail) => detail.detail_name === "license")) {
		modelDetails.push({ detail_name: "license", detail_value: identity.license ?? row.license });
	}
	return {
		model_id: identity.model_slug ?? row.model_id,
		name: identity.name ?? row.name,
		variant_kind: identity.variant_kind ?? row.variant_kind ?? "standard",
		base_model_id: identity.base_model_slug ?? row.base_model_slug ?? null,
		organisation_id: identity.lab_slug ?? row.organisation_id,
		description: row.description ?? null,
		status: v2ModelStatus(identity.catalogue_status ?? row.catalogue_status ?? identity.status),
		gateway_status: row.gateway_status,
		previous_model_id: identity.previous_model_slug ?? null,
		announcement_date: identity.announced_at ?? row.announced_at ?? null,
		release_date: identity.released_at ?? row.released_at ?? null,
		deprecation_date: identity.deprecated_at ?? null,
		retirement_date: identity.retired_at ?? null,
		license: identity.license ?? row.license ?? null,
		license_url: identity.license_url ?? row.license_url ?? null,
		input_types: inputTypes.join(","),
		output_types: outputTypes.join(","),
		family_id: identity.family_slug ?? null,
		updated_at: identity.updated_at ?? null,
		organisation: { name: identity.lab_name ?? row.organisation_name ?? row.organisation_id, country_code: identity.lab_country_code ?? "" },
		model_links: modelLinks,
		model_family: null,
		model_details: modelDetails,
		aliases,
		variants,
	};
}

export const publicModelsRouter = new Hono<{ Bindings: Env }>();

/** Main models API. Deliberately excludes volatile benchmark/performance data. */
publicModelsRouter.get("/", async (c) => {
	// Workers Cache owns stale serving and background refresh. An inner Cache
	// API lookup could return the old response during that refresh and renew it.
	try {
		const requestedVersion = c.req.query("catalogue_version")?.trim().toLowerCase();
		if (requestedVersion && requestedVersion !== "v1" && requestedVersion !== "v2") {
			return c.json({ error: "invalid_catalogue_version" }, 400);
		}
		const catalogueVersion: ModelsCatalogueVersion = "v2";
		const shape = c.req.query("shape");
		const limit = Math.max(
			1,
			parseBoundedInt(c.req.query("limit"), 100, shape === "table" ? 10_000 : 2_000),
		);
		const offset = parseBoundedInt(
			c.req.query("offset"),
			0,
			shape === "table" ? Number.MAX_SAFE_INTEGER : 10_000,
		);
		const search = c.req.query("search")?.trim();
		const region = c.req.query("region")?.trim().toLowerCase() || null;
		const serviceTier = c.req.query("service_tier")?.trim().toLowerCase() || null;
		if (shape === "page") {
			const includeMetrics = c.req.query("include_metrics") !== "false";
			const projection = parseBoundedInt(c.req.query("projection"), 4, 100);
			const includeVirtual = projection >= 5;
			// The compact page RPC is backed by the canonical V2 tables and emits
			// the stable card contract used by both catalogue versions.
			const [catalogue, freeRouter] = await Promise.all([
				fetchModelsPageCatalogue(c.env, { region, serviceTier, includeMetrics }, catalogueVersion),
				includeVirtual ? fetchFreeRouterOverview(c.env, includeMetrics) : Promise.resolve(null),
			]);
			const databaseModels = catalogue.models.filter((model) => model.model_id !== "phaseo/free");
			const allModels = (freeRouter ? [buildFreeRouterCatalogueRow(freeRouter, includeMetrics), ...databaseModels] : databaseModels)
				.filter((model) => !serviceTier || normalizeCatalogueTiers(model.gateway_tiers).includes(normalizeCatalogueTier(serviceTier)));
			const normalizedSearch = search?.toLowerCase();
			const filtered = normalizedSearch ? allModels.filter((model) => String(model.name ?? "").toLowerCase().includes(normalizedSearch)) : allModels;
			const response = withPublicCache(c.json({ models: filtered.slice(offset, offset + limit), facets: buildModelsPageFacets(filtered), pricing_complete: catalogue.pricingComplete, total: filtered.length, limit, offset, catalogue_version: catalogueVersion, shape: "page", projection }), cataloguePolicy(catalogueVersion, includeVirtual));
			return response;
		}
		if (shape === "table") {
			const projection = parseBoundedInt(c.req.query("projection"), 2, 100);
			const payload = buildModelsTablePayload(
				await fetchGatewayMonitorRows(c.env, catalogueVersion),
			);
			const models = payload.models.slice(offset, offset + limit);
			const response = withPublicCache(
				c.json({
					models,
					facets: payload.facets,
					total: payload.models.length,
					limit,
					offset,
					catalogue_version: catalogueVersion,
					shape: "table",
					projection,
				}),
				cataloguePolicy(catalogueVersion),
			);
			return response;
		}
		// Metadata consumers such as the sitemap do not need the expensive
		// gateway-monitor projection. Preserve enrichment for existing callers.
		let gatewayDataComplete = c.req.query("include_gateway_data") !== "false";
		let gatewayRowsByModelId = new Map<string, Record<string, unknown>[]>();
		let byokOnlyModelIds = new Set<string>();
		if (gatewayDataComplete) {
			const enrichmentSignal = AbortSignal.timeout(GATEWAY_ENRICHMENT_TIMEOUT_MS);
			const byokOnlyLookup = fetchByokOnlyModelIdsSafely(c.env, enrichmentSignal);
			try { gatewayRowsByModelId = await fetchGatewayMonitorRows(c.env, catalogueVersion, enrichmentSignal); }
			catch (error) {
				console.error("[web-api/models] optional gateway enrichment failed", error);
				gatewayDataComplete = false;
			}
			byokOnlyModelIds = await byokOnlyLookup;
		}
		const table = "v2_models";
		const select = "model_slug,lab_slug,name,description,status,released_at,announced_at,updated_at,input_modalities,output_modalities,organisation:v2_labs!v2_models_lab_slug_fkey(name,metadata)";
		const createQuery = () => {
			let query = getDataClient(c.env)
				.from(table)
				.select(select, { count: "exact" })
				.eq("hidden", false)
				.order("name", {
					ascending: true,
				});
			query = query.neq("status", "disabled");
			if (search) {
				query = query.ilike(
					"name",
					`%${search.replace(/[\\%_]/g, "\\$&")}%`,
				);
			}
			return query;
		};

		// Supabase returns at most 1,000 rows per REST request. Assemble a larger
		// requested page here so callers still receive one canonical API response.
		const databasePageSize = 1_000;
		const rows: Record<string, unknown>[] = [];
		let count = 0;
		for (let pageOffset = offset; pageOffset < offset + limit; pageOffset += databasePageSize) {
			const { data, error, count: pageCount } = await createQuery().range(
				pageOffset,
				Math.min(pageOffset + databasePageSize - 1, offset + limit - 1),
			);
			if (error) throw error;
			if (pageOffset === offset) count = pageCount ?? 0;
			const page = (data ?? []) as Record<string, unknown>[];
			rows.push(...page);
			if (page.length < databasePageSize) break;
		}

		const models = rows.map((model) => ({
			...model,
			...{
					model_id: model.model_slug,
					full_name: model.name,
					organisation_id: model.lab_slug,
					status: v2ModelStatus(model.status),
					release_date: model.released_at,
					announcement_date: model.announced_at,
					input_types: model.input_modalities,
					output_types: model.output_modalities,
					organisation: model.organisation && typeof model.organisation === "object"
						? {
							name: (model.organisation as Record<string, unknown>).name,
							colour: ((model.organisation as Record<string, unknown>).metadata as Record<string, unknown> | null)?.colour ?? null,
						}
						: null,
				},
			gateway_monitor_rows:
				gatewayRowsByModelId.get(String(model.model_slug ?? model.model_id ?? "")) ?? [],
			...(byokOnlyModelIds.has(String(model.model_slug ?? "")) ? { gateway_byok_only: true } : {}),
		}));
		const response = c.json({ models, total: count, limit, offset, catalogue_version: catalogueVersion, gateway_data_complete: gatewayDataComplete });
		if (!gatewayDataComplete && c.req.query("include_gateway_data") !== "false") {
			return withPublicCache(response, degradedCataloguePolicy(catalogueVersion));
		}
		return withPublicCache(response, cataloguePolicy(catalogueVersion));
	} catch (error) {
		console.error("[web-api/models] catalogue failed", error);
		return c.json({ error: "models_unavailable" }, 503);
	}
});

publicModelsRouter.get("/weekly-metrics", async (c) => {
	try {
		return withPublicCache(c.json({ metrics: await fetchPublicModelWeeklyMetrics(c.env) }), cataloguePolicy("v2"));
	} catch (error) {
		console.error("[web-api/models] weekly metrics failed", error);
		return c.json({ error: "model_metrics_unavailable" }, 503);
	}
});

const PROVIDER_ROUTING_HEALTH_MAX_ROWS = 1_000;

/** Volatile provider circuit-breaker state shared by model provider lists. */
publicModelsRouter.get("/provider-routing-health", async (c) => {
	const providerIds = [...new Set(
		(c.req.query("provider_ids") ?? "")
			.split(",")
			.map((value) => value.trim())
			.filter(Boolean),
	)].sort((left, right) => left.localeCompare(right));
	if (providerIds.length === 0) {
		return withPublicCache(c.json({ providers: {} }), sectionPolicy("routingHealth"));
	}
	if (providerIds.length > 100) return c.json({ error: "too_many_provider_ids" }, 400);
	// A model page asks about its own model: another model's outage does not limit this one.
	const modelId = (c.req.query("model_id") ?? "").trim();
	if (!modelId || modelId.length > 500) return c.json({ error: "model_id_required" }, 400);
	const windowHours = Math.max(1, parseBoundedInt(c.req.query("window_hours"), 24, 168));
	const nowMs = Date.now();
	const sinceIso = new Date(nowMs - windowHours * 60 * 60 * 1000).toISOString();
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		// The primary key is (provider, model, endpoint), so one model has a row per provider and
		// endpoint: a few hundred at most. A full page means that bound broke; fail rather than
		// report a partial set as healthy.
		const { data, error } = await getDataClient(c.env)
			.from("gateway_provider_health_states")
			.select("provider_id,breaker_state,is_deranked,open_until_ms,updated_at")
			.in("provider_id", providerIds)
			.eq("model_id", modelId)
			.gte("updated_at", sinceIso)
			.limit(PROVIDER_ROUTING_HEALTH_MAX_ROWS);
		if (error) throw error;
		const rows = (data ?? []) as Array<Record<string, unknown>>;
		if (rows.length >= PROVIDER_ROUTING_HEALTH_MAX_ROWS) throw new Error("provider routing health exceeds one page");
		const providers = Object.fromEntries(providerIds.map((providerId) => {
			const matches = rows.filter((row) => row.provider_id === providerId);
			// Rows change only on breaker transitions, so a stored is_deranked outlives the cooldown.
			// An open breaker past its cooldown admits recovery probes: it is recovering, not limited.
			const openNow = (row: Record<string, unknown>) =>
				row.breaker_state === "open" && Number(row.open_until_ms ?? 0) > nowMs;
			const openCount = matches.filter(openNow).length;
			const halfOpenCount = matches.filter((row) => row.breaker_state === "half_open"
				|| (row.breaker_state === "open" && !openNow(row))).length;
			const deranked = openCount > 0;
			return [providerId, {
				providerId,
				deranked,
				recovering: !deranked && halfOpenCount > 0,
				openCount,
				halfOpenCount,
				checkedPairs: matches.length,
			}];
		}));
		return withPublicCache(c.json({ providers }), sectionPolicy("routingHealth"));
	} catch (error) {
		console.error("[web-api/models] provider routing health failed", { providerIds, error });
		// Unknown is not healthy: do not cache an empty status for every visitor.
		return c.json({ error: "provider_routing_health_unavailable" }, 503);
	}
});

/** Public standard-rate rows used to enrich catalogue-only model cards. */
publicModelsRouter.get("/catalog-pricing-rules", async (c) => {
	try {
		const client = getDataClient(c.env);
		const skus = await client.from("v2_pricing_skus").select("sku_id,provider_model_id,service_tier_slug,effective_from,effective_to,description").neq("status", "disabled");
		if (skus.error) throw skus.error;
		const skuIds = (skus.data ?? []).map((row) => row.sku_id);
		const routeIds = [...new Set((skus.data ?? []).map((row) => row.provider_model_id))];
		const [meters, routes, nonPublicModels] = await Promise.all([
			skuIds.length ? client.from("v2_pricing_sku_meters").select("sku_id,meter_key,unit,unit_quantity,price_nanos").in("sku_id", skuIds) : Promise.resolve({ data: [], error: null }),
			routeIds.length ? client.from("v2_model_provider_routes").select("provider_model_id,provider_slug,model_slug,provider_model_slug,is_stealth").in("provider_model_id", routeIds) : Promise.resolve({ data: [], error: null }),
			// Hidden and disabled models are few; their prices stay private until launch.
			client.from("v2_models").select("model_slug").or("hidden.eq.true,status.eq.disabled"),
		]);
		if (meters.error) throw meters.error;
		if (routes.error) throw routes.error;
		if (nonPublicModels.error) throw nonPublicModels.error;
		const nonPublicModelIds = new Set((nonPublicModels.data ?? []).map((row) => String(row.model_slug ?? "")));
		const skuById = new Map((skus.data ?? []).map((row) => [row.sku_id, row]));
		const routeById = new Map((routes.data ?? []).filter((row) => !nonPublicModelIds.has(String(row.model_slug ?? ""))).map((row) => [row.provider_model_id, publicPricingRouteIdentity(row)]));
		const rows = (meters.data ?? []).flatMap((meter) => {
			const sku = skuById.get(meter.sku_id); const route = sku ? routeById.get(sku.provider_model_id) : null;
			const priceNanos = Number(meter.price_nanos); if (!sku || !route || !Number.isFinite(priceNanos)) return [];
			return [{ model_key: `${route.provider_slug}:${route.model_slug}`, pricing_plan: sku.service_tier_slug ?? "standard", meter: meter.meter_key, note: sku.description ?? null, unit: meter.unit, unit_size: Number(meter.unit_quantity ?? 1), price_per_unit: priceNanos / 1_000_000_000, effective_from: sku.effective_from, effective_to: sku.effective_to }];
		});
		return withPublicCache(c.json({ rules: rows }), sectionPolicy("catalogPricing"));
	} catch (error) {
		console.error("[web-api/models] catalogue pricing failed", error);
		return c.json({ error: "catalog_pricing_unavailable" }, 503);
	}
});

publicModelsRouter.get("/free-router-overview", async (c) => {
	try {
		return withPublicCache(c.json(await fetchFreeRouterOverview(c.env)), sectionPolicy("freeRouter"));
	} catch (error) {
		console.error("[web-api/models] free router overview failed", error);
		return c.json({ error: "free_router_overview_unavailable" }, 503);
	}
});

/** Stable model facts used by the overview, about, timeline, and SEO surfaces. */
publicModelsRouter.get("/:modelId", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const client = getDataClient(c.env);
		// The old overview RPC expands the entire public catalogue before it
		// filters to one model. Model pages only need stable model facts here;
		// fetch those facts directly so one slow catalogue row cannot take down
		// every detail page.
		const v2Overview = await fetchTargetedModelOverview(c.env, modelId);
		if (v2Overview?.model_id) {
			const canonicalModelId = String(v2Overview.model_id);
			const [identityResult, aliasesResult, variantsResult, modelLinksResult, modelDetailsResult] = await Promise.allSettled([
				client.rpc("get_v2_model_identity", { p_model_slug: canonicalModelId }),
				client.rpc("get_v2_model_aliases", { p_model_slug: canonicalModelId }),
				fetchModelVariants(c.env, canonicalModelId),
				client.from("v2_model_links")
					.select("link_kind,title,url")
					.eq("model_slug", canonicalModelId)
					.order("sort_order", { ascending: true })
					.order("title", { ascending: true }),
				client.from("v2_model_details")
					.select("detail_name,detail_value")
					.eq("model_slug", canonicalModelId)
					.order("detail_order", { ascending: true }),
			]);
			const identity = identityResult.status === "fulfilled" && !identityResult.value.error
				? (identityResult.value.data as Record<string, unknown> | null)
				: {};
			const aliases = aliasesResult.status === "fulfilled" && !aliasesResult.value.error
				? (aliasesResult.value.data ?? [])
				.map((row: Record<string, unknown>) => String(row.alias_slug ?? "").trim())
				.filter(Boolean)
				: [];
			const variants = variantsResult.status === "fulfilled" ? variantsResult.value : [];
			const modelLinks = modelLinksResult.status === "fulfilled" && !modelLinksResult.value.error
				? (modelLinksResult.value.data ?? []).map((link) => ({
					platform: link.link_kind,
					kind: link.link_kind,
					title: link.title,
					url: link.url,
				}))
				: [];
			if (identityResult.status === "rejected" || identityResult.value?.error) {
				console.error("[web-api/models] optional overview enrichment failed", {
					modelId,
					enrichment: "identity",
					error: identityResult.status === "rejected" ? identityResult.reason : identityResult.value.error,
				});
			}
			if (aliasesResult.status === "rejected" || aliasesResult.value?.error) {
				console.error("[web-api/models] optional overview enrichment failed", {
					modelId,
					enrichment: "aliases",
					error: aliasesResult.status === "rejected" ? aliasesResult.reason : aliasesResult.value.error,
				});
			}
			if (variantsResult.status === "rejected") {
				console.error("[web-api/models] optional overview enrichment failed", {
					modelId,
					enrichment: "variants",
					error: variantsResult.reason,
				});
			}
			if (modelLinksResult.status === "rejected" || modelLinksResult.value?.error) {
				console.error("[web-api/models] optional overview enrichment failed", {
					modelId,
					enrichment: "model_links",
					error: modelLinksResult.status === "rejected" ? modelLinksResult.reason : modelLinksResult.value.error,
				});
			}
			const modelDetails = modelDetailsResult.status === "fulfilled" && !modelDetailsResult.value.error
				? modelDetailsResult.value.data ?? []
				: [];
			return withPublicCache(c.json({ model: v2ModelPageShape(v2Overview, aliases, identity ?? {}, variants, modelLinks, modelDetails) }), sectionPolicy("overview", modelId));
		}
		return notFound(c);
	} catch (error) {
		console.error("[web-api/models] overview failed", { modelId, error });
		return c.json({ error: "model_unavailable" }, 503);
	}
});

/** Near-realtime request-window metrics; deliberately isolated from stable model facts. */
publicModelsRouter.get("/:modelId/realtime", async (c) => {
	const modelId = c.req.param("modelId");
	const windowMinutes = Math.max(1, parseBoundedInt(c.req.query("minutes"), 30, 24 * 60));
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const aliases = await modelAliases(c.env, modelId);
		const now = new Date();
		const sinceIso = new Date(now.getTime() - windowMinutes * 60_000).toISOString();
		const rows: Array<Record<string, unknown>> = [];
		for (let offset = 0; ; offset += 5_000) {
			const { data, error } = await getDataClient(c.env)
				.from("v2_web_gateway_requests")
				.select("latency_ms,throughput,generation_ms,usage")
				.in("model_id", aliases)
				.gte("created_at", sinceIso)
				.lte("created_at", now.toISOString())
				.order("created_at", { ascending: true })
				.range(offset, offset + 4_999);
			if (error) throw error;
			rows.push(...((data ?? []) as Array<Record<string, unknown>>));
			if ((data?.length ?? 0) < 5_000) break;
		}
		const latencies: number[] = [];
		const throughputs: number[] = [];
		for (const row of rows) {
			const latency = numberOrNull(row.latency_ms);
			if (latency != null && latency > 0) latencies.push(latency);
			const directThroughput = numberOrNull(row.throughput);
			if (directThroughput != null && directThroughput > 0) {
				throughputs.push(directThroughput);
				continue;
			}
			const generationMs = numberOrNull(row.generation_ms);
			const tokens = outputTokens(row.usage);
			if (generationMs != null && generationMs > 0 && tokens != null) {
				throughputs.push((tokens * 1_000) / generationMs);
			}
		}
		return withPublicCache(c.json({ stats: {
			requestsInWindow: rows.length,
			latencyP50Ms: median(latencies),
			throughputP50TokPerSec: median(throughputs),
		} }), sectionPolicy("realtime", modelId));
	} catch (error) {
		console.error("[web-api/models] realtime stats failed", { modelId, error });
		return c.json({ error: "model_realtime_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/token-trajectory", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const { data, error } = await getDataClient(c.env).rpc("get_model_token_trajectory", { p_model_id: modelId });
		if (error) throw error;
		const row = (data?.[0] ?? null) as Record<string, unknown> | null;
		if (!row?.release_date) {
			return withPublicCache(c.json({ trajectory: null }), sectionPolicy("trajectory", modelId));
		}
		const points = Array.isArray(row.points) ? row.points as Array<Record<string, unknown>> : [];
		const deprecationDate = typeof row.deprecation_date === "string" ? row.deprecation_date : null;
		const trajectory = {
			releaseDate: String(row.release_date),
			deprecationDate,
			deprecationDaysSinceRelease: deprecationDate
				? numberOrNull(points.find((point) => String(point.date ?? "").startsWith(deprecationDate.slice(0, 10)))?.daysSinceRelease)
				: null,
			points,
			tokenMilestones: Array.isArray(row.token_milestones) ? row.token_milestones : [],
			successorMilestones: Array.isArray(row.successor_milestones) ? row.successor_milestones : [],
		};
		return withPublicCache(c.json({ trajectory }), sectionPolicy("trajectory", modelId));
	} catch (error) {
		console.error("[web-api/models] token trajectory failed", { modelId, error });
		return c.json({ error: "model_token_trajectory_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/header", async (c) => {
	const modelId = c.req.param("modelId");
	if (modelId === "phaseo/free") {
		return withPublicCache(c.json({ header: { model_id: "phaseo/free", name: "Phaseo Free Router", organisation_id: "phaseo", organisation: { name: "Phaseo", country_code: "" }, aliases: [], status: "Available", hidden: false } }), sectionPolicy("overview", modelId));
	}
	try {
		const client = getDataClient(c.env);
		const v2Overview = await fetchTargetedModelOverview(c.env, modelId);
		if (v2Overview?.model_id) {
			const [identityResult, aliasesResult] = await Promise.allSettled([
				client.rpc("get_v2_model_identity", { p_model_slug: String(v2Overview.model_id) }),
				client.rpc("get_v2_model_aliases", { p_model_slug: String(v2Overview.model_id) }),
			]);
			const identity = identityResult.status === "fulfilled" && !identityResult.value.error
				? (identityResult.value.data as Record<string, unknown> | null)
				: {};
			const aliases = aliasesResult.status === "fulfilled" && !aliasesResult.value.error
				? (aliasesResult.value.data ?? []).map((row: Record<string, unknown>) => String(row.alias_slug ?? "").trim()).filter(Boolean)
				: [];
			const model = v2ModelPageShape(v2Overview, aliases, identity ?? {});
			return withPublicCache(c.json({ header: {
				model_id: model.model_id,
				name: model.name,
				organisation_id: model.organisation_id,
				organisation: model.organisation,
				aliases: model.aliases,
				family_id: model.family_id ?? undefined,
				status: model.status,
				gateway_status: model.gateway_status,
				hidden: false,
			} }), sectionPolicy("overview", modelId));
		}
		return notFound(c);
	} catch (error) {
		console.error("[web-api/models] header failed", { modelId, error });
		return c.json({ error: "model_header_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/canonical", async (c) => {
	const requestedModelId = c.req.param("modelId").trim();
	const unresolved = { requestedModelId, canonicalModelId: null, internalModelId: null, source: "unresolved" as const };
	if (!requestedModelId) return withPublicCache(c.json({ resolution: unresolved }), sectionPolicy("overview"));
	try {
		const client = getDataClient(c.env);
		const v2Result = await client.rpc("get_v2_model_resolution", { p_requested_slug: requestedModelId });
		const v2Resolution = v2Result.data as Record<string, unknown> | null;
		if (!v2Result.error && v2Resolution && v2Resolution.canonicalModelId) {
			return withPublicCache(c.json({ resolution: v2Resolution }), sectionPolicy("overview", requestedModelId));
		}
		if (v2Result.error && !/could not find|does not exist|PGRST202/i.test(v2Result.error.message ?? "")) throw v2Result.error;
		return withPublicCache(c.json({ resolution: unresolved }), sectionPolicy("overview", requestedModelId));
	} catch (error) {
		console.error("[web-api/models] canonical resolution failed", { requestedModelId, error });
		return c.json({ error: "model_resolution_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/availability", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const client = getDataClient(c.env);
		const v2Result = await client.rpc("get_v2_model_availability", {
			p_model_slug: modelId,
			p_region: c.req.query("region")?.trim().toLowerCase() || null,
			p_service_tier: c.req.query("service_tier")?.trim().toLowerCase() || "standard",
		});
		const v2AvailabilityPayload = v2Result.data as Record<string, unknown> | Array<Record<string, unknown>> | null;
		const v2Availability = Array.isArray(v2AvailabilityPayload) ? v2AvailabilityPayload[0] : v2AvailabilityPayload;
		if (!v2Result.error && v2Availability && "is_gateway_active" in v2Availability) {
			return withPublicCache(c.json({ availability: {
				isGatewayActive: Boolean(v2Availability.is_gateway_active),
				activeProviderCount: Number(v2Availability.active_provider_count ?? 0),
			} }), sectionPolicy("catalogue", modelId));
		}
		if (v2Result.error && !/could not find|does not exist|PGRST202/i.test(v2Result.error.message ?? "")) throw v2Result.error;
		return withPublicCache(c.json({ availability: { isGatewayActive: false, activeProviderCount: 0 } }), sectionPolicy("catalogue", modelId));
	} catch (error) {
		console.error("[web-api/models] availability failed", { modelId, error });
		return c.json({ error: "model_availability_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/usage-daily", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const days = Math.max(1, Math.min(365, parseBoundedInt(c.req.query("days"), 30, 365))); const now = new Date(); const defaultSince = new Date(now); defaultSince.setUTCDate(defaultSince.getUTCDate() - days);
		const requestedProviderIds = [...new Set((c.req.query("provider_ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean))]; const client = getDataClient(c.env);
		const since = parseDay(c.req.query("since")); const until = parseDay(c.req.query("until"));
		if (since === null || until === null) return c.json({ error: "invalid_date", message: "since and until must be YYYY-MM-DD dates" }, 400);
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const stealthProviderIds = await stealthProviderIdsForModel(c.env, modelId);
		const providerIds = internalProviderFilters(requestedProviderIds, stealthProviderIds);
		const v2 = await client.rpc("get_v2_model_usage_daily", { p_model_slug: modelId, p_provider_ids: requestedProviderIds.length ? providerIds : null, p_since: since ?? defaultSince.toISOString().slice(0, 10), p_until: until ?? now.toISOString().slice(0, 10) });
		if (v2.error) throw v2.error;
		if (!Array.isArray(v2.data)) throw new Error("V2 usage query returned an invalid payload");
		return withPublicCache(c.json({ rows: (v2.data as Array<Record<string, unknown>>).map((row) => mapUsageDailyRow(row, stealthProviderIds)), source: "v2" }), sectionPolicy("usageDaily", modelId));
	} catch (error) { console.error("[web-api/models] usage daily failed", { modelId, error }); return c.json({ error: "model_usage_daily_unavailable" }, 503); }
});

publicModelsRouter.get("/:modelId/effective-pricing-daily", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const days = Math.max(1, Math.min(365, parseBoundedInt(c.req.query("days"), 365, 365)));
		const now = new Date();
		const defaultSince = new Date(now);
		defaultSince.setUTCDate(defaultSince.getUTCDate() - days);
		const requestedProviderIds = [...new Set((c.req.query("provider_ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean))].sort();
		if (requestedProviderIds.length > 100) return c.json({ error: "too_many_provider_ids" }, 400);
		const since = parseDay(c.req.query("since"));
		const until = parseDay(c.req.query("until"));
		if (since === null || until === null) return c.json({ error: "invalid_date", message: "since and until must be YYYY-MM-DD dates" }, 400);
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const stealthProviderIds = await stealthProviderIdsForModel(c.env, modelId);
		const providerIds = internalProviderFilters(requestedProviderIds, stealthProviderIds);
		const result = await getDataClient(c.env).rpc("get_v2_model_effective_pricing_daily", {
			p_model_slug: modelId,
			p_provider_ids: requestedProviderIds.length ? providerIds : null,
			p_since: since ?? defaultSince.toISOString().slice(0, 10),
			p_until: until ?? now.toISOString().slice(0, 10),
		});
		if (result.error) throw result.error;
		if (!Array.isArray(result.data)) throw new Error("Effective pricing query returned an invalid payload");
		return withPublicCache(c.json({ rows: (result.data as Array<Record<string, unknown>>).map((row) => mapEffectivePricingDailyRow(row, stealthProviderIds)) }), sectionPolicy("effectivePricing", modelId));
	} catch (error) {
		console.error("[web-api/models] effective pricing daily failed", { modelId, error });
		return withPublicCache(c.json({ rows: [] }), sectionPolicy("effectivePricing", modelId));
	}
});

/**
 * Per-attempt reachability, capacity and call-error health. Optional: when the
 * RPC is not deployed yet or fails, the model page keeps its request-level uptime.
 */
async function loadProviderAttemptHealth(
	env: Env,
	modelId: string,
	windowDays: number,
): Promise<ProviderAttemptHealth[]> {
	try {
		return parseAttemptHealthRows(await sharedProviderAttemptHealthRows(env, modelId, windowDays));
	} catch (error) {
		if (!isMissingAttemptHealthRpcError(error as { code?: string | null; message?: string | null })) {
			console.error("[web-api/models] provider attempt health failed", { modelId, error });
		}
		return [];
	}
}

export function isMissingTierHealthRpcError(error: { code?: string | null; message?: string | null }): boolean {
	return error.code === "PGRST202" &&
		String(error.message ?? "").includes("get_v2_model_provider_tier_health_metrics");
}

publicModelsRouter.get("/:modelId/provider-health", async (c) => {
	const modelId = c.req.param("modelId");
	const percentile = parsePercentile(c.req.query("percentile"));
	const requestedProviderIds = [...new Set((c.req.query("provider_ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean))].sort();
	if (!requestedProviderIds.length) return withPublicCache(c.json({ rows: [] }), sectionPolicy("providerHealth", modelId));
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const stealthProviderIds = await stealthProviderIdsForModel(c.env, modelId);
		const providerIds = internalProviderFilters(requestedProviderIds, stealthProviderIds);
		const windowDays = Math.max(1, Math.min(90, parseBoundedInt(c.req.query("window_days"), 3, 90)));
		const client = getDataClient(c.env);
		const [v2, attemptHealthRows] = await Promise.all([
			client.rpc("get_v2_model_provider_tier_health_metrics", { p_model_slug: modelId, p_window_days: windowDays, p_percentile: percentile / 100 }),
			loadProviderAttemptHealth(c.env, modelId, windowDays),
		]);
		let healthError = v2.error;
		let healthData = v2.data;
		if (healthError && isMissingTierHealthRpcError(healthError)) {
			const legacy = await client.rpc("get_v2_model_provider_health_metrics", { p_model_slug: modelId, p_window_days: windowDays, p_percentile: percentile / 100 });
			healthError = legacy.error;
			healthData = Array.isArray(legacy.data)
				? (legacy.data as Array<Record<string, unknown>>).map((row) => ({
						...row,
						service_tier: "standard",
					}))
				: legacy.data;
		}
		if (!healthError && Array.isArray(healthData)) {
			const rows = (healthData as Array<Record<string, unknown>>)
				.filter((row) => providerIds.includes(String(row.provider_id ?? "")) && hasPublicSample(row.health_requests ?? row.requests, PUBLIC_UNFILTERED_MIN_REQUESTS))
				.map(({ last_request_at: _lastRequestAt, error_code_counts: rawErrorCounts, ...row }) => {
					const providerId = publicProviderId(row.provider_id, stealthProviderIds);
					const allowedErrorCategories = new Set(["authentication", "payment", "model_unavailable", "server", "stream", "other_provider"]);
					const errorCategoryCounts = rawErrorCounts && typeof rawErrorCounts === "object" && !Array.isArray(rawErrorCounts)
						? Object.fromEntries(Object.entries(rawErrorCounts).filter(([category, count]) => allowedErrorCategories.has(category) && Number.isFinite(Number(count)) && Number(count) > 0))
						: {};
					return {
						...row,
						provider_id: providerId,
						provider_name: publicProviderDisplayName(providerId, row.provider_name),
						error_category_counts: errorCategoryCounts,
					};
				});
			// Per attempt, so a provider that only ever failed over still appears here.
			// Kept beside `rows` rather than inside them so existing consumers are unchanged.
			const attemptHealth = attemptHealthRows
				.filter((row) => providerIds.includes(row.providerId) && hasPublicSample(row.attempts, PUBLIC_UNFILTERED_MIN_REQUESTS))
				.map((row) => {
					const providerId = publicProviderId(row.providerId, stealthProviderIds);
					return attemptHealthToWire({ ...row, providerId, providerName: publicProviderDisplayName(providerId, row.providerName) });
				});
			return withPublicCache(c.json({ rows, source: "v2", attempt_health: attemptHealth }), sectionPolicy("providerHealth", modelId));
		}
		throw healthError ?? new Error("V2 provider health query returned an invalid payload");
	} catch (error) {
		console.error("[web-api/models] provider health failed", { modelId, error });
		return c.json({ error: "provider_health_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/pricing-history", async (c) => {
	const modelId = c.req.param("modelId"); const days = Math.max(1, Math.min(3650, parseBoundedInt(c.req.query("days"), 30, 3650))); const now = Date.now(); const windowStart = now - days * 24 * 60 * 60 * 1_000;
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		// Every SKU of the model; the rules below keep only those inside the window.
		const { providerRows, pricingRows } = await sharedModelPricingSources(c.env, [modelId], false, true);
		const providerNames = new Map(providerRows.map((row) => {
			const provider = Array.isArray(row.data_api_providers) ? row.data_api_providers[0] : row.data_api_providers as Record<string, unknown> | null;
			return [String(row.provider_id ?? ""), String(provider?.api_provider_name ?? row.provider_id ?? "")];
		}));
		const rules = pricingRows.flatMap((row) => { const from = row.effective_from ? Date.parse(String(row.effective_from)) : Number.NEGATIVE_INFINITY; const to = row.effective_to ? Date.parse(String(row.effective_to)) : Number.POSITIVE_INFINITY; if (to < windowStart || from > now) return []; const modelKey = String(row.model_key ?? ""); const providerId = modelKey.split(":")[0] ?? ""; const unitSize = Number(row.unit_size ?? 1); const pricePerUnit = Number(row.price_per_unit); const meter = String(row.meter ?? "").trim().toLowerCase(); if (!providerId || !row.rule_id || !modelKey || !meter || !Number.isFinite(unitSize) || unitSize <= 0 || !Number.isFinite(pricePerUnit) || pricePerUnit < 0) return []; return [{ ruleId: row.rule_id, providerId, providerName: providerNames.get(providerId) ?? providerId, modelKey, pricingPlan: String(row.pricing_plan ?? "standard"), meter, unit: String(row.unit ?? "token").toLowerCase(), unitSize, pricePerUnit, pricePer1MUnits: pricePerUnit * (1_000_000 / unitSize), currency: String(row.currency ?? "USD"), priority: Number(row.priority ?? 100), effectiveFrom: row.effective_from ?? null, effectiveTo: row.effective_to ?? null, note: row.note ?? null, match: Array.isArray(row.match) ? row.match : [], timeWindows: Array.isArray(row.time_windows) ? row.time_windows : [] }]; }).sort((a, b) => a.providerName.localeCompare(b.providerName) || a.meter.localeCompare(b.meter) || (Date.parse(String(b.effectiveFrom ?? "")) || Number.NEGATIVE_INFINITY) - (Date.parse(String(a.effectiveFrom ?? "")) || Number.NEGATIVE_INFINITY));
		return withPublicCache(c.json({ rules }), sectionPolicy("pricingHistory", modelId));
	} catch (error) { console.error("[web-api/models] pricing history failed", { modelId, error }); return c.json({ error: "model_pricing_history_unavailable" }, 503); }
});

publicModelsRouter.get("/:modelId/gateway-metadata-source", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const source = await fetchGatewayMetadataSource(c.env, modelId);
		if (!source) return notFound(c);
		return withPublicCache(c.json({ source: publicProviderPayload(source) }), sectionPolicy("pricing", modelId));
	} catch (error) { console.error("[web-api/models] gateway metadata source failed", { modelId, error }); return c.json({ error: "model_gateway_metadata_unavailable" }, 503); }
});

publicModelsRouter.get("/:modelId/gateway-metadata", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const source = await fetchGatewayMetadataSource(c.env, modelId);
		if (!source) return notFound(c);
		return withPublicCache(c.json({ metadata: composeGatewayMetadata(modelId, source) }), sectionPolicy("pricing", modelId));
	} catch (error) {
		console.error("[web-api/models] gateway metadata failed", { modelId, error });
		return c.json({ error: "model_gateway_metadata_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/notice", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const apiModelId = await resolveNoticeApiModelId(c.env, modelId);
		if (!apiModelId) {
			return withPublicCache(c.json({ notice: null }), sectionPolicy("notice", modelId));
		}
		const { data, error } = await getDataClient(c.env)
			.from("v2_model_page_notices")
			.select("api_model_id:model_slug,tone,markdown")
			.eq("model_slug", apiModelId)
			.maybeSingle();
		if (error) throw error;
		const tone = String(data?.tone ?? "").trim();
		const markdown = String(data?.markdown ?? "").trim();
		const notice = data && apiModelId && markdown && ["info", "warning", "critical"].includes(tone)
			? { apiModelId, tone, markdown }
			: null;
		return withPublicCache(c.json({ notice }), sectionPolicy("notice", modelId));
	} catch (error) {
		console.error("[web-api/models] notice failed", { modelId, error });
		return c.json({ error: "model_notice_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/apps", async (c) => {
	const modelId = c.req.param("modelId"); const limit = Math.max(1, Math.min(100, parseBoundedInt(c.req.query("limit"), 24, 100)));
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const client = getDataClient(c.env);
		const v2 = await client.rpc("get_v2_model_apps", { p_model_slug: modelId, p_limit: limit });
		if (!v2.error && Array.isArray(v2.data)) {
			const apps = (v2.data as Array<Record<string, unknown>>).map((row) => { const appId = String(row.app_id ?? "").trim(); return appId ? { appId, title: String(row.title ?? appId).trim() || appId, imageUrl: typeof row.image_url === "string" && row.image_url.trim() ? row.image_url.trim() : null, url: typeof row.url === "string" && row.url.trim() ? row.url.trim() : null, lastSeen: typeof row.last_seen === "string" && row.last_seen.trim() ? row.last_seen : null, totalRequests: Math.max(0, Math.round(Number(row.requests ?? 0) || 0)), successfulRequests: Math.max(0, Math.round(Number(row.success_requests ?? 0) || 0)), totalTokens: Math.max(0, Math.round(Number(row.total_tokens ?? 0) || 0)) } : null; }).filter((row): row is NonNullable<typeof row> => Boolean(row) && row.totalRequests >= PUBLIC_APP_ATTRIBUTION_MIN_REQUESTS);
			return withPublicCache(c.json({ apps, source: "v2" }), sectionPolicy("apps", modelId));
		}
		throw v2.error ?? new Error("V2 apps query returned an invalid payload");
	} catch (error) { console.error("[web-api/models] apps failed", { modelId, error }); return c.json({ error: "model_apps_unavailable" }, 503); }
});

/** Benchmark results are isolated so their long-lived cache never holds up live performance data. */
publicModelsRouter.get("/:modelId/benchmarks", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const rows = await digestValidatedPayload(c.env, "model_benchmarks", { model_slug: modelId }, async () => {
			const { data, error } = await getDataClient(c.env).rpc("get_v2_model_benchmarks", { p_model_slug: modelId });
			if (error) throw error;
			if (data != null && !Array.isArray(data)) throw new Error("V2 benchmark query returned an invalid payload");
			return (data ?? []) as Array<Record<string, unknown>>;
		});
		const results = rows.map((row) => ({
			id: row.result_id, benchmark_id: row.benchmark_id, score: row.score, score_numeric: row.score_numeric,
			is_self_reported: row.is_self_reported, other_info: row.other_info, source_link: row.source_link,
			created_at: row.created_at, updated_at: row.updated_at, rank: row.result_rank, occur_idx: row.occur_idx,
			variant: row.variant, result_key: row.result_key, source_id: row.source_id ?? null,
			benchmark: { id: row.benchmark_id, name: row.benchmark_name, category: row.category, link: row.link, total_models: row.total_models, ascending_order: row.ascending_order, type: row.benchmark_type },
		}));
		return withPublicCache(c.json({ modelId, results, highlights: benchmarkHighlights(results), source: "v2" }), sectionPolicy("benchmarks", modelId));
	} catch (error) {
		console.error("[web-api/models] benchmarks failed", { modelId, error });
		return c.json({ error: "benchmarks_unavailable" }, 503);
	}
});

/** Every benchmark result for the model, ranked in the database, for the model page's benchmark section. */
publicModelsRouter.get("/:modelId/benchmark-profile", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const rows = await digestValidatedPayload(c.env, "model_benchmark_profile", { model_slug: modelId }, async () => {
			const { data, error } = await getDataClient(c.env).rpc("get_model_benchmark_profile", { p_model_slug: modelId });
			if (error) throw error;
			return (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
		});
		const results = mapProfileRows(rows);
		return withPublicCache(c.json({ modelId, results }), sectionPolicy("benchmarks", modelId));
	} catch (error) {
		console.error("[web-api/models] benchmark profile failed", { modelId, error });
		return c.json({ error: "benchmark_profile_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/timeline", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const client = getDataClient(c.env);
		const { data: model, error } = await client
			.from("v2_models")
			.select("model_slug,name,previous_model_slug,replacement_model_slug,announced_at,released_at,deprecated_at,retired_at")
			.eq("model_slug", modelId)
			.eq("hidden", false)
			.maybeSingle();
		if (error) throw error;
		if (!model) return notFound(c);
		const [previousResult, futureResult, replacementResult] = await Promise.all([
			model.previous_model_slug
				? client.from("v2_models").select("model_slug,name,announced_at,released_at").eq("model_slug", model.previous_model_slug).eq("hidden", false).maybeSingle()
				: Promise.resolve({ data: null, error: null }),
			client.from("v2_models").select("model_slug,name,announced_at,released_at").eq("previous_model_slug", modelId).eq("hidden", false),
			model.replacement_model_slug
				? client.from("v2_models").select("model_slug,name,announced_at,released_at").eq("model_slug", model.replacement_model_slug).eq("hidden", false).maybeSingle()
				: Promise.resolve({ data: null, error: null }),
		]);
		if (previousResult.error) throw previousResult.error;
		if (futureResult.error) throw futureResult.error;
		if (replacementResult.error) throw replacementResult.error;
		const events: Array<Record<string, string>> = [];
		for (const [date, eventName] of [[model.announced_at, "Announced"], [model.released_at, "Released"], [model.deprecated_at, "Deprecated"], [model.retired_at, "Retired"]] as const) {
			if (date) events.push({ date, eventType: "ModelEvent", eventName });
		}
		const previous = previousResult.data;
		const previousDate = previous?.released_at ?? previous?.announced_at;
		if (previous && previousDate) events.push({ date: previousDate, eventType: "PreviousModel", modelId: previous.model_slug, modelName: previous.name ?? previous.model_slug });
		const future = (futureResult.data ?? [])
			.map((candidate) => ({ candidate, date: candidate.released_at ?? candidate.announced_at }))
			.filter((entry): entry is { candidate: NonNullable<typeof entry.candidate>; date: string } => Boolean(entry.date))
			.sort((left, right) => left.date.localeCompare(right.date))[0];
		// The recommended successor wins over the earliest model listing this one as its predecessor.
		const replacement = replacementResult.data;
		const replacementDate = replacement ? replacement.released_at ?? replacement.announced_at ?? model.deprecated_at ?? model.retired_at : null;
		if (replacement && replacementDate) events.push({ date: replacementDate, eventType: "FutureModel", modelId: replacement.model_slug, modelName: replacement.name ?? replacement.model_slug });
		else if (future) events.push({ date: future.date, eventType: "FutureModel", modelId: future.candidate.model_slug, modelName: future.candidate.name ?? future.candidate.model_slug });
		events.sort((left, right) => right.date.localeCompare(left.date));
		return withPublicCache(c.json({ events }), sectionPolicy("timeline", modelId));
	} catch (error) {
		console.error("[web-api/models] timeline failed", { modelId, error });
		return c.json({ error: "timeline_unavailable" }, 503);
	}
});

publicModelsRouter.get("/:modelId/subscription-plans", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const plans = await sharedSubscriptionCatalogue(c.env, undefined, modelId);
		return withPublicCache(c.json({ subscription_plans: plans, source: "v2" }), sectionPolicy("subscriptions", modelId));
	} catch (error) {
		console.error("[web-api/models] subscription plans failed", { modelId, error });
		return c.json({ error: "model_subscription_plans_unavailable" }, 503);
	}
});

/** Pricing changes independently from model metadata, so it intentionally has its own shorter cache. */
publicModelsRouter.get("/:modelId/pricing", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const requestedServiceTier = c.req.query("service_tier")?.trim().toLowerCase() || null;
		const sourceShape = c.req.query("shape") === "source";
		// The source shape feeds headline prices, so external listings never reach it.
		const includeExternal = !sourceShape && c.req.query("include_external") === "true";
		const pricingRows = await sharedModelPricingRows(c.env, modelId, c.req.query("region")?.trim().toLowerCase() || null, requestedServiceTier, includeExternal);
		const providers = publicProviderPayload(pricingRows);
		if (sourceShape) {
			return withPublicCache(c.json({
				modelId,
				provider_rows: providers.map((row) => row.provider).filter(Boolean),
				pricing_rules: providers.flatMap((row) => Array.isArray(row.pricing_rules) ? row.pricing_rules : []),
			}), sectionPolicy("pricing", modelId));
		}
		// Only the provider table shows windows; the source shape feeds headline prices and leaves them out.
		// The windows are optional extras, so a slow lookup must not hold back the prices already loaded.
		let windowsTimer: ReturnType<typeof setTimeout> | undefined;
		const windowsTimedOut = new Promise<Awaited<ReturnType<typeof sharedBackgroundCompletionWindows>>>((resolve) => {
			windowsTimer = setTimeout(() => {
				console.warn("[web-api/models] background windows timed out", { modelId, timeoutMs: BACKGROUND_WINDOWS_TIMEOUT_MS });
				resolve(new Map());
			}, BACKGROUND_WINDOWS_TIMEOUT_MS);
		});
		const windowsLookup = sharedBackgroundCompletionWindows(c.env, modelId).catch((error) => {
			console.error("[web-api/models] background windows failed", { modelId, error });
			return new Map();
		});
		const windows = await Promise.race([windowsLookup, windowsTimedOut]).finally(() => clearTimeout(windowsTimer));
		return withPublicCache(c.json({ modelId, providers: attachBackgroundCompletionWindows(providers.map(withoutExternalListingPolicy), windows) }), sectionPolicy("pricing", modelId));
	} catch (error) {
		console.error("[web-api/models] pricing failed", { modelId, error });
		return c.json({ error: "pricing_unavailable" }, 503);
	}
});

/** Available Cloudflare execution colos for a model, used by the performance filter. */
publicModelsRouter.get("/:modelId/performance/colos", async (c) => {
	const modelId = c.req.param("modelId");
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const client = getDataClient(c.env);
		const result = await client.rpc("get_v2_model_performance_colos", { p_model_slug: modelId });
		if (result.error && !/could not find|does not exist|PGRST202/i.test(result.error.message ?? "")) throw result.error;
		const colos = Array.isArray(result.data)
			? (result.data as Array<Record<string, unknown>>).map((row) => ({
				colo: String(row.cloudflare_colo ?? "").trim().toUpperCase(),
				requests: Number(row.request_count ?? 0),
			})).filter((row) => CLOUDFLARE_COLO.test(row.colo) && hasPublicSample(row.requests, PUBLIC_FILTERED_MIN_REQUESTS))
			: [];
		return withPublicCache(c.json({ modelId, colos }), sectionPolicy("performance", modelId));
	} catch (error) {
		console.error("[web-api/models] performance colos failed", { modelId, error });
		return c.json({ error: "performance_colos_unavailable" }, 503);
	}
});

/** 15-minute cache for the live-ish performance rollup and seven-day hourly provider series. */
publicModelsRouter.get("/:modelId/performance", async (c) => {
	const modelId = c.req.param("modelId");
	const requestedColo = parseColo(c.req.query("colo"));
	if (requestedColo === null) return c.json({ error: "invalid_colo", message: "colo must be a three-letter Cloudflare colo code" }, 400);
	const cloudflareColo = requestedColo ?? null;
	const percentile = parsePercentile(c.req.query("percentile"));
	const rangeDays = [1, 3, 7].includes(Number(c.req.query("range")))
		? Number(c.req.query("range"))
		: 3;
	const streamMode = ["stream", "non_stream"].includes(c.req.query("stream") ?? "")
		? c.req.query("stream")
		: "all";
	const contextBucket = ["lte_4k", "4k_16k", "16k_64k", "gt_64k"].includes(c.req.query("context") ?? "")
		? c.req.query("context")
		: "all";
	const minimumRequests = publicPerformanceMinRequests({ cloudflareColo, streamMode, contextBucket });
	const hasSample = (value: unknown) => hasPublicSample(value, minimumRequests);
	try {
		const blocked = await guardPublicModel(c, modelId);
		if (blocked) return blocked;
		const client = getDataClient(c.env);
		const includeHealth =!cloudflareColo && streamMode === "all" && contextBucket === "all";
		const [v2, health, cachedInput, providerHourly, qualityHourly, stealthProviderIds, attemptHealthRows] = await Promise.all([
			client.rpc("get_v2_model_performance_metrics", {
				p_model_slug: modelId,
				p_cloudflare_colo: cloudflareColo,
				p_percentile: percentile / 100,
				p_stream_mode: streamMode,
				p_context_bucket: contextBucket,
			}),
			includeHealth
				? client.rpc("get_v2_model_provider_health_metrics", { p_model_slug: modelId, p_window_days: 3, p_percentile: percentile / 100 })
				: Promise.resolve({ data: [], error: null }),
			client.rpc("get_v2_model_cached_input_metrics", {
				p_model_slug: modelId,
				p_cloudflare_colo: cloudflareColo,
				p_stream_mode: streamMode,
				p_context_bucket: contextBucket,
			}),
			rangeDays === 7 ? Promise.resolve({ data: [], error: null }) : client.rpc(
				rangeDays === 1
					? "get_v2_model_provider_30m_performance_v1"
					: "get_v2_model_provider_hourly_performance_v2", {
				p_model_slug: modelId,
				p_cloudflare_colo: cloudflareColo,
				p_percentile: percentile / 100,
				p_stream_mode: streamMode,
				p_context_bucket: contextBucket,
			}),
			client.rpc("get_v2_model_quality_hourly_v1", {
				p_model_slug: modelId,
				p_cloudflare_colo: cloudflareColo,
				p_stream_mode: streamMode,
				p_context_bucket: contextBucket,
			}),
			stealthProviderIdsForModel(c.env, modelId),
			includeHealth ? loadProviderAttemptHealth(c.env, modelId, 3) : Promise.resolve([] as ProviderAttemptHealth[]),
		]);
		let performance: Record<string, any> | null = null;
		if (!v2.error && v2.data && !Array.isArray(v2.data) && typeof v2.data === "object") {
			performance = suppressSmallPublicPerformanceCohorts(v2.data as Record<string, any>, minimumRequests);
		} else if (v2.error && !/could not find|does not exist|PGRST202/i.test(v2.error.message ?? "")) {
			throw v2.error;
		} else throw v2.error ?? new Error("V2 performance query returned an invalid payload");
		let providerHealthLoaded = false;
		if (
			!cloudflareColo &&
			streamMode === "all" &&
			contextBucket === "all" &&
			!health.error &&
			Array.isArray(health.data) &&
			health.data.length > 0 &&
			performance
		) {
			providerHealthLoaded = true;
			performance = {
				...performance,
				provider_uptime_24h: (health.data as Array<Record<string, unknown>>).filter((row) => hasSample(row.health_requests ?? row.requests)).map((row) => {
					const provider = publicProviderId(row.provider_id, stealthProviderIds);
					return {
					provider, provider_name: provider === "stealth" ? "stealth" : row.provider_name ?? row.provider_id, requests: row.health_requests ?? row.requests,
					uptime_pct: row.uptime_pct, avg_latency_ms: row.percentile_latency_ms ?? row.avg_latency_ms, avg_generation_ms: null, avg_throughput: row.percentile_throughput ?? row.avg_throughput,
					uptime_buckets: Array.isArray(row.buckets) ? row.buckets.filter((bucket) => hasSample((bucket as Record<string, unknown>).requests ?? (bucket as Record<string, unknown>).health_requests)) : [],
					};
				}),
			};
		}
		if (!performance) return withPublicCache(c.json({ modelId, performance: null, metrics: null, activity: null }), sectionPolicy("performance", modelId));
		performance = {
			...performance,
			prev_24h: hasSample(performance.prev_24h?.total_requests)
				? performance.prev_24h
				: {},
			last_24h: hasSample(performance.last_24h?.total_requests)
				? performance.last_24h
				: {},
			hourly_24h: (performance.hourly_24h ?? []).filter((value: Record<string, unknown>) =>
				hasSample(value.requests)),
			provider_daily_7d: (performance.provider_daily_7d ?? []).filter((value: Record<string, unknown>) =>
				hasSample(value.requests)),
		};
		const isKnownProvider = (value: Record<string, unknown>) => {
			const provider = String(value.provider ?? "").trim().toLowerCase();
			return provider.length > 0 && provider !== "unknown";
		};
		performance = {
			...performance,
			provider_uptime_24h: (performance.provider_uptime_24h ?? [])
				.filter(isKnownProvider)
				.map((value: Record<string, unknown>) => {
					const provider = publicProviderId(value.provider, stealthProviderIds);
					return { ...value, provider, provider_name: provider === "stealth" ? "stealth" : value.provider_name ?? value.provider };
				}),
			provider_daily_7d: (performance.provider_daily_7d ?? [])
				.filter(isKnownProvider)
				.map((value: Record<string, unknown>) => {
					const provider = publicProviderId(value.provider, stealthProviderIds);
					return { ...value, provider, provider_name: provider === "stealth" ? "stealth" : value.provider_name ?? value.provider };
				}),
		};
		if (
			providerHourly.error &&
			!/could not find|does not exist|PGRST202/i.test(providerHourly.error.message ?? "")
		) {
			throw providerHourly.error;
		}
		const providerHourlyRowsUnbounded = !providerHourly.error && Array.isArray(providerHourly.data)
			? (providerHourly.data as Array<Record<string, unknown>>).filter((value) => {
				const provider = String(value.provider_id ?? "").trim().toLowerCase();
				return provider.length > 0 && provider !== "unknown" && hasSample(value.requests);
			})
			: [];
		const latestProviderBucket = Math.max(
			...providerHourlyRowsUnbounded.map((value) => Date.parse(String(value.bucket ?? ""))).filter(Number.isFinite),
		);
		const providerSeriesCutoff = latestProviderBucket - rangeDays * 24 * 60 * 60 * 1000;
		const providerHourlyRows = providerHourlyRowsUnbounded.filter((value) => {
			const bucket = Date.parse(String(value.bucket ?? ""));
			return !Number.isFinite(latestProviderBucket) || (Number.isFinite(bucket) && bucket >= providerSeriesCutoff);
		});
		if (
			qualityHourly.error &&
			!/could not find|does not exist|PGRST202/i.test(qualityHourly.error.message ?? "")
		) {
			throw qualityHourly.error;
		}
		const qualityHourlyRows = !qualityHourly.error && Array.isArray(qualityHourly.data)
			? (qualityHourly.data as Array<Record<string, unknown>>).filter((value) => hasSample(value.requests))
			: [];
		const providerSlugs = [...new Set([
			...(performance.provider_uptime_24h ?? []).map((value: Record<string, unknown>) => String(value.provider ?? "")),
			...(performance.provider_daily_7d ?? []).map((value: Record<string, unknown>) => String(value.provider ?? "")),
			...providerHourlyRows.map((value) => String(value.provider_id ?? "")),
		].map((provider) => provider.trim().toLowerCase()).filter(Boolean))];
		const providerMetadata = providerSlugs.length > 0
			? await client.from("v2_providers").select("provider_slug,metadata").in("provider_slug", providerSlugs)
			: { data: [], error: null };
		if (providerMetadata.error) throw providerMetadata.error;
		const providerColors = new Map((providerMetadata.data ?? []).map((row) => {
			const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
				? row.metadata as Record<string, unknown>
				: {};
			const color = typeof metadata.colour === "string" && metadata.colour.trim()
				? metadata.colour.trim()
				: null;
			return [String(row.provider_slug).trim().toLowerCase(), color] as const;
		}));
		const providerColor = (provider: unknown) => providerColors.get(String(provider ?? "").trim().toLowerCase()) ?? null;
		const number = (value: unknown) => { const parsed = Number(value); return value == null || !Number.isFinite(parsed) ? null : parsed; };
		const cacheRate = (requests: unknown, value: unknown) =>
			hasSample(requests) ? number(value) : null;
		const summary = (value: Record<string, unknown> | null | undefined) => ({ avgThroughput: number(value?.avg_throughput), avgOutputSpeed: number(value?.output_speed_tps), avgLatencyMs: number(value?.avg_latency_ms), avgGenerationMs: number(value?.avg_generation_ms), avgPhaseoOverheadMs: number(value?.phaseo_overhead_ms), avgTpotMs: number(value?.tpot_ms), avgItlMs: number(value?.itl_ms), uptimePct: number(value?.uptime_pct), totalRequests: Number(value?.total_requests ?? 0), successfulRequests: Number(value?.successful_requests ?? 0) });
		const cachedInputMetrics = (cachedInput.data ?? {}) as Record<string, any>;
		const cachedInputHourly = new Map((cachedInputMetrics.hourly_24h ?? []).map((value: Record<string, unknown>) => [String(value.bucket ?? ""), value]));
		const cachedInputProviderDaily = new Map((cachedInputMetrics.provider_daily_7d ?? []).map((value: Record<string, unknown>) => [`${String(value.day ?? "")}:${publicProviderId(value.provider, stealthProviderIds)}`, value]));
		const hourly = (performance.hourly_24h ?? []).map((value: Record<string, unknown>) => {
			const cache = cachedInputHourly.get(String(value.bucket ?? "")) as Record<string, unknown> | undefined;
			const cacheRequests = Number(cache?.telemetry_requests ?? 0);
			return { bucket: value.bucket ?? "", avgThroughput: number(value.avg_throughput), avgOutputSpeed: number(value.output_speed_tps), avgLatencyMs: number(value.avg_latency_ms), avgEndToEndMs: number(value.gateway_e2e_ms), avgGenerationMs: number(value.avg_generation_ms), avgPhaseoOverheadMs: number(value.phaseo_overhead_ms), avgTpotMs: number(value.tpot_ms), avgItlMs: number(value.itl_ms), cachedInputPct: cacheRate(cacheRequests, cache?.cached_input_pct), cacheTelemetryRequests: hasSample(cacheRequests) ? cacheRequests : 0, requests: Number(value.requests ?? 0), successPct: number(value.success_pct) };
		});
		// Per-attempt health, combined across service tiers for each public provider id.
		// Only the rates are published; attempt and failure counts reveal traffic volume.
		const publicAttemptHealthRows = attemptHealthRows.filter((row) => hasSample(row.attempts));
		const providerAttemptHealth = (provider: string) => {
			const combined = combineAttemptHealth(publicAttemptHealthRows.filter((row) => publicProviderId(row.providerId, stealthProviderIds) === provider));
			return combined ? attemptHealthRatesOnly(combined) : null;
		};
		const attemptHealthHours = attemptHealthByHour(publicAttemptHealthRows);
		const providerPerformance = (performance.provider_uptime_24h ?? []).map((value: Record<string, any>) => { const provider = publicProviderId(value.provider, stealthProviderIds); return { provider, providerName: provider === "stealth" ? "Stealth" : value.provider_name ?? value.provider ?? "", providerColor: providerColor(provider), avgThroughput: number(value.avg_throughput), avgLatencyMs: number(value.avg_latency_ms), avgGenerationMs: number(value.avg_generation_ms), requests: Number(value.requests ?? 0), uptimePct: number(value.uptime_pct), uptimeBuckets: (value.uptime_buckets ?? []).map((bucket: Record<string, unknown>) => {
			const requests = Number(bucket.health_requests ?? bucket.requests ?? 0);
			const successPct = number(bucket.uptime_pct ?? bucket.success_pct);
			const reportedSuccessfulRequests = number(bucket.health_success_requests ?? bucket.success_requests);
			const successfulRequests = reportedSuccessfulRequests ?? (successPct == null ? 0 : Math.round(requests * successPct / 100));
			return { start: bucket.start ?? "", end: bucket.end ?? "", successPct, errorPct: successPct == null ? null : Math.max(0, 100 - successPct), requests, successfulRequests, failedRequests: Math.max(0, requests - successfulRequests) };
		}), attemptHealth: providerAttemptHealth(provider) }; });
		const providerDaily7d = (performance.provider_daily_7d ?? []).map((value: Record<string, unknown>) => {
			const publicProvider = publicProviderId(value.provider, stealthProviderIds);
			const cache = cachedInputProviderDaily.get(`${String(value.day ?? "")}:${publicProvider}`) as Record<string, unknown> | undefined;
			const cacheRequests = Number(cache?.telemetry_requests ?? 0);
			return { day: value.day ?? "", provider: value.provider ?? "", providerName: value.provider_name ?? value.provider ?? "", providerColor: providerColor(value.provider), avgThroughput: number(value.avg_throughput), avgOutputSpeed: number(value.output_speed_tps), avgLatencyMs: number(value.avg_latency_ms), avgEndToEndMs: number(value.gateway_e2e_ms), avgGenerationMs: number(value.avg_generation_ms), avgPhaseoOverheadMs: number(value.phaseo_overhead_ms), avgTpotMs: number(value.tpot_ms), avgItlMs: number(value.itl_ms), cachedInputPct: cacheRate(cacheRequests, cache?.cached_input_pct), cachedInputTokens: hasSample(cacheRequests) ? number(cache?.cached_input_tokens) : null, effectiveInputTokens: hasSample(cacheRequests) ? number(cache?.effective_input_tokens) : null, cacheTelemetryRequests: hasSample(cacheRequests) ? cacheRequests : 0, requests: Number(value.requests ?? 0) };
		});
		const providerHourly7d = providerHourlyRows.map((value) => {
			const cacheRequests = Number(value.cache_telemetry_requests ?? 0);
			const provider = publicProviderId(value.provider_id, stealthProviderIds);
			return {
				bucket: value.bucket ?? "",
				provider,
				providerName: provider === "stealth" ? "Stealth" : value.provider_name ?? value.provider_id ?? "",
				providerColor: providerColor(provider),
				avgThroughput: number(value.effective_throughput_tps),
				avgOutputSpeed: number(value.output_speed_tps),
				avgLatencyMs: number(value.gateway_ttft_ms),
				avgEndToEndMs: number(value.gateway_e2e_ms),
				avgGenerationMs: number(value.provider_duration_ms),
				avgPhaseoOverheadMs: number(value.phaseo_overhead_ms),
				avgTpotMs: number(value.tpot_ms),
				avgItlMs: number(value.itl_ms),
				cachedInputPct: cacheRate(cacheRequests, value.cached_input_pct),
				cachedInputTokens: hasSample(cacheRequests) ? number(value.cached_input_tokens) : null,
				effectiveInputTokens: hasSample(cacheRequests) ? number(value.effective_input_tokens) : null,
				cacheTelemetryRequests: hasSample(cacheRequests) ? cacheRequests : 0,
				requests: Number(value.requests ?? 0),
			};
		}).filter((value) => String(value.provider).trim().length > 0);
		const providerCount = providerPerformance.filter((provider: Record<string, unknown>) => Number(provider.requests ?? 0) > 0).length;
		const sevenDayProviderCount = new Set(
			providerDaily7d
				.filter((provider) => provider.requests > 0)
				.map((provider) => provider.provider),
		).size;
		const percentileSeries = sevenDayProviderCount === 1
			? await client.rpc("get_v2_model_provider_percentile_series_v2", {
				p_model_slug: modelId,
				p_cloudflare_colo: cloudflareColo,
				p_stream_mode: streamMode,
				p_context_bucket: contextBucket,
			})
			: { data: [], error: null };
		if (percentileSeries.error && !/could not find|does not exist|PGRST202/i.test(percentileSeries.error.message ?? "")) {
			throw percentileSeries.error;
		}
		const providerHealthByHour = new Map<string, Array<{ successPct: number; requests: number; successfulRequests: number }>>();
		for (const provider of providerPerformance) {
			for (const bucket of provider.uptimeBuckets) {
				const timestamp = Date.parse(String(bucket.start));
				if (!Number.isFinite(timestamp) || bucket.successPct == null || bucket.requests <= 0) continue;
				const hour = new Date(timestamp);
				hour.setUTCMinutes(0, 0, 0);
				const key = hour.toISOString();
				providerHealthByHour.set(key, [...(providerHealthByHour.get(key) ?? []), { successPct: bucket.successPct, requests: bucket.requests, successfulRequests: bucket.successfulRequests }]);
			}
		}
		const successSeries = (performance.hourly_24h ?? []).map((value: Record<string, unknown>) => {
			const timestamp = Date.parse(String(value.bucket ?? ""));
			const hour = new Date(timestamp);
			if (Number.isFinite(timestamp)) hour.setUTCMinutes(0, 0, 0);
			const providers = Number.isFinite(timestamp) ? providerHealthByHour.get(hour.toISOString()) ?? [] : [];
			const leastReliable = providers.reduce<{ successPct: number; requests: number; successfulRequests: number } | null>((worst, candidate) => !worst || candidate.successPct < worst.successPct ? candidate : worst, null);
			const eligibleRequests = providers.reduce((sum, provider) => sum + provider.requests, 0);
			const eligibleSuccesses = providers.reduce((sum, provider) => sum + provider.successfulRequests, 0);
			// Reachability, capacity and call errors across every provider's attempts this
			// hour, as rates only. An hour with no eligible attempts has null rates.
			const attempts = Number.isFinite(timestamp) ? attemptHealthHours.get(hour.toISOString()) : undefined;
			const attemptFields = attemptHealthRows.length > 0 ? {
				reachabilityPct: attempts?.reachabilityPct ?? null,
				capacityPct: attempts?.capacityPct ?? null,
				callErrorPct: attempts?.callErrorPct ?? null,
			} : {};
			const point = { bucket: value.bucket ?? "", worstProviderSuccessPct: leastReliable?.successPct ?? null, worstProviderRequests: leastReliable?.requests ?? 0, providerCount: providers.length, ...attemptFields };
			// Provider health leaves out requests the customer caused: bad requests,
			// policy rejections, rate limits and cancellations. The hourly success_pct
			// counts them as failures, so once health is loaded an hour with only those
			// has no requests to rate rather than falling back to that rate.
			if (providerHealthLoaded || eligibleRequests > 0) {
				return { ...point, overallSuccessPct: eligibleRequests > 0 ? eligibleSuccesses / eligibleRequests * 100 : null, requests: eligibleRequests };
			}
			return { ...point, overallSuccessPct: number(value.success_pct), requests: Number(value.requests ?? 0) };
		});
		// The 24 hours the uptime chart shows, as shares of all attempts in them. The
		// chart's tooltips use these: an average of hourly rates would understate
		// failures whenever traffic is uneven.
		const attemptHealth24h = attemptHealthRows.length > 0
			? attemptHealthOverHours(attemptHealthHours, successSeries.flatMap((point: { bucket: unknown }) => {
				const timestamp = Date.parse(String(point.bucket ?? ""));
				if (!Number.isFinite(timestamp)) return [];
				const hour = new Date(timestamp);
				hour.setUTCMinutes(0, 0, 0);
				return [hour.toISOString()];
			}))
			: null;
		const timeOfDay = (performance.time_of_day_5d ?? []).map((value: Record<string, unknown>) => ({ hour: Number(value.hour ?? 0), avgThroughput: number(value.avg_throughput), avgLatencyMs: number(value.avg_latency_ms), avgGenerationMs: number(value.avg_generation_ms), sampleCount: Number(value.sample_count ?? 0) }));
		const providerPercentileDaily7d = (Array.isArray(percentileSeries.data) ? percentileSeries.data : []).map((value: Record<string, unknown>) => {
			const seriesPercentile = Number(value.percentile);
			const provider = publicProviderId(value.provider_id, stealthProviderIds);
			return {
				day: value.usage_day ?? "",
				provider,
				providerName: provider === "stealth" ? "Stealth" : value.provider_name ?? value.provider_id ?? "",
				providerColor: providerColor(provider),
				percentile: seriesPercentile,
				avgThroughput: number(value.effective_throughput_tps),
				avgOutputSpeed: number(value.output_speed_tps),
				avgLatencyMs: number(value.gateway_ttft_ms),
				avgEndToEndMs: number(value.gateway_e2e_ms),
				avgGenerationMs: number(value.provider_duration_ms),
				avgPhaseoOverheadMs: number(value.phaseo_overhead_ms),
				avgTpotMs: number(value.tpot_ms),
				avgItlMs: number(value.itl_ms),
				cachedInputPct: cacheRate(value.requests, value.cached_input_pct),
				requests: Number(value.requests ?? 0),
			};
		}).filter((value) => String(value.provider).trim().length > 0);
		const legacyQualitySeries = (performance.quality_series ?? []).map((value: Record<string, unknown>) => {
			const toolCallSuccessPct = number(value.tool_call_success_pct);
			const structuredOutputSuccessPct = number(value.structured_output_success_pct);
			return {
				bucket: value.bucket ?? "",
				toolCallSuccessPct,
				toolCallErrorPct: toolCallSuccessPct == null ? null : 100 - toolCallSuccessPct,
				structuredOutputSuccessPct,
				structuredOutputErrorPct: structuredOutputSuccessPct == null ? null : 100 - structuredOutputSuccessPct,
				cacheHitRatePct: hasSample(value.requests) ? number(value.cache_hit_rate_pct) : null,
				requests: Number(value.requests ?? 0),
			};
		});
		const hourlyQualitySeries = qualityHourlyRows.map((value) => {
			const requests = Number(value.requests ?? 0);
			const toolCallResponses = Number(value.tool_call_responses ?? 0);
			const toolCallErrors = Number(value.tool_call_errors ?? 0);
			const structuredOutputResponses = Number(value.structured_output_responses ?? 0);
			const structuredOutputErrors = Number(value.structured_output_errors ?? 0);
			// An hour with no checked tool calls or JSON replies has no rate. Plotting it as
			// 0% errors would show quiet hours as perfect.
			const toolCallErrorPct = toolCallResponses > 0
				? toolCallErrors * 100 / toolCallResponses
				: null;
			const structuredOutputErrorPct = structuredOutputResponses > 0
				? structuredOutputErrors * 100 / structuredOutputResponses
				: null;
			return {
				bucket: value.bucket ?? "",
				toolCallSuccessPct: toolCallErrorPct == null ? null : 100 - toolCallErrorPct,
				toolCallErrorPct,
				toolCallHistoricalDefault: toolCallResponses === 0 && requests > 0,
				structuredOutputSuccessPct: structuredOutputErrorPct == null ? null : 100 - structuredOutputErrorPct,
				structuredOutputErrorPct,
				structuredOutputHistoricalDefault: structuredOutputResponses === 0 && requests > 0,
				cacheHitRatePct: number(value.cache_read_pct),
				requests,
			};
		}).filter((value) =>
			value.toolCallErrorPct != null ||
			value.structuredOutputErrorPct != null ||
			value.cacheHitRatePct != null
		);
		const qualitySeries = hourlyQualitySeries.length > 0 ? hourlyQualitySeries : legacyQualitySeries;
		const metrics = { cloudflareColo: performance.cloudflare_colo ?? cloudflareColo, percentile, rangeDays, streamMode, contextBucket, summary: summary(performance.last_24h), prevSummary: performance.prev_24h ? summary(performance.prev_24h) : null, hourly, successSeries, ...(attemptHealth24h ? { attemptHealth24h } : {}), timeOfDay, providerPerformance, providerDaily7d, providerHourly7d, providerPercentileDaily7d, qualitySeries, dataRange: providerHourly7d.length ? { start: providerHourly7d[0]?.bucket ?? "", end: providerHourly7d[providerHourly7d.length - 1]?.bucket ?? "" } : hourly.length ? { start: hourly[0]?.bucket ?? "", end: hourly[hourly.length - 1]?.bucket ?? "" } : { start: "", end: "" }, cumulativeTokens: number(performance.cumulative_tokens?.total_tokens), releaseDate: performance.cumulative_tokens?.release_date ?? null };
		const activity = { summary: metrics.summary, providerPerformance, cumulativeTokens: metrics.cumulativeTokens };
		return withPublicCache(c.json({
			modelId,
			performance,
			metrics,
			activity,
			minimumSampleSize: minimumRequests,
		}), sectionPolicy("performance", modelId));
	} catch (error) {
		console.error("[web-api/models] performance failed", { modelId, error });
		// Performance is an optional section of the model page. A delayed or
		// unavailable rollup must not turn the whole page into a failed request.
		return withPublicCache(c.json({ modelId, performance: null, metrics: null, activity: null }), sectionPolicy("performance", modelId));
	}
});
