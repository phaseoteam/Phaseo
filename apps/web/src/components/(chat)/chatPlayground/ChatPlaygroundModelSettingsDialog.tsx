// The per-model settings dialog of the Chat playground, fed by useChatModelSettingsState.
import { ModelSettingsDialog } from "@/components/(chat)/ModelSettingsDialog";
import { formatModelLabel } from "@/components/(chat)/playground/chat-playground-core";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import type { ChatModelCatalog, SetState } from "./chatPlaygroundTypes";
import type { ChatModelSettingsState } from "./useChatModelSettingsState";

type ChatPlaygroundModelSettingsDialogProps = {
	open: boolean;
	setModelSettingsOpen: SetState<boolean>;
	setModelSettingsTargetModelId: SetState<string | null>;
	settingsState: ChatModelSettingsState;
	models: GatewaySupportedModel[];
	providerOptions: ChatModelCatalog["providerOptions"];
	getSupportedProviderIdsForModel: ChatModelCatalog["getSupportedProviderIdsForModel"];
};

export function ChatPlaygroundModelSettingsDialog({
	open,
	setModelSettingsOpen,
	setModelSettingsTargetModelId,
	settingsState,
	models,
	providerOptions,
	getSupportedProviderIdsForModel,
}: ChatPlaygroundModelSettingsDialogProps) {
	const {
		dialogModelSettings,
		modelSettingsModelId,
		modelSettingsChoices,
		handleModelSettingsModelChange,
		dialogServiceTierOptions,
		dialogServiceTier,
		dialogReasoningEffortSupport,
		dialogReasoningEffort,
		temperatureValue,
		maxTokensValue,
		topPValue,
		topKValue,
		minPValue,
		topAValue,
		frequencyValue,
		presenceValue,
		repetitionValue,
		updateModelSettings,
		updateModelSettingNumber,
		resetModelSettings,
		applyModelSettingsToAll,
		selectedModelIds,
	} = settingsState;
	return (
		<ModelSettingsDialog
			open={open}
			onOpenChange={(open) => {
				setModelSettingsOpen(open);
				if (!open) {
					setModelSettingsTargetModelId(null);
				}
			}}
			settings={dialogModelSettings}
			selectedModelId={modelSettingsModelId}
			modelChoices={modelSettingsChoices}
			onModelChange={handleModelSettingsModelChange}
			modelLabel={
				modelSettingsModelId
					? models.find((m) => m.modelId === modelSettingsModelId)
							?.modelName ??
						formatModelLabel(modelSettingsModelId)
					: undefined
			}
			providerOptions={providerOptions}
			supportedProvidersForModel={
				modelSettingsModelId
					? getSupportedProviderIdsForModel(modelSettingsModelId)
					: undefined
			}
			serviceTierOptions={dialogServiceTierOptions}
			serviceTier={dialogServiceTier}
			reasoningSupport={dialogReasoningEffortSupport}
			reasoningEffort={dialogReasoningEffort}
			temperatureValue={temperatureValue}
			maxTokensValue={maxTokensValue}
			topPValue={topPValue}
			topKValue={topKValue}
			minPValue={minPValue}
			topAValue={topAValue}
			frequencyValue={frequencyValue}
			presenceValue={presenceValue}
			repetitionValue={repetitionValue}
			onUpdate={updateModelSettings}
			onUpdateNumber={updateModelSettingNumber}
			onReset={resetModelSettings}
			onApplyToAll={applyModelSettingsToAll}
			canApplyToAll={selectedModelIds.length > 1}
		/>
	);
}
