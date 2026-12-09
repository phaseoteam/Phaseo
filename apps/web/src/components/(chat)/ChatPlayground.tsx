import { chatLocalStorage } from "@/lib/chat/userStorage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChatFeatureFlags } from "@/components/(chat)/ChatFeatureFlags";
import { ChatConnectionsProvider, useChatConnectionsState } from "@/components/(chat)/connections/ChatConnections";
import type { ChatMcpSettings } from "@/lib/chat/mcpConnections";
import { useTranslations } from "@/i18n/react";
import {
	Sidebar,
	SidebarInset,
	SidebarProvider,
	SidebarRail,
} from "@/components/ui/sidebar";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import type {
	ChatMessage,
	ChatServerToolConfigs,
	ChatServerToolType,
	ChatTag,
	ChatThread,
	UnifiedChatEndpoint,
} from "@/lib/indexeddb/chats";
import {
	getAllChatTags,
	getAllChats,
	normalizeChatTags,
	upsertChat,
} from "@/lib/indexeddb/chats";
import { ChatConversation } from "@/components/(chat)/ChatConversation";
import { ChatHeader } from "@/components/(chat)/ChatHeader";
import {
	type ChatRequestErrorDetails,
} from "@/components/(chat)/ChatRequestErrorNotice";
import {
	DEFAULT_SETTINGS,
	STORAGE_KEYS,
	TEMP_CHAT_ID,
	inferChatApiTarget,
	createInitialChatThread,
	nowIso,
	normalizeServerTools,
	type ChatResponseLayout,
	type ChatApiTarget,
	type NewChatModelPreference,
	type PersonalizationSettings,
} from "@/components/(chat)/playground/chat-playground-core";
import {
	useChatModelCatalog,
} from "@/components/(chat)/playground/use-chat-model-catalog";
import { useChatAuth } from "@/components/(chat)/playground/use-chat-auth";
import { useGroupedChatThreads } from "@/components/(chat)/playground/use-grouped-chat-threads";
import {
	ChatSidebar,
} from "@/components/(chat)/ChatSidebar";
import {
	compareChatTags,
	normalizeStoredBaseUrl,
} from "./chatPlayground/chatPlaygroundHelpers";
import { ChatPlaygroundDialogs } from "./chatPlayground/ChatPlaygroundDialogs";
import { ChatPlaygroundModelSettingsDialog } from "./chatPlayground/ChatPlaygroundModelSettingsDialog";
import { useAssistantVariantUpdaters } from "./chatPlayground/useAssistantVariantUpdaters";
import { useChatCompletion } from "./chatPlayground/useChatCompletion";
import { useChatModelSelection } from "./chatPlayground/useChatModelSelection";
import { useChatModelSettingsState } from "./chatPlayground/useChatModelSettingsState";
import { useChatSendActions } from "./chatPlayground/useChatSendActions";
import { useChatShortcuts } from "./chatPlayground/useChatShortcuts";
import { useChatThreadCreation } from "./chatPlayground/useChatThreadCreation";
import { useChatThreadDialogs } from "./chatPlayground/useChatThreadDialogs";
import { useThreadModelAvailabilitySync } from "./chatPlayground/useThreadModelAvailabilitySync";

type ChatPlaygroundProps = {
	models: GatewaySupportedModel[];
	modelParam?: string | null;
	promptParam?: string | null;
	/** The workspace Chat bills, for opening logged requests. */
	activeWorkspaceId?: string | null;
};


function ChatPlaygroundContent({
	models,
	modelParam,
	promptParam,
	activeWorkspaceId = null,
}: ChatPlaygroundProps) {
	const tChat = useTranslations("Product.chat");
	const isUnified = true;
	const [threads, setThreads] = useState<ChatThread[]>([]);
	const [activeId, setActiveId] = useState<string | null>(null);
	const [isSending, setIsSending] = useState(false);
	const [, setError] = useState<string | null>(null);
	const [requestError, setRequestError] =
		useState<ChatRequestErrorDetails | null>(null);
	const [apiTarget, setApiTarget] = useState<ChatApiTarget>("default");
	const [baseUrl, setBaseUrl] = useState("");
	const {
		isAdmin,
		isAuthenticated,
	} = useChatAuth();
	const [debugEnabled, setDebugEnabled] = useState(() => {
		if (typeof window === "undefined") return false;
		return chatLocalStorage.getItem(STORAGE_KEYS.debugMode) === "true";
	});
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
	const [modelSettingsTargetModelId, setModelSettingsTargetModelId] =
		useState<string | null>(null);
	const [modelPickerOpen, setModelPickerOpen] = useState(false);
	const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
	const [searchOpen, setSearchOpen] = useState(false);
	const [chatTags, setChatTags] = useState<ChatTag[]>([]);
	const [activeTagId, setActiveTagId] = useState<string | null>(null);
	const [newChatModelPreference, setNewChatModelPreference] =
		useState<NewChatModelPreference>("blank");
	const [temporaryMode, setTemporaryMode] = useState(false);
	const [composerRequiresAudioInput, setComposerRequiresAudioInput] =
		useState(false);
	const [responseLayout, setResponseLayout] = useState<ChatResponseLayout>(() => {
		if (typeof window === "undefined") return "sequential";
		return chatLocalStorage.getItem(STORAGE_KEYS.responseLayout) ===
			"side-by-side"
			? "side-by-side"
			: "sequential";
	});
	const [temporaryThread, setTemporaryThread] = useState<ChatThread | null>(
		null,
	);
	const [previousStoredId, setPreviousStoredId] = useState<string | null>(
		null,
	);
	const [groupingNowMs] = useState(() => Date.now());

	const catalog = useChatModelCatalog({ models, modelParam });
	const {
		defaultModelId,
		resolvedQueryModelId,
		queryModelIsValid,
		modelOptions,
		modelCapabilitiesById,
		providerOptions,
		getSupportedProviderIdsForModel,
		orgNameById,
		modelDisplayNameById,
		modelOrgIdById,
		modelLinkById,
		modelSupportsAudioInputById,
	} = catalog;
	const queryPrompt = promptParam ?? "";
	const initialModelId = modelParam?.trim()
		? (queryModelIsValid ? resolvedQueryModelId : "")
		: null;
	const [personalization, setPersonalization] =
		useState<PersonalizationSettings>({
			name: "",
			role: "",
			notes: "",
			accentColor: "#111111",
		});

	const shouldDebug = debugEnabled && isAdmin;

	const handleDebugChange = useCallback((value: boolean) => {
		setDebugEnabled(value);
		if (typeof window !== "undefined") {
			chatLocalStorage.setItem(
				STORAGE_KEYS.debugMode,
				value ? "true" : "false",
			);
		}
	}, []);

	const handleResponseLayoutChange = useCallback(
		(value: ChatResponseLayout) => {
			setResponseLayout(value);
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(STORAGE_KEYS.responseLayout, value);
			}
		},
		[],
	);

	const handleExportChats = useCallback(async () => {
		const chats = await getAllChats("text");
		const payload = {
			exportedAt: new Date().toISOString(),
			chats,
		};
		const blob = new Blob([JSON.stringify(payload, null, 2)], {
			type: "application/json",
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = `phaseo-chats-${Date.now()}.json`;
		document.body.appendChild(link);
		link.click();
		link.remove();
		URL.revokeObjectURL(url);
	}, []);

	const activeThread = useMemo(() => {
		if (temporaryMode && temporaryThread) return temporaryThread;
		return threads.find((thread) => thread.id === activeId) ?? null;
	}, [temporaryMode, temporaryThread, threads, activeId]);
	const activeModelCapability = useMemo(() => {
		if (!activeThread?.modelId) return null;
		return "responses" as UnifiedChatEndpoint;
	}, [activeThread?.modelId]);
	const allTags = useMemo(() => {
		const byId = new Map<string, ChatTag>();
		for (const tag of chatTags) {
			byId.set(tag.id, tag);
		}
		for (const thread of threads) {
			for (const tag of normalizeChatTags(thread.tags)) {
				if (!byId.has(tag.id)) {
					byId.set(tag.id, tag);
				}
			}
		}
		return Array.from(byId.values()).sort(compareChatTags);
	}, [chatTags, threads]);
	const activeVisibleTagId = useMemo(
		() =>
			activeTagId && allTags.some((tag) => tag.id === activeTagId)
				? activeTagId
				: null,
		[activeTagId, allTags],
	);
	const visibleThreads = useMemo(() => {
		if (!activeVisibleTagId) return threads;
		return threads.filter((thread) =>
			normalizeChatTags(thread.tags).some(
				(tag) => tag.id === activeVisibleTagId,
			),
		);
	}, [activeVisibleTagId, threads]);
	const { sortedThreads, groupedThreads } = useGroupedChatThreads(
		visibleThreads,
		groupingNowMs,
	);

	const persistThread = useCallback(async (thread: ChatThread) => {
		await upsertChat(thread, "text");
	}, []);

	const setActiveThread = useCallback(
		(thread: ChatThread | null) => {
			if (!thread) return;
			setTemporaryMode(false);
			setTemporaryThread(null);
			setActiveId(thread.id);
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(
					STORAGE_KEYS.activeChatId,
					thread.id,
				);
			}
		},
		[setActiveId],
	);

	const handleImportFromLog = useCallback(
		async (thread: ChatThread) => {
			await upsertChat(thread, "text");
			setThreads((prev) => [thread, ...prev.filter((item) => item.id !== thread.id)]);
			setActiveThread(thread);
		},
		[setActiveThread],
	);

	const ensureInitialThread = useCallback(
		async (existing: ChatThread[]) => {
			const newThread = createInitialChatThread(existing, initialModelId, tChat("defaultTitle"));
			if (!newThread) return existing;
			await upsertChat(newThread, "text");
			return [newThread, ...existing];
		},
		[initialModelId, tChat],
	);

	useEffect(() => {
		let mounted = true;
		(async () => {
			const storedBase = chatLocalStorage.getItem(STORAGE_KEYS.baseUrl);
			const storedApiTarget = inferChatApiTarget(
				chatLocalStorage.getItem(STORAGE_KEYS.apiTarget),
				storedBase,
			);
			const storedActive = chatLocalStorage.getItem(
				STORAGE_KEYS.activeChatId,
			);
			const storedPersonalName =
				chatLocalStorage.getItem(STORAGE_KEYS.personalizationName) ??
				"";
			const storedPersonalRole =
				chatLocalStorage.getItem(STORAGE_KEYS.personalizationRole) ??
				"";
			const storedPersonalNotes =
				chatLocalStorage.getItem(
					STORAGE_KEYS.personalizationNotes,
				) ?? "";
			const storedAccent =
				chatLocalStorage.getItem(
					STORAGE_KEYS.personalizationAccent,
				) ?? "#111111";
			const storedNewChatModelPreference = chatLocalStorage.getItem(
				STORAGE_KEYS.newChatModelPreference,
			);
			if (!mounted) return;
			// Remove the obsolete, unscoped credential too; never import it.
			window.localStorage.removeItem(STORAGE_KEYS.apiKey);
			chatLocalStorage.removeItem(STORAGE_KEYS.apiKey);
			setApiTarget(storedApiTarget);
			setBaseUrl(
				storedApiTarget === "custom"
					? normalizeStoredBaseUrl(storedBase)
					: "",
			);
			setPersonalization({
				name: storedPersonalName,
				role: storedPersonalRole,
				notes: storedPersonalNotes,
				accentColor: storedAccent,
			});
			setNewChatModelPreference(
				storedNewChatModelPreference === "selected" ? "selected" : "blank",
			);

			const [chats, storedTags] = await Promise.all([
				getAllChats("text"),
				getAllChatTags(),
			]);
			if (!mounted) return;
			const normalized = await ensureInitialThread(chats);
			if (!mounted) return;
			setThreads((current) => {
				const currentIds = new Set(current.map((thread) => thread.id));
				return [
					...current,
					...normalized.filter((thread) => !currentIds.has(thread.id)),
				];
			});
			setChatTags(storedTags.sort(compareChatTags));

			const initialId =
				initialModelId === null &&
				storedActive &&
				normalized.some((t) => t.id === storedActive)
					? storedActive
					: (normalized[0]?.id ?? null);
			setActiveId((current) =>
				initialModelId !== null ? initialId : current ?? initialId,
			);
			if (initialId) {
				chatLocalStorage.setItem(STORAGE_KEYS.activeChatId, initialId);
			}
		})();
		return () => {
			mounted = false;
		};
	}, [
		ensureInitialThread,
		initialModelId,
	]);

	useEffect(() => {
		if (!activeThread?.modelId) return;
		if (typeof window !== "undefined") {
			chatLocalStorage.setItem(
				STORAGE_KEYS.lastModelId,
				activeThread.modelId,
			);
		}
	}, [activeThread?.modelId]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		chatLocalStorage.setItem(
			STORAGE_KEYS.personalizationName,
			personalization.name,
		);
		chatLocalStorage.setItem(
			STORAGE_KEYS.personalizationRole,
			personalization.role,
		);
		chatLocalStorage.setItem(
			STORAGE_KEYS.personalizationNotes,
			personalization.notes,
		);
		chatLocalStorage.setItem(
			STORAGE_KEYS.personalizationAccent,
			personalization.accentColor,
		);
	}, [personalization]);

	const {
		newChatDialogOpen,
		setNewChatDialogOpen,
		pendingNewChat,
		setPendingNewChat,
		createThreadWithSettings,
		createThread,
		handleNewChatDecision,
		handleNewChatModelPreferenceChange,
	} = useChatThreadCreation({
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
	});

	const updateStoredThread = useCallback(
		async (nextThread: ChatThread, persist = true) => {
			let threadToPersist = nextThread;
			setThreads((prev) =>
				prev.map((thread) => {
					if (thread.id !== nextThread.id) {
						return thread;
					}
					if (thread.messages === nextThread.messages) {
						threadToPersist = { ...thread, ...nextThread };
						return threadToPersist;
					}
					const currentById = new Map(
						thread.messages.map((message) => [message.id, message]),
					);
					const nextById = new Map(
						nextThread.messages.map((message) => [message.id, message]),
					);
					const orderedIds = thread.messages.map((message) => message.id);
					for (const message of nextThread.messages) {
						if (!currentById.has(message.id)) {
							orderedIds.push(message.id);
						}
					}
					const mergedMessages = orderedIds
						.map((id) => nextById.get(id) ?? currentById.get(id))
						.filter((message): message is ChatMessage => Boolean(message));
					threadToPersist = {
						...thread,
						...nextThread,
						messages: mergedMessages,
						updatedAt:
							nextThread.updatedAt > thread.updatedAt
								? nextThread.updatedAt
								: thread.updatedAt,
					};
					return threadToPersist;
				}),
			);
			if (persist) {
				await persistThread(threadToPersist);
			}
		},
		[persistThread],
	);

	const updateThreadState = useCallback(
		async (nextThread: ChatThread, persist = true) => {
			if (temporaryMode && nextThread.id === TEMP_CHAT_ID) {
				setTemporaryThread(nextThread);
				return;
			}
			await updateStoredThread(nextThread, persist);
		},
		[temporaryMode, updateStoredThread],
	);

	const applyMessageUpdate = useCallback(
		(
			thread: ChatThread,
			messageId: string,
			updater: (message: ChatMessage) => ChatMessage,
		) => {
			const messages = thread.messages.map((message) =>
				message.id === messageId ? updater(message) : message,
			);
			return { ...thread, messages, updatedAt: nowIso() };
		},
		[],
	);

	const { appendAssistantVariant, updateAssistantVariant } =
		useAssistantVariantUpdaters({ applyMessageUpdate, catalog });

	const handleSaveSettings = useCallback(() => {
		chatLocalStorage.setItem(STORAGE_KEYS.apiTarget, apiTarget);
		if (apiTarget === "custom") {
			const customBaseUrl = normalizeStoredBaseUrl(baseUrl);
			if (customBaseUrl) {
				chatLocalStorage.setItem(STORAGE_KEYS.baseUrl, customBaseUrl);
			} else {
				chatLocalStorage.removeItem(STORAGE_KEYS.baseUrl);
			}
		} else {
			chatLocalStorage.removeItem(STORAGE_KEYS.baseUrl);
		}
		setSettingsOpen(false);
	}, [apiTarget, baseUrl]);

	const { connectionsEnabled } = useChatFeatureFlags();
	// Set once updateActiveSettings exists below; the Connections panel saves through it.
	const saveMcpSettingsRef = useRef<((settings: ChatMcpSettings) => void) | null>(null);
	const handleMcpSettingsChange = useCallback((settings: ChatMcpSettings) => {
		saveMcpSettingsRef.current?.(settings);
	}, []);
	const chatConnections = useChatConnectionsState({
		gateEnabled: connectionsEnabled === true,
		isAuthenticated,
		workspaceId: activeWorkspaceId,
		activeThread,
		onSettingsChange: handleMcpSettingsChange,
	});

	const executeCompletion = useChatCompletion({
		resolveMcp: chatConnections.resolveMcp,
		apiTarget,
		baseUrl,
		isUnified,
		personalization,
		shouldDebug,
		models,
		catalog,
		temporaryMode,
		appendAssistantVariant,
		updateAssistantVariant,
		updateThreadState,
		setError,
		setRequestError,
		setIsSending,
	});

	useThreadModelAvailabilitySync({ threads, setThreads, catalog });

	const {
		handleSend,
		handleEditMessage,
		handleSelectVariant,
		handleRetryAssistant,
		handleBranchAssistant,
	} = useChatSendActions({
		activeThread,
		isSending,
		isAuthenticated,
		isUnified,
		temporaryMode,
		models,
		catalog,
		tChat,
		executeCompletion,
		applyMessageUpdate,
		updateAssistantVariant,
		updateThreadState,
		setActiveThread,
		setThreads,
		setError,
		setIsSending,
		setModelPickerOpen,
		setModelSettingsOpen,
		setModelSettingsTargetModelId,
	});
	const {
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
	} = useChatModelSelection({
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
	});

	const threadDialogs = useChatThreadDialogs({
		threads,
		setThreads,
		activeId,
		setActiveId,
		setChatTags,
		updateStoredThread,
	});
	const {
		requestDeleteThread,
		requestDeleteThreads,
		handleRename,
		handlePinToggle,
		handleEditTags,
		handleEditSelectedTags,
	} = threadDialogs;

	const toggleTemporaryMode = useCallback(() => {
		if (!temporaryMode) {
			setPreviousStoredId(activeId);
			setTemporaryMode(true);
			setTemporaryThread({
				id: TEMP_CHAT_ID,
				sessionId: crypto.randomUUID(),
				title: tChat("shortcuts.temporaryChatTitle"),
				titleLocked: true,
				modelId: activeThread?.modelId ?? defaultModelId,
				createdAt: nowIso(),
				updatedAt: nowIso(),
				messages: [],
				settings: activeThread?.settings ?? { ...DEFAULT_SETTINGS },
			});
			return;
		}
		setTemporaryMode(false);
		setTemporaryThread(null);
		if (previousStoredId) {
			setActiveId(previousStoredId);
		}
	}, [
		activeId,
		activeThread?.modelId,
		activeThread?.settings,
		defaultModelId,
		previousStoredId,
		setActiveId,
		temporaryMode,
	]);

	useChatShortcuts({
		createThread,
		toggleTemporaryMode,
		shortcutHelpOpen,
		setShortcutHelpOpen,
		setSearchOpen,
		setModelPickerOpen,
	});

	useEffect(() => {
		saveMcpSettingsRef.current = (settings) => updateActiveSettings({ mcpConnections: settings });
	}, [updateActiveSettings]);

	const modelSettingsState = useChatModelSettingsState({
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
	});
	const {
		selectedModelIds,
		reasoningOptions,
		selectedReasoningEffort,
		selectedModelDisplayNameById,
		selectedModelEnabledById,
		selectedModelLabel,
		selectedModelsHint,
		updateModelSettingsForModel,
	} = modelSettingsState;
	return (
		<ChatConnectionsProvider value={chatConnections}>
		<div className="flex h-full min-h-0 min-w-0 w-full overflow-hidden bg-background text-foreground">
			<Sidebar collapsible="icon" className="border-r border-border bg-background">
				<ChatSidebar
					groupedThreads={groupedThreads}
					threads={threads}
					activeId={activeId}
					temporaryMode={temporaryMode}
					onCreateThread={createThread}
					onSearch={() => setSearchOpen(true)}
					onSelectThread={setActiveThread}
					onRenameThread={handleRename}
					onPinToggle={handlePinToggle}
					onEditTags={handleEditTags}
					onEditSelectedTags={handleEditSelectedTags}
					onRequestDelete={requestDeleteThread}
					onRequestDeleteSelected={requestDeleteThreads}
					tags={allTags}
					activeTagId={activeVisibleTagId}
					onTagFilterChange={setActiveTagId}
				/>
				<SidebarRail />
			</Sidebar>
			<SidebarInset className="flex h-full min-w-0 min-h-0 flex-1 flex-col overflow-hidden bg-background">
				<ChatHeader
					activeThread={activeThread}
					modelOptions={modelOptions}
					modelPickerOpen={modelPickerOpen}
					onModelPickerOpenChange={setModelPickerOpen}
					onUpdateModel={updateActiveModel}
					temporaryMode={temporaryMode}
					onToggleTemporaryMode={toggleTemporaryMode}
					onInteractiveAnswersChange={(enabled) => updateActiveSettings({ interactiveAnswers: enabled })}
					interactiveAnswersDisabled={isSending}
					onOpenModelSettings={() =>
						openModelSettingsForModel(activeThread?.modelId ?? null)
					}
					settingsOpen={settingsOpen}
					onSettingsOpenChange={setSettingsOpen}
					apiTarget={apiTarget}
					onApiTargetChange={setApiTarget}
					baseUrl={baseUrl}
					onBaseUrlChange={setBaseUrl}
					onSaveSettings={handleSaveSettings}
					personalization={personalization}
					onPersonalizationChange={setPersonalization}
					newChatModelPreference={newChatModelPreference}
					onNewChatModelPreferenceChange={
						handleNewChatModelPreferenceChange
					}
					onExportChats={handleExportChats}
					isAdmin={isAdmin}
					debugEnabled={debugEnabled}
					onDebugChange={handleDebugChange}
					responseLayout={responseLayout}
					onResponseLayoutChange={handleResponseLayoutChange}
					allowModelCompare
					compareModelIds={
						activeThread?.settings.compareModelIds ?? []
					}
					onCompareModelIdsChange={updateCompareModelIds}
					onSelectedModelOrderChange={updateSelectedModelOrder}
					onRemoveModel={removeSelectedModel}
					onRemoveAllModels={removeAllSelectedModels}
					onOpenModelSettingsForModel={openModelSettingsForModel}
					onUpdateModelSettingsForModel={updateModelSettingsForModel}
					modelDisplayNameById={selectedModelDisplayNameById}
					modelEnabledById={selectedModelEnabledById}
					modelCapabilitiesById={modelCapabilitiesById}
					modelSupportsAudioInputById={modelSupportsAudioInputById}
					requiredCapability={activeModelCapability}
					requireAudioInput={composerRequiresAudioInput}
				/>
				<ChatConversation
					onOpenUIStateChange={handleOpenUIStateChange}
					activeThread={activeThread}
					isSending={isSending}
					temporaryMode={temporaryMode}
					temporaryReturnThreadId={previousStoredId}
					mode="unified"
					webSearchEnabled={
						activeThread?.settings.webSearchEnabled ?? false
					}
					onWebSearchEnabledChange={(enabled) =>
						updateActiveSettings({ webSearchEnabled: enabled })
					}
					apiServerToolsEnabled={
						activeThread?.settings.apiServerToolsEnabled ??
						DEFAULT_SETTINGS.apiServerToolsEnabled
					}
					serverTools={
						normalizeServerTools(activeThread?.settings.serverTools)
					}
					onServerToolsChange={(serverTools: ChatServerToolType[]) =>
						updateActiveSettings({
							serverTools: normalizeServerTools(serverTools),
							apiServerToolsEnabled: true,
						})
					}
					serverToolConfigs={
						activeThread?.settings.serverToolConfigs ??
						DEFAULT_SETTINGS.serverToolConfigs
					}
					onServerToolConfigsChange={(
						serverToolConfigs: ChatServerToolConfigs,
					) => updateActiveSettings({ serverToolConfigs })}
					reasoningEnabled={
						activeThread?.settings.reasoningEnabled ?? false
					}
					reasoningEffort={
						selectedReasoningEffort
					}
					reasoningOptions={reasoningOptions}
					onReasoningEnabledChange={(enabled) =>
						updateActiveSettings({ reasoningEnabled: enabled })
					}
					onReasoningEffortChange={(effort) =>
						updateActiveSettings({ reasoningEffort: effort })
					}
					presetPrompt={queryPrompt}
					onSend={handleSend}
					onEditMessage={handleEditMessage}
					onRetryAssistant={handleRetryAssistant}
					onBranchAssistant={handleBranchAssistant}
					onSelectVariant={handleSelectVariant}
					orgNameById={orgNameById}
					modelDisplayNameById={modelDisplayNameById}
					modelOrgIdById={modelOrgIdById}
					modelLinkById={modelLinkById}
					isAuthenticated={isAuthenticated}
					accentColor={personalization.accentColor}
					selectedModelId={activeThread?.modelId ?? ""}
					selectedModelLabel={selectedModelLabel}
					selectedModelCount={selectedModelIds.length}
					selectedModelsHint={selectedModelsHint}
					selectedModelIds={selectedModelIds}
					modelOptions={modelOptions.active}
					onToggleModel={toggleComposerModel}
					onOpenModelPicker={() => setModelPickerOpen(true)}
					onAddModelSet={addComposerModelSet}
					onAudioAttachmentRequirementChange={
						handleAudioAttachmentRequirementChange
					}
					requestError={requestError}
					responseLayout={responseLayout}
				/>
			</SidebarInset>
			{modelSettingsOpen ? (
				<ChatPlaygroundModelSettingsDialog
					open={modelSettingsOpen}
					setModelSettingsOpen={setModelSettingsOpen}
					setModelSettingsTargetModelId={setModelSettingsTargetModelId}
					settingsState={modelSettingsState}
					models={models}
					providerOptions={providerOptions}
					getSupportedProviderIdsForModel={getSupportedProviderIdsForModel}
				/>
			) : null}
			<ChatPlaygroundDialogs
				threadDialogs={threadDialogs}
				searchOpen={searchOpen}
				setSearchOpen={setSearchOpen}
				sortedThreads={sortedThreads}
				setActiveThread={setActiveThread}
				allTags={allTags}
				shortcutHelpOpen={shortcutHelpOpen}
				setShortcutHelpOpen={setShortcutHelpOpen}
				logImport={{
					models,
					fallbackModelId: activeThread?.modelId ?? initialModelId ?? "",
					activeWorkspaceId,
					onImport: handleImportFromLog,
				}}
				newChat={{
					newChatDialogOpen,
					setNewChatDialogOpen,
					pendingNewChat,
					setPendingNewChat,
					handleNewChatDecision,
				}}
			/>
		</div>
		</ChatConnectionsProvider>
	);
}

export default function ChatPlayground(props: ChatPlaygroundProps) {
	return (
		<SidebarProvider defaultOpen contained className="h-full min-w-0 overflow-hidden">
			<ChatPlaygroundContent {...props} />
		</SidebarProvider>
	);
}
