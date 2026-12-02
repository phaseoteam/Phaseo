import { formatUsdCost } from "@phaseo/app-kit/format";
import { useState } from "react";
import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import { useLocale, useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { activeChartAxis, chartFrontier, formatBenchmarkValue, formatInterval, utcDateFormat, visibleLabColour, type BenchmarkScale, type LeaderboardEntry } from "@/lib/benchmarks/boardResults";
import { cn } from "@/lib/utils";

type Point = { x: number; y: number; name: string; colour: string; top: boolean; ciLow: number | null; ciHigh: number | null };

const NEUTRAL = "var(--muted-foreground)";

/** Evenly spaced axis ticks: month starts for dates, 1-2-5 steps for costs on a log scale. */
export function chartTicks(axis: "release" | "cost", values: number[]): number[] {
	if (!values.length) return [];
	const min = Math.min(...values);
	const max = Math.max(...values);
	if (axis === "cost") {
		const ticks: number[] = [];
		for (let exponent = Math.floor(Math.log10(min)); exponent <= Math.ceil(Math.log10(max)); exponent += 1) {
			for (const step of [1, 2, 5]) {
				const tick = step * 10 ** exponent;
				if (tick >= min / 1.5 && tick <= max * 1.5) ticks.push(tick);
			}
		}
		return ticks.length > 8 ? ticks.filter((tick) => String(tick).replace(/[0.]/g, "").startsWith("1")) : ticks;
	}
	const start = new Date(min);
	const end = new Date(max);
	const months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth();
	const step = [1, 2, 3, 6, 12, 24].find((candidate) => months / candidate <= 6) ?? 24;
	const ticks: number[] = [];
	const cursor = new Date(Date.UTC(start.getUTCFullYear(), Math.ceil(start.getUTCMonth() / step) * step, 1));
	while (cursor.getTime() <= max) {
		ticks.push(cursor.getTime());
		cursor.setUTCMonth(cursor.getUTCMonth() + step);
	}
	return ticks;
}

/** Score against release date, or against cost when the board publishes cost. */
export function BenchmarkBoardChart({ entries, scale, axes }: { entries: LeaderboardEntry[]; scale: BenchmarkScale; axes: Array<"release" | "cost"> }) {
	const t = useTranslations("Catalogue.benchmarks.board");
	const locale = useLocale();
	// The page stays mounted across benchmarks, so the stored choice can name an axis the new board lacks.
	const [selectedAxis, setAxis] = useState<"release" | "cost" | null>(null);
	const axis = activeChartAxis(axes, selectedAxis);
	const ranked = entries.filter((entry) => entry.best.score != null);
	const topIds = new Set(ranked.slice(0, 10).map((entry) => entry.best.modelId));
	const points: Point[] = ranked.flatMap((entry) => {
		const row = entry.best;
		const x = axis === "cost" ? row.costUsd : row.releaseDate ? new Date(row.releaseDate).getTime() : null;
		if (x == null || !Number.isFinite(x) || (axis === "cost" && x <= 0)) return [];
		const point: Point = { x, y: row.score!, name: row.modelName, colour: visibleLabColour(row.organisationColour) ?? "var(--foreground)", top: topIds.has(row.modelId), ciLow: row.ciLow, ciHigh: row.ciHigh };
		return [point];
	});
	// Hundreds of lab colours read as noise, so only the top ten keep theirs; the rest are grey context behind them.
	const top = points.filter((point) => point.top);
	const rest = points.filter((point) => !point.top);
	const frontier = chartFrontier(points, scale.higherIsBetter);
	// Each top-ten interval is drawn as its own two-point line, from the low bound to the high one.
	const whiskers = top.flatMap((point) => (point.ciLow != null && point.ciHigh != null ? [{ point, ends: [{ x: point.x, y: point.ciLow }, { x: point.x, y: point.ciHigh }] }] : []));
	const hasIntervals = whiskers.length > 0;
	// Ticks and release dates are UTC midnights; local formatting would show the previous month west of UTC.
	const dateFormat = utcDateFormat(locale, { month: "short", year: "numeric" });
	const formatX = (value: number) => (axis === "cost" ? formatUsdCost(value) ?? "—" : dateFormat.format(new Date(value)));
	const formatY = (value: number) => formatBenchmarkValue(value, scale, locale);

	return (
		<div className="space-y-4">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
				<div>
					<h2 className="text-xl font-semibold tracking-tight">{axis === "cost" ? t("chartCostTitle") : t("chartReleaseTitle")}</h2>
					<p className="mt-1 text-sm text-muted-foreground">{scale.higherIsBetter ? t("chartHelpHigher") : t("chartHelpLower")} {axis === "cost" ? t("chartFrontierCost") : t("chartFrontierRelease")}{hasIntervals ? ` ${t("chartIntervals")}` : ""}</p>
				</div>
				{axes.length > 1 ? (
					<div role="group" aria-label={t("chartAxis")} className="inline-flex rounded-md border p-0.5">
						{axes.map((value) => (
							<Button key={value} type="button" size="sm" variant="ghost" aria-pressed={axis === value} onClick={() => setAxis(value)} className={cn("h-7 rounded-[4px] px-2.5 text-xs", axis === value && "bg-muted text-foreground")}>
								{value === "cost" ? t("axisCost") : t("axisRelease")}
							</Button>
						))}
					</div>
				) : null}
			</div>
			<div className="h-[340px] w-full rounded-md border p-3">
				<ResponsiveContainer width="100%" height="100%">
					<ScatterChart margin={{ top: 12, right: 16, bottom: 8, left: 8 }}>
						<CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
						<XAxis
							type="number"
							dataKey="x"
							scale={axis === "cost" ? "log" : "time"}
							domain={axis === "cost" ? ["auto", "auto"] : ["dataMin", "dataMax"]}
							ticks={chartTicks(axis, points.map((point) => point.x))}
							tickFormatter={formatX}
							tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
							stroke="var(--border)"
							name={axis === "cost" ? t("axisCost") : t("axisRelease")}
						/>
						<YAxis type="number" dataKey="y" domain={["auto", "auto"]} tickFormatter={formatY} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} stroke="var(--border)" width={64} />
						<Tooltip
							cursor={{ strokeDasharray: "3 3" }}
							content={({ active, payload }) => {
								const point = active ? (payload?.[0]?.payload as Point | undefined) : undefined;
								if (!point) return null;
								return (
									<div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
										<p className="font-medium">{point.name}</p>
										<p className="mt-1 tabular-nums">{formatY(point.y)}{point.ciLow != null && point.ciHigh != null ? <span className="text-muted-foreground"> ({formatInterval(point.ciLow, point.ciHigh, scale, locale)})</span> : null}</p>
										<p className="tabular-nums text-muted-foreground">{formatX(point.x)}</p>
									</div>
								);
							}}
						/>
						<Scatter
							data={rest}
							isAnimationActive={false}
							shape={(props: { cx?: number; cy?: number }) => <circle cx={props.cx} cy={props.cy} r={3} fill={NEUTRAL} fillOpacity={0.3} />}
						/>
						{/* The frontier: no markers of its own, just the line through the points that set it. */}
						<Scatter data={frontier} isAnimationActive={false} line={{ stroke: "var(--foreground)", strokeOpacity: 0.45, strokeWidth: 1.25 }} lineType="joint" shape={() => <g />} tooltipType="none" />
						{whiskers.map(({ point, ends }) => (
							<Scatter key={`ci-${point.name}-${point.x}`} data={ends} isAnimationActive={false} line={{ stroke: point.colour, strokeOpacity: 0.6, strokeWidth: 1.5 }} lineType="joint" shape={() => <g />} tooltipType="none" />
						))}
						<Scatter
							data={top}
							isAnimationActive={false}
							shape={(props: { cx?: number; cy?: number; payload?: Point }) => (
								<circle cx={props.cx} cy={props.cy} r={5} fill={props.payload?.colour ?? NEUTRAL} stroke="var(--background)" strokeWidth={1.5} />
							)}
						/>
					</ScatterChart>
				</ResponsiveContainer>
			</div>
		</div>
	);
}
