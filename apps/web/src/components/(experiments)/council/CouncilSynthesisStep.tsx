// Council step 2: choose the synthesis model, run synthesis and browse the analysis findings.
import { useTranslations } from "@/i18n/react";
import { AlertCircle, ChevronDown, CheckCircle2, Clock3, Lightbulb, X } from "lucide-react";
import { RoomWorkingIndicator } from "@/components/(chat)/RoomWorkingIndicator";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import { cn } from "@/lib/utils";
import type { AnalysisCategoryKey, SetState } from "./councilTypes";
import { ModelSearchSelect } from "./ModelSearchSelect";
import type { CouncilModelDisplay } from "./useCouncilModels";
import type { CouncilRunActions } from "./useCouncilRunActions";
import type { CouncilRunView } from "./useCouncilRunView";

type CouncilSynthesisStepProps = {
	selectedRun: ExperimentsCouncilRunRecord;
	view: CouncilRunView;
	modelDisplay: CouncilModelDisplay;
	modelOptions: string[];
	expandedAnalysisCategory: AnalysisCategoryKey | null;
	setExpandedAnalysisCategory: SetState<AnalysisCategoryKey | null>;
	updateRunSynthesisModel: CouncilRunActions["updateRunSynthesisModel"];
	synthesizeRun: CouncilRunActions["synthesizeRun"];
};

export function CouncilSynthesisStep({
	selectedRun,
	view,
	modelDisplay,
	modelOptions,
	expandedAnalysisCategory,
	setExpandedAnalysisCategory,
	updateRunSynthesisModel,
	synthesizeRun,
}: CouncilSynthesisStepProps) {
	const t = useTranslations("Product.experimentsCouncil");
	const {
		selectedRunSynthesisModel,
		successfulSourceCount,
		synthesisNeedsQuorum,
		showSynthesisError,
		runIsRetryingSources,
		synthesisBusy,
		analysisSections,
		analysisCategoryRows,
		analysisHasRenderableContent,
	} = view;
	const {
		getLabel,
		getOptionLogoId,
		isFavoriteModel,
		getModelReleaseDate,
	} = modelDisplay;
	return (
		<>
			<div className="h-px w-full bg-border" />

			<div className="space-y-3">
				<div className="flex items-center justify-between">
	<p className="text-sm font-semibold">{t("step", { number: 2 })}</p>
	<p className="text-xs text-muted-foreground">{t("chooseSynthesiser")}</p>
				</div>
				<div className="space-y-2">
	<p className="text-sm font-medium">{t("synthesis")}</p>
					<div className="flex items-center gap-2">
						<div className="min-w-0 flex-1">
							<ModelSearchSelect
								value={selectedRunSynthesisModel}
								options={modelOptions}
								onSelect={(next) => {
									void updateRunSynthesisModel(selectedRun, next);
								}}
								getLabel={getLabel}
								getLogoIdForOption={getOptionLogoId}
								isFavorite={isFavoriteModel}
								getReleaseDate={getModelReleaseDate}
								placeholder={t("selectSynthesisModelPlaceholder")}
								showSelectedLogoInTrigger
								className="h-8 w-full min-w-0 rounded-md border border-border bg-background px-2"
							/>
						</div>
						<Button
							className="shrink-0"
							onClick={() => {
								if (!selectedRun.id) return;
								void synthesizeRun(selectedRun.id);
							}}
							disabled={
								!selectedRun.id ||
								!selectedRunSynthesisModel ||
								successfulSourceCount < 2 ||
								synthesisBusy ||
								runIsRetryingSources
							}
						>
			{synthesisBusy ? <RoomWorkingIndicator label={t("synthesisingIndicator")} size={16} showLabel={false} /> : <Lightbulb className="mr-2 h-4 w-4" />}
			{synthesisBusy ? t("synthesising") : selectedRun.isSynthesised ? t("resynthesise") : t("synthesize")}
						</Button>
					</div>
					{showSynthesisError ? (
						<Callout tone="critical" role="alert">
		{t("synthesisQuorumError")}
						</Callout>
					) : synthesisNeedsQuorum ? (
						<Callout tone="info">
		{t("synthesisQuorumPending")}
						</Callout>
					) : null}
				</div>

				{analysisSections ? (
					<div className="space-y-2">
						<div className="h-px w-full bg-border" />
								<p className="text-sm font-medium">{t("analysis")}</p>
						<div className="space-y-2">
							{analysisHasRenderableContent ? (
								<div className="space-y-2">
									{analysisCategoryRows.map((section) => {
										const isExpanded =
											expandedAnalysisCategory === section.key;
										const Icon =
											section.key === "agreement"
												? CheckCircle2
												: section.key === "key_differences"
													? AlertCircle
													: section.key === "partial_coverage"
														? Clock3
														: section.key === "unique_insights"
															? Lightbulb
															: X;
										return (
											<div
												key={section.key}
												className={cn(
													"rounded-md border border-border bg-muted/30 p-3 transition-all duration-200",
													isExpanded
														? "shadow-sm ring-1 ring-zinc-200/70 dark:ring-zinc-700/60"
														: "ring-0",
												)}
											>
												<button
													type="button"
													className="w-full text-left"
													aria-expanded={isExpanded}
													onClick={() =>
														setExpandedAnalysisCategory((current) =>
															current === section.key ? null : section.key,
														)
													}
												>
													<div className="flex items-center justify-between gap-3 text-foreground">
														<div className="flex min-w-0 items-center gap-2">
															<Icon className="h-3.5 w-3.5 shrink-0" />
															<p className="truncate text-sm font-medium">
																{section.label}
															</p>
														</div>
														<div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
															<span>{section.points.length}</span>
															<ChevronDown
																className={cn(
																	"h-3.5 w-3.5 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
																	isExpanded ? "rotate-180" : "rotate-0",
																)}
															/>
														</div>
													</div>
													{section.points.length > 0 ? (
														<div className="relative mt-2">
															<div
																className={cn(
																	"grid transition-[grid-template-rows,opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
																	isExpanded
																		? "pointer-events-none grid-rows-[0fr] -translate-y-0.5 opacity-0"
																		: "grid-rows-[1fr] translate-y-0 opacity-100",
																)}
															>
																<p className="overflow-hidden truncate text-xs text-muted-foreground">
																	{section.points[0]}
																</p>
															</div>
															<div
																className={cn(
																	"grid transition-[grid-template-rows,opacity,transform] duration-400 ease-[cubic-bezier(0.22,1,0.36,1)]",
																	isExpanded
																		? "mt-1 grid-rows-[1fr] translate-y-0 opacity-100"
																		: "pointer-events-none grid-rows-[0fr] -translate-y-0.5 opacity-0",
																)}
															>
																<ul className="ml-1 overflow-hidden list-inside list-disc space-y-1 text-xs text-foreground/80">
																	{section.points.map((point, index) => (
																		<li key={`${section.key}-${index}`}>{point}</li>
																	))}
																</ul>
															</div>
														</div>
													) : (
										<p className="mt-2 text-xs text-muted-foreground">{t("noPoints")}</p>
													)}
												</button>
											</div>
										);
									})}
								</div>
							) : (
								<div className="text-muted-foreground">
				{t("analysisNoFindings")}
								</div>
							)}
						</div>
					</div>
				) : null}
			</div>
		</>
	);
}
