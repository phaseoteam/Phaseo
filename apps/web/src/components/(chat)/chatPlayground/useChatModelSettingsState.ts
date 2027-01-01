// Hook that derives the selected models' labels and reasoning options and holds the per-model settings dialog state.
import { useCallback, useMemo } from "react";
import { REASONING_OPTIONS } from "@/components/(chat)/chatConversationHelpers";
import {
	DEFAULT_SETTINGS,
	buildDefaultSystemPrompt,
	formatModelLabel,
	getEffectiveModelSettings,
	isGeneratedDefaultSystemPrompt,
	nowIso,
} from "@/components/(chat)/playground/chat-playground-core";
import {
	combineReasoningEffortSupports,
	filterReasoningEffortOptions,
	getModelReasoningEffortSupport,
	resolveChatReasoningEffort,
} from "@/components/(chat)/playground/reasoningEffortSupport";
import {
	getModelServiceTierSupport,
	getServiceTierOptions,
	resolveChatServiceTier,
} from "@/components/(chat)/playground/serviceTierSupport";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import type {
	ChatModelSettings,
	ChatThread,
	UnifiedChatEndpoint,
} from "@/lib/indexeddb/chats";
import type { ChatModelCatalog, SetState } from "./chatPlaygroundTypes";

type UseChatModelSettingsStateOptions = {
	activeThread: ChatThread | null;
	activeModelCapability: UnifiedChatEndpoint | null;
	composerRequiresAudioInput: boolean;
	models: GatewaySupportedModel[];
	catalog: ChatModelCatalog;
	modelSettingsTargetModelId: string | null;
	setModelSettingsTargetModelId: SetState<string | null>;
	temporaryMode: boolean;
	updateActiveModel: (modelId: string) => void;
	updateThreadState: (nextThread: ChatThread, persist?: boolean) => Promise<void>;
};

export function useChatModelSettingsState({
	activeThread,
	activeModelCapability,
	composerRequiresAudioInput,
	models,
	catalog,
	modelSettingsTargetModelId,
	setModelSettingsTargetModelId,
	temporaryMode,
	updateActiveModel,
	updateThreadState,
}: UseChatModelSettingsStateOptions) {
	const {
		isProviderSupportedForModel,
		resolveRequestModelIdForProvider,
		modelOptions,
		getModelCapabilities,
		supportsModelAudioInput,
	} = catalog;
	const activeModelId = activeThread?.modelId ?? null;
	const activeCompareModelIds = activeThread?.settings.compareModelIds;
	const activeModelOverrides = activeThread?.settings.modelOverridesById;

	const selectedModelIds = useMemo(() => {
		const ids: string[] = [];
		if (activeModelId) {
			ids.push(activeModelId);
		}
		for (const id of activeCompareModelIds ?? []) {
			if (!id || id === activeModelId) continue;
			ids.push(id);
		}
		return Array.from(new Set(ids));
	}, [activeCompareModelIds, activeModelId]);
	const selectedModelReasoningSupports = useMemo(
		() =>
			selectedModelIds.map((modelId) => {
				const modelSettings = activeThread
					? getEffectiveModelSettings(activeThread, modelId)
					: DEFAULT_SETTINGS;
				const providerId = isProviderSupportedForModel(
					modelId,
					modelSettings.providerId,
				)
					? modelSettings.providerId
					: "auto";
				return {
					modelId,
					support: getModelReasoningEffortSupport({
						models,
						modelId,
						providerId,
						requestModelId:
							providerId === "auto"
								? null
								: resolveRequestModelIdForProvider(modelId, providerId),
					}),
				};
			}),
		[
			activeThread,
			isProviderSupportedForModel,
			models,
			resolveRequestModelIdForProvider,
			selectedModelIds,
		],
	);
	const selectedReasoningEffortSupport = useMemo(() => {
		const combined = combineReasoningEffortSupports(
			selectedModelReasoningSupports.map((entry) => entry.support),
		);
		if (combined?.supportedValues.length) return combined;
		const primaryModelId = activeThread?.modelId ?? selectedModelIds[0];
		return (
			selectedModelReasoningSupports.find(
				(entry) => entry.modelId === primaryModelId,
			)?.support ??
			selectedModelReasoningSupports.find((entry) => entry.support)?.support ??
			null
		);
	}, [activeThread?.modelId, selectedModelIds, selectedModelReasoningSupports]);
	const reasoningOptions = useMemo(() => {
		return filterReasoningEffortOptions(
			REASONING_OPTIONS,
			selectedReasoningEffortSupport,
		);
	}, [selectedReasoningEffortSupport]);
	const selectedReasoningEffort = resolveChatReasoningEffort(
		activeThread?.settings.reasoningEffort ??
			DEFAULT_SETTINGS.reasoningEffort ??
			"medium",
		selectedReasoningEffortSupport,
	);
	const selectedModelDisplayNameById = useMemo(() => {
		const labels: Record<string, string> = {};
		for (const modelId of selectedModelIds) {
			const model = models.find(
				(entry) =>
					entry.selectorModelId === modelId || entry.modelId === modelId,
			);
			const defaultLabel = model?.modelName ?? formatModelLabel(modelId);
			const overrideLabel =
				activeModelOverrides?.[modelId]?.displayName?.trim();
			labels[modelId] = overrideLabel || defaultLabel;
		}
		return labels;
	}, [activeModelOverrides, models, selectedModelIds]);
	const selectedModelEnabledById = useMemo(() => {
		const enabledById: Record<string, boolean> = {};
		for (const modelId of selectedModelIds) {
			enabledById[modelId] =
				activeModelOverrides?.[modelId]?.enabled !== false;
		}
		return enabledById;
	}, [activeModelOverrides, selectedModelIds]);
	const modelSettingsChoices = useMemo(
		() => {
			const requiredCapability = activeModelCapability;
			const requiresAudioInput = composerRequiresAudioInput;
			const byId = new Map<
				string,
				{
					id: string;
					label: string;
					orgId: string;
					orgName: string;
					releaseDate: string | null;
					disabled: boolean;
				}
			>();
			const orderedOptions = [
				...modelOptions.active,
				...modelOptions.comingSoon,
			];
			for (const model of orderedOptions) {
				const selectorModelId = model.modelId;
				const modelCapabilities = getModelCapabilities(selectorModelId);
				if (
					requiredCapability &&
					!modelCapabilities.includes(requiredCapability)
				) {
					continue;
				}
				if (
					requiresAudioInput &&
					!supportsModelAudioInput(selectorModelId)
				) {
					continue;
				}
				if (byId.has(selectorModelId)) continue;
				// Keep selector labels canonical; nicknames are display-only in chat UI.
				const baseLabel =
					model.label || formatModelLabel(selectorModelId);
				const isDisabled =
					activeModelOverrides?.[selectorModelId]?.enabled === false;
				byId.set(selectorModelId, {
					id: selectorModelId,
					label: isDisabled ? `${baseLabel} (Off)` : baseLabel,
					orgId: model.orgId,
					orgName: model.orgName,
					releaseDate: model.releaseDate,
					disabled:
						model.gatewayStatus === "inactive" ||
						model.chatBlockedReasons.length > 0,
				});
			}
			return Array.from(byId.values());
		},
			[
				activeModelCapability,
				activeModelOverrides,
				composerRequiresAudioInput,
				getModelCapabilities,
				modelOptions.active,
				modelOptions.comingSoon,
				supportsModelAudioInput,
			],
	);
	const selectedModelLabel = useMemo(() => {
		if (!activeModelId) return "Select model";
		return (
			selectedModelDisplayNameById[activeModelId] ??
			formatModelLabel(activeModelId)
		);
	}, [activeModelId, selectedModelDisplayNameById]);
	const selectedModelsHint = useMemo(() => {
		if (selectedModelIds.length <= 1) {
			if (!activeModelId) return "Select model";
			const activeLabel =
				selectedModelDisplayNameById[activeModelId] ?? activeModelId;
			return selectedModelEnabledById[activeModelId] === false
				? `${activeLabel} (Off)`
				: activeLabel;
		}
		const preview = selectedModelIds
			.slice(0, 5)
			.map((modelId) => {
				const label = selectedModelDisplayNameById[modelId] ?? modelId;
				return selectedModelEnabledById[modelId] === false
					? `${label} (Off)`
					: label;
			});
		const overflow = Math.max(0, selectedModelIds.length - preview.length);
		const label = preview.join(", ");
		return overflow > 0 ? `${label} +${overflow}` : label;
	}, [
		activeModelId,
		selectedModelDisplayNameById,
		selectedModelEnabledById,
		selectedModelIds,
	]);
	const modelSettingsModelId =
		modelSettingsTargetModelId ?? activeModelId;
	const activeModelSettings = useMemo(() => {
		if (!activeThread || !modelSettingsModelId) return null;
		return getEffectiveModelSettings(activeThread, modelSettingsModelId);
	}, [activeThread, modelSettingsModelId]);
	const dialogModelSettings: ChatModelSettings = useMemo(() => {
		if (activeModelSettings) return activeModelSettings;
		const fallbackModelId = modelSettingsModelId ?? activeModelId ?? "";
		const fallbackDisplayName =
			activeModelOverrides?.[fallbackModelId]?.displayName ?? "";
		return {
			temperature: DEFAULT_SETTINGS.temperature,
			maxOutputTokens: DEFAULT_SETTINGS.maxOutputTokens,
			topP: DEFAULT_SETTINGS.topP,
			topK: DEFAULT_SETTINGS.topK,
			minP: DEFAULT_SETTINGS.minP,
			topA: DEFAULT_SETTINGS.topA,
			presencePenalty: DEFAULT_SETTINGS.presencePenalty,
			frequencyPenalty: DEFAULT_SETTINGS.frequencyPenalty,
			repetitionPenalty: DEFAULT_SETTINGS.repetitionPenalty,
			seed: DEFAULT_SETTINGS.seed,
			systemPrompt: buildDefaultSystemPrompt(
				fallbackModelId,
				fallbackDisplayName,
			),
			stream: DEFAULT_SETTINGS.stream,
			providerId: DEFAULT_SETTINGS.providerId,
			serviceTier: DEFAULT_SETTINGS.serviceTier,
			reasoningEnabled: DEFAULT_SETTINGS.reasoningEnabled,
			reasoningEffort: DEFAULT_SETTINGS.reasoningEffort,
			endpoint: DEFAULT_SETTINGS.endpoint,
			webSearchEnabled: DEFAULT_SETTINGS.webSearchEnabled,
			apiServerToolsEnabled: DEFAULT_SETTINGS.apiServerToolsEnabled,
			serverTools: DEFAULT_SETTINGS.serverTools,
			serverToolConfigs: DEFAULT_SETTINGS.serverToolConfigs,
			imageOutputEnabled: DEFAULT_SETTINGS.imageOutputEnabled,
			enabled: true,
			displayName: "",
		};
	}, [
		activeModelSettings,
		activeModelId,
		activeModelOverrides,
		modelSettingsModelId,
	]);
	const dialogReasoningEffortSupport = useMemo(() => {
		if (!modelSettingsModelId) return null;
		const providerId = isProviderSupportedForModel(
			modelSettingsModelId,
			dialogModelSettings.providerId,
		)
			? dialogModelSettings.providerId
			: "auto";
		return getModelReasoningEffortSupport({
			models,
			modelId: modelSettingsModelId,
			providerId,
			requestModelId:
				providerId === "auto"
					? null
					: resolveRequestModelIdForProvider(modelSettingsModelId, providerId),
		});
	}, [
		dialogModelSettings.providerId,
		isProviderSupportedForModel,
		modelSettingsModelId,
		models,
		resolveRequestModelIdForProvider,
	]);
	const dialogReasoningEffort = resolveChatReasoningEffort(
		dialogModelSettings.reasoningEffort ?? "medium",
		dialogReasoningEffortSupport,
	);
	const dialogServiceTierSupport = useMemo(() => {
		if (!modelSettingsModelId) return null;
		const providerId = isProviderSupportedForModel(
			modelSettingsModelId,
			dialogModelSettings.providerId,
		)
			? dialogModelSettings.providerId
			: "auto";
		return getModelServiceTierSupport({
			models,
			modelId: modelSettingsModelId,
			providerId,
			requestModelId:
				providerId === "auto"
					? null
					: resolveRequestModelIdForProvider(modelSettingsModelId, providerId),
		});
	}, [
		dialogModelSettings.providerId,
		isProviderSupportedForModel,
		modelSettingsModelId,
		models,
		resolveRequestModelIdForProvider,
	]);
	const dialogServiceTier = resolveChatServiceTier(
		dialogModelSettings.serviceTier ?? "standard",
	);
	const dialogServiceTierOptions = getServiceTierOptions(dialogServiceTierSupport);
	const temperatureValue = activeModelSettings?.temperature ?? 0.7;
	const maxTokensValue = activeModelSettings?.maxOutputTokens ?? 800;
	const topPValue = activeModelSettings?.topP ?? 1;
	const topKValue = activeModelSettings?.topK ?? 40;
	const minPValue = activeModelSettings?.minP ?? 0;
	const topAValue = activeModelSettings?.topA ?? 0;
	const frequencyValue = activeModelSettings?.frequencyPenalty ?? 0;
	const presenceValue = activeModelSettings?.presencePenalty ?? 0;
	const repetitionValue = activeModelSettings?.repetitionPenalty ?? 1;

	const updateModelSettingsForModel = useCallback(
		(modelId: string, partial: Partial<ChatModelSettings>) => {
			if (!activeThread || !modelId) return;
			const currentOverrides = activeThread.settings.modelOverridesById ?? {};
			const existingModelOverrides = currentOverrides[modelId] ?? {};
			const nextPartial = { ...partial };
			if (typeof partial.displayName === "string" && partial.systemPrompt === undefined) {
				const previousDisplayName =
					typeof existingModelOverrides.displayName === "string"
						? existingModelOverrides.displayName
						: "";
				const nextDisplayName = partial.displayName;
				const nextDefaultPrompt = buildDefaultSystemPrompt(
					modelId,
					nextDisplayName,
				);
				const currentEffectiveSystemPrompt = getEffectiveModelSettings(
					activeThread,
					modelId,
				).systemPrompt;
				const hasExplicitModelPrompt =
					existingModelOverrides.systemPrompt !== undefined;
				const isStillOnDefaultTemplate =
					isGeneratedDefaultSystemPrompt(
						currentEffectiveSystemPrompt,
						modelId,
						previousDisplayName,
					);
				if (!hasExplicitModelPrompt || isStillOnDefaultTemplate) {
					nextPartial.systemPrompt = nextDefaultPrompt;
				}
			}
			const nextModelOverrides = {
				...existingModelOverrides,
				...nextPartial,
			};
			const nextThread: ChatThread = {
				...activeThread,
				settings: {
					...activeThread.settings,
					modelOverridesById: {
						...currentOverrides,
						[modelId]: nextModelOverrides,
					},
				},
				updatedAt: nowIso(),
			};
			updateThreadState(nextThread, !temporaryMode);
		},
		[
			activeThread,
			temporaryMode,
			updateThreadState,
		],
	);
	const updateModelSettings = useCallback(
		(partial: Partial<ChatModelSettings>) => {
			if (!modelSettingsModelId) return;
			updateModelSettingsForModel(modelSettingsModelId, partial);
		},
		[modelSettingsModelId, updateModelSettingsForModel],
	);

	const updateModelSettingNumber = useCallback(
		(key: keyof ChatModelSettings, value: number | null) => {
			updateModelSettings({ [key]: value } as Partial<ChatModelSettings>);
		},
		[updateModelSettings],
	);
	const applyModelSettingsToAll = useCallback(() => {
		if (!activeThread || !modelSettingsModelId) return;
		const selectedIds = Array.from(
			new Set([
				activeThread.modelId,
				...(activeThread.settings.compareModelIds ?? []),
			]),
		).filter(Boolean);
		if (selectedIds.length < 2) return;
		const sourceSettings = getEffectiveModelSettings(
			activeThread,
			modelSettingsModelId,
		);
		const { providerId: _ignoredProviderId, ...sharedSettings } =
			sourceSettings;
		const currentOverrides = activeThread.settings.modelOverridesById ?? {};
		const nextOverrides = { ...currentOverrides };
		for (const modelId of selectedIds) {
			nextOverrides[modelId] = {
				...(currentOverrides[modelId] ?? {}),
				...sharedSettings,
			};
		}
		const nextThread: ChatThread = {
			...activeThread,
			settings: {
				...activeThread.settings,
				modelOverridesById: nextOverrides,
			},
			updatedAt: nowIso(),
		};
		updateThreadState(nextThread, !temporaryMode);
	}, [
		activeThread,
		modelSettingsModelId,
		temporaryMode,
		updateThreadState,
	]);
	const handleModelSettingsModelChange = useCallback(
		(modelId: string) => {
			setModelSettingsTargetModelId(modelId);
			updateActiveModel(modelId);
		},
		[updateActiveModel, setModelSettingsTargetModelId],
	);
	const resetModelSettings = useCallback(() => {
		if (!activeThread || !modelSettingsModelId) return;
		const currentOverrides = activeThread.settings.modelOverridesById ?? {};
		if (!(modelSettingsModelId in currentOverrides)) return;
		const nextOverrides = { ...currentOverrides };
		delete nextOverrides[modelSettingsModelId];
		const nextThread: ChatThread = {
			...activeThread,
			settings: {
				...activeThread.settings,
				modelOverridesById: nextOverrides,
			},
			updatedAt: nowIso(),
		};
		updateThreadState(nextThread, !temporaryMode);
	}, [
		activeThread,
		modelSettingsModelId,
		temporaryMode,
		updateThreadState,
	]);

	return {
		selectedModelIds,
		reasoningOptions,
		selectedReasoningEffort,
		selectedModelDisplayNameById,
		selectedModelEnabledById,
		modelSettingsChoices,
		selectedModelLabel,
		selectedModelsHint,
		modelSettingsModelId,
		dialogModelSettings,
		dialogReasoningEffortSupport,
		dialogReasoningEffort,
		dialogServiceTier,
		dialogServiceTierOptions,
		temperatureValue,
		maxTokensValue,
		topPValue,
		topKValue,
		minPValue,
		topAValue,
		frequencyValue,
		presenceValue,
		repetitionValue,
		updateModelSettingsForModel,
		updateModelSettings,
		updateModelSettingNumber,
		applyModelSettingsToAll,
		handleModelSettingsModelChange,
		resetModelSettings,
	};
}

export type ChatModelSettingsState = ReturnType<typeof useChatModelSettingsState>;
