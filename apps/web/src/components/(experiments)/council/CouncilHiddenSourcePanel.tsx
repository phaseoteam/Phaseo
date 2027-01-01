// Hidden inline view of the selected source response, kept for its expand dialog.
import { useTranslations } from "@/i18n/react";
import { ArrowRight, Expand } from "lucide-react";
import { Streamdown } from "streamdown";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import type { SetState } from "./councilTypes";
import { useCouncilErrorLocalizer } from "./useCouncilErrorLocalizer";
import type { CouncilModelDisplay } from "./useCouncilModels";
import type { CouncilRunActions } from "./useCouncilRunActions";
import type { CouncilRunView } from "./useCouncilRunView";

type CouncilHiddenSourcePanelProps = {
	selectedRun: ExperimentsCouncilRunRecord;
	view: CouncilRunView;
	modelDisplay: CouncilModelDisplay;
	expandedSourceDialogOpen: boolean;
	setExpandedSourceDialogOpen: SetState<boolean>;
	openInChat: CouncilRunActions["openInChat"];
};

export function CouncilHiddenSourcePanel({
	selectedRun,
	view,
	modelDisplay,
	expandedSourceDialogOpen,
	setExpandedSourceDialogOpen,
	openInChat,
}: CouncilHiddenSourcePanelProps) {
	const t = useTranslations("Product.experimentsCouncil");
	const localizeCouncilError = useCouncilErrorLocalizer();
	const {
		sourceViewResult,
	} = view;
	const {
		getLabel,
	} = modelDisplay;
	return (
		<div className="hidden">
			<div className="flex items-center justify-between gap-3">
								<p className="text-sm font-medium">{t("selectedResponse")}</p>
				{sourceViewResult?.output_text ? (
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="h-7 w-7"
						onClick={() => setExpandedSourceDialogOpen(true)}
								aria-label={t("expandSelectedResponse")}
					>
						<Expand className="h-3.5 w-3.5" />
					</Button>
				) : null}
			</div>
			<div className="h-px w-full bg-border" />
			{sourceViewResult ? (
				<div className="space-y-3">
					<div className="max-h-[480px] overflow-auto p-1 text-sm leading-6">
				<Streamdown>{localizeCouncilError(sourceViewResult.output_text ?? sourceViewResult.error) ?? t("noOutputYet")}</Streamdown>
					</div>
					{sourceViewResult.output_text ? (
						<Button
							variant="outline"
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
					) : null}
				</div>
			) : (
				<div className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
					{t("waitingForOutput")}
				</div>
			)}
			<Dialog
				open={expandedSourceDialogOpen}
				onOpenChange={setExpandedSourceDialogOpen}
			>
				<DialogContent className="w-[96vw] max-w-6xl max-h-[90vh] overflow-hidden p-0">
							<DialogTitle className="sr-only">{t("expandedSelectedResponseTitle")}</DialogTitle>
							<DialogDescription className="sr-only">
								{t("expandedSelectedResponseDescription")}
					</DialogDescription>
					<div className="flex h-full max-h-[90vh] flex-col">
						<div className="border-b border-border px-4 py-3">
							<p className="text-sm font-medium">
								{sourceViewResult ? getLabel(sourceViewResult.model_id) : t("selectedResponse")}
							</p>
						</div>
						<div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-sm leading-6">
							<Streamdown>
					{localizeCouncilError(sourceViewResult?.output_text ?? sourceViewResult?.error) ?? t("noOutputYet")}
							</Streamdown>
						</div>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}
