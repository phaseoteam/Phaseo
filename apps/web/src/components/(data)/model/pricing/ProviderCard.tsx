import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { formatUsdExact } from "@phaseo/app-kit/format";
import { currentCatalogDataPolicy, resolveRouteContract } from "@/lib/providers/catalogDataPolicy";
import { localizedWorkspacePolicyReason } from "@/i18n/workspace-policy-messages";
import { isThreeDAddon } from "@/lib/pricing/meters";
import { localizedPricingDisplayLabel } from "@/i18n/pricing-display";

import { ProviderRouteName } from "./ProviderRouteName";
import { ProviderRoutingHelp } from "./ProviderRoutingHelp";
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { resolveScopedZdr } from "@/components/(data)/model/pricing/zdr";
import { resolveRetention } from "@/components/(data)/model/pricing/providerRetention";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { getLocalizedDocsHref } from "@/lib/docs";
import { motion, useReducedMotion } from "motion/react";
import NumberFlow from "@number-flow/react";
import {
	ArrowUpRight,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	Clock3,
	FlaskConical,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TAP_TARGET_20 } from "@/lib/tapTargets";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import {
	ProviderInspectorSheet,
	ProviderInspectorSheetContent,
	ProviderInspectorSheetDescription,
	ProviderInspectorSheetHeader,
	ProviderInspectorSheetTitle,
} from "@/components/(data)/model/pricing/ProviderInspectorSheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TableCell, TableRow } from "@/components/ui/table";
import { RoutingShareCell } from "./ModelRoutingShare";
import {
	ImageGenSection,
	VideoGenSection,
	InputsSection,
	MeterRateRows,
	UpcomingPricingSection,
} from "@/components/(data)/model/pricing/sections";
import { buildParameterSupportSummary } from "@/components/(data)/model/pricing/ProviderModelParameters";
import {
	buildProviderSections,
	buildProviderTablePriceSummaryForColumn,
	type ProviderTablePriceColumn,
	type ProviderTablePriceSummary,
	type TokenTier,
	type TokenTriple,
} from "@/components/(data)/model/pricing/pricingHelpers";
import {
	MOBILE_BLOCK_ROW,
	MOBILE_FULL_CELL,
	MOBILE_NAME_CELL,
	MOBILE_ROW,
	MOBILE_STAT_CELL,
	getPriceColumnMobileLabel,
	MOBILE_PERF_ORDER,
	MOBILE_PERF_ROW_START,
	getMobilePriceCellClass,
	getMobilePriceColumnKeys,
} from "@/components/(data)/model/pricing/providerTableMobile";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import type { PricingRuntimeStats as ProviderRuntimeStats } from "./pricingRuntimeStats";
import type { ProviderRoutingStatus } from "@/lib/fetchers/models/getModelProviderRoutingHealth";
import { ProviderLiveRoutingIndicator, useLiveRouting } from "./ProviderLiveRouting";
import { Logo } from "@/components/Logo";
import ProviderInfoHoverIcons from "@/components/(data)/model/ProviderInfoHoverIcons";
import { isExternalListing } from "./providerRoutePresentation";
import PricingPlanSelect from "@/components/(data)/model/pricing/PricingPlanSelect";
import {
	backgroundWindowLabel,
	getServiceTierVisualPlan,
	isAsynchronousServiceTier,
	isBackgroundWindowPlan,
} from "@/lib/models/backgroundWindows";
import { getProviderServiceTierLabel } from "@/components/(data)/model/pricing/providerServiceTierLabel";
import {
	getBackgroundWindowDiscountPercents,
	getProviderModelScopeForPlan,
	getProviderPlanComparisonBase,
	getProviderPricingRulesForPlan,
	hasSelectedAlternativeServiceTier,
} from "@/components/(data)/model/pricing/providerPlanRouting";
import {
	formatProviderOfferDisplayName,
	resolveProviderDisplayName,
} from "@/lib/providers/providerOffers";
import {
	chooseGatewayStatus,
	resolveGatewayStatus,
} from "@/components/(data)/model/pricing/providerGatewayStatus";
import { summarizeProviderLifecycle } from "@/components/(data)/model/pricing/providerLifecycleStatus";
import {
	clearProviderInspector,
	dispatchProviderInspectorOpen,
	PROVIDER_INSPECTOR_CHANGE_EVENT,
	type ProviderInspectorChangeDetail,
} from "@/components/(data)/model/pricing/providerInspectorSync";
import type { WorkspacePolicyBlockedReason } from "@/lib/chat/effectivePolicy";
import {
	PROVIDER_STATUS_META,
	PROVIDER_STATUSES_DOCS_HREF,
	PROVIDER_STATUS_TRANSLATION_KEYS,
	ProviderByokOnlyHoverCard,
	ProviderPolicyBlockedHoverCard,
	ProviderStatusHoverCard,
} from "@/components/(data)/model/pricing/ProviderRowHoverCards";
import { ParameterHoverChip, mergeRouteParameterSpecs } from "@/components/(data)/model/pricing/ParameterHoverChip";
import {
	AttemptHealthBreakdown,
	ProviderUptimeCell,
	UptimeDayStrip,
	UptimeSparkline,
	formatPercent,
	getDisplayedUptimePct,
	getUptimeTrendPoints,
} from "./ProviderUptime";
import {
	type ProviderCopyTranslator,
	ProviderHourlyPerformance,
	type ProviderPerformanceMetricKey,
	type ProviderPerformancePoint,
	formatLatencySeconds,
	formatThroughputValue,
	getPerformanceMetricValue,
	hasPerformanceMetricValue,
} from "./ProviderHourlyPerformance";
import { derivePlanMultiplier, derivePricingMultiplier, formatPlanMultiplierLabel } from "./providerPricingMultipliers";
import {
	collectDiscountEntriesFromSections,
	formatDiscountBadge,
	getProviderTableDiscountBadge,
} from "./providerDiscounts";
import {
	PRICING_TIMEZONE_MODE_EVENT,
	PRICING_TIMEZONE_MODE_KEY,
	type PricingTimezoneMode,
	formatPricingWindowDays,
	formatPricingWindowRange,
	getPricingTimezoneModeSnapshot,
	getServerPricingTimezoneModeSnapshot,
	isUtcTimeWindowActiveNow,
	subscribeToPricingTimezoneMode,
} from "./pricingTimeWindows";
import { renderCompactTierSummary, renderSecondaryTierSummary, renderTablePriceSummary } from "./ProviderTierSummary";
import { writeClipboardText } from "@/lib/clipboard";

export { getProviderTableDiscountBadge } from "./providerDiscounts";

export {
	ProviderUptimeCell,
	ProviderUptimeHoverContent,
	UptimeDayStrip,
	UptimeKey,
	UptimeSparkline,
	getUptimeTrendPoints,
} from "./ProviderUptime";
export type { UptimeTrendPoint } from "./ProviderUptime";

const PROVIDER_SHEET_DOCS = {
	serviceTier: "https://phaseo.app/docs/v1/guides/service-tiers",
	pricing: "https://phaseo.app/docs/v1/exploring/pricing-performance",
	performance: "https://phaseo.app/docs/v1/exploring/pricing-performance",
	routing: "https://phaseo.app/docs/v1/guides/routing-and-fallbacks",
	dataRetention:
		"https://phaseo.app/docs/v1/cookbook/route-only-to-eu-or-zdr-providers",
} as const;
const PROVIDER_INSPECTOR_STATE_KEY = "__aiStatsOpenProviderInspectorId";
const PROVIDER_INSPECTOR_SUPPRESS_ANIMATION_KEY =
	"__aiStatsSuppressProviderInspectorAnimationForId";
const PROVIDER_INSPECTOR_RECENTLY_CLOSED_ID_KEY =
	"__aiStatsRecentlyClosedProviderInspectorId";
const PROVIDER_INSPECTOR_RECENTLY_CLOSED_AT_KEY =
	"__aiStatsRecentlyClosedProviderInspectorAt";
const PROVIDER_INSPECTOR_LAST_OPEN_ID_KEY =
	"__aiStatsLastOpenProviderInspectorId";
const PROVIDER_INSPECTOR_LAST_OPEN_AT_KEY =
	"__aiStatsLastOpenProviderInspectorAt";

declare global {
	interface Window {
		[PROVIDER_INSPECTOR_STATE_KEY]?: string | null;
		[PROVIDER_INSPECTOR_SUPPRESS_ANIMATION_KEY]?: string | null;
		[PROVIDER_INSPECTOR_RECENTLY_CLOSED_ID_KEY]?: string | null;
		[PROVIDER_INSPECTOR_RECENTLY_CLOSED_AT_KEY]?: number | null;
		[PROVIDER_INSPECTOR_LAST_OPEN_ID_KEY]?: string | null;
		[PROVIDER_INSPECTOR_LAST_OPEN_AT_KEY]?: number | null;
	}
}

function ProviderSheetSectionLink({
	href,
	children,
	className,
}: {
	href: string;
	children: React.ComponentProps<typeof Link>["children"];
	className?: string;
}) {
	return (
		<Link
			href={href}
			target="_blank"
			rel="noreferrer"
			className={cn(
				"group inline-flex items-center gap-1.5 text-foreground underline decoration-transparent underline-offset-4 transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
				className,
			)}
		>
			{children}
			<ArrowUpRight
				aria-hidden="true"
				className="size-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
			/>
		</Link>
	);
}

export function getPricingPlanTranslationKey(plan: string): string | null {
	switch (plan) {
		case "standard":
			return "tierStandard";
		case "free":
			return "tierFree";
		case "batch":
			return "tierBatch";
		case "flex":
			return "tierFlex";
		case "priority":
			return "tierFast";
		case "ultrafast":
			return "tierUltrafast";
		default:
			return isBackgroundWindowPlan(plan) ? "tierBackgroundWindow" : null;
	}
}

/** Values for a plan's label; background windows name their window, e.g. "Flex 2h". */
export function getPricingPlanTranslationValues(plan: string): Record<string, string> | undefined {
	const window = backgroundWindowLabel(plan);
	return window ? { window } : undefined;
}

function getPerformanceMetricNumberFlowProps(
	metric: ProviderPerformanceMetricKey,
	value: number,
): { value: number; suffix: string; format?: React.ComponentProps<typeof NumberFlow>["format"] } {
	switch (metric) {
		case "latency": {
			const seconds = value / 1000;
			return {
				value: seconds,
				suffix: " s",
				format: {
					minimumFractionDigits: seconds >= 10 ? 1 : 2,
					maximumFractionDigits: seconds >= 10 ? 1 : 2,
				},
			};
		}
		case "throughput":
			return {
				value,
				suffix: " tps",
				format: {
					minimumFractionDigits: value >= 100 ? 0 : 1,
					maximumFractionDigits: value >= 100 ? 0 : 1,
				},
			};
		case "uptime":
			return {
				value,
				suffix: "%",
				format: { minimumFractionDigits: 1, maximumFractionDigits: 1 },
			};
	}
}

function ProviderPerformanceMetricValue({
	metric,
	value,
}: {
	metric: ProviderPerformanceMetricKey;
	value: number | null;
}) {
	const locale = useLocale();
	const valueClassName = "inline-flex min-h-5 min-w-[4rem] items-baseline";
	if (!hasPerformanceMetricValue(metric, value)) return <span className={valueClassName}>--</span>;
	const numberFlowProps = getPerformanceMetricNumberFlowProps(metric, value);
	return (
		<span className={valueClassName}>
			<NumberFlow locales={locale} value={numberFlowProps.value} format={numberFlowProps.format} />
			<span>{numberFlowProps.suffix}</span>
		</span>
	);
}

/** "131,072 tokens": token limits in full in the provider details, in the reader's language. */
function formatTokenLimit(value: number | null | undefined, tokens: (count: number) => string): string {
	if (value == null || !Number.isFinite(value) || value <= 0) return "--";
	return tokens(value);
}


function formatPolicyValue(
	value: string | boolean | null | undefined,
	labels: { yes: string; no: string; unknown: string },
	tx: ProviderCopyTranslator,
): string {
	if (typeof value === "boolean") return value ? labels.yes : labels.no;
	const normalized = String(value ?? "").trim();
	if (!normalized || normalized.toLowerCase() === "unknown") return labels.unknown;
	const keys: Record<string, string> = { private: "Catalogue.modelDetail.providerInfo.policyTiers.private", safety: "Catalogue.modelDetail.providerInfo.policyTiers.safety", logs: "Catalogue.modelDetail.providerInfo.policyTiers.logs", trains: "Catalogue.modelDetail.providerInfo.policyTiers.trains", provider_managed: "Catalogue.modelDetail.providerInfo.residencyModes.providerManaged", customer_selectable: "Catalogue.modelDetail.providerInfo.residencyModes.customerSelectable", account_selected: "Catalogue.modelDetail.providerInfo.residencyModes.accountSelected" };
	return keys[normalized.toLowerCase()] ? tx(keys[normalized.toLowerCase()] as never) : normalized;
}

const DATA_POLICY_FIELDS = [
	"tier",
	"confidence",
	"zdrEligibility",
	"zeroDataRetention",
	"retentionMode",
	"retentionDays",
] as const;

function dataPoliciesMatch(
	a: NonNullable<ProviderPricing["provider_models"][number]["data_policy"]>,
	b: NonNullable<ProviderPricing["provider_models"][number]["data_policy"]>,
): boolean {
	return DATA_POLICY_FIELDS.every((field) => (a[field] ?? null) === (b[field] ?? null));
}

function getPlanTheme(plan: string) {
	switch (getServiceTierVisualPlan(plan)) {
		case "free":
			return {
				accent: "text-emerald-700 dark:text-emerald-300",
				discountBorder: "border-emerald-400",
				discountText: "text-emerald-900 dark:text-emerald-100",
				discountStrong: "text-emerald-700 dark:text-emerald-300",
				discountMuted: "text-emerald-800/80 dark:text-emerald-200/80",
			};
		case "batch":
			return {
				accent: "text-orange-700 dark:text-orange-300",
				discountBorder: "border-orange-400",
				discountText: "text-orange-900 dark:text-orange-100",
				discountStrong: "text-orange-700 dark:text-orange-300",
				discountMuted: "text-orange-800/80 dark:text-orange-200/80",
			};
		case "flex":
			return {
				accent: "text-sky-700 dark:text-sky-300",
				discountBorder: "border-sky-400",
				discountText: "text-sky-900 dark:text-sky-100",
				discountStrong: "text-sky-700 dark:text-sky-300",
				discountMuted: "text-sky-800/80 dark:text-sky-200/80",
			};
		case "priority":
			return {
				accent: "text-violet-700 dark:text-violet-300",
				discountBorder: "border-violet-400",
				discountText: "text-violet-900 dark:text-violet-100",
				discountStrong: "text-violet-700 dark:text-violet-300",
				discountMuted: "text-violet-800/80 dark:text-violet-200/80",
			};
		case "ultrafast":
			return {
				accent: "text-fuchsia-700 dark:text-fuchsia-300",
				discountBorder: "border-fuchsia-400",
				discountText: "text-fuchsia-900 dark:text-fuchsia-100",
				discountStrong: "text-fuchsia-700 dark:text-fuchsia-300",
				discountMuted: "text-fuchsia-800/80 dark:text-fuchsia-200/80",
			};
		default:
			return {
				accent: "text-zinc-700 dark:text-zinc-200",
				discountBorder: "border-emerald-400",
				discountText: "text-emerald-900 dark:text-emerald-100",
				discountStrong: "text-emerald-700 dark:text-emerald-300",
				discountMuted: "text-emerald-800/80 dark:text-emerald-200/80",
			};
	}
}

function formatMeterLabel(meter: string): string {
	return String(meter ?? "");
}

function getBillingTimestampBasisMessageKey(value: string | null | undefined):
	| "billingProviderAccept"
	| "billingCompletion"
	| "billingRequestStart" {
	switch (value) {
		case "provider_accept":
			return "billingProviderAccept";
		case "completion":
			return "billingCompletion";
		case "request_start":
			return "billingRequestStart";
		default:
			return "billingRequestStart";
	}
}

function formatRuleUnitLabel(rule: ProviderPricing["pricing_rules"][number], locale: string, tx: ProviderCopyTranslator): string {
 const rawUnit = String(rule.unit ?? "").trim().toLowerCase();
 const unit = rawUnit === "call" ? "request" : rawUnit || "unit";
 const quantity = Number(rule.unit_size ?? 1);
 const key = "Catalogue.modelDetail.pricing." + (quantity === 1 ? "unitsSingular." : "units.") + unit;
 const unitLabel = tx.has(key as never) ? tx(key as never) : unit === "unit" ? tx("Catalogue.organisations.unitGeneric" as never) : unit;
 return tx("Common.ui.providerCardCopy.perQuantityUnit" as never, ({ quantity: quantity.toLocaleString(locale, { notation: "compact", maximumFractionDigits: 1 }), unit: unitLabel }) as never);
}

function formatRequestMeterTitle(meter: string | null | undefined, requests: string): string {
	return meter || requests;
}

function formatRequestMeterUnit(
	unitLabel: string | null | undefined,
	requestLabels: { singular: string; plural: string },
	locale: string,
): string {
	if (!unitLabel) return `/ ${requestLabels.singular}`;
	if (/^per request$/i.test(unitLabel)) return `/ ${requestLabels.singular}`;
	const match = unitLabel.match(/^per\s+([\d,]+)\s+requests?$/i);
	if (!match) return unitLabel.replace(/^per\s+/i, "/ ");
	return `/ ${Number(match[1].replace(/,/g, "")).toLocaleString(locale, { notation: "compact", maximumFractionDigits: 1 })} ${requestLabels.plural}`;
}

function formatLeavingDate(
	value: string,
	formatCalendarDate: ReturnType<typeof useDisplayFormatters>["calendarDate"]
): string {
	return formatCalendarDate(value);
}

function parseRuleConditionValues(value: unknown): string[] {
	if (Array.isArray(value)) return value.map((v) => String(v));
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
			try {
				const parsed = JSON.parse(trimmed.replace(/''/g, '"'));
				if (Array.isArray(parsed)) return parsed.map((v) => String(v));
			} catch {
				return trimmed
					.slice(1, -1)
					.split(",")
					.map((v) => v.replace(/['"]/g, "").trim())
					.filter(Boolean);
			}
		}
		return [trimmed.replace(/['"]/g, "")];
	}
	if (typeof value === "number" || typeof value === "boolean") {
		return [String(value)];
	}
	return [];
}

function formatDiscountTimeRemaining(
	value: string | null | undefined,
	labels: {
		endingNow: string;
		endsInDaysHours: (days: number, hours: number) => string;
		endsInHours: (hours: number) => string;
	},
): string | null {
	if (!value) return null;
	const end = new Date(value).getTime();
	if (Number.isNaN(end)) return null;
	const diff = end - Date.now();
	if (diff <= 0) return labels.endingNow;
	const hours = Math.floor(diff / (1000 * 60 * 60));
	const days = Math.floor(hours / 24);
	const remHours = hours % 24;
	if (days > 0) return labels.endsInDaysHours(days, remHours);
	return labels.endsInHours(Math.max(remHours, 1));
}

type PrivacyReasonMessageKey =
	| "privacyAccountBlocked"
	| "privacyAccountAllowlist"
	| "privacyWorkspaceBlocked"
	| "privacyWorkspaceAllowlist"
	| "privacyZdrRequired"
	| "privacyFreeTrainingDisabled"
	| "privacyPaidTrainingDisabled";

function getPrivacyReasonMeta(reason: string): {
	messageKey: PrivacyReasonMessageKey;
	href: string;
} | null {
	const messageKeyByReason: Record<string, PrivacyReasonMessageKey> = {
		"Blocked by account provider restrictions": "privacyAccountBlocked",
		"Not in account provider allowlist": "privacyAccountAllowlist",
		"Blocked by workspace provider restrictions": "privacyWorkspaceBlocked",
		"Not in workspace provider allowlist": "privacyWorkspaceAllowlist",
		"Does not meet workspace ZDR-only requirement": "privacyZdrRequired",
		"Free training-on-inputs endpoints are disabled in workspace privacy settings": "privacyFreeTrainingDisabled",
		"Paid training-on-inputs endpoints are disabled in workspace privacy settings": "privacyPaidTrainingDisabled",
	};
	const messageKey = messageKeyByReason[reason];
	return messageKey ? { messageKey, href: "/settings/privacy" } : null;
}

function parseRuleAudioMode(value: unknown): "with-audio" | "without-audio" | null {
	const values = parseRuleConditionValues(value);
	const parsed = values
		.map((raw) => raw.trim().toLowerCase())
		.map((v) => {
			if (["true", "1", "yes", "enabled", "t", "on"].includes(v)) return true;
			if (["false", "0", "no", "disabled", "f", "off"].includes(v)) return false;
			return null;
		})
		.filter((v): v is boolean => v !== null);
	if (!parsed.length) return null;
	const hasTrue = parsed.includes(true);
	const hasFalse = parsed.includes(false);
	if (hasTrue && !hasFalse) return "with-audio";
	if (hasFalse && !hasTrue) return "without-audio";
	return null;
}

export { PROVIDER_STATUS_META };

export default function ProviderCard({
	routingShare,
	provider,
	defaultPlan,
	availablePlans,
	comparisonProviders,
	navigationProviders,
	privacyIgnoredReasons,
	workspacePolicyBlockedReasons,
	runtimeStats,
	runtimeStatsByServiceTier,
	routingStatus,
	pricingTimeMs,
	displayNameOverride,
	variantLabels,
	priceColumns,
	isLastVisible = false,
	serviceTiersExpanded = false,
	showServiceTierDisclosureGutter = false,
	onToggleServiceTiers,
	isSummaryActive,
}: {
	provider: ProviderPricing;
	defaultPlan: string;
	availablePlans: string[];
	comparisonProviders: ProviderPricing[];
	navigationProviders: ProviderPricing[];
	privacyIgnoredReasons?: string[] | null;
	workspacePolicyBlockedReasons?: WorkspacePolicyBlockedReason[] | null;
	runtimeStats: ProviderRuntimeStats | null;
	runtimeStatsByServiceTier?: Record<string, ProviderRuntimeStats | null>;
	routingStatus: ProviderRoutingStatus | null;
	pricingTimeMs: number;
	displayNameOverride?: string | null;
	variantLabels?: string[] | null;
	priceColumns: ProviderTablePriceColumn[];
	routingShare?: number | null;
	isLastVisible?: boolean;
	serviceTiersExpanded?: boolean;
	showServiceTierDisclosureGutter?: boolean;
	onToggleServiceTiers?: () => void;
	isSummaryActive?: boolean;
}) {
	const tx = useTranslations();
	// The provider catalogue's "{count, number} tokens", which the model page already loads.
	const tokenCount = (count: number) => tx("SettingsUI.providerCatalogCopy.tokens", { count });
	const tPolicy = useTranslations("Common.ui.localisationGaps");
	const tProvider = useTranslations("Catalogue.modelDetail.providerTable");
	const tQuickstart = useTranslations("Catalogue.models.detail.quickstart");
	const tModelActions = useTranslations("Catalogue.models.detail.actions");
	const tSections = useTranslations("Catalogue.modelDetail.sections");
	const tPerformance = useTranslations("Catalogue.modelDetail.performance");
	const tPricing = useTranslations("Catalogue.modelDetail.pricing");
	const locale = useLocale();
	const localizePricingLabel = (value: string | null | undefined) => localizedPricingDisplayLabel(value, locale, tx);
	const localizePricingMeter = (meter: string | null | undefined, fallback: string) => {
		const key = `meters.${String(meter ?? "").trim()}`;
		return tPricing.has(key as never) ? tPricing(key as never) : fallback;
	};
	const format = useDisplayFormatters();
	const [selectedPlan, setSelectedPlan] = useState(defaultPlan);
	const [expanded, setExpanded] = useState(false);
	const reduceMotion = useReducedMotion();
	const [disableInspectorAnimation, setDisableInspectorAnimation] = useState(false);
	const [inspectorNavigationProviderIds, setInspectorNavigationProviderIds] = useState<string[] | null>(null);
	const [copiedInspectorValue, setCopiedInspectorValue] = useState<string | null>(null);
	const [activePerformanceMetric, setActivePerformanceMetric] =
		useState<ProviderPerformanceMetricKey>("uptime");
	const [hoveredPerformancePoint, setHoveredPerformancePoint] =
		useState<ProviderPerformancePoint | null>(null);
	const handlePerformancePointHover = (point: ProviderPerformancePoint) => {
		setHoveredPerformancePoint(point);
	};
	const handlePerformancePointLeave = () => {
		setHoveredPerformancePoint(null);
	};
	const handlePerformanceMetricChange = (metric: ProviderPerformanceMetricKey) => {
		setActivePerformanceMetric(metric);
		handlePerformancePointLeave();
	};
	const pricingTimezoneMode = useSyncExternalStore(
		subscribeToPricingTimezoneMode,
		getPricingTimezoneModeSnapshot,
		getServerPricingTimezoneModeSnapshot,
	);
	const inspectorAnimationResetRef = useRef<number | null>(null);
	const inspectorStateClearRef = useRef<number | null>(null);
	const inspectorProviderId = provider.provider.api_provider_id;

	useEffect(() => {
		if (availablePlans.includes(selectedPlan)) return;
		setSelectedPlan(defaultPlan);
	}, [availablePlans, defaultPlan, selectedPlan]);

	useEffect(() => {
		setSelectedPlan(defaultPlan);
	}, [defaultPlan]);

	const updatePricingTimezoneMode = (mode: PricingTimezoneMode) => {
		window.localStorage.setItem(PRICING_TIMEZONE_MODE_KEY, mode);
		window.dispatchEvent(new CustomEvent(PRICING_TIMEZONE_MODE_EVENT, { detail: mode }));
	};

	useEffect(() => {
		const handleOpen = (event: Event) => {
			const detail = (event as CustomEvent<ProviderInspectorChangeDetail>).detail;
			const providerId = detail?.providerId;
			if (!providerId) {
				setExpanded(false);
				return;
			}
			setInspectorNavigationProviderIds(
				detail.navigationProviderIds?.length ? detail.navigationProviderIds : null,
			);
			const isTargetProvider = providerId === inspectorProviderId;
			if (inspectorStateClearRef.current !== null) {
				window.clearTimeout(inspectorStateClearRef.current);
				inspectorStateClearRef.current = null;
			}
			const isProviderSwap =
				typeof window !== "undefined" &&
				Boolean(window[PROVIDER_INSPECTOR_STATE_KEY]) &&
				window[PROVIDER_INSPECTOR_STATE_KEY] !== providerId;
			const lastOpenProviderId = window[PROVIDER_INSPECTOR_LAST_OPEN_ID_KEY] ?? null;
			const lastOpenAt = window[PROVIDER_INSPECTOR_LAST_OPEN_AT_KEY] ?? null;
			const isImmediateProviderChange =
				lastOpenProviderId &&
				lastOpenProviderId !== providerId &&
				typeof lastOpenAt === "number" &&
				Date.now() - lastOpenAt < 1500;
			const shouldDisableAnimation = Boolean(
				detail?.disableAnimation || isProviderSwap || isImmediateProviderChange,
			);
			if (isTargetProvider && shouldDisableAnimation) {
				if (inspectorAnimationResetRef.current !== null) {
					window.clearTimeout(inspectorAnimationResetRef.current);
				}
				document.documentElement.dataset.providerInspectorSwitching = "true";
				window.setTimeout(() => {
					if (document.documentElement.dataset.providerInspectorSwitching === "true") {
						delete document.documentElement.dataset.providerInspectorSwitching;
					}
				}, 250);
				setDisableInspectorAnimation(true);
				inspectorAnimationResetRef.current = window.setTimeout(() => {
					setDisableInspectorAnimation(false);
					inspectorAnimationResetRef.current = null;
				}, 250);
			}
			if (isTargetProvider) {
				setHoveredPerformancePoint(null);
				setSelectedPlan(
					detail.serviceTier && availablePlans.includes(detail.serviceTier)
						? detail.serviceTier
						: defaultPlan,
				);
				window[PROVIDER_INSPECTOR_STATE_KEY] = providerId;
				window[PROVIDER_INSPECTOR_LAST_OPEN_ID_KEY] = providerId;
				window[PROVIDER_INSPECTOR_LAST_OPEN_AT_KEY] = Date.now();
			}
			setExpanded(isTargetProvider);
		};

		window.addEventListener(PROVIDER_INSPECTOR_CHANGE_EVENT, handleOpen);
		return () => {
			window.removeEventListener(PROVIDER_INSPECTOR_CHANGE_EVENT, handleOpen);
			if (inspectorAnimationResetRef.current !== null) {
				window.clearTimeout(inspectorAnimationResetRef.current);
			}
			if (inspectorStateClearRef.current !== null) {
				window.clearTimeout(inspectorStateClearRef.current);
			}
		};
	}, [inspectorProviderId]);

	const sec = useMemo(
		() => buildProviderSections(provider, selectedPlan, pricingTimeMs),
		[pricingTimeMs, provider, selectedPlan]
	);
	const tablePlan = defaultPlan;
	const isCustomerManagedPricing = provider.provider_models.some((model) => model.id.startsWith("private-model:"));
	const tableSec = useMemo(
		() => buildProviderSections(provider, tablePlan, pricingTimeMs),
		[pricingTimeMs, provider, tablePlan],
	);
	const tableDerivedPricingMultiplier = useMemo(
		() =>
			derivePricingMultiplier({
				provider,
				comparisonProviders,
				selectedPlan: tablePlan,
				nowMs: pricingTimeMs,
			}),
		[comparisonProviders, pricingTimeMs, provider, tablePlan],
	);
	const planComparisonBase = getProviderPlanComparisonBase(
		availablePlans,
		defaultPlan,
	);
	const planMultiplierLabels = useMemo(() => {
		const nowMs = pricingTimeMs;
		const labels: Record<string, string | null> = {};
		for (const plan of availablePlans) {
			if (plan === planComparisonBase) {
				labels[plan] = null;
				continue;
			}
			labels[plan] = formatPlanMultiplierLabel(
				derivePlanMultiplier({
					provider,
					basePlan: planComparisonBase,
					targetPlan: plan,
					nowMs,
				}),
			);
		}
		return labels;
	}, [availablePlans, planComparisonBase, pricingTimeMs, provider]);
	const selectedVisualPlan = getServiceTierVisualPlan(selectedPlan);
	const pricingComparisonAccent =
		selectedVisualPlan === "batch" ||
		selectedVisualPlan === "flex" ||
		selectedVisualPlan === "free" ||
		selectedVisualPlan === "priority" ||
		selectedVisualPlan === "ultrafast"
			? selectedVisualPlan
			: null;

	const now = new Date(pricingTimeMs);

	const planRules = getProviderPricingRulesForPlan(provider, selectedPlan);
	const hasPlanPricing = planRules.length > 0;
	const providerModelsInScope = getProviderModelScopeForPlan(
		provider,
		selectedPlan,
	);
	const lifecycleStatus = summarizeProviderLifecycle(providerModelsInScope);
	const providerAvailability = lifecycleStatus.providerAvailability
		? {
				label: tSections(
					`providerLifecycle.availability.${lifecycleStatus.providerAvailability.key}.label` as never,
				),
				description: tSections(
					`providerLifecycle.availability.${lifecycleStatus.providerAvailability.key}.description` as never,
				),
			}
		: null;
	const phaseoIntegration = lifecycleStatus.phaseo
		? {
				label: tSections(
					`providerLifecycle.phaseo.${lifecycleStatus.phaseo.key}.label` as never,
				),
				description: tSections(
					`providerLifecycle.phaseo.${lifecycleStatus.phaseo.key}.description` as never,
				),
			}
		: null;
	const tableProviderModelsInScope = getProviderModelScopeForPlan(
		provider,
		tablePlan,
	);

	const leavingSoonProviderModel = providerModelsInScope
		.filter((providerModel) => {
			if (!providerModel.effective_to) return false;
			const to = new Date(providerModel.effective_to).getTime();
			return to > now.getTime();
		})
		.sort(
			(a, b) =>
				new Date(a.effective_to!).getTime() - new Date(b.effective_to!).getTime(),
		)[0];

	const resolvedGatewayStatuses = providerModelsInScope.map((providerModel) =>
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
		})
	);
	const statusKey = chooseGatewayStatus(resolvedGatewayStatuses);
	const statusMeta = PROVIDER_STATUS_META[statusKey] ?? PROVIDER_STATUS_META.not_listed;
	const statusIcon = statusMeta.icon;
	const statusClass = cn("h-3.5 w-3.5", statusMeta.iconClass);
	const statusLabel = tProvider(PROVIDER_STATUS_TRANSLATION_KEYS[statusKey].label as never);
	const liveRouting = useLiveRouting(routingStatus, statusKey);
	const statusEndsOn = statusKey === "active" && leavingSoonProviderModel?.effective_to
		? formatLeavingDate(leavingSoonProviderModel.effective_to, format.calendarDate)
		: null;
	const isComingSoonProvider = statusKey === "coming_soon";
	const isInternalTestingProvider = statusKey === "internal_testing";
	const tableLeavingSoonProviderModel = tableProviderModelsInScope
		.filter((providerModel) => {
			if (!providerModel.effective_to) return false;
			const to = new Date(providerModel.effective_to).getTime();
			return to > now.getTime();
		})
		.sort(
			(a, b) =>
				new Date(a.effective_to!).getTime() - new Date(b.effective_to!).getTime(),
		)[0];
	const tableResolvedGatewayStatuses = tableProviderModelsInScope.map((providerModel) =>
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
		})
	);
	const tableStatusKey = chooseGatewayStatus(tableResolvedGatewayStatuses);
	const tableStatusEndsOn = tableStatusKey === "active" && tableLeavingSoonProviderModel?.effective_to
		? formatLeavingDate(tableLeavingSoonProviderModel.effective_to, format.calendarDate)
		: null;
	const privacyReasonMeta = (privacyIgnoredReasons ?? []).map((reason) => {
		const reasonMeta = getPrivacyReasonMeta(reason);
		return {
			reason,
			meta: reasonMeta
				? {
						label: tSections(reasonMeta.messageKey),
						href: reasonMeta.href,
						linkLabel: tSections("reviewPrivacySettings"),
					}
				: null,
		};
	});
	const isWorkspacePrivacyBlocked = (privacyIgnoredReasons ?? []).some((reason) =>
		reason.includes("workspace") || reason.includes("ZDR-only"),
	) || Boolean(workspacePolicyBlockedReasons?.length);

	const isFreePlan = selectedPlan === "free";
	const textInputs = sec.mediaInputs?.filter((r) => r.mod === "text") ?? [];
	const audioInputs = sec.mediaInputs?.filter((r) => r.mod === "audio") ?? [];
	const imageInputs = sec.mediaInputs?.filter((r) => r.mod === "image") ?? [];
	const videoInputs = sec.mediaInputs?.filter((r) => r.mod === "video") ?? [];
	const upcomingFor = (
		sectionKey:
			| "textTokens"
			| "requests"
			| "textInputs"
			| "audioInputs"
			| "imageInputs"
			| "videoInputs"
			| "imageTokens"
			| "imageGen"
			| "audioTokens"
			| "videoTokens"
			| "embeddingTokens"
			| "decisionTokens"
			| "videoGen"
			| "other"
	) => sec.upcomingChanges?.filter((change) => change.sectionKey === sectionKey) ?? [];
	const textProviderModels = providerModelsInScope.filter(
		(pm) => pm.endpoint === "text.generate"
	);
	const maxFrom = (values: Array<number | null | undefined>) => {
		const nums = values.filter(
			(v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0
		);
		return nums.length ? Math.max(...nums) : null;
	};
	const maxOutputTokens = maxFrom(
		textProviderModels.map((pm) => pm.max_output_tokens)
	);
	const maxContextTokens = maxFrom(
		textProviderModels.map((pm) => pm.context_length)
	);
	const capacityMetrics = [
			maxContextTokens !== null
				? {
						key: "totalContext",
						label: tSections("totalContext"),
						value: formatTokenLimit(maxContextTokens, tokenCount),
				}
				: null,
			maxOutputTokens !== null
				? {
						key: "maxOutput",
						label: tSections("maxOutput"),
						value: formatTokenLimit(maxOutputTokens, tokenCount),
				}
				: null,
		].filter(
			(
				metric
			): metric is {
				key: string;
				label: string;
				value: string;
			} => Boolean(metric)
		);
	type TokenMetricTile = {
		key: string;
		title: string;
		groupTitle?: string | null;
		tiers?: TokenTier[];
		unitLabel?: string;
	};
	const createTokenTiles = (
		modalityLabel: string,
		modalityKey: "text" | "audio" | "image" | "video" | "decisions",
		triple: TokenTriple | undefined,
	): TokenMetricTile[] => {
		if (!triple) return [];
		const sections: Array<{
			key: string;
			title: string;
			tiers: TokenTier[];
		}> = [
			{
				key: `${modalityKey}-input`,
				title: `${modalityLabel} ${tSections("input")}`,
				tiers: triple.in,
			},
			{
				key: `${modalityKey}-output`,
				title: `${modalityLabel} ${tSections("output")}`,
				tiers: triple.out,
			},
			{
				key: `${modalityKey}-cache-read`,
				title: `${modalityLabel} ${tSections("cacheReads")}`,
				tiers: triple.cached,
			},
			{
				key: `${modalityKey}-cache-write`,
				title: `${modalityLabel} ${tSections("cacheWrites")}`,
				tiers: triple.write,
			},
		];
		return sections
			.filter((section) => section.tiers.length > 0)
			.map((section) => ({
				key: section.key,
				title: section.title.replace(`${modalityLabel} `, ""),
				groupTitle: modalityLabel,
				tiers: section.tiers,
				unitLabel: tPricing("perMillionTokens"),
			}));
	};
	const createEmbeddingTiles = (triple: TokenTriple | undefined): TokenMetricTile[] => {
		if (!triple) return [];
		const directions = [
			{ key: "input", suffix: ` ${tSections("input")}`, tiers: triple.in },
			{ key: "output", suffix: ` ${tSections("output")}`, tiers: triple.out },
			{ key: "cache-read", suffix: ` ${tSections("cacheReads")}`, tiers: triple.cached },
			{ key: "cache-write", suffix: ` ${tSections("cacheWrites")}`, tiers: triple.write },
		] as const;

		return directions.flatMap((direction) =>
			direction.tiers.map((tier, index) => {
				const source = tier.label && tier.label !== "All usage" ? localizePricingLabel(tier.label) : tSections("embedding");
				return {
					key: `embeddings-${direction.key}-${source}-${index}`,
					title: `${source}${direction.suffix}`,
					groupTitle: tSections("embeddings"),
					tiers: [{ ...tier, label: "All usage" }],
					unitLabel: tPricing("perMillionTokens"),
				};
			}),
		);
	};
	const tokenMetricTiles = [
		...createTokenTiles(tSections("text"), "text", sec.textTokens),
		...createTokenTiles(tModelActions("decisions"), "decisions", sec.decisionTokens),
		...createEmbeddingTiles(sec.embeddingTokens),
		...createTokenTiles(tSections("audio"), "audio", sec.audioTokens),
		...createTokenTiles(tSections("image"), "image", sec.imageTokens),
		...createTokenTiles(tSections("video"), "video", sec.videoTokens),
	];
	const allTokenMetricGroups = Array.from(
		tokenMetricTiles.reduce((groups, tile) => {
			const label = tile.groupTitle ?? tx("Common.ui.metrics.tokens" as never);
			const entries = groups.get(label) ?? [];
			entries.push(tile);
			groups.set(label, entries);
			return groups;
		}, new Map<string, TokenMetricTile[]>()),
	).map(([label, tiles]) => ({
		label,
		tiles,
	}));
	const tokenMetricGroups = allTokenMetricGroups.map(({ label, tiles }) => {
		const primaryTiles = tiles.filter((tile) => !tile.key.endsWith("-cache-write")).slice(0, 3);
		return { label, tiles: primaryTiles, columns: primaryTiles.length };
	}).filter((group) => group.tiles.length > 0);
	const primaryTokenKeys = new Set(tokenMetricGroups.flatMap((group) => group.tiles.map((tile) => tile.key)));
	const additionalTokenMetricTiles = allTokenMetricGroups.flatMap(({ label, tiles }) =>
		tiles.filter((tile) => !primaryTokenKeys.has(tile.key)).map((tile) => ({ ...tile, groupTitle: label })),
	);
	const infoScope = providerModelsInScope;
	const tableInfoScope = tableProviderModelsInScope;
	const providerModelSlugs = infoScope.map((pm) => pm.provider_model_slug);
	const providerApiModelIds = infoScope.map((pm) => pm.model_id);
	const canonicalModelId = providerApiModelIds.find(
		(modelId) => typeof modelId === "string" && modelId.trim().length > 0,
	)?.trim();
	const providerQualifiedModelId = canonicalModelId
		? `${sec.providerId}:${canonicalModelId}`
		: null;
	const tableProviderModelSlugs = tableInfoScope.map((pm) => pm.provider_model_slug);
	const tableProviderApiModelIds = tableInfoScope.map((pm) => pm.model_id);
	const videoAudioRuleHints = planRules.flatMap((rule) => {
		const meter = String(rule.meter ?? "").toLowerCase();
		const isVideoMeter =
			meter.includes("output_video") ||
			meter.includes("video_output") ||
			(meter.includes("video") &&
				(meter.includes("second") || meter.includes("minute") || meter.includes("video")));
		if (!isVideoMeter) return [];
		const fromMs = rule.effective_from ? new Date(rule.effective_from).getTime() : null;
		const toMs = rule.effective_to ? new Date(rule.effective_to).getTime() : null;
		const nowMs = now.getTime();
		if (fromMs != null && Number.isFinite(fromMs) && fromMs > nowMs) return [];
		if (toMs != null && Number.isFinite(toMs) && toMs <= nowMs) return [];
		const conditions = Array.isArray(rule.match) ? rule.match : [];
		const audioCondition = conditions.find(
			(cond: any) =>
				String(cond?.path ?? "").trim().toLowerCase() === "video_params.audio",
		);
		const audioMode = audioCondition
			? parseRuleAudioMode(audioCondition.value)
			: null;
		if (!audioMode) return [];
		const resolutionCondition = conditions.find((cond: any) =>
			String(cond?.path ?? "").trim().toLowerCase().includes("resolution"),
		);
		const resolutions = resolutionCondition
			? parseRuleConditionValues(resolutionCondition.value)
			: [tx("Catalogue.modelDetail.sections.anyResolution" as never)];
		const price = Number(rule.price_per_unit ?? Number.NaN);
		if (!Number.isFinite(price)) return [];
		return resolutions.map((resolution) => ({
			resolution,
			price,
			audioMode,
		}));
	});
	const hasExplicitVideoAudioRules = planRules.some((rule) => {
		const meter = String(rule.meter ?? "").toLowerCase();
		const isVideoMeter =
			meter.includes("output_video") ||
			meter.includes("video_output") ||
			(meter.includes("video") && (meter.includes("second") || meter.includes("minute")));
		if (!isVideoMeter) return false;
		const match = Array.isArray(rule.match) ? rule.match : [];
		const audioCond = match.find(
			(cond: any) =>
				String(cond?.path ?? "").trim().toLowerCase() === "video_params.audio",
		);
		if (!audioCond) return false;
		const values = Array.isArray(audioCond.value) ? audioCond.value : [audioCond.value];
		return values.some((v: unknown) => {
			if (typeof v === "boolean") return true;
			const normalized = String(v ?? "").trim().toLowerCase();
			return [
				"true",
				"false",
				"1",
				"0",
				"yes",
				"no",
				"enabled",
				"disabled",
				"t",
				"f",
				"on",
				"off",
			].includes(normalized);
		});
	});
	const hasVideoAudioSplitData = Boolean(
		sec.videoGen?.some((row) => row.audioMode === "with-audio" || row.audioMode === "without-audio")
	);
	const quantizationScheme =
		infoScope
			.find(
				(pm) =>
					pm.is_active_gateway &&
					pm.capability_status !== "disabled" &&
					typeof pm.quantization_scheme === "string" &&
					pm.quantization_scheme.trim()
			)
			?.quantization_scheme?.trim() ??
		infoScope
			.find(
				(pm) =>
					pm.endpoint === "text.generate" &&
					typeof pm.quantization_scheme === "string" &&
					pm.quantization_scheme.trim()
			)
			?.quantization_scheme?.trim() ??
		infoScope
			.find(
				(pm) =>
					typeof pm.quantization_scheme === "string" &&
					pm.quantization_scheme.trim()
			)
			?.quantization_scheme?.trim() ??
		null;
	const allEmpty =
		!sec.textTokens &&
		!sec.imageTokens &&
		!sec.audioTokens &&
		!sec.videoTokens &&
		!sec.embeddingTokens &&
		!sec.decisionTokens &&
		!sec.imageGen &&
		!sec.videoGen &&
		!textInputs.length &&
		!audioInputs.length &&
		!imageInputs.length &&
		!videoInputs.length &&
		!sec.requests?.length &&
		!sec.upcomingChanges?.length &&
		!sec.otherRules.length;

	if (allEmpty && !isFreePlan && hasPlanPricing) return null;

	const selectedRuntimeStats = isAsynchronousServiceTier(selectedPlan)
		? null
		: runtimeStatsByServiceTier?.[selectedPlan] ??
			(selectedPlan === tablePlan ? runtimeStats : null);
	const uptimePct = getDisplayedUptimePct(selectedRuntimeStats);
	const uptimeTrendPoints = getUptimeTrendPoints(selectedRuntimeStats);
	const displayedPerformanceValue = (
		metric: ProviderPerformanceMetricKey,
		fallback: number | null | undefined,
	) =>
		hoveredPerformancePoint
			? getPerformanceMetricValue(metric, hoveredPerformancePoint)
			: fallback ?? null;
	const tableUptimePct = getDisplayedUptimePct(runtimeStats);
	const tableUptimeTrendPoints = getUptimeTrendPoints(runtimeStats);
	const mobilePriceKeys = getMobilePriceColumnKeys(priceColumns);
	const tableThroughputValue = formatThroughputValue(runtimeStats?.throughput30m, locale);
	const activeDiscountEntries = collectDiscountEntriesFromSections(sec);
	// A promotion can have an open-ended published duration. Show its discount
	// without fabricating a deadline; the countdown remains conditional below.
	const activePromotionEntries = activeDiscountEntries;
	const discountCount = activePromotionEntries.length;
	const tableDiscountCount = activeDiscountEntries.length;
	const discountLabels = {
		discount: tSections("discount"),
		off: tSections("off"),
		upToDiscount: (percent: number) => tSections("upToDiscount", { percent }),
	};
	const discountCountdownLabels = {
		endingNow: tSections("endingNow"),
		endsInDaysHours: (days: number, hours: number) =>
			tSections("discountEndsInDaysHours", { days, hours }),
		endsInHours: (hours: number) => tSections("discountEndsInHours", { hours }),
	};
	const soonestDiscountEnd = activePromotionEntries
		.map((entry) => entry.endsAt)
		.filter((value): value is string => Boolean(value))
		.sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0];
	const discountBadge = discountCount ? formatDiscountBadge(activePromotionEntries, discountLabels) : null;
	const tableDiscountBadge = getProviderTableDiscountBadge(tableSec, discountLabels);
	const discountTimeRemaining =
		discountCount && soonestDiscountEnd
			? formatDiscountTimeRemaining(soonestDiscountEnd, discountCountdownLabels)
			: null;
	const selectedPlanTranslationKey = getPricingPlanTranslationKey(selectedPlan);
	const selectedPlanLabel = getProviderServiceTierLabel(provider.provider.service_tier_labels, selectedPlan) ?? (selectedPlanTranslationKey
		? tQuickstart(selectedPlanTranslationKey as never, getPricingPlanTranslationValues(selectedPlan) as never)
		: selectedPlan ? selectedPlan.charAt(0).toUpperCase() + selectedPlan.slice(1) : selectedPlan);
	const tablePlanTranslationKey = getPricingPlanTranslationKey(tablePlan);
	const tablePlanLabel = getProviderServiceTierLabel(provider.provider.service_tier_labels, tablePlan) ?? (tablePlanTranslationKey
		? tQuickstart(tablePlanTranslationKey as never, getPricingPlanTranslationValues(tablePlan) as never)
		: tablePlan ?tablePlan.charAt(0).toUpperCase() + tablePlan.slice(1) : null);
	const selectedPlanTheme = getPlanTheme(selectedPlan);
	const tablePlanTheme = getPlanTheme(tablePlan);
	const selectedPlanPriceClass = selectedPlan === "free" ? "text-foreground" : selectedPlanTheme.accent;
	const tablePlanPriceClass = tablePlan === "free" ? "text-foreground" : tablePlanTheme.accent;
	const performanceMetrics: Array<{
		key: ProviderPerformanceMetricKey;
		label: string;
		value: number | null;
		valueClassName: string;
	}> = [
		{
			key: "latency",
			label: tProvider("latency"),
			value: displayedPerformanceValue("latency", selectedRuntimeStats?.latencyMs30m),
			valueClassName:
				hasSelectedAlternativeServiceTier(selectedPlan, planComparisonBase)
					? selectedPlanTheme.accent
					: "text-foreground",
		},
		{
			key: "throughput",
			label: tProvider("throughput"),
			value: displayedPerformanceValue("throughput", selectedRuntimeStats?.throughput30m),
			valueClassName: selectedPlanTheme.accent,
		},
		{
			key: "uptime",
			label: tProvider("uptime"),
			value: displayedPerformanceValue("uptime", uptimePct),
			valueClassName: selectedPlanTheme.accent,
		},
	] as const;
	const tablePerformanceMetrics = [
		{
			value:
				isAsynchronousServiceTier(tablePlan) || runtimeStats?.latencyMs30m == null
					? "--"
					: formatLatencySeconds(runtimeStats.latencyMs30m, locale),
			valueClassName: tablePlanTheme.accent,
		},
		{
			value:
				isAsynchronousServiceTier(tablePlan) || !tableThroughputValue
					? "--"
					: `${tableThroughputValue} tps`,
			valueClassName: tablePlanTheme.accent,
		},
		{
			value: formatPercent(tableUptimePct, locale),
			valueClassName: tablePlanTheme.accent,
		},
	] as const;
	const formattedDisplayName =
		typeof displayNameOverride === "string" && displayNameOverride.trim()
			? displayNameOverride.trim()
			: formatProviderOfferDisplayName({
					providerId: sec.providerId,
					providerName:
						provider.provider.api_provider_name ||
						sec.providerName ||
						sec.providerId,
					offerLabel: provider.provider.offer_label ?? null,
					offerScope: provider.provider.offer_scope ?? null,
				});
	const displayName = (() => {
		const providerId = String(sec.providerId ?? "").trim().toLowerCase();
		const name = formattedDisplayName.trim();
		if (providerId.endsWith("-eu") && !/\bEU\b/i.test(name)) {
			return `${name} (EU)`;
		}
		if (providerId.endsWith("-us") && !/\bUS\b/i.test(name)) {
			return `${name} (US)`;
		}
		return name;
	})();
	const logoProviderId = sec.logoProviderId;
	const tablePriceSummaries = Object.fromEntries(
		priceColumns.map((column) => [
			column.key,
			buildProviderTablePriceSummaryForColumn(tableSec, column),
		]),
	) as Record<string, ProviderTablePriceSummary>;
	const summaryQuantization =
		typeof quantizationScheme === "string" && quantizationScheme.trim()
			? quantizationScheme.trim()
			: null;
	const visibleVariantLabels = variantLabels?.slice(0, 2) ?? [];
	const hiddenVariantCount = Math.max((variantLabels?.length ?? 0) - visibleVariantLabels.length, 0);
	const inlineProviderLabels = [
		...visibleVariantLabels,
		hiddenVariantCount > 0 ? `+${hiddenVariantCount} more` : null,
	].filter((value): value is string => Boolean(value));
	const defaultProviderNavigationItems = Array.from(
		new Map(
			navigationProviders.map((candidate) => [
				candidate.provider.api_provider_id,
				{
					id: candidate.provider.api_provider_id,
					name: resolveProviderDisplayName({ providerId: candidate.provider.api_provider_id, providerName: candidate.provider.api_provider_name || candidate.provider.api_provider_id, offerLabel: candidate.provider.offer_label, offerScope: candidate.provider.offer_scope }),
				},
			]),
		).values(),
	);
	const navigationProviderById = new Map(
		[...comparisonProviders, ...navigationProviders].map((candidate) => [
			candidate.provider.api_provider_id,
			{
				id: candidate.provider.api_provider_id,
				name: resolveProviderDisplayName({ providerId: candidate.provider.api_provider_id, providerName: candidate.provider.api_provider_name || candidate.provider.api_provider_id, offerLabel: candidate.provider.offer_label, offerScope: candidate.provider.offer_scope }),
			},
		]),
	);
	const providerNavigationItems = inspectorNavigationProviderIds
		? inspectorNavigationProviderIds.flatMap((providerId) => {
			const item = navigationProviderById.get(providerId);
			return item ? [item] : [];
		})
		: defaultProviderNavigationItems;
	const currentProviderNavigationIndex = providerNavigationItems.findIndex(
		(item) => item.id === inspectorProviderId,
	);
	const canNavigateProviders = providerNavigationItems.length > 1;
	const previousProviderNavigationItem =
		canNavigateProviders && currentProviderNavigationIndex >= 0
			? providerNavigationItems[
					(currentProviderNavigationIndex - 1 + providerNavigationItems.length) %
						providerNavigationItems.length
				]
			: null;
	const nextProviderNavigationItem =
		canNavigateProviders && currentProviderNavigationIndex >= 0
			? providerNavigationItems[
					(currentProviderNavigationIndex + 1) % providerNavigationItems.length
				]
			: null;
	const openInspectorForProvider = (
		providerId: string,
		options: {
			disableAnimation?: boolean;
			navigationProviderIds?: string[];
			serviceTier?: string;
		} = {},
	) => {
		const currentOpenProviderId = window[PROVIDER_INSPECTOR_STATE_KEY] ?? null;
		const suppressAnimationForProviderId =
			window[PROVIDER_INSPECTOR_SUPPRESS_ANIMATION_KEY] ?? null;
		const recentlyClosedProviderId =
			window[PROVIDER_INSPECTOR_RECENTLY_CLOSED_ID_KEY] ?? null;
		const recentlyClosedAt =
			window[PROVIDER_INSPECTOR_RECENTLY_CLOSED_AT_KEY] ?? null;
		const lastOpenProviderId = window[PROVIDER_INSPECTOR_LAST_OPEN_ID_KEY] ?? null;
		const lastOpenAt = window[PROVIDER_INSPECTOR_LAST_OPEN_AT_KEY] ?? null;
		const isImmediateReopenAfterClose =
			recentlyClosedProviderId &&
			recentlyClosedProviderId !== providerId &&
			typeof recentlyClosedAt === "number" &&
			Date.now() - recentlyClosedAt < 500;
		const isImmediateProviderChange =
			lastOpenProviderId &&
			lastOpenProviderId !== providerId &&
			typeof lastOpenAt === "number" &&
			Date.now() - lastOpenAt < 1500;
		const disableAnimation = Boolean(
			options.disableAnimation ||
				(currentOpenProviderId && currentOpenProviderId !== providerId) ||
				suppressAnimationForProviderId === providerId ||
				isImmediateReopenAfterClose ||
				isImmediateProviderChange,
		);
		if (suppressAnimationForProviderId === providerId) {
			window[PROVIDER_INSPECTOR_SUPPRESS_ANIMATION_KEY] = null;
		}
		window[PROVIDER_INSPECTOR_RECENTLY_CLOSED_ID_KEY] = null;
		window[PROVIDER_INSPECTOR_RECENTLY_CLOSED_AT_KEY] = null;
		if (disableAnimation) {
			document.documentElement.dataset.providerInspectorSwitching = "true";
			window.setTimeout(() => {
				if (document.documentElement.dataset.providerInspectorSwitching === "true") {
					delete document.documentElement.dataset.providerInspectorSwitching;
				}
			}, 250);
		}
		dispatchProviderInspectorOpen(
			providerId,
			disableAnimation,
			options.navigationProviderIds ?? inspectorNavigationProviderIds ?? navigationProviders.map(
				(candidate) => candidate.provider.api_provider_id,
			),
			options.serviceTier,
		);
	};
	const selectServiceTier = (serviceTier: string) => {
		setHoveredPerformancePoint(null);
		setSelectedPlan(serviceTier);
		openInspectorForProvider(inspectorProviderId, { serviceTier });
	};
	const toggleExpanded = () => {
		if (expanded && selectedPlan === tablePlan) {
			window[PROVIDER_INSPECTOR_STATE_KEY] = null;
			clearProviderInspector(inspectorProviderId);
			setExpanded(false);
			return;
		}
		openInspectorForProvider(inspectorProviderId, {
			serviceTier: tablePlan,
			navigationProviderIds: navigationProviders.map(
				(candidate) => candidate.provider.api_provider_id,
			),
		});
	};
	const summaryActive = isSummaryActive ?? expanded;
	const handleSummaryRowClick = (event: React.MouseEvent<HTMLTableRowElement>) => {
		const interactiveTarget = (event.target as HTMLElement).closest(
			"a, button:not([data-row-toggle]), input, select, textarea, [role='button']",
		);
		if (interactiveTarget && interactiveTarget !== event.currentTarget) return;
		toggleExpanded();
	};
	const handleSummaryRowPointerDownCapture = (
		event: React.PointerEvent<HTMLTableRowElement>,
	) => {
		const interactiveTarget = (event.target as HTMLElement).closest(
			"a, button:not([data-row-toggle]), input, select, textarea, [role='button']",
		);
		if (interactiveTarget && interactiveTarget !== event.currentTarget) return;
		const currentOpenProviderId = window[PROVIDER_INSPECTOR_STATE_KEY] ?? null;
		const hasMountedInspector = Boolean(
			document.querySelector('[data-slot="provider-inspector-sheet-content"]'),
		);
		if (
			(currentOpenProviderId && currentOpenProviderId !== inspectorProviderId) ||
			(hasMountedInspector && !expanded)
		) {
			window[PROVIDER_INSPECTOR_SUPPRESS_ANIMATION_KEY] = inspectorProviderId;
		}
	};
	const handleInspectorOpenChange = (open: boolean) => {
		if (!open && expanded) {
			clearProviderInspector(inspectorProviderId);
			const closingProviderId = inspectorProviderId;
			window[PROVIDER_INSPECTOR_RECENTLY_CLOSED_ID_KEY] = closingProviderId;
			window[PROVIDER_INSPECTOR_RECENTLY_CLOSED_AT_KEY] = Date.now();
			if (inspectorStateClearRef.current !== null) {
				window.clearTimeout(inspectorStateClearRef.current);
			}
			inspectorStateClearRef.current = window.setTimeout(() => {
				if (window[PROVIDER_INSPECTOR_STATE_KEY] === closingProviderId) {
					window[PROVIDER_INSPECTOR_STATE_KEY] = null;
				}
				if (window[PROVIDER_INSPECTOR_SUPPRESS_ANIMATION_KEY] === closingProviderId) {
					window[PROVIDER_INSPECTOR_SUPPRESS_ANIMATION_KEY] = null;
				}
				inspectorStateClearRef.current = null;
			}, 180);
		}
		setExpanded(open);
	};
	const copyInspectorValue = async (value: string) => {
		try {
			if (!(await writeClipboardText(value))) throw new Error("Clipboard write failed");
			setCopiedInspectorValue(value);
			window.setTimeout(() => {
				setCopiedInspectorValue((current) => (current === value ? null : current));
			}, 1400);
		} catch {
			setCopiedInspectorValue(null);
		}
	};
	const providerInfoProps = {
		providerId: sec.providerId,
		providerModelSlugs: tableProviderModelSlugs,
		apiModelIds: tableProviderApiModelIds,
		quantizationScheme,
		dataPolicy: (() => {
			const tierPolicy = provider.provider.service_tier_data_policies?.[selectedPlan] ?? null;
			const capabilityPolicies = infoScope
				.map((providerModel) => currentCatalogDataPolicy(providerModel.data_policy))
				.filter((policy): policy is NonNullable<typeof policy> => Boolean(policy));
			const policies = tierPolicy ? [tierPolicy] : capabilityPolicies;
			if (!policies.length) return [{
				tier: provider.provider.data_policy_tier ?? null,
				confidence: provider.provider.data_policy_confidence ?? null,
				contractMode: provider.provider.data_policy_contract_mode ?? null,
				contractNotes: provider.provider.data_policy_contract_notes ?? null,
				notes: provider.provider.prompt_training_notes ?? null,
				sourceUrl: provider.provider.prompt_training_source_url ?? null,
				promptTrainingPolicy: provider.provider.prompt_training_policy ?? null,
				zeroDataRetention: provider.provider.zero_data_retention ?? null,
			}];
			return policies.map((policy) => ({
				tier: policy.tier ?? null,
				confidence: policy.confidence ?? null,
				...resolveRouteContract(policy, {
					contractMode: provider.provider.data_policy_contract_mode,
					contractNotes: provider.provider.data_policy_contract_notes,
				}),
				notes: policy.reason ?? provider.provider.prompt_training_notes ?? null,
				sourceUrl: policy.evidenceUrl ?? provider.provider.prompt_training_source_url ?? null,
				promptTrainingPolicy: policy.trainingPolicy ?? provider.provider.prompt_training_policy ?? null,
				zeroDataRetention: resolveScopedZdr(provider.provider.zero_data_retention,
					infoScope.map((model) => currentCatalogDataPolicy(model.data_policy)), tierPolicy),
			}));
		})(),
		residency: [
			{
				residencyMode: provider.provider.residency_mode ?? null,
				executionRegions: provider.provider.default_execution_regions ?? null,
				dataRegions: provider.provider.default_data_regions ?? null,
				zeroDataRetention: resolveScopedZdr(
					provider.provider.zero_data_retention,
					infoScope.map((model) => currentCatalogDataPolicy(model.data_policy)),
					provider.provider.service_tier_data_policies?.[selectedPlan],
				),
				notes: provider.provider.residency_notes ?? null,
				sourceUrl: provider.provider.residency_source_url ?? null,
			},
		],
		pricingPolicy: {
			regionalPricingMode: provider.provider.regional_pricing_mode ?? null,
			regionalPricingUpliftPercent:
				provider.provider.regional_pricing_uplift_percent ?? null,
			derivedMultiplier: tableDerivedPricingMultiplier?.multiplier ?? null,
			derivedMinMultiplier: tableDerivedPricingMultiplier?.minMultiplier ?? null,
			derivedMaxMultiplier: tableDerivedPricingMultiplier?.maxMultiplier ?? null,
			derivedComparisonProviderName:
				tableDerivedPricingMultiplier?.comparedProviderName ?? null,
			derivedRuleCount: tableDerivedPricingMultiplier?.ruleCount ?? null,
			notes: provider.provider.regional_pricing_notes ?? null,
			sourceUrl: provider.provider.pricing_source_url ?? null,
		},
		showQuantizationTrigger: false,
		showModelMappingTrigger: false,
		promptTraining:
			infoScope.length > 0
				? infoScope.map((providerModel) => ({
						policy:
							currentCatalogDataPolicy(providerModel.data_policy)?.trainingPolicy ??
							providerModel.prompt_training_policy_override ??
							provider.provider.prompt_training_policy ??
							null,
						notes:
							providerModel.prompt_training_override_notes ??
							provider.provider.prompt_training_notes ??
							null,
						sourceUrl:
							providerModel.prompt_training_override_source_url ??
							provider.provider.prompt_training_source_url ??
							null,
						userIdentifierPolicy:
							provider.provider.user_identifier_policy ?? null,
						userIdentifierNotes:
							provider.provider.user_identifier_notes ?? null,
						privacyPolicyUrl:
							currentCatalogDataPolicy(providerModel.data_policy)?.evidenceUrl ?? provider.provider.privacy_policy_url ?? null,
						termsOfServiceUrl:
							currentCatalogDataPolicy(providerModel.data_policy)?.termsOfServiceUrl ?? provider.provider.terms_of_service_url ?? null,
						isOverride: Boolean(
							providerModel.prompt_training_policy_override,
						),
				}))
				: [
						{
							policy: provider.provider.prompt_training_policy ?? null,
							notes: provider.provider.prompt_training_notes ?? null,
							sourceUrl:
								provider.provider.prompt_training_source_url ?? null,
							userIdentifierPolicy:
								provider.provider.user_identifier_policy ?? null,
							userIdentifierNotes:
								provider.provider.user_identifier_notes ?? null,
							privacyPolicyUrl:
								provider.provider.privacy_policy_url ?? null,
							termsOfServiceUrl:
								provider.provider.terms_of_service_url ?? null,
							isOverride: false,
						},
		],
	};
	const contextLengthValue =
		capacityMetrics.find((metric) => metric.key === "totalContext")?.value ?? "--";
	const maxOutputValue =
		capacityMetrics.find((metric) => metric.key === "maxOutput")?.value ?? "--";
	const parameterSupport = buildParameterSupportSummary(infoScope);
	const supportedParameters = parameterSupport.parameters;
	// This route's own spec for each parameter (range, values, defaults).
	const parameterSpecs = mergeRouteParameterSpecs(infoScope.map((providerModel) => providerModel.params));
	const displayProviderModelIds = Array.from(
		new Set(
			infoScope.map(
				(providerModel) =>
					providerModel.provider_model_slug?.trim() || providerModel.model_id?.trim(),
			),
		),
	).filter(
		(value): value is string => typeof value === "string" && value.trim().length > 0,
	);
	const pricingPrimaryContent = isCustomerManagedPricing ? (
		<div className="rounded-xl border border-zinc-200/80 bg-zinc-50/60 px-3 py-3 text-sm dark:border-zinc-800 dark:bg-zinc-900/30">
			<div className="font-semibold text-foreground">{tx("Common.ui.providerCardCopy.customerManaged" as never)}</div>
			<p className="mt-1 text-xs leading-5 text-muted-foreground">{tx("Common.ui.providerCardCopy.upstreamInferenceCostsAreBilledDirectlyByYourDeploymentProvider" as never)}</p>
		</div>
	) : !hasPlanPricing ? (
		isInternalTestingProvider ? (
			<Callout tone="info" icon={FlaskConical} title={tProvider("statuses.internalTesting")} className="px-3 py-2.5">
				{tProvider("statusDescriptions.internalTesting")}
			</Callout>
		) : isComingSoonProvider ? (
			<Callout tone="info" icon={Clock3} title={tProvider("statuses.comingSoon")} className="px-3 py-2.5">
				{tProvider("comingSoonTierPricingDescription")}
			</Callout>
		) : (
			<Empty size="compact" className="rounded-md border border-dashed border-border/80">
				<EmptyHeader>
					<EmptyDescription>{tProvider("noPricingForSelectedTier")}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		)
	) : isFreePlan ? (
		<div className="py-3">
			<div>
				<div className="text-[11px] text-muted-foreground">{tSections("inputAndOutput")}</div>
				<div
					className={cn(
						"mt-0.5 text-lg font-semibold tabular-nums",
						selectedPlanPriceClass,
					)}
				>
					{formatUsdExact(0)}
				</div>
				<div className="mt-0.5 text-[10px] text-muted-foreground">
					{tPricing("perMillionTokens")}
				</div>
			</div>
		</div>
	) : tokenMetricTiles.length > 0 ? (
		<div className="space-y-2.5">
			{tokenMetricGroups.map((group) => (
				<div key={group.label} className="space-y-1">
					{/* Phones stack the tiles: side by side, promo and regional prices don't fit. */}
					<div
						className="grid grid-cols-1 sm:grid-cols-[var(--token-tile-columns)]"
						style={
							{
								"--token-tile-columns": `repeat(${group.columns}, minmax(0, 1fr))`,
							} as React.CSSProperties
						}
					>
						{group.tiles.map((tile, index) => (
							<div
								key={tile.key}
								className={cn(
									"min-h-[78px] min-w-0 py-2.5 max-sm:min-h-0",
									index % group.columns === 0
										? "pr-3"
										: "border-l border-zinc-200/80 px-3 dark:border-zinc-800 max-sm:border-l-0 max-sm:px-0",
									index > 0 && "max-sm:border-t max-sm:border-zinc-200/80 max-sm:dark:border-zinc-800",
								)}
							>
								<div className="text-[11px] text-muted-foreground">
										{allTokenMetricGroups.length > 1
										? `${group.label} ${tile.title}`
										: tile.title}
								</div>
								{tile.tiers ? (
									<>
										{renderCompactTierSummary(tile.tiers, selectedPlanPriceClass, tx("Common.ui.chatSettings.free" as never), localizePricingLabel)}
										<div className="mt-0.5 text-[10px] text-muted-foreground">
											{localizePricingLabel(tile.unitLabel)}
										</div>
									</>
								) : null}
							</div>
						))}
					</div>
				</div>
			))}
		</div>
	) : null;
	const pricingMediaInputContent =
		!isFreePlan &&
		(textInputs.length > 0 ||
			audioInputs.length > 0 ||
			imageInputs.length > 0 ||
			videoInputs.length > 0 ||
			upcomingFor("textInputs").length > 0 ||
			upcomingFor("audioInputs").length > 0 ||
			upcomingFor("imageInputs").length > 0 ||
			upcomingFor("videoInputs").length > 0) ? (
			<div className="space-y-2.5 pt-1">
				{textInputs.length > 0 ? (
					<InputsSection title={tSections("text")} rows={textInputs} comparisonAccent={pricingComparisonAccent} />
				) : null}
				{audioInputs.length > 0 ? (
					<InputsSection title={tSections("audio")} rows={audioInputs} comparisonAccent={pricingComparisonAccent} />
				) : null}
				{imageInputs.length > 0 ? (
					<InputsSection title={tSections("imageInputs")} rows={imageInputs} comparisonAccent={pricingComparisonAccent} />
				) : null}
				{videoInputs.length > 0 ? (
					<InputsSection title={tSections("videoInputs")} rows={videoInputs} comparisonAccent={pricingComparisonAccent} />
				) : null}
				{upcomingFor("textInputs").length > 0 ? (
					<UpcomingPricingSection rows={upcomingFor("textInputs")} title={tSections("upcoming")} compact />
				) : null}
				{upcomingFor("audioInputs").length > 0 ? (
					<UpcomingPricingSection rows={upcomingFor("audioInputs")} title={tSections("upcoming")} compact />
				) : null}
				{upcomingFor("imageInputs").length > 0 ? (
					<UpcomingPricingSection rows={upcomingFor("imageInputs")} title={tSections("upcoming")} compact />
				) : null}
				{upcomingFor("videoInputs").length > 0 ? (
					<UpcomingPricingSection rows={upcomingFor("videoInputs")} title={tSections("upcoming")} compact />
				) : null}
			</div>
		) : null;
	const pricingGeneratedOutputContent =
		!isFreePlan &&
		(Boolean(sec.imageGen) ||
			upcomingFor("imageGen").length > 0 ||
			Boolean(sec.videoGen) ||
			upcomingFor("videoGen").length > 0) ? (
			<div className="space-y-2.5 pt-1">
				{sec.imageGen ? (
					<ImageGenSection
						rows={sec.imageGen}
						comparisonAccent={pricingComparisonAccent}
					/>
				) : null}
				{upcomingFor("imageGen").length > 0 ? (
					<UpcomingPricingSection rows={upcomingFor("imageGen")} title={tSections("upcoming")} compact />
				) : null}
				{sec.videoGen ? (
					<VideoGenSection
						rows={sec.videoGen}
						showAudioVariants={
							hasExplicitVideoAudioRules ||
							hasVideoAudioSplitData ||
							videoAudioRuleHints.length > 0
						}
						audioHints={videoAudioRuleHints}
						comparisonAccent={pricingComparisonAccent}
					/>
				) : null}
				{upcomingFor("videoGen").length > 0 ? (
					<UpcomingPricingSection rows={upcomingFor("videoGen")} title={tSections("upcoming")} compact />
				) : null}
			</div>
		) : null;
	const pricingAdditionalContent =
		!isFreePlan &&
		(additionalTokenMetricTiles.length > 0 ||
			upcomingFor("decisionTokens").length > 0 ||
			(sec.requests?.length ?? 0) > 0 ||
			upcomingFor("requests").length > 0 ||
			sec.otherRules.length > 0 ||
			upcomingFor("other").length > 0) ? (
			<div className="space-y-2 pt-1">
				{additionalTokenMetricTiles.length > 0 ? (
					<div className="space-y-2">
						{additionalTokenMetricTiles.map((tile) => (
							<React.Fragment key={tile.key}>
								{renderSecondaryTierSummary(
									allTokenMetricGroups.length > 1
										? `${tile.groupTitle} ${tile.title}`
										: tile.title,
									tile.tiers,
									tile.unitLabel,
									selectedPlanPriceClass,
									tx("Common.ui.chatSettings.free" as never),
									localizePricingLabel,
									locale,
								)}
							</React.Fragment>
						))}
					</div>
				) : null}
					{sec.requests && sec.requests.length > 0 ? (
						<div className="space-y-1.5">
							{sec.requests.map((tier, index) => {
								const hasComparison =
									tier.basePrice != null &&
									Number.isFinite(tier.basePrice) &&
									Math.abs(tier.basePrice - tier.price) > 1e-9;
								return (
									<div
										key={`${tier.meter ?? "request"}-${tier.label}-${index}`}
										className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4"
									>
										<div className="text-[11px] text-muted-foreground">
															{localizePricingMeter(tier.meter, formatRequestMeterTitle(tier.meter, tx("Common.ui.metrics.requests" as never)))}
										</div>
										<div className="flex items-baseline justify-end gap-2 text-right">
											{hasComparison ? (
												<span className="text-[11px] tabular-nums text-muted-foreground line-through">
													{formatUsdExact(tier.basePrice!) ?? "—"}
												</span>
											) : null}
											<span
												className={cn(
													"text-sm font-medium tabular-nums",
													selectedPlanPriceClass,
												)}
											>
												{isThreeDAddon(tier.meter) ? "+" : null}{formatUsdExact(tier.price) ?? "—"}
											</span>
											<span className="text-[10px] text-muted-foreground">
												{formatRequestMeterUnit(tier.unitLabel, {
													singular: tPricing("unitsSingular.request"),
													plural: tPricing("units.request"),
												}, locale)}
											</span>
										</div>
									</div>
								);
							})}
						</div>
					) : null}
				<div className="space-y-2.5">
					{upcomingFor("decisionTokens").length > 0 ? (
						<UpcomingPricingSection
							rows={upcomingFor("decisionTokens")}
							title={tSections("upcoming")}
							compact
						/>
					) : null}
					{upcomingFor("requests").length > 0 ? (
						<UpcomingPricingSection rows={upcomingFor("requests")} title={tSections("upcoming")} compact />
					) : null}
					{sec.otherRules.length > 0 ? (
						<MeterRateRows rows={sec.otherRules} />
					) : null}
					{upcomingFor("other").length > 0 ? (
						<UpcomingPricingSection
							rows={upcomingFor("other")}
							title={tSections("otherUpcomingPricing")}
							compact
						/>
					) : null}
				</div>
			</div>
		) : null;

	const timeWindowPricingRules = planRules
		.map((rule) => ({
			rule,
			windows: (rule.time_windows ?? []).filter(
				(window) =>
					window &&
					window.timezone === "UTC" &&
					window.price_per_unit !== undefined &&
					window.price_per_unit !== null,
			),
		}))
		.filter((entry) => entry.windows.length > 0);
	const representativePricingWindows = timeWindowPricingRules[0]?.windows ?? [];
	const peakPricingActiveNow = representativePricingWindows.some((window) =>
		isUtcTimeWindowActiveNow(window, now),
	);
	const weekdayOnlyPricing = representativePricingWindows[0]?.days_of_week?.join(",") === "mon,tue,wed,thu,fri";
	const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || tx("Common.ui.providerCardCopy.localTime" as never);
	const sheetSectionPrefix = `provider-${sec.providerId.replace(/[^a-z0-9_-]/gi, "-")}-${selectedPlan}`;
	const pricingSectionId = `${sheetSectionPrefix}-pricing`;
	const performanceSectionId = `${sheetSectionPrefix}-performance`;
	const availabilitySectionId = `${sheetSectionPrefix}-availability`;
	const dataPolicySectionId = `${sheetSectionPrefix}-data-policy`;
	const parametersSectionId = `${sheetSectionPrefix}-parameters`;
	const selectedTierPolicy = provider.provider.service_tier_data_policies?.[selectedPlan] ?? null;
	const scopedCapabilityPolicies = providerModelsInScope.map((providerModel) => currentCatalogDataPolicy(providerModel.data_policy) ?? null);
	const selectedCapabilityPolicies = scopedCapabilityPolicies.filter(
		(policy): policy is NonNullable<typeof policy> => Boolean(policy),
	);
	const firstCapabilityPolicy = selectedCapabilityPolicies[0] ?? null;
	const hasMixedCapabilityPolicies =
		!selectedTierPolicy &&
		selectedCapabilityPolicies.length > 0 &&
		(selectedCapabilityPolicies.length !== scopedCapabilityPolicies.length ||
			(firstCapabilityPolicy
				? !selectedCapabilityPolicies.every((policy) =>
						dataPoliciesMatch(policy, firstCapabilityPolicy),
					)
				: false));
	const selectedDataPolicy =
		selectedTierPolicy ??
		(hasMixedCapabilityPolicies ? null : firstCapabilityPolicy);
	const selectedDataPolicyTier = hasMixedCapabilityPolicies
		? null
		: selectedDataPolicy?.tier ?? provider.provider.data_policy_tier;
	const policyValueLabels = {
		yes: tSections("yes"),
		no: tSections("no"),
		unknown: tSections("unknown"),
	};
	const selectedZdr = resolveScopedZdr(
		provider.provider.zero_data_retention, scopedCapabilityPolicies, selectedTierPolicy,
	);
	const selectedRetention = resolveRetention(
		{ days: provider.provider.data_retention_days, status: provider.provider.data_retention_status, tier: provider.provider.data_policy_tier },
		scopedCapabilityPolicies,
		selectedTierPolicy,
	);
	const dataPolicySummary: Array<{ label: string; value: string; title?: string }> = [
		{
			label: tProvider("dataPolicy"),
			value: formatPolicyValue(selectedDataPolicyTier, policyValueLabels, tx),
		},
		{
			label: "ZDR",
			value: formatPolicyValue(selectedZdr, policyValueLabels, tx),
		},
		{
			label: tSections("retention"),
			value: {
				days: selectedRetention.kind === "days" ? tSections("retentionUpToDays", { days: selectedRetention.days }) : "",
				none: tSections("retentionNone"),
				untilDeleted: tSections("retentionUntilDeleted"),
				notStated: tSections("retentionNotStated"),
				conditional: tSections("retentionConditional"),
				unknown: tSections("unknown"),
			}[selectedRetention.kind],
			title: provider.provider.data_retention_notes ?? undefined,
		},
		{
			label: tSections("processing"),
			value: provider.provider.default_execution_regions?.join(", ") || formatPolicyValue(provider.provider.residency_mode, policyValueLabels, tx),
		},
		{
			label: tSections("dataCenters"),
			value: provider.provider.default_data_regions?.join(", ") || tSections("unknown"),
		},
	];

	return (
		<>
			{/* The whole row toggles the inspector for pointer users. Keyboard and
			    screen reader users get the logo button, because the row also holds
			    links and help buttons that cannot sit inside a button (WCAG 4.1.2). */}
			<TableRow
				data-provider-inspector-open={expanded ? "true" : undefined}
				onPointerDownCapture={handleSummaryRowPointerDownCapture}
				onClick={handleSummaryRowClick}
				className={cn(
					"group cursor-pointer hover:bg-zinc-50/70 dark:hover:bg-zinc-900/30",
					isLastVisible && "border-b-0",
					MOBILE_ROW,
				)}
			>
				<TableCell className={cn("relative py-1 pl-3 pr-2", routingShare === undefined ? "min-w-[280px]" : "min-w-60", MOBILE_NAME_CELL)}>
					{summaryActive ? (
						<motion.span
							aria-hidden="true"
							className="absolute inset-y-0 left-0 w-0.5 bg-primary"
							initial={reduceMotion ? false : { opacity: 0 }}
							animate={{ opacity: 1 }}
							transition={
								reduceMotion
									? { duration: 0 }
									: { duration: 0.12, ease: "easeOut" }
							}
						/>
					) : null}
					<div className="flex items-center gap-1.5">
						{showServiceTierDisclosureGutter && availablePlans.length > 1 && onToggleServiceTiers ? (
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								aria-expanded={serviceTiersExpanded}
								aria-label={tProvider(
									serviceTiersExpanded ? "collapseServiceTiers" : "expandServiceTiers",
									{ provider: displayName },
								)}
								onClick={onToggleServiceTiers}
								className={cn("size-6 text-muted-foreground hover:bg-muted/60 aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted/60 aria-expanded:hover:text-foreground", TAP_TARGET_20)}
							>
								<ChevronDown className={cn("size-3 transition-transform", !serviceTiersExpanded && "-rotate-90")} aria-hidden="true" />
							</Button>
						) : null}
						<div className="max-sm:min-w-0 max-sm:flex-1">
						<div className="flex items-center gap-2.5 max-sm:flex-wrap max-sm:gap-y-1">
							<div
								className="inline-flex items-center gap-2.5 whitespace-nowrap text-foreground max-sm:min-w-0 max-sm:flex-1 max-sm:basis-0"
							>
								<button
									type="button"
									data-row-toggle=""
									aria-expanded={expanded}
									aria-pressed={summaryActive}
									aria-label={tProvider("showProviderDetails", { provider: displayName })}
									className="relative flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-zinc-200/80 bg-background transition-colors group-hover:border-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-zinc-800 dark:group-hover:border-zinc-700"
								>
									<span className="relative h-3.5 w-3.5">
										<Logo
											id={logoProviderId}
											alt=""
											className="object-contain"
											fill
											sizes="18px"
										/>
									</span>
								</button>
								<span className="inline-flex items-baseline gap-1 whitespace-nowrap max-sm:min-w-0">
									<span className="font-semibold text-foreground max-sm:truncate">
										<ProviderRouteName provider={provider.provider} plan={tablePlan} nameOverride={formattedDisplayName} />
									</span>
								</span>
							</div>
							<div className="flex shrink-0 items-center gap-1 max-sm:gap-3">
								{provider.provider.credential_mode === "byok_only" ? <ProviderByokOnlyHoverCard /> : null}
								<ProviderStatusHoverCard
									statusKey={tableStatusKey}
									providerModels={tableProviderModelsInScope}
									planLabel={tablePlanLabel}
									endsOn={tableStatusEndsOn}
								/>
								<ProviderLiveRoutingIndicator
									routingStatus={routingStatus}
									statusKey={tableStatusKey}
									docsHref={getLocalizedDocsHref(locale, PROVIDER_STATUSES_DOCS_HREF)}
									docsLabel={tProvider("learnMoreProviderStatuses")}
								/>
								{privacyIgnoredReasons?.length || workspacePolicyBlockedReasons?.length ? (
									<ProviderPolicyBlockedHoverCard
										workspaceBlocked={isWorkspacePrivacyBlocked}
										reasons={[
											...(workspacePolicyBlockedReasons ?? []).map((reason) => ({
												key: `${reason.source}:${reason.settingsHref}`,
												label: localizedWorkspacePolicyReason(tPolicy, reason),
												href: reason.settingsHref,
												linkLabel: tx("Common.ui.providerCardCopy.reviewPolicy" as never),
											})),
											...privacyReasonMeta.map(({ reason, meta }) => ({
												key: reason,
												label: meta?.label ?? reason,
												href: meta?.href ?? null,
												linkLabel: meta?.linkLabel ?? null,
											})),
										]}
									/>
								) : null}
								{isExternalListing(provider) ? null : <ProviderInfoHoverIcons {...providerInfoProps} className="max-sm:gap-3" />}
							</div>
							{inlineProviderLabels.length > 0 || tableDiscountBadge ? (
								<div className="flex shrink-0 items-center gap-x-1.5 text-[11px] text-muted-foreground max-sm:basis-full">
									{inlineProviderLabels.map((item, index) => (
										<React.Fragment key={item}>
											{index > 0 ? <span className="text-zinc-300 dark:text-zinc-700">/</span> : null}
											<span className="whitespace-nowrap">{item}</span>
										</React.Fragment>
									))}
									{tableDiscountBadge ? (
										<>
											{inlineProviderLabels.length > 0 ? (
												<span className="text-zinc-300 dark:text-zinc-700">/</span>
											) : null}
											<span className={cn("whitespace-nowrap font-medium", tablePlanTheme.discountStrong)}>
												{tableDiscountBadge}
											</span>
										</>
									) : null}
								</div>
							) : null}
						</div>
						</div>
					</div>
				</TableCell>
				<RoutingShareCell share={routingShare} />
				{priceColumns.length > 0 ? (
					isCustomerManagedPricing ? (
						<TableCell colSpan={priceColumns.length} className={cn("py-1 pl-2 pr-4 text-right text-xs font-medium text-muted-foreground whitespace-nowrap", MOBILE_FULL_CELL)}>
							{tx("Common.ui.providerCardCopy.customerManaged")}
						</TableCell>
					) : (
						priceColumns.map((column) => (
							<TableCell
								key={column.key}
								data-label={getPriceColumnMobileLabel(column)}
								className={cn(
									"py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap",
									MOBILE_STAT_CELL,
									getMobilePriceCellClass(mobilePriceKeys, column.key),
								)}
							>
								{renderTablePriceSummary(
									tablePriceSummaries[column.key] ?? buildProviderTablePriceSummaryForColumn(tableSec, column),
									tablePlanPriceClass,
								)}
							</TableCell>
						))
					)
				) : null}
				<TableCell data-label={tProvider("latency")} className={cn("py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap", MOBILE_STAT_CELL, MOBILE_PERF_ROW_START, MOBILE_PERF_ORDER)}>
					<div className="font-medium text-foreground">{tablePerformanceMetrics[0].value}</div>
				</TableCell>
				<TableCell data-label={tProvider("throughput")} className={cn("py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap", MOBILE_STAT_CELL, MOBILE_PERF_ORDER)}>
					<div className="font-medium text-foreground">{tablePerformanceMetrics[1].value}</div>
				</TableCell>
				<TableCell data-label={tProvider("uptime")} className={cn("py-1 pl-2 pr-4 text-right tabular-nums whitespace-nowrap", MOBILE_STAT_CELL, MOBILE_PERF_ORDER)}>
					<ProviderUptimeCell
						valueLabel={tablePerformanceMetrics[2].value}
						valueClassName={tablePerformanceMetrics[2].valueClassName}
						uptimePct={tableUptimePct}
						runtimeStats={runtimeStats}
						points={tableUptimeTrendPoints}
					/>
					<UptimeDayStrip points={tableUptimeTrendPoints} className="mt-1 sm:hidden" />
				</TableCell>
			</TableRow>
			<TableRow className={cn("h-0 border-0 hover:bg-transparent", MOBILE_BLOCK_ROW)}>
				<TableCell
					colSpan={priceColumns.length + (routingShare === undefined ? 4 : 5)}
					className={cn("h-0 border-0 p-0", MOBILE_BLOCK_ROW)}
				>
					<ProviderInspectorSheet open={expanded} onOpenChange={handleInspectorOpenChange}>
						<ProviderInspectorSheetContent
							disableAnimation={disableInspectorAnimation}
							className="!w-full max-w-none gap-0 overflow-hidden p-0 sm:max-w-none md:!w-[50vw] lg:!w-[48vw] xl:!w-[44vw] 2xl:!w-[42vw] data-[side=right]:sm:max-w-none"
						>
							<div className="absolute right-14 top-4 z-10 flex items-center gap-2">
								<div className="flex items-center gap-1">
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										disabled={!previousProviderNavigationItem}
										aria-label={
											previousProviderNavigationItem
												? tPricing("openProviderDetails", { provider: previousProviderNavigationItem.name })
												: tSections("noPreviousProvider")
										}
										onClick={() => {
											if (previousProviderNavigationItem) {
												openInspectorForProvider(previousProviderNavigationItem.id, {
													disableAnimation: true,
												});
											}
										}}
									>
										<ChevronLeft className="h-4 w-4" />
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										disabled={!nextProviderNavigationItem}
										aria-label={
											nextProviderNavigationItem
												? tPricing("openProviderDetails", { provider: nextProviderNavigationItem.name })
												: tSections("noNextProvider")
										}
										onClick={() => {
											if (nextProviderNavigationItem) {
												openInspectorForProvider(nextProviderNavigationItem.id, {
													disableAnimation: true,
												});
											}
										}}
									>
										<ChevronRight className="h-4 w-4" />
									</Button>
								</div>
								{currentProviderNavigationIndex >= 0 ? (
									<span
										aria-label={tSections("providerIndex", { current: currentProviderNavigationIndex + 1, total: providerNavigationItems.length })}
										className="min-w-8 text-right font-sans text-[10px] font-medium tabular-nums text-muted-foreground"
									>
										{currentProviderNavigationIndex + 1} / {providerNavigationItems.length}
									</span>
								) : null}
							</div>
							<ProviderInspectorSheetHeader className="border-b border-zinc-200/80 px-5 py-4 dark:border-zinc-800">
						<div className="flex min-w-0 items-center gap-3 pr-10">
							<div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-zinc-200/80 bg-background dark:border-zinc-800">
								<div className="relative h-7 w-7">
									<Logo
										id={logoProviderId}
										alt={`${displayName} logo`}
										className="object-contain"
										fill
										sizes="22px"
									/>
								</div>
							</div>
							<div className="min-w-0 flex-1">
								<div className="flex min-w-0 items-center gap-2">
									<ProviderInspectorSheetTitle className="truncate pr-2 text-base">
										<Link
											href={`/api-providers/${sec.providerId}`}
											className="text-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:underline"
										>
											{displayName}
										</Link>
									</ProviderInspectorSheetTitle>
									<ProviderStatusHoverCard
										statusKey={statusKey}
										providerModels={providerModelsInScope}
										planLabel={selectedPlanLabel}
										endsOn={statusEndsOn}
										size="sm"
										side="bottom"
									/>
									<ProviderLiveRoutingIndicator
										routingStatus={routingStatus}
										statusKey={statusKey}
										docsHref={getLocalizedDocsHref(locale, PROVIDER_STATUSES_DOCS_HREF)}
										docsLabel={tProvider("learnMoreProviderStatuses")}
										size="sm"
									/>
								</div>
								<ProviderInspectorSheetDescription className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px]">
									<button
										type="button"
										onClick={() =>
											void copyInspectorValue(providerQualifiedModelId ?? sec.providerId)
										}
										className="min-w-0 truncate rounded-sm text-left text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
										title={
											providerQualifiedModelId
												? tSections("copyProviderModelId")
												: tSections("copyProviderModelId")
										}
									>
										{copiedInspectorValue === (providerQualifiedModelId ?? sec.providerId)
											? tSections("copied")
											: providerQualifiedModelId ?? sec.providerId}
									</button>
									{canonicalModelId ? (
										<ProviderRoutingHelp />
									) : null}
									{inlineProviderLabels.map((item) => (
										<React.Fragment key={item}>
											<span className="text-zinc-300 dark:text-zinc-700">/</span>
											<span>{item}</span>
										</React.Fragment>
									))}
								</ProviderInspectorSheetDescription>
							</div>
						</div>
					</ProviderInspectorSheetHeader>

					<ScrollArea
						className="min-h-0 flex-1 overscroll-contain"
						viewportClassName="pb-5 overscroll-contain"
						scrollBarOrientation="vertical"
					>
						{availablePlans.length > 0 ? (
							<div className="border-b border-zinc-200/80 px-5 py-2.5 dark:border-zinc-800">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<ProviderSheetSectionLink
									href={getLocalizedDocsHref(locale, PROVIDER_SHEET_DOCS.serviceTier)}
										className="text-xs font-medium text-muted-foreground"
									>
										{tQuickstart("serviceTier")}
									</ProviderSheetSectionLink>
										<PricingPlanSelect
										value={selectedPlan}
										onChange={selectServiceTier}
										plans={availablePlans}
										planMetaLabels={planMultiplierLabels}
										planLabels={provider.provider.service_tier_labels}
										planDiscountPercents={getBackgroundWindowDiscountPercents(provider)}
										compact
									/>
								</div>
							</div>
						) : null}
						<div className="px-5">
							{availablePlans.length > 0 ? (
								<div className="sr-only">{tSections("selectedServiceTier", { tier: selectedPlanLabel })}</div>
							) : null}

							<section id={pricingSectionId} className="scroll-mt-5 space-y-1 py-2">
								<div className="flex flex-wrap items-center gap-2">
									<h3 className="text-[15px] font-semibold text-foreground">
									<ProviderSheetSectionLink href={getLocalizedDocsHref(locale, PROVIDER_SHEET_DOCS.pricing)}>
											{tPricing("title")}
										</ProviderSheetSectionLink>
									</h3>
										{discountBadge ? (
										<div
											className={cn(
												"inline-flex items-center gap-1.5 text-xs",
												selectedPlanTheme.discountText,
											)}
										>
											<span className={cn("font-semibold", selectedPlanTheme.discountStrong)}>
												{discountBadge}
											</span>
											<span className={selectedPlanTheme.discountMuted}>{tSections("promotion")}</span>
											{discountTimeRemaining ? (
												<span className={selectedPlanTheme.discountMuted}>
													{discountTimeRemaining}
												</span>
											) : null}
								</div>
							) : null}
						</div>
						{pricingPrimaryContent}
						{pricingMediaInputContent}
						{pricingGeneratedOutputContent}
						{pricingAdditionalContent}
						{timeWindowPricingRules.length > 0 ? (
							<div className="py-3">
								<div className="flex items-start justify-between gap-3">
									<div>
										<div className="text-xs font-semibold text-foreground">{tSections("scheduledPricing")}</div>
										<div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
											{tSections("selectedByTime", { basis: tSections(getBillingTimestampBasisMessageKey(timeWindowPricingRules[0]?.rule.billing_timestamp_basis)) })}
										</div>
									</div>
										<div className="inline-flex shrink-0 rounded-md border border-zinc-200 p-0.5 text-[11px] dark:border-zinc-800" aria-label={tSections("pricingScheduleTimezone")}>
										{(["local", "utc"] as const).map((mode) => (
											<button
												key={mode}
												type="button"
												aria-pressed={pricingTimezoneMode === mode}
												onClick={() => updatePricingTimezoneMode(mode)}
												className={cn(
													"rounded px-2 py-1 font-medium transition-colors",
													pricingTimezoneMode === mode ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
												)}
											>
												{mode === "local" ? tSections("yourTime") : "UTC"}
											</button>
										))}
									</div>
								</div>

								<div className="mt-3 rounded-lg border border-zinc-200/80 dark:border-zinc-800">
									<div className="grid grid-cols-[1fr_auto] gap-3 border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800">
										<div>
											<div className="flex items-center gap-2 text-xs font-semibold text-foreground">
												{tSections("offPeak")}
												{!peakPricingActiveNow ? <span className={selectedPlanTheme.accent}>{tSections("activeNow")}</span> : null}
											</div>
											<div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
												{weekdayOnlyPricing
													? tSections("weekendsOutsidePeriods")
													: tSections("outsidePeriods")}
											</div>
										</div>
									</div>
									<div className="border-b border-zinc-200/80 px-3 py-2.5 dark:border-zinc-800">
										<div className="flex items-center gap-2 text-xs font-semibold text-foreground">
										{tSections("peak")} · {formatPricingWindowDays(representativePricingWindows[0]?.days_of_week, locale, tSections("everyDay"))}
											{peakPricingActiveNow ? <span className={selectedPlanTheme.accent}>{tSections("activeNow")}</span> : null}
										</div>
										<div className="mt-1 space-y-0.5 text-[11px] tabular-nums text-muted-foreground">
											{representativePricingWindows.map((window, index) => (
												<div key={`${window.start_time}-${window.end_time}-${index}`}>
											{formatPricingWindowRange(
												window,
												pricingTimezoneMode,
												now,
												format.dateParts,
												format.time
											)}
												</div>
											))}
										</div>
										<div className="mt-1 text-[10px] text-muted-foreground">
												{pricingTimezoneMode === "local" ? localTimezone : tSections("coordinatedUniversalTime")}
										</div>
									</div>
									<div className="divide-y divide-zinc-200/70 px-3 dark:divide-zinc-800">
										{timeWindowPricingRules.map(({ rule, windows }) => (
											<div key={rule.id} className="py-2.5">
												<div className="flex items-baseline justify-between gap-3">
									<div className="min-w-0 text-xs font-medium text-foreground">{localizePricingMeter(rule.meter, formatMeterLabel(rule.meter))}</div>
													<div className="shrink-0 text-[10px] text-muted-foreground">{formatRuleUnitLabel(rule, locale, tx)}</div>
												</div>
												<div className="mt-1.5 grid grid-cols-2 gap-2">
													<div>
														<div className="text-[10px] font-medium text-muted-foreground">{tSections("offPeak")}</div>
														<div className={cn("mt-0.5 text-xs font-semibold tabular-nums", !peakPricingActiveNow ? selectedPlanPriceClass : "text-foreground")}>
															{formatUsdExact(Number(rule.price_per_unit)) ?? "—"}
														</div>
													</div>
													<div>
														<div className="text-[10px] font-medium text-muted-foreground">{tSections("peak")}</div>
														<div className={cn("mt-0.5 text-xs font-semibold tabular-nums", peakPricingActiveNow ? selectedPlanPriceClass : "text-foreground")}>
															{formatUsdExact(Number(windows[0]?.price_per_unit)) ?? "—"}
														</div>
													</div>
												</div>
											</div>
										))}
									</div>
								</div>
							</div>
						) : null}
							</section>

							<section
								id={performanceSectionId}
								className="scroll-mt-5 space-y-1 border-t border-zinc-200/80 py-2 dark:border-zinc-800"
							>
								<div>
									<h3 className="text-[15px] font-semibold text-foreground">
									<ProviderSheetSectionLink href={getLocalizedDocsHref(locale, PROVIDER_SHEET_DOCS.performance)}>
													{tPerformance("title")}
										</ProviderSheetSectionLink>
									</h3>
								</div>
							<div className="grid sm:grid-cols-3 sm:divide-x sm:divide-zinc-200/80 sm:dark:divide-zinc-800">
								{performanceMetrics.map((metric) => (
									<button
										type="button"
										key={metric.key}
										aria-pressed={activePerformanceMetric === metric.key}
										onClick={() => handlePerformanceMetricChange(metric.key)}
										className={cn(
											"group w-full py-3 text-left transition-colors hover:text-foreground focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:px-4 sm:first:pl-0 sm:last:pr-0",
										)}
									>
										<div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
											<span className="flex min-w-0 items-center gap-1">
												<span>{metric.label}</span>
											</span>
											<ChevronDown
												className={cn(
													"size-3 transition-transform",
													activePerformanceMetric === metric.key
														? "rotate-180 text-foreground"
														: "text-muted-foreground/60",
												)}
												aria-hidden="true"
											/>
										</div>
										<div
											className={cn(
												"mt-1 flex items-center gap-2 text-xs font-semibold tabular-nums",
												metric.valueClassName,
											)}
										>
											<ProviderPerformanceMetricValue metric={metric.key} value={metric.value} />
											{metric.key === "uptime" && activePerformanceMetric !== "uptime" ? (
												<UptimeSparkline points={uptimeTrendPoints} className="h-4 w-10" />
											) : null}
										</div>
									</button>
								))}
							</div>
							<ProviderHourlyPerformance
								runtimeStats={selectedRuntimeStats}
								activeMetric={activePerformanceMetric}
								hoveredPoint={hoveredPerformancePoint}
								onPointHover={handlePerformancePointHover}
								onPointLeave={handlePerformancePointLeave}
							/>
							{/* The uptime breakdown sits under the chart rather than in a card on the tile. */}
							{activePerformanceMetric === "uptime" && selectedRuntimeStats?.attemptHealth3d ? (
								<AttemptHealthBreakdown health={selectedRuntimeStats.attemptHealth3d} />
							) : null}
								{liveRouting ? (
									<Callout tone={liveRouting.state === "limited" ? "warning" : "info"} title={liveRouting.label}>
										{liveRouting.description} {liveRouting.automatic}
									</Callout>
								) : null}
							</section>

							<section
								id={availabilitySectionId}
								className="scroll-mt-5 space-y-1 border-t border-zinc-200/80 py-2 dark:border-zinc-800"
							>
								<div>
									<h3 className="text-[15px] font-semibold text-foreground">
									<ProviderSheetSectionLink href={getLocalizedDocsHref(locale, PROVIDER_SHEET_DOCS.routing)}>
											{tSections("routingDetails")}
										</ProviderSheetSectionLink>
									</h3>
								</div>
								<div className="space-y-2">
									<div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4">
										<div className="text-[11px] text-muted-foreground">{tSections("gatewayStatus")}</div>
										<div className="flex items-center justify-end gap-2 text-sm font-medium text-foreground">
												{React.createElement(statusIcon, { className: statusClass })}
												<span>{statusLabel}</span>
											</div>
									</div>
									{liveRouting ? (
										<div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4">
											<div className="text-[11px] text-muted-foreground">{tSections("liveRouting")}</div>
											<div className="flex items-center justify-end gap-2 text-sm font-medium text-foreground">
												<liveRouting.icon className={cn("h-3.5 w-3.5", liveRouting.className)} aria-hidden />
												<span>{liveRouting.label}</span>
											</div>
										</div>
									) : null}
									<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4">
										<div className="text-[11px] text-muted-foreground">{tSections("providerModelIds")}</div>
										<div className="flex max-w-[18rem] flex-wrap justify-end gap-1.5">
											{displayProviderModelIds.map((modelId) => (
												<button
													key={modelId}
													type="button"
													onClick={() => void copyInspectorValue(modelId)}
													className="min-w-0 max-w-full rounded-md bg-muted px-2 py-1 font-mono text-xs text-foreground transition-colors hover:bg-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 dark:hover:bg-zinc-800"
													title={tSections("copyProviderModelId")}
												>
													<span className="block truncate">
														{copiedInspectorValue === modelId ? tSections("copied") : modelId}
													</span>
												</button>
											))}
											{displayProviderModelIds.length === 0 ? (
												<span className="text-xs text-muted-foreground">{tSections("noProviderModelIds")}</span>
											) : null}
										</div>
									</div>
					{providerAvailability ? (
										<div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4">
											<div className="text-[11px] text-muted-foreground">{tSections("providerAvailability")}</div>
							<div className="text-sm font-medium text-foreground" title={providerAvailability.description}>
								{providerAvailability.label}
											</div>
										</div>
									) : null}
					{phaseoIntegration ? (
										<div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4">
											<div className="text-[11px] text-muted-foreground">{tSections("phaseoIntegration")}</div>
							<div className="text-sm font-medium text-foreground" title={phaseoIntegration.description}>
								{phaseoIntegration.label}
											</div>
										</div>
									) : null}
									<div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4">
										<div className="text-[11px] text-muted-foreground">{tSections("access")}</div>
										<div className="text-sm font-medium text-foreground">
											{lifecycleStatus.accessScope === "internal" ? tSections("internalOnly") : tSections("public")}
										</div>
									</div>
								</div>
							</section>

							{isExternalListing(provider) ? null : <section
								id={dataPolicySectionId}
								className="scroll-mt-5 space-y-1 border-t border-zinc-200/80 py-2 dark:border-zinc-800"
							>
								<div>
									<h3 className="text-[15px] font-semibold text-foreground">
										<ProviderSheetSectionLink href={getLocalizedDocsHref(locale, PROVIDER_SHEET_DOCS.dataRetention)}>
											{tProvider("dataPolicy")}
										</ProviderSheetSectionLink>
									</h3>
								</div>
								<div className="space-y-2">
					{dataPolicySummary.map((item) => (
										<div
											key={item.label}
											className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4"
										>
											<div className="text-[11px] text-muted-foreground">{item.label}</div>
											<div className="text-right text-sm font-medium text-foreground" title={item.title}>{item.value}</div>
						</div>
					))}
				</div>
								{privacyReasonMeta.length > 0 ? (
									<Callout tone="critical" title={isWorkspacePrivacyBlocked ? tSections("blockedByWorkspaceDataControls") : tSections("unavailableInPhaseoChat")}>
										<ul className="list-inside list-disc space-y-1">
											{privacyReasonMeta.map(({ reason, meta }) => (
												<li key={reason}>{meta?.label ?? reason}</li>
											))}
										</ul>
									</Callout>
								) : null}
							</section>}

							<section className="scroll-mt-5 space-y-1 border-t border-zinc-200/80 py-2 dark:border-zinc-800">
								<div>
										<h3 className="text-[15px] font-semibold text-foreground">{tQuickstart("technicalDetails")}</h3>
								</div>
								<div className="space-y-2">
									{[
										[tQuickstart("quantization"), summaryQuantization ?? "--"],
										[tQuickstart("context"), contextLengthValue],
										[tQuickstart("maximumOutput"), maxOutputValue],
									].map(([label, value]) => (
										<div key={label} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-4">
											<div className="text-[11px] text-muted-foreground">{label}</div>
											<div className="text-right text-sm font-medium tabular-nums text-foreground">{value}</div>
										</div>
									))}
								</div>
							</section>

							<section
								id={parametersSectionId}
								className="scroll-mt-5 space-y-1 border-t border-zinc-200/80 py-2 dark:border-zinc-800"
							>
								<div className="flex items-center justify-between gap-3">
										<h3 className="text-[15px] font-semibold text-foreground">{tQuickstart("parameterSupport")}</h3>
									{parameterSupport.status !== "documented" ? (
										<span className="rounded-md border border-amber-300/70 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
											{parameterSupport.status === "partial" ? tQuickstart("partial") : tQuickstart("unknown")}
										</span>
									) : null}
								</div>
								{supportedParameters.length > 0 ? (
									<div className="space-y-2">
										{parameterSupport.status === "partial" ? (
											<p className="text-xs leading-relaxed text-muted-foreground">
												{tQuickstart("partialParameterSupport")}
											</p>
										) : null}
										<div className="flex flex-wrap items-start gap-1.5">
											{supportedParameters.map((param) => (
												<ParameterHoverChip key={param} param={param} spec={parameterSpecs[param] ?? null} />
											))}
										</div>
									</div>
								) : (
									<Callout tone="warning" title={tQuickstart("supportNotDocumented")}>
										{tQuickstart("supportNotDocumentedDescription")}
									</Callout>
								)}
							</section>
						</div>
					</ScrollArea>
						</ProviderInspectorSheetContent>
					</ProviderInspectorSheet>
				</TableCell>
			</TableRow>
		</>
	);
}
