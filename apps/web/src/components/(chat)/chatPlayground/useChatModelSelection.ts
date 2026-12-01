// Hook that changes the chat's selected, compared and ordered models and keeps them valid for the composer.
import { useCallback, useEffect } from "react";
import { updateOpenUIState } from "@/components/(chat)/openui/openuiHelpers";
import {
	DEFAULT_SETTINGS,
	STORAGE_KEYS,
	buildDefaultSystemPrompt,
	ensureModelOverridesForIds,
	getEffectiveModelSettings,
	isGeneratedDefaultSystemPrompt,
	nowIso,
} from "@/components/(chat)/playground/chat-playground-core";
import { chatLocalStorage } from "@/lib/chat/userStorage";
import type {
	ChatSettings,
	ChatThread,
	UnifiedChatEndpoint,
} from "@/lib/indexeddb/chats";
import type { ChatModelCatalog, ChatTranslator, SetState } from "./chatPlaygroundTypes";
import type { ApplyChatMessageUpdate } from "./useAssistantVariantUpdaters";

type UseChatModelSelectionOptions = {
	activeThread: ChatThread | null;
	isSending: boolean;
	temporaryMode: boolean;
	composerRequiresAudioInput: boolean;
	catalog: ChatModelCatalog;
	tChat: ChatTranslator;
	applyMessageUpdate: ApplyChatMessageUpdate;
	updateThreadState: (nextThread: ChatThread, persist?: boolean) => Promise<void>;
	createThreadWithSettings: (modelId: string, settings: ChatSettings) => Promise<void>;
	setComposerRequiresAudioInput: SetState<boolean>;
	setError: SetState<string | null>;
	setModelPickerOpen: SetState<boolean>;
	setModelSettingsOpen: SetState<boolean>;
	setModelSettingsTargetModelId: SetState<string | null>;
};

export function useChatModelSelection({
	activeThread,
	isSending,
	temporaryMode,
	composerRequiresAudioInput,
	catalog,
	tChat,
	applyMessageUpdate,
	updateThreadState,
	createThreadWithSettings,
	setComposerRequiresAudioInput,
	setError,
	setModelPickerOpen,
	setModelSettingsOpen,
	setModelSettingsTargetModelId,
}: UseChatModelSelectionOptions) {
	const {
		getPrimaryCapabilityForModel,
		isModelSelectableForContext,
		isProviderSupportedForModel,
		supportsModelAudioInput,
	} = catalog;
	const updateActiveSettings = useCallback(
		(partial: Partial<ChatSettings>) => {
			if (!activeThread) return;
			const nextThread = {
				...activeThread,
				settings: { ...activeThread.settings, ...partial },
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

	const handleOpenUIStateChange = useCallback((messageId: string, variantId: string, state: Record<string, unknown>) => {
		if (!activeThread || isSending) return;
		const nextThread = applyMessageUpdate(activeThread, messageId, (message) => updateOpenUIState(message, variantId, state));
		void updateThreadState(nextThread, !temporaryMode);
	}, [activeThread, isSending, applyMessageUpdate, updateThreadState, temporaryMode]);

	const updateActiveModel = useCallback(
		(modelId: string) => {
			const requiredCapability = getPrimaryCapabilityForModel(modelId);
			if (
				!isModelSelectableForContext(
					modelId,
					requiredCapability,
					composerRequiresAudioInput,
				)
			) {
				return;
			}
			if (!activeThread) {
				const defaults: ChatSettings = {
					...DEFAULT_SETTINGS,
					systemPrompt: buildDefaultSystemPrompt(modelId),
				};
				void createThreadWithSettings(modelId, defaults)
					.then(() => {
						if (typeof window !== "undefined") {
							chatLocalStorage.setItem(
								STORAGE_KEYS.lastModelId,
								modelId,
							);
						}
					})
					.catch(() => {
						setError(tChat("errors.createChatFailed"));
					});
				return;
			}
			const currentModelDisplayName =
				activeThread.settings.modelOverridesById?.[
					activeThread.modelId
				]?.displayName ?? "";
			const nextModelDisplayName =
				activeThread.settings.modelOverridesById?.[modelId]
					?.displayName ?? "";
			const nextCompareModelIds = Array.from(
				new Set(
					(activeThread.settings.compareModelIds ?? []).filter(
						(id) =>
							id &&
							id !== modelId &&
							isModelSelectableForContext(
								id,
								requiredCapability,
								composerRequiresAudioInput,
							),
					),
				),
			);
			const nextSystemPrompt =
				!activeThread.settings.systemPrompt ||
				isGeneratedDefaultSystemPrompt(
					activeThread.settings.systemPrompt,
					activeThread.modelId,
					currentModelDisplayName,
				)
					? buildDefaultSystemPrompt(modelId, nextModelDisplayName)
					: activeThread.settings.systemPrompt;
			const nextModelOverrides = ensureModelOverridesForIds(
				activeThread.settings,
				[modelId, ...nextCompareModelIds],
			);
			const nextThread = {
				...activeThread,
				modelId,
				settings: {
					...activeThread.settings,
					systemPrompt: nextSystemPrompt,
					compareModelIds: nextCompareModelIds,
					compareMode: nextCompareModelIds.length > 0,
					modelOverridesById: nextModelOverrides,
				},
				updatedAt: nowIso(),
			};
			const effectiveProviderId =
				getEffectiveModelSettings(nextThread, modelId).providerId;
			if (!isProviderSupportedForModel(modelId, effectiveProviderId)) {
				const currentOverrides =
					nextThread.settings.modelOverridesById ?? {};
				const existingModelOverrides = currentOverrides[modelId] ?? {};
				nextThread.settings = {
					...nextThread.settings,
					providerId:
						existingModelOverrides.providerId === undefined
							? "auto"
							: nextThread.settings.providerId,
					modelOverridesById: {
						...currentOverrides,
						[modelId]: {
							...existingModelOverrides,
							providerId: "auto",
						},
					},
				};
			}
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(STORAGE_KEYS.lastModelId, modelId);
			}
			updateThreadState(nextThread, !temporaryMode);
		},
		[
			activeThread,
			createThreadWithSettings,
			getPrimaryCapabilityForModel,
			isProviderSupportedForModel,
			isModelSelectableForContext,
			composerRequiresAudioInput,
			temporaryMode,
			updateThreadState,
			setError,
		],
	);

	const removeSelectedModel = useCallback(
		(modelId: string) => {
			if (!activeThread) return;
			const compare = activeThread.settings.compareModelIds ?? [];
			if (modelId !== activeThread.modelId) {
				const nextCompare = compare.filter((id) => id !== modelId);
				updateActiveSettings({
					compareModelIds: nextCompare,
					compareMode: nextCompare.length > 0,
				});
				return;
			}
			if (compare.length === 0) {
				const nextThread: ChatThread = {
					...activeThread,
					modelId: "",
					settings: {
						...activeThread.settings,
						compareModelIds: [],
						compareMode: false,
					},
					updatedAt: nowIso(),
				};
				updateThreadState(nextThread, !temporaryMode);
				return;
			}
			const [nextPrimary, ...restCompare] = compare;
			if (!nextPrimary) return;
			const nextThread: ChatThread = {
				...activeThread,
				modelId: nextPrimary,
				settings: {
					...activeThread.settings,
					compareModelIds: restCompare,
					compareMode: restCompare.length > 0,
				},
				updatedAt: nowIso(),
			};
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(
					STORAGE_KEYS.lastModelId,
					nextPrimary,
				);
			}
			updateThreadState(nextThread, !temporaryMode);
		},
		[activeThread, temporaryMode, updateActiveSettings, updateThreadState],
	);
	const removeAllSelectedModels = useCallback(() => {
		if (!activeThread) return;
		const nextThread: ChatThread = {
			...activeThread,
			modelId: "",
			settings: {
				...activeThread.settings,
				compareModelIds: [],
				compareMode: false,
			},
			updatedAt: nowIso(),
		};
		updateThreadState(nextThread, !temporaryMode);
	}, [activeThread, temporaryMode, updateThreadState]);

	const updateCompareModelIds = useCallback(
		(ids: string[]) => {
			if (!activeThread) return;
			const requiredCapability = getPrimaryCapabilityForModel(
				activeThread.modelId,
			);
			const nextCompareModelIds = Array.from(
				new Set(
					ids.filter(
						(id) =>
							id &&
							id !== activeThread.modelId &&
							isModelSelectableForContext(
								id,
								requiredCapability,
								composerRequiresAudioInput,
							),
					),
				),
			);
			const nextModelOverrides = ensureModelOverridesForIds(
				activeThread.settings,
				[activeThread.modelId, ...nextCompareModelIds],
			);
			const nextThread: ChatThread = {
				...activeThread,
				settings: {
					...activeThread.settings,
					compareModelIds: nextCompareModelIds,
					compareMode: nextCompareModelIds.length > 0,
					modelOverridesById: nextModelOverrides,
				},
				updatedAt: nowIso(),
			};
			updateThreadState(nextThread, !temporaryMode);
		},
			[
				activeThread,
				composerRequiresAudioInput,
				getPrimaryCapabilityForModel,
				isModelSelectableForContext,
				temporaryMode,
				updateThreadState,
			],
	);

	const updateSelectedModelOrder = useCallback(
		(ids: string[]) => {
			if (!activeThread) return;
			const currentSelectedIds = [
				activeThread.modelId,
				...(activeThread.settings.compareModelIds ?? []),
			].filter(Boolean);
			const knownSelectedIds = new Set(currentSelectedIds);
			const nextSelectedIds = Array.from(
				new Set(ids.filter((id) => knownSelectedIds.has(id))),
			);
			if (nextSelectedIds.length === 0) return;
			for (const id of currentSelectedIds) {
				if (!nextSelectedIds.includes(id)) {
					nextSelectedIds.push(id);
				}
			}
			const [nextPrimaryModelId, ...nextCompareModelIds] =
				nextSelectedIds;
			if (!nextPrimaryModelId) return;
			const currentModelDisplayName =
				activeThread.settings.modelOverridesById?.[
					activeThread.modelId
				]?.displayName ?? "";
			const nextModelDisplayName =
				activeThread.settings.modelOverridesById?.[
					nextPrimaryModelId
				]?.displayName ?? "";
			const nextSystemPrompt =
				!activeThread.settings.systemPrompt ||
				isGeneratedDefaultSystemPrompt(
					activeThread.settings.systemPrompt,
					activeThread.modelId,
					currentModelDisplayName,
				)
					? buildDefaultSystemPrompt(
							nextPrimaryModelId,
							nextModelDisplayName,
						)
					: activeThread.settings.systemPrompt;
			const nextModelOverrides = ensureModelOverridesForIds(
				activeThread.settings,
				[nextPrimaryModelId, ...nextCompareModelIds],
			);
			const nextThread: ChatThread = {
				...activeThread,
				modelId: nextPrimaryModelId,
				settings: {
					...activeThread.settings,
					systemPrompt: nextSystemPrompt,
					compareModelIds: nextCompareModelIds,
					compareMode: nextCompareModelIds.length > 0,
					modelOverridesById: nextModelOverrides,
				},
				updatedAt: nowIso(),
			};
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(
					STORAGE_KEYS.lastModelId,
					nextPrimaryModelId,
				);
			}
			updateThreadState(nextThread, !temporaryMode);
		},
		[activeThread, temporaryMode, updateThreadState],
	);

	const addComposerModelSet = useCallback(
		(modelIds: string[]) => {
			if (!activeThread) return;
			const currentSelectedIds = [
				activeThread.modelId,
				...(activeThread.settings.compareModelIds ?? []),
			].filter(Boolean);
			const nextSelectedIds = Array.from(
				new Set([...currentSelectedIds, ...modelIds.filter(Boolean)]),
			);
			const [nextPrimaryModelId, ...candidateCompareIds] =
				nextSelectedIds;
			if (!nextPrimaryModelId) return;
			const requiredCapability =
				getPrimaryCapabilityForModel(nextPrimaryModelId);
			if (
				!isModelSelectableForContext(
					nextPrimaryModelId,
					requiredCapability,
					composerRequiresAudioInput,
				)
			) {
				return;
			}
			const nextCompareModelIds = candidateCompareIds.filter((id) =>
				isModelSelectableForContext(
					id,
					requiredCapability,
					composerRequiresAudioInput,
				),
			);
			const currentModelDisplayName =
				activeThread.settings.modelOverridesById?.[
					activeThread.modelId
				]?.displayName ?? "";
			const nextModelDisplayName =
				activeThread.settings.modelOverridesById?.[
					nextPrimaryModelId
				]?.displayName ?? "";
			const nextSystemPrompt =
				!activeThread.settings.systemPrompt ||
				isGeneratedDefaultSystemPrompt(
					activeThread.settings.systemPrompt,
					activeThread.modelId,
					currentModelDisplayName,
				)
					? buildDefaultSystemPrompt(
							nextPrimaryModelId,
							nextModelDisplayName,
						)
					: activeThread.settings.systemPrompt;
			const nextModelOverrides = ensureModelOverridesForIds(
				activeThread.settings,
				[nextPrimaryModelId, ...nextCompareModelIds],
			);
			const nextThread: ChatThread = {
				...activeThread,
				modelId: nextPrimaryModelId,
				settings: {
					...activeThread.settings,
					systemPrompt: nextSystemPrompt,
					compareModelIds: nextCompareModelIds,
					compareMode: nextCompareModelIds.length > 0,
					modelOverridesById: nextModelOverrides,
				},
				updatedAt: nowIso(),
			};
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(
					STORAGE_KEYS.lastModelId,
					nextPrimaryModelId,
				);
			}
			updateThreadState(nextThread, !temporaryMode);
		},
		[
			activeThread,
			composerRequiresAudioInput,
			getPrimaryCapabilityForModel,
			isModelSelectableForContext,
			temporaryMode,
			updateThreadState,
		],
	);

	const toggleComposerModel = useCallback(
		(modelId: string) => {
			if (!activeThread) return;
			if (!activeThread.modelId) {
				updateActiveModel(modelId);
				return;
			}
			if (activeThread.modelId === modelId) {
				removeSelectedModel(modelId);
				return;
			}
			const compare = activeThread.settings.compareModelIds ?? [];
			const nextCompare = compare.includes(modelId)
				? compare.filter((id) => id !== modelId)
				: [...compare, modelId];
			updateCompareModelIds(nextCompare);
		},
		[
			activeThread,
			removeSelectedModel,
			updateActiveModel,
			updateCompareModelIds,
		],
	);

	const openModelSettingsForModel = useCallback(
		(modelId?: string | null) => {
			const targetModelId = modelId ?? activeThread?.modelId ?? null;
			if (!targetModelId) return;
			setModelSettingsTargetModelId(targetModelId);
			setModelSettingsOpen(true);
		},
		[activeThread?.modelId, setModelSettingsTargetModelId, setModelSettingsOpen],
	);

	useEffect(() => {
		if (!activeThread?.modelId) return;
		let cancelled = false;
		let nextThread: ChatThread | null = null;
		const effectiveSettings = getEffectiveModelSettings(
			activeThread,
			activeThread.modelId,
		);
		if (
			!isProviderSupportedForModel(
				activeThread.modelId,
				effectiveSettings.providerId,
			)
		) {
			const currentOverrides = activeThread.settings.modelOverridesById ?? {};
			const existingModelOverrides =
				currentOverrides[activeThread.modelId] ?? {};
			nextThread = {
				...activeThread,
				settings: {
					...activeThread.settings,
					providerId:
						existingModelOverrides.providerId === undefined
							? "auto"
							: activeThread.settings.providerId,
					modelOverridesById: {
						...currentOverrides,
						[activeThread.modelId]: {
							...existingModelOverrides,
							providerId: "auto",
						},
					},
				},
				updatedAt: nowIso(),
			};
		}
		const compatibilityThread = nextThread ?? activeThread;
		const compareIds = compatibilityThread.settings.compareModelIds ?? [];
		if (compareIds.length) {
			const requiredCapability: UnifiedChatEndpoint = "responses";
			const normalizedCompareIds = compareIds.filter(
				(id) =>
					id &&
					id !== compatibilityThread.modelId &&
					isModelSelectableForContext(
						id,
						requiredCapability,
						composerRequiresAudioInput,
					),
			);
			const unchanged =
				normalizedCompareIds.length === compareIds.length &&
				normalizedCompareIds.every((id, index) => id === compareIds[index]);
			if (!unchanged) {
				nextThread = {
					...compatibilityThread,
					settings: {
						...compatibilityThread.settings,
						compareModelIds: normalizedCompareIds,
						compareMode: normalizedCompareIds.length > 0,
					},
					updatedAt: nowIso(),
				};
			}
		}
		if (nextThread) {
			const threadToUpdate = nextThread;
			queueMicrotask(() => {
				if (!cancelled) {
					void updateThreadState(threadToUpdate, !temporaryMode);
				}
			});
		}
		return () => {
			cancelled = true;
		};
	}, [
		activeThread,
		composerRequiresAudioInput,
		isProviderSupportedForModel,
		isModelSelectableForContext,
		tChat,
		temporaryMode,
		updateThreadState,
	]);
	const activeModelId = activeThread?.modelId ?? null;

	const handleAudioAttachmentRequirementChange = useCallback(
		(requiresAudioInput: boolean) => {
			setComposerRequiresAudioInput(requiresAudioInput);
			if (!requiresAudioInput || !activeModelId) return;
			if (supportsModelAudioInput(activeModelId)) return;
			setError(
				tChat("errors.audioAttachmentNeedsModel"),
			);
			setModelPickerOpen(true);
		},
		[activeModelId, supportsModelAudioInput, tChat, setError, setModelPickerOpen, setComposerRequiresAudioInput],
	);

	return {
		updateActiveSettings,
		handleOpenUIStateChange,
		updateActiveModel,
		removeSelectedModel,
		removeAllSelectedModels,
		updateCompareModelIds,
		updateSelectedModelOrder,
		addComposerModelSet,
		toggleComposerModel,
		openModelSettingsForModel,
		handleAudioAttachmentRequirementChange,
	};
}
