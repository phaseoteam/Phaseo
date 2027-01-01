// Council step 1: each source model's status, with retry for failed sources.
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { useTranslations } from "@/i18n/react";
import { AlertCircle, ArrowRight, CheckCircle2, Clock3, Loader2, RotateCcw } from "lucide-react";
import { Logo } from "@/components/Logo";
import { RoomWorkingIndicator } from "@/components/(chat)/RoomWorkingIndicator";
import { Button } from "@/components/ui/button";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import { cn } from "@/lib/utils";
import type { SetState } from "./councilTypes";
import { getLogoId } from "./councilHelpers";
import type { CouncilModelDisplay } from "./useCouncilModels";
import type { CouncilRunActions } from "./useCouncilRunActions";
import type { CouncilRunView } from "./useCouncilRunView";

type CouncilSourceStepProps = {
	selectedRun: ExperimentsCouncilRunRecord;
	view: CouncilRunView;
	modelDisplay: CouncilModelDisplay;
	retryFailedSources: CouncilRunActions["retryFailedSources"];
	setSelectedSourceModelId: SetState<string | null>;
};

export function CouncilSourceStep({
	selectedRun,
	view,
	modelDisplay,
	retryFailedSources,
	setSelectedSourceModelId,
}: CouncilSourceStepProps) {
	const format = useDisplayFormatters();
	const t = useTranslations("Product.experimentsCouncil");
	const {
		translatedStatus,
		runSourceResults,
		sourceModelForView,
		step1InFlight,
		showStep2,
		successfulSourceCount,
		failedSourceCount,
		totalSourceOutputTokens,
		runIsRetryingSources,
		synthesisBusy,
	} = view;
	const {
		getLabel,
		getOptionLogoId,
	} = modelDisplay;
	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between">
		<p className="text-sm font-semibold">{t("step", { number: 1 })}</p>
				<div className="flex items-center gap-2">
					{showStep2 && failedSourceCount > 0 ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="h-7 px-2 text-xs"
							onClick={() => {
								if (!selectedRun.id) return;
								void retryFailedSources(selectedRun.id);
							}}
							disabled={!selectedRun.id || runIsRetryingSources || synthesisBusy}
						>
							{runIsRetryingSources ? (
								<Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
							) : (
								<RotateCcw className="mr-1.5 h-3.5 w-3.5" />
							)}
			{t("retryFailed")}
						</Button>
					) : null}
		<p className="text-xs text-muted-foreground">{t("runSourceModels")}</p>
				</div>
			</div>
			<div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
				{translatedStatus(selectedRun.status)} - {format.number(successfulSourceCount)} {t("complete")} - {format.number(failedSourceCount)} {t("failed")} - {format.number(totalSourceOutputTokens)} {t("outputTokens")}
			</div>
			<div className="space-y-2">
				{selectedRun.modelSlugs.map((modelId) => {
					const result = runSourceResults.find((row) => row.model_id === modelId) ?? null;
					const isActive = sourceModelForView === modelId;
					const isRetryingFailed = runIsRetryingSources && result?.status === "failed";
					const isPending = (!result && step1InFlight) || isRetryingFailed;
					const isFailed = result?.status === "failed";
					const isCompleted = result?.status === "completed" && Boolean(result.output_text);
					const outputTokens =
						typeof result?.output_tokens === "number" ? result.output_tokens : null;
					const statusLabel = isPending
								? t("running")
						: isCompleted
							? outputTokens !== null
								? t("completedWithUsage", { tokens: format.number(outputTokens), tokenLabel: t("outputTokens"), seconds: format.number((result?.latency_ms ?? 0) / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1, notation: "standard" }) })
								: t("completedWithoutUsage", { seconds: format.number((result?.latency_ms ?? 0) / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1, notation: "standard" }) })
									: isFailed
										? t("failed")
										: t("queued");
					return (
						<button
							key={modelId}
							type="button"
							onClick={() => setSelectedSourceModelId(modelId)}
							className={cn(
								"w-full rounded-md border px-3 py-2 text-left transition-colors",
								isActive
									? "border-foreground/40 bg-muted"
									: "border-border bg-card hover:bg-muted/50",
							)}
						>
							<div className="flex items-center justify-between gap-3">
								<div className="flex min-w-0 items-center gap-1">
									<span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-background">
										<Logo
											id={getLogoId(getOptionLogoId(modelId))}
											alt={modelId}
											width={14}
											height={14}
											className="h-3.5 w-3.5 rounded-none object-contain"
										/>
									</span>
									<p className="truncate text-sm font-medium">{getLabel(modelId)}</p>
								</div>
								<ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
							</div>
							<div className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
								{isPending ? (
											<RoomWorkingIndicator label={t("runningIndicator")} size={16} showLabel={false} />
								) : isFailed ? (
									<AlertCircle className="h-3.5 w-3.5 text-red-500" />
								) : isCompleted ? (
									<CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
								) : (
									<Clock3 className="h-3.5 w-3.5" />
								)}
								<span>{statusLabel}</span>
							</div>
						</button>
					);
				})}
			</div>
		</div>
	);
}
