import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { Logo } from "@/components/Logo";
import { SelfReportedBadge } from "@/components/(data)/benchmark/board/BenchmarkLeaderboard";
import { benchmarkQuery } from "@/features/benchmarks/benchmarkId/page.queries";
import { buildLeaderboard, formatBenchmarkValue, neighbourWindow, toBoardRows, visibleLabColour, type BenchmarkScale } from "@/lib/benchmarks/boardResults";
import { cn } from "@/lib/utils";

/**
 * A result in context: the models ranked just above and below this one on the benchmark, each with its lab's logo
 * and a bar in the lab's colour, and this model highlighted. Loaded when the row is opened. With an effort selected,
 * a board that reports efforts compares at that effort, matching the score shown in the row.
 */
export function BenchmarkContext({ benchmarkId, modelId, scale, effort = null }: { benchmarkId: string; modelId: string; scale: BenchmarkScale; effort?: string | null }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const locale = useLocale();
	const { data: benchmark, isPending, isError } = useQuery(benchmarkQuery(benchmarkId, {}));
	const nearby = useMemo(() => {
		if (!benchmark) return null;
		const rows = toBoardRows(benchmark);
		// Boards without effort data ignore the selection, as the profile does.
		const atEffort = effort && rows.some((row) => row.effort === effort) ? effort : null;
		const entries = buildLeaderboard(rows, { higherIsBetter: scale.higherIsBetter, effort: atEffort }).filter((entry) => entry.best.score != null);
		// A board that doesn't list the model (the profile can be cached a little longer) would only show unrelated leaders.
		if (!entries.some((entry) => entry.best.modelId === modelId)) return null;
		return neighbourWindow(entries, modelId, { higherIsBetter: scale.higherIsBetter });
	}, [benchmark, modelId, scale.higherIsBetter, effort]);

	if (isPending) return <div className="h-40 animate-pulse rounded-md bg-muted/40" aria-busy />;
	if (isError || !nearby || !nearby.entries.length) return <p className="py-3 text-xs text-muted-foreground">{t("context.unavailable")}</p>;

	return (
		<div className="space-y-2 py-2">
			<p className="text-xs text-muted-foreground">
				{t("context.summary", { total: new Intl.NumberFormat(locale).format(nearby.total) })}
				{!scale.higherIsBetter ? <span> ({t("context.lowerIsBetter")})</span> : null}
			</p>
			<ol className="space-y-1">
				{nearby.entries.map(({ entry, width }) => {
					const current = entry.best.modelId === modelId;
					return (
						<li key={entry.best.modelId} aria-current={current || undefined} className={cn("grid grid-cols-[2.25rem_minmax(0,11rem)_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-1 text-xs sm:grid-cols-[2.5rem_minmax(0,14rem)_minmax(0,1fr)_auto]", current && "bg-muted font-semibold ring-1 ring-border")}>
							<span className="tabular-nums text-muted-foreground">#{entry.rank}</span>
							<span className="flex min-w-0 items-center gap-1.5">
								{entry.best.organisationId ? <Logo id={entry.best.organisationId} alt="" width={14} height={14} className="size-3.5 shrink-0" /> : null}
								{current ? <span className="truncate">{entry.best.modelName}</span> : <Link href={`/models/${entry.best.modelId}`} className="truncate hover:underline">{entry.best.modelName}</Link>}
									{entry.best.selfReported ? <SelfReportedBadge /> : null}
							</span>
							<span className="h-2 overflow-hidden rounded-full bg-muted">
								{/* A lab without a colour, or one too dark or light for this page, takes the text colour. */}
								<span className={cn("block h-full rounded-full", !visibleLabColour(entry.best.organisationColour) && "bg-foreground/60")} style={{ width: `${width}%`, backgroundColor: visibleLabColour(entry.best.organisationColour) ?? undefined, opacity: current ? 1 : 0.75 }} />
							</span>
							<span className="text-right tabular-nums">{formatBenchmarkValue(entry.best.score!, scale, locale)}</span>
						</li>
					);
				})}
			</ol>
			<Link href={`/benchmarks/${benchmarkId}`} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
				{t("context.fullLeaderboard")}
				<ArrowRight className="size-3" />
			</Link>
		</div>
	);
}
