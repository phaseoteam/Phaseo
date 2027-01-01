// Uptime for the provider table: the 3-day sparkline cell, the day strip, its hover card and the colour key.

import { useLocale, useTranslations } from "@/i18n/react";
import { cn } from "@/lib/utils";
import { formatPercentPoints } from "@/lib/format/percent";
import {
	HoverCard,
	HoverCardContent,
	HoverCardHeader,
	HoverCardRows,
	HoverCardStat,
	HoverCardTrigger,
} from "@/components/ui/hover-card";
import type { PricingRuntimeStats as ProviderRuntimeStats } from "./pricingRuntimeStats";
import type { ProviderAttemptHealth } from "@/lib/fetchers/models/getModelProviderRuntimeStats";
import {
	type AttemptFailureShare,
	attemptFailureShares,
	formatFailureShare,
} from "@/components/(data)/models/attemptFunnel";

export function hasUptimeObservation(
	runtimeStats: ProviderRuntimeStats | null | undefined,
): boolean {
	if (!runtimeStats) return false;
	// A provider that only ever failed over has attempt uptime but no served requests.
	if (runtimeStats.attemptHealth3d?.uptimePct != null) return true;
	if ((runtimeStats.healthRequests3d ?? 0) > 0) return true;
	return runtimeStats.uptimeDaily3d.some((entry) => entry.requests > 0);
}

/** An uptime in points with one decimal ("99.5%"); "--" when there is no figure. */
export function formatPercent(value: number | null | undefined, locale: string): string {
	return formatPercentPoints(value, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, invalidLabel: "--" });
}

function uptimeValueClass(value: number | null | undefined): string {
	if (value == null || !Number.isFinite(value)) return "text-foreground";
	if (value > 99) return "text-emerald-600 dark:text-emerald-400";
	if (value >= 95) return "text-amber-600 dark:text-amber-400";
	return "text-red-600 dark:text-red-400";
}

export function UptimeKey({ className }: { className?: string }) {
	return (
		<div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", className)}>
			<div className="flex items-center gap-1.5">
				<span className="h-2 w-2 rounded-full bg-emerald-500" />
				<span>&gt;99%</span>
			</div>
			<div className="flex items-center gap-1.5">
				<span className="h-2 w-2 rounded-full bg-amber-500" />
				<span>95-99%</span>
			</div>
			<div className="flex items-center gap-1.5">
				<span className="h-2 w-2 rounded-full bg-red-500" />
				<span>&lt;95%</span>
			</div>
		</div>
	);
}

export function getDisplayedUptimePct(
	runtimeStats: ProviderRuntimeStats | null | undefined,
): number | null {
	if (!hasUptimeObservation(runtimeStats)) return null;
	return runtimeStats?.uptimePct3d ?? null;
}

export type UptimeTrendPoint = {
	dayOffset: 0 | 1 | 2;
	value: number | null;
	/** No eligible attempts that day (shown as 100% when the provider had traffic in the window). */
	noTraffic: boolean;
};

/** The last 3 UTC days' uptime, oldest first. */
export function getUptimeTrendPoints(
	runtimeStats: ProviderRuntimeStats | null | undefined,
): UptimeTrendPoint[] {
	const observed = hasUptimeObservation(runtimeStats);
	const entriesByDay = new Map(
		(runtimeStats?.uptimeDaily3d ?? []).map((entry) => [entry.dayOffset, entry]),
	);
	return ([2, 1, 0] as const).map((dayOffset) => {
		const entry = observed ? entriesByDay.get(dayOffset) : undefined;
		const value = entry?.uptimePct != null && Number.isFinite(entry.uptimePct) ? entry.uptimePct : null;
		return { dayOffset, value, noTraffic: value == null || entry?.noTraffic === true };
	});
}

function formatShortWeekday(dayOffset: number, locale: string): string {
	// Uptime days are UTC days, so name them in UTC too.
	const date = new Date(Date.now() - dayOffset * 86_400_000);
	return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(date);
}

function formatUptimeDayLabel(dayOffset: number, locale: string, todayLabel: string): string {
	if (dayOffset === 0) return todayLabel;
	return new Intl.RelativeTimeFormat(locale, { numeric: "always", style: "short" }).format(
		-dayOffset,
		"day",
	);
}

/**
 * Reachable, accepted and completed per provider attempt, with the share that
 * failed each step. Percentages only: the counts behind them reveal the model's
 * traffic volume. Customer- and Phaseo-caused attempts are not counted.
 */
export function AttemptHealthBreakdown({ health }: { health: ProviderAttemptHealth }) {
	const t = useTranslations("Catalogue.modelDetail.uptime");
	const locale = useLocale();
	// Each rate is of the step before it: reached of eligible, accepted of reached, completed of accepted.
	const shares = attemptFailureShares(health);
	const detail = (share: AttemptFailureShare, failedText: (percent: string) => string, unmeasured: string) => {
		if (share.kind === "none") return t("noFailures");
		if (share.kind === "unmeasured") return unmeasured;
		return failedText(formatFailureShare(share.pct, locale));
	};
	const metrics = [
		{ key: "reachability", label: t("reachabilityLabel"), pct: health.reachabilityPct, detail: detail(shares.reachability, (percent) => t("reachabilityFailureShare", { percent }), t("noFailures")) },
		{ key: "capacity", label: t("capacityLabel"), pct: health.capacityPct, detail: detail(shares.capacity, (percent) => t("capacityFailureShare", { percent }), t("capacityUnmeasured")) },
		{ key: "callErrors", label: t("callErrorsLabel"), pct: health.callErrorPct, detail: detail(shares.callErrors, (percent) => t("callErrorsFailureShare", { percent }), t("callErrorsUnmeasured")) },
	];
	return (
		<dl className="space-y-1.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
			{metrics.map((metric) => (
				<div key={metric.key}>
					<div className="flex items-center justify-between gap-4">
						<dt className="text-xs text-foreground">{metric.label}</dt>
						<dd className={cn("text-xs font-medium tabular-nums", uptimeValueClass(metric.pct))}>
							{formatPercent(metric.pct, locale)}
						</dd>
					</div>
					<p className="text-[11px] text-muted-foreground tabular-nums">{metric.detail}</p>
				</div>
			))}
			<p className="text-[11px] text-muted-foreground">{t("attemptBasis")}</p>
		</dl>
	);
}

/** The UTC calendar day `dayOffset` days before today, as a short date. */
function formatUtcDay(dayOffset: number, locale: string, now: Date): string {
	const date = new Date(now.getTime());
	date.setUTCDate(date.getUTCDate() - dayOffset);
	return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(date);
}

/**
 * The card on a provider row's uptime cell: 3-day uptime as the headline, then
 * one row per UTC day, then the share of attempts that were reachable,
 * accepted and completed. Percentages only: a public page never shows the
 * request counts behind them.
 */
export function ProviderUptimeHoverContent({
	uptimePct,
	runtimeStats,
	points,
}: {
	uptimePct: number | null;
	runtimeStats: ProviderRuntimeStats | null | undefined;
	points: UptimeTrendPoint[];
}) {
	const t = useTranslations("Catalogue.modelDetail.providerTable");
	const tUptime = useTranslations("Catalogue.modelDetail.uptime");
	const tCard = useTranslations("Catalogue.hoverCards");
	const locale = useLocale();
	// Rendered only while the card is open, so the clock is the viewer's.
	const now = new Date();
	const health = runtimeStats?.attemptHealth3d ?? null;
	return (
		<>
			<HoverCardHeader title={t("threeDayUptime")} meta={[tCard("uptimeMeta")]} />
			<HoverCardStat className={uptimeValueClass(uptimePct)}>{formatPercent(uptimePct, locale)}</HoverCardStat>
			<HoverCardRows
				rows={[...points].reverse().map((point) => ({
					key: `day-${point.dayOffset}`,
					label: formatUtcDay(point.dayOffset, locale, now),
					value: point.noTraffic ? tCard("noTraffic") : formatPercent(point.value, locale),
					valueClassName: point.noTraffic ? "text-muted-foreground" : uptimeValueClass(point.value),
				}))}
			/>
			{health ? (
				<HoverCardRows
					className="border-t border-border/60 pt-2.5"
					rows={[
						{ key: "reachable", label: tUptime("reachabilityLabel"), value: formatPercent(health.reachabilityPct, locale), valueClassName: uptimeValueClass(health.reachabilityPct) },
						{ key: "accepted", label: tUptime("capacityLabel"), value: formatPercent(health.capacityPct, locale), valueClassName: uptimeValueClass(health.capacityPct) },
						{ key: "completed", label: tUptime("callErrorsLabel"), value: formatPercent(health.callErrorPct, locale), valueClassName: uptimeValueClass(health.callErrorPct) },
					]}
				/>
			) : null}
			<UptimeKey />
		</>
	);
}

/**
 * A provider row's uptime cell: the 3-day rate and a sparkline of the last 3
 * UTC days. The whole cell is one button whose card gives the breakdown on
 * hover, keyboard focus or tap (the row ignores clicks on buttons).
 */
export function ProviderUptimeCell({
	valueLabel,
	valueClassName,
	uptimePct,
	runtimeStats,
	points,
}: {
	valueLabel: string;
	valueClassName?: string;
	uptimePct: number | null;
	runtimeStats: ProviderRuntimeStats | null | undefined;
	points: UptimeTrendPoint[];
}) {
	const t = useTranslations("Catalogue.modelDetail.providerTable");
	const className = cn(
		"inline-flex items-center justify-end gap-2 font-medium tabular-nums max-sm:justify-start",
		valueClassName,
	);
	const content = (
		<>
			<span>{valueLabel}</span>
			{/* Phones show the labelled day strip under the cell instead. */}
			<UptimeSparkline points={points} className="max-sm:hidden" />
		</>
	);
	if (!points.some((point) => point.value != null)) return <div className={className}>{content}</div>;
	return (
		<HoverCard>
			<HoverCardTrigger asChild>
				<button
					type="button"
					aria-label={`${t("threeDayUptime")}: ${valueLabel}`}
					className={cn(className, "cursor-help rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40")}
				>
					{content}
				</button>
			</HoverCardTrigger>
			<HoverCardContent align="end" className="w-64 space-y-2.5 text-left">
				<ProviderUptimeHoverContent uptimePct={uptimePct} runtimeStats={runtimeStats} points={points} />
			</HoverCardContent>
		</HoverCard>
	);
}

/**
 * The last 3 days' uptime as bars, oldest first, coloured by the uptime bands.
 * The bars are a picture; the cell around them carries the card with each
 * day's rate.
 */
/**
 * Phones can't hover the sparkline, so cards show the same three days as a labelled
 * strip: one coloured bar per day with its name underneath, readable without a tap.
 */
export function UptimeDayStrip({
	points,
	className,
}: {
	points: UptimeTrendPoint[];
	className?: string;
}) {
	const t = useTranslations("Catalogue.modelDetail.sections");
	const tProvider = useTranslations("Catalogue.modelDetail.providerTable");
	const locale = useLocale();
	if (!points.some((point) => point.value != null)) return null;

	return (
		<span role="list" aria-label={t("dailyUptime")} className={cn("flex gap-1", className)}>
			{points.map((point) => {
				const day = formatUptimeDayLabel(point.dayOffset, locale, t("today"));
				// Short weekday names fit the narrow strip; the accessible label keeps the full day.
				const shortDay = point.dayOffset === 0 ? t("today") : formatShortWeekday(point.dayOffset, locale);
				const description = point.noTraffic
					? tProvider("uptimeDayNoTraffic", { day })
					: `${day}: ${formatPercent(point.value, locale)}`;
				return (
					<span key={point.dayOffset} role="listitem" aria-label={description} className="flex min-w-0 flex-1 flex-col gap-1">
						<span
							aria-hidden="true"
							className={cn(
								"block h-[3px] rounded-full bg-current",
								point.value == null ? "text-muted-foreground opacity-45" : uptimeValueClass(point.value),
							)}
						/>
						<span aria-hidden="true" className="truncate text-center text-[10px] font-normal text-muted-foreground">
							{shortDay}
						</span>
					</span>
				);
			})}
		</span>
	);
}

export function UptimeSparkline({
	points,
	className,
}: {
	points: UptimeTrendPoint[];
	className?: string;
}) {
	const t = useTranslations("Catalogue.modelDetail.sections");
	if (!points.some((point) => point.value != null)) return null;

	return (
		<span
			role="img"
			aria-label={t("dailyUptime")}
			className={cn("inline-flex h-3.5 w-8 shrink-0 items-stretch gap-[3px] px-px", className)}
		>
			{points.map((point) => (
				<span key={point.dayOffset} className="flex flex-1">
					<span
						aria-hidden="true"
						className={cn(
							"block w-full rounded-[2px] bg-current",
							point.value == null ? "text-muted-foreground opacity-45" : uptimeValueClass(point.value),
						)}
					/>
				</span>
			))}
		</span>
	);
}
