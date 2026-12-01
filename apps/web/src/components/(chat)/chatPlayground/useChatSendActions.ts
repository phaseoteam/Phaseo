// Hook with the message actions: send, edit, retry, branch and choosing a reply variant.
import { useCallback } from "react";
import type { ChatSendPayload } from "@/components/(chat)/ChatConversation";
import {
	buildUserMessageContent,
	prepareInlineAttachmentPreviews,
} from "@/components/(chat)/playground/attachment-utils";
import {
	buildTitle,
	ensureModelOverridesForIds,
	ensureVariants,
	generateId,
	getEffectiveModelSettings,
	nowIso,
} from "@/components/(chat)/playground/chat-playground-core";
import {
	linkChatPerformanceMessage,
	markChatPerformance,
} from "@/components/(chat)/playground/chat-performance";
import {
	getModelReasoningEffortSupport,
	resolveChatReasoningEffort,
} from "@/components/(chat)/playground/reasoningEffortSupport";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import {
	upsertChat,
	type ChatMessage,
	type ChatThread,
	type UnifiedChatEndpoint,
} from "@/lib/indexeddb/chats";
import { buildRetrySendPayload } from "./chatPlaygroundHelpers";
import type { ChatModelCatalog, ChatTranslator, SetState } from "./chatPlaygroundTypes";
import type { ApplyChatMessageUpdate, AssistantVariantUpdaters } from "./useAssistantVariantUpdaters";
import type { useChatCompletion } from "./useChatCompletion";

type UseChatSendActionsOptions = {
	activeThread: ChatThread | null;
	isSending: boolean;
	isAuthenticated: boolean;
	isUnified: boolean;
	temporaryMode: boolean;
	models: GatewaySupportedModel[];
	catalog: ChatModelCatalog;
	tChat: ChatTranslator;
	executeCompletion: ReturnType<typeof useChatCompletion>;
	applyMessageUpdate: ApplyChatMessageUpdate;
	updateAssistantVariant: AssistantVariantUpdaters["updateAssistantVariant"];
	updateThreadState: (nextThread: ChatThread, persist?: boolean) => Promise<void>;
	setActiveThread: (thread: ChatThread | null) => void;
	setThreads: SetState<ChatThread[]>;
	setError: SetState<string | null>;
	setIsSending: SetState<boolean>;
	setModelPickerOpen: SetState<boolean>;
	setModelSettingsOpen: SetState<boolean>;
	setModelSettingsTargetModelId: SetState<string | null>;
};

export function useChatSendActions({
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
}: UseChatSendActionsOptions) {
	const {
		isProviderSupportedForModel,
		resolveRequestModelIdForProvider,
		isModelCapabilityCompatible,
		supportsModelAudioInput,
	} = catalog;
	const buildThreadForModel = useCallback(
		(thread: ChatThread, modelId: string): ChatThread => {
			const effective = getEffectiveModelSettings(thread, modelId);
			return {
				...thread,
				settings: {
					...thread.settings,
					...effective,
				},
			};
		},
		[],
	);

	const handleSend = useCallback(
		async (payload: ChatSendPayload) => {
			const performanceRunId = payload.performanceRunId;
			markChatPerformance(performanceRunId, "playground-send-received");
			if (!activeThread || isSending) return false;
			const content = buildUserMessageContent(payload);
			if (!content.trim() && payload.attachments.length === 0) return false;
			if (!isAuthenticated) {
				setError(tChat("errors.signInToChat"));
				return false;
			}
			if (!activeThread.modelId) {
				setError(tChat("errors.selectModelToChat"));
				setModelPickerOpen(true);
				return false;
			}
			const effectiveModelSettings = getEffectiveModelSettings(
				activeThread,
				activeThread.modelId,
			);
			const effectiveProviderId = isProviderSupportedForModel(
				activeThread.modelId,
				effectiveModelSettings.providerId,
			)
				? effectiveModelSettings.providerId
				: "auto";
			const requestExecutionModelId = resolveRequestModelIdForProvider(
				activeThread.modelId,
				effectiveProviderId,
			);
			const reasoningEffortSupport = getModelReasoningEffortSupport({
				models,
				modelId: activeThread.modelId,
				providerId: effectiveProviderId,
				requestModelId:
					effectiveProviderId === "auto" ? null : requestExecutionModelId,
			});
			const resolvedReasoningEffort = resolveChatReasoningEffort(
				effectiveModelSettings.reasoningEffort ?? "medium",
				reasoningEffortSupport,
			);
			let inlineAttachmentPreviews: Awaited<
				ReturnType<typeof prepareInlineAttachmentPreviews>
			> = [];
			if (payload.attachments.length) {
				try {
					inlineAttachmentPreviews = await prepareInlineAttachmentPreviews(
						payload.attachments,
					);
				} catch {
					inlineAttachmentPreviews = [];
				}
			}

			const userMessageMeta: Record<string, unknown> = {
				request_context: {
					model_id: activeThread.modelId,
					compare_model_ids: activeThread.settings.compareModelIds ?? [],
					reasoning_enabled: Boolean(activeThread.settings.reasoningEnabled),
					reasoning_effort: resolvedReasoningEffort,
					web_search_enabled: payload.webSearchEnabled,
					api_server_tools_enabled: payload.apiServerToolsEnabled,
					server_tools: payload.serverTools,
					server_tool_configs: payload.serverToolConfigs,
					attachments_count: payload.attachments.length,
				},
			};
			if (inlineAttachmentPreviews.length) {
				userMessageMeta.attachment_previews = inlineAttachmentPreviews;
			}

			const userMessage: ChatMessage = {
				id: generateId(),
				role: "user",
				content,
				createdAt: nowIso(),
				meta: userMessageMeta,
			};
			linkChatPerformanceMessage(performanceRunId, userMessage.id);
			markChatPerformance(performanceRunId, "user-message-created");

			const nextTitle = activeThread.titleLocked
				? activeThread.title
				: buildTitle(
						[...(activeThread.messages ?? []), userMessage],
						tChat("defaultTitle"),
					);

			let updatedThread: ChatThread = {
				...activeThread,
				title: nextTitle,
				messages: [...activeThread.messages, userMessage],
				updatedAt: nowIso(),
			};
			const normalizedOverrides = ensureModelOverridesForIds(
				updatedThread.settings,
				[
					updatedThread.modelId,
					...(updatedThread.settings.compareModelIds ?? []),
				],
			);
			if (normalizedOverrides !== updatedThread.settings.modelOverridesById) {
				updatedThread = {
					...updatedThread,
					settings: {
						...updatedThread.settings,
						modelOverridesById: normalizedOverrides,
					},
				};
			}

			markChatPerformance(performanceRunId, "thread-update-start");
			await updateThreadState(updatedThread, !temporaryMode);
			markChatPerformance(performanceRunId, "thread-update-complete");
			const inferredEndpoint: UnifiedChatEndpoint = "responses";
			if (
				isUnified &&
				!isModelCapabilityCompatible(
					updatedThread.modelId,
					inferredEndpoint,
				)
			) {
				setError(
					tChat("errors.unsupportedOutputModality"),
				);
				setModelPickerOpen(true);
				return true;
			}
			const hasAudioAttachment = payload.attachments.some((file) =>
				file.type.startsWith("audio/"),
			);
			if (
				hasAudioAttachment &&
				!supportsModelAudioInput(updatedThread.modelId)
			) {
				setError(
					tChat("errors.unsupportedAudioInput"),
				);
				setModelPickerOpen(true);
				return true;
			}
			const candidateModelIds = Array.from(
				new Set([
					updatedThread.modelId,
					...(updatedThread.settings.compareModelIds ?? []),
				]),
			).filter(Boolean);
			const enabledModelIds = candidateModelIds.filter((modelId) => {
				const modelSettings = getEffectiveModelSettings(
					updatedThread,
					modelId,
				);
				if (modelSettings.enabled === false) return false;
				if (
					isUnified &&
					!isModelCapabilityCompatible(modelId, inferredEndpoint)
				) {
					return false;
				}
				if (
					hasAudioAttachment &&
					!supportsModelAudioInput(modelId)
				) {
					return false;
				}
				return true;
			});
			if (enabledModelIds.length === 0) {
				setError(
						hasAudioAttachment
							? tChat("errors.noSelectedModelsCanAcceptAudio")
							: tChat("errors.noSelectedModelsMatchOutput"),
				);
				setModelSettingsTargetModelId(updatedThread.modelId);
				setModelSettingsOpen(true);
				return true;
			}
			if (enabledModelIds.length === 1) {
				await executeCompletion(
					buildThreadForModel(updatedThread, enabledModelIds[0]),
					updatedThread.messages,
					undefined,
					payload,
					undefined,
					enabledModelIds[0],
				);
				return true;
			}
			const compareGroupId = generateId();
			setIsSending(true);
			try {
				await Promise.all(
					enabledModelIds.map((modelId) =>
						executeCompletion(
							buildThreadForModel(updatedThread, modelId),
							updatedThread.messages,
							undefined,
							payload,
							compareGroupId,
							modelId,
							false,
						),
					),
				);
			} finally {
				setIsSending(false);
			}
			return true;
		},
		[
			activeThread,
			buildThreadForModel,
			executeCompletion,
			isProviderSupportedForModel,
			isModelCapabilityCompatible,
			isUnified,
			isSending,
			isAuthenticated,
			models,
			resolveRequestModelIdForProvider,
			supportsModelAudioInput,
			tChat,
			temporaryMode,
			updateThreadState,
			setModelSettingsTargetModelId,
			setModelSettingsOpen,
			setError,
			setModelPickerOpen,
			setIsSending,
		],
	);

	const handleEditMessage = useCallback(
		async (messageId: string, content: string) => {
			if (!activeThread || isSending) return;
			const nextContent = content.trim();
			if (!nextContent) return;
			if (!isAuthenticated) {
				setError(tChat("errors.signInToChat"));
				return;
			}

			const messageIndex = activeThread.messages.findIndex(
				(message) => message.id === messageId,
			);
			if (messageIndex < 0) return;
			const originalMessage = activeThread.messages[messageIndex];
			if (!originalMessage || originalMessage.role !== "user") return;

			const editedThread = applyMessageUpdate(
				activeThread,
				messageId,
				(message) => {
					const variants = [
						...ensureVariants(message),
						{
							id: generateId(),
							content: nextContent,
							createdAt: nowIso(),
							usage: null,
							meta: message.meta ?? null,
						},
					];
					const activeVariantIndex = variants.length - 1;
					return {
						...message,
						content: nextContent,
						variants,
						activeVariantIndex,
					};
				},
			);

			const nextTitle = editedThread.titleLocked
				? editedThread.title
				: buildTitle(editedThread.messages, tChat("defaultTitle"));
			const updatedThread = {
				...editedThread,
				title: nextTitle,
				updatedAt: nowIso(),
			};

			await updateThreadState(updatedThread, !temporaryMode);

			const nextUserMessageIndex = updatedThread.messages.findIndex(
				(message, index) => index > messageIndex && message.role === "user",
			);
			const assistantRangeEnd =
				nextUserMessageIndex === -1
					? updatedThread.messages.length
					: nextUserMessageIndex;
			const targetAssistants = updatedThread.messages.slice(
				messageIndex + 1,
				assistantRangeEnd,
			).filter((message) => message.role === "assistant");
			const contextMessages = updatedThread.messages.slice(0, messageIndex + 1);

			setIsSending(true);
			try {
				if (targetAssistants.length === 0) {
					const targetModelId = updatedThread.modelId;
					await executeCompletion(
						buildThreadForModel(updatedThread, targetModelId),
						contextMessages,
						undefined,
						undefined,
						undefined,
						targetModelId,
						false,
					);
					return;
				}

				await Promise.all(
					targetAssistants.map((assistantMessage) => {
						const targetModelId =
							assistantMessage.modelId ?? updatedThread.modelId;
						return executeCompletion(
							buildThreadForModel(updatedThread, targetModelId),
							contextMessages,
							assistantMessage.id,
							undefined,
							undefined,
							targetModelId,
							false,
						);
					}),
				);
			} finally {
				setIsSending(false);
			}
		},
		[
			activeThread,
			applyMessageUpdate,
			buildThreadForModel,
			executeCompletion,
			isAuthenticated,
			isSending,
			tChat,
			temporaryMode,
			updateThreadState,
			setError,
			setIsSending,
		],
	);

	const handleSelectVariant = useCallback(
		(messageId: string, variantIndex: number) => {
			if (!activeThread) return;
			const message = activeThread.messages.find(
				(entry) => entry.id === messageId,
			);
			if (!message) return;
			const variants = ensureVariants(message);
			const selected = variants[variantIndex];
			if (!selected) return;
			const nextThread = updateAssistantVariant(
				activeThread,
				messageId,
				variantIndex,
				selected.content,
				selected.usage ?? null,
				selected.meta ?? null,
			);
			updateThreadState(nextThread, !temporaryMode);
		},
		[
			activeThread,
			temporaryMode,
			updateAssistantVariant,
			updateThreadState,
		],
	);

	const handleRetryAssistant = useCallback(
		async (messageId: string) => {
			if (!activeThread || isSending) return;
			if (!isAuthenticated) {
				setError(tChat("errors.signInToChat"));
				return;
			}
			const messageIndex = activeThread.messages.findIndex(
				(message) => message.id === messageId,
			);
			if (messageIndex < 0) return;
			const contextMessages = activeThread.messages.slice(
				0,
				messageIndex,
			);
			const retryPayload = buildRetrySendPayload(contextMessages);
			const targetModelId =
				activeThread.messages[messageIndex]?.modelId ??
				activeThread.modelId;
			const targetSettings = getEffectiveModelSettings(
				activeThread,
				targetModelId,
			);
			if (targetSettings.enabled === false) {
				setError(
					tChat("errors.modelTurnedOff"),
				);
				setModelSettingsTargetModelId(targetModelId);
				setModelSettingsOpen(true);
				return;
			}
			await executeCompletion(
				buildThreadForModel(activeThread, targetModelId),
				contextMessages,
				messageId,
				retryPayload,
				undefined,
				targetModelId,
			);
		},
		[
			activeThread,
			buildThreadForModel,
			executeCompletion,
			isAuthenticated,
			isSending,
			tChat,
			setModelSettingsOpen,
			setError,
			setModelSettingsTargetModelId,
		],
	);
	const handleBranchAssistant = useCallback(
		async (messageId: string) => {
			if (!activeThread) return;
			const messageIndex = activeThread.messages.findIndex(
				(message) => message.id === messageId,
			);
			if (messageIndex < 0) return;
			setError(null);
			const createdAt = nowIso();
			const branchTitle = tChat("branchTitle", {
				title: activeThread.title || tChat("defaultTitle"),
			});
			const messages = activeThread.messages
				.slice(0, messageIndex + 1)
				.map((message) => ({
					...message,
					usage: message.usage ?? null,
					meta: message.meta ?? null,
					variants: message.variants
						? message.variants.map((variant) => ({
								...variant,
								usage: variant.usage ?? null,
								meta: variant.meta ?? null,
							}))
						: undefined,
				}));
			const newThread: ChatThread = {
				id: generateId(),
				title: branchTitle,
				titleLocked: false,
				pinned: false,
				modelId: activeThread.modelId,
				createdAt,
				updatedAt: createdAt,
				messages,
				settings: { ...activeThread.settings },
				...(activeThread.replay ? { replay: activeThread.replay } : {}),
			};
		await upsertChat(newThread, "text");
			setThreads((prev) => [newThread, ...prev]);
			setActiveThread(newThread);
		},
		[activeThread, setActiveThread, tChat, setThreads, setError],
	);

	return {
		handleSend,
		handleEditMessage,
		handleSelectVariant,
		handleRetryAssistant,
		handleBranchAssistant,
	};
}
