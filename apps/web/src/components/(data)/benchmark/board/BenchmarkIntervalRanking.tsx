import { useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { localizedBenchmarkConfiguration } from "@/i18n/benchmark-display";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { formatBenchmarkValue, formatInterval, visibleLabColour, type BenchmarkScale, type LeaderboardEntry } from "@/lib/benchmarks/boardResults";
import { cn } from "@/lib/utils";

const INITIAL_ROWS = 15;
// Phones put the bar on its own line under the model; wider screens keep one line per model.
const GRID = "grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[2rem_minmax(0,14rem)_minmax(0,1fr)_5rem]";
const TRACK_CELL = "col-span-2 col-start-2 row-start-2 sm:col-span-1 sm:col-start-3 sm:row-start-1";

/** Round tick steps (1, 2 or 5 × 10ⁿ) giving about five ticks across the range. */
export function intervalTicks(min: number, max: number): number[] {
	if (!(max > min)) return [min];
	const rough = (max - min) / 5;
	const power = 10 ** Math.floor(Math.log10(rough));
	const step = ([1, 2, 5, 10].find((multiple) => multiple * power >= rough) ?? 10) * power;
	const ticks: number[] = [];
	for (let tick = Math.ceil(min / step) * step; tick <= max + step * 1e-9; tick += step) ticks.push(Number(tick.toPrecision(12)));
	return ticks;
}

/** The scale the rows share: every score and interval bound, padded so end dots aren't clipped. */
export function intervalDomain(entries: LeaderboardEntry[]): [number, number] {
	const values = entries.flatMap((entry) => [entry.best.score, entry.best.ciLow, entry.best.ciHigh]).filter((value): value is number => value != null && Number.isFinite(value));
	if (!values.length) return [0, 1];
	const min = Math.min(...values);
	const max = Math.max(...values);
	const pad = (max - min || Math.abs(max) || 1) * 0.04;
	return [min - pad, max + pad];
}

/** Each model at its best configuration, ranked, with the score as a dot on the publisher's confidence interval. */
export function BenchmarkIntervalRanking({ entries, scale }: { entries: LeaderboardEntry[]; scale: BenchmarkScale }) {
	const t = useTranslations("Catalogue.benchmarks.board");
	const tx = useTranslations();
	const locale = useLocale();
	const [showAll, setShowAll] = useState(false);
	const ranked = entries.filter((entry) => entry.best.score != null);
	const shown = showAll ? ranked : ranked.slice(0, INITIAL_ROWS);
	// The scale covers every ranked row, so it doesn't jump when the rest are shown.
	const [min, max] = intervalDomain(ranked);
	const position = (value: number) => `${((value - min) / (max - min)) * 100}%`;
	const ticks = intervalTicks(min, max).filter((tick) => tick >= min && tick <= max);
	const format = (value: number) => formatBenchmarkValue(value, scale, locale);

	return (
		<div className="rounded-md border p-3">
			<div className={GRID}>
				<div aria-hidden className={cn(TRACK_CELL, "relative h-5")}>
					{ticks.map((tick) => (
						<span key={tick} className="absolute bottom-0 -translate-x-1/2 text-[11px] tabular-nums text-muted-foreground" style={{ left: position(tick) }}>{format(tick)}</span>
					))}
				</div>
			</div>
			<ol aria-label={t("chartRankingTitle")} className="mt-1">
				{shown.map((entry) => {
					const row = entry.best;
					const colour = visibleLabColour(row.organisationColour) ?? "var(--foreground)";
					const interval = formatInterval(row.ciLow, row.ciHigh, scale, locale);
					const effort = row.effort ? localizedBenchmarkConfiguration(row.effort, tx as never) : null;
					return (
						<li key={row.modelId} className={cn(GRID, "py-1 sm:h-8 sm:py-0")}>
							<span className="col-start-1 row-start-1 text-right text-xs tabular-nums text-muted-foreground">{entry.rank ?? ""}</span>
							<span className="col-start-2 row-start-1 flex min-w-0 items-center gap-2">
								<span className="relative size-4 shrink-0 overflow-hidden rounded-[4px] bg-muted"><Logo id={row.organisationId ?? row.modelId} alt="" fill className="object-contain p-0.5" /></span>
								<span className="truncate text-sm" title={row.modelName}>{row.modelName}</span>
								{effort ? <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{effort}</span> : null}
							</span>
							<span className={cn(TRACK_CELL, "relative h-3 sm:h-full")} title={interval ? `${row.modelName}: ${format(row.score!)} (${interval})` : `${row.modelName}: ${format(row.score!)}`}>
								{ticks.map((tick) => <span key={tick} aria-hidden className="absolute inset-y-0 w-px bg-border" style={{ left: position(tick) }} />)}
								{row.ciLow != null && row.ciHigh != null ? (
									<span aria-hidden className="absolute top-1/2 h-2 -translate-y-1/2 rounded-sm" style={{ left: position(Math.min(row.ciLow, row.ciHigh)), width: `${(Math.abs(row.ciHigh - row.ciLow) / (max - min)) * 100}%`, backgroundColor: colour, opacity: 0.35 }} />
								) : null}
								<span aria-hidden className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-background" style={{ left: position(row.score!), backgroundColor: colour }} />
							</span>
							<span className="col-start-3 row-start-1 text-right sm:col-start-4">
								<span className="block text-sm font-medium tabular-nums">{format(row.score!)}</span>
								{interval ? <span className="sr-only">{interval}</span> : null}
							</span>
						</li>
					);
				})}
			</ol>
			{ranked.length > INITIAL_ROWS ? (
				<div className="mt-2 flex justify-center">
					<Button type="button" variant="ghost" size="sm" onClick={() => setShowAll((value) => !value)}>
						{showAll ? t("showFewer") : t("showMore", { count: ranked.length - INITIAL_ROWS })}
					</Button>
				</div>
			) : null}
		</div>
	);
}
