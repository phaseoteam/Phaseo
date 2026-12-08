import { useMemo, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "@/i18n/react";
import { Logo } from "@/components/Logo";
import { HoverCard, HoverCardContent, HoverCardRows, HoverCardTrigger } from "@/components/ui/hover-card";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { benchmarkQuery } from "@/features/benchmarks/benchmarkId/page.queries";
import { buildLeaderboard, formatBenchmarkValue, isMainPublisher, normalizeCategory, toBoardRows } from "@/lib/benchmarks/boardResults";
import type { BenchmarkDirectoryEntry } from "@/lib/fetchers/benchmarks/types";
import { relativeAge } from "./BenchmarksDirectory";

const LEADERS = 3;

/**
 * A directory row's preview: what the benchmark measures, who runs it, how much it covers and who leads it, so a
 * reader can tell boards with similar names apart before opening one. The board itself loads only when the card
 * opens, and is the same cached request its page makes.
 */
export function BenchmarkRowHoverCard({ entry, children }: { entry: BenchmarkDirectoryEntry; children: ReactElement }) {
	return (
		<HoverCard>
			<HoverCardTrigger asChild delay={350}>{children}</HoverCardTrigger>
			<HoverCardContent side="right" align="start" sideOffset={12} className="w-80 space-y-3">
				<RowCardBody entry={entry} />
			</HoverCardContent>
		</HoverCard>
	);
}

function RowCardBody({ entry }: { entry: BenchmarkDirectoryEntry }) {
	const t = useTranslations("Catalogue.benchmarks.directory");
	const categoryT = useTranslations("Catalogue.benchmarks.categories");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale);
	const { data: board, isPending } = useQuery(benchmarkQuery(entry.id, {}));
	const leaders = useMemo(() => (board ? buildLeaderboard(toBoardRows(board), { higherIsBetter: entry.higherIsBetter }).filter((item) => item.best.score != null).slice(0, LEADERS) : []), [board, entry.higherIsBetter]);
	const source = entry.publisher ?? entry.sourceName;
	const scale = { unit: entry.unit ?? null, type: entry.type ?? null };
	return (
		<>
			<div className="min-w-0">
				<p className="flex min-w-0 items-center gap-2 font-medium">
					{entry.publisher && isMainPublisher(entry.publisher) ? <PublisherLogo publisher={entry.publisher} size="sm" /> : null}
					<span className="truncate">{entry.name}</span>
				</p>
				<p className="mt-0.5 truncate text-xs text-muted-foreground">
					{categoryT(normalizeCategory(entry.category))}
					{source ? <>, {t("hover.by", { source })}</> : <>, {t("curated")}</>}
				</p>
			</div>
			{board?.description ? <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">{board.description}</p> : null}
			<div className="space-y-1.5">
				<p className="text-xs text-muted-foreground">{t("hover.leaders")}</p>
				{isPending ? (
					<div className="h-[4.5rem] animate-pulse rounded-md bg-muted/50" aria-busy />
				) : leaders.length ? (
					<ol className="space-y-1.5">
						{leaders.map(({ rank, best }) => (
							<li key={best.modelId} className="flex items-center gap-2 text-sm">
								<span className="w-3 shrink-0 text-xs tabular-nums text-muted-foreground">{rank ?? "—"}</span>
								<span className="relative size-4 shrink-0 overflow-hidden rounded-[3px] bg-muted"><Logo id={best.organisationId ?? best.modelId} alt="" fill className="object-contain p-px" /></span>
								<span className="min-w-0 flex-1 truncate">{best.modelName}</span>
								<span className="shrink-0 tabular-nums">{formatBenchmarkValue(best.score!, scale, locale)}</span>
							</li>
						))}
					</ol>
				) : (
					<p className="text-xs text-muted-foreground">{t("hover.noScores")}</p>
				)}
			</div>
			<HoverCardRows
				className="border-t pt-2.5"
				rows={[
					{ key: "models", label: t("hover.models"), value: number.format(entry.models) },
					{ key: "results", label: t("hover.results"), value: entry.independent > 0 && entry.independent < entry.results ? t("hover.independent", { results: number.format(entry.results), independent: number.format(entry.independent) }) : number.format(entry.results) },
					{ key: "direction", label: t("hover.scoring"), value: entry.higherIsBetter ? t("hover.higherIsBetter") : t("hover.lowerIsBetter") },
					{ key: "updated", label: t("updated"), value: relativeAge(entry.updatedAt, locale) },
				]}
			/>
		</>
	);
}
