// Hook that derives what the selected Council run shows: steps, source results, analysis and the fused answer.
import { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "@/i18n/react";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import type { CouncilAnalysis, AnalysisCategoryKey, CouncilRun } from "./councilTypes";
import { cleanText, isConfidence } from "./councilAnalysis";

type UseCouncilRunViewOptions = {
	runs: ExperimentsCouncilRunRecord[];
	selectedRunId: number | null;
	initialSelectedRunId: number | null;
	runsLoaded: boolean;
	selectedSourceModelId: string | null;
	pendingSynthesisModelByRunId: Record<number, string>;
	streamedSynthesisByRunId: Record<number, string>;
	retryingRunId: number | null;
	synthesisingRunId: number | null;
	modelOptions: string[];
	getLabel: (id: string) => string;
};

export function useCouncilRunView({
	runs,
	selectedRunId,
	initialSelectedRunId,
	runsLoaded,
	selectedSourceModelId,
	pendingSynthesisModelByRunId,
	streamedSynthesisByRunId,
	retryingRunId,
	synthesisingRunId,
	modelOptions,
	getLabel,
}: UseCouncilRunViewOptions) {
	const t = useTranslations("Product.experimentsCouncil");
	const synthesisScrollRef = useRef<HTMLDivElement | null>(null);
	const selectedRun = useMemo(() => runs.find((run) => run.id === selectedRunId) ?? null, [runs, selectedRunId]);
	const translatedStatus = (status: string) => {
		switch (status) {
			case "running_sources": return t("runningSources");
			case "awaiting_synthesis": return t("awaitingSynthesis");
			case "running_analysis": return t("runningAnalysis");
			case "running_fusion": return t("runningFusion");
			case "local_pending": return t("starting");
			case "running": return t("running");
			case "failed": return t("failed");
			case "queued": return t("queued");
			case "completed": return t("complete");
			case "partial": return t("partial");
			default: return t("unknownRunStatus", { status });
		}
	};
	const isHydratingInitialRun = initialSelectedRunId != null && !runsLoaded;
	const shouldCenterComposer = !selectedRun;
	const mobileRunTriggerLabel = selectedRun
		? selectedRun.originalPrompt
		: runsLoaded
			? t("newCouncilRun")
			: t("loadingRuns");
	const displayRun = (selectedRun?.runSnapshot as CouncilRun | undefined) ?? null;
	const runSourceResults = displayRun?.source_results ?? selectedRun?.sourceResults ?? [];
	const sourceModelForView =
		selectedSourceModelId && selectedRun?.modelSlugs.includes(selectedSourceModelId)
			? selectedSourceModelId
			: null;
	const sourceViewResult =
		sourceModelForView
			? runSourceResults.find((row) => row.model_id === sourceModelForView) ?? null
			: null;
	const selectedRunSynthesisModel =
		(selectedRun?.id ? pendingSynthesisModelByRunId[selectedRun.id] : null) ??
		selectedRun?.synthesisedModelSlug ??
		selectedRun?.modelSlugs[0] ??
		modelOptions[0] ??
		"";
	const streamedSynthesisText =
		(selectedRun?.id ? streamedSynthesisByRunId[selectedRun.id] : undefined) ?? "";
	const hasSettledAllSources =
		selectedRun?.modelSlugs.every((modelId) =>
			runSourceResults.some((row) => row.model_id === modelId),
		) ?? false;
	const step1InFlight =
		selectedRun?.status === "running_sources" ||
		(selectedRun?.id != null && selectedRun.id === retryingRunId);
	const showStep2 = hasSettledAllSources && !step1InFlight;
	const successfulSourceCount = runSourceResults.filter(
		(result) => result.status === "completed" && Boolean(result.output_text),
	).length;
	const failedSourceCount = runSourceResults.filter((result) => result.status === "failed").length;
	const totalSourceOutputTokens = runSourceResults.reduce((sum, result) => {
		return sum + (typeof result.output_tokens === "number" ? result.output_tokens : 0);
	}, 0);
	const runReadyForSynthesis =
		Boolean(selectedRun) &&
		selectedRun?.status !== "running_sources" &&
		successfulSourceCount >= 2 &&
		!selectedRun?.isSynthesised;
	const synthesisNeedsQuorum = successfulSourceCount < 2;
	const showSynthesisError =
		synthesisNeedsQuorum &&
		selectedRun?.status !== "running_sources" &&
		selectedRun?.status !== "local_pending";
	const runIsSynthesising =
		selectedRun?.id != null && selectedRun.id === synthesisingRunId;
	const runIsRetryingSources =
		selectedRun?.id != null && selectedRun.id === retryingRunId;
	const synthesisBusy =
		runIsSynthesising ||
		selectedRun?.status === "running_analysis" ||
		selectedRun?.status === "running_fusion";
	const displayedSynthesis =
		streamedSynthesisText || selectedRun?.synthesisedContent || "";
	useEffect(() => {
		const viewport = synthesisScrollRef.current;
		if (!viewport || !displayedSynthesis) return;
		viewport.scrollTo({ top: viewport.scrollHeight, behavior: synthesisBusy ? "auto" : "smooth" });
	}, [displayedSynthesis, synthesisBusy]);
	const step3ModelId =
		selectedRun?.synthesisedModelSlug ??
		selectedRunSynthesisModel ??
		selectedRun?.modelSlugs[0] ??
		modelOptions[0] ??
		"";
	const step3ModelLabel = step3ModelId ? getLabel(step3ModelId) : t("selectSynthesisModel");
	const fusedSourceModelIds = (
		runSourceResults
			.filter((row) => row.status === "completed" && Boolean(row.output_text))
			.map((row) => row.model_id)
			.length > 0
			? runSourceResults
					.filter((row) => row.status === "completed" && Boolean(row.output_text))
					.map((row) => row.model_id)
			: selectedRun?.modelSlugs ?? []
	).slice(0, 4);
	const step3StatusLabel = synthesisBusy
		? t("fusing")
		: displayedSynthesis || selectedRun?.isSynthesised
			? t("fused")
		: t("selected");
	const analysisView =
		displayRun?.analysis_json ??
		((selectedRun?.analysisFindings as CouncilAnalysis | null) ?? null);
	const analysisSections = useMemo(() => {
		if (!analysisView) return null;

		const agreement = (Array.isArray(analysisView.agreement) ? analysisView.agreement : [])
			.map((item) => {
				const point = cleanText(item?.point);
				const supporting_models = Array.isArray(item?.supporting_models)
					? item.supporting_models
							.map((model) => cleanText(model))
							.filter(Boolean)
					: [];
				const confidence = isConfidence(item?.confidence) ? item.confidence : null;
				return { point, supporting_models, confidence };
			})
			.filter(
				(item) =>
					item.point.length > 0 ||
					item.supporting_models.length > 0 ||
					item.confidence !== null,
			);

		const key_differences = (
			Array.isArray(analysisView.key_differences) ? analysisView.key_differences : []
		)
			.map((item) => {
				const topic = cleanText(item?.topic);
				const stances = Array.isArray(item?.stances)
					? item.stances
							.map((stance) => ({
								model: cleanText(stance?.model),
								stance: cleanText(stance?.stance),
							}))
							.filter((stance) => stance.model.length > 0 || stance.stance.length > 0)
					: [];
				return { topic, stances };
			})
			.filter((item) => item.topic.length > 0 || item.stances.length > 0);

		const partial_coverage = (
			Array.isArray(analysisView.partial_coverage) ? analysisView.partial_coverage : []
		)
			.map((item) => {
				const point = cleanText(item?.point);
				const models = Array.isArray(item?.models)
					? item.models
							.map((model) => cleanText(model))
							.filter(Boolean)
					: [];
				return { point, models };
			})
			.filter((item) => item.point.length > 0 || item.models.length > 0);

		const unique_insights = (
			Array.isArray(analysisView.unique_insights) ? analysisView.unique_insights : []
		)
			.map((item) => ({
				model: cleanText(item?.model),
				insight: cleanText(item?.insight),
			}))
			.filter((item) => item.model.length > 0 || item.insight.length > 0);

		const blind_spots = (Array.isArray(analysisView.blind_spots) ? analysisView.blind_spots : [])
			.map((item) => cleanText(item))
			.filter(Boolean);

		return {
			agreement,
			key_differences,
			partial_coverage,
			unique_insights,
			blind_spots,
		};
	}, [analysisView]);
	// What one fused source contributed, from data the page already has: its
	// result row, and the analysis' agreements and unique insights that name it.
	const summariseFusedSource = (modelId: string) => {
		const result = runSourceResults.find((row) => row.model_id === modelId) ?? null;
		const names = new Set([modelId.toLowerCase(), getLabel(modelId).toLowerCase()]);
		const namesSource = (value: string) => names.has(value.trim().toLowerCase());
		return {
			status: result?.status ?? null,
			failed: result?.status === "failed",
			error: result?.error ?? null,
			outputTokens: typeof result?.output_tokens === "number" ? result.output_tokens : null,
			latencyMs: typeof result?.latency_ms === "number" ? result.latency_ms : null,
			agreementCount: analysisSections
				? analysisSections.agreement.filter((item) => item.supporting_models.some(namesSource)).length
				: null,
			uniqueInsight:
				analysisSections?.unique_insights.find((item) => namesSource(item.model) && item.insight)?.insight ?? null,
		};
	};
	const analysisCategoryRows = analysisSections
		? [
				{
					key: "agreement" as AnalysisCategoryKey,
					label: t("analysisCategories.agreement"),
					points: analysisSections.agreement
						.map((item) => item.point)
						.filter(Boolean),
				},
				{
					key: "key_differences" as AnalysisCategoryKey,
					label: t("analysisCategories.keyDifferences"),
					points: analysisSections.key_differences
						.map((item) => {
							if (item.topic) return item.topic;
							const stanceText = item.stances
								.map((stance) =>
									stance.model && stance.stance
										? `${stance.model}: ${stance.stance}`
										: stance.model || stance.stance,
								)
								.filter(Boolean)
								.join(" | ");
							return stanceText;
						})
						.filter(Boolean),
				},
				{
					key: "partial_coverage" as AnalysisCategoryKey,
					label: t("analysisCategories.partialCoverage"),
					points: analysisSections.partial_coverage
						.map((item) => item.point)
						.filter(Boolean),
				},
				{
					key: "unique_insights" as AnalysisCategoryKey,
					label: t("analysisCategories.uniqueInsights"),
					points: analysisSections.unique_insights
						.map((item) => item.insight)
						.filter(Boolean),
				},
				{
					key: "blind_spots" as AnalysisCategoryKey,
					label: t("analysisCategories.blindSpots"),
					points: analysisSections.blind_spots.filter(Boolean),
				},
			]
		: [];
	const analysisHasRenderableContent = analysisCategoryRows.some(
		(section) => section.points.length > 0,
	);
	const hasStructuredAnalysis = Boolean(analysisView);
	const showStep3 =
		hasStructuredAnalysis ||
		Boolean(displayedSynthesis) ||
		Boolean(selectedRun?.isSynthesised);
	return {
		synthesisScrollRef,
		selectedRun,
		translatedStatus,
		isHydratingInitialRun,
		shouldCenterComposer,
		mobileRunTriggerLabel,
		runSourceResults,
		sourceModelForView,
		sourceViewResult,
		selectedRunSynthesisModel,
		step1InFlight,
		showStep2,
		successfulSourceCount,
		failedSourceCount,
		totalSourceOutputTokens,
		runReadyForSynthesis,
		synthesisNeedsQuorum,
		showSynthesisError,
		runIsRetryingSources,
		synthesisBusy,
		displayedSynthesis,
		step3ModelId,
		step3ModelLabel,
		fusedSourceModelIds,
		step3StatusLabel,
		analysisSections,
		summariseFusedSource,
		analysisCategoryRows,
		analysisHasRenderableContent,
		showStep3,
	};
}

export type CouncilRunView = ReturnType<typeof useCouncilRunView>;
