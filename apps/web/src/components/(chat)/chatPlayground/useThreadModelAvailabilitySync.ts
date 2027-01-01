// Hook that moves saved chats off models, compare models and provider locks that are no longer available.
import { useCallback, useEffect } from "react";
import { useChatModelAccess } from "@/components/(chat)/ChatModelAccessContext";
import {
	buildDefaultSystemPrompt,
	ensureModelOverridesForIds,
	generateId,
	isGeneratedDefaultSystemPrompt,
	nowIso,
} from "@/components/(chat)/playground/chat-playground-core";
import { hiddenModelIdSet, threadUsesHiddenModel } from "@/lib/chat/modelAccess";
import {
	upsertChat,
	type ChatModelSettings,
	type ChatThread,
} from "@/lib/indexeddb/chats";
import type { ChatModelCatalog, SetState } from "./chatPlaygroundTypes";

export function useThreadModelAvailabilitySync({
	threads,
	setThreads,
	catalog,
}: {
	threads: ChatThread[];
	setThreads: SetState<ChatThread[]>;
	catalog: ChatModelCatalog;
}) {
	const {
		selectableModels,
		isProviderSupportedForModel,
		resolveReplacementModelId,
	} = catalog;
	const modelAccess = useChatModelAccess();
	const normalizeThreadForAvailableModels = useCallback(
		(thread: ChatThread): { thread: ChatThread; changed: boolean } => {
			if (!thread.modelId) return { thread, changed: false };

			let changed = false;
			const notices: string[] = [];
			const currentOverrides = thread.settings.modelOverridesById ?? {};
			const nextOverrides: Record<string, Partial<ChatModelSettings>> = {};
			let nextModelId = thread.modelId;
			let nextSystemPrompt = thread.settings.systemPrompt;

			const primaryResolution = resolveReplacementModelId(thread.modelId, {
				allowDefaultFallback: true,
			});
			if (
				primaryResolution.modelId &&
				primaryResolution.modelId !== thread.modelId
			) {
				const previousDisplayName =
					currentOverrides[thread.modelId]?.displayName ?? "";
				const nextDisplayName =
					currentOverrides[primaryResolution.modelId]?.displayName ?? "";
				if (
					!thread.settings.systemPrompt ||
					isGeneratedDefaultSystemPrompt(
						thread.settings.systemPrompt,
						thread.modelId,
						previousDisplayName,
					)
				) {
					nextSystemPrompt = buildDefaultSystemPrompt(
						primaryResolution.modelId,
						nextDisplayName,
					);
				}
				nextModelId = primaryResolution.modelId;
				changed = true;
				notices.push(
					primaryResolution.reason === "successor"
						? `Primary model \`${thread.modelId}\` is no longer available. Switched to its latest available successor \`${primaryResolution.modelId}\`.`
						: `Primary model \`${thread.modelId}\` is no longer available. Switched to fallback model \`${primaryResolution.modelId}\`.`,
				);
			}

			const nextCompareModelIds: string[] = [];
			for (const compareModelId of thread.settings.compareModelIds ?? []) {
				if (!compareModelId || compareModelId === nextModelId) continue;
				const compareResolution = resolveReplacementModelId(compareModelId);
				if (!compareResolution.modelId) {
					changed = true;
					notices.push(
						`Removed compare model \`${compareModelId}\` because it is no longer available.`,
					);
					continue;
				}
				if (compareResolution.modelId !== compareModelId) {
					changed = true;
					notices.push(
						`Compare model \`${compareModelId}\` is no longer available. Switched to successor \`${compareResolution.modelId}\`.`,
					);
				}
				if (
					compareResolution.modelId !== nextModelId &&
					!nextCompareModelIds.includes(compareResolution.modelId)
				) {
					nextCompareModelIds.push(compareResolution.modelId);
				}
			}

			const selectedModelIds = new Set<string>([
				nextModelId,
				...nextCompareModelIds,
			]);
			for (const [modelId, override] of Object.entries(currentOverrides)) {
				if (!selectedModelIds.has(modelId)) {
					changed = true;
					continue;
				}
				const nextOverride = { ...override };
				if (!isProviderSupportedForModel(modelId, nextOverride.providerId)) {
					nextOverride.providerId = "auto";
					changed = true;
					notices.push(
						`Provider lock \`${override.providerId}\` for \`${modelId}\` is no longer available. Reset to \`Auto (Gateway)\`.`,
					);
				}
				nextOverrides[modelId] = nextOverride;
			}

			const primaryOverride = nextOverrides[nextModelId];
			const primaryProviderId =
				primaryOverride?.providerId ?? thread.settings.providerId;
			let nextProviderId = thread.settings.providerId;
			if (!isProviderSupportedForModel(nextModelId, primaryProviderId)) {
				if (primaryOverride?.providerId !== undefined) {
					nextOverrides[nextModelId] = {
						...primaryOverride,
						providerId: "auto",
					};
				} else {
					nextProviderId = "auto";
				}
				changed = true;
				notices.push(
					`Provider lock \`${primaryProviderId}\` for \`${nextModelId}\` is no longer available. Reset to \`Auto (Gateway)\`.`,
				);
			}

			const nextThread: ChatThread = {
				...thread,
				modelId: nextModelId,
				settings: {
					...thread.settings,
					systemPrompt: nextSystemPrompt,
					providerId: nextProviderId,
					compareModelIds: nextCompareModelIds,
					compareMode: nextCompareModelIds.length > 0,
					modelOverridesById: ensureModelOverridesForIds(
						{
							...thread.settings,
							systemPrompt: nextSystemPrompt,
							providerId: nextProviderId,
							compareModelIds: nextCompareModelIds,
							compareMode: nextCompareModelIds.length > 0,
							modelOverridesById: nextOverrides,
						},
						[nextModelId, ...nextCompareModelIds],
					),
				},
				updatedAt: changed ? nowIso() : thread.updatedAt,
			};

			if (notices.length > 0) {
				const noticeKey = notices.join("||");
				const hasNotice = nextThread.messages.some(
					(message) =>
						(message.meta as { chat_state_notice_key?: string } | null)
							?.chat_state_notice_key === noticeKey,
				);
				if (!hasNotice) {
					changed = true;
					nextThread.messages = [
						...nextThread.messages,
						{
							id: generateId(),
							role: "assistant",
							content: [
								"Updated this chat to match current model availability:",
								...notices.map((notice) => `- ${notice}`),
							].join("\n"),
							createdAt: nowIso(),
							modelId: nextThread.modelId,
							meta: {
								chat_state_notice_key: noticeKey,
								chat_state_notice_type: "availability_migration",
							},
						},
					];
					nextThread.updatedAt = nowIso();
				}
			}

			return { thread: nextThread, changed };
		},
		[
			isProviderSupportedForModel,
			resolveReplacementModelId,
		],
	);
	useEffect(() => {
		if (!threads.length || !selectableModels.length) return;
		let cancelled = false;
		(async () => {
			// Chats on a model this workspace's rules hide stay as saved: moving them would lose their settings for good.
			const hidden = hiddenModelIdSet(modelAccess);
			const normalizedThreads = threads.map((thread) =>
				threadUsesHiddenModel(modelAccess, thread, hidden)
					? { thread, changed: false }
					: normalizeThreadForAvailableModels(thread),
			);
			const changedThreads = normalizedThreads
				.filter((result) => result.changed)
				.map((result) => result.thread);
			if (!changedThreads.length) return;
			await Promise.all(
				changedThreads.map((thread) => upsertChat(thread, "text")),
			);
			if (cancelled) return;
			setThreads(normalizedThreads.map((result) => result.thread));
		})();
		return () => {
			cancelled = true;
		};
	}, [modelAccess, normalizeThreadForAvailableModels, selectableModels.length, threads, setThreads]);
}
