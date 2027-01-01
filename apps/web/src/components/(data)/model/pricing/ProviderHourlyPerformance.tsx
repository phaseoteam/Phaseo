// The provider inspector's hourly latency, throughput and uptime chart, with its metric formatting.

import { formatLatency } from "@phaseo/app-kit/format";
import React, { useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { cn } from "@/lib/utils";
import type { PricingRuntimeStats as ProviderRuntimeStats } from "./pricingRuntimeStats";
import { formatFailureShare } from "@/components/(data)/models/attemptFunnel";
import { UptimeKey, formatPercent, hasUptimeObservation } from "./ProviderUptime";

function hasObservedValue(value: number | null | undefined): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function formatLatencySeconds(value: number | null | undefined, locale: string): string {
	if (!hasObservedValue(value)) return "--";
	return formatLatency(value, locale) ?? "--";
}

export function formatThroughputValue(value: number | null | undefined, locale: string): string | null {
	if (!hasObservedValue(value)) return null;
	return value.toLocaleString(locale, { minimumFractionDigits: value >= 100 ? 0 : 1, maximumFractionDigits: value >= 100 ? 0 : 1 });
}

const ERROR_CATEGORY_LABELS: Record<string, string> = {
	authentication: "Catalogue.models.detail.quickstart.authentication",
	payment: "Common.ui.providerCardCopy.payment",
	model_unavailable: "Common.ui.providerCardCopy.modelUnavailable",
	server: "Common.ui.providerCardCopy.server",
	stream: "Product.tools.request.stream",
	other_provider: "Common.ui.providerCardCopy.otherProvider",
};

type ProviderUptimeHours = 24 | 48 | 60 | 72;

export type ProviderPerformanceMetricKey = "latency" | "throughput" | "uptime";

export type ProviderPerformancePoint = ProviderRuntimeStats["performanceHourly3d"][number];

const PROVIDER_HOURLY_UPTIME_HOURS: ProviderUptimeHours = 60;

export function getPerformanceMetricValue(
	metric: ProviderPerformanceMetricKey,
	point: ProviderPerformancePoint,
): number | null {
	switch (metric) {
		case "latency":
			return point.latencyMs;
		case "throughput":
			return point.throughput;
		case "uptime":
			return point.uptimePct;
	}
}

export function hasPerformanceMetricValue(
	metric: ProviderPerformanceMetricKey,
	value: number | null | undefined,
): value is number {
	return (
		typeof value === "number" &&
		Number.isFinite(value) &&
		(metric === "uptime" || value > 0)
	);
}

export type ProviderCopyTranslator = { (key: never, values?: never): string; has(key: never): boolean };

function getPerformanceMetricLabel(metric: ProviderPerformanceMetricKey, tx: ProviderCopyTranslator): string {
	switch (metric) {
		case "latency":
			return tx("Common.ui.providerCardCopy.hourlyLatency" as never);
		case "throughput":
			return tx("Common.ui.providerCardCopy.hourlyThroughput" as never);
		case "uptime":
			return tx("Common.ui.providerCardCopy.hourlyUptime" as never);
	}
}

function formatPerformancePeriod(points: ProviderPerformancePoint[], locale: string): string | null {
	const firstPoint = points[0];
	const lastPoint = points.at(-1);
	if (!firstPoint || !lastPoint) return null;

	const start = new Date(firstPoint.start);
	const end = new Date(Date.parse(lastPoint.start) + 60 * 60 * 1000);
	if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return null;

	return formatPerformancePeriodRange(start, end, locale);
}

function formatPerformancePeriodRange(start: Date, end: Date, locale: string): string | null {
	if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return null;

	const formatter = new Intl.DateTimeFormat(locale, {
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
		timeZone: "UTC",
	});
	return `${formatter.format(start)} – ${formatter.format(end)} UTC`;
}

function formatPerformancePointPeriod(point: ProviderPerformancePoint, locale: string): string | null {
	const start = new Date(point.start);
	const end = new Date(Date.parse(point.start) + 60 * 60 * 1000);
	return formatPerformancePeriodRange(start, end, locale);
}

function getPerformanceMetricTooltipLabel(metric: ProviderPerformanceMetricKey, tx: ProviderCopyTranslator): string {
	switch (metric) {
		case "latency":
			return tx("Catalogue.modelDetail.providerTable.latency" as never);
		case "throughput":
			return tx("Catalogue.modelDetail.providerTable.throughput" as never);
		case "uptime":
			return tx("Catalogue.modelDetail.providerTable.uptime" as never);
	}
}

function formatPerformanceMetricValue(
	metric: ProviderPerformanceMetricKey,
	value: number | null,
	locale: string,
	tx: ProviderCopyTranslator,
): string {
	if (!hasPerformanceMetricValue(metric, value)) return tx("Catalogue.modelDetail.performance.noData" as never);
	switch (metric) {
		case "latency":
			return formatLatencySeconds(value, locale);
		case "throughput":
			return `${formatThroughputValue(value, locale) ?? "--"} tps`;
		case "uptime":
			return formatPercent(value, locale);
	}
}

export function ProviderHourlyPerformance({
	runtimeStats,
	hours = PROVIDER_HOURLY_UPTIME_HOURS,
	activeMetric,
	hoveredPoint,
	onPointHover,
	onPointLeave,
}: {
	runtimeStats: ProviderRuntimeStats | null | undefined;
	hours?: ProviderUptimeHours;
	activeMetric: ProviderPerformanceMetricKey;
	hoveredPoint: ProviderPerformancePoint | null;
	onPointHover: (point: ProviderPerformancePoint) => void;
	onPointLeave: () => void;
}) {
	const tx = useTranslations();
	const locale = useLocale();
	// True while the chart has keyboard focus, so the live region reads out the hour the arrow keys land on.
	const [chartFocused, setChartFocused] = useState(false);
	const points = (runtimeStats?.performanceHourly3d ?? []).slice(-hours);
	const categories = Object.entries(runtimeStats?.errorCategoryCounts3d ?? {})
		.filter(([, count]) => count > 0)
		.sort((a, b) => b[1] - a[1]);
	const totalFailures = categories.reduce((sum, [, count]) => sum + count, 0);
	const rateLimited = runtimeStats?.rateLimited3d ?? 0;
	// A share of the provider's requests, never the count: counts reveal traffic volume.
	const requests3d = runtimeStats?.requests3d ?? 0;
	const rateLimitedPct = rateLimited > 0 && requests3d > 0 ? Math.min(100, (rateLimited / requests3d) * 100) : null;
	const metricLabel = getPerformanceMetricLabel(activeMetric, tx);
	const metricTooltipLabel = getPerformanceMetricTooltipLabel(activeMetric, tx);
	const performancePeriod = hoveredPoint
		? formatPerformancePointPeriod(hoveredPoint, locale)
		: formatPerformancePeriod(points, locale);
	const metricValues = points
		.map((point) => getPerformanceMetricValue(activeMetric, point))
		.filter((value): value is number => hasPerformanceMetricValue(activeMetric, value));
	const maxMetricValue = Math.max(...metricValues, 0);
	const hasHourlyPerformance = points.length > 0 && (
		metricValues.length > 0 || hasUptimeObservation(runtimeStats)
	);
	if (!hasHourlyPerformance && categories.length === 0 && rateLimitedPct == null) return null;

	const describePoint = (point: ProviderPerformancePoint) => {
		const metricValue = getPerformanceMetricValue(activeMetric, point);
		const pointLabel = hasPerformanceMetricValue(activeMetric, metricValue)
			? formatPerformanceMetricValue(activeMetric, metricValue, locale, tx)
			: tx("Catalogue.modelDetail.performance.noData" as never);
		// The same date and hour range the visible period shows, since the chart can span several days.
		const period =
			formatPerformancePointPeriod(point, locale) ??
			`${new Date(point.start).toLocaleString(locale, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
		return `${period}: ${metricTooltipLabel}: ${pointLabel}`;
	};
	const hoveredIndex = hoveredPoint
		? points.findIndex((point) => point.start === hoveredPoint.start)
		: -1;
	// One tab stop for the whole chart; the arrow keys, Home and End step through the hours.
	const handleChartKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const lastIndex = points.length - 1;
		const currentIndex = hoveredIndex < 0 ? lastIndex : hoveredIndex;
		const nextIndex =
			event.key === "ArrowLeft" || event.key === "ArrowDown" ? Math.max(0, currentIndex - 1)
			: event.key === "ArrowRight" || event.key === "ArrowUp" ? Math.min(lastIndex, currentIndex + 1)
			: event.key === "Home" ? 0
			: event.key === "End" ? lastIndex
			: null;
		const nextPoint = nextIndex == null ? undefined : points[nextIndex];
		if (!nextPoint) return;
		event.preventDefault();
		onPointHover(nextPoint);
	};

	return (
		<div className="space-y-3 py-3">
			{hasHourlyPerformance ? (
				<div>
					{performancePeriod ? (
						<p className="mb-1.5 text-center text-[10px] tabular-nums text-muted-foreground">
							{performancePeriod}
						</p>
					) : null}
					{/* A chart image keyboard users can focus and step through with the arrow keys; the live region below reads out each hour. */}
					{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
					<div
						className="grid h-8 grid-flow-col auto-cols-fr items-end gap-0.5 rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
						role="img"
						aria-label={tx("Common.ui.providerCardCopy.metricOverTheLastHoursHours", { metric: metricLabel, hours })}
						// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
						tabIndex={0}
						onKeyDown={handleChartKeyDown}
						onFocus={() => {
							setChartFocused(true);
							const lastPoint = points[points.length - 1];
							if (!hoveredPoint && lastPoint) onPointHover(lastPoint);
						}}
						onBlur={() => {
							setChartFocused(false);
							onPointLeave();
						}}
						// While the chart has keyboard focus, the selected hour stays put when the pointer
						// leaves, so the arrow keys continue from it.
						onPointerLeave={() => {
							if (!chartFocused) onPointLeave();
						}}
					>
						{points.map((point, index) => {
							const metricValue = getPerformanceMetricValue(activeMetric, point);
							const hasData = hasPerformanceMetricValue(activeMetric, metricValue);
							const numericMetricValue = metricValue ?? 0;
							const barClassName = !hasData
								? "bg-muted-foreground/30"
								: activeMetric === "uptime" && numericMetricValue > 99
								? "bg-emerald-500"
								: activeMetric === "uptime" && numericMetricValue >= 95
									? "bg-amber-500"
										: activeMetric === "uptime" ? "bg-red-500" : "bg-primary";
							const barHeight = activeMetric === "uptime"
								? "100%"
								: hasData && maxMetricValue > 0
									? `${Math.max(16, (numericMetricValue / maxMetricValue) * 100)}%`
									: "16%";
							const edgeRadiusClassName = index === 0
								? "rounded-l-xs"
								: index === points.length - 1
									? "rounded-r-xs"
									: "";

							return (
								<span
									key={point.start}
									className={cn(
										"min-w-0 self-end transition-[height,background-color] duration-150 motion-reduce:transition-none",
										edgeRadiusClassName,
										barClassName,
										index === hoveredIndex && chartFocused && "ring-1 ring-foreground",
									)}
									style={{ height: barHeight }}
									onPointerEnter={() => onPointHover(point)}
								/>
							);
						})}
					</div>
					<span className="sr-only" aria-live="polite">
						{chartFocused && hoveredPoint ? describePoint(hoveredPoint) : ""}
					</span>
					{activeMetric === "uptime" ? (
						<UptimeKey className="mt-2 justify-center text-[11px]" />
					) : null}
				</div>
			) : null}
			{categories.length > 0 || rateLimitedPct != null ? (
				<div>
					<p className="text-[11px] text-muted-foreground">{tx("Common.ui.providerCardCopy.errorBreakdown3Days" as never)}</p>
					<div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
						{categories.map(([category, count]) => (
							<span key={category} className="tabular-nums"><span className="text-muted-foreground">{ERROR_CATEGORY_LABELS[category] ? tx(ERROR_CATEGORY_LABELS[category] as never) : category}</span> {totalFailures > 0 ? formatPercent((count / totalFailures) * 100, locale) : "—"}</span>
						))}
						{rateLimitedPct != null ? <span className="tabular-nums">{tx("Common.ui.providerCardCopy.rateLimitedShareExcluded", { percent: formatFailureShare(rateLimitedPct, locale) })}</span> : null}
					</div>
				</div>
			) : null}
		</div>
	);
}
