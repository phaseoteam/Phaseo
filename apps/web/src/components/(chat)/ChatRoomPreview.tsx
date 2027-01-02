import { Link } from "@/i18n/navigation";
import { useTranslations } from "@/i18n/react";
import {
	ChevronsUpDown,
	Database,
	MessageCircleDashed,
	Mic,
	PanelLeftClose,
	PanelsTopLeft,
	Plus,
	Search,
	SendHorizontal,
	Settings,
	SquarePen,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { AIGeneratedNotice } from "@/components/(chat)/AIGeneratedNotice";
import { ChatMessagesEmptyState } from "@/components/(chat)/ChatMessagesEmptyState";
import { ChatRoomIcon } from "@/components/(chat)/ChatRoomIcon";
import { RoomComposerFooter, RoomComposerSurface } from "@/components/(chat)/RoomComposer";
import { RoomEmptyState } from "@/components/(chat)/RoomEmptyState";
import {
	CHAT_ROOM_DESCRIPTION_KEYS,
	CHAT_ROOM_GROUP_LABEL_KEYS,
	CHAT_ROOM_LABEL_KEYS,
	chatRoomsByGroup,
	findChatRoomForPath,
	getChatRoomAvailability,
} from "@/lib/chat/roomDirectory";

type ChatRoomPreviewProps = {
	pathname: string;
	realtimeEnabled: boolean;
	videoEnabled: boolean;
	failed: boolean;
	retry: () => void;
};

const HISTORY_SIDEBAR_ROOMS = new Set(["audio", "speech", "speech-to-text", "music", "moderation", "embeddings", "decisions", "fusion"]);
const TEMP_SETTINGS_ROOMS = new Set(["text", "image", "video", "speech", "speech-to-text", "music", "moderation", "embeddings", "decisions"]);

export function ChatRoomPreview({
	pathname,
	realtimeEnabled,
	videoEnabled,
	failed,
	retry,
}: ChatRoomPreviewProps) {
	const tUi = useTranslations("Common.ui");
	const tChat = useTranslations("Product.chat");
	const tRooms = useTranslations("Product.chatRooms");
	const tCouncil = useTranslations("Product.experimentsCouncil");
	const tGaps = useTranslations("SettingsUI.chatGaps");
	const activeRoom = findChatRoomForPath(pathname);
	const activeLabel = tUi(`chatRooms.${CHAT_ROOM_LABEL_KEYS[activeRoom.id]}` as never);
	const flags = { realtimeEnabled, videoEnabled };
	const modelSelectorLabel =
		activeRoom.id === "text"
			? tChat("selectModel")
			: activeRoom.id === "realtime"
				? tRooms("selectRealtimeModel")
				: tChat("modelPicker.title");

	const roomLinks = (
		<nav
			aria-label={tRooms("roomDirectory.preview.navigationLabel")}
			className="sr-only focus-within:not-sr-only focus-within:absolute focus-within:inset-x-2 focus-within:bottom-2 focus-within:z-20 focus-within:max-h-64 focus-within:overflow-y-auto focus-within:rounded-md focus-within:border focus-within:border-border focus-within:bg-popover focus-within:p-2 focus-within:shadow-md"
		>
			{chatRoomsByGroup().map(({ group, rooms }) => (
				<div key={group}>
					<p>{tUi(`chatRooms.groups.${CHAT_ROOM_GROUP_LABEL_KEYS[group]}` as never)}</p>
					<ul>
						{rooms.map((room) => {
							const { disabled, comingSoon } = getChatRoomAvailability(room, flags);
							const label = tUi(`chatRooms.${CHAT_ROOM_LABEL_KEYS[room.id]}` as never);
							const description = tChat(CHAT_ROOM_DESCRIPTION_KEYS[room.id] as never);
							return (
								<li key={room.id}>
									{disabled ? (
										<span>{label} {comingSoon ? tUi("status.comingSoon") : null} {description}</span>
									) : (
										<Link href={room.route} className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
											{label} {description}
										</Link>
									)}
								</li>
							);
						})}
					</ul>
				</div>
			))}
		</nav>
	);

	const suggestions = (entries: Array<[string, string]>) =>
		entries.map(([labelKey, promptKey]) => ({
			label: tRooms(labelKey as never) as string,
			prompt: tRooms(promptKey as never) as string,
		}));

	const emptyState = (() => {
		switch (activeRoom.id) {
			case "image":
				return (
					<RoomEmptyState
						roomId="image"
						description={tRooms("mediaStudio.imageEmptyDescription")}
						modelHint={tRooms("roomDirectory.preview.modelHint")}
						suggestions={suggestions([
							["mediaStudio.imageProductShotLabel", "mediaStudio.imageProductShotPrompt"],
							["mediaStudio.imageCinematicLabel", "mediaStudio.imageCinematicPrompt"],
							["mediaStudio.imageIllustrationLabel", "mediaStudio.imageIllustrationPrompt"],
							["mediaStudio.imagePlayfulLabel", "mediaStudio.imagePlayfulPrompt"],
						])}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "video":
				return (
					<RoomEmptyState
						roomId="video"
						description={tRooms("mediaStudio.videoEmptyDescription")}
						modelHint={tRooms("roomDirectory.preview.modelHint")}
						suggestions={suggestions([
							["mediaStudio.videoProductRevealLabel", "mediaStudio.videoProductRevealPrompt"],
							["mediaStudio.videoLandscapeLabel", "mediaStudio.videoLandscapePrompt"],
							["mediaStudio.videoStoryLabel", "mediaStudio.videoStoryPrompt"],
							["mediaStudio.videoAbstractLabel", "mediaStudio.videoAbstractPrompt"],
						])}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "speech":
				return (
					<RoomEmptyState
						roomId="speech"
						description={tRooms("generateSpeech")}
						suggestions={suggestions([
							["speechNarrateLabel", "speechNarratePrompt"],
							["speechReflectionLabel", "speechReflectionPrompt"],
							["speechUpdateLabel", "speechUpdatePrompt"],
							["speechStoryLabel", "speechStoryPrompt"],
						])}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "speech-to-text":
				return (
					<RoomEmptyState
						roomId="speech-to-text"
						description={tRooms("addAudioToTranscribe")}
						suggestions={[]}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "music":
				return (
					<RoomEmptyState
						roomId="music"
						description={tRooms("generateMusic")}
						suggestions={suggestions([
							["musicAmbientLabel", "musicAmbientPrompt"],
							["musicCinematicLabel", "musicCinematicPrompt"],
							["musicJazzLabel", "musicJazzPrompt"],
							["musicIndieLabel", "musicIndiePrompt"],
						])}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "moderation":
				return (
					<RoomEmptyState
						roomId="moderation"
						description={tRooms("moderationEmptyDescription")}
						modelHint={tRooms("roomDirectory.preview.modelHint")}
						suggestions={suggestions([
							["moderationSupportLabel", "moderationSupportPrompt"],
							["moderationCommunityLabel", "moderationCommunityPrompt"],
							["moderationBorderlineLabel", "moderationBorderlinePrompt"],
							["moderationMarketingLabel", "moderationMarketingPrompt"],
						])}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "embeddings":
				return (
					<RoomEmptyState
						roomId="embeddings"
						description={tRooms("embeddingsEmptyDescription")}
						modelHint={tRooms("roomDirectory.preview.modelHint")}
						suggestions={suggestions([
							["embeddingCompareLabel", "embeddingComparePrompt"],
							["embeddingProductLabel", "embeddingProductPrompt"],
							["embeddingSimilarityLabel", "embeddingSimilarityPrompt"],
							["embeddingSearchLabel", "embeddingSearchPrompt"],
						])}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "decisions":
				return (
					<RoomEmptyState
						roomId="decisions"
						description={tChat("newRooms.decisionsDescription")}
						suggestions={suggestions([
							["newMainCopy.outreachLabel", "newMainCopy.outreachPrompt"],
							["newMainCopy.collaborationLabel", "newMainCopy.collaborationPrompt"],
							["newMainCopy.adoptionLabel", "newMainCopy.adoptionPrompt"],
						])}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "ocr":
				return (
					<RoomEmptyState
						roomId="ocr"
						description={tRooms("newMainCopy.ocrDescription")}
						example={tRooms("roomDirectory.examples.ocr")}
						suggestions={[]}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "rerank":
				return (
					<RoomEmptyState
						roomId="rerank"
						description={tRooms("newMainCopy.rerankDescription")}
						example={tRooms("roomDirectory.examples.rerank")}
						suggestions={[]}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			case "fusion":
				return (
					<RoomEmptyState
						roomId="fusion"
						title={tChat("fusion")}
						description={tChat("fusionDescription")}
						suggestions={[
							{ label: tCouncil("starterPrompts.compareApproaches"), prompt: tCouncil("starterPrompts.compareApproachesPrompt") },
							{ label: tCouncil("starterPrompts.challengeIdea"), prompt: tCouncil("starterPrompts.challengeIdeaPrompt") },
							{ label: tCouncil("starterPrompts.reachRecommendation"), prompt: tCouncil("starterPrompts.reachRecommendationPrompt") },
							{ label: tCouncil("starterPrompts.exploreQuestion"), prompt: tCouncil("starterPrompts.exploreQuestionPrompt") },
						]}
						onSelectPrompt={() => {}}
						disabled
					/>
				);
			default:
				return null;
		}
	})();

	const mainContent = (() => {
		if (activeRoom.id === "text") {
			return (
				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
					<div className="mx-auto flex min-h-full min-w-0 w-full max-w-5xl flex-1 flex-col gap-4 px-4 py-6 md:px-8">
						{failed ? (
							<Callout tone="warning" role="alert" className="flex flex-wrap items-center justify-between gap-3">
								<p className="text-sm">{tRooms("newMainCopy.historyFailed")}</p>
								<Button type="button" variant="outline" size="sm" onClick={retry}>{tRooms("retry")}</Button>
							</Callout>
						) : null}
						<ChatMessagesEmptyState onSelectPrompt={() => {}} disabled />
					</div>
				</div>
			);
		}
		if (activeRoom.id === "realtime") {
			return (
				<div className="flex min-h-0 flex-1 flex-col overflow-auto overscroll-contain px-4 py-5 md:px-6">
					<div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5">
						{failed ? (
							<Callout tone="warning" role="alert" className="flex flex-wrap items-center justify-between gap-3">
								<p className="text-sm">{tRooms("newMainCopy.historyFailed")}</p>
								<Button type="button" variant="outline" size="sm" onClick={retry}>{tRooms("retry")}</Button>
							</Callout>
						) : null}
						<div className="my-auto w-full max-w-3xl shrink-0 self-center">
							<div className="mb-5 text-center">
								<h1 className="text-sm font-medium">{tRooms("chooseRealtimeModel")}</h1>
								<p className="mt-1 text-sm text-muted-foreground">{tRooms("liveVoiceModelPrompt")}</p>
							</div>
							<div className="grid gap-3 md:grid-cols-3">
								{[0, 1, 2].map((index) => (
									<div key={index} className="min-h-32 rounded-md border border-border bg-background px-4 py-3">
										<div className="flex items-center gap-2">
											<Skeleton className="h-[18px] w-[18px] rounded" />
											<Skeleton className="h-4 w-20" />
										</div>
										<Skeleton className="mt-3 h-4 w-4/5" />
										<Skeleton className="mt-2 h-3 w-3/5" />
									</div>
								))}
							</div>
						</div>
					</div>
				</div>
			);
		}
		if (activeRoom.id === "fusion") {
			return (
				<div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col overflow-y-auto px-4 py-6 sm:px-6 lg:px-8">
					{failed ? (
						<Callout tone="warning" role="alert" className="mx-auto mb-4 flex w-full max-w-3xl flex-wrap items-center justify-between gap-3">
							<p className="text-sm">{tRooms("newMainCopy.historyFailed")}</p>
							<Button type="button" variant="outline" size="sm" onClick={retry}>{tRooms("retry")}</Button>
						</Callout>
					) : null}
					{emptyState}
				</div>
			);
		}
		return (
			<div className="flex min-h-0 flex-1 flex-col overflow-auto overscroll-contain px-4 py-5 md:px-6">
				<div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5">
					{failed ? (
						<Callout tone="warning" role="alert" className="flex flex-wrap items-center justify-between gap-3">
							<p className="text-sm">{tRooms("newMainCopy.historyFailed")}</p>
							<Button type="button" variant="outline" size="sm" onClick={retry}>{tRooms("retry")}</Button>
						</Callout>
					) : null}
					{emptyState}
				</div>
			</div>
		);
	})();

	const footer = (() => {
		if (activeRoom.id === "text") {
			return (
				<div data-chat-composer-footer="true" className="min-w-0 border-t border-border bg-background px-4 py-[17px] md:px-8">
					<div className="mx-auto flex min-w-0 w-full max-w-3xl flex-col gap-3">
						<div data-chat-composer-surface="true" className="flex flex-col gap-1 rounded-md border border-border bg-card px-2 py-1 shadow-sm sm:flex-row sm:items-center">
							<div className="order-2 flex items-center gap-1 sm:order-1">
								<div className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
									<Plus className="h-4 w-4" />
								</div>
							</div>
							<Textarea
								readOnly
								tabIndex={-1}
								rows={1}
								placeholder={tChat("askAnything")}
								className="order-1 min-h-9 w-full resize-none border-0 !bg-transparent px-2 py-2 shadow-none focus-visible:ring-0 sm:order-2 sm:flex-1 dark:!bg-transparent"
							/>
							<div className="order-3 flex items-center gap-1">
								<div className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground">
									<Mic className="h-4 w-4" />
								</div>
								<div className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-foreground text-background">
									<SendHorizontal className="h-4 w-4" />
								</div>
							</div>
						</div>
						<AIGeneratedNotice />
					</div>
				</div>
			);
		}
		if (activeRoom.id === "image" || activeRoom.id === "video") {
			return (
				<RoomComposerFooter>
					<div className="mx-auto w-full max-w-3xl space-y-2">
						<RoomComposerSurface className="flex flex-col gap-1 px-2 py-1 sm:flex-row sm:items-center">
							<Textarea
								readOnly
								tabIndex={-1}
								rows={1}
								placeholder={activeRoom.id === "image" ? tRooms("mediaStudio.imagePlaceholder") : tRooms("mediaStudio.videoPlaceholder")}
								className="order-1 min-h-9 w-full resize-none border-0 !bg-transparent px-2 py-2 shadow-none focus-visible:ring-0 sm:order-2 sm:flex-1 dark:!bg-transparent"
							/>
							<div className="order-2 flex w-full items-center justify-between sm:contents">
								<Button type="button" className="order-3 ml-auto" disabled>{tRooms("mediaStudio.create")}</Button>
							</div>
						</RoomComposerSurface>
					</div>
				</RoomComposerFooter>
			);
		}
		if (activeRoom.id === "speech" || activeRoom.id === "speech-to-text" || activeRoom.id === "music") {
			const placeholder = activeRoom.id === "speech"
				? tRooms("generateSpeech")
				: activeRoom.id === "music"
					? tRooms("generateMusic")
					: tRooms("addAudioToTranscribe");
			const action = activeRoom.id === "speech"
				? tRooms("actionSpeech")
				: activeRoom.id === "music"
					? tRooms("actionMusic")
					: tRooms("actionTranscribe");
			return (
				<RoomComposerFooter>
					<div className="mx-auto w-full max-w-3xl">
						<RoomComposerSurface className="flex flex-col gap-1 px-2 py-1 sm:flex-row sm:items-center">
							<Textarea
								readOnly
								tabIndex={-1}
								rows={1}
								placeholder={placeholder}
								className="order-1 min-h-9 w-full resize-none border-0 !bg-transparent px-2 py-2 shadow-none focus-visible:ring-0 sm:order-2 sm:flex-1 dark:!bg-transparent"
							/>
							<Button type="button" className="order-3 ml-auto" disabled>{action}</Button>
						</RoomComposerSurface>
					</div>
				</RoomComposerFooter>
			);
		}
		if (activeRoom.id === "moderation" || activeRoom.id === "embeddings") {
			const placeholder = activeRoom.id === "moderation" ? tRooms("moderateAnything") : tRooms("embedAnything");
			const action = activeRoom.id === "moderation" ? tRooms("moderate") : tRooms("embed");
			return (
				<RoomComposerFooter>
					<div className="mx-auto w-full max-w-3xl">
						<RoomComposerSurface className="flex flex-col gap-1 px-2 py-1 sm:flex-row sm:items-center">
							<div className="order-2 flex items-center gap-1 sm:order-1">
								<div className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
									<Plus className="h-4 w-4" />
								</div>
							</div>
							<Textarea
								readOnly
								tabIndex={-1}
								rows={1}
								placeholder={placeholder}
								className="order-1 min-h-9 w-full resize-none border-0 !bg-transparent px-2 py-2 shadow-none focus-visible:ring-0 sm:order-2 sm:flex-1 dark:!bg-transparent"
							/>
							<Button type="button" className="order-3 ml-auto" disabled>{action}</Button>
						</RoomComposerSurface>
					</div>
				</RoomComposerFooter>
			);
		}
		if (activeRoom.id === "decisions") {
			return (
				<RoomComposerFooter>
					<div className="mx-auto w-full max-w-3xl">
						<RoomComposerSurface className="p-2">
							<Textarea
								readOnly
								tabIndex={-1}
								rows={2}
								placeholder={tRooms("newMainCopy.outreachPrompt")}
								className="min-h-16 resize-none border-0 !bg-transparent px-1 py-1 shadow-none focus-visible:ring-0 dark:!bg-transparent"
							/>
							<div className="mt-1 flex justify-end">
								<Button type="button" disabled>{tGaps("sendDecision")}</Button>
							</div>
						</RoomComposerSurface>
					</div>
				</RoomComposerFooter>
			);
		}
		if (activeRoom.id === "realtime") {
			return (
				<RoomComposerFooter>
					<div className="mx-auto w-full max-w-3xl">
						<RoomComposerSurface className="p-1">
							<Button type="button" className="h-11 w-full" disabled>
								<Mic className="h-4 w-4" />
								{tGaps("selectModelStart")}
							</Button>
						</RoomComposerSurface>
					</div>
				</RoomComposerFooter>
			);
		}
		if (activeRoom.id === "fusion") {
			return (
				<RoomComposerFooter>
					<div className="mx-auto w-full max-w-3xl">
						<RoomComposerSurface className="flex items-end gap-2 p-2">
							<Textarea
								readOnly
								tabIndex={-1}
								rows={1}
								placeholder={tCouncil("askAnything")}
								className="min-h-9 flex-1 resize-none border-0 bg-transparent px-2 py-2 shadow-none focus-visible:ring-0"
							/>
							<Button type="button" size="icon" className="h-8 w-8 shrink-0 rounded-md" aria-label={tCouncil("sendPromptAria")} disabled>
								<SendHorizontal className="h-4 w-4" />
							</Button>
						</RoomComposerSurface>
					</div>
				</RoomComposerFooter>
			);
		}
		if (activeRoom.id === "ocr" || activeRoom.id === "rerank") {
			const isOcr = activeRoom.id === "ocr";
			return (
				<RoomComposerFooter>
					<form className="pointer-events-none mx-auto w-full max-w-3xl">
						<RoomComposerSurface className="p-2">
							<fieldset className="grid min-w-0 gap-2">
								{isOcr ? <>
									<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
										<label className="grid gap-1 text-xs" htmlFor="preview-ocr-url">
											<span className="text-muted-foreground">{tRooms("newMainCopy.imageURL")}</span>
											<Input id="preview-ocr-url" readOnly tabIndex={-1} type="url" className="h-9" placeholder="https://example.com/image.png" />
										</label>
										<label className="grid gap-1 text-xs" htmlFor="preview-ocr-file">
											<span className="text-muted-foreground">{tRooms("uploadImage")}</span>
											<Input id="preview-ocr-file" readOnly tabIndex={-1} type="file" className="h-9" accept="image/png,image/jpeg,image/webp,image/gif" />
										</label>
										<Button type="button" className="h-9" disabled>{tRooms("newMainCopy.extract")}</Button>
									</div>
									<span className="text-[11px] text-muted-foreground">{tRooms("newMainCopy.formatsHelp")}</span>
								</> : <>
									<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem]">
										<label className="grid gap-1 text-xs" htmlFor="preview-rerank-query">
											<span className="text-muted-foreground">{tRooms("newMainCopy.query")}</span>
											<Input id="preview-rerank-query" readOnly tabIndex={-1} className="h-9" placeholder={tRooms("newMainCopy.queryPlaceholder")} />
										</label>
										<label className="grid gap-1 text-xs" htmlFor="preview-rerank-count">
											<span className="text-muted-foreground">{tRooms("newMainCopy.results")}</span>
											<Input id="preview-rerank-count" readOnly tabIndex={-1} className="h-9" value={5} />
										</label>
									</div>
									<label className="grid gap-1 text-xs" htmlFor="preview-rerank-documents">
										<span className="text-muted-foreground">{tRooms("newMainCopy.documents")}</span>
										<Textarea id="preview-rerank-documents" readOnly tabIndex={-1} rows={3} className="min-h-20 max-h-40 overflow-y-auto" placeholder={tRooms("newMainCopy.documentsPlaceholder")} />
										<span className="text-[11px] text-muted-foreground">{tRooms("newMainCopy.documentsHelp", { count: 0 })}</span>
									</label>
									<Button type="button" className="justify-self-end" disabled>{tRooms("newMainCopy.rank")}</Button>
								</>}
							</fieldset>
						</RoomComposerSurface>
					</form>
				</RoomComposerFooter>
			);
		}
		return null;
	})();

	const sidebarContent = (() => {
		if (activeRoom.id === "text") {
			return (
				<div className="flex min-h-0 flex-1 flex-col">
					<div className="space-y-0.5 px-2 py-1.5">
						<div className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm font-medium">
							<SquarePen className="h-4 w-4 shrink-0" />
							<span className="truncate text-left">{tChat("newChat")}</span>
						</div>
						<div className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm font-medium">
							<Search className="h-4 w-4 shrink-0" />
							<span className="truncate text-left">{tChat("searchChats")}</span>
						</div>
					</div>
					<div className="h-px w-full bg-border" />
					<div className="px-2 pb-2 pt-1">
						<div className="mt-1 flex h-7 items-center gap-2 px-3">
							<div className="min-w-0 flex-1 text-[13px] font-semibold leading-none text-foreground/80">{tChat("chats")}</div>
							<span className="text-xs text-muted-foreground">{tUi("actions.edit")}</span>
						</div>
						<div className="flex items-center gap-2 px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
							<span className="h-px min-w-3 flex-1 bg-border/60" />
							<span className="shrink-0">{tUi("rangeOptions.today")}</span>
							<span className="h-px min-w-3 flex-1 bg-border/60" />
						</div>
						<div className="mb-1 flex h-8 w-full items-center rounded-md bg-muted px-2 text-sm font-medium">{tChat("defaultTitle")}</div>
					</div>
				</div>
			);
		}
		if (HISTORY_SIDEBAR_ROOMS.has(activeRoom.id)) {
			const showDatabase = activeRoom.id !== "decisions" && activeRoom.id !== "fusion";
			return (
				<div className="flex min-h-0 flex-1 flex-col">
					<div className="space-y-0.5 px-2 py-1.5">
						<div className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm font-medium">
							<SquarePen className="h-4 w-4 shrink-0" />
							<span className="truncate text-left">{tRooms("newChat")}</span>
						</div>
						{showDatabase ? (
							<div className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm font-medium">
								<Database className="h-4 w-4 shrink-0" />
								<span className="truncate text-left">{tRooms("database")}</span>
							</div>
						) : null}
						<div className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm font-medium">
							<Search className="h-4 w-4 shrink-0" />
							<span className="truncate text-left">{tRooms("searchChats")}</span>
						</div>
					</div>
					<div className="h-px w-full bg-border" />
					<div className="px-2 pb-2 pt-1">
						<div className="px-3 py-1 text-xs font-medium text-muted-foreground">{tRooms("chats")}</div>
						<p className="px-2 py-3 text-xs text-muted-foreground">{tChat("noChatsFound")}</p>
					</div>
				</div>
			);
		}
		return null;
	})();

	return (
		<div className="flex h-full min-h-0 min-w-0 w-full overflow-hidden bg-background text-foreground">
			<span className="sr-only" role="status">{tUi("auditCopy.loadingChat")}</span>
			<aside className="relative hidden h-full w-64 shrink-0 flex-col border-r border-border bg-background md:flex">
				<div className="flex h-[57px] shrink-0 items-center border-b border-border px-2">
					<div className="flex h-8 w-full min-w-0 items-center gap-0 overflow-hidden rounded-md px-2 text-sm font-medium">
						<ChatRoomIcon roomId={activeRoom.id} className="h-4 w-4 shrink-0" />
						<span className="ml-2 inline-flex min-w-0 items-center gap-2 whitespace-nowrap">
							<span className="truncate">{activeLabel}</span>
							{activeRoom.beta ? (
								<Badge variant="outline" className="h-4 rounded-[4px]! px-1.5 text-[10px] font-medium">
									{tUi("status.beta")}
								</Badge>
							) : null}
						</span>
						<ChevronsUpDown className="ml-auto h-4 w-4 shrink-0 text-muted-foreground" />
					</div>
				</div>
				{sidebarContent}
				{roomLinks}
			</aside>
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<header className="border-b border-border px-3 py-3 md:px-5">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex items-center gap-1">
							<div className="inline-flex h-8 w-8 items-center justify-center rounded-md">
								<PanelLeftClose className="h-4 w-4" />
							</div>
							<div className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs">
								<Plus className="h-4 w-4" />
								<span className="truncate">{modelSelectorLabel}</span>
							</div>
						</div>
						<div className="flex items-center gap-2">
							{activeRoom.id === "realtime" ? (
								<>
									<div className="inline-flex h-8 items-center rounded-md border border-border bg-background px-2.5 text-xs text-muted-foreground">
										{tRooms("selectRealtimeVoice")}
									</div>
									<Badge variant="outline" className="hidden text-[10px] uppercase sm:inline-flex">
										{tRooms("voiceBeta")}
									</Badge>
									<Settings className="h-4 w-4" />
								</>
							) : null}
							{TEMP_SETTINGS_ROOMS.has(activeRoom.id) ? (
								<>
									{activeRoom.id === "text" ? <PanelsTopLeft className="h-4 w-4" /> : null}
									<MessageCircleDashed className="h-4 w-4" />
									<Settings className="h-5 w-5" />
								</>
							) : null}
						</div>
					</div>
				</header>
				{mainContent}
				{footer}
			</div>
		</div>
	);
}
