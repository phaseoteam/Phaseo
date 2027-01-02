import { useEffect, useState } from "react";
import { useTranslations } from "@/i18n/react";
import { AIGeneratedNotice } from "@/components/(chat)/AIGeneratedNotice";
import { ChatRoomSwitcher } from "@/components/(chat)/ChatRoomSwitcher";
import { useInitialChatAuth } from "@/components/(chat)/ChatAuthProvider";
import { RoomSearchDialog } from "@/components/(chat)/RoomSearchDialog";
import { Callout } from "@/components/ui/callout";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import type {
	ExperimentsCouncilPresetRecord,
	ExperimentsCouncilRunRecord,
} from "@/lib/indexeddb/experimentsCouncil";
import { cn } from "@/lib/utils";
import type { AnalysisCategoryKey } from "./council/councilTypes";
import { useCouncilErrorLocalizer } from "./council/useCouncilErrorLocalizer";
import { useCouncilModels } from "./council/useCouncilModels";
import { useCouncilPresets } from "./council/useCouncilPresets";
import { useCouncilRunActions } from "./council/useCouncilRunActions";
import { useCouncilRunView } from "./council/useCouncilRunView";
import { CouncilRunSidebar } from "./council/CouncilRunSidebar";
import { CouncilHeader } from "./council/CouncilHeader";
import { CouncilMobileRunPicker } from "./council/CouncilMobileRunPicker";
import { CouncilSourceStep } from "./council/CouncilSourceStep";
import { CouncilSynthesisStep } from "./council/CouncilSynthesisStep";
import { CouncilHiddenSourcePanel } from "./council/CouncilHiddenSourcePanel";
import { CouncilFusedAnswer } from "./council/CouncilFusedAnswer";
import { CouncilNewRunPanel } from "./council/CouncilNewRunPanel";
import { CouncilComposer } from "./council/CouncilComposer";
import { CouncilSourceInspectorSheet } from "./council/CouncilSourceInspectorSheet";

type CouncilClientProps = {
	models: GatewaySupportedModel[];
	initialPresets?: ExperimentsCouncilPresetRecord[];
	initialSelectedRunId?: number | null;
	routeBasePath?: string;
};

export default function CouncilClient({
	models,
	initialPresets = [],
	initialSelectedRunId = null,
	routeBasePath = "/experiments/council",
}: CouncilClientProps) {
	const t = useTranslations("Product.experimentsCouncil");
	const tChat = useTranslations("Product.chat");
	const localizeCouncilError = useCouncilErrorLocalizer();
	const initialAuth = useInitialChatAuth();
	const [dayPeriod, setDayPeriod] = useState<"morning" | "afternoon" | "evening">("morning");
	const [prompt, setPrompt] = useState("");
	const [runs, setRuns] = useState<ExperimentsCouncilRunRecord[]>([]);
	const [selectedRunId, setSelectedRunId] = useState<number | null>(initialSelectedRunId);
	const [runsLoaded, setRunsLoaded] = useState(false);
	const [selectedSourceModelId, setSelectedSourceModelId] = useState<string | null>(null);
	const [expandedAnalysisCategory, setExpandedAnalysisCategory] = useState<AnalysisCategoryKey | null>(null);
	const [expandedSourceDialogOpen, setExpandedSourceDialogOpen] = useState(false);
	const [mobileRunPickerOpen, setMobileRunPickerOpen] = useState(false);
	const [searchOpen, setSearchOpen] = useState(false);
	const [runEditMode, setRunEditMode] = useState(false);
	const [selectedRunIds, setSelectedRunIds] = useState<Set<number>>(() => new Set());
	const [errorMessage, setErrorMessage] = useState<string | null>(null);

	useEffect(() => {
		const hour = new Date().getHours();
		setDayPeriod(hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening");
	}, []);

	const { availableModels, modelOptions, modelDisplay } = useCouncilModels(models);

	const displayName = initialAuth?.user?.displayName?.trim();
	const firstName = displayName?.split(/\s+/)[0] || undefined;

	const presetState = useCouncilPresets({
		initialPresets,
		modelOptions,
		setRuns,
		setRunsLoaded,
		setErrorMessage,
	});
	const { selectedPreset, setIsSavingPresetInline, setPresetNameDraft } = presetState;

	useEffect(() => {
		setSelectedRunId(initialSelectedRunId ?? null);
	}, [initialSelectedRunId]);

	useEffect(() => {
		setSelectedSourceModelId(null);
		setExpandedAnalysisCategory(null);
		setExpandedSourceDialogOpen(false);
	}, [selectedRunId]);

	useEffect(() => {
		const selectedIsSystemCustom =
			selectedPreset?.sourceStore === "presets" && selectedPreset.key === "custom";
		if (!selectedIsSystemCustom) {
			setIsSavingPresetInline(false);
			setPresetNameDraft("");
		}
	}, [selectedPreset?.key, selectedPreset?.sourceStore, setIsSavingPresetInline, setPresetNameDraft]);
	const {
		creatingRun,
		synthesisingRunId,
		retryingRunId,
		streamedSynthesisByRunId,
		pendingSynthesisModelByRunId,
		updateRunSynthesisModel,
		openRunById,
		toggleRunSelection,
		deleteSelectedRuns,
		openInChat,
		createRun,
		retryFailedSources,
		synthesizeRun,
	} = useCouncilRunActions({
		runs,
		setRuns,
		selectedPreset,
		prompt,
		setPrompt,
		setErrorMessage,
		selectedRunId,
		setSelectedRunId,
		setSelectedSourceModelId,
		selectedRunIds,
		setSelectedRunIds,
		setRunEditMode,
		modelOptions,
		routeBasePath,
	});
	const runView = useCouncilRunView({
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
		getLabel: modelDisplay.getLabel,
	});
	const {
		selectedRun,
		translatedStatus,
		isHydratingInitialRun,
		shouldCenterComposer,
		mobileRunTriggerLabel,
		sourceModelForView,
		showStep2,
		showStep3,
	} = runView;

	return (
		<SidebarProvider contained defaultOpen className="flex h-full min-h-0 flex-1 overflow-hidden [&_button]:rounded-md">
			<CouncilRunSidebar
				runs={runs}
				selectedRunId={selectedRunId}
				routeBasePath={routeBasePath}
				translatedStatus={translatedStatus}
				openRunById={openRunById}
				setSearchOpen={setSearchOpen}
				runEdit={{
					runEditMode,
					setRunEditMode,
					selectedRunIds,
					setSelectedRunIds,
					toggleRunSelection,
					deleteSelectedRuns,
				}}
			/>

			<SidebarInset className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
				<CouncilHeader
					selectedRun={selectedRun}
					availableModels={availableModels}
					modelOptions={modelOptions}
					presetState={presetState}
					modelDisplay={modelDisplay}
				/>
				<div
					className={cn(
						"mx-auto flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-4 py-6 sm:px-6 lg:px-8",
						selectedRun ? (sourceModelForView ? "max-w-5xl" : "max-w-4xl") : "max-w-[1600px]",
					)}
				>
					{routeBasePath === "/chat/fusion" ? (
						<div className="-mx-2 mb-4 md:hidden">
							<ChatRoomSwitcher />
						</div>
					) : null}
					<CouncilMobileRunPicker
						mobileRunPickerOpen={mobileRunPickerOpen}
						setMobileRunPickerOpen={setMobileRunPickerOpen}
						mobileRunTriggerLabel={mobileRunTriggerLabel}
						runs={runs}
						selectedRunId={selectedRunId}
						translatedStatus={translatedStatus}
						openRunById={openRunById}
					/>
					{selectedRun ? (
						<div className="flex flex-col gap-5">
							<div className="space-y-1">
											<p className="text-xs font-medium text-muted-foreground">{t("prompt")}</p>
								<div className="rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground">
									{selectedRun.originalPrompt}
								</div>
							</div>

							<div className="order-2 grid grid-cols-1 gap-5">
								<div className="flex flex-col-reverse gap-5">
									<CouncilSourceStep
										selectedRun={selectedRun}
										view={runView}
										modelDisplay={modelDisplay}
										retryFailedSources={retryFailedSources}
										setSelectedSourceModelId={setSelectedSourceModelId}
									/>

									{showStep2 ? (
										<CouncilSynthesisStep
											selectedRun={selectedRun}
											view={runView}
											modelDisplay={modelDisplay}
											modelOptions={modelOptions}
											expandedAnalysisCategory={expandedAnalysisCategory}
											setExpandedAnalysisCategory={setExpandedAnalysisCategory}
											updateRunSynthesisModel={updateRunSynthesisModel}
											synthesizeRun={synthesizeRun}
										/>
									) : null}
								</div>

								{sourceModelForView ? (
									<CouncilHiddenSourcePanel
										selectedRun={selectedRun}
										view={runView}
										modelDisplay={modelDisplay}
										expandedSourceDialogOpen={expandedSourceDialogOpen}
										setExpandedSourceDialogOpen={setExpandedSourceDialogOpen}
										openInChat={openInChat}
									/>
								) : null}
							</div>

							{showStep3 ? (
								<CouncilFusedAnswer
									selectedRun={selectedRun}
									view={runView}
									modelDisplay={modelDisplay}
									openInChat={openInChat}
								/>
							) : null}

							{errorMessage ? (
								<Callout tone="critical" role="alert">
									{localizeCouncilError(errorMessage)}
								</Callout>
							) : null}
						</div>
					) : isHydratingInitialRun ? (
						<div className="space-y-5">
							<div className="space-y-1">
								<div className="h-4 w-16 rounded-md bg-muted" />
								<div className="h-10 rounded-md border border-border bg-muted/30" />
							</div>
							<div className="space-y-3">
								<div className="h-5 w-14 rounded-md bg-muted" />
								<div className="h-10 rounded-md border border-border bg-muted/30" />
								<div className="h-14 rounded-md border border-border bg-muted/30" />
								<div className="h-14 rounded-md border border-border bg-muted/30" />
							</div>
							<div className="h-9 w-40 rounded-md bg-muted" />
						</div>
					) : (
						<CouncilNewRunPanel
							heading={routeBasePath === "/chat/fusion" ? tChat("fusion") : undefined}
							description={routeBasePath === "/chat/fusion" ? tChat("fusionDescription") : undefined}
							dayPeriod={dayPeriod}
							firstName={firstName}
							setPrompt={setPrompt}
							errorMessage={errorMessage}
							shouldCenterComposer={shouldCenterComposer}
							presetState={presetState}
							modelOptions={modelOptions}
							modelDisplay={modelDisplay}
						/>
					)}
					{selectedRun ? <AIGeneratedNotice className="mt-4" /> : null}
				</div>
				{!selectedRun && !isHydratingInitialRun ? (
					<CouncilComposer
						prompt={prompt}
						setPrompt={setPrompt}
						creatingRun={creatingRun}
						selectedPreset={selectedPreset}
						createRun={createRun}
					/>
				) : null}
			</SidebarInset>
			<CouncilSourceInspectorSheet
				selectedRun={selectedRun}
				view={runView}
				modelDisplay={modelDisplay}
				setSelectedSourceModelId={setSelectedSourceModelId}
				openInChat={openInChat}
			/>
			<RoomSearchDialog
				open={searchOpen}
				onOpenChange={setSearchOpen}
				title={t("searchFusionsTitle")}
				placeholder={t("searchFusionsPlaceholder")}
				emptyLabel={t("noFusionsFound")}
				groupLabel={t("fusionsGroupLabel")}
				conversations={runs.map((run) => ({
					id: String(run.id),
					title: run.originalPrompt,
				}))}
				onSelectConversation={(conversation) => {
					const runId = Number(conversation.id);
					if (!Number.isFinite(runId)) return;
					setSearchOpen(false);
					openRunById(runId);
				}}
			/>
		</SidebarProvider>
	);
}
