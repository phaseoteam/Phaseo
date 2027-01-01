// Side sheet with one source model's full response.
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { useTranslations } from "@/i18n/react";
import { ArrowRight } from "lucide-react";
import { Streamdown } from "streamdown";
import { Logo } from "@/components/Logo";
import { RoomWorkingIndicator } from "@/components/(chat)/RoomWorkingIndicator";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	ProviderInspectorSheet,
	ProviderInspectorSheetContent,
	ProviderInspectorSheetDescription,
	ProviderInspectorSheetHeader,
	ProviderInspectorSheetTitle,
} from "@/components/(data)/model/pricing/ProviderInspectorSheet";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import type { SetState } from "./councilTypes";
import { getLogoId } from "./councilHelpers";
import { useCouncilErrorLocalizer } from "./useCouncilErrorLocalizer";
import type { CouncilModelDisplay } from "./useCouncilModels";
import type { CouncilRunActions } from "./useCouncilRunActions";
import type { CouncilRunView } from "./useCouncilRunView";

type CouncilSourceInspectorSheetProps = {
	selectedRun: ExperimentsCouncilRunRecord | null;
	view: CouncilRunView;
	modelDisplay: CouncilModelDisplay;
	setSelectedSourceModelId: SetState<string | null>;
	openInChat: CouncilRunActions["openInChat"];
};

export function CouncilSourceInspectorSheet({
	selectedRun,
	view,
	modelDisplay,
	setSelectedSourceModelId,
	openInChat,
}: CouncilSourceInspectorSheetProps) {
	const format = useDisplayFormatters();
	const t = useTranslations("Product.experimentsCouncil");
	const localizeCouncilError = useCouncilErrorLocalizer();
	const {
		sourceModelForView,
		sourceViewResult,
	} = view;
	const {
		getLabel,
		getOptionLogoId,
	} = modelDisplay;
	return (
		<ProviderInspectorSheet
			open={Boolean(sourceModelForView)}
			onOpenChange={(open) => {
				if (!open) setSelectedSourceModelId(null);
			}}
		>
			<ProviderInspectorSheetContent
				className="w-[min(92vw,42rem)] max-w-none gap-0 p-0 sm:max-w-2xl"
			>
				<ProviderInspectorSheetHeader className="border-b border-border/70 px-5 py-4 pr-14 text-left">
					<div className="flex min-w-0 items-center gap-3">
						<span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-background">
							{sourceModelForView ? (
								<Logo
									id={getLogoId(getOptionLogoId(sourceModelForView))}
									alt=""
									width={18}
									height={18}
									className="h-[18px] w-[18px] rounded-none object-contain"
								/>
							) : null}
						</span>
						<div className="min-w-0">
							<ProviderInspectorSheetTitle className="truncate">
													{sourceModelForView ? getLabel(sourceModelForView) : t("modelResponse")}
							</ProviderInspectorSheetTitle>
							<ProviderInspectorSheetDescription>
								{sourceViewResult?.status === "completed"
									? t("outputSummary", { tokens: sourceViewResult.output_tokens != null ? format.number(sourceViewResult.output_tokens) : "—", tokenLabel: t("outputTokens"), seconds: format.number((sourceViewResult.latency_ms ?? 0) / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1, notation: "standard" }) })
									: sourceViewResult?.status === "failed"
										? t("generationFailed")
														: t("generatingResponse")}
							</ProviderInspectorSheetDescription>
						</div>
					</div>
				</ProviderInspectorSheetHeader>
				<ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-y-contain">
					<div className="px-5 py-5 text-sm leading-7">
						{sourceViewResult ? (
							<Streamdown>
									{localizeCouncilError(sourceViewResult.output_text ?? sourceViewResult.error) ?? t("noOutputYet")}
							</Streamdown>
						) : (
							<div className="flex min-h-48 items-center justify-center text-muted-foreground">
														<RoomWorkingIndicator label={t("waitingForOutput")} />
							</div>
						)}
					</div>
				</ScrollArea>
				{sourceViewResult?.output_text && selectedRun ? (
					<div className="mt-auto border-t border-border px-5 py-4">
						<Button
							variant="outline"
							className="w-full justify-between rounded-md"
							onClick={() =>
								openInChat(
									sourceViewResult.model_id,
									`Continue this conversation from the source-model draft.\n\nOriginal question:\n${selectedRun.originalPrompt}\n\nDraft answer:\n${sourceViewResult.output_text}`,
								)
							}
						>
													{t("continueInChat")}
							<ArrowRight className="h-4 w-4" />
						</Button>
					</div>
				) : null}
			</ProviderInspectorSheetContent>
		</ProviderInspectorSheet>
	);
}
