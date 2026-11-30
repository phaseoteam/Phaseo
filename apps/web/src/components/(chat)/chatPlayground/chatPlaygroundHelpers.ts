// Pure helpers for the Chat playground: shortcut overlay checks, model picker focus, retry payloads and tag sorting.
import type { ChatSendPayload } from "@/components/(chat)/ChatConversation";
import { normalizeServerTools } from "@/components/(chat)/playground/chat-playground-core";
import type {
	ChatMessage,
	ChatServerToolConfigs,
	ChatServerToolType,
	ChatTag,
} from "@/lib/indexeddb/chats";
import { isPlainRecord } from "./chatServerToolResults";

const CHAT_SHORTCUT_OVERLAY_SELECTOR = [
	'[data-state="open"][role="dialog"]',
	'[data-state="open"][role="menu"]',
	'[data-state="open"][role="listbox"]',
	'[data-state="open"][data-radix-popper-content-wrapper]',
	'[data-slot="dialog-content"]',
].join(", ");

export const isChatShortcutOverlayOpen = () => {
	if (typeof document === "undefined") return false;
	return Boolean(document.querySelector(CHAT_SHORTCUT_OVERLAY_SELECTOR));
};

export const focusChatModelPickerSearch = () => {
	if (typeof window === "undefined") return;
	const focusSearch = () => {
		document
			.querySelector<HTMLInputElement>(
				"[data-chat-model-selector-search='true']",
			)
			?.focus({ preventScroll: true });
	};
	focusSearch();
	for (const delay of [0, 25, 75, 150, 250, 400]) {
		window.setTimeout(focusSearch, delay);
	}
};

export const normalizeStoredBaseUrl = (value: string | null) =>
	(value ?? "").trim().replace(/\/+$/, "");

const getRequestContext = (
	message: ChatMessage | undefined,
): Record<string, unknown> | null => {
	const meta = isPlainRecord(message?.meta) ? message.meta : null;
	return isPlainRecord(meta?.request_context)
		? meta.request_context
		: null;
};

export const buildRetrySendPayload = (
	contextMessages: ChatMessage[],
): ChatSendPayload | undefined => {
	const userMessage = [...contextMessages]
		.reverse()
		.find((message) => message.role === "user");
	const context = getRequestContext(userMessage);
	if (!context) return undefined;
	const serverTools = Array.isArray(context.server_tools)
		? normalizeServerTools(context.server_tools as ChatServerToolType[])
		: undefined;
	const serverToolConfigs = isPlainRecord(context.server_tool_configs)
		? (context.server_tool_configs as ChatServerToolConfigs)
		: undefined;
	const hasServerToolContext =
		serverTools !== undefined || serverToolConfigs !== undefined;
	const apiServerToolsEnabled =
		typeof context.api_server_tools_enabled === "boolean"
			? context.api_server_tools_enabled
			: hasServerToolContext
				? true
				: undefined;
	const webSearchEnabled =
		typeof context.web_search_enabled === "boolean"
			? context.web_search_enabled
			: undefined;
	if (
		serverTools === undefined &&
		serverToolConfigs === undefined &&
		apiServerToolsEnabled === undefined &&
		webSearchEnabled === undefined
	) {
		return undefined;
	}
	return {
		content: userMessage?.content ?? "",
		attachments: [],
		webSearchEnabled: webSearchEnabled ?? false,
		apiServerToolsEnabled: apiServerToolsEnabled ?? false,
		serverTools: serverTools ?? [],
		serverToolConfigs: serverToolConfigs ?? {},
	};
};

export function compareChatTags(a: ChatTag, b: ChatTag) {
	return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}
