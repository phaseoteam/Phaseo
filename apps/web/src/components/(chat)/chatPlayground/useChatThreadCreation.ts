// Hook that creates new chats and asks whether to keep the current chat's changed settings.
import { useCallback, useState } from "react";
import {
	DEFAULT_SETTINGS,
	STORAGE_KEYS,
	buildDefaultSystemPrompt,
	ensureModelOverridesForIds,
	generateId,
	getChangedSettings,
	getEffectiveModelSettings,
	nowIso,
	type NewChatModelPreference,
	type SettingChange,
} from "@/components/(chat)/playground/chat-playground-core";
import { chatLocalStorage } from "@/lib/chat/userStorage";
import {
	upsertChat,
	type ChatSettings,
	type ChatThread,
} from "@/lib/indexeddb/chats";
import type { ChatModelCatalog, ChatTranslator, SetState } from "./chatPlaygroundTypes";

type UseChatThreadCreationOptions = {
	activeId: string | null;
	activeThread: ChatThread | null;
	temporaryMode: boolean;
	temporaryThread: ChatThread | null;
	newChatModelPreference: NewChatModelPreference;
	catalog: ChatModelCatalog;
	tChat: ChatTranslator;
	setActiveThread: (thread: ChatThread | null) => void;
	setThreads: SetState<ChatThread[]>;
	setActiveId: SetState<string | null>;
	setTemporaryMode: SetState<boolean>;
	setTemporaryThread: SetState<ChatThread | null>;
	setNewChatModelPreference: SetState<NewChatModelPreference>;
	setError: SetState<string | null>;
};

export function useChatThreadCreation({
	activeId,
	activeThread,
	temporaryMode,
	temporaryThread,
	newChatModelPreference,
	catalog,
	tChat,
	setActiveThread,
	setThreads,
	setActiveId,
	setTemporaryMode,
	setTemporaryThread,
	setNewChatModelPreference,
	setError,
}: UseChatThreadCreationOptions) {
	const { modelDisplayNameById, providerNameById } = catalog;
	const [newChatDialogOpen, setNewChatDialogOpen] = useState(false);
	const [pendingNewChat, setPendingNewChat] = useState<{
		modelId: string;
		settings: ChatSettings;
		defaultSettings: ChatSettings;
		changes: SettingChange[];
	} | null>(null);

	const createThreadWithSettings = useCallback(
		async (modelId: string, settings: ChatSettings) => {
			setError(null);
			const previousActiveId = activeId;
			const previousTemporaryMode = temporaryMode;
			const previousTemporaryThread = temporaryThread;
			const id = generateId();
			const createdAt = nowIso();
			const normalizedSettings =
				modelId.trim().length > 0
					? settings
					: {
							...settings,
							compareModelIds: [],
						};
			const systemPrompt =
				normalizedSettings.systemPrompt ?? buildDefaultSystemPrompt(modelId);
			const modelOverridesById = ensureModelOverridesForIds(normalizedSettings, [
				modelId,
				...(normalizedSettings.compareModelIds ?? []),
			]);
			const newThread: ChatThread = {
				id,
				title: tChat("defaultTitle"),
				titleLocked: false,
				modelId,
				createdAt,
				updatedAt: createdAt,
				messages: [],
				settings: {
					...normalizedSettings,
					systemPrompt,
					modelOverridesById,
				},
			};
			setThreads((prev) => [newThread, ...prev]);
			setActiveThread(newThread);
			try {
				await upsertChat(newThread, "text");
			} catch (error) {
				setThreads((prev) => prev.filter((thread) => thread.id !== id));
				if (previousTemporaryMode && previousTemporaryThread) {
					setTemporaryMode(true);
					setTemporaryThread(previousTemporaryThread);
				}
				setActiveId((current) =>
					current === id ? previousActiveId : current,
				);
				if (
					typeof window !== "undefined" &&
					chatLocalStorage.getItem(STORAGE_KEYS.activeChatId) === id
				) {
					if (previousActiveId) {
						chatLocalStorage.setItem(
							STORAGE_KEYS.activeChatId,
							previousActiveId,
						);
					} else {
						chatLocalStorage.removeItem(STORAGE_KEYS.activeChatId);
					}
				}
				throw error;
			}
		},
		[
			activeId,
			setActiveThread,
			tChat,
			temporaryMode,
			temporaryThread,
			setThreads,
			setActiveId,
			setError,
			setTemporaryMode,
			setTemporaryThread,
		],
	);

	const createThread = useCallback(async () => {
		const shouldKeepSelectedModels =
			newChatModelPreference === "selected" && Boolean(activeThread?.modelId);
		const selectedModel = shouldKeepSelectedModels
			? (activeThread?.modelId ?? "")
			: "";
		const selectedCompareModelIds = shouldKeepSelectedModels
			? (activeThread?.settings.compareModelIds ?? [])
			: [];
		const defaultSettings: ChatSettings = {
			...DEFAULT_SETTINGS,
			systemPrompt: buildDefaultSystemPrompt(selectedModel),
			compareMode: selectedCompareModelIds.length > 0,
			compareModelIds: selectedCompareModelIds,
		};
		if (activeThread) {
			const comparisonModelId = activeThread.modelId || selectedModel;
			const comparisonSettings = comparisonModelId
				? { ...activeThread.settings, ...getEffectiveModelSettings(activeThread, comparisonModelId) }
				: activeThread.settings;
			const comparisonModelDisplayName =
				comparisonModelId
					? activeThread.settings.modelOverridesById?.[
							comparisonModelId
						]?.displayName?.trim() ||
						modelDisplayNameById[comparisonModelId]
					: undefined;
			const comparisonProviderLabel = comparisonSettings.providerId
				? providerNameById.get(comparisonSettings.providerId)
				: undefined;
			const changes = getChangedSettings(
				comparisonSettings,
				comparisonModelId,
				comparisonModelDisplayName,
				comparisonProviderLabel,
			);
			if (changes.length > 0) {
				setPendingNewChat({
					modelId: selectedModel,
					settings: activeThread.settings,
					defaultSettings,
					changes,
				});
				setNewChatDialogOpen(true);
				return;
			}
		}
		await createThreadWithSettings(selectedModel, defaultSettings);
	}, [
		activeThread,
		createThreadWithSettings,
		modelDisplayNameById,
		newChatModelPreference,
		providerNameById,
	]);

	const handleNewChatDecision = useCallback(
		(useCurrent: boolean) => {
			if (!pendingNewChat) {
				setNewChatDialogOpen(false);
				return;
			}
			const modelId = pendingNewChat.modelId;
			const settings = useCurrent
				? pendingNewChat.settings
				: pendingNewChat.defaultSettings;
			setNewChatDialogOpen(false);
			setPendingNewChat(null);
			void createThreadWithSettings(modelId, settings);
		},
		[pendingNewChat, createThreadWithSettings],
	);

	const handleNewChatModelPreferenceChange = useCallback(
		(value: NewChatModelPreference) => {
			setNewChatModelPreference(value);
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(
					STORAGE_KEYS.newChatModelPreference,
					value,
				);
			}
		},
		[setNewChatModelPreference],
	);

	return {
		newChatDialogOpen,
		setNewChatDialogOpen,
		pendingNewChat,
		setPendingNewChat,
		createThreadWithSettings,
		createThread,
		handleNewChatDecision,
		handleNewChatModelPreferenceChange,
	};
}
