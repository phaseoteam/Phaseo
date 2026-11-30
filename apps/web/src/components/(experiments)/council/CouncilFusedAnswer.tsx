// Council step 3: the fused answer, its source models and the continue-in-Chat action.
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { useTranslations } from "@/i18n/react";
import { AlertCircle, ArrowRight } from "lucide-react";
import { Streamdown } from "streamdown";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import {
	HoverCard,
	HoverCardBody,
	HoverCardContent,
	HoverCardFacts,
	HoverCardTitle,
	HoverCardTrigger,
	joinMeta,
} from "@/components/ui/hover-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import { cn } from "@/lib/utils";
import { DEFAULT_MODEL_OPTIONS, getLogoId } from "./councilHelpers";
import { useCouncilErrorLocalizer } from "./useCouncilErrorLocalizer";
import type { CouncilModelDisplay } from "./useCouncilModels";
import type { CouncilRunActions } from "./useCouncilRunActions";
import type { CouncilRunView } from "./useCouncilRunView";

type CouncilFusedAnswerProps = {
	selectedRun: ExperimentsCouncilRunRecord;
	view: CouncilRunView;
	modelDisplay: CouncilModelDisplay;
	openInChat: CouncilRunActions["openInChat"];
};

export function CouncilFusedAnswer({
	selectedRun,
	view,
	modelDisplay,
	openInChat,
}: CouncilFusedAnswerProps) {
	const format = useDisplayFormatters();
	const t = useTranslations("Product.experimentsCouncil");
	const tCards = useTranslations("Common.ui.hoverCards");
	const localizeCouncilError = useCouncilErrorLocalizer();
	const {
		synthesisScrollRef,
		selectedRunSynthesisModel,
		runReadyForSynthesis,
		synthesisBusy,
		displayedSynthesis,
		step3ModelId,
		step3ModelLabel,
		fusedSourceModelIds,
		step3StatusLabel,
		summariseFusedSource,
	} = view;
	const {
		modelMetaById,
		getLabel,
		getOptionLogoId,
	} = modelDisplay;
	return (
		<div className="order-1 space-y-3">
			<div className="h-px w-full bg-border" />
			<div className="flex items-center justify-between">
				<p className="text-sm font-semibold">{t("step", { number: 3 })}</p>
				<p className="text-xs text-muted-foreground">{t("stepFinal")}</p>
			</div>
			<div className="space-y-3 rounded-md border border-border bg-card p-4">
				<div className="flex items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2">
					<span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border bg-background">
						<Logo
							id={getLogoId(getOptionLogoId(step3ModelId))}
							alt={step3ModelId}
							width={14}
							height={14}
							className="h-3.5 w-3.5 rounded-none object-contain"
						/>
					</span>
						<p className="truncate text-sm font-medium text-foreground">
							{step3ModelLabel}
						</p>
					</div>
					<div className="flex shrink-0 items-center gap-2">
					<div className="flex items-center">
						{fusedSourceModelIds.map((modelId, index) => {
							const source = summariseFusedSource(modelId);
							const organisationName = modelMetaById.get(modelId)?.organisationName;
							return (
							<HoverCard key={`fused-${modelId}-${index}`} openDelay={150} closeDelay={80}>
								<HoverCardTrigger asChild>
									<button
										type="button"
								className={cn(
									"inline-flex h-5 w-5 cursor-help items-center justify-center rounded-md border border-border bg-background outline-none transition-transform hover:z-10 hover:-translate-y-0.5 hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring/50",
									index > 0 ? "-ml-1.5" : "",
								)}
									aria-label={tCards("sourceDetails", { model: getLabel(modelId) })}
								>
									<Logo
										id={getLogoId(getOptionLogoId(modelId))}
										alt=""
										width={10}
										height={10}
										className="h-2.5 w-2.5 rounded-none object-contain"
									/>
									</button>
								</HoverCardTrigger>
								<HoverCardContent side="top" align="end" className="w-72">
									<HoverCardBody>
										<HoverCardTitle
											icon={<Logo id={getLogoId(getOptionLogoId(modelId))} alt="" width={16} height={16} className="h-4 w-4 rounded-none object-contain" />}
											title={getLabel(modelId)}
											meta={joinMeta([
												organisationName,
												<code key="id" className="font-mono text-[11px]">{modelId}</code>,
											])}
										/>
										{source.failed ? (
											<Alert variant="destructive" className="rounded-md px-3 py-2 text-xs">
												<AlertCircle />
												<AlertTitle>{tCards("sourceFailed")}</AlertTitle>
												{source.error ? (
													<AlertDescription className="line-clamp-3 text-xs">
														{localizeCouncilError(source.error)}
													</AlertDescription>
												) : null}
											</Alert>
										) : null}
										<HoverCardFacts
											rows={[
												source.status
													? {
															key: "status",
															label: tCards("status"),
															value: source.failed ? tCards("sourceFailed") : tCards("sourceCompleted"),
														}
													: null,
												source.outputTokens !== null
													? {
															key: "tokens",
															label: tCards("outputTokens"),
															value: <span className="tabular-nums">{format.number(source.outputTokens)}</span>,
														}
													: null,
												source.latencyMs !== null
													? {
															key: "latency",
															label: tCards("latency"),
															value: <span className="tabular-nums">{format.latency(source.latencyMs) ?? "-"}</span>,
														}
													: null,
												source.agreementCount !== null
													? {
															key: "agreements",
															label: tCards("agreements"),
															value: <span className="tabular-nums">{format.number(source.agreementCount)}</span>,
														}
													: null,
												source.uniqueInsight
													? {
															key: "insight",
															label: tCards("uniqueInsight"),
															value: <span className="line-clamp-2">{source.uniqueInsight}</span>,
														}
													: null,
											]}
										/>
									</HoverCardBody>
								</HoverCardContent>
							</HoverCard>
							);
						})}
						</div>
						<span
							className={cn(
								"inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-[11px] font-medium",
								synthesisBusy
									? "border-border bg-muted text-foreground"
									: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
							)}
						>
							{step3StatusLabel}
						</span>
					</div>
				</div>
				<div className="h-px w-full bg-border" />
				{displayedSynthesis ? (
					<ScrollArea
						className="h-[min(710px,60vh)] min-h-[360px]"
						viewportClassName="overscroll-contain p-1 pr-3 text-sm leading-6"
						viewportRef={(viewport) => {
							synthesisScrollRef.current = viewport;
						}}
					>
						<Streamdown>{displayedSynthesis}</Streamdown>
					</ScrollArea>
				) : (
					<div className="min-h-[460px] rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground lg:min-h-[360px]">
						{runReadyForSynthesis
									? t("chooseSynthesisModel")
									: selectedRun.status === "running_sources"
										? t("waitingForSources")
									: selectedRun.status === "running_fusion"
											? t("generatingFusedAnswer")
									: t("noSynthesizedOutputYet")}
				</div>
				)}
				{(selectedRun.synthesisedContent || displayedSynthesis) && !synthesisBusy ? (
					<Button
						onClick={() =>
							openInChat(
								selectedRun.synthesisedModelSlug ?? selectedRunSynthesisModel ?? selectedRun.modelSlugs[0] ?? DEFAULT_MODEL_OPTIONS[0],
								`Continue this conversation from the fused Council answer.\n\nOriginal question:\n${selectedRun.originalPrompt}\n\nFused answer:\n${selectedRun.synthesisedContent ?? displayedSynthesis ?? ""}`,
							)
						}
					>
					{t("continueInChat")}
						<ArrowRight className="h-4 w-4" />
					</Button>
				) : null}
			</div>
		</div>
	);
}
