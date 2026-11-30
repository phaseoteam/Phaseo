import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { Logo } from "@/components/Logo";
import { benchmarkQuery } from "@/features/benchmarks/benchmarkId/page.queries";
import { buildLeaderboard, formatBenchmarkValue, neighbourWindow, toBoardRows, visibleLabColour, type BenchmarkScale } from "@/lib/benchmarks/boardResults";
import { cn } from "@/lib/utils";

/**
 * A result in context: the models ranked just above and below this one on the benchmark, each with its lab's logo
 * and a bar in the lab's colour, and this model highlighted. Loaded when the row is opened.
 */
export function BenchmarkContext({ benchmarkId, modelId, scale }: { benchmarkId: string; modelId: string; scale: BenchmarkScale }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const locale = useLocale();
	const { data: benchmark, isPending, isError } = useQuery(benchmarkQuery(benchmarkId, {}));
	const nearby = useMemo(() => {
		if (!benchmark) return null;
		const entries = buildLeaderboard(toBoardRows(benchmark), { higherIsBetter: scale.higherIsBetter }).filter((entry) => entry.best.score != null);
		return neighbourWindow(entries, modelId, { higherIsBetter: scale.higherIsBetter });
	}, [benchmark, modelId, scale.higherIsBetter]);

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
