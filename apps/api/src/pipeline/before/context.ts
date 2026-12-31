import { checkDatabaseResponse, DatabaseUnavailable } from "./databaseAvailability";
import { readLocalText, writeLocalText } from "@/core/tiered-cache";
// lib/gateway/before/context.ts
// Purpose: Before-stage helpers for auth, validation, and context building.
// Why: Keeps pre-execution logic centralized and consistent.
// How: Calls RPC/SQL to fetch provider, pricing, and gating context.

import { dispatchBackground, getSupabaseAdmin, getCache } from "@/runtime/env";
import { getProviderResidencyMetadata, getRouteResidencyOverride } from "@/lib/config/providerResidency";
import { parseRouteAvailabilityPolicy } from "@/lib/config/routeAvailability";
import { keyVersionToken } from "@/core/kv";
import { tieredRead } from "@/core/tiered-cache";
import { parseContextEntry, persistContext, readContextSegments } from "./context.cache";
import { gatewayCreditCacheKey } from "@/core/gateway-credit-cache";
import { isDataContributionAccessEnabled } from "@/core/feature-flags";
import { normalizePrivateModelBaseUrl } from "@/core/private-models";
import { routeOutputTokenLimit } from "@core/route-token-limits";
import { loadPrivateRouteRow } from "./privateModelCache";
import { getWorkspacePolicyVersionToken } from "./workspacePolicy";
import { contextBundleEnabled, loadTextContextBundle, parseWorkspaceBundle, type ContextBundle, type WorkspaceBundle } from "./contextBundle";
import { bytesToString, decryptBYOK } from "@pipeline/byok/decrypt";
import { BYOK_KEYS_PER_PROVIDER_LIMIT, isByokKeyEligible } from "@/core/byok";
import { contextSchema } from "./schemas";
import { parsePresetReference } from "./presetReference";
import { loadPriceCard } from "@pipeline/pricing";
import { isFreePriceCard } from "@pipeline/pricing/free";
import { getContextCapabilityCandidates } from "./context.capability-aliases";
import {
	applyNebiusRegionalModelAllowlist,
	splitProviderScopedModel,
} from "./context.nebius";
import { applyExplicitProviderModelRouting } from "./context.provider-offers";
import { awaitShared } from "@core/shared-wait";
import {
	clampDynamicTtl,
	clampTtl,
	cloneGatewayContextData,
	computeAdaptiveTtlForDynamic,
	computeCreditSnapshotTtlForContext,
	computeStaticTtl,
	getProviderPricingKey,
	isCreditContextLike,
	hasConfiguredKeyLimits,
	isWithinEffectiveWindow,
	mergeCachedContext,
	normalizeCapabilityStatus,
	normalizeProviderStatus,
	normalizeRoutingStatus,
	parseModalities,
	ROUTABLE_CAPABILITY_STATUSES,
	ROUTABLE_CAPABILITY_STATUSES_WITH_TESTING,
	round3,
	splitContextForCache,
	supportsEndpointViaModalities,
	toMillis,
	trackContextInflight,
} from "./context.shared";
import type {
    ByokKeyMeta,
    CapabilityRoutingStatus,
    ContextFetchTelemetry,
    GatewayContextData,
    GatewayProviderSnapshot,
    ProviderRolloutStatus,
    RoutingStatus,
} from "./types";

export { getContextCapabilityCandidates } from "./context.capability-aliases";
export { applyNebiusRegionalModelAllowlist } from "./context.nebius";
export {
	computeBalanceAwareTtlSeconds,
	computeCreditSnapshotTtlSeconds,
} from "./context.shared";

const CONTEXT_CACHE_PREFIX = "gateway:context";

// Multi-tier caching constants (respecting Cloudflare KV 60s minimum)
// Bump when the static context payload changes or a catalogue/pricing repair
// must invalidate previously cached provider cards across Worker isolates.
const STATIC_CACHE_PREFIX = "gateway:static:v6";
const DYNAMIC_CACHE_PREFIX = "gateway:dynamic";
// Preset payloads include provider/pricing snapshots too, so invalidate them
// with the static context when catalogue or pricing data changes.
const PRESET_CACHE_PREFIX = "gateway:preset:v5";

// The bundle RPC's model-independent part (BYOK metadata, settings, billing mode), per workspace,
// key and version token. Bump with a change to WorkspaceBundle.
const WORKSPACE_BUNDLE_CACHE_PREFIX = "gateway:workspace-bundle:v1";
// No longer than the shortest static TTL, so BYOK metadata is never older than it can be today.
const WORKSPACE_BUNDLE_TTL_S = 300;

type DynamicContextEntry = Parameters<typeof mergeCachedContext>[0]["dynamic"];

/** A cached workspace bundle for this workspace with at least a minute (the KV minimum TTL) left. */
async function readWorkspaceBundle(key: string, workspaceId: string): Promise<WorkspaceBundle | null> {
	const local = readLocalText(key);
	const raw = local ?? await getCache().get(key, "text");
	if (!raw) return null;
	const bundle = parseWorkspaceBundle(parseContextEntry(raw));
	if (!bundle || bundle.workspaceId !== workspaceId) return null;
	const ageS = (Date.now() - bundle.at) / 1000;
	if (ageS < 0 || ageS > WORKSPACE_BUNDLE_TTL_S - 60) return null;
	// A concurrent RPC may have populated this isolate during the KV read.
	if (local === null && readLocalText(key) === null) rememberWorkspaceBundle(key, raw, bundle);
	return bundle;
}

function rememberWorkspaceBundle(key: string, raw: string, bundle: WorkspaceBundle) {
	writeLocalText(key, raw, Math.min(Date.now() + 30_000,
		bundle.at + (WORKSPACE_BUNDLE_TTL_S - 60) * 1000));
}

const PRESET_TTL = 120;      // 2 minutes
const CONTEXT_INFLIGHT_MAX_ENTRIES = 512;
// Capped by the shared copy's absolute expiry (see shared-version-cache).
const CONTEXT_KEY_VERSION_L1_TTL_MS = 30_000;
const FREE_ROUTER_MODEL_ID = "phaseo/free";
const MIN_INFERENCE_CREDIT_NANOS = 100_000_000;
const MIN_ASYNC_CREDIT_NANOS = 1_000_000_000;

function minimumCreditNanos(endpoint: string): number {
	return endpoint.startsWith("video.") || endpoint.startsWith("batch")
		? MIN_ASYNC_CREDIT_NANOS
		: MIN_INFERENCE_CREDIT_NANOS;
}

const contextInflight = new Map<string, Promise<GatewayContextData>>();
// A concurrent miss joins another request's context load for at most this long, then loads itself.
const CONTEXT_SHARED_WAIT_MS = 2_000;

type PresetAccess = "allowed" | "api_key_not_authorized" | "preset_not_found";

async function lookupPresetAccess(args: {
	workspaceId: string;
	apiKeyId: string;
	slug: string;
}): Promise<PresetAccess> {
	const supabase = getSupabaseAdmin();
	const [{ data: key, error: keyError }, { data: preset, error: presetError }] =
		await Promise.all([
			supabase.from("keys").select("created_by,workspace_id,status").eq("id", args.apiKeyId).maybeSingle(),
			supabase.from("presets").select("created_by,visibility").eq("workspace_id", args.workspaceId).eq("slug", args.slug).is("archived_at", null).maybeSingle(),
		]);
	if (keyError || presetError) throw new Error("preset_access_lookup_failed");
	if (!key || key.workspace_id !== args.workspaceId || key.status !== "active") return "api_key_not_authorized";
	if (!preset) return "preset_not_found";
	if (preset.visibility === "private" && preset.created_by !== key.created_by) return "preset_not_found";
	return "allowed";
}

export async function assertPresetAccess(args: {
	workspaceId: string;
	apiKeyId: string;
	model: string;
}): Promise<void> {
	const reference = parsePresetReference(args.model);
	if (!reference) return;
	// "@handle/slug" names another workspace's public preset. The context RPC
	// resolves those globally and only when public, so this workspace-local
	// check does not apply (it would never find the preset here).
	if (reference.publisher !== null) return;
	// A pinned "@slug@ref" needs the same access as "@slug"; the RPC checks the
	// pinned version itself.
	const slug = reference.slug;
	// Isolate-only and short-lived: an access decision, so visibility or key
	// changes apply within 30 s and stale answers are never used past 60 s.
	const access = await tieredRead<PresetAccess>({
		key: `preset-access:${JSON.stringify([args.workspaceId, args.apiKeyId, slug])}`,
		loader: () => lookupPresetAccess({ workspaceId: args.workspaceId, apiKeyId: args.apiKeyId, slug }),
		l1FreshMs: 30_000,
		maxStaleMs: 60_000,
		l2: false,
		l3: false,
	});
	if (access !== "allowed") throw new Error(access ?? "preset_access_lookup_failed");
}

type CreditContextSnapshot = Pick<
	GatewayContextData,
	"workspaceId" | "credit" | "teamEnrichment"
>;

function applyCreditMinimum(snapshot: CreditContextSnapshot, endpoint: string): CreditContextSnapshot {
	if (snapshot.credit.reason && snapshot.credit.reason !== "insufficient_funds") return snapshot;
	const hasMinimumCredit = finiteNonNegativeNanos(snapshot.credit.balanceNanos) >= minimumCreditNanos(endpoint);
	return {
		...snapshot,
		credit: {
			...snapshot.credit,
			ok: hasMinimumCredit,
			reason: hasMinimumCredit ? null : "insufficient_funds",
		},
		teamEnrichment: snapshot.teamEnrichment
			? { ...snapshot.teamEnrichment, balance_is_low: !hasMinimumCredit }
			: null,
	};
}

function finiteNonNegativeNanos(value: unknown): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

async function fetchFreshCreditContext(args: {
	workspaceId: string;
	endpoint: string;
	teamEnrichment?: GatewayContextData["teamEnrichment"];
}): Promise<CreditContextSnapshot> {
	const response = await getSupabaseAdmin()
		.from("wallets")
		.select("balance_nanos,reserved_nanos")
		.eq("workspace_id", args.workspaceId)
		.maybeSingle();
	checkDatabaseResponse(response);
	const { data, error } = response;
	if (error) {
		throw new Error(`gateway_credit_refresh_failed:${error.message ?? "unknown"}`);
	}

	if (!data) {
		return {
			workspaceId: args.workspaceId,
			credit: {
				ok: false,
				reason: "wallet_missing",
				resetAt: null,
				balanceNanos: 0,
			},
			teamEnrichment: args.teamEnrichment ?? null,
		};
	}

	const rawBalanceNanos = finiteNonNegativeNanos(data.balance_nanos);
	const reservedNanos = finiteNonNegativeNanos(data.reserved_nanos);
	const availableNanos = Math.max(rawBalanceNanos - reservedNanos, 0);
	const hasMinimumCredit = availableNanos >= minimumCreditNanos(args.endpoint);
	const teamEnrichment = args.teamEnrichment
		? {
			...args.teamEnrichment,
			balance_nanos: availableNanos,
			balance_usd: Math.round((availableNanos / 1_000_000_000) * 100) / 100,
			balance_is_low: !hasMinimumCredit,
		}
		: null;

	return {
		workspaceId: args.workspaceId,
		credit: {
			ok: hasMinimumCredit,
			reason: hasMinimumCredit ? null : "insufficient_funds",
			resetAt: null,
			balanceNanos: availableNanos,
		},
		teamEnrichment,
	};
}

async function hydrateByokKeys(
	context: GatewayContextData,
	workspaceId: string,
	requestedModel: string,
	apiKeyId: string,
): Promise<GatewayContextData> {
	const providerIds = Array.from(new Set(
		(context.providers ?? []).map((provider) => provider.providerId).filter(Boolean),
	));
	if (!providerIds.length) return context;
	const keyIds = Array.from(new Set(
		(context.providers ?? []).flatMap((provider) =>
			provider.privateEndpoint
				? []
				: (provider.byokMeta ?? []).map((key) => key.id).filter(Boolean),
		),
	));
	// The cached/RPC context contains only metadata. Avoid a Supabase read entirely
	// for the overwhelmingly common no-BYOK path.
	if (!keyIds.length) return context;

	const { data, error } = await getSupabaseAdmin()
		.from("byok_keys")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("enabled", true)
		.in("id", keyIds)
		.in("provider_id", providerIds);
	if (error) {
		throw new Error(`byok_hydration_failed:${error.message ?? "unknown"}`);
	}
	if (!data?.length) {
		return {
			...context,
			providers: (context.providers ?? []).map((provider) => ({
				...provider,
				byokMeta: provider.privateEndpoint ? provider.byokMeta : [],
			})),
		};
	}

	const maxKeysPerProvider = BYOK_KEYS_PER_PROVIDER_LIMIT;
	const rowsByProvider = new Map<string, any[]>();
	for (const row of data as any[]) {
		if (!isByokKeyEligible({ allowedModelSlugs: row.allowed_model_slugs, allowedApiKeyIds: row.allowed_api_key_ids, requestedModel, apiKeyId })) continue;
		const providerRows = rowsByProvider.get(String(row.provider_id)) ?? [];
		providerRows.push(row);
		rowsByProvider.set(String(row.provider_id), providerRows);
	}
	const selectedRows = Array.from(rowsByProvider.values())
		.flatMap((providerRows) => {
			const orderedRows = (["priority", "fallback"] as const).flatMap((mode) =>
				providerRows
				.filter((row) => {
					const rowMode = row.routing_mode === "priority" || row.routing_mode === "fallback"
						? row.routing_mode
						: row.always_use ? "priority" : "fallback";
					return rowMode === mode;
				})
				.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.id).localeCompare(String(b.id))));
			return orderedRows.slice(0, maxKeysPerProvider);
		});

	const importedKeys = new Map<number, Promise<CryptoKey>>();
	const decrypted = await Promise.all(selectedRows.map(async (row) => {
		try {
			const decryptedBytes = await decryptBYOK(row, importedKeys);
			let key: string;
			try {
				key = bytesToString(decryptedBytes);
			} finally {
				decryptedBytes.fill(0);
			}
			const legacyPriority = Boolean(row.always_use);
			return {
				id: String(row.id),
				providerId: String(row.provider_id),
				fingerprintSha256: String(row.fingerprint_sha256 ?? ""),
				keyVersion: row.key_version == null ? null : String(row.key_version),
				alwaysUse: legacyPriority,
				routingMode: row.routing_mode === "priority" || row.routing_mode === "fallback"
					? row.routing_mode
					: legacyPriority ? "priority" : "fallback",
				sortOrder: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0,
				allowedModelSlugs: Array.isArray(row.allowed_model_slugs) ? row.allowed_model_slugs.map(String) : null,
				allowedApiKeyIds: Array.isArray(row.allowed_api_key_ids) ? row.allowed_api_key_ids.map(String) : null,
				key,
				value: key,
			} satisfies ByokKeyMeta;
		} catch (cause) {
			console.error("[gateway] Failed to decrypt BYOK key", {
				workspaceId,
				providerId: row?.provider_id ?? null,
				keyId: row?.id ?? null,
				cause: cause instanceof Error ? cause.message : "unknown",
			});
			return null;
		}
	}));

	const byProvider = new Map<string, ByokKeyMeta[]>();
	for (const key of decrypted) {
		if (!key?.providerId) continue;
		const keys = byProvider.get(key.providerId) ?? [];
		keys.push(key);
		byProvider.set(key.providerId, keys);
	}
	for (const keys of byProvider.values()) {
		keys.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
	}

	return {
		...context,
		providers: (context.providers ?? []).map((provider) => ({
			...provider,
			byokMeta: provider.privateEndpoint
				? provider.byokMeta
				: byProvider.get(provider.providerId) ?? [],
		})),
	};
}

export async function loadWorkspacePrivateModel(args: {
	versionLookup?: Promise<string | null>;
	workspaceId: string;
	model: string;
	endpoint: string;
	apiKeyId?: string;
	disableCache?: boolean;
}): Promise<{ provider: GatewayProviderSnapshot; pricingKey: string; pricing: GatewayContextData["pricing"][string]; attached: boolean } | null> {
	if (args.endpoint !== "text.generate") return null;
	const row = await loadPrivateRouteRow({ ...args, disableCache: args.disableCache || !args.apiKeyId });
	if (!row) return null;
	const decrypted = await decryptBYOK(row);
	let credential: string;
	try {
		credential = bytesToString(decrypted);
	} finally {
		decrypted.fill(0);
	}
	const pricingKey = `private-model:${row.id}`;
	return {
		attached: Boolean(row.catalog_model_id),
		provider: {
			providerId: "private-model",
			providerFamilyId: "private-model",
			offerScope: "specialized",
			offerLabel: "Private",
			apiModelId: row.model_id,
			pricingKey,
			providerStatus: "active",
			providerRoutingStatus: "active",
			modelRoutingStatus: "active",
			capabilityStatus: "active",
			residencyMode: "customer_selectable",
			executionRegions: null,
			dataRegions: null,
			zeroDataRetention: true,
			promptTrainingPolicy: "enterprise_no_train",
			dataPolicyTier: "private",
			dataPolicyConfidence: "confirmed",
			dataPolicyContractMode: "customer_agreement",
			supportsEndpoint: true,
			baseWeight: 1,
			byokMeta: [{
				id: row.id,
				providerId: "private-model",
				fingerprintSha256: row.fingerprint_sha256,
				keyVersion: String(row.key_version),
				alwaysUse: row.routing_policy === "preferred",
				routingMode: row.routing_policy === "preferred" ? "priority" : row.routing_policy,
				sortOrder: row.routing_policy === "fallback" ? 10_000 : 0,
				key: credential,
				value: credential,
			}],
			providerModelSlug: row.upstream_model_id,
			privateEndpoint: {
				baseUrl: normalizePrivateModelBaseUrl(row.base_url),
				supportsResponses: row.supports_responses,
			},
			inputModalities: row.input_modalities ?? ["text"],
			outputModalities: row.output_modalities ?? ["text"],
			capabilityParams: {},
			maxInputTokens: row.context_length,
			maxOutputTokens: row.max_output_tokens,
		},
		pricingKey,
		pricing: {
			provider: "private-model",
			model: row.model_id,
			endpoint: args.endpoint,
			effective_from: null,
			effective_to: null,
			currency: "USD",
			version: "workspace-private-v1",
			rules: [
				{ pricing_plan: "standard", meter: "input_tokens", unit: "token", unit_size: 1, price_per_unit: "0", currency: "USD", match: [], priority: 100 },
				{ pricing_plan: "standard", meter: "output_tokens", unit: "token", unit_size: 1, price_per_unit: "0", currency: "USD", match: [], priority: 100 },
			],
		},
	};
}

type ProviderScopedModelRow = {
    provider_api_model_id: string | null;
    api_model_id: string | null;
    effective_from: string | null;
    effective_to: string | null;
};

type FreeRouterProviderModelRow = {
    provider_api_model_id: string | null;
    provider_id: string | null;
    provider_model_slug: string | null;
    api_model_id: string | null;
    model_id?: string | null;
    metadata?: Record<string, unknown> | null;
    routing_status: string | null;
    input_modalities: unknown;
    output_modalities: unknown;
    effective_from: string | null;
    effective_to: string | null;
};

function setToArrayOrNull(value: Set<string>): string[] | null {
    const list = Array.from(value).filter(Boolean);
    return list.length ? list : null;
}

function isFreeRouterModel(model: string): boolean {
    return model.trim().toLowerCase() === FREE_ROUTER_MODEL_ID;
}

type ProviderModalitiesRow = {
    provider_id: string | null;
    provider_model_slug: string | null;
    input_modalities: unknown;
    output_modalities: unknown;
    effective_from: string | null;
    effective_to: string | null;
};

function getProviderSnapshotMergeKey(provider: GatewayProviderSnapshot): string {
    const providerId = String(provider.providerId ?? "").trim().toLowerCase();
    const providerModelSlug = String(provider.providerModelSlug ?? "").trim().toLowerCase();
    const apiModelId = String(provider.apiModelId ?? "").trim().toLowerCase();
    return `${providerId}::${providerModelSlug || apiModelId || "*"}`;
}

function mergeGatewayContextVariants(
    base: GatewayContextData,
    variants: GatewayContextData[],
): GatewayContextData {
    if (!variants.length) return base;

    const mergedProviders = [...(Array.isArray(base.providers) ? base.providers : [])];
    const providerIndex = new Map<string, number>();
    for (let index = 0; index < mergedProviders.length; index += 1) {
        providerIndex.set(getProviderSnapshotMergeKey(mergedProviders[index]), index);
    }

    for (const variant of variants) {
        for (const provider of Array.isArray(variant.providers) ? variant.providers : []) {
            const key = getProviderSnapshotMergeKey(provider);
            const existingIndex = providerIndex.get(key);
            if (existingIndex === undefined) {
                providerIndex.set(key, mergedProviders.length);
                mergedProviders.push(provider);
                continue;
            }

            const existing = mergedProviders[existingIndex];
            mergedProviders[existingIndex] = {
                ...existing,
                ...provider,
                supportsEndpoint:
                    Boolean(existing.supportsEndpoint) ||
                    Boolean(provider.supportsEndpoint),
                inputModalities:
                    existing.inputModalities?.length
                        ? existing.inputModalities
                        : provider.inputModalities,
                outputModalities:
                    existing.outputModalities?.length
                        ? existing.outputModalities
                        : provider.outputModalities,
                capabilityParams:
                    existing.capabilityParams &&
                    Object.keys(existing.capabilityParams).length > 0
                        ? existing.capabilityParams
                        : provider.capabilityParams,
                maxInputTokens:
                    existing.maxInputTokens ?? provider.maxInputTokens ?? null,
                // A stored 0 is unknown, so it must not hide the other row's real limit.
                maxOutputTokens:
                    routeOutputTokenLimit(existing.maxOutputTokens) ??
                    routeOutputTokenLimit(provider.maxOutputTokens),
            };
        }
    }

    return {
        ...base,
        providers: mergedProviders,
        pricing: Object.assign(
            {},
            base.pricing ?? {},
            ...variants.map((variant) => variant.pricing ?? {}),
        ),
    };
}

function getTextContextCapabilitiesToLoad(
    capabilityCandidates: string[],
): string[] | null {
    if (!capabilityCandidates.includes("text.generate")) return null;
    const requestedSurface = capabilityCandidates.find(
        candidate =>
            candidate === "responses" ||
            candidate === "chat.completions" ||
            candidate === "messages",
    );
    return requestedSurface
        ? ["text.generate", requestedSurface]
        : ["text.generate"];
}

function normalizePromptTrainingPolicy(value: unknown): GatewayProviderSnapshot["promptTrainingPolicy"] {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (
        normalized === "no_train" ||
        normalized === "may_train" ||
        normalized === "opt_out_available" ||
        normalized === "enterprise_no_train"
    ) {
        return normalized;
    }
    return "unknown";
}

function normalizeDataPolicyTier(value: unknown): GatewayProviderSnapshot["dataPolicyTier"] {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (normalized === "private" || normalized === "safety" || normalized === "logs" || normalized === "trains") {
        return normalized;
    }
    return "unknown";
}

function normalizeDataPolicyConfidence(value: unknown): GatewayProviderSnapshot["dataPolicyConfidence"] {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (normalized === "confirmed" || normalized === "maybe") return normalized;
    return "unknown";
}

function normalizeDataPolicyContractMode(value: unknown): GatewayProviderSnapshot["dataPolicyContractMode"] {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (normalized === "customer_agreement" || normalized === "enterprise_agreement") {
        return normalized;
    }
    return "none";
}

async function backfillProviderModalities(args: {
    parsed: GatewayContextData;
    requestedModel: string;
}): Promise<GatewayContextData> {
    const parsed = args.parsed;
    const providers = Array.isArray(parsed.providers) ? parsed.providers : [];
    if (!providers.length) return parsed;

    const needsBackfill = providers.some((provider) => {
        const hasInput = Array.isArray(provider.inputModalities) && provider.inputModalities.length > 0;
        const hasOutput = Array.isArray(provider.outputModalities) && provider.outputModalities.length > 0;
        return !hasInput || !hasOutput;
    });
    if (!needsBackfill) return parsed;

    const modelCandidates = Array.from(
        new Set(
            [parsed.resolvedModel, args.requestedModel]
                .map((value) => String(value ?? "").trim())
                .filter(Boolean)
        )
    );
    if (!modelCandidates.length) return parsed;

    const providerIds = Array.from(
        new Set(
            providers
                .map((provider) => provider.providerId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
    );
    if (!providerIds.length) return parsed;

    const supabase = getSupabaseAdmin();
    const nowMs = Date.now();
    const byApiModelResult = await supabase
        .from("v2_model_provider_routes")
        .select(
            "provider_id:provider_slug,provider_model_slug,input_modalities,output_modalities,effective_from,effective_to"
        )
        .eq("routing_enabled", true)
        .in("provider_slug", providerIds)
        .in("model_slug", modelCandidates)
        .in("status", ["active", "degraded"]);

    if (byApiModelResult.error) return parsed;

    const rows = (byApiModelResult.data ?? []) as ProviderModalitiesRow[];
    if (!rows.length) return parsed;

    const rowsByProviderId = new Map<string, ProviderModalitiesRow[]>();
    for (const row of rows) {
        const providerId = row.provider_id;
        if (typeof providerId !== "string" || !providerId.length) continue;
        if (!isWithinEffectiveWindow(row.effective_from, row.effective_to, nowMs)) continue;
        const list = rowsByProviderId.get(providerId) ?? [];
        list.push(row);
        rowsByProviderId.set(providerId, list);
    }

    if (!rowsByProviderId.size) return parsed;

    for (const [providerId, rows] of rowsByProviderId.entries()) {
        rows.sort((a, b) => toMillis(b.effective_from) - toMillis(a.effective_from));
        rowsByProviderId.set(providerId, rows);
    }

    const hydratedProviders = providers.map((provider) => {
        const hasInput = Array.isArray(provider.inputModalities) && provider.inputModalities.length > 0;
        const hasOutput = Array.isArray(provider.outputModalities) && provider.outputModalities.length > 0;
        if (hasInput && hasOutput) return provider;

        const rows = rowsByProviderId.get(provider.providerId) ?? [];
        if (!rows.length) return provider;

        const targetSlug = provider.providerModelSlug ?? null;
        const match =
            rows.find((row) => (row.provider_model_slug ?? null) === targetSlug) ??
            rows.find((row) => row.provider_model_slug == null) ??
            rows[0];
        if (!match) return provider;

        const backfilledInput = setToArrayOrNull(parseModalities(match.input_modalities));
        const backfilledOutput = setToArrayOrNull(parseModalities(match.output_modalities));

        return {
            ...provider,
            inputModalities: hasInput ? provider.inputModalities : backfilledInput,
            outputModalities: hasOutput ? provider.outputModalities : backfilledOutput,
        };
    });

    return {
        ...parsed,
        providers: hydratedProviders,
    };
}

async function resolveProviderScopedModelToApiModel(args: {
    model: string;
    endpoint: string;
}): Promise<string | null> {
    const split = splitProviderScopedModel(args.model);
    if (!split) return null;

    const supabase = getSupabaseAdmin();
    const nowMs = Date.now();
    const { data: rows, error } = await supabase
        .from("v2_model_provider_routes")
        .select("provider_api_model_id:provider_model_id,api_model_id:model_slug,effective_from,effective_to")
        .eq("provider_slug", split.providerId)
        .eq("provider_model_slug", split.providerModelSlug)
        .eq("routing_enabled", true)
        .in("status", ["active", "degraded"]);
    if (error || !rows?.length) return null;

    const inWindow = (rows as ProviderScopedModelRow[])
        .filter((row) => typeof row.provider_api_model_id === "string" && typeof row.api_model_id === "string")
        .filter((row) => isWithinEffectiveWindow(row.effective_from, row.effective_to, nowMs));
    if (!inWindow.length) return null;

    const providerApiModelIds = Array.from(
        new Set(
            inWindow
                .map((row) => row.provider_api_model_id)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
    );
    if (!providerApiModelIds.length) return null;

    const capabilityCandidates = getContextCapabilityCandidates(
        args.endpoint,
        args.model,
    );
    const { data: capabilityRows, error: capabilityError } = await supabase
        .from("v2_effective_route_capabilities")
        .select("provider_api_model_id:provider_model_id")
        .in("capability_id", capabilityCandidates)
        .in("status", [...ROUTABLE_CAPABILITY_STATUSES])
        .in("provider_model_id", providerApiModelIds);
    if (capabilityError || !capabilityRows?.length) return null;

    const supportedIds = new Set(
        capabilityRows
            .map((row: any) => row?.provider_api_model_id)
            .filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
    );

    const candidates = inWindow
        .filter((row) => row.provider_api_model_id && supportedIds.has(row.provider_api_model_id))
        .sort((a, b) => toMillis(b.effective_from) - toMillis(a.effective_from));
    if (!candidates.length) return null;

    return candidates[0]?.api_model_id ?? null;
}

async function fetchTestingProviderSnapshots(args: {
    workspaceId: string;
    model: string;
    requestedModel: string;
    endpoint: string;
    existingProviders: GatewayProviderSnapshot[];
}): Promise<GatewayProviderSnapshot[]> {
    const supabase = getSupabaseAdmin();
    const nowMs = Date.now();
    const existingSupportByKey = new Map<string, boolean>();
    for (const provider of args.existingProviders) {
        const key = `${provider.providerId}::${provider.providerModelSlug ?? ""}`;
        const previous = existingSupportByKey.get(key) ?? false;
        existingSupportByKey.set(key, previous || Boolean(provider.supportsEndpoint));
    }

    const modelCandidates = Array.from(
        new Set(
            [args.model, args.requestedModel]
                .map((value) => String(value ?? "").trim())
                .filter(Boolean)
        )
    );
    if (!modelCandidates.length) return [];

    const byApiModelResult = await supabase
        .from("v2_model_provider_routes")
        .select(
            "provider_api_model_id:provider_model_id,provider_id:provider_slug,model_slug,provider_model_slug,is_active_gateway:routing_enabled,routing_status:status,provider_availability_status,phaseo_status,access_scope,effective_from,effective_to,input_modalities,output_modalities,metadata"
        )
        .in("model_slug", modelCandidates)
        .eq("access_scope", "internal")
        .in("phaseo_status", ["testing", "enabled"])
        // Internal testing may use a staged/disabled route before the model is
        // public. Public routing still requires the normal active route and
        // routing_enabled checks later in the pipeline.
        .in("provider_availability_status", ["coming_soon", "available", "preview", "limited_access"])
        .in("status", ["active", "degraded", "disabled"]);

    if (byApiModelResult.error) return [];

    const providerRowById = new Map<string, any>();
    for (const row of byApiModelResult.data ?? []) {
        const key = typeof row?.provider_api_model_id === "string" ? row.provider_api_model_id : null;
        if (!key) continue;
        providerRowById.set(key, row);
    }
    const providerRows = Array.from(providerRowById.values());
    if (!providerRows.length) return [];

    // Internal testing is deliberately allowed before a scheduled public
    // release. The end of a route's effective window still applies so a
    // retired/shutdown route cannot be revived by testing mode.
    const inWindowRows = providerRows.filter((row: any) => {
		if (row?.effective_to == null) return true;
		const effectiveTo = toMillis(row.effective_to);
		return Number.isFinite(effectiveTo) && effectiveTo > nowMs;
    });
    if (!inWindowRows.length) return [];

    const providerModelIds = Array.from(
        new Set(
            inWindowRows
                .map((row: any) => row?.provider_api_model_id)
                .filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
        )
    );
    if (!providerModelIds.length) return [];

    const { data: capabilityRows, error: capabilityError } = await supabase
        .from("v2_effective_route_capabilities")
        .select(
            "provider_api_model_id:provider_model_id,params,max_input_tokens,max_output_tokens,status,updated_at,created_at"
        )
        .in("capability_id", getContextCapabilityCandidates(args.endpoint, args.model))
        .in("status", [...ROUTABLE_CAPABILITY_STATUSES_WITH_TESTING])
        .in("provider_model_id", providerModelIds);
    if (capabilityError) return [];

    const latestCapabilityByProviderModel = new Map<
        string,
        {
            params: Record<string, any>;
            maxInputTokens: number | null;
            maxOutputTokens: number | null;
            status: CapabilityRoutingStatus;
            sortTs: number;
        }
    >();
    for (const row of (capabilityRows ?? []) as any[]) {
        const providerApiModelId = row?.provider_api_model_id;
        if (typeof providerApiModelId !== "string" || !providerApiModelId.length) continue;
        const ts = Math.max(toMillis(row?.updated_at), toMillis(row?.created_at));
        const prev = latestCapabilityByProviderModel.get(providerApiModelId);
        if (prev && prev.sortTs > ts) continue;
        latestCapabilityByProviderModel.set(providerApiModelId, {
            params: (row?.params && typeof row.params === "object" ? row.params : {}) as Record<string, any>,
            maxInputTokens:
                row?.max_input_tokens === null || row?.max_input_tokens === undefined
                    ? null
                    : Number(row.max_input_tokens),
            maxOutputTokens:
                row?.max_output_tokens === null || row?.max_output_tokens === undefined
                    ? null
                    : Number(row.max_output_tokens),
            status: normalizeCapabilityStatus(row?.status),
            sortTs: ts,
        });
    }

    const providerIds = Array.from(
        new Set(
            inWindowRows
                .map((row: any) => row?.provider_id)
                .filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
        )
    );
    const byokByProvider = new Map<string, ByokKeyMeta[]>();
    if (providerIds.length) {
        const { data: byokRows, error: byokError } = await supabase
            .from("byok_keys")
            .select("id,provider_id,fingerprint_sha256,key_version,always_use")
            .eq("workspace_id", args.workspaceId)
            .eq("enabled", true)
            .in("provider_id", providerIds);
        if (!byokError && byokRows?.length) {
            for (const row of byokRows as any[]) {
                if (!row?.id || !row?.provider_id || !row?.fingerprint_sha256) continue;
                const entry: ByokKeyMeta = {
                    id: String(row.id),
                    providerId: String(row.provider_id),
                    fingerprintSha256: String(row.fingerprint_sha256),
                    keyVersion:
                        row.key_version === undefined || row.key_version === null
                            ? null
                            : String(row.key_version),
                    alwaysUse: Boolean(row.always_use),
					routingMode: row.always_use ? "priority" : "fallback",
					sortOrder: 0,
                };
                const list = byokByProvider.get(entry.providerId) ?? [];
                list.push(entry);
                byokByProvider.set(entry.providerId, list);
            }
        }
    }

    const testingProviders: GatewayProviderSnapshot[] = [];
    for (const row of inWindowRows as any[]) {
        const providerApiModelId = row?.provider_api_model_id;
        const providerId = row?.provider_id;
        if (typeof providerApiModelId !== "string" || typeof providerId !== "string") continue;
        const cap = latestCapabilityByProviderModel.get(providerApiModelId);
        const inputModalities = parseModalities(row?.input_modalities);
        const outputModalities = parseModalities(row?.output_modalities);
        const inferredSupport = supportsEndpointViaModalities({
            endpoint: args.endpoint,
            inputModalities,
            outputModalities,
        });
        if (!cap && !inferredSupport) continue;
        const providerModelSlug =
            row?.provider_model_slug === null || row?.provider_model_slug === undefined
                ? null
                : String(row.provider_model_slug);
        const providerKey = `${providerId}::${providerModelSlug ?? ""}`;
        const alreadySupported = existingSupportByKey.get(providerKey) ?? false;
        if (alreadySupported) continue;
        const residency = getProviderResidencyMetadata({
            providerId,
            providerModelSlug,
        });
        testingProviders.push({
            accessScope: "internal",
            providerId,
            apiModelId: row.model_slug,
            pricingKey: getProviderPricingKey(providerId, row.model_slug, providerModelSlug),
            providerStatus: "active",
            providerRoutingStatus: "active",
            modelRoutingStatus: normalizeRoutingStatus(row?.routing_status),
            capabilityStatus: cap?.status ?? "active",
            residencyMode: residency.residencyMode,
            executionRegions: residency.executionRegions,
            dataRegions: residency.dataRegions,
            zeroDataRetention: residency.zeroDataRetention,
            availabilityPolicy: parseRouteAvailabilityPolicy(row?.metadata?.availability),
            supportsEndpoint: true,
            baseWeight: 1,
            byokMeta: byokByProvider.get(providerId) ?? [],
            providerModelSlug,
            inputModalities: setToArrayOrNull(inputModalities),
            outputModalities: setToArrayOrNull(outputModalities),
            quantizationScheme:
				typeof row?.metadata?.quantization_scheme === "string"
					? row.metadata.quantization_scheme
					: null,
            capabilityParams: cap?.params ?? {},
            maxInputTokens:
                cap?.maxInputTokens !== null && Number.isFinite(cap?.maxInputTokens)
                    ? cap.maxInputTokens
                    : null,
            maxOutputTokens:
                cap?.maxOutputTokens !== null && Number.isFinite(cap?.maxOutputTokens)
                    ? cap.maxOutputTokens
                    : null,
        });
    }

    return testingProviders;
}

async function fetchFreeRouterProviderPool(args: {
    endpoint: string;
}): Promise<Pick<GatewayContextData, "providers" | "pricing">> {
    const supabase = getSupabaseAdmin();
    const nowMs = Date.now();
    const { data: rows, error } = await supabase
        .from("v2_model_provider_routes")
        .select(
            "provider_api_model_id:provider_model_id,provider_id:provider_slug,provider_model_slug,api_model_id:model_slug,model_id:model_slug,is_active_gateway:routing_enabled,routing_status:status,effective_from,effective_to,input_modalities,output_modalities,metadata"
        )
        .eq("routing_enabled", true)
        .in("status", ["active", "degraded"])
        .like("model_slug", "%:free");
    if (error || !rows?.length) return { providers: [], pricing: {} };

    const inWindowRows = (rows as FreeRouterProviderModelRow[])
        .filter((row) => typeof row.provider_api_model_id === "string" && row.provider_api_model_id.length > 0)
        .filter((row) => typeof row.provider_id === "string" && row.provider_id.length > 0)
        .filter((row) => typeof (row.api_model_id ?? row.model_id) === "string")
        .filter((row) => isWithinEffectiveWindow(row.effective_from, row.effective_to, nowMs));
    if (!inWindowRows.length) return { providers: [], pricing: {} };

    const modelIds = Array.from(
        new Set(
            inWindowRows
                .map((row) => row.api_model_id ?? row.model_id ?? null)
                .filter((modelId): modelId is string => typeof modelId === "string" && modelId.length > 0)
        )
    );
    if (!modelIds.length) return { providers: [], pricing: {} };

    const { data: modelRows, error: modelError } = await supabase
        .from("v2_models")
        .select("model_id:model_slug,hidden,status,deprecation_date:deprecated_at,retirement_date:retired_at")
        .in("model_slug", modelIds);
    if (modelError) return { providers: [], pricing: {} };

    const activeModelIds = new Set(
        (modelRows ?? [])
            .filter((row: any) => row?.hidden !== true)
            .filter((row: any) => normalizeRoutingStatus(row?.status) === "active")
            .map((row: any) => row?.model_id)
            .filter((modelId: unknown): modelId is string => typeof modelId === "string" && modelId.length > 0)
    );
    if (!activeModelIds.size) return { providers: [], pricing: {} };

    const providerModelIds = Array.from(
        new Set(
            inWindowRows
                .map((row) => row.provider_api_model_id)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
    );
    const capabilityId = getContextCapabilityCandidates(args.endpoint, FREE_ROUTER_MODEL_ID)[0] ?? args.endpoint;
    const { data: capabilityRows, error: capabilityError } = await supabase
        .from("v2_effective_route_capabilities")
        .select("provider_api_model_id:provider_model_id,params,max_input_tokens,max_output_tokens,status,updated_at,created_at")
        .eq("capability_id", capabilityId)
        .in("status", [...ROUTABLE_CAPABILITY_STATUSES])
        .in("provider_model_id", providerModelIds);
    if (capabilityError) return { providers: [], pricing: {} };

    const capabilityByProviderModel = new Map<string, any>();
    for (const row of capabilityRows ?? []) {
        const providerApiModelId = row?.provider_api_model_id;
        if (typeof providerApiModelId !== "string" || !providerApiModelId.length) continue;
        capabilityByProviderModel.set(providerApiModelId, row);
    }

    const providerIds = Array.from(
        new Set(
            inWindowRows
                .map((row) => row.provider_id)
                .filter((providerId): providerId is string => typeof providerId === "string" && providerId.length > 0)
        )
    );
    const { data: providerRows, error: providerError } = await supabase
        .from("v2_providers")
        .select("api_provider_id:provider_slug,status,routing_status:routing_enabled")
        .in("provider_slug", providerIds);
    if (providerError) return { providers: [], pricing: {} };

    const providerStatusById = new Map<string, { status: ProviderRolloutStatus; routingStatus: RoutingStatus }>();
    for (const row of providerRows ?? []) {
        const providerId = row?.api_provider_id;
        if (typeof providerId !== "string" || !providerId.length) continue;
        providerStatusById.set(providerId, {
            status: normalizeProviderStatus(row?.status),
            routingStatus: row?.routing_status === true ? "active" : "disabled",
        });
    }

    const providers: GatewayProviderSnapshot[] = [];
    const pricing: Record<string, any> = {};
    for (const row of inWindowRows) {
        const providerApiModelId = row.provider_api_model_id;
        const providerId = row.provider_id;
        const apiModelId = row.api_model_id ?? row.model_id ?? null;
        if (!providerApiModelId || !providerId || !apiModelId || !activeModelIds.has(apiModelId)) continue;

        const capability = capabilityByProviderModel.get(providerApiModelId);
        if (!capability) continue;

        const providerModelSlug =
            row.provider_model_slug === null || row.provider_model_slug === undefined
                ? null
                : String(row.provider_model_slug);
        // The router must never incur cost: pool only routes whose card bills
        // nothing. A `:free` slug is not proof. A route whose free window has
        // expired, or whose card also carries paid rules, is left out rather
        // than letting it block (or bill) every phaseo/free request.
        const card = await loadPriceCard(providerId, apiModelId, args.endpoint, providerModelSlug);
        if (!isFreePriceCard(card)) continue;

        const providerStatus = providerStatusById.get(providerId);
        const residency = getProviderResidencyMetadata({
            providerId,
            providerModelSlug,
        });
		const pricingKey = getProviderPricingKey(providerId, apiModelId, providerModelSlug);
        pricing[pricingKey] = card;
        providers.push({
            providerId,
            providerStatus: providerStatus?.status ?? "not_ready",
            providerRoutingStatus: providerStatus?.routingStatus ?? "disabled",
            modelRoutingStatus: normalizeRoutingStatus(row.routing_status),
            capabilityStatus: normalizeCapabilityStatus(capability.status),
            residencyMode: residency.residencyMode,
            executionRegions: residency.executionRegions,
            dataRegions: residency.dataRegions,
            zeroDataRetention: residency.zeroDataRetention,
            availabilityPolicy: parseRouteAvailabilityPolicy(row.metadata?.availability),
            supportsEndpoint: true,
            baseWeight: 1,
            byokMeta: [],
            providerModelSlug,
            quantizationScheme:
				typeof row.metadata?.quantization_scheme === "string"
					? row.metadata.quantization_scheme
					: null,
            apiModelId,
            pricingKey,
            capabilityParams: (capability.params && typeof capability.params === "object" ? capability.params : {}) as Record<string, any>,
            maxInputTokens:
                capability.max_input_tokens === null || capability.max_input_tokens === undefined
                    ? null
                    : Number(capability.max_input_tokens),
            maxOutputTokens:
                capability.max_output_tokens === null || capability.max_output_tokens === undefined
                    ? null
                    : Number(capability.max_output_tokens),
        });
    }

    return { providers, pricing };
}

export async function fetchGatewayContext(args: {
    workspaceId: string;
    model: string;
    endpoint: string;
    apiKeyId: string;
    includeTestingMode?: boolean;
    internalOnly?: boolean;
    disableCache?: boolean;
    onCreditCacheWrite?: (write: Promise<void>) => void;
}): Promise<GatewayContextData> {
	const fetchStartedAt = performance.now();
	await assertPresetAccess(args);
	const presetAccessMs = round3(performance.now() - fetchStartedAt);

    const supabase = getSupabaseAdmin();
    const cache = getCache();
    async function persistCredit(value: CreditContextSnapshot, ttl: number): Promise<void> {
        const write = cache.put(gatewayCreditCacheKey(args.workspaceId), JSON.stringify(value), { expirationTtl: ttl }).catch(() => undefined);
        if (args.onCreditCacheWrite) {
            args.onCreditCacheWrite(write);
            dispatchBackground(write);
        } else await write;
    }
    const telemetry: ContextFetchTelemetry = {
        cacheStatus: args.disableCache ? "bypass" : "miss",
        totalMs: 0,
        keyVersionMs: null,
        cacheReadMs: null,
        creditRefreshMs: null,
        rpcMs: null,
        enrichMs: null,
        cacheWriteMs: null,
        fallbackRemap: false,
        presetAccessMs,
        privateModelMs: null,
    };
    const privateStartedAt = performance.now();
    // Both paths must use the same invalidation token, including a failed (null) read.
    const versionLookup = args.disableCache ? undefined : getWorkspacePolicyVersionToken(args.workspaceId).then(token => {
        telemetry.workspaceVersionMs = round3(performance.now() - privateStartedAt);
        return token;
    });
    const privateModelLoad = loadWorkspacePrivateModel({ ...args, versionLookup }).then(
        value => ({ ok: true as const, value }),
        error => ({ ok: false as const, error }),
    ).then(result => {
        telemetry.privateModelMs = round3(performance.now() - privateStartedAt);
        return result;
    });
    async function finishContext(value: GatewayContextData): Promise<GatewayContextData> {
        const privateResult = await privateModelLoad;
        if (privateResult.ok === false) throw privateResult.error;
        const privateModel = privateResult.value;
        const startedAt = performance.now();
		if (privateModel && !args.internalOnly) {
			value = {
				...value,
				resolvedModel: args.model,
				providers: privateModel.attached
					? [privateModel.provider, ...(value.providers ?? [])]
					: [privateModel.provider],
				pricing: {
					...(value.pricing ?? {}),
					[privateModel.pricingKey]: privateModel.pricing,
				},
			};
		}

        const hydrated = await hydrateByokKeys(value, args.workspaceId, args.model, args.apiKeyId);
        return {
            ...hydrated,
            contextTelemetry: {
                ...telemetry,
                presetAccessMs,
                privateModelMs: telemetry.privateModelMs,
                byokHydrationMs: round3(performance.now() - startedAt),
                totalMs: round3(performance.now() - fetchStartedAt),
            },
        };
    }
    try {
    // Check if model is a preset
    const isPreset = args.model.startsWith("@");
    const useContextBundle = !isPreset && !args.includeTestingMode && !isFreeRouterModel(args.model) &&
        ["responses", "chat.completions", "messages", "text.generate"].includes(args.endpoint) && contextBundleEnabled();
    let shouldUseCache = !args.disableCache;
    let versionToken = "v0";
    if (shouldUseCache) {
        const keyVersionStartedAt = performance.now();
        // Key version and workspace version invalidate independently; both are
        // isolate-cached for a few seconds and read in parallel.
        const [keyVersion, workspaceVersion] = await Promise.all([
            keyVersionToken("id", args.apiKeyId, {
                useL1Cache: true,
                l1TtlMs: CONTEXT_KEY_VERSION_L1_TTL_MS,
            }).then(token => {
                telemetry.apiKeyVersionMs = round3(performance.now() - keyVersionStartedAt);
                return token;
            }),
            versionLookup,
        ]);
        telemetry.keyVersionMs = round3(performance.now() - keyVersionStartedAt);
        if (keyVersion && workspaceVersion) {
            versionToken = `${keyVersion}.w${workspaceVersion.replace(/^v/, "")}`;
        } else {
            // A counter could not be read, so any cached entry may predate a change.
            telemetry.missReason = "version_unavailable";
            shouldUseCache = false;
        }
    }
    const testingModeCacheSegment = args.internalOnly ? "internal" : args.includeTestingMode ? "testing" : "default";
    const dynamicCacheKey = `${DYNAMIC_CACHE_PREFIX}:${testingModeCacheSegment}:${args.workspaceId}:${args.apiKeyId}:${versionToken}`;
    const creditCacheKey = gatewayCreditCacheKey(args.workspaceId);
    const staticCacheKey = isPreset
        ? `${PRESET_CACHE_PREFIX}:${testingModeCacheSegment}:${args.workspaceId}:${args.apiKeyId}:${versionToken}:${args.model}:${args.endpoint}`
        : `${STATIC_CACHE_PREFIX}:${testingModeCacheSegment}:${args.workspaceId}:${versionToken}:${args.endpoint}:${args.model}`;
    const compositionCacheKey = `${CONTEXT_CACHE_PREFIX}:compose:${testingModeCacheSegment}:${args.workspaceId}:${args.apiKeyId}:${versionToken}:${args.endpoint}:${args.model}`;
    // The model-independent part of the bundle RPC (BYOK metadata, settings, billing mode), so a
    // model this key has not used yet needs only the shared public catalogue, not the RPC. Keyed
    // like the dynamic entry: any key or workspace version bump replaces it, and like every
    // other context entry it is neither read nor written when a version cannot be read.
    const workspaceBundleCacheKey = `${WORKSPACE_BUNDLE_CACHE_PREFIX}:${testingModeCacheSegment}:${args.workspaceId}:${args.apiKeyId}:${versionToken}`;
    // Set when the workspace and key data are cached but this model's routes and prices are not.
    let modelMiss: { dynamic: DynamicContextEntry; credit: CreditContextSnapshot; workspace: WorkspaceBundle } | null = null;

    // Try split cache first (parallel read of dynamic and static segments).
    if (shouldUseCache) {
        const cacheReadStartedAt = performance.now();
        try {
            const { dynamicParsed, staticParsed, creditCachedRaw } = await readContextSegments(
                args.workspaceId, dynamicCacheKey, staticCacheKey, creditCacheKey,
            );
            if (!dynamicParsed || !staticParsed) {
                telemetry.missReason = !dynamicParsed && !staticParsed ? "both" : !dynamicParsed ? "key" : "model";
            }
            const workspaceBundle = dynamicParsed && !staticParsed && useContextBundle && !args.internalOnly
                ? await readWorkspaceBundle(workspaceBundleCacheKey, args.workspaceId)
                : null;
            telemetry.cacheReadMs = round3(performance.now() - cacheReadStartedAt);
            if (dynamicParsed && (staticParsed || workspaceBundle)) {
                let cacheStatus: ContextFetchTelemetry["cacheStatus"] = staticParsed ? "hit" : "model_miss";
                let creditContext: CreditContextSnapshot | null = null;
                const creditParsed = parseContextEntry(creditCachedRaw);
                creditContext = isCreditContextLike(creditParsed) ? creditParsed : null;
                if (!creditContext) {
                    const creditRefreshStartedAt = performance.now();
                    creditContext = await fetchFreshCreditContext({
                        workspaceId: args.workspaceId,
                        endpoint: args.endpoint,
                        teamEnrichment: dynamicParsed.teamEnrichment ?? null,
                    });
                    telemetry.creditRefreshMs = round3(
                        performance.now() - creditRefreshStartedAt,
                    );
                    if (staticParsed) cacheStatus = "credit_refresh";
                    const creditOnlyContext = mergeCachedContext({
                        dynamic: dynamicParsed,
                        static: staticParsed ?? { workspaceId: args.workspaceId, providers: [], pricing: {} },
                        credit: creditContext,
                        endpoint: args.endpoint,
                    });
                    const creditTtl = clampTtl(
                        computeCreditSnapshotTtlForContext(creditOnlyContext),
                    );
                    const creditWriteStartedAt = performance.now();
                    await persistCredit(creditContext, creditTtl);
                    telemetry.cacheWriteMs = round3(performance.now() - creditWriteStartedAt);
                }
                creditContext = applyCreditMinimum(creditContext, args.endpoint);
                telemetry.cacheStatus = cacheStatus;
                if (staticParsed) {
                    const merged = mergeCachedContext({
                        dynamic: dynamicParsed,
                        static: staticParsed,
                        credit: creditContext,
                        endpoint: args.endpoint,
                    });
                    return finishContext({
                        ...merged,
                        contextTelemetry: {
                            ...telemetry,
                            cacheStatus,
                            totalMs: round3(performance.now() - fetchStartedAt),
                        },
                    });
                }
                modelMiss = { dynamic: dynamicParsed, credit: creditContext, workspace: workspaceBundle! };
            }
        } catch (error) {
            if (error instanceof DatabaseUnavailable) throw error;
            telemetry.missReason = "cache_error";
            telemetry.cacheReadMs = round3(performance.now() - cacheReadStartedAt);
            // ignore cache read failures
        }
    }

    // Deferred persistence belongs to this request's billing barrier. Do not
    // share another request's loader/I/O when that barrier is in use.
    const inflightKey = shouldUseCache && !args.onCreditCacheWrite ? compositionCacheKey : null;
    if (inflightKey) {
		const inflight = contextInflight.get(inflightKey);
		if (inflight) {
			// The load may belong to another request; never wait on it unboundedly.
			const shared = await awaitShared(inflight, CONTEXT_SHARED_WAIT_MS);
			if (shared.settled) return finishContext(cloneGatewayContextData(shared.value));
        }
    }

    const dbLoader = (async (): Promise<GatewayContextData> => {
        async function fetchParsedContext(model: string, endpointCapability: string): Promise<GatewayContextData> {
            const rpcArgs = {
                workspace_id: args.workspaceId,
                model,
                endpoint: endpointCapability,
                api_key_id: args.apiKeyId,
            };

            const response = await supabase.rpc(
                "gateway_fetch_request_context_with_reservations",
                rpcArgs,
            );
            checkDatabaseResponse(response);
            const { data, error } = response;
            if (error) throw new Error(`gateway_context_rpc_error:${error.message ?? "unknown"}`);
            const payload = Array.isArray(data) ? (data.length ? data[0] : null) : data;
            if (!payload) throw new Error("gateway_context_rpc_empty");

            try {
                return contextSchema.parse(payload);
            } catch (e) {
                console.error("[context.ts] Zod parsing error:", e);
                throw e;
            }
        }

        let rpcTotalMs = 0;
        const fetchParsedContextMeasured = async (model: string, endpointCapability: string) => {
            const rpcStartedAt = performance.now();
            const value = await fetchParsedContext(model, endpointCapability);
            rpcTotalMs += performance.now() - rpcStartedAt;
            return value;
        };

        const contextCapabilityCandidates = getContextCapabilityCandidates(
            args.endpoint,
            args.model,
        );
        const textContextCapabilities = getTextContextCapabilitiesToLoad(
            contextCapabilityCandidates,
        );
        let contextCapability = contextCapabilityCandidates[0] ?? args.endpoint;
        let parsed: GatewayContextData;

        let contextBundle: ContextBundle | null = null;
        if (textContextCapabilities) {
            if (useContextBundle) {
                contextBundle = await loadTextContextBundle({ ...args, workspace: modelMiss?.workspace ?? null });
                rpcTotalMs += contextBundle.rpcMs;
                telemetry.catalogReadMs = round3(contextBundle.catalogReadMs);
                telemetry.catalogCacheStatus = contextBundle.cacheStatus;
            }
            const variants = contextBundle
                ? contextBundle.variants.map(variant => ({ candidateCapability: variant.endpoint, parsed: contextSchema.parse(variant.payload) }))
                : await Promise.all(
                textContextCapabilities.map(async (candidateCapability) => ({
                    candidateCapability,
                    parsed: await fetchParsedContextMeasured(
                        args.model,
                        candidateCapability,
                    ),
                })),
            );
            const nonEmptyVariants = variants.filter(
                (variant) => (variant.parsed.providers ?? []).length > 0,
            );
            const preferredVariant =
                nonEmptyVariants[0] ?? variants[0] ?? null;
            if (!preferredVariant) {
                throw new Error("gateway_context_rpc_empty");
            }
            contextCapability = preferredVariant.candidateCapability;
            parsed =
                nonEmptyVariants.length > 1
                    ? mergeGatewayContextVariants(
                        preferredVariant.parsed,
                        nonEmptyVariants
                            .filter((variant) => variant !== preferredVariant)
                            .map((variant) => variant.parsed),
                    )
                    : preferredVariant.parsed;
        } else {
            contextCapability = contextCapabilityCandidates[0] ?? args.endpoint;
            parsed = await fetchParsedContextMeasured(args.model, contextCapability);

            if ((parsed.providers ?? []).length === 0 && contextCapabilityCandidates.length > 1) {
                for (const candidateCapability of contextCapabilityCandidates.slice(1)) {
                    const fallbackParsed = await fetchParsedContextMeasured(args.model, candidateCapability);
                    if ((fallbackParsed.providers ?? []).length > 0) {
                        parsed = fallbackParsed;
                        contextCapability = candidateCapability;
                        break;
                    }
                }
            }
        }
        // Catalogue snapshots are served stale-while-revalidate, so only the next
        // scheduled boundary (not the snapshot's soft expiry) invalidates them.
        if (contextBundle?.catalog.boundaryAt != null) parsed.publicCatalogExpiresAt = contextBundle.catalog.boundaryAt;

        // Fallback path for provider-scoped model slugs (e.g. mistral/mistral-medium-2508):
        // if RPC returned no providers and did not resolve the model, remap via provider_model_slug.
        const noProviders = (parsed.providers ?? []).length === 0;
        const unresolved = (parsed.resolvedModel ?? args.model) === args.model;
        if (noProviders && unresolved && !isFreeRouterModel(args.model)) {
            const remappedModel = await resolveProviderScopedModelToApiModel({
                model: args.model,
                endpoint: contextCapability,
            });
            if (remappedModel && remappedModel !== args.model) {
                telemetry.fallbackRemap = true;
                parsed = await fetchParsedContextMeasured(remappedModel, contextCapability);
            }
        }
        if (noProviders && isFreeRouterModel(args.model)) {
            const freeRouterPool = await fetchFreeRouterProviderPool({
                endpoint: contextCapability,
            });
            if ((freeRouterPool.providers ?? []).length > 0) {
                parsed = {
                    ...parsed,
                    resolvedModel: FREE_ROUTER_MODEL_ID,
                    providers: freeRouterPool.providers ?? [],
                    pricing: {
                        ...(parsed.pricing ?? {}),
                        ...(freeRouterPool.pricing ?? {}),
                    },
                };
            }
        }


        parsed = applyNebiusRegionalModelAllowlist({
            parsed,
            requestedModel: args.model,
        });
        parsed = applyExplicitProviderModelRouting({
            parsed,
            requestedModel: args.model,
        });

        const resolvedModelForPricing = parsed.resolvedModel ?? args.model;
        if ((parsed.providers ?? []).length > 0 && !isFreeRouterModel(args.model)) {
            const pricingByProvider: Record<string, any> = {
                ...(parsed.pricing ?? {}),
            };
            const pricingCapabilityCandidates = Array.from(
                new Set<string>([
                    ...getContextCapabilityCandidates(
                        args.endpoint,
                        resolvedModelForPricing,
                    ),
                    ...getContextCapabilityCandidates(
                        contextCapability,
                        resolvedModelForPricing,
                    ),
                ]),
            );
            const missingProviders = Array.from(
                new Set(
                    (parsed.providers ?? [])
                        .map((provider) => provider.providerId)
                        .filter((providerId) => {
                            if (!providerId) return false;
                            if (!pricingByProvider[providerId]) return true;
                            return contextCapability !== args.endpoint;
                        })
                )
            );

            if (missingProviders.length > 0) {
                await Promise.all(
                    missingProviders.map(async (providerId) => {
                        for (const capabilityCandidate of pricingCapabilityCandidates) {
                            const card = await loadPriceCard(
                                providerId,
                                resolvedModelForPricing,
                                capabilityCandidate,
                                null,
                                args.internalOnly === true,
                            );
                            if (card) {
                                pricingByProvider[providerId] = card;
                                break;
                            }
                        }
                    })
                );
                parsed.pricing = pricingByProvider;
            }
        }

        telemetry.rpcMs = round3(rpcTotalMs);
        const enrichStartedAt = performance.now();
        if (!isFreeRouterModel(args.model)) {
            parsed = await backfillProviderModalities({
                parsed,
                requestedModel: args.model,
            });
        }

        if (args.includeTestingMode) {
            try {
                const testingProviders = await fetchTestingProviderSnapshots({
                    workspaceId: args.workspaceId,
                    model: parsed.resolvedModel ?? args.model,
                    requestedModel: args.model,
                    endpoint: args.endpoint,
                    existingProviders: args.internalOnly ? [] : parsed.providers ?? [],
                });
                if (args.internalOnly) {
                    parsed.providers = testingProviders;
                } else if (testingProviders.length) {
                    parsed.providers = [...(parsed.providers ?? []), ...testingProviders];
                }
            } catch {
                if (args.internalOnly) parsed.providers = [];
                // Keep public provider list if testing-mode enrichment fails.
            }
        }

        // Testing-mode enrichment appends providers after initial pricing hydration.
        // Re-run pricing lookup so newly added providers are not dropped as pricing_missing.
        if ((parsed.providers ?? []).length > 0 && !isFreeRouterModel(args.model)) {
            const pricingByProvider: Record<string, any> = {
                ...(parsed.pricing ?? {}),
            };
            const resolvedModelForPricing = parsed.resolvedModel ?? args.model;
            const pricingCapabilityCandidates = Array.from(
                new Set<string>([
                    ...getContextCapabilityCandidates(
                        args.endpoint,
                        resolvedModelForPricing,
                    ),
                    ...getContextCapabilityCandidates(
                        contextCapability,
                        resolvedModelForPricing,
                    ),
                ]),
            );
            const missingProviders = Array.from(
                new Set(
                    (parsed.providers ?? [])
                        .map((provider) => provider.providerId)
                        .filter((providerId) => providerId && !pricingByProvider[providerId])
                )
            );
            if (missingProviders.length > 0) {
                await Promise.all(
                    missingProviders.map(async (providerId) => {
                        for (const capabilityCandidate of pricingCapabilityCandidates) {
                            const card = await loadPriceCard(
                                providerId,
                                resolvedModelForPricing,
                                capabilityCandidate,
                                null,
                                args.internalOnly === true,
                            );
                            if (card) {
                                pricingByProvider[providerId] = card;
                                break;
                            }
                        }
                    })
                );
                parsed.pricing = pricingByProvider;
            }
        }

        parsed = applyNebiusRegionalModelAllowlist({
            parsed,
            requestedModel: args.model,
        });
        parsed = applyExplicitProviderModelRouting({
            parsed,
            requestedModel: args.model,
        });

        // Enrich with team settings + provider rollout statuses.
        parsed.teamSettings = {
            routingMode: null,
            byokFallbackEnabled: false,
            betaChannelEnabled: false,
            alphaChannelEnabled: false,
            cacheAwareRoutingEnabled: null,
            ioLoggingEnabled: false,
            ioLoggingIncludeProviderPayloads: false,
            dataContributionEnabled: false,
            dataContributionPolicyVersion: null,
            dataContributionSampleRateBps: 10000,
            dataContributionClassifierSampleRateBps: 1000,
            dataContributionDiscountBps: 100,
            defaultPlugins: null,
            billingMode: "wallet",
        };

        try {
            const providerIds = Array.from(
                new Set(
                    (parsed.providers ?? [])
                        .map((provider) => provider.providerId)
                        .filter((id): id is string => Boolean(id))
                )
            );

            const providerStatusQuery = contextBundle
                ? Promise.resolve({ data: contextBundle.catalog.providerRows, error: null })
                : providerIds.length
                ? supabase
                    .from("v2_providers")
                    .select("provider_slug,status,routing_enabled,routable,credential_mode,provider_family_slug,offer_scope,offer_label,residency_mode,default_execution_regions,default_data_regions,zero_data_retention,trusted_execution,prompt_training_policy,data_policy_tier,data_policy_confidence,data_policy_contract_mode,data_policy_variant,stream_cancellation_support,stream_cancellation_stops_provider_billing,stream_cancellation_usage_recovery,stream_cancellation_evidence_kind,stream_cancellation_source_url,metadata")
                    .in("provider_slug", providerIds)
                : Promise.resolve({ data: [], error: null } as any);
			const routeCredentialModeQuery = contextBundle
                ? Promise.resolve({ data: contextBundle.catalog.routeModes, error: null })
                : providerIds.length
				? supabase.from("v2_model_provider_routes").select("provider_slug,credential_mode")
					.in("provider_slug", providerIds).eq("model_slug", parsed.resolvedModel ?? args.model)
					.eq("routing_enabled", true).in("status", ["active", "degraded"])
				: Promise.resolve({ data: [], error: null } as any);

            const settingsQuery = (async () => {
                if (contextBundle) return { data: contextBundle.settings, error: null };
                const columns = "routing_mode,byok_fallback_enabled,beta_channel_enabled,alpha_channel_enabled,io_logging_enabled,io_logging_include_provider_payloads,data_contribution_enabled,data_contribution_policy_version,data_contribution_sample_rate_bps,data_contribution_classifier_sample_rate_bps,data_contribution_discount_bps,response_healing_enabled,response_healing_locked,response_healing_mode";
                const withCacheAwareRouting = await supabase
                    .from("workspace_settings")
                    .select(`${columns},cache_aware_routing_enabled`)
                    .eq("workspace_id", args.workspaceId)
                    .maybeSingle();
                if (!withCacheAwareRouting.error) return withCacheAwareRouting;

                const code = String(withCacheAwareRouting.error.code ?? "").trim();
                const message = String(withCacheAwareRouting.error.message ?? "").toLowerCase();
                const isMissingCacheAwareRouting =
                    (code === "PGRST204" || code === "42703") &&
                    message.includes("cache_aware_routing_enabled");
                if (!isMissingCacheAwareRouting) return withCacheAwareRouting;

                return supabase
                    .from("workspace_settings")
                    .select(columns)
                    .eq("workspace_id", args.workspaceId)
                    .maybeSingle();
            })();

            const [settingsResult, providerStatusResult, routeCredentialModeResult, teamResult] = await Promise.all([
                settingsQuery,
                providerStatusQuery,
				routeCredentialModeQuery,
                contextBundle ? Promise.resolve({ data: { billing_mode: contextBundle.billingMode }, error: null }) : supabase
                    .from("workspaces")
                    .select("billing_mode")
                    .eq("id", args.workspaceId)
                    .maybeSingle(),
            ]);

            if (settingsResult?.error) {
                throw new Error(`workspace_settings_enrichment_failed:${settingsResult.error.message ?? "unknown"}`);
            }
            if (!settingsResult?.data) {
                throw new Error("workspace_settings_enrichment_missing");
            }
            if (providerStatusResult?.error) {
                throw new Error(`provider_status_enrichment_failed:${providerStatusResult.error.message ?? "unknown"}`);
            }
			if (routeCredentialModeResult?.error) {
				throw new Error(`route_credential_mode_enrichment_failed:${routeCredentialModeResult.error.message ?? "unknown"}`);
			}
            if (teamResult?.error || !teamResult?.data) {
                throw new Error(`workspace_billing_enrichment_failed:${teamResult?.error?.message ?? "missing"}`);
            }

            const rawBillingMode = String(teamResult.data.billing_mode ?? "").trim().toLowerCase();
            if (rawBillingMode !== "wallet" && rawBillingMode !== "invoice") {
                throw new Error("workspace_billing_mode_invalid");
            }
            const cacheAwareRoutingEnabled = (
                settingsResult.data as Record<string, unknown>
            ).cache_aware_routing_enabled;
            const dataContributionFeatureEnabled =
                settingsResult.data.data_contribution_enabled === true &&
                await isDataContributionAccessEnabled({ workspaceId: args.workspaceId });
            const responseHealingEnabled =
                settingsResult.data.response_healing_enabled === true;
            const responseHealingLocked =
                settingsResult.data.response_healing_locked === true;
            const responseHealingMode =
                settingsResult.data.response_healing_mode === "strict"
                    ? "strict"
                    : "safe";
            parsed.teamSettings = {
                routingMode: settingsResult.data.routing_mode ?? null,
                byokFallbackEnabled: settingsResult.data.byok_fallback_enabled === true,
                betaChannelEnabled: settingsResult.data.beta_channel_enabled === true,
                alphaChannelEnabled: settingsResult.data.alpha_channel_enabled === true,
                cacheAwareRoutingEnabled:
                    typeof cacheAwareRoutingEnabled === "boolean"
                        ? cacheAwareRoutingEnabled
                        : null,
                ioLoggingEnabled: settingsResult.data.io_logging_enabled === true,
                ioLoggingIncludeProviderPayloads:
                    settingsResult.data.io_logging_include_provider_payloads === true,
                dataContributionEnabled:
                    dataContributionFeatureEnabled,
                dataContributionPolicyVersion:
                    settingsResult.data.data_contribution_policy_version ?? null,
                dataContributionSampleRateBps:
                    Number(settingsResult.data.data_contribution_sample_rate_bps ?? 10000),
                dataContributionClassifierSampleRateBps:
                    Number(settingsResult.data.data_contribution_classifier_sample_rate_bps ?? 1000),
                dataContributionDiscountBps:
                    Number(settingsResult.data.data_contribution_discount_bps ?? 100),
                defaultPlugins:
                    responseHealingEnabled || responseHealingLocked
                        ? [{
                            id: "response-healing",
                            enabled: responseHealingEnabled,
                            config: { mode: responseHealingMode },
                            ...(responseHealingLocked ? { preventOverrides: true } : {}),
                        }]
                        : null,
                billingMode: rawBillingMode,
            };

            const rolloutStatusByProvider = new Map<string, ProviderRolloutStatus>();
			const credentialModeByProvider = new Map<string, GatewayProviderSnapshot["credentialMode"]>();
            const routingStatusByProvider = new Map<string, RoutingStatus>();
            const providerFamilyByProvider = new Map<string, string | null>();
            const offerScopeByProvider = new Map<string, GatewayProviderSnapshot["offerScope"]>();
            const offerLabelByProvider = new Map<string, string | null>();
			const dataPolicyVariantByProvider = new Map<string, GatewayProviderSnapshot["dataPolicyVariant"]>();
			const residencyModeByProvider = new Map<string, GatewayProviderSnapshot["residencyMode"]>();
			const executionRegionsByProvider = new Map<string, string[] | null>();
			const dataRegionsByProvider = new Map<string, string[] | null>();
			const zeroDataRetentionByProvider = new Map<string, GatewayProviderSnapshot["zeroDataRetention"]>();
			const trustedExecutionByProvider = new Map<string, boolean>();
            const promptTrainingPolicyByProvider = new Map<string, GatewayProviderSnapshot["promptTrainingPolicy"]>();
            const dataPolicyTierByProvider = new Map<string, GatewayProviderSnapshot["dataPolicyTier"]>();
            const dataPolicyConfidenceByProvider = new Map<string, GatewayProviderSnapshot["dataPolicyConfidence"]>();
            const dataPolicyContractModeByProvider = new Map<string, GatewayProviderSnapshot["dataPolicyContractMode"]>();
            const streamCancellationSupportByProvider = new Map<string, GatewayProviderSnapshot["streamCancellationSupport"]>();
            const streamCancellationStopsBillingByProvider = new Map<string, boolean | null>();
            const streamCancellationUsageRecoveryByProvider = new Map<string, GatewayProviderSnapshot["streamCancellationUsageRecovery"]>();
            const streamCancellationEvidenceKindByProvider = new Map<string, GatewayProviderSnapshot["streamCancellationEvidenceKind"]>();
            const streamCancellationSourceUrlByProvider = new Map<string, string | null>();
            const availabilityPolicyByProvider = new Map<string, GatewayProviderSnapshot["availabilityPolicy"]>();
			const normalizeRegions = (value: unknown): string[] | null =>
				Array.isArray(value)
					? value.map(String).map((region) => region.trim().toLowerCase()).filter(Boolean)
					: null;
            if (!providerStatusResult?.error) {
                for (const row of providerStatusResult.data ?? []) {
                    const providerId = typeof row?.provider_slug === "string"
                        ? row.provider_slug
                        : null;
                    if (!providerId) continue;
                    rolloutStatusByProvider.set(
                        providerId,
                        normalizeProviderStatus(row.status),
                    );
					credentialModeByProvider.set(providerId, row.credential_mode === "byok_only" ? "byok_only" : "managed_and_byok");
                    routingStatusByProvider.set(
                        providerId,
                        row.routing_enabled === true ? "active" : "disabled",
                    );
                    providerFamilyByProvider.set(
                        providerId,
                        typeof row.provider_family_slug === "string" && row.provider_family_slug.trim().length > 0
                            ? row.provider_family_slug
                            : null,
                    );
                    offerScopeByProvider.set(
                        providerId,
                        row.offer_scope === "global" || row.offer_scope === "regional" || row.offer_scope === "specialized"
                            ? row.offer_scope
                            : null,
                    );
                    offerLabelByProvider.set(
                        providerId,
                        typeof row.offer_label === "string" && row.offer_label.trim().length > 0
                            ? row.offer_label
                            : null,
                    );
					dataPolicyVariantByProvider.set(
						providerId,
						row.data_policy_variant === "zdr" ? "zdr" : "standard",
					);
					residencyModeByProvider.set(
						providerId,
						row.residency_mode === "provider_managed" ||
						row.residency_mode === "customer_selectable" ||
						row.residency_mode === "account_selected"
							? row.residency_mode
							: "unknown",
					);
					executionRegionsByProvider.set(
						providerId,
						normalizeRegions(row.default_execution_regions),
					);
					dataRegionsByProvider.set(
						providerId,
						normalizeRegions(row.default_data_regions),
					);
					zeroDataRetentionByProvider.set(
						providerId,
						row.zero_data_retention === true,
					);
					// Snapshots cached before the column existed lack it: not trusted.
					trustedExecutionByProvider.set(providerId, row.trusted_execution === true);
                    promptTrainingPolicyByProvider.set(
                        providerId,
                        normalizePromptTrainingPolicy(row.prompt_training_policy),
                    );
                    dataPolicyTierByProvider.set(
                        providerId,
                        normalizeDataPolicyTier(row.data_policy_tier),
                    );
                    dataPolicyConfidenceByProvider.set(
                        providerId,
                        normalizeDataPolicyConfidence(row.data_policy_confidence),
                    );
                    dataPolicyContractModeByProvider.set(
                        providerId,
                        normalizeDataPolicyContractMode(row.data_policy_contract_mode),
                    );
                    streamCancellationSupportByProvider.set(
                        providerId,
                        row.stream_cancellation_support === "supported" || row.stream_cancellation_support === "unsupported"
                            ? row.stream_cancellation_support
                            : "unknown",
                    );
                    streamCancellationStopsBillingByProvider.set(
                        providerId,
                        typeof row.stream_cancellation_stops_provider_billing === "boolean"
                            ? row.stream_cancellation_stops_provider_billing
                            : null,
                    );
                    streamCancellationUsageRecoveryByProvider.set(
                        providerId,
                        row.stream_cancellation_usage_recovery === "authoritative" ? "authoritative" : "unknown",
                    );
                    streamCancellationEvidenceKindByProvider.set(
                        providerId,
                        row.stream_cancellation_evidence_kind === "provider" || row.stream_cancellation_evidence_kind === "aggregator"
                            ? row.stream_cancellation_evidence_kind
                            : "none",
                    );
                    streamCancellationSourceUrlByProvider.set(
                        providerId,
                        typeof row.stream_cancellation_source_url === "string" && row.stream_cancellation_source_url.trim()
                            ? row.stream_cancellation_source_url
                            : null,
                    );
                    availabilityPolicyByProvider.set(
                        providerId,
                        parseRouteAvailabilityPolicy(row?.metadata?.availability),
                    );
                }
            }
			for (const row of routeCredentialModeResult?.data ?? []) {
				if (row?.credential_mode === "byok_only" && typeof row?.provider_slug === "string") {
					credentialModeByProvider.set(row.provider_slug, "byok_only");
				}
			}

            parsed.providers = (parsed.providers ?? []).map((provider) => {
                const residency = getProviderResidencyMetadata({
                    providerId: provider.providerId,
                    providerModelSlug: provider.providerModelSlug,
                });
                // A Bedrock inference profile fixes where this route runs, so it
                // outranks the provider-wide regions stored in the catalogue.
                const routeResidency = getRouteResidencyOverride({
                    providerId: provider.providerId,
                    providerModelSlug: provider.providerModelSlug,
                });
                return {
                    ...provider,
					credentialMode: credentialModeByProvider.get(provider.providerId) ?? provider.credentialMode ?? "managed_and_byok",
                    providerFamilyId:
                        providerFamilyByProvider.get(provider.providerId) ??
                        provider.providerFamilyId ??
                        null,
                    offerScope:
                        offerScopeByProvider.get(provider.providerId) ??
                        provider.offerScope ??
                        null,
                    offerLabel:
                        offerLabelByProvider.get(provider.providerId) ??
                        provider.offerLabel ??
                        null,
					dataPolicyVariant:
						dataPolicyVariantByProvider.get(provider.providerId) ??
						provider.dataPolicyVariant ??
						"standard",
                    providerStatus:
                        rolloutStatusByProvider.get(provider.providerId) ??
                        (provider.providerStatus == null
                            ? "not_ready"
                            : normalizeProviderStatus(provider.providerStatus)),
                    externalRoutingOverride:
                        provider.externalRoutingOverride ??
                        false,
                    providerRoutingStatus:
                        routingStatusByProvider.get(provider.providerId) ??
                        (provider.providerRoutingStatus == null
                            ? "disabled"
                            : normalizeRoutingStatus(provider.providerRoutingStatus)),
                    modelRoutingStatus:
                        provider.modelRoutingStatus == null
                            ? "disabled"
                            : normalizeRoutingStatus(provider.modelRoutingStatus),
                    capabilityStatus:
                        provider.capabilityStatus == null
                            ? "disabled"
                            : normalizeCapabilityStatus(provider.capabilityStatus),
                    residencyMode:
						routeResidency?.residencyMode ??
						residencyModeByProvider.get(provider.providerId) ??
						provider.residencyMode ??
						residency.residencyMode,
                    executionRegions:
						routeResidency?.executionRegions ??
						executionRegionsByProvider.get(provider.providerId) ??
						provider.executionRegions ??
						residency.executionRegions,
					dataRegions:
						routeResidency?.dataRegions ??
						dataRegionsByProvider.get(provider.providerId) ??
						provider.dataRegions ??
						residency.dataRegions,
                    zeroDataRetention:
						zeroDataRetentionByProvider.get(provider.providerId) ??
						provider.zeroDataRetention ??
						residency.zeroDataRetention,
					trustedExecution:
						trustedExecutionByProvider.get(provider.providerId) ??
						provider.trustedExecution ??
						false,
                    promptTrainingPolicy:
                        promptTrainingPolicyByProvider.get(provider.providerId) ??
                        provider.promptTrainingPolicy ??
                        "unknown",
                    dataPolicyTier:
                        dataPolicyTierByProvider.get(provider.providerId) ??
                        provider.dataPolicyTier ??
                        "unknown",
                    dataPolicyConfidence:
                        dataPolicyConfidenceByProvider.get(provider.providerId) ??
                        provider.dataPolicyConfidence ??
                        "unknown",
                    dataPolicyContractMode:
                        dataPolicyContractModeByProvider.get(provider.providerId) ??
                        provider.dataPolicyContractMode ??
                        "none",
                    streamCancellationSupport:
                        streamCancellationSupportByProvider.get(provider.providerId) ??
                        provider.streamCancellationSupport ??
                        "unknown",
                    streamCancellationStopsProviderBilling:
                        streamCancellationStopsBillingByProvider.get(provider.providerId) ??
                        provider.streamCancellationStopsProviderBilling ??
                        null,
                    streamCancellationUsageRecovery:
                        streamCancellationUsageRecoveryByProvider.get(provider.providerId) ??
                        provider.streamCancellationUsageRecovery ??
                        "unknown",
                    streamCancellationEvidenceKind:
                        streamCancellationEvidenceKindByProvider.get(provider.providerId) ??
                        provider.streamCancellationEvidenceKind ??
                        "none",
                    streamCancellationSourceUrl:
                        streamCancellationSourceUrlByProvider.get(provider.providerId) ??
                        provider.streamCancellationSourceUrl ??
                        null,
                    availabilityPolicy:
                        provider.availabilityPolicy ??
                        availabilityPolicyByProvider.get(provider.providerId) ??
                        null,
                };
            });
        } catch (error) {
            console.error("[context] security enrichment failed", {
                workspaceId: args.workspaceId,
                model: args.model,
                endpoint: args.endpoint,
                error: error instanceof Error ? error.message : String(error),
            });
            throw error;
        }
        parsed.testingMode = Boolean(args.includeTestingMode);
        telemetry.enrichMs = round3(performance.now() - enrichStartedAt);

        parsed.endpoint = args.endpoint as any;
		const creditSnapshot = applyCreditMinimum({
			workspaceId: parsed.workspaceId,
			credit: parsed.credit,
			teamEnrichment: parsed.teamEnrichment,
		}, args.endpoint);
		parsed.credit = creditSnapshot.credit;
		parsed.teamEnrichment = creditSnapshot.teamEnrichment;

        // Model miss: the account fields above are placeholders. Keep only this model's routes
        // and prices, and take everything else from the cached copies, exactly as a cache hit does.
        if (modelMiss) {
            const staticPart = splitContextForCache(parsed).static;
            if (shouldUseCache) {
                const cacheWriteStartedAt = performance.now();
                const asOf = Date.now();
                const pricingAwareStaticTtl = computeStaticTtl(parsed, asOf);
                // Never let the routes outlive the workspace data (BYOK metadata) they were built from.
                const workspaceRemainingS = Math.floor(WORKSPACE_BUNDLE_TTL_S - (asOf - modelMiss.workspace.at) / 1000);
                if (pricingAwareStaticTtl !== null && workspaceRemainingS >= 60) {
                    dispatchBackground(persistContext(staticCacheKey, staticPart,
                        clampTtl(Math.min(pricingAwareStaticTtl, workspaceRemainingS)), asOf).catch(() => undefined));
                }
                telemetry.cacheWriteMs = round3(performance.now() - cacheWriteStartedAt);
            }
            const merged = mergeCachedContext({
                dynamic: modelMiss.dynamic,
                static: staticPart,
                credit: modelMiss.credit,
                endpoint: args.endpoint,
            });
            telemetry.cacheStatus = "model_miss";
            telemetry.totalMs = round3(performance.now() - fetchStartedAt);
            return { ...merged, contextTelemetry: telemetry };
        }

        // Compute adaptive TTLs and write split cache entries.
        if (shouldUseCache) {
            const cacheWriteStartedAt = performance.now();
            try {
                const split = splitContextForCache(parsed);
                const dynamicTtl = clampDynamicTtl(computeAdaptiveTtlForDynamic(parsed));
                const asOf = Date.now();
                const pricingAwareStaticTtl = computeStaticTtl(parsed, asOf);
                const staticTtl = pricingAwareStaticTtl === null
                    ? null
                    : clampTtl(isPreset ? Math.min(PRESET_TTL, pricingAwareStaticTtl) : pricingAwareStaticTtl);
                const creditTtl = clampTtl(computeCreditSnapshotTtlForContext(parsed));
                await persistCredit(split.credit, creditTtl);
                const backgroundCacheWrites: Promise<void>[] = [
                    ...(hasConfiguredKeyLimits(parsed.keyLimit)
                        ? []
                        : [persistContext(dynamicCacheKey, split.dynamic, dynamicTtl, asOf)]),
                ];
                if (staticTtl !== null) {
                    backgroundCacheWrites.push(
                        persistContext(staticCacheKey, split.static, staticTtl, asOf),
                    );
                }
                // Only alongside a dynamic entry: a capped key never uses the model-miss path.
                if (contextBundle && !contextBundle.workspaceFromCache && !args.internalOnly && !hasConfiguredKeyLimits(parsed.keyLimit)) {
                    const raw = JSON.stringify(contextBundle.workspace);
                    // Only versioned, uncapped workspaces. Keep the original age check on read.
                    rememberWorkspaceBundle(workspaceBundleCacheKey, raw, contextBundle.workspace);
                    backgroundCacheWrites.push(cache.put(workspaceBundleCacheKey, raw, { expirationTtl: WORKSPACE_BUNDLE_TTL_S }));
                }
                if (backgroundCacheWrites.length > 0) {
                    dispatchBackground(
                        Promise.all(backgroundCacheWrites)
                            .then(() => undefined)
                            .catch(() => undefined),
                    );
                }
            } catch {
                // ignore cache write failures
            } finally {
                telemetry.cacheWriteMs = round3(performance.now() - cacheWriteStartedAt);
            }
        }

        telemetry.totalMs = round3(performance.now() - fetchStartedAt);
        parsed.contextTelemetry = telemetry;
        return parsed;
    })();

    if (inflightKey) {
        trackContextInflight({
            cacheKey: inflightKey,
            promise: dbLoader,
            contextInflight,
            maxEntries: CONTEXT_INFLIGHT_MAX_ENTRIES,
        });
    }

    try {
		return await finishContext(await dbLoader);
    } finally {
        if (inflightKey && contextInflight.get(inflightKey) === dbLoader) {
            contextInflight.delete(inflightKey);
        }
    }
    } finally {
        // Keep request runtime alive until the parallel private lookup settles,
        // including when the public context or access check failed.
        await privateModelLoad;
    }
}
