import { FAKE_PROVIDER_ID } from "./playground/provider-options";
import {
	Fragment,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type RefObject,
} from "react";
import Link from "@/components/link";
import { useTranslations } from "@/i18n/react";
import {
	MessageScroller,
	useMessageScroller,
} from "@shadcn/react/message-scroller";
import { useVirtualizer } from "@tanstack/react-virtual";
import { formatLatency, formatUsdCost } from "@phaseo/app-kit/format";
import { ChatAnswerContent, ChatAnswerMarkdown } from "./openui/ChatAnswerContent";
import { OPENUI_FORMAT } from "./openui/openuiHelpers";
import { Logo } from "@/components/Logo";
import {
	Reasoning,
	ReasoningContent,
	ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import { Button } from "@/components/ui/button";
import {
	ChatRequestErrorNotice,
	type ChatRequestErrorDetails,
} from "@/components/(chat)/ChatRequestErrorNotice";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	AssistantMessageFooter,
	UserMessageFooter,
} from "@/components/(chat)/ChatMessageFooters";
import { Textarea } from "@/components/ui/textarea";
import {
	MediaPlayer,
	MediaPlayerAudio,
	MediaPlayerControls,
	MediaPlayerControlsOverlay,
	MediaPlayerDownload,
	MediaPlayerError,
	MediaPlayerFullscreen,
	MediaPlayerLoading,
	MediaPlayerPiP,
	MediaPlayerPlay,
	MediaPlayerSeek,
	MediaPlayerSeekBackward,
	MediaPlayerSeekForward,
	MediaPlayerSettings,
	MediaPlayerTime,
	MediaPlayerVideo,
	MediaPlayerVolume,
	MediaPlayerVolumeIndicator,
} from "@/components/ui/media-player";
import {
	Message,
	MessageContent,
	MessageHeader,
} from "@/components/ui/message";
import {
	Marker,
	MarkerContent,
	MarkerIcon,
} from "@/components/ui/marker";
import { ThinkingOrb } from "thinking-orbs";
import { cn } from "@/lib/utils";
import type { ChatThread } from "@/lib/indexeddb/chats";
import type {
	ChatResponseLayout,
} from "@/components/(chat)/playground/chat-playground-core";
import {
	Save,
	X,
} from "lucide-react";
import {
	ChatMessageMarkers,
	ChatToolCallMarkers,
	getComparableModelSet,
	getRequestContextMarker,
	type ChatMessageMarker,
} from "@/components/(chat)/ChatMessageMarkers";
import type { ChatMessageNavigationHandler } from "@/components/(chat)/ChatMessageNavigationRail";
import {
	formatChatTimeSeparator,
	formatModelChangeMarker,
	shouldShowChatTimeSeparator,
} from "@/components/(chat)/chatMessageMarkerHelpers";
import type {
	ChatToolCall,
	ChatTraceEvent,
} from "@/components/(chat)/chatPayload";
import { ChatMessagesEmptyState } from "@/components/(chat)/ChatMessagesEmptyState";
import { ChatVirtualMessageList } from "@/components/(chat)/ChatVirtualMessageList";
import { ChatSelectionToolbar } from "@/components/(chat)/ChatSelectionToolbar";
import { markChatUserMessageRendered } from "@/components/(chat)/playground/chat-performance";
import { getChatMessageRequestId } from "@/components/(chat)/chatMessageMetadata";
import { getProviderServiceTierLabel } from "@/components/(data)/model/pricing/providerServiceTierLabel";
import {
	buildModelLink,
	ensureVariants,
	extractGeneratedAudioUrl,
	extractGeneratedImageUrls,
	isGeneratedDataImage,
	sanitizeGeneratedImageSrc,
	extractGeneratedVideoUrl,
	formatModelLabel,
	getInlineAttachmentPreviewsFromMeta,
	getOrgId,
	inferAudioMimeType,
	isInternalModelId,
	mayContainGeneratedMedia,
	sanitizeHttpMediaUrl,
	stripMarkdownLink,
} from "./chatConversationHelpers";

const ATTACHMENT_PLACEHOLDER_PATTERN = /^\[(Attachment|Attachments)\]/i;
const VIRTUALIZE_AFTER_MESSAGES = 80;
const VIRTUAL_MESSAGE_OVERSCAN = 16;
const ESTIMATED_MESSAGE_HEIGHT = 220;
const EMPTY_MESSAGES: ChatThread["messages"] = [];

const KNOWN_PROVIDER_LABELS: Record<string, string> = {
	azure: "Azure",
	openai: "OpenAI",
};

function formatProviderIdLabel(providerId: string | null | undefined) {
	const normalized = String(providerId ?? "").trim();
	if (!normalized) return null;
	const known = KNOWN_PROVIDER_LABELS[normalized.toLowerCase()];
	if (known) return known;
	return normalized
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function ModelChangeMarkerIcon({
	modelIds,
	modelOrgIdById,
	orgNameById,
}: {
	modelIds: string[];
	modelOrgIdById: Record<string, string>;
	orgNameById: Record<string, string>;
}) {
	const labIds = Array.from(
		new Set(
			modelIds.map((modelId) => {
				const mappedOrgId = modelOrgIdById[modelId]?.trim();
				return (
					mappedOrgId ||
					(isInternalModelId(modelId) ? getOrgId(modelId) : "phaseo")
				);
			}),
		),
	);
	const visibleLabIds = labIds.slice(0, 3);
	const remainingLabCount = labIds.length - visibleLabIds.length;

	return (
		<span className="flex items-center -space-x-1" aria-hidden="true">
			{visibleLabIds.map((labId) => (
				<span
					key={labId}
					className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-background ring-1 ring-background"
				>
					<Logo
						id={labId}
						alt={orgNameById[labId] ?? labId}
						width={14}
						height={14}
						className="size-3.5 rounded-none object-contain"
					/>
				</span>
			))}
			{remainingLabCount > 0 ? (
				<span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] font-semibold text-muted-foreground ring-1 ring-background">
					+{remainingLabCount}
				</span>
			) : null}
		</span>
	);
}

function GeneratingResponseIndicator() {
	const t = useTranslations("Product.chat.messageContent");

	return (
		<Marker role="status" aria-live="polite" className="min-h-7">
			<MarkerIcon>
				<ThinkingOrb
					state="composing"
					size={20}
					aria-label={t("generatingResponse")}
				/>
			</MarkerIcon>
			<MarkerContent className="shimmer">{t("generatingResponse")}</MarkerContent>
		</Marker>
	);
}

function formatGenerationDuration(value: unknown): string | null {
	if (typeof value !== "number" || value < 0) return null;
	return formatLatency(value);
}

function formatMessageSentAt(value: string): string | null {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	const now = new Date();
	const isSameDay =
		date.getFullYear() === now.getFullYear() &&
		date.getMonth() === now.getMonth() &&
		date.getDate() === now.getDate();
	const time = new Intl.DateTimeFormat("en-GB", {
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(date);
	if (isSameDay) return time;
	const startOfToday = new Date(
		now.getFullYear(),
		now.getMonth(),
		now.getDate(),
	).getTime();
	const startOfMessageDay = new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate(),
	).getTime();
	const daysAgo = Math.round(
		(startOfToday - startOfMessageDay) / 86_400_000,
	);
	if (daysAgo > 0 && daysAgo < 7) {
		const dayName = new Intl.DateTimeFormat("en-GB", {
			weekday: "long",
		}).format(date);
		return `${dayName} ${time}`;
	}
	const dateLabel = new Intl.DateTimeFormat("en-GB", {
		day: "numeric",
		month: "short",
		...(date.getFullYear() === now.getFullYear()
			? {}
			: { year: "numeric" as const }),
	}).format(date);
	return `${dateLabel}, ${time}`;
}

function getChatMessageTimestamp(message: ChatThread["messages"][number]) {
	if (message.role !== "assistant") return message.createdAt;
	const variants = ensureVariants(message);
	const activeVariant =
		variants[message.activeVariantIndex ?? 0] ?? variants[0];
	return activeVariant?.createdAt ?? message.createdAt;
}

const getReadableTextColor = (backgroundColor: string) => {
	const hex = backgroundColor.trim().replace(/^#/, "");
	const normalized =
		hex.length === 3
			? hex
					.split("")
					.map((char) => `${char}${char}`)
					.join("")
			: hex;
	if (!/^[0-9a-f]{6}$/i.test(normalized)) return undefined;
	const red = Number.parseInt(normalized.slice(0, 2), 16);
	const green = Number.parseInt(normalized.slice(2, 4), 16);
	const blue = Number.parseInt(normalized.slice(4, 6), 16);
	const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
	return luminance > 0.58 ? "#111111" : "#ffffff";
};

const getToolCallsFromMeta = (
	meta: Record<string, unknown> | null,
): ChatToolCall[] => {
	const value = meta?.tool_calls;
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is ChatToolCall => {
		if (!item || typeof item !== "object") return false;
		const toolCall = item as Partial<ChatToolCall>;
		return (
			typeof toolCall.id === "string" &&
			typeof toolCall.name === "string" &&
			typeof toolCall.type === "string"
		);
	});
};

const getTraceEventsFromMeta = (
	meta: Record<string, unknown> | null,
): ChatTraceEvent[] => {
	const value = meta?.trace_events;
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is ChatTraceEvent => {
			if (!item || typeof item !== "object") return false;
			const event = item as Partial<ChatTraceEvent>;
			if (
				typeof event.id !== "string" ||
				typeof event.type !== "string" ||
				typeof event.sequence !== "number"
			) {
				return false;
			}
			if (
				event.type === "reasoning" ||
				event.type === "response"
			) {
				return typeof event.text === "string";
			}
			return (
				event.type === "tool_call" &&
				typeof event.toolCallId === "string"
			);
		})
		.sort((a, b) => a.sequence - b.sequence);
};

type ChatConversationMessagesProps = {
	onOpenUIStateChange?: (messageId: string, variantId: string, state: Record<string, unknown>) => void;
	onOpenUISubmit?: (prompt: string) => boolean | Promise<boolean>;
	interactiveActionsDisabled?: boolean;
	activeThread: ChatThread | null;
	isSending: boolean;
	lastMessageId: string | null;
	editingId: string | null;
	editingValue: string;
	metadataOpenId: string | null;
	onMetadataOpenIdChange: (id: string | null) => void;
	onEditingIdChange: (id: string | null) => void;
	onEditingValueChange: (value: string) => void;
	orgNameById: Record<string, string>;
	modelDisplayNameById: Record<string, string>;
	modelOrgIdById: Record<string, string>;
	modelLinkById: Record<string, string>;
	accentColor: string;
	onEditMessage: (messageId: string, content: string) => void;
	onRetryAssistant: (messageId: string) => void;
	onBranchAssistant: (messageId: string) => void;
	onSelectVariant: (messageId: string, variantIndex: number) => void;
	onCopy: (text: string) => boolean | Promise<boolean>;
	requestError?: ChatRequestErrorDetails | null;
	scrollViewportRef: RefObject<HTMLDivElement | null>;
	onNavigationHandlerChange?: (
		handler: ChatMessageNavigationHandler | null,
	) => void;
	responseLayout?: ChatResponseLayout;
	modelOrderIds?: string[];
	onSelectPrompt: (prompt: string) => void;
	temporaryMode?: boolean;
	onSelectionAction: (prompt: string) => void;
	onOpenModelPicker: () => void;
};

export function ChatConversationMessages({
	onOpenUIStateChange,
	onOpenUISubmit,
	interactiveActionsDisabled = true,
	activeThread,
	isSending,
	lastMessageId,
	editingId,
	editingValue,
	metadataOpenId,
	onMetadataOpenIdChange,
	onEditingIdChange,
	onEditingValueChange,
	orgNameById,
	modelDisplayNameById,
	modelOrgIdById,
	modelLinkById,
	accentColor,
	onEditMessage,
	onRetryAssistant,
	onBranchAssistant,
	onSelectVariant,
	onCopy,
	requestError = null,
	scrollViewportRef,
	onNavigationHandlerChange,
	responseLayout = "sequential",
	modelOrderIds = [],
	onSelectPrompt,
	temporaryMode = false,
	onSelectionAction,
	onOpenModelPicker,
}: ChatConversationMessagesProps) {
	const tMessage = useTranslations("Product.chat.messageContent");
	const tSettings = useTranslations("SettingsUI");
	const { scrollToMessage } = useMessageScroller();
	const [copiedMessageKey, setCopiedMessageKey] = useState<string | null>(null);
	const copiedResetTimeoutRef = useRef<number | null>(null);

	useEffect(() => {
		return () => {
			if (copiedResetTimeoutRef.current !== null) {
				window.clearTimeout(copiedResetTimeoutRef.current);
			}
		};
	}, []);

	const markCopied = useCallback((key: string) => {
		setCopiedMessageKey(key);
		if (copiedResetTimeoutRef.current !== null) {
			window.clearTimeout(copiedResetTimeoutRef.current);
		}
		copiedResetTimeoutRef.current = window.setTimeout(() => {
			setCopiedMessageKey((current) => (current === key ? null : current));
			copiedResetTimeoutRef.current = null;
		}, 1500);
	}, []);

	const handleCopyForMessage = useCallback(
		async (key: string, text: string) => {
			const copied = await onCopy(text);
			if (copied) {
				markCopied(key);
			}
		},
		[markCopied, onCopy],
	);

	const metadataMessage = useMemo(() => {
		if (!metadataOpenId || !activeThread) return null;
		return (
			activeThread.messages.find(
				(message) => message.id === metadataOpenId,
			) ?? null
		);
	}, [activeThread, metadataOpenId]);

	const metadataVariant = useMemo(() => {
		if (!metadataMessage) return null;
		const variants = ensureVariants(metadataMessage);
		const index = metadataMessage.activeVariantIndex ?? 0;
		return variants[index] ?? variants[0] ?? null;
	}, [metadataMessage]);

	const usage = metadataVariant?.usage ?? metadataMessage?.usage ?? null;
	const meta = metadataVariant?.meta ?? metadataMessage?.meta ?? null;
	const metadataRequestId = getChatMessageRequestId(meta);
	const outputTokens =
		(usage as any)?.output_tokens ??
		(usage as any)?.output_text_tokens ??
		(usage as any)?.outputTokens ??
		(usage as any)?.completion_tokens ??
		(usage as any)?.completionTokens ??
		null;
	const pricing = (usage as any)?.pricing_breakdown ?? null;
	const costUsdStr =
		(typeof pricing?.total_usd_str === "string"
			? pricing.total_usd_str
			: null) ??
		(typeof pricing?.total_usd === "number"
			? pricing.total_usd
			: null) ??
		(typeof pricing?.total_nanos === "number"
			? (pricing.total_nanos / 1e9).toFixed(7)
			: null);
	const costDisplay =
		costUsdStr ??
		(typeof (meta as any)?.total_cost_usd === "string" ||
		typeof (meta as any)?.total_cost_usd === "number"
			? (meta as any).total_cost_usd
			: null);
	const costLabel = formatUsdCost(costDisplay);
	const latencyMs =
		(meta as any)?.latency_ms ??
		(meta as any)?.latencyMs ??
		null;
	const generationMs =
		(meta as any)?.generation_ms ??
		(meta as any)?.generationMs ??
		null;
	const endToEndMs =
		(meta as any)?.end_to_end_ms ??
		(meta as any)?.endToEndMs ??
		(meta as any)?.total_ms ??
		(meta as any)?.totalMs ??
		null;
	const throughput =
		(meta as any)?.throughput_tps ??
		(meta as any)?.throughput_tokens_per_second ??
		(meta as any)?.throughputTokensPerSecond ??
		null;
	const outputSpeed =
		(meta as any)?.output_speed_tps ??
		(meta as any)?.outputSpeedTps ??
		null;
	const metadataServiceTier =
		(typeof (meta as any)?.service_tier === "string"
			? (meta as any).service_tier.trim()
			: null) ??
		(typeof (meta as any)?.serviceTier === "string"
			? (meta as any).serviceTier.trim()
			: null) ??
		(typeof (usage as any)?.service_tier === "string"
			? (usage as any).service_tier.trim()
			: null) ??
		(typeof (usage as any)?.serviceTier === "string"
			? (usage as any).serviceTier.trim()
			: null);
	const endToEndDisplay = formatGenerationDuration(endToEndMs);
	const throughputTps = typeof throughput === "number" ? throughput : null;
	const outputSpeedTps =
		typeof outputSpeed === "number" ? outputSpeed : null;
	const metadataProviderId =
		typeof (meta as any)?.provider === "string" &&
		(meta as any).provider.trim().length > 0
			? (meta as any).provider.trim()
			: typeof (meta as any)?.routing?.selected_provider === "string" &&
					(meta as any).routing.selected_provider.trim().length > 0
				? (meta as any).routing.selected_provider.trim()
				: metadataMessage?.providerId?.trim() || null;
	const messageProviderLabel =
		metadataMessage?.providerName?.trim() || null;
	const metadataProviderLabel =
		formatProviderIdLabel(metadataProviderId) ?? messageProviderLabel;
	// The reply came from one provider, so it can use that provider's own tier name.
	const metadataServiceTierLabel =
		metadataMessage?.providerId && metadataMessage.providerId === metadataProviderId
			? getProviderServiceTierLabel(metadataMessage.providerServiceTierLabels, metadataServiceTier)
			: null;
	const messages = activeThread?.messages ?? EMPTY_MESSAGES;
	const effectiveResponseLayout: ChatResponseLayout =
		responseLayout === "side-by-side" && modelOrderIds.length < 2
			? "sequential"
			: responseLayout;
	useEffect(() => {
		const latestUserMessage = messages
			.slice()
			.reverse()
			.find((message) => message.role === "user");
		if (latestUserMessage) {
			markChatUserMessageRendered(latestUserMessage.id);
		}
	}, [messages]);

	const shouldVirtualizeMessages =
		effectiveResponseLayout === "sequential" &&
		messages.length > VIRTUALIZE_AFTER_MESSAGES;
	// TanStack Virtual exposes imperative measurement APIs; keep them local to this list.
	// eslint-disable-next-line react-hooks/incompatible-library
	const messageVirtualizer = useVirtualizer({
		count: messages.length,
		enabled: shouldVirtualizeMessages,
		estimateSize: () => ESTIMATED_MESSAGE_HEIGHT,
		getItemKey: (index) => messages[index]?.id ?? index,
		getScrollElement: () => scrollViewportRef.current,
		overscan: VIRTUAL_MESSAGE_OVERSCAN,
	});
	const virtualItems = messageVirtualizer.getVirtualItems();
	const navigateToMessage = useCallback<ChatMessageNavigationHandler>(
		(messageId, options) => {
			const messageIndex = messages.findIndex(
				(message) => message.id === messageId,
			);
			if (messageIndex < 0) return false;

			if (shouldVirtualizeMessages) {
				const targetOffset = messageVirtualizer.getOffsetForIndex(
					messageIndex,
					"start",
				)?.[0];
				if (targetOffset !== undefined) {
					messageVirtualizer.scrollToOffset(
						Math.max(0, targetOffset - (options?.scrollMargin ?? 0)),
						{ behavior: options?.behavior },
					);
					return true;
				}

				messageVirtualizer.scrollToIndex(messageIndex, {
					align: "start",
					behavior: options?.behavior,
				});
				return true;
			}

			return scrollToMessage(messageId, options);
		},
		[messages, messageVirtualizer, scrollToMessage, shouldVirtualizeMessages],
	);
	useEffect(() => {
		onNavigationHandlerChange?.(navigateToMessage);
		return () => onNavigationHandlerChange?.(null);
	}, [navigateToMessage, onNavigationHandlerChange]);
	const measureVirtualMessage = useCallback(
		(node: HTMLDivElement | null) => {
			if (!node) return;
			messageVirtualizer.measureElement(node);
		},
		[messageVirtualizer],
	);
	const messagesContent = useMemo(() => {
		if (!activeThread || !messages.length) {
			return (
				<ChatMessagesEmptyState
					onSelectPrompt={onSelectPrompt}
					temporaryMode={temporaryMode}
				/>
			);
		}

		const userModelChangeMarkerIds = new Set<string>();
		let previousUserRequestContext: ReturnType<
			typeof getRequestContextMarker
		> = null;
		for (const candidate of messages) {
			if (candidate.role !== "user") continue;
			const currentUserRequestContext = getRequestContextMarker(
				candidate.meta,
			);
			if (
				currentUserRequestContext &&
				previousUserRequestContext &&
				getComparableModelSet(currentUserRequestContext) &&
				getComparableModelSet(currentUserRequestContext) !==
					getComparableModelSet(previousUserRequestContext)
			) {
				userModelChangeMarkerIds.add(candidate.id);
			}
			previousUserRequestContext = currentUserRequestContext;
		}

		const renderMessage = (
			message: ChatThread["messages"][number],
			messageIndex: number,
			options: {
				inSideBySideGroup?: boolean;
				wrapInScroller?: boolean;
				hideMarkers?: boolean;
			} = {},
		) => {
			const isUser = message.role === "user";
			const inSideBySideGroup = Boolean(options.inSideBySideGroup && !isUser);
			const wrapInScroller = options.wrapInScroller ?? true;
			const userCopyKey = `user:${message.id}`;
			const assistantCopyKey = `assistant:${message.id}`;
			const userCopied = copiedMessageKey === userCopyKey;
			const assistantCopied = copiedMessageKey === assistantCopyKey;
			const isPendingAssistant =
				!isUser && isSending && lastMessageId === message.id;
			const variants = ensureVariants(message);
			const activeVariantIndex = message.activeVariantIndex ?? 0;
			const activeVariant = variants[activeVariantIndex] ?? variants[0];
			const content = activeVariant?.content ?? message.content;
			const activeMeta =
				(activeVariant?.meta as Record<string, unknown> | null) ??
				(message.meta as Record<string, unknown> | null) ??
				null;
			const toolCalls = isUser ? [] : getToolCallsFromMeta(activeMeta);
			let currentUserMessageIndex = -1;
			for (let index = 0; index <= messageIndex; index += 1) {
				if (messages[index]?.role === "user") {
					currentUserMessageIndex = index;
				}
			}
			const currentUserMessage =
				currentUserMessageIndex >= 0
					? messages[currentUserMessageIndex]
					: null;
			const currentUserRequestContext = currentUserMessage
				? getRequestContextMarker(currentUserMessage.meta)
				: null;
			const requestContext = isUser ? currentUserRequestContext : null;
			const requestContextMarkers: ChatMessageMarker[] = [];
			const hasUserModelChangeMarker = Boolean(
				currentUserMessage &&
				userModelChangeMarkerIds.has(currentUserMessage.id),
			);
			if (requestContext && hasUserModelChangeMarker) {
				const currentModelSet = getComparableModelSet(requestContext);
				if (currentModelSet) {
					const modelIds = Array.from(
						new Set(
							[requestContext.modelId, ...requestContext.compareModelIds].filter(
								(value): value is string => Boolean(value),
							),
						),
					);
					const labels = modelIds.map(
						(modelId) =>
							modelDisplayNameById[modelId] ?? formatModelLabel(modelId),
					);
					const modelChange = formatModelChangeMarker(labels);
					requestContextMarkers.push({
						id: "model",
						icon: (
							<ModelChangeMarkerIcon
								modelIds={modelIds}
								modelOrgIdById={modelOrgIdById}
								orgNameById={orgNameById}
							/>
						),
						label: modelChange.label,
						title: modelChange.title,
					});
				}
			}
			const timestamp = getChatMessageTimestamp(message);
			const previousTimestamp =
				messageIndex > 0
					? getChatMessageTimestamp(messages[messageIndex - 1])
					: null;
			const timeSeparatorLabel = shouldShowChatTimeSeparator(
				timestamp,
				previousTimestamp,
			)
				? formatChatTimeSeparator(timestamp)
				: null;
			let messageRequestError: ChatRequestErrorDetails | null = null;
			if (!isUser) {
				if (
					activeMeta?.chat_request_error &&
					typeof activeMeta.chat_request_error === "object" &&
					!Array.isArray(activeMeta.chat_request_error)
				) {
					messageRequestError =
						activeMeta.chat_request_error as ChatRequestErrorDetails;
				} else if (
					requestError &&
					lastMessageId === message.id
				) {
					messageRequestError = requestError;
				}
			}
			const showRequestError = Boolean(messageRequestError);
			const checkMedia = !isUser && mayContainGeneratedMedia(content);
			const videoUrl = checkMedia
				? sanitizeHttpMediaUrl(extractGeneratedVideoUrl(content))
				: null;
			const contentWithoutVideoLink = videoUrl
				? stripMarkdownLink(content, videoUrl)
				: content;
			const audioUrl = checkMedia
				? sanitizeHttpMediaUrl(
						extractGeneratedAudioUrl(contentWithoutVideoLink),
					)
				: null;
			const contentWithoutAudioLink = audioUrl
				? stripMarkdownLink(contentWithoutVideoLink, audioUrl)
				: contentWithoutVideoLink;
			const imageUrls = checkMedia
				? [...new Set(
						extractGeneratedImageUrls(contentWithoutAudioLink)
							.map((url) => sanitizeGeneratedImageSrc(url))
							.filter((url): url is string => Boolean(url)),
					)]
				: [];
			const contentWithoutMediaLinks = imageUrls.reduce(
				(content, url) => stripMarkdownLink(content, url),
				contentWithoutAudioLink,
			);
			const reasoningText = isUser
				? null
				: (activeVariant?.meta as any)?.reasoning_text ??
					(activeVariant?.meta as any)?.reasoning ??
					(message.meta as any)?.reasoning_text ??
					(message.meta as any)?.reasoning ??
					null;
			const traceEvents = isUser
				? []
				: getTraceEventsFromMeta(activeMeta);
			const isInteractive = !isUser && activeMeta?.response_format === OPENUI_FORMAT;
			const renderAnswer = (answer: string) => <ChatAnswerContent
				key={`${activeVariant.id}:answer`}
				content={answer}
				interactive={isInteractive}
				isStreaming={isPendingAssistant}
				disabled={interactiveActionsDisabled}
				initialState={activeVariant.openuiState}
				onStateChange={(state) => onOpenUIStateChange?.(message.id, activeVariant.id, state)}
				onSubmit={onOpenUISubmit}
			/>;
			const toolCallsById = new Map(
				toolCalls.map((toolCall) => [toolCall.id, toolCall]),
			);
			const traceToolCallIds = new Set(
				traceEvents
					.filter((event) => event.type === "tool_call")
					.map((event) => event.toolCallId),
			);
			const fallbackToolCalls = traceEvents.length
				? toolCalls.filter(
						(toolCall) => !traceToolCallIds.has(toolCall.id),
					)
				: toolCalls;
			const traceHasReasoning = traceEvents.some(
				(event) => event.type === "reasoning" && event.text.trim(),
			);
			const traceHasResponse = traceEvents.some(
				(event) => event.type === "response" && event.text.trim(),
			);
			const stripAssistantMediaLinks = (value: string) => {
				let next = value;
				if (videoUrl) next = stripMarkdownLink(next, videoUrl);
				if (audioUrl) next = stripMarkdownLink(next, audioUrl);
				for (const url of imageUrls) next = stripMarkdownLink(next, url);
				return next;
			};
			const displayModelId = (message.modelId ?? activeThread.modelId ?? "").trim();
			const overrideModelLabel = displayModelId
				? activeThread.settings.modelOverridesById?.[
						displayModelId
					]?.displayName?.trim()
				: "";
			const mappedModelLabel = displayModelId
				? modelDisplayNameById[displayModelId]?.trim()
				: "";
			const simulated = (activeMeta?.provider ?? message.providerId) === FAKE_PROVIDER_ID;
			const modelLabel =
				overrideModelLabel ||
				mappedModelLabel ||
				(displayModelId ? formatModelLabel(displayModelId) : "Model");
			const previousAssistant = !isUser
				? messages
						.slice(0, messageIndex)
						.reverse()
						.find((item) => item.role === "assistant")
				: null;
			const previousAssistantModelId = previousAssistant
				? (previousAssistant.modelId ?? activeThread.modelId ?? "").trim()
				: "";
			if (
				!isUser &&
				displayModelId &&
				previousAssistantModelId &&
				displayModelId !== previousAssistantModelId &&
				!hasUserModelChangeMarker
			) {
				const modelChange = formatModelChangeMarker([modelLabel]);
				requestContextMarkers.push({
					id: "model",
					icon: (
						<ModelChangeMarkerIcon
							modelIds={[displayModelId]}
							modelOrgIdById={modelOrgIdById}
							orgNameById={orgNameById}
						/>
					),
					label: modelChange.label,
					title: modelChange.title,
				});
			}
			const orgId =
				(displayModelId ? modelOrgIdById[displayModelId] : undefined) ??
				(displayModelId
					? isInternalModelId(displayModelId)
						? getOrgId(displayModelId)
						: "phaseo"
					: "phaseo");
			const orgName = orgNameById[orgId] ?? orgId;
			const modelLink =
				(displayModelId ? modelLinkById[displayModelId] : undefined) ??
				buildModelLink(displayModelId);
			const hasModelLink = Boolean(displayModelId && modelLink !== "#");
			const isEditing = editingId === message.id;
			const userInlineAttachmentPreviews = isUser
				? getInlineAttachmentPreviewsFromMeta(message.meta)
				: [];
			const userImageAttachmentPreviews = userInlineAttachmentPreviews.filter(
				(attachment) => attachment.isImage,
			);
			const userAudioAttachmentPreviews = userInlineAttachmentPreviews.filter(
				(attachment) => attachment.isAudio,
			);
			const userVideoAttachmentPreviews = userInlineAttachmentPreviews.filter(
				(attachment) => attachment.isVideo,
			);
			const hideAttachmentPlaceholderText =
				isUser &&
				userInlineAttachmentPreviews.length > 0 &&
				ATTACHMENT_PLACEHOLDER_PATTERN.test(
					message.content.trim(),
				);
			const hasAccent = Boolean(accentColor);
			const messagePanelStyle =
				isUser && hasAccent && !temporaryMode
					? {
							backgroundColor: accentColor,
							color: getReadableTextColor(accentColor),
						}
					: undefined;
			const sentAtLabel = formatMessageSentAt(
				!isUser && activeVariant?.createdAt
					? activeVariant.createdAt
					: message.createdAt,
			);

			const messageNode = (
						<Message
							align={isUser ? "end" : "start"}
							data-chat-message-id={message.id}
							data-chat-message-role={message.role}
							className={cn(
								"group/message",
								inSideBySideGroup && "h-full",
							)}
						>
							<MessageContent
								className={cn(
									"max-w-[min(100%,42rem)] gap-2",
									isUser ? "items-end" : "items-start",
									inSideBySideGroup &&
										"max-w-none items-stretch h-full",
								)}
							>
								{!isUser && displayModelId && (
									<MessageHeader className="mb-0 flex-col items-start gap-0.5 px-0 text-xs text-muted-foreground">
										{hasModelLink ? (
											<Link
												href={modelLink}
												className="inline-flex items-center gap-2 transition-colors hover:text-foreground"
											>
												<Logo
													id={orgId}
													alt={orgName}
													width={18}
													height={18}
													className="shrink-0 rounded-none"
												/>
												<span className="truncate">
													{modelLabel}{simulated && " · Fake Provider"}
												</span>
											</Link>
										) : (
											<span className="inline-flex items-center gap-2">
												<Logo
													id={orgId}
													alt={orgName}
													width={18}
													height={18}
													className="shrink-0 rounded-none"
												/>
												<span className="truncate">
													{modelLabel}{simulated && " · Fake Provider"}
												</span>
											</span>
										)}
									</MessageHeader>
								)}
								{showRequestError && messageRequestError ? (
									<ChatRequestErrorNotice
										error={messageRequestError}
										threadTitle={activeThread.title}
										className="mb-0 max-w-full"
										onRetry={() => onRetryAssistant(message.id)}
										onChooseModel={onOpenModelPicker}
									/>
								) : (
									<div
										data-slot="message-panel"
										data-chat-assistant-content={isUser ? undefined : "true"}
										className={cn(
											isUser
												? cn(
												"min-w-0 max-w-full rounded-md px-4 py-3 text-sm leading-relaxed shadow-sm",
														inSideBySideGroup
															? "flex h-full min-h-[180px] w-full flex-col"
															: "w-fit",
												temporaryMode
													? "border border-dashed border-foreground/50 bg-background text-foreground shadow-none"
													: hasAccent
														? ""
														: "bg-foreground text-background",
													)
											: cn(
												"min-w-0 w-full max-w-[min(100%,46rem)] px-0 py-1 text-sm leading-relaxed text-foreground",
												inSideBySideGroup &&
															"flex h-full min-h-[180px] flex-col",
													),
										)}
										style={messagePanelStyle}
									>
						{isUser ? (
							isEditing ? (
								<div className="grid gap-3">
									<Textarea
										value={editingValue}
										onChange={(event) =>
											onEditingValueChange(event.target.value)
										}
										rows={3}
										className="min-h-[100px] resize-none"
									/>
									<div className="flex items-center justify-end gap-2">
										<Button
											size="sm"
											variant="ghost"
											onClick={() => {
												onEditingIdChange(null);
												onEditingValueChange("");
											}}
										>
											<X className="mr-1 h-4 w-4" />
											{tSettings("strings.Cancel" as never)}
										</Button>
										<Button
											size="sm"
											onClick={() => {
												onEditMessage(
													message.id,
													editingValue.trim(),
												);
												onEditingIdChange(null);
												onEditingValueChange("");
											}}
										>
											<Save className="mr-1 h-4 w-4" />
											{tSettings("strings.Save" as never)}
										</Button>
									</div>
								</div>
							) : (
								<div className="grid gap-2">
									{hideAttachmentPlaceholderText ? null : (
										<span className="whitespace-pre-wrap">
											{message.content}
										</span>
									)}
									{userImageAttachmentPreviews.length ? (
										<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
											{userImageAttachmentPreviews.map((attachment) => (
												<img
													key={`${message.id}-${attachment.dataUrl}`}
													src={attachment.dataUrl}
													alt={attachment.name}
													className="max-h-[360px] w-auto max-w-full rounded-lg border border-border object-contain"
													loading="lazy"
												/>
											))}
										</div>
									) : null}
									{userAudioAttachmentPreviews.length ? (
										<div className="grid gap-2">
											{userAudioAttachmentPreviews.map((attachment) => (
												<MediaPlayer
													key={`${message.id}-${attachment.dataUrl}`}
													className="w-full"
												>
													<MediaPlayerAudio>
														<source
															src={attachment.dataUrl}
															type={
																attachment.mimeType ||
																"audio/mpeg"
															}
														/>
													</MediaPlayerAudio>
													<MediaPlayerLoading />
													<MediaPlayerError />
													<MediaPlayerVolumeIndicator />
													<MediaPlayerControls>
														<MediaPlayerControlsOverlay />
														<MediaPlayerSeek />
														<div className="flex flex-wrap items-center gap-1">
															<MediaPlayerPlay />
															<MediaPlayerSeekBackward />
															<MediaPlayerSeekForward />
															<MediaPlayerVolume className="mr-1" />
															<MediaPlayerTime className="mr-auto" />
															<MediaPlayerDownload />
															<MediaPlayerSettings />
														</div>
													</MediaPlayerControls>
												</MediaPlayer>
											))}
										</div>
									) : null}
									{userVideoAttachmentPreviews.length ? (
										<div className="grid gap-2">
											{userVideoAttachmentPreviews.map((attachment) => (
												<MediaPlayer
													key={`${message.id}-${attachment.dataUrl}`}
													className="w-full"
												>
													<MediaPlayerVideo>
														<source
															src={attachment.dataUrl}
															type={
																attachment.mimeType ||
																"video/mp4"
															}
														/>
													</MediaPlayerVideo>
													<MediaPlayerLoading />
													<MediaPlayerError />
													<MediaPlayerVolumeIndicator />
													<MediaPlayerControls>
														<MediaPlayerControlsOverlay />
														<MediaPlayerSeek />
														<div className="flex flex-wrap items-center gap-1">
															<MediaPlayerPlay />
															<MediaPlayerSeekBackward />
															<MediaPlayerSeekForward />
															<MediaPlayerVolume className="mr-1" />
															<MediaPlayerTime className="mr-auto" />
															<MediaPlayerPiP />
															<MediaPlayerFullscreen />
															<MediaPlayerDownload />
															<MediaPlayerSettings />
														</div>
													</MediaPlayerControls>
												</MediaPlayer>
											))}
										</div>
									) : null}
								</div>
							)
						) : isSending &&
							(!content || content === "Generating...") &&
							!traceHasReasoning &&
							!reasoningText &&
							toolCalls.length === 0 ? (
							<GeneratingResponseIndicator />
						) : (
							<div className="prose prose-sm max-w-none text-foreground dark:prose-invert prose-ul:pl-5 prose-ol:pl-5 prose-li:my-1">
								{traceEvents.length ? (
									<div className="not-prose grid gap-1.5">
										{traceEvents.map((event) => {
											if (event.type === "reasoning") {
												if (!event.text.trim()) return null;
												return (
													<Reasoning
														key={event.id}
														className="mb-0"
														isStreaming={isPendingAssistant}
														defaultOpen={Boolean(
															isPendingAssistant,
														)}
													>
														<ReasoningTrigger />
														<ReasoningContent className="mt-2">
															{event.text}
														</ReasoningContent>
													</Reasoning>
												);
											}
											if (event.type === "tool_call") {
												const toolCall =
													toolCallsById.get(event.toolCallId);
												if (!toolCall) return null;
												return (
													<ChatToolCallMarkers
														key={event.id}
														compact
														toolCalls={[toolCall]}
														messageId={message.id}
													/>
												);
											}
											if (isInteractive) return null;
											const eventText =
												stripAssistantMediaLinks(event.text);
											if (!eventText.trim()) return null;
											return (
												<div
													key={event.id}
													className="prose prose-sm max-w-none text-foreground dark:prose-invert prose-p:my-0"
												>
											<ChatAnswerMarkdown content={eventText} />
												</div>
											);
										})}
										{fallbackToolCalls.length ? (
											<ChatToolCallMarkers
												compact
												toolCalls={fallbackToolCalls}
												messageId={message.id}
											/>
										) : null}
										{!traceHasReasoning && reasoningText ? (
											<Reasoning
												className="mb-0"
												isStreaming={isPendingAssistant}
												defaultOpen={Boolean(
													isPendingAssistant,
												)}
											>
												<ReasoningTrigger />
												<ReasoningContent className="mt-2">
													{reasoningText}
												</ReasoningContent>
											</Reasoning>
										) : null}
										{(!traceHasResponse || isInteractive) &&
										!showRequestError &&
										contentWithoutMediaLinks ? (
											<div className="prose prose-sm max-w-none text-foreground dark:prose-invert prose-p:my-0">
												{renderAnswer(isInteractive ? content : contentWithoutMediaLinks)}
											</div>
										) : null}
									</div>
								) : (
									<>
										<ChatToolCallMarkers
											toolCalls={toolCalls}
											messageId={message.id}
										/>
										{reasoningText ? (
											<Reasoning
												className="mb-1.5"
												isStreaming={isPendingAssistant}
												defaultOpen={Boolean(
													isPendingAssistant,
												)}
											>
												<ReasoningTrigger />
												<ReasoningContent className="mt-2">
													{reasoningText}
												</ReasoningContent>
											</Reasoning>
										) : null}
										{!showRequestError &&
										contentWithoutMediaLinks ? (
											renderAnswer(isInteractive ? content : contentWithoutMediaLinks)
										) : null}
									</>
								)}
								{!contentWithoutMediaLinks &&
									messageRequestError ? (
									<p className="not-prose text-sm text-muted-foreground">
										{tMessage("requestFailedTryAgain")}
									</p>
								) : null}
								{isPendingAssistant &&
								!contentWithoutMediaLinks &&
								!messageRequestError ? (
									<div className="not-prose">
										<GeneratingResponseIndicator />
									</div>
								) : null}
								{imageUrls.map((url) => (
									<div key={url.slice(0, 96)} className="not-prose mt-3 grid gap-2">
										<img
											src={url}
											alt={tMessage("generatedImage")}
											className="max-h-[420px] w-auto max-w-full rounded-lg border border-border object-contain"
										/>
										{isGeneratedDataImage(url) ? null : (
											<Link
												href={url}
												target="_blank"
												rel="noreferrer"
												className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
											>
												{tMessage("openImage")}
											</Link>
										)}
									</div>
								))}
								{audioUrl ? (
									<div className="not-prose mt-3 grid gap-2">
										<MediaPlayer className="w-full">
											<MediaPlayerAudio>
												<source
													src={audioUrl}
													type={inferAudioMimeType(audioUrl)}
												/>
											</MediaPlayerAudio>
											<MediaPlayerLoading />
											<MediaPlayerError />
											<MediaPlayerVolumeIndicator />
											<MediaPlayerControls>
												<MediaPlayerControlsOverlay />
												<MediaPlayerSeek />
												<div className="flex flex-wrap items-center gap-1">
													<MediaPlayerPlay />
													<MediaPlayerSeekBackward />
													<MediaPlayerSeekForward />
													<MediaPlayerVolume className="mr-1" />
													<MediaPlayerTime className="mr-auto" />
													<MediaPlayerDownload />
													<MediaPlayerSettings />
												</div>
											</MediaPlayerControls>
										</MediaPlayer>
										<Link
											href={audioUrl}
											target="_blank"
											rel="noreferrer"
											className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
										>
											{tMessage("openAudio")}
										</Link>
									</div>
								) : null}
								{videoUrl ? (
									<div className="not-prose mt-3 grid gap-2">
										<MediaPlayer className="w-full">
											<MediaPlayerVideo>
												<source src={videoUrl} type="video/mp4" />
											</MediaPlayerVideo>
											<MediaPlayerLoading />
											<MediaPlayerError />
											<MediaPlayerVolumeIndicator />
											<MediaPlayerControls>
												<MediaPlayerControlsOverlay />
												<MediaPlayerSeek />
												<div className="flex flex-wrap items-center gap-1">
													<MediaPlayerPlay />
													<MediaPlayerSeekBackward />
													<MediaPlayerSeekForward />
													<MediaPlayerVolume className="mr-1" />
													<MediaPlayerTime className="mr-auto" />
													<MediaPlayerPiP />
													<MediaPlayerFullscreen />
													<MediaPlayerDownload />
													<MediaPlayerSettings />
												</div>
											</MediaPlayerControls>
										</MediaPlayer>
										<Link
											href={videoUrl}
											target="_blank"
											rel="noreferrer"
											className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
										>
											{tMessage("openVideo")}
										</Link>
									</div>
								) : null}
							</div>
						)}
									</div>
								)}
								{isUser ? (
									<UserMessageFooter
										copied={userCopied}
										sentAtLabel={sentAtLabel}
										onCopy={() => {
											void handleCopyForMessage(
												userCopyKey,
												message.content,
											);
										}}
										onEdit={() => {
											onEditingIdChange(message.id);
											onEditingValueChange(message.content);
										}}
									/>
								) : (
									<AssistantMessageFooter
										activeVariantIndex={activeVariantIndex}
										assistantCopied={assistantCopied}
										costLabel={costLabel}
										endToEndDisplay={endToEndDisplay}
										endToEndMs={
											typeof endToEndMs === "number"
												? endToEndMs
												: null
										}
										generationMs={
											typeof generationMs === "number"
												? generationMs
												: null
										}
										isPendingAssistant={isPendingAssistant}
										latencyMs={
											typeof latencyMs === "number"
												? latencyMs
												: null
										}
										metadataOpen={metadataOpenId === message.id}
										metadataProviderId={metadataProviderId}
										metadataProviderLabel={metadataProviderLabel}
										metadataRequestId={metadataRequestId}
										metadataServiceTier={metadataServiceTier}
										metadataServiceTierLabel={metadataServiceTierLabel}
										sentAtLabel={sentAtLabel}
										onBranch={() => onBranchAssistant(message.id)}
										onCopy={() => {
											void handleCopyForMessage(
												assistantCopyKey,
												content,
											);
										}}
										onMetadataOpenChange={(open) =>
											onMetadataOpenIdChange(
												open ? message.id : null,
											)
										}
										onRetry={() => onRetryAssistant(message.id)}
										onSelectVariant={(variantIndex) =>
											onSelectVariant(message.id, variantIndex)
										}
										outputSpeedTps={outputSpeedTps}
										throughputTps={throughputTps}
										outputTokens={outputTokens}
										variantCount={variants.length}
									/>
								)}
							</MessageContent>
						</Message>
			);

			if (!wrapInScroller) {
				return messageNode;
			}

			return (
				<Fragment key={message.id}>
					{options.hideMarkers ? null : (
						<ChatMessageMarkers
							markers={requestContextMarkers}
							messageId={message.id}
							separatorLabel={timeSeparatorLabel}
						/>
					)}
					<MessageScroller.Item
						messageId={message.id}
						scrollAnchor={isUser}
					>
						{messageNode}
					</MessageScroller.Item>
				</Fragment>
			);
		};

		if (shouldVirtualizeMessages) {
			return (
				<ChatVirtualMessageList
					estimatedMessageHeight={ESTIMATED_MESSAGE_HEIGHT}
					measureVirtualMessage={measureVirtualMessage}
					messages={messages}
					renderMessage={renderMessage}
					totalSize={messageVirtualizer.getTotalSize()}
					virtualItems={virtualItems}
				/>
			);
		}

		if (effectiveResponseLayout === "side-by-side") {
			type SideBySideItem = {
				message: ChatThread["messages"][number];
				messageIndex: number;
			};
			type SideBySideTurn = {
				key: string;
				user: SideBySideItem | null;
				assistantsByModelKey: Map<string, SideBySideItem[]>;
			};
			const rawTurns: SideBySideTurn[] = [];
			const firstAssistantIndexByModelKey = new Map<string, number>();
			let currentTurn: SideBySideTurn | null = null;

			messages.forEach((message, messageIndex) => {
				const item = { message, messageIndex };
				if (message.role === "user") {
					currentTurn = {
						key: message.id,
						user: item,
						assistantsByModelKey: new Map(),
					};
					rawTurns.push(currentTurn);
					return;
				}

				if (!currentTurn) {
					currentTurn = {
						key: `assistant-${message.id}`,
						user: null,
						assistantsByModelKey: new Map(),
					};
					rawTurns.push(currentTurn);
				}

				const modelKey =
					(message.modelId ?? activeThread.modelId ?? "").trim() ||
					message.id;
				const modelItems =
					currentTurn.assistantsByModelKey.get(modelKey) ?? [];
				modelItems.push(item);
				currentTurn.assistantsByModelKey.set(modelKey, modelItems);
				if (!firstAssistantIndexByModelKey.has(modelKey)) {
					firstAssistantIndexByModelKey.set(modelKey, messageIndex);
				}
			});

			const haveOverlappingModels = (
				a: SideBySideTurn,
				b: SideBySideTurn,
			) => {
				for (const modelKey of a.assistantsByModelKey.keys()) {
					if (b.assistantsByModelKey.has(modelKey)) {
						return true;
					}
				}
				return false;
			};
			const mergeTurns = (
				target: SideBySideTurn,
				source: SideBySideTurn,
			) => {
				for (const [modelKey, items] of source.assistantsByModelKey) {
					const targetItems =
						target.assistantsByModelKey.get(modelKey) ?? [];
					targetItems.push(...items);
					target.assistantsByModelKey.set(modelKey, targetItems);
				}
			};
			const turns: SideBySideTurn[] = [];
			for (const turn of rawTurns) {
				const previousTurn = turns[turns.length - 1];
				const previousPrompt = previousTurn?.user?.message.content.trim();
				const currentPrompt = turn.user?.message.content.trim();
				if (
					previousTurn?.user &&
					turn.user &&
					previousPrompt &&
					currentPrompt &&
					previousPrompt === currentPrompt &&
					previousTurn.assistantsByModelKey.size > 0 &&
					turn.assistantsByModelKey.size > 0 &&
					!haveOverlappingModels(previousTurn, turn)
				) {
					mergeTurns(previousTurn, turn);
					continue;
				}
				turns.push(turn);
			}

			const modelOrder = new Map(
				modelOrderIds.map((modelId, index) => [modelId, index]),
			);
			const modelKeys = Array.from(firstAssistantIndexByModelKey.keys()).sort(
				(a, b) => {
					const aOrder = modelOrder.get(a);
					const bOrder = modelOrder.get(b);
					if (aOrder !== undefined || bOrder !== undefined) {
						return (
							(aOrder ?? Number.MAX_SAFE_INTEGER) -
							(bOrder ?? Number.MAX_SAFE_INTEGER)
						);
					}
					return (
						(firstAssistantIndexByModelKey.get(a) ??
							Number.MAX_SAFE_INTEGER) -
						(firstAssistantIndexByModelKey.get(b) ??
							Number.MAX_SAFE_INTEGER)
					);
				},
			);
			if (modelKeys.length === 0) {
				return messages.map((message, messageIndex) =>
					renderMessage(message, messageIndex),
				);
			}
			const hasMultipleComparisonModels =
				modelOrderIds.length > 1 || modelKeys.length > 1;

			return (
				<MessageScroller.Item
					messageId={
						turns[0]?.user?.message.id ??
						turns[0]?.assistantsByModelKey.values().next().value?.[0]
							?.message.id ??
						"side-by-side"
					}
					scrollAnchor={false}
				>
					<ScrollArea
						data-chat-response-layout="side-by-side"
						scrollBarOrientation="horizontal"
						className="w-full pb-3"
						viewportClassName="overscroll-x-contain"
					>
						<div
							className={cn(
								"grid w-full items-stretch gap-x-4 gap-y-5 pr-4",
								hasMultipleComparisonModels
									? "min-w-max 2xl:min-w-0"
									: "min-w-0",
							)}
							style={{
								gridTemplateColumns: `repeat(${modelKeys.length}, minmax(${hasMultipleComparisonModels ? "min(88vw, 32rem)" : "0px"}, 1fr))`,
							}}
						>
							{turns.flatMap((turn) =>
								modelKeys.map((modelKey, modelIndex) => {
									const assistantItems =
										turn.assistantsByModelKey.get(modelKey) ?? [];
									return (
										<section
											key={`${turn.key}-${modelKey}`}
											className={cn(
												"flex min-h-full flex-col gap-4",
												modelIndex > 0 && "border-l border-border pl-4",
											)}
										>
											{turn.user ? (
												<MessageScroller.Item
													messageId={turn.user.message.id}
													scrollAnchor
												>
													{renderMessage(
														turn.user.message,
														turn.user.messageIndex,
														{
															hideMarkers: true,
															wrapInScroller: false,
														},
													)}
												</MessageScroller.Item>
											) : null}
											{assistantItems.length > 0 ? (
												assistantItems.map((item) => (
													<Fragment
														key={`${turn.key}-${modelKey}-${item.message.id}-${item.messageIndex}`}
													>
														{renderMessage(
															item.message,
															item.messageIndex,
															{
																hideMarkers: true,
																inSideBySideGroup: true,
																wrapInScroller: false,
															},
														)}
													</Fragment>
												))
											) : (
												<div
													className="min-h-[180px] flex-1"
													aria-hidden="true"
												/>
											)}
										</section>
									);
								}),
							)}
						</div>
					</ScrollArea>
				</MessageScroller.Item>
			);
		}

		type SequentialItem = {
			message: ChatThread["messages"][number];
			messageIndex: number;
		};
		type SequentialTurn = {
			user: SequentialItem | null;
			assistants: SequentialItem[];
		};
		const sequentialTurns: SequentialTurn[] = [];
		let currentTurn: SequentialTurn | null = null;

		messages.forEach((message, messageIndex) => {
			const item = { message, messageIndex };
			if (message.role === "user") {
				currentTurn = {
					user: item,
					assistants: [],
				};
				sequentialTurns.push(currentTurn);
				return;
			}
			if (!currentTurn) {
				currentTurn = {
					user: null,
					assistants: [],
				};
				sequentialTurns.push(currentTurn);
			}
			currentTurn.assistants.push(item);
		});

		const getAssistantModelKey = (
			message: ChatThread["messages"][number],
		) => (message.modelId ?? activeThread.modelId ?? message.id).trim();

		const mergedTurns: SequentialTurn[] = [];
		for (const turn of sequentialTurns) {
			const previousTurn = mergedTurns[mergedTurns.length - 1];
			const previousPrompt = previousTurn?.user?.message.content.trim();
			const currentPrompt = turn.user?.message.content.trim();
			if (
				previousTurn?.user &&
				turn.user &&
				previousPrompt &&
				currentPrompt &&
				previousPrompt === currentPrompt &&
				previousTurn.assistants.length > 0 &&
				turn.assistants.length > 0
			) {
				const previousModels = new Set(
					previousTurn.assistants.map((item) =>
						getAssistantModelKey(item.message),
					),
				);
				const hasOverlappingModel = turn.assistants.some((item) =>
					previousModels.has(getAssistantModelKey(item.message)),
				);
				if (!hasOverlappingModel) {
					previousTurn.assistants.push(...turn.assistants);
					continue;
				}
			}
			mergedTurns.push({
				user: turn.user,
				assistants: [...turn.assistants],
			});
		}

		return mergedTurns.flatMap((turn) => [
			...(turn.user
				? [renderMessage(turn.user.message, turn.user.messageIndex)]
				: []),
			...turn.assistants.map((item) =>
				renderMessage(item.message, item.messageIndex),
			),
		]);
	}, [
		activeThread,
		messages,
		onOpenUIStateChange,
		onOpenUISubmit,
		interactiveActionsDisabled,
		shouldVirtualizeMessages,
		messageVirtualizer,
		virtualItems,
		measureVirtualMessage,
		isSending,
		lastMessageId,
		editingId,
		editingValue,
		metadataOpenId,
		orgNameById,
		modelDisplayNameById,
		modelOrgIdById,
		modelLinkById,
		accentColor,
		requestError,
		handleCopyForMessage,
		copiedMessageKey,
		onEditingValueChange,
		onEditingIdChange,
		onEditMessage,
		onRetryAssistant,
		onOpenModelPicker,
		onBranchAssistant,
		onSelectVariant,
		endToEndDisplay,
		outputSpeedTps,
		throughputTps,
		costLabel,
		outputTokens,
		metadataProviderLabel,
		metadataRequestId,
		metadataServiceTier,
		metadataServiceTierLabel,
		onMetadataOpenIdChange,
		responseLayout,
		modelOrderIds,
		onSelectPrompt,
		temporaryMode,
	]);

	return (
		<>
			{messagesContent}
			<ChatSelectionToolbar onAction={onSelectionAction} />
		</>
	);
}
