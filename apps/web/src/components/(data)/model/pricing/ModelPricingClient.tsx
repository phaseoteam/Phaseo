import { formatLatency, formatTps } from "@phaseo/app-kit/format";
import { currentCatalogDataPolicy, resolveRouteContract } from "@/lib/providers/catalogDataPolicy";
import { GroupedInputPrice } from "./GroupedInputPrice";
import { RoutingExplanation, RoutingShareCell, routingShares } from "./ModelRoutingShare";

import React, {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { resolveScopedZdr } from "@/components/(data)/model/pricing/zdr";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchPublicWebApi } from "@/lib/web-api/client";
import { WEB_QUERY_POLICIES } from "@/lib/query/policies";
import { webQueryKeys } from "@/lib/query/queryKeys";
import type { ModelGatewayMetadata } from "@/lib/fetchers/models/getModelGatewayMetadata";
import Link from "@/components/link";
import { useTranslations } from "@/i18n/react";
import { parseAsString, useQueryStates } from "nuqs";
import {
    ArrowDown,
    ArrowDownUp,
    ArrowUp,
    Ban,
    CheckCircle2,
    Clock3,
    ChevronsUpDown,
    CircleDot,
    Database,
    Filter,
    Globe2,
    GraduationCap,
    ListFilter,
    RotateCcw,
    Shield,
    Server,
    ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuPortal,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	HoverCard,
	HoverCardContent,
	HoverCardHeader,
	HoverCardNote,
	HoverCardTrigger,
} from "@/components/ui/hover-card";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import {
	ProviderByokOnlyHoverCard,
	ProviderStatusHoverCard,
	getEarliestEffectiveTo,
} from "./ProviderRowHoverCards";
import {
    Table,
    TableBody,
    TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import {
    Empty,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "@/components/ui/empty";
import { type ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import {
	getProviderRuntimeStats,
	getModelProviderRuntimeStats,
} from "@/lib/fetchers/models/getModelProviderRuntimeStats";
import type {
	PricingRuntimeStats as ProviderRuntimeStats,
	PricingRuntimeStatsMap as ProviderRuntimeStatsMap,
} from "./pricingRuntimeStats";
import type { ProviderRoutingStatusMap } from "@/lib/fetchers/models/getModelProviderRoutingHealth";
import { backgroundWindowHours, isAsynchronousServiceTier } from "@/lib/models/backgroundWindows";
import ProviderCard, {
	getPricingPlanTranslationKey,
	getPricingPlanTranslationValues,
	getProviderTableDiscountBadge,
	UptimeKey,
} from "@/components/(data)/model/pricing/ProviderCard";
import ProviderInfoHoverIcons from "@/components/(data)/model/ProviderInfoHoverIcons";
import { ProviderRouteName } from "./ProviderRouteName";
import { ProviderRouteSeparator } from "./ProviderRouteSeparator";
import { getProviderListingCategory, isExternalListing, isProviderRouteVariant } from "./providerRoutePresentation";
import { Logo } from "@/components/Logo";
import { cn } from "@/lib/utils";
import { normalizeProviderPromptTrainingPolicy } from "@/lib/providers/promptTrainingPolicy";
import { mergeProviderPricingOffers } from "@/lib/providers/providerFamilyGroups";
import { formatProviderOfferDisplayName } from "@/lib/providers/providerOffers";
import {
    getProviderAvailablePlans,
    getProviderModelScopeForPlan,
} from "@/components/(data)/model/pricing/providerPlanRouting";
import { getPricingProviderVariantLabels } from "@/components/(data)/model/pricing/pricingProviderVariants";
import {
	buildProviderSections,
	buildProviderTablePriceColumns,
	buildProviderTablePriceSummary,
	buildProviderTablePriceSummaryForColumn,
	type ProviderTablePriceColumn,
	type ProviderTablePriceDirection,
} from "@/components/(data)/model/pricing/pricingHelpers";
import {
    chooseGatewayStatus,
    type CanonicalGatewayStatus,
    getGatewayStatusSortRank,
    resolveGatewayStatus,
} from "@/components/(data)/model/pricing/providerGatewayStatus";
import ModelPercentileSelect, {
	DEFAULT_MODEL_PERCENTILE,
	type ModelPercentile,
} from "@/components/(data)/models/ModelPercentileSelect";
import { publishProviderView } from "@/components/(data)/model/pricing/providerViewSync";
import { getProviderServiceTierLabel } from "@/components/(data)/model/pricing/providerServiceTierLabel";
import {
	MOBILE_NAME_CELL,
	MOBILE_ROW,
	MOBILE_STAT_CELL,
	MOBILE_TABLE_BLOCK,
	getPriceColumnMobileLabel,
	MOBILE_PERF_ORDER,
	MOBILE_PERF_ROW_START,
	getMobilePriceCellClass,
	getMobilePriceColumnKeys,
} from "@/components/(data)/model/pricing/providerTableMobile";
import {
	clearProviderInspector,
    dispatchProviderInspectorOpen,
    subscribeProviderInspectorSelection,
    type ProviderInspectorSelection,
} from "@/components/(data)/model/pricing/providerInspectorSync";
const SORT_QUERY_KEY = "sort";
const SORT_DIRECTION_QUERY_KEY = "dir";
const PROVIDER_QUERY_KEY = "provider";
const LEGACY_PROVIDER_VIEW_QUERY_KEY = "provider_view";
const RUNTIME_STATS_ERROR_RETRY_COUNT = 2;

export function isTerminalRuntimeStatsRetry(retryCount: number) {
	return retryCount > RUNTIME_STATS_ERROR_RETRY_COUNT;
}

export function resolveRuntimeStatsPercentileAfterError(
	attemptedPercentile: ModelPercentile,
	lastSuccessfulPercentile: ModelPercentile,
	retryCount: number,
) {
	return isTerminalRuntimeStatsRetry(retryCount)
		? lastSuccessfulPercentile
		: attemptedPercentile;
}

type StaticSortOption =
    | "provider"
    | "share"
    | "input"
    | "output"
    | "cache_read"
    | "cache_write"
    | "throughput"
    | "latency"
    | "uptime";
type PriceColumnSortOption = `price:${string}`;
type SortOption = "default" | StaticSortOption | PriceColumnSortOption;
type SortDirection = "asc" | "desc";
type ProviderStatusFilter = "routable" | "preview" | "inactive" | "external";
type PrivacyFilter = "workspace" | "all" | "zdr" | "no_training";
type ProviderOffering = {
	provider: ProviderPricing;
	plan: string;
	isPrimary: boolean;
};
type WorkspacePrivacySettings = {
    isAuthenticated: boolean;
    privacyEnablePaidMayTrain: boolean;
    privacyEnableFreeMayTrain: boolean;
    privacyZdrOnly: boolean;
    providerRestrictionMode: "none" | "allowlist" | "blocklist";
    providerRestrictionProviderIds: string[];
    accountProviderRestrictionMode?: "none" | "allowlist" | "blocklist";
    accountProviderRestrictionProviderIds?: string[];
};
const DEFAULT_SORT_DIRECTIONS: Record<StaticSortOption, SortDirection> = {
    share: "desc",
    provider: "asc",
    input: "asc",
    output: "asc",
    cache_read: "asc",
    cache_write: "asc",
    throughput: "desc",
    latency: "asc",
    uptime: "desc",
};

const EMPTY_RUNTIME_STATS: ProviderRuntimeStatsMap = {};
const EMPTY_ROUTING_HEALTH: ProviderRoutingStatusMap = {};
const PRICING_CLOCK_BOUNDARY_BUFFER_MS = 25;
const ESTIMATED_ROUTING_WEIGHTS = {
    price: 0.32,
    uptime: 0.28,
    latency: 0.20,
    throughput: 0.14,
    observations: 0.06,
} as const;

function getDisplayedProviderUptime(
	stats: ProviderRuntimeStatsMap[string] | undefined
): number | null {
	if (!hasProviderUptimeObservation(stats)) return null;
	return stats?.uptimePct3d ?? null;
}

function usePricingClock(initialPricingTimeMs: number): number {
    const [pricingTimeMs, setPricingTimeMs] = useState(initialPricingTimeMs);

    useEffect(() => {
        let timeoutId: number | null = null;
        const tick = () => {
            const nowMs = Date.now();
            setPricingTimeMs(nowMs);
            timeoutId = window.setTimeout(
                tick,
                60_000 - (nowMs % 60_000) + PRICING_CLOCK_BOUNDARY_BUFFER_MS,
            );
        };
        tick();
        return () => {
            if (timeoutId !== null) window.clearTimeout(timeoutId);
        };
    }, []);

    return pricingTimeMs;
}

const DEFAULT_PROVIDER_STATUS_FILTERS: ProviderStatusFilter[] = [
    "routable",
    "preview",
    "inactive",
];

function toggleProviderStatusFilter(
    current: ProviderStatusFilter[],
    filter: ProviderStatusFilter,
    checked: boolean,
): ProviderStatusFilter[] {
    return checked
        ? [...new Set([...current, filter])]
        : current.filter((value) => value !== filter);
}

const DEFAULT_ROUTING_ERROR_RATE = 0;

// The gateway tries a deranked route only after every other healthy provider; this sinks it in the estimate.
function routingStatusMultiplier(status: CanonicalGatewayStatus): number {
    if (status === "active") return 1;
    if (status === "deranked") return 1e-6;
    return 0;
}

function clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
}

function finitePositive(value: unknown): number | null {
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function hasProviderUptimeObservation(
	stats: ProviderRuntimeStatsMap[string] | undefined
): boolean {
	if (!stats) return false;
	// A provider that only ever failed over has attempt uptime but no served requests.
	if (stats.attemptHealth3d?.uptimePct != null) return true;
	if ((stats.healthRequests3d ?? 0) > 0) return true;
	return stats.uptimeDaily3d.some((entry) => entry.requests > 0);
}

function normalizedMetricScore(args: {
    value: number | null;
    min: number | null;
    max: number | null;
    lowerIsBetter?: boolean;
    missingScore?: number;
}): number {
    if (args.value === null) return args.missingScore ?? 0.5;
    if (args.min === null || args.max === null) return 0.5;
    if (args.max <= args.min) return 1;
    const normalized = clamp01((args.value - args.min) / (args.max - args.min));
    return args.lowerIsBetter ? 1 - normalized : normalized;
}

function getProviderObservationConfidence(
	stats: ProviderRuntimeStatsMap[string] | undefined
): number {
	if (!stats) return 0;

	const requestConfidence = clamp01(Math.log10(Math.max(0, stats.requests3d) + 1) / 2);
	const recentRequestConfidence = stats.requests30m > 0 ? 0.2 : 0;
	const metricConfidence =
		(finitePositive(stats.latencyMs30m) ? 0.25 : 0) +
		(finitePositive(stats.throughput30m) ? 0.25 : 0) +
		(getDisplayedProviderUptime(stats) !== null ? 0.25 : 0) +
		(stats.lastRequestAt ? 0.25 : 0);

	return clamp01(Math.max(requestConfidence, metricConfidence) + recentRequestConfidence);
}

function observedRouteMultiplier(confidence: number): number {
	// Unknown routes stay eligible, but observed routes should sort ahead when
	// pricing is close enough that performance/reliability data matters.
	return 0.55 + 0.45 * clamp01(confidence);
}

function normalizeInverseSquarePriceWeights(
    entries: Array<{ providerId: string; price: number | null }>
): Map<string, number> {
    const finitePrices = entries
        .map((entry) => entry.price)
        .filter((price): price is number => typeof price === "number" && Number.isFinite(price));
    if (!finitePrices.length) {
        return new Map(entries.map((entry) => [entry.providerId, 0.5]));
    }

    const positivePrices = finitePrices.filter((price) => price > 0);
    const freePriceFloor = positivePrices.length ? Math.min(...positivePrices) / 10 : 1;
    const rawWeights = new Map<string, number>();
    for (const entry of entries) {
        if (entry.price === null) {
            rawWeights.set(entry.providerId, 0);
            continue;
        }
        const safePrice = entry.price > 0 ? entry.price : freePriceFloor;
        rawWeights.set(entry.providerId, 1 / Math.pow(safePrice, 2));
    }

    const maxWeight = Math.max(...Array.from(rawWeights.values()), 0);
    if (maxWeight <= 0) {
        return new Map(entries.map((entry) => [entry.providerId, 0.5]));
    }
    return new Map(
        entries.map((entry) => [
            entry.providerId,
            (rawWeights.get(entry.providerId) ?? 0) / maxWeight,
        ])
    );
}

function getPreferredPlan(plans: string[]): string {
    if (plans.includes("standard")) return "standard";
    if (plans.includes("free")) return "free";
    return plans[0] || "standard";
}

function parseSortOption(value: string | null): SortOption {
    if (value?.startsWith("price:")) return value as PriceColumnSortOption;
    if (value === "pricing" || value === "input") return "input";
    if (value === "provider") return "provider";
    if (value === "output") return "output";
    if (value === "cache_read" || value === "cache" || value === "cached") {
        return "cache_read";
    }
	if (value === "cache_write" || value === "cachewrite") return "cache_write";
    if (value === "throughput") return "throughput";
    if (value === "latency") return "latency";
    if (value === "uptime") return "uptime";
    if (value === "share") return "share";
    return "default";
}

function getPriceDirectionForSort(
	sort: SortOption,
): ProviderTablePriceDirection | null {
	if (sort === "input" || sort === "output") return sort;
	if (sort === "cache_read") return "cached";
	if (sort === "cache_write") return "cachewrite";
	return null;
}

export function getPriceColumnForSort(sort: SortOption): ProviderTablePriceColumn | null {
    if (!sort.startsWith("price:")) return null;
    const key = sort.slice("price:".length);
    const [direction, modality, ...unitParts] = key.split(":");
    if (
        !["input", "output", "cached", "cachewrite"].includes(direction ?? "") ||
        !modality ||
        unitParts.length === 0
    ) {
        return null;
    }
    const groupedModalities = modality.includes("+")
        ? modality.split("+") as ProviderTablePriceColumn["modality"][]
        : undefined;
    return {
        key,
        direction: direction as ProviderTablePriceDirection,
        modality: groupedModalities ? "multimodal" : modality as ProviderTablePriceColumn["modality"],
        groupedModalities,
        unitLabel: unitParts.join(":"),
        label: "",
        headerUnitLabel: "",
    };
}

function isSortDirection(value: string | null): value is SortDirection {
    return value === "asc" || value === "desc";
}

function getDefaultSortDirection(sort: SortOption): SortDirection {
    if (sort === "default") return "desc";
    if (sort.startsWith("price:")) return "asc";
    return DEFAULT_SORT_DIRECTIONS[sort as StaticSortOption];
}

function getProviderDefaultPlan(provider: ProviderPricing): string {
    return getPreferredPlan(getProviderAvailablePlans(provider));
}

export function getProviderPromptTrainingPolicy(provider: ProviderPricing, plan = getProviderDefaultPlan(provider)): string {
    const scope = getProviderModelScopeForPlan(provider, plan);
    const fallback = normalizeProviderPromptTrainingPolicy(provider.provider.prompt_training_policy);
    const tierPolicy = currentCatalogDataPolicy(provider.provider.service_tier_data_policies?.[plan]);
    const policies = scope.map((model) => currentCatalogDataPolicy(model.data_policy)?.trainingPolicy
        ?? normalizeProviderPromptTrainingPolicy(model.prompt_training_policy_override ?? fallback));
    if (tierPolicy?.trainingPolicy != null) policies.push(tierPolicy.trainingPolicy);
    if (policies.includes("may_train")) return "may_train";
    if (policies.length) return policies.every((policy) => policy === "no_train") ? "no_train" : "unknown";
    return fallback;
}

function resolveProviderGatewayStatus(provider: ProviderPricing): CanonicalGatewayStatus {
    const modelScope = getProviderModelScopeForPlan(
        provider,
        getProviderDefaultPlan(provider),
    );
    return chooseGatewayStatus(
        modelScope.map((providerModel) =>
            resolveGatewayStatus({
                isActiveGateway: providerModel.is_active_gateway,
				providerAvailabilityStatus:
					providerModel.provider_availability_status,
				phaseoStatus: providerModel.phaseo_status,
				accessScope: providerModel.access_scope,
                capabilityStatus: providerModel.capability_status,
                providerStatus: provider.provider.status,
                providerRoutingStatus: provider.provider.routing_status,
                modelRoutingStatus: providerModel.routing_status,
                effectiveFrom: providerModel.effective_from,
                effectiveTo: providerModel.effective_to,
            }),
        ),
    );
}

function getProviderOfferingSectionRank({ provider, plan }: ProviderOffering): number {
    if (getProviderListingCategory(provider.provider, resolveProviderGatewayStatus(provider)) === "external") return 2;
    return isProviderRouteVariant(provider.provider, plan) ? 1 : 0;
}

function UptimeHeaderHoverContent() {
	const t = useTranslations("Catalogue.modelDetail.providerTable");
	return (
		<>
			<HoverCardHeader title={t("threeDayUptime")} />
			<HoverCardNote>{t("uptimeExplanation")}</HoverCardNote>
			<UptimeKey />
		</>
	);
}

function getIgnoredPrivacyReasons(
    provider: ProviderPricing,
    settings: WorkspacePrivacySettings,
    plan = getProviderDefaultPlan(provider),
): string[] {
    const reasons: string[] = [];
    const providerId = provider.provider.api_provider_id;
    const providerIds = settings.providerRestrictionProviderIds;
	const accountProviderIds = settings.accountProviderRestrictionProviderIds ?? [];
	if (settings.accountProviderRestrictionMode === "allowlist" && !accountProviderIds.includes(providerId)) {
		reasons.push("Not in account provider allowlist");
	} else if (settings.accountProviderRestrictionMode === "blocklist" && accountProviderIds.includes(providerId)) {
		reasons.push("Blocked by account provider restrictions");
	}
    if (settings.providerRestrictionMode === "allowlist" && providerIds.length) {
        if (!providerIds.includes(providerId)) {
            reasons.push("Not in workspace provider allowlist");
        }
    } else if (settings.providerRestrictionMode === "blocklist" && providerIds.length) {
        if (providerIds.includes(providerId)) {
            reasons.push("Blocked by workspace provider restrictions");
        }
    }

    if (settings.privacyZdrOnly) {
        if (getPlanZdrEligibility(provider, plan) !== true) {
            reasons.push("Does not meet workspace ZDR-only requirement");
        }
    }

    const trainingPolicy = getProviderPromptTrainingPolicy(provider, plan);
    if (trainingPolicy === "may_train") {
        if (plan === "free" && !settings.privacyEnableFreeMayTrain) {
            reasons.push("Free training-on-inputs endpoints are disabled in workspace privacy settings");
        } else if (plan !== "free" && !settings.privacyEnablePaidMayTrain) {
            reasons.push("Paid training-on-inputs endpoints are disabled in workspace privacy settings");
        }
    }

    return reasons;
}

export function matchesPrivacyFilter(
    provider: ProviderPricing,
    filter: PrivacyFilter,
    workspacePrivacySettings: WorkspacePrivacySettings | null,
    plan = getProviderDefaultPlan(provider),
): boolean {
    if (filter === "all") return true;
    if (filter === "zdr") {
        return getPlanZdrEligibility(provider, plan) === true;
    }
    if (filter === "no_training") {
        return getProviderPromptTrainingPolicy(provider, plan) === "no_train";
    }
    if (!workspacePrivacySettings?.isAuthenticated) return true;
        return getIgnoredPrivacyReasons(provider, workspacePrivacySettings, plan)
		.filter((reason) => !reason.includes("account provider"))
		.length === 0;
}

export function getPlanZdrEligibility(
	provider: ProviderPricing,
	plan: string,
): boolean | null {
	const providerZdr = provider.provider.zero_data_retention;
	const tierPolicy = currentCatalogDataPolicy(provider.provider.service_tier_data_policies?.[plan]);
	const policies = getProviderModelScopeForPlan(provider, plan).map((model) => currentCatalogDataPolicy(model.data_policy));
	return resolveScopedZdr(providerZdr, policies, tierPolicy);
}

function formatServiceTierLabel(plan: string): string {
	if (plan === "priority") return "Fast";

	return plan
		.replace(/[_-]+/g, " ")
		.replace(/\b\w/g, (character) => character.toUpperCase());
}

function formatTierLatency(value: number | null | undefined): string {
	return formatLatency(value) ?? "--";
}

function formatTierThroughput(value: number | null | undefined): string {
	return formatTps(value) ?? "--";
}

function formatTierUptime(stats: ProviderRuntimeStats | null): string {
	const uptime = getDisplayedProviderUptime(stats ?? undefined);
	return uptime == null ? "--" : `${uptime.toFixed(1)}%`;
}

function renderTierTablePrice(
	summary: ReturnType<typeof buildProviderTablePriceSummary>,
) {
	return summary.primary ? (
		<div className="text-right max-sm:text-left">
			<div className="font-medium tabular-nums text-foreground">
				{summary.primary.modality === "multimodal" ? <GroupedInputPrice price={summary.primary.formattedPrice} modalities={summary.primary.label} /> : summary.secondary
					? `${summary.primary.formattedPrice}–${summary.secondary.formattedPrice}`
					: summary.primary.formattedPrice}
			</div>
			{summary.primary.modality === "video" ? (
				<div className="max-w-40 truncate text-[10px] font-normal text-muted-foreground">
					{[summary.primary.label, summary.secondary?.label].filter(Boolean).join(" · ")}
					{summary.extraCount > 0 ? ` · +${summary.extraCount}` : ""}
				</div>
			) : null}
		</div>
	) : (
		<div className="font-medium tabular-nums text-foreground">--</div>
	);
}

function ProviderServiceTierInfoIcons({
	provider,
	plan,
	pricingTimeMs,
}: {
	provider: ProviderPricing;
	plan: string;
	pricingTimeMs: number;
}) {
	const tQuickstart = useTranslations("Catalogue.models.detail.quickstart");
	const format = useDisplayFormatters();
	const providerModels = getProviderModelScopeForPlan(provider, plan);
	const planKey = getPricingPlanTranslationKey(plan);
	const genericPlanLabel = planKey
		? tQuickstart(planKey as never, getPricingPlanTranslationValues(plan) as never)
		: formatServiceTierLabel(plan);
	const providerPlanLabel = getProviderServiceTierLabel(provider.provider.service_tier_labels, plan);
	// "Highspeed (Fast)": the provider's own name, then ours for the same tier.
	const planLabel =
		providerPlanLabel && providerPlanLabel.toLowerCase() !== genericPlanLabel.toLowerCase()
			? `${providerPlanLabel} (${genericPlanLabel})`
			: (providerPlanLabel ?? genericPlanLabel);
	const endsOn = getEarliestEffectiveTo(providerModels, pricingTimeMs);
	const statusKey = chooseGatewayStatus(
		providerModels.map((providerModel) =>
			resolveGatewayStatus({
				isActiveGateway: providerModel.is_active_gateway,
				providerAvailabilityStatus: providerModel.provider_availability_status,
				phaseoStatus: providerModel.phaseo_status,
				accessScope: providerModel.access_scope,
				capabilityStatus: providerModel.capability_status,
				providerStatus: provider.provider.status,
				providerRoutingStatus: provider.provider.routing_status,
				modelRoutingStatus: providerModel.routing_status,
				effectiveFrom: providerModel.effective_from,
				effectiveTo: providerModel.effective_to,
			}),
		),
	);
	const tierPolicy = currentCatalogDataPolicy(provider.provider.service_tier_data_policies?.[plan]) ?? null;
	const capabilityPolicies = providerModels
		.map((providerModel) => currentCatalogDataPolicy(providerModel.data_policy))
		.filter((policy): policy is NonNullable<typeof policy> => Boolean(policy));
	const policies = tierPolicy ? [tierPolicy] : capabilityPolicies;
	const dataPolicy = (policies.length > 0 ? policies : [null]).map((policy) => ({
		tier: policy?.tier ?? provider.provider.data_policy_tier ?? null,
		confidence: policy?.confidence ?? provider.provider.data_policy_confidence ?? null,
		...resolveRouteContract(policy, {
			contractMode: provider.provider.data_policy_contract_mode,
			contractNotes: provider.provider.data_policy_contract_notes,
		}),
		notes: policy?.reason ?? provider.provider.prompt_training_notes ?? null,
		sourceUrl: policy?.evidenceUrl ?? provider.provider.prompt_training_source_url ?? null,
		promptTrainingPolicy: getProviderPromptTrainingPolicy(provider, plan),
		zeroDataRetention: getPlanZdrEligibility(provider, plan),
	}));

	return (
		<div className="flex shrink-0 items-center gap-1">
			{provider.provider.credential_mode === "byok_only" ? <ProviderByokOnlyHoverCard /> : null}
			<ProviderStatusHoverCard
				statusKey={statusKey}
				providerModels={providerModels}
				planLabel={planLabel}
				endsOn={statusKey === "active" && endsOn ? format.calendarDate(endsOn) : null}
			/>
			{isExternalListing(provider) ? null : <ProviderInfoHoverIcons
				providerId={provider.provider.api_provider_id}
				providerModelSlugs={providerModels.map((providerModel) => providerModel.provider_model_slug)}
				apiModelIds={providerModels.map((providerModel) => providerModel.model_id)}
				dataPolicy={dataPolicy}
				residency={[
					{
						residencyMode: provider.provider.residency_mode ?? null,
						executionRegions: provider.provider.default_execution_regions ?? null,
						dataRegions: provider.provider.default_data_regions ?? null,
						zeroDataRetention: getPlanZdrEligibility(provider, plan),
						notes: provider.provider.residency_notes ?? null,
						sourceUrl: provider.provider.residency_source_url ?? null,
					},
				]}
				showQuantizationTrigger={false}
				showModelMappingTrigger={false}
			/>}
		</div>
	);
}

function ProviderServiceTierRow({
	routingShare,
	provider,
	plan,
	pricingTimeMs,
	priceColumns,
	navigationProviderIds,
	isActive,
	runtimeStats,
	showDisclosureGutter,
}: {
	routingShare?: number | null;
	provider: ProviderPricing;
	plan: string;
	pricingTimeMs: number;
	priceColumns: ProviderTablePriceColumn[];
	navigationProviderIds: string[];
	isActive: boolean;
	runtimeStats: ProviderRuntimeStats | null;
	showDisclosureGutter: boolean;
}) {
	const sections = useMemo(
		() => buildProviderSections(provider, plan, pricingTimeMs),
		[plan, pricingTimeMs, provider],
	);
	const priceSummaries = Object.fromEntries(
		priceColumns.map((column) => [
			column.key,
			buildProviderTablePriceSummaryForColumn(sections, column),
		]),
	) as Record<string, ReturnType<typeof buildProviderTablePriceSummaryForColumn>>;
	const providerName = getProviderServiceTierDisplayName(provider);
	const logoProviderId = sections.logoProviderId;
	const tSections = useTranslations("Catalogue.modelDetail.sections");
	const tProvider = useTranslations("Catalogue.modelDetail.providerTable");
	const mobilePriceKeys = getMobilePriceColumnKeys(priceColumns);
	const discountBadge = getProviderTableDiscountBadge(sections, {
		discount: tSections("discount"),
		off: tSections("off"),
		upToDiscount: (percent) => tSections("upToDiscount", { percent }),
	});
	const openTier = () => {
		dispatchProviderInspectorOpen(
			provider.provider.api_provider_id,
			false,
			navigationProviderIds,
			plan,
		);
	};

	return (
		// The whole row opens the tier for pointer users. Keyboard and screen
		// reader users get one real button, because the row also contains links
		// and help buttons that cannot sit inside a button (WCAG 4.1.2).
		<TableRow
			onClick={(event) => {
				// The row isn't focusable, so a keyboard click (detail 0) here came from a help
				// button inside it, such as the input price or tier help. That should only show its tip.
				if (event.detail === 0 && event.target !== event.currentTarget) return;
				openTier();
			}}
			className={cn(
				"group cursor-pointer hover:bg-zinc-50/70 dark:hover:bg-zinc-900/30",
				isActive && "bg-primary/[0.06]",
				MOBILE_ROW,
			)}
		>
			<TableCell className={cn("relative py-1 pl-3 pr-2", routingShare === undefined ? "min-w-[280px]" : "min-w-60", MOBILE_NAME_CELL)}>
				{isActive ? <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-primary" /> : null}
				<div className="flex items-center gap-1.5 whitespace-nowrap">
					{showDisclosureGutter ? <span aria-hidden="true" className="size-6 shrink-0 max-sm:hidden" /> : null}
					<span className="inline-flex w-max shrink-0 items-center gap-2.5 font-semibold text-foreground max-sm:w-auto max-sm:shrink max-sm:flex-wrap">
						<button
							type="button"
							aria-pressed={isActive}
							aria-label={`Open ${providerName} ${getProviderServiceTierLabel(provider.provider.service_tier_labels, plan) ?? formatServiceTierLabel(plan)} service tier`}
							onClick={(event) => {
								event.stopPropagation();
								openTier();
							}}
							className="relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-zinc-200/80 bg-background transition-colors group-hover:border-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-zinc-800 dark:group-hover:border-zinc-700"
						>
							<span className="relative size-3.5">
								<Logo
									id={logoProviderId}
									alt=""
									className="object-contain"
									fill
									sizes="18px"
								/>
							</span>
						</button>
						<ProviderRouteName provider={provider.provider} plan={plan} showTierHelp />
						<ProviderServiceTierInfoIcons provider={provider} plan={plan} pricingTimeMs={pricingTimeMs} />
						{discountBadge ? (
							<span className="whitespace-nowrap text-xs font-medium text-emerald-600 dark:text-emerald-400">
								{discountBadge}
							</span>
						) : null}
					</span>
				</div>
			</TableCell>
			<RoutingShareCell share={routingShare} />
			{priceColumns.map((column) => (
				<TableCell
					key={column.key}
					data-label={getPriceColumnMobileLabel(column)}
					className={cn(
						"py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap",
						MOBILE_STAT_CELL,
						getMobilePriceCellClass(mobilePriceKeys, column.key),
					)}
				>
					{renderTierTablePrice(
						priceSummaries[column.key] ?? buildProviderTablePriceSummaryForColumn(sections, column),
					)}
				</TableCell>
			))}
			<TableCell data-label={tProvider("latency")} className={cn("py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap", MOBILE_STAT_CELL, MOBILE_PERF_ROW_START, MOBILE_PERF_ORDER)}>
				{isAsynchronousServiceTier(plan) ? "--" : formatTierLatency(runtimeStats?.latencyMs30m)}
			</TableCell>
			<TableCell data-label={tProvider("throughput")} className={cn("py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap", MOBILE_STAT_CELL, MOBILE_PERF_ORDER)}>
				{isAsynchronousServiceTier(plan) ? "--" : formatTierThroughput(runtimeStats?.throughput30m)}
			</TableCell>
			<TableCell data-label={tProvider("uptime")} className={cn("py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap", MOBILE_STAT_CELL, MOBILE_PERF_ORDER)}>
				{isAsynchronousServiceTier(plan) ? "--" : formatTierUptime(runtimeStats)}
			</TableCell>
		</TableRow>
	);
}

export function getProviderServiceTierDisplayName(provider: ProviderPricing): string {
	return formatProviderOfferDisplayName({
		providerId: provider.provider.api_provider_id,
		providerName:
			provider.provider.api_provider_name ||
			provider.provider.api_provider_id,
		offerLabel: provider.provider.offer_label ?? null,
		offerScope: provider.provider.offer_scope ?? null,
	});
}

export default function ModelPricingClient({
	modelId,
	providers: initialProviders,
	refreshPricing = false,
	internalOnly = false,
    creatorOrgId,
    initialPricingTimeMs,
    runtimeStats = EMPTY_RUNTIME_STATS,
    routingHealth = EMPTY_ROUTING_HEALTH,
    workspacePrivacySettings = null,
    showHeader = true,
    headerDescription,
    emptyState,
}: {
    modelId: string;
    providers: ProviderPricing[];
	refreshPricing?: boolean;
	internalOnly?: boolean;
    creatorOrgId?: string | null;
    initialPricingTimeMs: number;
    runtimeStats?: ProviderRuntimeStatsMap;
    routingHealth?: ProviderRoutingStatusMap;
    workspacePrivacySettings?: WorkspacePrivacySettings | null;
    showHeader?: boolean;
    headerDescription?: string | null;
    emptyState?: React.ReactNode;
}) {
	const tProvider = useTranslations("Catalogue.modelDetail.providerTable");
	const tSortState = useTranslations("Common.ui.finalSharedCopy");
	const tShare = useTranslations("Catalogue.modelDetail.routingShare");
	const tPricingEmpty = useTranslations("Catalogue.modelDetail.emptyStates");
    const pricingTimeMs = usePricingClock(initialPricingTimeMs);
	const pricingPath = `/api/_web/models/${encodeURIComponent(modelId)}/pricing?include_external=true` as const;
	const pricingQuery = useQuery<ProviderPricing[]>({
		queryKey: webQueryKeys.public.modelPricing(modelId),
		queryFn: async ({ signal }) => {
			const [pricing, gateway] = await Promise.all([
				fetchPublicWebApi<{ providers: ProviderPricing[] }>(pricingPath, { signal }),
				fetchPublicWebApi<{ metadata: ModelGatewayMetadata }>(
					`/api/_web/models/${encodeURIComponent(modelId)}/gateway-metadata`,
					{ signal },
				).catch((error) => {
					if (error instanceof Error && error.name === "AbortError") throw error;
					return null;
				}),
			]);
			const modesByProvider = new Map<string, boolean[]>();
			for (const provider of gateway?.metadata.activeProviders ?? []) {
				const modes = modesByProvider.get(provider.api_provider_id) ?? [];
				modes.push(provider.credential_mode === "byok_only");
				modesByProvider.set(provider.api_provider_id, modes);
			}
			const initialModes = new Map(initialProviders.map((provider) => [
				provider.provider.api_provider_id,
				provider.provider.credential_mode,
			]));
			return pricing.providers.map((provider) => ({
				...provider,
				provider: {
					...provider.provider,
					credential_mode: modesByProvider.has(provider.provider.api_provider_id)
						? modesByProvider.get(provider.provider.api_provider_id)?.every(Boolean)
							? "byok_only" as const
							: "managed_and_byok" as const
						: initialModes.get(provider.provider.api_provider_id) ??
							provider.provider.credential_mode ?? "managed_and_byok",
				},
			}));
		},
		...WEB_QUERY_POLICIES.public,
		enabled: refreshPricing && !internalOnly,
		initialData: !internalOnly && initialProviders.length > 0 ? initialProviders : undefined,
		refetchIntervalInBackground: false,
		placeholderData: keepPreviousData,
	});
	const providers = internalOnly ? initialProviders : pricingQuery.data ?? initialProviders;
    const [queryState, updateUrlState] = useQueryStates(
        {
            [PROVIDER_QUERY_KEY]: parseAsString,
            [SORT_QUERY_KEY]: parseAsString,
            [SORT_DIRECTION_QUERY_KEY]: parseAsString,
            [LEGACY_PROVIDER_VIEW_QUERY_KEY]: parseAsString,
        },
        // These controls only affect client UI; a route navigation refetches the model page.
        { shallow: true, history: "replace", scroll: false },
    );
	const requestedProviderId =
		queryState.provider?.trim() || null;
    const [selectedPercentile, setSelectedPercentile] = useState<ModelPercentile>(
        DEFAULT_MODEL_PERCENTILE,
    );
	const [expandedServiceTierProviderIds, setExpandedServiceTierProviderIds] = useState<Set<string>>(
		() => new Set(),
	);
    const displayProviders = useMemo(
        () => mergeProviderPricingOffers(providers),
        [providers]
    );
    const providerVariantLabelsById = useMemo(() => {
        const map = new Map<string, string[]>();
        for (const provider of displayProviders) {
            map.set(
                provider.provider.api_provider_id,
                getPricingProviderVariantLabels({
                    displayProvider: provider,
                    sourceProviders: providers,
                })
            );
        }
        return map;
    }, [displayProviders, providers]);
    const hasApiProviders = displayProviders.some(
        (provider) =>
            provider.provider_models.length > 0 || provider.pricing_rules.length > 0
    );
    // Refresh against the same source IDs as SSR, before the table merges sibling offers.
    const providerIds = useMemo(
        () => providers.map((provider) => provider.provider.api_provider_id),
        [providers],
    );
    const modelAliases = useMemo(
        () =>
            providers.flatMap((provider) =>
                provider.provider_models.flatMap((providerModel) => [
                    providerModel.model_id,
                    providerModel.provider_model_slug ?? "",
                ]),
            ),
        [providers],
    );
	const successfulPercentileRef = useRef<ModelPercentile>(
		DEFAULT_MODEL_PERCENTILE,
	);
	const runtimeStatsQuery = useQuery<ProviderRuntimeStatsMap>({
		enabled: !internalOnly,
		queryKey: webQueryKeys.public.modelRuntimeStats({
			modelId,
			providerIds,
			modelAliases,
			percentile: selectedPercentile,
		}),
		queryFn: ({ signal }) =>
			getModelProviderRuntimeStats({
				modelId,
				providerIds,
				modelAliases,
				percentile: selectedPercentile,
				signal,
			}),
		...WEB_QUERY_POLICIES.public,
		refetchIntervalInBackground: false,
		initialData:
			!internalOnly && selectedPercentile === DEFAULT_MODEL_PERCENTILE
				? runtimeStats
				: undefined,
		initialDataUpdatedAt:
			selectedPercentile === DEFAULT_MODEL_PERCENTILE ? 0 : undefined,
		placeholderData: keepPreviousData,
		retry: (failureCount) => failureCount < RUNTIME_STATS_ERROR_RETRY_COUNT,
		retryDelay: (attemptIndex) =>
			(Math.random() + 0.5) *
			2 ** Math.min(attemptIndex, 8) *
			5_000,
	});
	const liveRuntimeStats = runtimeStatsQuery.data ?? runtimeStats;
	const shareFor = useMemo(() => refreshPricing && !internalOnly
		? routingShares(providers, displayProviders, liveRuntimeStats)
		: null, [refreshPricing, internalOnly, providers, displayProviders, liveRuntimeStats]);
	const isLoadingPercentile = runtimeStatsQuery.isFetching;
	useEffect(() => {
		if (
			runtimeStatsQuery.status === "success" &&
			!runtimeStatsQuery.isPlaceholderData
		) {
			successfulPercentileRef.current = selectedPercentile;
		}
	}, [
		runtimeStatsQuery.dataUpdatedAt,
		runtimeStatsQuery.isPlaceholderData,
		runtimeStatsQuery.status,
		selectedPercentile,
	]);
	useEffect(() => {
		if (
			!runtimeStatsQuery.error ||
			runtimeStatsQuery.failureCount < RUNTIME_STATS_ERROR_RETRY_COUNT
		) {
			return;
		}
		setSelectedPercentile((current) =>
			resolveRuntimeStatsPercentileAfterError(
				current,
				successfulPercentileRef.current,
				RUNTIME_STATS_ERROR_RETRY_COUNT + 1,
			),
		);
	}, [
		runtimeStatsQuery.error,
		runtimeStatsQuery.failureCount,
		selectedPercentile,
	]);

    const handlePercentileChange = (nextPercentile: ModelPercentile) => {
        if (nextPercentile === selectedPercentile || isLoadingPercentile) return;
		setSelectedPercentile(nextPercentile);
    };

    const [sort, setSort] = useState<SortOption>(() => {
        return parseSortOption(queryState.sort);
    });
    const [sortDirection, setSortDirection] = useState<SortDirection>(() => {
        const fromUrl = queryState.dir;
        return isSortDirection(fromUrl) ? fromUrl : "desc";
    });
    const [providerStatusFilters, setProviderStatusFilters] = useState<ProviderStatusFilter[]>(
        DEFAULT_PROVIDER_STATUS_FILTERS,
    );
    const [privacyFilter, setPrivacyFilter] = useState<PrivacyFilter>("workspace");
    const [activeInspectorSelection, setActiveInspectorSelection] =
        useState<ProviderInspectorSelection | null>(null);
	const inspectorProviderIdRef = useRef<string | null>(null);
	const lastAppliedUrlProviderIdRef = useRef<string | null | undefined>(undefined);
	const urlProviderIdRef = useRef<string | null>(
		requestedProviderId,
	);

    useEffect(
        () => subscribeProviderInspectorSelection((selection) => {
			inspectorProviderIdRef.current = selection?.providerId ?? null;
			setActiveInspectorSelection(selection);
		}),
        [],
    );

    const sortedProviders = useMemo(() => {
        const list = displayProviders.filter((provider) => {
			if (
				provider.pricing_rules.length === 0 &&
				provider.provider_models.length === 0
			) return false;
			if (provider.provider.api_provider_id === requestedProviderId) return true;
			return providerStatusFilters.includes(
				getProviderListingCategory(provider.provider, resolveProviderGatewayStatus(provider)),
			);
		});
        const sectionCache = new Map<string, ReturnType<typeof buildProviderSections>>();
        const getCachedSections = (provider: ProviderPricing) => {
            const providerId = provider.provider.api_provider_id;
            const cached = sectionCache.get(providerId);
            if (cached) return cached;
            const built = buildProviderSections(
                provider,
                getProviderDefaultPlan(provider),
                pricingTimeMs,
            );
            sectionCache.set(providerId, built);
            return built;
        };
        const getProviderSortPrice = (
            provider: ProviderPricing,
            direction: ProviderTablePriceDirection,
        ): number | null => {
            const sections = getCachedSections(provider);
            return buildProviderTablePriceSummary(sections, direction).sortValue;
        };

        const getProviderStatusRank = (provider: ProviderPricing): number => {
            return getGatewayStatusSortRank(resolveProviderGatewayStatus(provider));
        };
        const getProviderGatewayStatus = resolveProviderGatewayStatus;

        const byGatewayStatus = (a: ProviderPricing, b: ProviderPricing) => {
            const aRank = getProviderStatusRank(a);
            const bRank = getProviderStatusRank(b);
            return aRank - bRank;
        };

        const defaultPriceWeights = normalizeInverseSquarePriceWeights(
            list.map((provider) => {
                const input = getProviderSortPrice(provider, "input");
                const output = getProviderSortPrice(provider, "output");
                return {
                    providerId: provider.provider.api_provider_id,
                    price: input === null && output === null ? null : (input ?? 0) + (output ?? 0),
                };
            })
        );
        const latencySamples = list
            .map((provider) =>
                finitePositive(
                    getProviderRuntimeStats(
						liveRuntimeStats,
						provider.provider.api_provider_id,
						getProviderDefaultPlan(provider),
					)?.latencyMs30m
                )
            )
            .filter((value): value is number => value !== null);
        const throughputSamples = list
            .map((provider) =>
                finitePositive(
                    getProviderRuntimeStats(
						liveRuntimeStats,
						provider.provider.api_provider_id,
						getProviderDefaultPlan(provider),
					)?.throughput30m
                )
            )
            .filter((value): value is number => value !== null);
        const minLatency = latencySamples.length ? Math.min(...latencySamples) : null;
        const maxLatency = latencySamples.length ? Math.max(...latencySamples) : null;
        const minThroughput = throughputSamples.length ? Math.min(...throughputSamples) : null;
        const maxThroughput = throughputSamples.length ? Math.max(...throughputSamples) : null;

        const getEstimatedRoutingScore = (provider: ProviderPricing): number => {
            const providerId = provider.provider.api_provider_id;
            const stats = getProviderRuntimeStats(
				liveRuntimeStats,
				providerId,
				getProviderDefaultPlan(provider),
			);
            const status = getProviderGatewayStatus(provider);
            const statusMultiplier = routingStatusMultiplier(status);
            if (statusMultiplier <= 0) return 0;

            const liveHealth = routingHealth[providerId];
            const healthMultiplier = liveHealth?.deranked ? 1e-9 : 1;
            const priceWeight = defaultPriceWeights.get(providerId) ?? 0.5;
            const observationConfidence = getProviderObservationConfidence(stats);
            const errorRate =
                1 - ((stats?.requestSuccessPct3d ?? getDisplayedProviderUptime(stats) ?? (1 - DEFAULT_ROUTING_ERROR_RATE) * 100) / 100);
            const uptimeScore = 1 - Math.max(0, Math.min(1, errorRate));
            const latencyScore = normalizedMetricScore({
                value: finitePositive(stats?.latencyMs30m),
                min: minLatency,
                max: maxLatency,
                lowerIsBetter: true,
                missingScore: 0.2,
            });
            const throughputScore = normalizedMetricScore({
                value: finitePositive(stats?.throughput30m),
                min: minThroughput,
                max: maxThroughput,
                missingScore: 0.2,
            });
            const weightedScore =
                ESTIMATED_ROUTING_WEIGHTS.price * priceWeight +
                ESTIMATED_ROUTING_WEIGHTS.uptime * Math.max(0.05, Math.min(1, uptimeScore)) +
                ESTIMATED_ROUTING_WEIGHTS.latency * latencyScore +
                ESTIMATED_ROUTING_WEIGHTS.throughput * throughputScore +
                ESTIMATED_ROUTING_WEIGHTS.observations * observationConfidence;

            return (
                statusMultiplier *
                healthMultiplier *
                observedRouteMultiplier(observationConfidence) *
                weightedScore
            );
        };

        const byName = (a: ProviderPricing, b: ProviderPricing) => {
            const an = a.provider.api_provider_name || a.provider.api_provider_id;
            const bn = b.provider.api_provider_name || b.provider.api_provider_id;
            return an.localeCompare(bn);
        };

        const withCreatorBias = (a: ProviderPricing, b: ProviderPricing) => {
            const statusCmp = byGatewayStatus(a, b);
            if (statusCmp !== 0) return statusCmp;
            if (creatorOrgId) {
                const aIsCreator = a.provider.api_provider_id === creatorOrgId;
                const bIsCreator = b.provider.api_provider_id === creatorOrgId;
                if (aIsCreator && !bIsCreator) return -1;
                if (!aIsCreator && bIsCreator) return 1;
            }
            return byName(a, b);
        };

        const byEstimatedRoutingOrder = (a: ProviderPricing, b: ProviderPricing) => {
            const scoreDelta = getEstimatedRoutingScore(b) - getEstimatedRoutingScore(a);
            if (Math.abs(scoreDelta) > Number.EPSILON) return scoreDelta;
            return withCreatorBias(a, b);
        };

        if (sort === "default") {
            return list.sort(byEstimatedRoutingOrder);
        }

        if (sort === "provider") {
            return list.sort((a, b) => {
                const statusCmp = byGatewayStatus(a, b);
                if (statusCmp !== 0) return statusCmp;
                const byProvider = byName(a, b);
                if (byProvider !== 0) {
                    return sortDirection === "asc" ? byProvider : -byProvider;
                }
                return withCreatorBias(a, b);
            });
        }

        if (sort === "throughput") {
            return list.sort((a, b) => {
                const statusCmp = byGatewayStatus(a, b);
                if (statusCmp !== 0) return statusCmp;
                const aTp = finitePositive(
                    getProviderRuntimeStats(liveRuntimeStats, a.provider.api_provider_id, getProviderDefaultPlan(a))?.throughput30m
                );
                const bTp = finitePositive(
                    getProviderRuntimeStats(liveRuntimeStats, b.provider.api_provider_id, getProviderDefaultPlan(b))?.throughput30m
                );
                if (aTp == null && bTp == null) return withCreatorBias(a, b);
                if (aTp == null) return 1;
                if (bTp == null) return -1;
                if (aTp !== bTp) {
                    return sortDirection === "asc" ? aTp - bTp : bTp - aTp;
                }
                return withCreatorBias(a, b);
            });
        }

        if (sort === "latency") {
            return list.sort((a, b) => {
                const statusCmp = byGatewayStatus(a, b);
                if (statusCmp !== 0) return statusCmp;
                const aLat = finitePositive(
                    getProviderRuntimeStats(liveRuntimeStats, a.provider.api_provider_id, getProviderDefaultPlan(a))?.latencyMs30m
                );
                const bLat = finitePositive(
                    getProviderRuntimeStats(liveRuntimeStats, b.provider.api_provider_id, getProviderDefaultPlan(b))?.latencyMs30m
                );
                if (aLat == null && bLat == null) return withCreatorBias(a, b);
                if (aLat == null) return 1;
                if (bLat == null) return -1;
                if (aLat !== bLat) {
                    return sortDirection === "asc" ? aLat - bLat : bLat - aLat;
                }
                return withCreatorBias(a, b);
            });
        }

        const providerPriceColumn = getPriceColumnForSort(sort);
        const providerPriceDirection = getPriceDirectionForSort(sort);
        if (providerPriceColumn || providerPriceDirection) {
            return list.sort((a, b) => {
                const statusCmp = byGatewayStatus(a, b);
                if (statusCmp !== 0) return statusCmp;
                const getSortPrice = (provider: ProviderPricing) => {
                    if (!providerPriceColumn) {
                        return getProviderSortPrice(provider, providerPriceDirection!);
                    }
                    const plan = getProviderDefaultPlan(provider);
                    const sections = buildProviderSections(provider, plan, pricingTimeMs);
                    return buildProviderTablePriceSummaryForColumn(
                        sections,
                        providerPriceColumn,
                    ).sortValue;
                };
                const aPrice = getSortPrice(a);
                const bPrice = getSortPrice(b);
                if (aPrice == null && bPrice == null) return withCreatorBias(a, b);
                if (aPrice == null) return 1;
                if (bPrice == null) return -1;
                if (aPrice !== bPrice) {
                    return sortDirection === "asc" ? aPrice - bPrice : bPrice - aPrice;
                }
                return withCreatorBias(a, b);
            });
        }

        if (sort === "uptime") {
            return list.sort((a, b) => {
                const statusCmp = byGatewayStatus(a, b);
                if (statusCmp !== 0) return statusCmp;
                const aUptime = getDisplayedProviderUptime(
                    getProviderRuntimeStats(liveRuntimeStats, a.provider.api_provider_id, getProviderDefaultPlan(a))
                );
                const bUptime = getDisplayedProviderUptime(
                    getProviderRuntimeStats(liveRuntimeStats, b.provider.api_provider_id, getProviderDefaultPlan(b))
                );
                if (aUptime == null && bUptime == null) return withCreatorBias(a, b);
                if (aUptime == null) return 1;
                if (bUptime == null) return -1;
                if (aUptime !== bUptime) {
                    return sortDirection === "asc" ? aUptime - bUptime : bUptime - aUptime;
                }
                return withCreatorBias(a, b);
            });
        }

        return list.sort(withCreatorBias);
    }, [displayProviders, creatorOrgId, liveRuntimeStats, pricingTimeMs, providerStatusFilters, requestedProviderId, routingHealth, sort, sortDirection]);

    const { filteredProviders, ignoredProviderReasons } = useMemo(() => {
        const ignoredReasonMap = new Map<string, string[]>();
        for (const provider of sortedProviders) {
            const reasons = workspacePrivacySettings?.isAuthenticated
                ? getIgnoredPrivacyReasons(
                      provider,
                      workspacePrivacySettings,
                      getProviderDefaultPlan(provider),
                  )
                : [];
            if (reasons.length) {
                ignoredReasonMap.set(provider.provider.api_provider_id, reasons);
            }
        }

		const filteredProviders = sortedProviders.filter((provider) =>
			provider.provider.api_provider_id === requestedProviderId ||
			getProviderAvailablePlans(provider).some((plan) =>
				matchesPrivacyFilter(
					provider,
					privacyFilter,
					workspacePrivacySettings,
					plan,
				),
			),
		);
		filteredProviders.sort((a, b) => {
			const aAccountBlocked = (ignoredReasonMap.get(a.provider.api_provider_id) ?? []).some((reason) => reason.includes("account provider"));
			const bAccountBlocked = (ignoredReasonMap.get(b.provider.api_provider_id) ?? []).some((reason) => reason.includes("account provider"));
			return Number(aAccountBlocked) - Number(bAccountBlocked);
		});
		return {
			filteredProviders,
            ignoredProviderReasons: ignoredReasonMap,
        };
	}, [privacyFilter, requestedProviderId, sortedProviders, workspacePrivacySettings]);
    const ignoredProviderCount = ignoredProviderReasons.size;
    const allProvidersHiddenByPrivacy =
        sortedProviders.length > 0 &&
        filteredProviders.length === 0 &&
        privacyFilter === "workspace" &&
        ignoredProviderCount > 0;
    const activeFilterCount =
        DEFAULT_PROVIDER_STATUS_FILTERS.filter((filter) => !providerStatusFilters.includes(filter)).length +
        (providerStatusFilters.includes("external") ? 1 : 0) +
        (privacyFilter === "workspace" ? 0 : 1);
    const visibleProviders = filteredProviders;
    const visibleOfferings = useMemo(() => {
		const offerings = visibleProviders.flatMap((provider) => {
			const availablePlans = getProviderAvailablePlans(provider).filter((plan) =>
				provider.provider.api_provider_id === requestedProviderId ||
				matchesPrivacyFilter(provider, privacyFilter, workspacePrivacySettings, plan),
			);
			const defaultPlan = getProviderDefaultPlan(provider);
			const primaryPlan = availablePlans.includes(defaultPlan)
				? defaultPlan
				: availablePlans[0];
			return availablePlans.map((plan): ProviderOffering => ({
				provider,
				plan,
				isPrimary: plan === primaryPlan,
			}));
		});
		if (sort === "default") return offerings;

		const tierRank = (plan: string) => {
			if (plan === "standard") return 0;
			if (plan === "priority") return 1;
			if (plan === "ultrafast") return 2;
			if (plan === "flex") return 3;
			if (plan === "batch") return 4;
			// Background windows follow Batch, shortest window first.
			const windowHours = backgroundWindowHours(plan);
			if (windowHours != null) return 5 + windowHours / 1000;
			return 6;
		};
		const offeringName = (offering: ProviderOffering) =>
			getProviderServiceTierDisplayName(offering.provider);
		const fallbackCompare = (a: ProviderOffering, b: ProviderOffering) => {
			const nameComparison = offeringName(a).localeCompare(offeringName(b));
			if (nameComparison !== 0) return nameComparison;
			return tierRank(a.plan) - tierRank(b.plan);
		};
		const metricCompare = (aValue: number | null, bValue: number | null, fallback: number) => {
			if (aValue == null && bValue == null) return fallback;
			if (aValue == null) return 1;
			if (bValue == null) return -1;
			return sortDirection === "asc" ? aValue - bValue : bValue - aValue;
		};
		const priceFor = (
			offering: ProviderOffering,
			direction: ProviderTablePriceDirection | null,
			column: ProviderTablePriceColumn | null,
		) => {
			const sections = buildProviderSections(
				offering.provider,
				offering.plan,
				pricingTimeMs,
			);
			return column
				? buildProviderTablePriceSummaryForColumn(sections, column).sortValue
				: buildProviderTablePriceSummary(sections, direction!).sortValue;
		};
		return offerings.sort((a, b) => {
			const fallback = fallbackCompare(a, b);
			if (sort === "provider") {
				return sortDirection === "asc" ? fallback : -fallback;
			}
			if (sort === "share") {
				return metricCompare(
					shareFor?.(a.provider.provider.api_provider_id, a.plan) ?? null,
					shareFor?.(b.provider.provider.api_provider_id, b.plan) ?? null,
					fallback,
				);
			}
			const aStats = getProviderRuntimeStats(
				liveRuntimeStats,
				a.provider.provider.api_provider_id,
				a.plan,
			);
			const bStats = getProviderRuntimeStats(
				liveRuntimeStats,
				b.provider.provider.api_provider_id,
				b.plan,
			);
			if (sort === "latency") {
				return metricCompare(
					isAsynchronousServiceTier(a.plan) ? null : finitePositive(aStats?.latencyMs30m),
					isAsynchronousServiceTier(b.plan) ? null : finitePositive(bStats?.latencyMs30m),
					fallback,
				);
			}
			if (sort === "throughput") {
				return metricCompare(
					isAsynchronousServiceTier(a.plan) ? null : finitePositive(aStats?.throughput30m),
					isAsynchronousServiceTier(b.plan) ? null : finitePositive(bStats?.throughput30m),
					fallback,
				);
			}
			if (sort === "uptime") {
				return metricCompare(
					isAsynchronousServiceTier(a.plan) ? null : getDisplayedProviderUptime(aStats),
					isAsynchronousServiceTier(b.plan) ? null : getDisplayedProviderUptime(bStats),
					fallback,
				);
			}
			const priceColumn = getPriceColumnForSort(sort);
			const priceDirection = getPriceDirectionForSort(sort);
			if (!priceColumn && !priceDirection) return fallback;
			return metricCompare(
				priceFor(a, priceDirection, priceColumn),
				priceFor(b, priceDirection, priceColumn),
				fallback,
			);
		});
	}, [liveRuntimeStats, pricingTimeMs, privacyFilter, requestedProviderId, shareFor, sort, sortDirection, visibleProviders, workspacePrivacySettings]);
	const isGroupedProviderView = sort === "default";
	const { displayedOfferings, firstVariantIndex, firstExternalIndex } = useMemo(() => {
		const primaryOfferings = new Map(
			visibleOfferings.filter((offering) => offering.isPrimary).map((offering) =>
				[offering.provider.provider.api_provider_id, offering] as const,
			),
		);
		// Expanded tiers stay with their provider in the compact default view.
		const sectionRank = (offering: ProviderOffering) => getProviderOfferingSectionRank(
			isGroupedProviderView
				? primaryOfferings.get(offering.provider.provider.api_provider_id) ?? offering
				: offering,
		);
		const displayedOfferings = visibleOfferings.filter((offering) =>
			!isGroupedProviderView || offering.isPrimary ||
			expandedServiceTierProviderIds.has(offering.provider.provider.api_provider_id),
		).sort((a, b) => sectionRank(a) - sectionRank(b));
		return {
			displayedOfferings,
			firstVariantIndex: displayedOfferings.findIndex((offering) => sectionRank(offering) === 1),
			firstExternalIndex: displayedOfferings.findIndex((offering) => sectionRank(offering) === 2),
		};
	}, [expandedServiceTierProviderIds, isGroupedProviderView, visibleOfferings]);
	const toggleServiceTiers = useCallback((providerId: string) => {
		setExpandedServiceTierProviderIds((current) => {
			const next = new Set(current);
			if (next.has(providerId)) next.delete(providerId);
			else next.add(providerId);
			return next;
		});
	}, []);
	const visiblePriceColumns = useMemo(() => {
		// Tier expansion controls rows, not the table's pricing column schema.
		// Include every filtered offering so expanding a provider cannot split Input
		// or introduce new unit columns and invalidate the active price sort.
		const sectionsByOffering = visibleOfferings.map(({ provider, plan }) =>
			buildProviderSections(provider, plan, pricingTimeMs),
		);
		return buildProviderTablePriceColumns(sectionsByOffering).map((column) => ({
			...column,
			label: column.usage ? tProvider("usagePriceColumn") : column.label,
			sort: `price:${column.key}` as PriceColumnSortOption,
		}));
	}, [visibleOfferings, pricingTimeMs, tProvider]);
	const providerTableMinWidth = 696 + visiblePriceColumns.length * 112;
	const tableColumnCount = visiblePriceColumns.length + (shareFor ? 5 : 4);
    const providerTableViewportRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const viewport = providerTableViewportRef.current;
        if (!viewport) return;

        let frame = 0;
        const updateOverflow = () => {
            const next = viewport.scrollWidth > viewport.clientWidth + 1;
            const nextThumbWidth =
                next && viewport.scrollWidth > 0
                    ? Math.max(40, (viewport.clientWidth * viewport.clientWidth) / viewport.scrollWidth)
                    : null;
            // Written straight to the scroll area, not held in state: both change as the page
            // resizes, and re-rendering this component re-renders every provider row.
            const scrollArea = viewport.closest<HTMLElement>("[data-slot=\"scroll-area\"]");
            if (scrollArea) scrollArea.dataset.overflows = String(next);
            if (nextThumbWidth) scrollArea?.style.setProperty("--provider-table-scrollbar-thumb-width", `${nextThumbWidth}px`);
            else scrollArea?.style.removeProperty("--provider-table-scrollbar-thumb-width");
        };
        const measure = () => {
            if (frame) window.cancelAnimationFrame(frame);
            frame = window.requestAnimationFrame(updateOverflow);
        };

        updateOverflow();
        measure();
        const resizeObserver = new ResizeObserver(measure);
        resizeObserver.observe(viewport);
        const content = viewport.querySelector("table") ?? viewport.firstElementChild;
        if (content) resizeObserver.observe(content);
        window.addEventListener("resize", measure);

        return () => {
            if (frame) window.cancelAnimationFrame(frame);
            resizeObserver.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [visiblePriceColumns.length, visibleProviders.length]);

	useEffect(() => {
		return subscribeProviderInspectorSelection((selection) => {
			const providerId = selection?.providerId ?? null;
			inspectorProviderIdRef.current = providerId;
			if (providerId === urlProviderIdRef.current) return;
			lastAppliedUrlProviderIdRef.current = providerId;
			urlProviderIdRef.current = providerId;
			updateUrlState({ [PROVIDER_QUERY_KEY]: providerId });
		}, false);
	}, [updateUrlState]);

	useEffect(() => {
		const requestedProvider = requestedProviderId
			? displayProviders.find(
					(provider) =>
						provider.provider.api_provider_id === requestedProviderId,
				)
			: null;

		if (requestedProviderId && !requestedProvider) {
			lastAppliedUrlProviderIdRef.current = null;
			urlProviderIdRef.current = null;
			if (inspectorProviderIdRef.current) clearProviderInspector();
			updateUrlState({ [PROVIDER_QUERY_KEY]: null });
			return;
		}

		if (
			lastAppliedUrlProviderIdRef.current === requestedProviderId &&
			inspectorProviderIdRef.current === requestedProviderId
		) return;
		lastAppliedUrlProviderIdRef.current = requestedProviderId;
		urlProviderIdRef.current = requestedProviderId;
		if (!requestedProviderId) {
			if (inspectorProviderIdRef.current) clearProviderInspector();
			return;
		}

		dispatchProviderInspectorOpen(
			requestedProviderId,
			true,
			visibleProviders.map(
				(provider) => provider.provider.api_provider_id,
			),
		);
	}, [displayProviders, requestedProviderId, updateUrlState, visibleProviders]);

    useLayoutEffect(() => {
		publishProviderView(modelId, activeFilterCount > 0
            ? filteredProviders
                .map((provider) => provider.provider.api_provider_id)
                .sort((a, b) => a.localeCompare(b))
                .join(",") || "none"
            : null);
		return () => publishProviderView(modelId, null);
	}, [activeFilterCount, filteredProviders, modelId]);

    useEffect(() => {
        if (queryState.provider_view === null) return;
        updateUrlState({ [LEGACY_PROVIDER_VIEW_QUERY_KEY]: null });
    }, [queryState.provider_view, updateUrlState]);

    useEffect(() => {
        const nextSort = parseSortOption(queryState.sort);
        setSort((current) => (current === nextSort ? current : nextSort));
        const nextDirection = isSortDirection(queryState.dir)
            ? queryState.dir
            : getDefaultSortDirection(nextSort);
        setSortDirection((current) =>
            current === nextDirection ? current : nextDirection
        );

    }, [queryState.sort, queryState.dir]);

    const onColumnSortChange = useCallback(
        (nextSort: Exclude<SortOption, "default">) => {
            const defaultDirection = getDefaultSortDirection(nextSort);
            const oppositeDirection: SortDirection =
                defaultDirection === "asc" ? "desc" : "asc";

            if (sort !== nextSort) {
                setSort(nextSort);
                setSortDirection(defaultDirection);
                updateUrlState({
                    [SORT_QUERY_KEY]: nextSort,
                    [SORT_DIRECTION_QUERY_KEY]: defaultDirection,
                });
                return;
            }

            if (sortDirection === defaultDirection) {
                setSort(nextSort);
                setSortDirection(oppositeDirection);
                updateUrlState({
                    [SORT_QUERY_KEY]: nextSort,
                    [SORT_DIRECTION_QUERY_KEY]: oppositeDirection,
                });
                return;
            }

            setSort("default");
            setSortDirection("desc");
            updateUrlState({
                [SORT_QUERY_KEY]: null,
                [SORT_DIRECTION_QUERY_KEY]: null,
            });
        },
        [sort, sortDirection, updateUrlState]
    );

	const renderTableSortHead = (
		label: string,
		option: Exclude<SortOption, "default">,
		align: "left" | "right" = "right",
		subLabel?: string,
	) => {
        const isActive = sort === option;
		const labelNode = (
			<span
				className={cn(
					(option === "uptime" || option === "share") &&
						"underline decoration-dotted underline-offset-4",
				)}
			>
				{label}
				{subLabel ? ` ${subLabel}` : ""}
			</span>
		);
        const icon = isActive ? (
            sortDirection === "asc" ? (
                <ArrowUp className="h-3.5 w-3.5" />
            ) : (
                <ArrowDown className="h-3.5 w-3.5" />
            )
        ) : (
            <ChevronsUpDown className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
        );
		const wrapHeader = (button: React.ReactElement) => {
			if (option !== "uptime" && option !== "share") return button;
			return (
				<HoverCard openDelay={120} closeDelay={80}>
					<HoverCardTrigger asChild openOnTap={false}>{button}</HoverCardTrigger>
					<HoverCardContent align="end" className="w-72 space-y-2.5 text-left font-normal">
						{option === "share" ? (
							<>
								<HoverCardHeader title={tShare("window")} />
								<HoverCardNote>{tShare("scope")}</HoverCardNote>
							</>
						) : <UptimeHeaderHoverContent />}
					</HoverCardContent>
				</HoverCard>
			);
		};

        if (align === "left") {
            return wrapHeader(
                <button
                    type="button"
                    onClick={() => onColumnSortChange(option)}
                    className={cn(
                        "group inline-flex w-full items-center gap-1.5 text-left text-xs font-medium transition-colors hover:text-foreground justify-start",
                        isActive ? "text-foreground" : "text-muted-foreground"
                    )}
                    aria-label={`${label}${subLabel ? ` ${subLabel}` : ""}, ${tProvider("sortBy", { metric: label })}`}
                >
                    {labelNode}
                    {icon}
                </button>
            );
        }

        return wrapHeader(
            <button
                type="button"
                onClick={() => onColumnSortChange(option)}
                className={cn(
                    "group inline-flex w-full items-center justify-end gap-1.5 text-right text-xs font-medium transition-colors hover:text-foreground",
                    isActive ? "text-foreground" : "text-muted-foreground"
                )}
                aria-label={`${label}${subLabel ? ` ${subLabel}` : ""}, ${tProvider("sortBy", { metric: label })}`}
            >
                {icon}
                {labelNode}
            </button>
		);
	};

	const renderTablePriceHead = (column: (typeof visiblePriceColumns)[number]) => {
		return renderTableSortHead(
			column.label,
			column.sort,
			"right",
			column.headerUnitLabel,
		);
	};

	// Phones hide the column headers, so sorting moves to a Sort menu next to Filters.
	// Picking a metric sorts by it; picking the active metric again flips the direction.
	// The active metric shows an arrow for the current direction.
	const mobileSortPriceKeys = getMobilePriceColumnKeys(visiblePriceColumns);
	const mobileSortOptions: Array<{ option: Exclude<SortOption, "default">; label: string }> = [
		...(shareFor ? [{ option: "share" as const, label: tShare("title") }] : []),
		...mobileSortPriceKeys
			.map((key) => visiblePriceColumns.find((column) => column.key === key))
			.filter((column): column is (typeof visiblePriceColumns)[number] => Boolean(column))
			.map((column) => ({ option: column.sort, label: getPriceColumnMobileLabel(column) })),
		{ option: "latency", label: tProvider("latency") },
		{ option: "throughput", label: tProvider("throughput") },
		{ option: "uptime", label: tProvider("uptime") },
	];
	const applySort = (nextSort: SortOption, nextDirection: SortDirection) => {
		setSort(nextSort);
		setSortDirection(nextDirection);
		updateUrlState(
			nextSort === "default"
				? { [SORT_QUERY_KEY]: null, [SORT_DIRECTION_QUERY_KEY]: null }
				: { [SORT_QUERY_KEY]: nextSort, [SORT_DIRECTION_QUERY_KEY]: nextDirection },
		);
	};
	const handleMobileSortSelect = (option: Exclude<SortOption, "default">) => {
		if (sort === option) {
			applySort(option, sortDirection === "asc" ? "desc" : "asc");
			return;
		}
		applySort(option, getDefaultSortDirection(option));
	};
	const SortDirectionIcon = sortDirection === "asc" ? ArrowUp : ArrowDown;
	const renderMobileSortMenu = () => (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button type="button" variant="outline" size="sm" className="h-8 min-w-0 flex-1 justify-center gap-2 rounded-md px-3 text-xs max-sm:h-10 sm:hidden" />
				}
			>
				<ArrowDownUp className="size-3.5" />
				{tProvider("sortButton")}
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-56 rounded-md">
				{/* Radio items expose the selected sort; the active metric also announces its direction. */}
				<DropdownMenuRadioGroup value={sort} onValueChange={() => {}}>
					<DropdownMenuRadioItem value="default" onClick={() => applySort("default", "desc")}>
						{tProvider("sortDefault")}
					</DropdownMenuRadioItem>
					<DropdownMenuSeparator />
					{mobileSortOptions.map(({ option, label }) => (
						<DropdownMenuRadioItem key={option} value={option} onClick={() => handleMobileSortSelect(option)}>
							<span className="flex-1">{label}</span>
							{sort === option ? (
								<>
									<SortDirectionIcon className="size-4 text-foreground" aria-hidden="true" />
									<span className="sr-only">
										{tSortState(sortDirection === "asc" ? "sortedAscending" : "sortedDescending")}
									</span>
								</>
							) : null}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);

    return (
        <div className="space-y-6">
            <div className={cn(
                "flex flex-wrap items-center justify-between gap-3",
                !showHeader && "-mt-3 justify-end",
            )}>
                {showHeader ? (
                    <div className="space-y-1">
                        <h2 className="text-2xl font-semibold tracking-tight text-foreground">
                            {tProvider("heading")}
                        </h2>
                        {headerDescription ? (
                            <p className="text-sm text-muted-foreground">{headerDescription}</p>
                        ) : null}
                    </div>
                ) : null}
                {hasApiProviders ? (
                    <div className="flex w-full items-center gap-2 sm:w-auto">
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={
                                    <Button type="button" variant="outline" size="sm" className="h-8 min-w-0 flex-1 justify-center gap-2 rounded-md px-3 text-xs max-sm:h-10 sm:flex-none" />
                                }
                            >
                                <Filter className="size-3.5" />
                                {tProvider("filterButton")}
                                {activeFilterCount > 0 ? (
                                    <span className="rounded-[4px] bg-primary/10 px-1.5 text-[10px] font-semibold text-primary">
                                        {activeFilterCount}
                                    </span>
                                ) : null}
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-72 rounded-md">
                                <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                                    {tProvider("filterProviders")}
                                </div>
                                <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                        <ListFilter className="size-4 text-muted-foreground" />
                                        <span className="whitespace-nowrap">{tProvider("status")}</span>
                                        <span className="ml-auto text-xs text-muted-foreground">
                                            {providerStatusFilters.length}/4
                                        </span>
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuPortal>
                                        <DropdownMenuSubContent className="w-72 rounded-md">
                                            <DropdownMenuGroup>
                                                <DropdownMenuCheckboxItem
                                                    checked={providerStatusFilters.includes("routable")}
                                                    onCheckedChange={(checked) =>
                                                        setProviderStatusFilters((current) =>
                                                            toggleProviderStatusFilter(current, "routable", checked === true),
                                                        )
                                                    }
                                                >
                                                    <CheckCircle2 className="size-4 text-emerald-600" />
                                                    <span className="whitespace-nowrap">{tProvider("routable")}</span>
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuCheckboxItem
                                                    checked={providerStatusFilters.includes("preview")}
                                                    onCheckedChange={(checked) =>
                                                        setProviderStatusFilters((current) =>
                                                            toggleProviderStatusFilter(current, "preview", checked === true),
                                                        )
                                                    }
                                                >
                                                    <Clock3 className="size-4 text-blue-600" />
                                                    <span className="whitespace-nowrap">{tProvider("previewComingSoon")}</span>
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuCheckboxItem
                                                    checked={providerStatusFilters.includes("inactive")}
                                                    onCheckedChange={(checked) =>
                                                        setProviderStatusFilters((current) =>
                                                            toggleProviderStatusFilter(current, "inactive", checked === true),
                                                        )
                                                    }
                                                >
                                                    <Ban className="size-4 text-zinc-500" />
                                                    <span className="whitespace-nowrap">{tProvider("inactiveDisabled")}</span>
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuCheckboxItem
                                                    checked={providerStatusFilters.includes("external")}
                                                    onCheckedChange={(checked) =>
                                                        setProviderStatusFilters((current) =>
                                                            toggleProviderStatusFilter(current, "external", checked === true),
                                                        )
                                                    }
                                                >
                                                    <Globe2 className="size-4 text-violet-600" />
                                                    <span className="whitespace-nowrap">{tProvider("externalProviders")}</span>
                                                </DropdownMenuCheckboxItem>
                                            </DropdownMenuGroup>
                                        </DropdownMenuSubContent>
                                    </DropdownMenuPortal>
                                </DropdownMenuSub>
                                <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                        <ShieldCheck className="size-4 text-muted-foreground" />
                                        <span className="whitespace-nowrap">{tProvider("dataPrivacy")}</span>
                                        <span className="ml-auto text-xs text-muted-foreground">{privacyFilter === "workspace" ? tProvider("workspace") : tProvider("custom")}</span>
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuPortal>
                                        <DropdownMenuSubContent className="w-80 rounded-md">
                                            <DropdownMenuGroup>
                                                <DropdownMenuCheckboxItem
                                                    checked={privacyFilter === "workspace"}
                                                    onCheckedChange={(checked) => checked && setPrivacyFilter("workspace")}
                                                >
                                                    <ShieldCheck className="size-4 text-emerald-600" />
                                                    <span className="whitespace-nowrap">{tProvider("respectWorkspaceSettings")}</span>
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuCheckboxItem
                                                    checked={privacyFilter === "zdr"}
                                                    onCheckedChange={(checked) => checked && setPrivacyFilter("zdr")}
                                                >
                                                    <Database className="size-4 text-blue-600" />
                                                    <span className="whitespace-nowrap">{tProvider("zeroDataRetentionOnly")}</span>
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuCheckboxItem
                                                    checked={privacyFilter === "no_training"}
                                                    onCheckedChange={(checked) => checked && setPrivacyFilter("no_training")}
                                                >
                                                    <GraduationCap className="size-4 text-amber-600" />
                                                    <span className="whitespace-nowrap">{tProvider("noTrainingInputs")}</span>
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuCheckboxItem
                                                    checked={privacyFilter === "all"}
                                                    onCheckedChange={(checked) => checked && setPrivacyFilter("all")}
                                                >
                                                    <CircleDot className="size-4 text-zinc-500" />
                                                    <span className="whitespace-nowrap">{tProvider("showAllPrivacyPolicies")}</span>
                                                </DropdownMenuCheckboxItem>
                                            </DropdownMenuGroup>
                                        </DropdownMenuSubContent>
                                    </DropdownMenuPortal>
                                </DropdownMenuSub>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    onClick={() => {
                                        setProviderStatusFilters(DEFAULT_PROVIDER_STATUS_FILTERS);
                                        setPrivacyFilter("workspace");
                                    }}
                                >
                                    <RotateCcw className="size-4 text-muted-foreground" />
                                    {tProvider("resetFilters")}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        {renderMobileSortMenu()}
                        <ModelPercentileSelect
                            value={selectedPercentile}
                            onChange={handlePercentileChange}
                            isLoading={isLoadingPercentile}
                            ariaLabel={tProvider("selectPercentile")}
                            className="min-w-0 flex-1 justify-center max-sm:h-10 sm:flex-none"
                        />
                    </div>
                ) : null}
            </div>
            <section className="space-y-4">
                {visibleOfferings.length > 0 ? (
                    <div className="space-y-2">
                        {shareFor ? <RoutingExplanation /> : null}
                        <div className="overflow-hidden rounded-md border border-zinc-200/80 bg-background dark:border-zinc-800">
                            <ScrollArea
                                className={cn(
                                    "w-full", "data-[overflows=true]:[&_[data-orientation=horizontal]]:h-2 data-[overflows=true]:[&_[data-orientation=horizontal]]:border-t-0 data-[overflows=true]:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:min-w-[var(--provider-table-scrollbar-thumb-width,2.5rem)] data-[overflows=true]:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:bg-zinc-400/70 data-[overflows=true]:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:transition-colors data-[overflows=true]:hover:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:bg-zinc-500/80 data-[overflows=true]:focus-within:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:bg-zinc-500/80 data-[overflows=true]:dark:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:bg-zinc-500/80 data-[overflows=true]:dark:hover:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:bg-zinc-400/90 data-[overflows=true]:dark:focus-within:[&_[data-orientation=horizontal]_[data-slot=scroll-area-thumb]]:bg-zinc-400/90 data-[overflows=true]:[&_[data-slot=scroll-area-viewport]]:pb-1.5 not-data-[overflows=true]:[&_[data-orientation=horizontal]]:hidden")}
                                keepScrollbarMounted
                                scrollBarOrientation="horizontal"
                                viewportRef={providerTableViewportRef}
                            >
								<Table
									className={cn(
										"table-auto sm:min-w-[var(--provider-table-min-width)] lg:min-w-full",
										// Let the metrics size to their content so Share doesn't push Uptime off screen.
										shareFor && "sm:[&_:is(th,td):not(:first-child)]:px-1 sm:[&_:is(th,td):last-child]:pr-3 sm:[&_th:not(:first-child)]:min-w-0 sm:[&_:is(col,th):not(:first-child)]:w-auto sm:[&_th_button]:gap-0.5",
										MOBILE_TABLE_BLOCK,
									)}
									style={{ "--provider-table-min-width": `${providerTableMinWidth}px` } as React.CSSProperties}
									wrapInContainer={false}
								>
									<colgroup className="max-sm:hidden">
										<col className={shareFor ? "w-60" : "w-72"} />
										{shareFor ? <col className="w-28" /> : null}
										{visiblePriceColumns.map((column) => (
											<col key={column.key} className="w-28" />
										))}
										<col className="w-24" />
										<col className="w-28" />
										<col className="w-32" />
									</colgroup>
									<TableHeader className="max-sm:hidden">
										<TableRow className="hover:bg-transparent">
											<TableHead className={cn("h-8 px-3 whitespace-nowrap", shareFor ? "min-w-60" : "min-w-[280px]")}>
												{renderTableSortHead(tProvider("provider"), "provider", "left")}
											</TableHead>
											{shareFor ? (
												<TableHead className="h-8 w-28 min-w-28 pl-2 pr-4 text-right whitespace-nowrap">
													{renderTableSortHead(tShare("column"), "share")}
												</TableHead>
											) : null}
											{visiblePriceColumns.map((column) => (
												<TableHead
													key={column.key}
													className="h-8 min-w-28 pl-2 pr-4 text-right whitespace-nowrap"
												>
													{renderTablePriceHead(column)}
												</TableHead>
											))}
											<TableHead className="h-8 w-24 min-w-24 pl-2 pr-4 text-right whitespace-nowrap">
												{renderTableSortHead(tProvider("latency"), "latency")}
											</TableHead>
											<TableHead className="h-8 w-28 min-w-28 pl-2 pr-4 text-right whitespace-nowrap">
												{renderTableSortHead(tProvider("throughput"), "throughput")}
											</TableHead>
											<TableHead className="h-8 w-32 min-w-32 pl-2 pr-4 text-right whitespace-nowrap">
												{renderTableSortHead(tProvider("uptime"), "uptime")}
											</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody className={MOBILE_TABLE_BLOCK}>
                                        {displayedOfferings.map(({ provider: prov, plan, isPrimary }, index) => {
                                            const providerId = prov.provider.api_provider_id;
                                            const runtimeStatsForTier = getProviderRuntimeStats(
											liveRuntimeStats,
											providerId,
											plan,
										);
                                            const isActive =
                                                activeInspectorSelection?.providerId === providerId &&
											(activeInspectorSelection.serviceTier ?? getProviderDefaultPlan(prov)) === plan;

                                            const row = !isPrimary ? (
											<ProviderServiceTierRow
												routingShare={shareFor?.(providerId, plan)}
												key={`${providerId}-${plan}`}
												provider={prov}
												plan={plan}
												pricingTimeMs={pricingTimeMs}
												priceColumns={visiblePriceColumns}
													navigationProviderIds={visibleProviders.map(
														(candidate) => candidate.provider.api_provider_id,
													)}
													isActive={isActive}
													runtimeStats={runtimeStatsForTier ?? null}
													showDisclosureGutter={isGroupedProviderView}
												/>
										) : (
											<ProviderCard
												routingShare={shareFor?.(providerId, plan)}
												key={`${providerId}-${plan}`}
												provider={prov}
												defaultPlan={plan}
												availablePlans={getProviderAvailablePlans(prov)}
												comparisonProviders={displayProviders}
												navigationProviders={visibleProviders}
												privacyIgnoredReasons={ignoredProviderReasons.get(providerId) ?? null}
												runtimeStats={runtimeStatsForTier ?? null}
												runtimeStatsByServiceTier={Object.fromEntries(
													getProviderAvailablePlans(prov).map((serviceTier) => [
														serviceTier,
														getProviderRuntimeStats(liveRuntimeStats, providerId, serviceTier) ?? null,
													]),
												)}
											routingStatus={routingHealth[providerId] ?? null}
											pricingTimeMs={pricingTimeMs}
											variantLabels={providerVariantLabelsById.get(providerId) ?? null}
											priceColumns={visiblePriceColumns}
												isLastVisible={index === displayedOfferings.length - 1}
												isSummaryActive={isActive}
												serviceTiersExpanded={expandedServiceTierProviderIds.has(providerId)}
												showServiceTierDisclosureGutter={isGroupedProviderView}
												onToggleServiceTiers={isGroupedProviderView ? () => toggleServiceTiers(providerId) : undefined}
											/>
										);
                                        return (
                                            <React.Fragment key={providerId + "-" + plan}>
                                                {index === firstVariantIndex ? (
													<ProviderRouteSeparator colSpan={tableColumnCount} />
                                                ) : null}
                                                {index === firstExternalIndex ? (
													<ProviderRouteSeparator colSpan={tableColumnCount} kind="external" />
                                                ) : null}
                                                {row}
                                            </React.Fragment>
                                        );
									})}
                                    </TableBody>
                                </Table>
                            </ScrollArea>
                        </div>
                    </div>
                ) : allProvidersHiddenByPrivacy ? (
                    <Empty className="rounded-lg border p-10">
                        <EmptyHeader>
                            <EmptyMedia variant="icon">
                                <Shield className="size-5" />
                            </EmptyMedia>
                            <EmptyTitle>{tPricingEmpty("allProvidersHiddenTitle")}</EmptyTitle>
                            <EmptyDescription>
                                {tPricingEmpty("allProvidersHiddenDescription")}
                            </EmptyDescription>
                        </EmptyHeader>
                        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                            <Button asChild type="button" variant="outline">
                                <Link href="/settings/privacy">{tPricingEmpty("updatePrivacySettings")}</Link>
                            </Button>
                            <Button
                                type="button"
                                variant="ghost"
                                onClick={() => setPrivacyFilter("all")}
                            >
                                {tProvider("showHiddenProviders")}
                            </Button>
                        </div>
                    </Empty>
                ) : hasApiProviders ? (
                    <Empty className="rounded-lg border p-8">
                        <EmptyHeader>
                            <EmptyMedia variant="icon">
                                <Shield className="size-5" />
                            </EmptyMedia>
                            <EmptyTitle>{tPricingEmpty("noVisibleProvidersTitle")}</EmptyTitle>
                            <EmptyDescription>
                                {tPricingEmpty("noVisibleProvidersDescription")}
                            </EmptyDescription>
                        </EmptyHeader>
                    </Empty>
                ) : (
                    emptyState ?? <Empty className="rounded-lg border p-8">
                        <EmptyHeader>
                            <EmptyMedia variant="icon">
                                <Server className="size-5" />
                            </EmptyMedia>
                            <EmptyTitle>{tPricingEmpty("noProvidersTitle")}</EmptyTitle>
                            <EmptyDescription>
                                {tPricingEmpty("noProvidersDescription")}
                            </EmptyDescription>
                        </EmptyHeader>
                    </Empty>
                )}
            </section>
        </div>
    );
}
