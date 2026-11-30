import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { useTranslations } from "@/i18n/react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import type {
	ModelBenchmarkHighlight,
	ModelBenchmarkResult,
} from "@/lib/fetchers/models/getModelBenchmarkData";
import type { PublicBenchmarkRanking } from "@/lib/fetchers/frontend/fetchPublicCatalog";
import { ModelBenchmarksGrid } from "./ModelBenchmarksGrid";
import { ModelBenchmarksTable } from "./ModelBenchmarksTable";
import { isArtificialAnalysisBenchmark, isArtificialAnalysisProgressIndex, type ArtificialAnalysisRankSummary } from "@/lib/benchmarks/artificialAnalysis";
import { isEpochCapabilitiesIndex, selectEpochLeaderboardEntries } from "@/lib/benchmarks/epoch";
import { ArtificialAnalysisBenchmarks } from "./ArtificialAnalysisBenchmarks";
import { EpochCapabilitiesIndex } from "./EpochCapabilitiesIndex";
import { ModelBenchmarkProfile } from "./ModelBenchmarkProfile";
import type { ProfileRow } from "@/lib/benchmarks/boardResults";

type Props = {
	highlightCards: ModelBenchmarkHighlight[];
	benchmarkTableData?: Record<string, ModelBenchmarkResult[]>;
	benchmarkResults?: ModelBenchmarkResult[];
	/** Artificial Analysis rank inputs, keyed by benchmark. */
	rankSummaries?: Record<string, ArtificialAnalysisRankSummary>;
	epochRanking?: PublicBenchmarkRanking | null;
	modelId?: string;
	modelName?: string;
	mode?: "summary" | "full";
	/** Every result with server-side ranks; when present it replaces the highlight grid. */
	profile?: ProfileRow[];
};

export default function ModelBenchmarks({
	highlightCards,
	benchmarkTableData,
	benchmarkResults = [],
	rankSummaries,
	epochRanking,
	modelId,
	modelName,
	mode = "full",
	profile = [],
}: Props) {
	const t = useTranslations("Catalogue.models.detail.benchmarkGrid");
	const showFull = mode === "full";
	const otherHighlights = highlightCards.filter(
		(item) => !isArtificialAnalysisBenchmark(item.benchmarkId) && !isArtificialAnalysisProgressIndex(item.benchmarkId) && !isEpochCapabilitiesIndex(item.benchmarkId),
	);
	const hasArtificialAnalysis = highlightCards.some((item) => (isArtificialAnalysisBenchmark(item.benchmarkId) || isArtificialAnalysisProgressIndex(item.benchmarkId)) && item.score !== null);
	const hasEpochCapabilitiesIndex = highlightCards.some((item) => isEpochCapabilitiesIndex(item.benchmarkId) && item.score !== null);
	const hasKeyBenchmark = hasArtificialAnalysis || hasEpochCapabilitiesIndex;
	const otherBenchmarks = otherHighlights.length ? (
		<ModelBenchmarksGrid highlights={otherHighlights} />
	) : (
		<Empty className="rounded-xl border border-dashed border-border/80 p-8">
			<EmptyHeader>
				<EmptyDescription>{t("noHighlights")}</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);

	const dashboards = <>
		<ArtificialAnalysisBenchmarks highlights={highlightCards} results={benchmarkResults} rankSummaries={rankSummaries} loadRankings modelId={modelId} modelName={modelName} />
		<EpochCapabilitiesIndex highlights={highlightCards} ranking={epochRanking ? { ...epochRanking, entries: selectEpochLeaderboardEntries(epochRanking.entries, modelId) } : undefined} modelId={modelId} />
	</>;

	if (profile.length) {
		return (
			<div className="space-y-8">
				<ModelBenchmarkProfile rows={profile} />
				{hasKeyBenchmark ? (
					<section aria-label={t("dashboardCharts")}>
						<Accordion className="border-t" type="single">
							<AccordionItem value="dashboards" className="border-0">
								<AccordionTrigger className="py-4 text-lg font-semibold hover:no-underline">{t("dashboardCharts")}</AccordionTrigger>
								<AccordionContent className="space-y-8 pt-1">{dashboards}</AccordionContent>
							</AccordionItem>
						</Accordion>
					</section>
				) : null}
			</div>
		);
	}

	return (
		<div className="space-y-8">
			<ArtificialAnalysisBenchmarks highlights={highlightCards} results={benchmarkResults} rankSummaries={rankSummaries} loadRankings modelId={modelId} modelName={modelName} />
			<EpochCapabilitiesIndex highlights={highlightCards} ranking={epochRanking ? { ...epochRanking, entries: selectEpochLeaderboardEntries(epochRanking.entries, modelId) } : undefined} modelId={modelId} />
			{otherHighlights.length > 0 || !hasKeyBenchmark ? (
				hasKeyBenchmark ? (
					<section aria-label={t("otherBenchmarks")}>
						<Accordion className="border-t" type="single">
							<AccordionItem value="other-benchmarks" className="border-0">
								<AccordionTrigger className="py-4 text-lg font-semibold hover:no-underline">{t("otherBenchmarks")}</AccordionTrigger>
								<AccordionContent className="pt-1">{otherBenchmarks}</AccordionContent>
							</AccordionItem>
						</Accordion>
					</section>
				) : (
					<section>{otherBenchmarks}</section>
				)
			) : null}

			{showFull ? (
				<>
					<section className="space-y-3">
						<div>
							<h2 className="text-xl font-semibold">{t("tableTitle")}</h2>
						</div>
						<ModelBenchmarksTable grouped={benchmarkTableData ?? {}} />
					</section>
				</>
			) : null}
		</div>
	);
}
