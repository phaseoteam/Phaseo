import { Link } from "@/i18n/navigation";
import { useTranslations } from "@/i18n/react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ChatRoomIcon } from "@/components/(chat)/ChatRoomIcon";
import {
	CHAT_ROOM_DESCRIPTION_KEYS,
	CHAT_ROOM_EXAMPLE_SOURCES,
	CHAT_ROOM_GROUP_LABEL_KEYS,
	CHAT_ROOM_LABEL_KEYS,
	CHAT_ROOM_PREVIEW_CONTROLS,
	chatRoomsByGroup,
	findChatRoomForPath,
	getChatRoomAvailability,
	isChatRoomActive,
	type ChatRoomTextSource,
} from "@/lib/chat/roomDirectory";

type ChatRoomPreviewProps = {
	pathname: string;
	realtimeEnabled: boolean;
	videoEnabled: boolean;
	failed: boolean;
	retry: () => void;
};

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
	const activeHeading = activeRoom.id === "text" ? tRooms("roomDirectory.rooms.text.heading") : activeLabel;
	const activeDescription = tChat(CHAT_ROOM_DESCRIPTION_KEYS[activeRoom.id] as never);
	const controls = CHAT_ROOM_PREVIEW_CONTROLS[activeRoom.id];
	const availability = getChatRoomAvailability(activeRoom, { realtimeEnabled, videoEnabled });

	const translate = (source: ChatRoomTextSource): string => {
		switch (source.namespace) {
			case "chat":
				return tChat(source.key as never) as string;
			case "chatRooms":
				return tRooms(source.key as never) as string;
			case "experimentsCouncil":
				return tCouncil(source.key as never) as string;
			case "chatGaps":
				return tGaps(source.key as never) as string;
		}
	};

	const directory = (
		<ul className="space-y-0.5">
			{chatRoomsByGroup().flatMap(({ group, rooms }) => [
				<li key={`group-${group}`} className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
					{tUi(`chatRooms.groups.${CHAT_ROOM_GROUP_LABEL_KEYS[group]}` as never)}
				</li>,
				...rooms.map((room) => {
					const active = isChatRoomActive(pathname, room.route);
					const { disabled, comingSoon } = getChatRoomAvailability(room, { realtimeEnabled, videoEnabled });
					const label = tUi(`chatRooms.${CHAT_ROOM_LABEL_KEYS[room.id]}` as never);
					const description = tChat(CHAT_ROOM_DESCRIPTION_KEYS[room.id] as never);
					const content = (
						<>
							<ChatRoomIcon roomId={room.id} className="mt-0.5 h-4 w-4 shrink-0" />
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="flex items-center gap-2">
									<span className="truncate text-sm font-medium">{label}</span>
									{room.beta ? (
										<Badge variant="outline" className="ml-auto h-4 rounded-[4px]! px-1.5 text-[10px] font-medium">
											{tUi("status.beta")}
										</Badge>
									) : null}
									{comingSoon ? (
										<Badge variant="outline" className="ml-auto h-4 rounded-[4px]! px-1.5 text-[10px] font-medium">
											{tUi("status.comingSoon")}
										</Badge>
									) : null}
								</span>
								<span className="line-clamp-2 text-xs text-muted-foreground">{description}</span>
							</span>
						</>
					);
					return (
						<li key={room.id}>
							{disabled ? (
								<div aria-disabled="true" className="flex cursor-not-allowed items-start gap-2 rounded-md px-2 py-1.5 opacity-60">
									{content}
								</div>
							) : (
								<Link
									href={room.route}
									aria-current={active ? "page" : undefined}
									className={`flex items-start gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "bg-muted" : ""}`}
								>
									{content}
								</Link>
							)}
						</li>
					);
				}),
			])}
		</ul>
	);

	return (
		<div className="flex h-full min-h-0 w-full bg-background text-foreground">
			<aside className="hidden h-full w-64 shrink-0 flex-col border-r border-border bg-background md:flex">
				<div className="flex h-[57px] shrink-0 items-center gap-2 border-b border-border px-3">
					<ChatRoomIcon roomId={activeRoom.id} className="h-4 w-4 shrink-0" />
					<span className="truncate text-sm font-medium">{activeLabel}</span>
					{activeRoom.beta ? (
						<Badge variant="outline" className="h-4 rounded-[4px]! px-1.5 text-[10px] font-medium">
							{tUi("status.beta")}
						</Badge>
					) : null}
				</div>
				<nav aria-label={tRooms("roomDirectory.preview.navigationLabel")} className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
					{directory}
				</nav>
			</aside>
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<header className="flex min-h-[57px] shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 md:px-6">
					<ChatRoomIcon roomId={activeRoom.id} className="h-4 w-4 shrink-0" />
					<span className="text-sm font-medium">{activeLabel}</span>
					{activeRoom.beta ? (
						<Badge variant="outline" className="h-4 rounded-[4px]! px-1.5 text-[10px] font-medium">
							{tUi("status.beta")}
						</Badge>
					) : null}
					{availability.comingSoon ? (
						<Badge variant="outline" className="h-4 rounded-[4px]! px-1.5 text-[10px] font-medium">
							{tUi("status.comingSoon")}
						</Badge>
					) : null}
					<div className="ml-auto flex items-center gap-2">
						<Button type="button" variant="outline" size="sm" disabled className="h-8 gap-1.5 rounded-md px-2.5 text-xs">
							<Plus className="h-4 w-4" />
							{tChat("selectModel")}
						</Button>
					</div>
				</header>
				<div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6">
					<div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
						{failed ? (
							<Callout tone="warning" role="alert" className="flex flex-wrap items-center justify-between gap-3">
								<p className="text-sm">{tRooms("newMainCopy.historyFailed")}</p>
								<Button type="button" variant="outline" size="sm" onClick={retry}>
									{tRooms("retry")}
								</Button>
							</Callout>
						) : (
							<div role="status" className="space-y-1 text-xs text-muted-foreground">
								<div className="flex items-center gap-2">
									<Skeleton className="h-3 w-3 rounded-full" />
									<span>{tUi("auditCopy.loadingChat")}</span>
								</div>
								<p>{tRooms("roomDirectory.preview.loadingNote")}</p>
							</div>
						)}
						<div className="text-center">
							<h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{activeHeading}</h1>
							<p className="mt-2 text-sm text-muted-foreground">{activeDescription}</p>
						</div>
						<div className="rounded-md border border-border bg-card px-4 py-3">
							<p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
								{tRooms("roomDirectory.preview.exampleLabel")}
							</p>
							<p className="mt-1 text-sm">{translate(CHAT_ROOM_EXAMPLE_SOURCES[activeRoom.id])}</p>
						</div>
						<div className="rounded-lg border border-border bg-card p-3 md:p-4">
							<div className="flex flex-col gap-3">
								<label className="sr-only" htmlFor="chat-room-preview-input">{activeLabel}</label>
								<Textarea
									id="chat-room-preview-input"
									disabled
									rows={3}
									placeholder={translate(controls.placeholder)}
									className="min-h-20 resize-none"
								/>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<p className="text-xs text-muted-foreground">{tRooms("roomDirectory.preview.modelHint")}</p>
									<Button type="button" disabled className="h-9">
										{translate(controls.action)}
									</Button>
								</div>
							</div>
						</div>
						<nav aria-label={tRooms("roomDirectory.preview.navigationLabel")} className="rounded-md border border-border bg-card p-2 md:hidden">
							{directory}
						</nav>
					</div>
				</div>
			</div>
		</div>
	);
}
