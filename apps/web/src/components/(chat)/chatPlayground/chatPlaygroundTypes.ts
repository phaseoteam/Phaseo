// Shared types for the Chat playground hooks.
import type { Dispatch, SetStateAction } from "react";
import type { useTranslations } from "@/i18n/react";
import type { useChatModelCatalog } from "@/components/(chat)/playground/use-chat-model-catalog";

export type SetState<T> = Dispatch<SetStateAction<T>>;

export type ChatTranslator = ReturnType<typeof useTranslations<"Product.chat">>;

export type ChatModelCatalog = ReturnType<typeof useChatModelCatalog>;
