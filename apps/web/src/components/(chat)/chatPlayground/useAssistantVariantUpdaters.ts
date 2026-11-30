// Hook with the two thread updaters that add or rewrite an assistant reply variant.
import { useCallback } from "react";
import {
	ensureVariants,
	formatOrgLabel,
	getOrgId,
} from "@/components/(chat)/playground/chat-playground-core";
import type { ChatMessage, ChatThread } from "@/lib/indexeddb/chats";
import type { ChatModelCatalog } from "./chatPlaygroundTypes";

export type ApplyChatMessageUpdate = (
	thread: ChatThread,
	messageId: string,
	updater: (message: ChatMessage) => ChatMessage,
) => ChatThread;

export function useAssistantVariantUpdaters({
	applyMessageUpdate,
	catalog,
}: {
	applyMessageUpdate: ApplyChatMessageUpdate;
	catalog: ChatModelCatalog;
}) {
	const { orgNameById, providerNameById, serviceTierLabelsByProviderId } = catalog;
	const appendAssistantVariant = useCallback(
		(
			thread: ChatThread,
			messageId: string,
			variant: {
				id: string;
				content: string;
				createdAt: string;
				usage?: Record<string, unknown> | null;
				meta?: Record<string, unknown> | null;
			},
		) => {
			let variantIndex = 0;
			const nextThread = applyMessageUpdate(
				thread,
				messageId,
				(message) => {
					const variants = [...ensureVariants(message), variant];
					variantIndex = variants.length - 1;
					const orgId = getOrgId(message.modelId ?? thread.modelId);
					return {
						...message,
						modelId: message.modelId ?? thread.modelId,
						providerId:
							message.providerId ?? thread.settings.providerId,
						providerName:
							message.providerName ??
							orgNameById[orgId] ??
							formatOrgLabel(orgId),
						content: variant.content,
						variants,
						activeVariantIndex: variantIndex,
						usage: variant.usage ?? null,
						meta: variant.meta ?? null,
					};
				},
			);
			return { nextThread, variantIndex };
		},
		[applyMessageUpdate, orgNameById],
	);

	const updateAssistantVariant = useCallback(
		(
			thread: ChatThread,
			messageId: string,
			variantIndex: number,
			content: string,
			usage?: Record<string, unknown> | null,
			meta?: Record<string, unknown> | null,
			providerId?: string | null,
		) => {
			return applyMessageUpdate(thread, messageId, (message) => {
				const variants = ensureVariants(message).map(
					(variant, index) => {
						if (index !== variantIndex) {
							return variant;
						}
						const nextMeta = meta
							? { ...(variant.meta ?? {}), ...meta }
							: (variant.meta ?? null);
						return {
							...variant,
							content,
							usage: usage ?? variant.usage ?? null,
							meta: nextMeta,
						};
					},
				);
				const activeIndex = variantIndex;
				const activeVariant = variants[activeIndex];
				const orgId = getOrgId(message.modelId ?? thread.modelId);
				const resolvedProviderId =
					providerId && providerId !== "auto"
						? providerId
						: message.providerId ?? thread.settings.providerId;
				return {
					...message,
					modelId: message.modelId ?? thread.modelId,
					providerId: resolvedProviderId,
					providerName:
						(resolvedProviderId
							? providerNameById.get(resolvedProviderId)
							: null) ??
						message.providerName ??
						orgNameById[orgId] ??
						formatOrgLabel(orgId),
					// Names belong to the provider that served this reply. Never keep an
					// earlier provider's names after a retry on another provider.
					providerServiceTierLabels:
						(resolvedProviderId ? serviceTierLabelsByProviderId.get(resolvedProviderId) : null) ??
						(!resolvedProviderId || resolvedProviderId === message.providerId
							? (message.providerServiceTierLabels ?? null)
							: null),
					content: activeVariant?.content ?? message.content,
					variants,
					activeVariantIndex: activeIndex,
					usage: activeVariant?.usage ?? message.usage ?? null,
					meta: activeVariant?.meta ?? message.meta ?? null,
				};
			});
		},
		[applyMessageUpdate, orgNameById, providerNameById, serviceTierLabelsByProviderId],
	);

	return { appendAssistantVariant, updateAssistantVariant };
}

export type AssistantVariantUpdaters = ReturnType<typeof useAssistantVariantUpdaters>;
