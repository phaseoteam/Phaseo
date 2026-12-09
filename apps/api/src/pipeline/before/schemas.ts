// Purpose: Pipeline module for the gateway request lifecycle.
// Why: Keeps stage-specific logic isolated and testable.
// How: Exposes helpers used by before/execute/after orchestration.

import * as z from "zod";
import type { PriceCard } from "../pricing";
import type { PriceRule, PricingDimensionKey, PricingTimestampBasis, PricingTimeWindow } from "../pricing/types";
import { canonicalPricingPlan } from "../pricing/service-tiers";
import type {
    GateCheck,
    ByokKeyMeta,
    GatewayProviderSnapshot,
    GatewayContextData,
    PresetConfig,
    PresetData,
    TeamEnrichment,
    KeyEnrichment,
} from "./types";
import { normalizeGatewayPlugins } from "@/plugins/normalize";

const bucketSchema = z
    .object({
        window_start: z.string().nullable().optional(),
        requests_used: z.coerce.number().optional().default(0),
        requests_limit: z.coerce.number().optional().default(0),
        cost_used_nanos: z.coerce.number().optional().default(0),
        cost_limit_nanos: z.coerce.number().optional().default(0),
    })
    .transform((bucket) => ({
        windowStart: bucket.window_start ?? null,
        requestsUsed: bucket.requests_used ?? 0,
        requestsLimit: bucket.requests_limit ?? 0,
        costUsedNanos: bucket.cost_used_nanos ?? 0,
        costLimitNanos: bucket.cost_limit_nanos ?? 0,
    }));

const workspaceBudgetStatusSchema = z.object({
    id: z.string(),
    interval: z.enum(["daily", "weekly", "monthly", "lifetime"]),
    limit_nanos: z.coerce.number(),
    usage_nanos: z.coerce.number(),
    remaining_nanos: z.coerce.number(),
    projected_usage_nanos: z.coerce.number(),
    exceeded: z.boolean(),
    window_start: z.string().nullable().optional(),
    reset_at: z.string().nullable().optional(),
}).transform((budget) => ({
    id: budget.id,
    interval: budget.interval,
    limitNanos: budget.limit_nanos,
    usageNanos: budget.usage_nanos,
    remainingNanos: budget.remaining_nanos,
    projectedUsageNanos: budget.projected_usage_nanos,
    exceeded: budget.exceeded,
    windowStart: budget.window_start ?? null,
    resetAt: budget.reset_at ?? null,
}));

const departmentBudgetStatusSchema = z.object({
    id: z.string(),
    department_id: z.string(),
    department_name: z.string().nullable().optional(),
    interval: z.enum(["daily", "weekly", "monthly"]),
    limit_nanos: z.coerce.number(),
    usage_nanos: z.coerce.number(),
    exceeded: z.boolean(),
    window_start: z.string().nullable().optional(),
    reset_at: z.string().nullable().optional(),
}).transform((budget) => ({
    id: budget.id,
    departmentId: budget.department_id,
    departmentName: budget.department_name ?? null,
    interval: budget.interval,
    limitNanos: budget.limit_nanos,
    usageNanos: budget.usage_nanos,
    exceeded: budget.exceeded,
    windowStart: budget.window_start ?? null,
    resetAt: budget.reset_at ?? null,
}));

const gateCheckSchema = z
    .union([
        z.boolean(),
        z.object({
            ok: z.boolean(),
            reason: z.string().nullable().optional(),
            reset_at: z.string().nullable().optional(),
            now: z.string().nullable().optional(),
            balance_nanos: z.coerce.number().nullable().optional(),
            limit_window: z.enum(["daily", "weekly", "monthly", "lifetime"]).nullable().optional(),
            limit_metric: z.enum(["requests", "cost", "soft_blocked"]).nullable().optional(),
            current_value: z.coerce.number().nullable().optional(),
            limit_value: z.coerce.number().nullable().optional(),
            department_id: z.string().nullable().optional(),
            department_name: z.string().nullable().optional(),
            buckets: z
                .object({
                    daily: bucketSchema.optional(),
                    weekly: bucketSchema.optional(),
                    monthly: bucketSchema.optional(),
                })
                .nullable()
                .optional(),
            budgets: z.array(workspaceBudgetStatusSchema).nullable().optional(),
            // Entries are read one by one so a malformed one never fails the whole context.
            department_budgets: z.array(z.unknown()).nullable().optional(),
        }),
    ])
    .transform<GateCheck>((value) => {
        if (typeof value === "boolean") {
            return { ok: value, reason: null, resetAt: null };
        }
        return {
            ok: value.ok,
            reason: value.reason ?? null,
            resetAt: value.reset_at ?? null,
            now: value.now ?? null,
            balanceNanos: value.balance_nanos ?? null,
            limitWindow: value.limit_window ?? null,
            limitMetric: value.limit_metric ?? null,
            currentValue: value.current_value ?? null,
            limitValue: value.limit_value ?? null,
            ...(value.department_id ? { departmentId: value.department_id, departmentName: value.department_name ?? null } : {}),
            buckets: value.buckets ?? null,
            budgets: value.budgets ?? null,
            ...(value.department_budgets?.length
                ? {
                    departmentBudgets: value.department_budgets.flatMap((budget) => {
                        const parsed = departmentBudgetStatusSchema.safeParse(budget);
                        return parsed.success ? [parsed.data] : [];
                    }),
                }
                : {}),
        };
    });

const utcMinuteTimeSchema = z
    .string()
    .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm");

const priceRuleSchema = z
    .object({
        pricing_plan: z.string(),
        meter: z.string(),
        unit: z.string(),
        unit_size: z.coerce.number(),
        price_per_unit: z.union([z.string(), z.number()]).transform((value) => String(value)),
        currency: z.string().default("USD"),
        match: z.array(z.any()).optional().default([]),
        priority: z.coerce.number().optional().default(100),
        included_quantity: z.coerce.number().nonnegative().optional().default(0),
        billing_timestamp_basis: z
            .enum(["request_start", "provider_accept", "completion", "unknown"])
            .optional()
            .default("request_start"),
        time_windows: z.array(z.object({
            label: z.string(),
            timezone: z.literal("UTC"),
            days_of_week: z.array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]))
                .min(1)
                .max(7)
                .optional(),
            start_time: utcMinuteTimeSchema,
            end_time: utcMinuteTimeSchema,
            price_per_unit: z.union([z.string(), z.number()]).nullable().optional()
                .transform((value) => value == null ? value : String(value)),
            priority: z.coerce.number().nullable().optional(),
        })).optional().default([]),
        id: z.string().optional(),
    })
    .transform<PriceRule>((rule) => ({
        // The RPC returns the stored service tier slug; `fast` SKUs are priced as `priority`.
        pricing_plan: canonicalPricingPlan(rule.pricing_plan),
        meter: rule.meter as PricingDimensionKey,
        unit: rule.unit,
        unit_size: rule.unit_size,
        price_per_unit: rule.price_per_unit,
        currency: rule.currency,
        match: rule.match,
        priority: rule.priority,
        included_quantity: rule.included_quantity,
        billing_timestamp_basis: rule.billing_timestamp_basis as PricingTimestampBasis,
        time_windows: rule.time_windows.map((window) => ({
            ...window,
            price_per_unit:
                window.price_per_unit === undefined || window.price_per_unit === null
                    ? window.price_per_unit
                    : String(window.price_per_unit),
        } as PricingTimeWindow)),
        id: rule.id,
    }));

const priceCardSchema = z
    .object({
        provider: z.string(),
        model: z.string(),
        endpoint: z.string(),
        effective_from: z.string().nullable(),
        effective_to: z.string().nullable().optional(),
        currency: z.string().default("USD"),
        version: z.string().nullable(),
        rules: z.array(priceRuleSchema),
    })
    .transform<PriceCard>((card) => ({
        provider: card.provider,
        model: card.model,
        endpoint: card.endpoint,
        effective_from: card.effective_from,
        effective_to: card.effective_to ?? null,
        currency: card.currency as PriceCard["currency"],
        version: card.version,
        rules: card.rules,
    }));

const byokMetaSchema = z
    .object({
        id: z.string(),
        provider_id: z.string().nullable().optional(),
        fingerprint_sha256: z.string(),
        key_version: z.union([z.string(), z.number()]).nullable().optional(),
        always_use: z.boolean().optional().default(false),
		routing_mode: z.enum(["priority", "fallback"]).optional(),
		sort_order: z.coerce.number().int().optional().default(0),
        key: z.string().optional().nullable(),
        api_key: z.string().optional().nullable(),
        raw_key: z.string().optional().nullable(),
    })
    .transform<ByokKeyMeta>((meta) => ({
        id: meta.id,
        providerId: meta.provider_id ?? null,
        fingerprintSha256: meta.fingerprint_sha256,
        keyVersion:
            meta.key_version === undefined || meta.key_version === null
                ? null
                : String(meta.key_version),
        alwaysUse: Boolean(meta.always_use),
		routingMode: meta.routing_mode ?? (meta.always_use ? "priority" : "fallback"),
		sortOrder: meta.sort_order,
        key: meta.key ?? meta.api_key ?? meta.raw_key ?? null,
    }));

function toModalityList(value: unknown): string[] | null {
    if (Array.isArray(value)) {
        const normalized = value
            .map((entry) => String(entry ?? "").trim().toLowerCase())
            .filter(Boolean);
        return normalized.length ? normalized : null;
    }
    if (typeof value === "string") {
        const normalized = value
            .split(",")
            .map((entry) => entry.trim().toLowerCase())
            .filter(Boolean);
        return normalized.length ? normalized : null;
    }
    return null;
}

const capabilityParamDescriptorSchema = z
    .object({
        param_id: z.string().trim().min(1),
    })
    .passthrough();

const capabilityParamsSchema = z
    .union([
        z.record(z.string(), z.any()),
        z.array(
            z.union([
                z.string().trim().min(1),
                capabilityParamDescriptorSchema,
                // The context RPC appends `{data_policy}` (or `{}` once nulls
                // are stripped) to list-shaped params; it is not a parameter.
                z.object({ data_policy: z.any().optional() }).strict(),
            ]),
        ),
    ])
    .transform<Record<string, any>>((value) => {
        if (!Array.isArray(value)) return value;

        const params: Record<string, any> = {};
        for (const entry of value) {
            if (typeof entry === "string") {
                params[entry] = {};
                continue;
            }
            if (!("param_id" in entry)) {
                if (entry.data_policy !== undefined) params.data_policy = entry.data_policy;
                continue;
            }
            const { param_id: paramId, ...config } = entry;
            params[paramId] = config;
        }
        return params;
    });

const providerSchema = z
    .object({
        provider_id: z.string(),
        provider_family_id: z.string().nullable().optional(),
        offer_scope: z.enum(["global", "regional", "specialized"]).nullable().optional(),
        offer_label: z.string().nullable().optional(),
		data_policy_variant: z.enum(["standard", "zdr"]).nullable().optional(),
        api_model_id: z.string().nullable().optional(),
        pricing_key: z.string().nullable().optional(),
        provider_status: z.string().nullable().optional(),
        provider_routing_status: z.string().nullable().optional(),
        external_routing_override: z.boolean().optional().default(false),
        model_status: z.string().nullable().optional(),
        capability_status: z.string().nullable().optional(),
        residency_mode: z
            .enum(["unknown", "provider_managed", "customer_selectable", "account_selected"])
            .nullable()
            .optional(),
        execution_regions: z.array(z.string()).nullable().optional(),
        data_regions: z.array(z.string()).nullable().optional(),
        zero_data_retention: z
            .union([
                z.boolean(),
                z.enum(["unknown", "unsupported", "optional", "default"]),
            ])
            .nullable()
            .optional(),
        prompt_training_policy: z
            .enum(["unknown", "no_train", "may_train", "opt_out_available", "enterprise_no_train"])
            .nullable()
            .optional(),
        data_policy_tier: z
            .enum(["unknown", "private", "safety", "logs", "trains"])
            .nullable()
            .optional(),
        data_policy_confidence: z
            .enum(["unknown", "confirmed", "maybe"])
            .nullable()
            .optional(),
        data_policy_contract_mode: z
            .enum(["none", "customer_agreement", "enterprise_agreement"])
            .nullable()
            .optional(),
        stream_cancellation_support: z.enum(["supported", "unsupported", "unknown"]).nullable().optional(),
        stream_cancellation_stops_provider_billing: z.boolean().nullable().optional(),
        stream_cancellation_usage_recovery: z.enum(["authoritative", "unknown"]).nullable().optional(),
        stream_cancellation_evidence_kind: z.enum(["provider", "aggregator", "none"]).nullable().optional(),
        stream_cancellation_source_url: z.string().nullable().optional(),
        availability: z.preprocess(
            value => typeof value === "string" ? null : value,
            z.object({
                mode: z.enum(["allowlist", "blocklist"]),
                countries: z.array(z.string().regex(/^[A-Z]{2}$/)),
                country_source: z.literal("request_origin").default("request_origin"),
                unknown_country: z.enum(["allow", "deny"]).default("deny"),
                blocked_subdivisions: z.array(z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/)).default([]),
                unknown_subdivision: z.enum(["allow", "deny"]).default("allow"),
                reason: z.string().nullable().optional(),
                source_url: z.string().url().nullable().optional(),
                effective_from: z.string().nullable().optional(),
                effective_to: z.string().nullable().optional(),
            }).nullable().optional(),
        ),
        provider_model_slug: z.string().nullable().optional(),
        quantization_scheme: z.string().nullable().optional(),
        input_modalities: z.union([z.array(z.string()), z.string()]).nullable().optional(),
        output_modalities: z.union([z.array(z.string()), z.string()]).nullable().optional(),
        supports_endpoint: z.boolean().optional().default(true),
        base_weight: z.coerce.number().optional().default(1),
        byok_meta: z.array(byokMetaSchema).optional().default([]),
        capability_params: capabilityParamsSchema.optional().default({}),
        max_input_tokens: z.coerce.number().nullable().optional(),
        max_output_tokens: z.coerce.number().nullable().optional(),
    })
    .transform<GatewayProviderSnapshot>((provider) => ({
        providerId: provider.provider_id,
        providerFamilyId: provider.provider_family_id ?? null,
        offerScope: provider.offer_scope ?? null,
        offerLabel: provider.offer_label ?? null,
		dataPolicyVariant: provider.data_policy_variant ?? "standard",
        apiModelId: provider.api_model_id ?? null,
        pricingKey: provider.pricing_key ?? null,
        providerStatus: (provider.provider_status ?? null) as GatewayProviderSnapshot["providerStatus"],
        providerRoutingStatus: (provider.provider_routing_status ?? null) as GatewayProviderSnapshot["providerRoutingStatus"],
        externalRoutingOverride: provider.external_routing_override === true,
        modelRoutingStatus: (provider.model_status ?? null) as GatewayProviderSnapshot["modelRoutingStatus"],
        capabilityStatus: (provider.capability_status ?? null) as GatewayProviderSnapshot["capabilityStatus"],
        residencyMode: (provider.residency_mode ?? null) as GatewayProviderSnapshot["residencyMode"],
        executionRegions: provider.execution_regions ?? null,
        dataRegions: provider.data_regions ?? null,
        zeroDataRetention:
            provider.zero_data_retention == null
                ? null
                : provider.zero_data_retention === true || provider.zero_data_retention === "default",
        promptTrainingPolicy:
            (provider.prompt_training_policy ?? null) as GatewayProviderSnapshot["promptTrainingPolicy"],
        dataPolicyTier:
            (provider.data_policy_tier ?? null) as GatewayProviderSnapshot["dataPolicyTier"],
        dataPolicyConfidence:
            (provider.data_policy_confidence ?? null) as GatewayProviderSnapshot["dataPolicyConfidence"],
        dataPolicyContractMode:
            (provider.data_policy_contract_mode ?? null) as GatewayProviderSnapshot["dataPolicyContractMode"],
        streamCancellationSupport:
            (provider.stream_cancellation_support ?? "unknown") as GatewayProviderSnapshot["streamCancellationSupport"],
        streamCancellationStopsProviderBilling:
            provider.stream_cancellation_stops_provider_billing ?? null,
        streamCancellationUsageRecovery:
            (provider.stream_cancellation_usage_recovery ?? "unknown") as GatewayProviderSnapshot["streamCancellationUsageRecovery"],
        streamCancellationEvidenceKind:
            (provider.stream_cancellation_evidence_kind ?? "none") as GatewayProviderSnapshot["streamCancellationEvidenceKind"],
        streamCancellationSourceUrl: provider.stream_cancellation_source_url ?? null,
        availabilityPolicy: provider.availability ? {
            mode: provider.availability.mode,
            countries: provider.availability.countries,
            countrySource: provider.availability.country_source,
            unknownCountry: provider.availability.unknown_country,
            blockedSubdivisions: provider.availability.blocked_subdivisions,
            unknownSubdivision: provider.availability.unknown_subdivision,
            reason: provider.availability.reason ?? null,
            sourceUrl: provider.availability.source_url ?? null,
            effectiveFrom: provider.availability.effective_from ?? null,
            effectiveTo: provider.availability.effective_to ?? null,
        } : null,
        providerModelSlug: provider.provider_model_slug ?? null,
        quantizationScheme: provider.quantization_scheme ?? null,
        supportsEndpoint: provider.supports_endpoint ?? true,
        baseWeight: Number.isFinite(provider.base_weight) ? provider.base_weight : 1,
        byokMeta: provider.byok_meta,
        inputModalities: toModalityList(provider.input_modalities),
        outputModalities: toModalityList(provider.output_modalities),
        capabilityParams: provider.capability_params ?? {},
        maxInputTokens: provider.max_input_tokens ?? null,
        maxOutputTokens: provider.max_output_tokens ?? null,
    }));

const presetConfigSchema = z
    .object({
        systemPrompt: z.string().nullable().optional(),
        system_prompt: z.string().nullable().optional(),
        allowedModels: z.array(z.string()).nullable().optional(),
        models: z.array(z.string()).nullable().optional(),
        defaultModel: z.string().nullable().optional(),
        default_model: z.string().nullable().optional(),
        model: z.string().nullable().optional(),
        allowedProviders: z.array(z.string()).nullable().optional(),
        only_providers: z.array(z.string()).nullable().optional(),
        deniedProviders: z.array(z.string()).nullable().optional(),
        ignore_providers: z.array(z.string()).nullable().optional(),
        provider: z.object({
            order: z.array(z.string()).nullable().optional(),
            only: z.array(z.string()).nullable().optional(),
            ignore: z.array(z.string()).nullable().optional(),
            required_execution_region: z.string().nullable().optional(),
            requiredExecutionRegion: z.string().nullable().optional(),
            required_data_region: z.string().nullable().optional(),
            requiredDataRegion: z.string().nullable().optional(),
            require_zero_data_retention: z.boolean().nullable().optional(),
            requireZeroDataRetention: z.boolean().nullable().optional(),
            require_trusted_execution: z.boolean().nullable().optional(),
            requireTrustedExecution: z.boolean().nullable().optional(),
            max_price: z.object({
                prompt: z.union([z.number(), z.string()]).nullable().optional(),
                completion: z.union([z.number(), z.string()]).nullable().optional(),
                image: z.union([z.number(), z.string()]).nullable().optional(),
                audio: z.union([z.number(), z.string()]).nullable().optional(),
                request: z.union([z.number(), z.string()]).nullable().optional(),
            }).nullable().optional(),
            maxPrice: z.object({
                prompt: z.union([z.number(), z.string()]).nullable().optional(),
                completion: z.union([z.number(), z.string()]).nullable().optional(),
                image: z.union([z.number(), z.string()]).nullable().optional(),
                audio: z.union([z.number(), z.string()]).nullable().optional(),
                request: z.union([z.number(), z.string()]).nullable().optional(),
            }).nullable().optional(),
            preferred_min_throughput: z.union([z.number(), z.record(z.string(), z.number())]).nullable().optional(),
            preferredMinThroughput: z.union([z.number(), z.record(z.string(), z.number())]).nullable().optional(),
            preferred_max_latency: z.union([z.number(), z.record(z.string(), z.number())]).nullable().optional(),
            preferredMaxLatency: z.union([z.number(), z.record(z.string(), z.number())]).nullable().optional(),
        }).nullable().optional(),
        defaultParams: z.record(z.string(), z.any()).nullable().optional(),
        parameters: z.record(z.string(), z.any()).nullable().optional(),
        providerPreferences: z.record(z.string(), z.number()).nullable().optional(),
        provider_preferences: z.record(z.string(), z.number()).nullable().optional(),
        routingMode: z.enum(["balanced", "price", "latency", "throughput"]).nullable().optional(),
        routing_mode: z.enum(["balanced", "price", "latency", "throughput"]).nullable().optional(),
        preferred_performance: z.enum(["balanced", "price", "latency", "throughput"]).nullable().optional(),
        plugins: z.array(z.any()).nullable().optional(),
        responseCaching: z
            .object({
                enabled: z.boolean().nullable().optional(),
                ttlSeconds: z.coerce.number().nullable().optional(),
            })
            .nullable()
            .optional(),
        response_caching: z
            .object({
                enabled: z.boolean().nullable().optional(),
                ttl_seconds: z.coerce.number().nullable().optional(),
            })
            .nullable()
            .optional(),
        reasoning: z.record(z.string(), z.any()).nullable().optional(),
        // Validated when rendered (core/prompt-templates), so one bad template
        // fails its own requests with a clear error rather than the context load.
        prompt: z.unknown().nullable().optional(),
    })
    .transform<PresetConfig>((config) => ({
        ...(config.prompt != null ? { prompt: config.prompt } : {}),
        ...(() => {
            const provider = config.provider;
            const maxPrice = provider?.maxPrice ?? provider?.max_price ?? null;
            const normalizedProvider = provider
                ? {
                    order: provider.order ?? null,
                    only: provider.only ?? provider.order ?? null,
                    ignore: provider.ignore ?? null,
                    requiredExecutionRegion:
                        provider.requiredExecutionRegion ??
                        provider.required_execution_region ??
                        null,
                    requiredDataRegion:
                        provider.requiredDataRegion ??
                        provider.required_data_region ??
                        null,
                    requireZeroDataRetention:
                        provider.requireZeroDataRetention ??
                        provider.require_zero_data_retention ??
                        null,
                    // Only when set, so presets without it keep their shape.
                    ...((provider.requireTrustedExecution ?? provider.require_trusted_execution) != null
                        ? { requireTrustedExecution: provider.requireTrustedExecution ?? provider.require_trusted_execution }
                        : {}),
                    maxPrice,
                    preferredMinThroughput:
                        provider.preferredMinThroughput ??
                        provider.preferred_min_throughput ??
                        null,
                    preferredMaxLatency:
                        provider.preferredMaxLatency ??
                        provider.preferred_max_latency ??
                        null,
                }
                : null;
            return { provider: normalizedProvider };
        })(),
        systemPrompt: config.systemPrompt ?? config.system_prompt ?? null,
        allowedModels: config.allowedModels ?? config.models ?? null,
        defaultModel:
            config.defaultModel ??
            config.default_model ??
            config.model ??
            config.models?.[0] ??
            null,
        model: config.model ?? null,
        allowedProviders:
            config.allowedProviders ??
            config.only_providers ??
            config.provider?.only ??
            config.provider?.order ??
            null,
        deniedProviders:
            config.deniedProviders ??
            config.ignore_providers ??
            config.provider?.ignore ??
            null,
        defaultParams:
            config.defaultParams ??
            (
                config.parameters || config.reasoning
                    ? {
                        ...(config.parameters ?? {}),
                        ...(config.reasoning ? { reasoning: config.reasoning } : {}),
                    }
                    : null
            ),
        providerPreferences:
            config.providerPreferences ??
            config.provider_preferences ??
            null,
        routingMode:
            config.routingMode ??
            config.routing_mode ??
            config.preferred_performance ??
            null,
        plugins:
            config.plugins !== undefined
                ? normalizeGatewayPlugins(config.plugins)
                : null,
        responseCaching:
            config.responseCaching
                ? {
                    enabled: config.responseCaching.enabled ?? null,
                    ttlSeconds: config.responseCaching.ttlSeconds ?? null,
                }
                : config.response_caching
                    ? {
                        enabled: config.response_caching.enabled ?? null,
                        ttlSeconds: config.response_caching.ttl_seconds ?? null,
                    }
                    : null,
    }));

const presetDataSchema = z
    .object({
        id: z.string(),
        name: z.string(),
        slug: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
        config: presetConfigSchema,
        visibility: z.enum(["private", "team", "public"]),
        version_id: z.string().nullable().optional(),
        version_label: z.string().nullable().optional(),
        ref: z.string().nullable().optional(),
    })
    .transform<PresetData>((preset) => ({
        id: preset.id,
        name: preset.name,
        slug: preset.slug ?? null,
        description: preset.description ?? null,
        config: preset.config,
        visibility: preset.visibility,
        versionId: preset.version_id ?? null,
        versionLabel: preset.version_label ?? null,
        ref: preset.ref ?? null,
    }));

const teamEnrichmentSchema = z
    .object({
        tier: z.string(),
        created_at: z.string(),
        account_age_days: z.coerce.number(),
        balance_nanos: z.coerce.number(),
        balance_usd: z.coerce.number(),
        balance_is_low: z.boolean(),
        total_requests: z.coerce.number().nullable(),
        total_spend_nanos: z.coerce.number().nullable(),
        total_spend_usd: z.coerce.number().nullable(),
        spend_24h_nanos: z.coerce.number().nullable(),
        spend_24h_usd: z.coerce.number().nullable(),
        spend_7d_nanos: z.coerce.number().nullable(),
        spend_7d_usd: z.coerce.number().nullable(),
        spend_30d_nanos: z.coerce.number().nullable(),
        spend_30d_usd: z.coerce.number().nullable(),
        requests_1h: z.coerce.number().nullable(),
        requests_24h: z.coerce.number().nullable(),
    })
    .transform<TeamEnrichment>((data) => ({
        tier: data.tier,
        created_at: data.created_at,
        account_age_days: data.account_age_days,
        balance_nanos: data.balance_nanos,
        balance_usd: data.balance_usd,
        balance_is_low: data.balance_is_low,
        total_requests: data.total_requests,
        total_spend_nanos: data.total_spend_nanos,
        total_spend_usd: data.total_spend_usd,
        spend_24h_nanos: data.spend_24h_nanos,
        spend_24h_usd: data.spend_24h_usd,
        spend_7d_nanos: data.spend_7d_nanos,
        spend_7d_usd: data.spend_7d_usd,
        spend_30d_nanos: data.spend_30d_nanos,
        spend_30d_usd: data.spend_30d_usd,
        requests_1h: data.requests_1h,
        requests_24h: data.requests_24h,
    }));

const keyEnrichmentSchema = z
    .object({
        name: z.string().nullable(),
        created_at: z.string(),
        key_age_days: z.coerce.number(),
        total_requests: z.coerce.number().nullable(),
        total_spend_nanos: z.coerce.number().nullable(),
        total_spend_usd: z.coerce.number().nullable(),
        requests_today: z.coerce.number().nullable(),
        spend_today_nanos: z.coerce.number().nullable(),
        spend_today_usd: z.coerce.number().nullable(),
        daily_limit_pct: z.coerce.number().nullable(),
    })
    .transform<KeyEnrichment>((data) => ({
        name: data.name,
        created_at: data.created_at,
        key_age_days: data.key_age_days,
        total_requests: data.total_requests,
        total_spend_nanos: data.total_spend_nanos,
        total_spend_usd: data.total_spend_usd,
        requests_today: data.requests_today,
        spend_today_nanos: data.spend_today_nanos,
        spend_today_usd: data.spend_today_usd,
        daily_limit_pct: data.daily_limit_pct,
    }));

const contextSchema = z
    .object({
        workspace_id: z.string(),
        resolved_model: z.string().nullable().optional(),
        preset: presetDataSchema.nullable().optional(),
        key_ok: gateCheckSchema,
        key_limit_ok: gateCheckSchema,
        credit_ok: gateCheckSchema,
        providers: z.array(providerSchema).default([]),
        pricing: z.record(z.string(), priceCardSchema).default({}),
        team_enrichment: teamEnrichmentSchema.nullable().optional(),
        key_enrichment: keyEnrichmentSchema.nullable().optional(),
    })
    .transform<GatewayContextData>((payload) => ({
        workspaceId: payload.workspace_id,
        resolvedModel: payload.resolved_model ?? undefined,
        preset: payload.preset ?? null,
        key: payload.key_ok,
        keyLimit: payload.key_limit_ok,
        credit: payload.credit_ok,
        providers: payload.providers,
        pricing: payload.pricing,
        teamEnrichment: payload.team_enrichment ?? null,
        keyEnrichment: payload.key_enrichment ?? null,
    }));

export {
    gateCheckSchema,
    priceRuleSchema,
    priceCardSchema,
    byokMetaSchema,
    providerSchema,
    presetConfigSchema,
    presetDataSchema,
    teamEnrichmentSchema,
    keyEnrichmentSchema,
    contextSchema,
};
