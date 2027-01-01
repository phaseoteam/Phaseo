import Link from "@/components/link";
import { usePathname } from "@/lib/navigation";
import { useTranslations } from "@/i18n/react";
import { Fragment } from "react";
import { ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { useChatFeatureFlags } from "@/components/(chat)/ChatFeatureFlags";
import { ChatRoomIcon } from "@/components/(chat)/ChatRoomIcon";
import {
	CHAT_ROOM_DESCRIPTION_KEYS,
	CHAT_ROOM_GROUP_LABEL_KEYS,
	CHAT_ROOM_LABEL_KEYS,
	chatRoomsByGroup,
	findChatRoomForPath,
	getChatRoomAvailability,
	isChatRoomActive,
} from "@/lib/chat/roomDirectory";

export function ChatRoomSwitcher({ className }: { className?: string } = {}) {
	const tUi = useTranslations("Common.ui");
	const tChat = useTranslations("Product.chat");
	const { realtimeEnabled, videoEnabled } = useChatFeatureFlags();
	const pathname = usePathname() ?? "/chat";
	const { state: sidebarState, isMobile } = useSidebar();
	const activeRoom = findChatRoomForPath(pathname);
	const collapsed = sidebarState === "collapsed" && !isMobile;
	const activeLabel = tUi(`chatRooms.${CHAT_ROOM_LABEL_KEYS[activeRoom.id]}` as never);

	return (
		<div className={cn("px-2 py-1.5", className)}>
			<DropdownMenu>
				<Tooltip>
					<TooltipTrigger asChild>
						<DropdownMenuTrigger render={<Button
								variant="ghost"
								className="relative h-8 w-full min-w-0 justify-start gap-0 overflow-hidden rounded-md px-2 text-sm font-medium group-data-[state=collapsed]:rounded-full"
								aria-label={activeLabel} />}>

								<ChatRoomIcon roomId={activeRoom.id} className="h-4 w-4 shrink-0" />
								<span className="ml-2 inline-flex min-w-0 items-center gap-2 whitespace-nowrap group-data-[collapsible=icon]:hidden">
									<span className="truncate">
										{activeLabel}
									</span>
									{activeRoom.beta ? (
										<Badge
											variant="outline"
										className="h-4 rounded-[4px]! px-1.5 text-[10px] font-medium"
										>
											{tUi("status.beta")}
										</Badge>
									) : null}
								</span>
								<ChevronsUpDown className="absolute right-2 h-4 w-4 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" />

						</DropdownMenuTrigger>
					</TooltipTrigger>
					<TooltipContent
						side="right"
						align="center"
						sideOffset={10}
						hidden={!collapsed || isMobile}
					>
						{activeLabel}
					</TooltipContent>
				</Tooltip>
				<DropdownMenuContent
					side={collapsed ? "right" : "bottom"}
					align="start"
					sideOffset={8}
					className={cn(
						"z-[90] max-h-[min(70vh,640px)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md [&_[data-slot=dropdown-menu-item]]:rounded-md",
						collapsed && "w-64",
					)}
				>
					{chatRoomsByGroup().map(({ group, rooms }, groupIndex) => (
						<Fragment key={group}>
							{groupIndex > 0 ? <DropdownMenuSeparator /> : null}
							<DropdownMenuGroup>
								<DropdownMenuLabel className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
									{tUi(`chatRooms.groups.${CHAT_ROOM_GROUP_LABEL_KEYS[group]}` as never)}
								</DropdownMenuLabel>
								{rooms.map((room) => {
									const active = isChatRoomActive(pathname, room.route);
									const { disabled, comingSoon } = getChatRoomAvailability(room, { realtimeEnabled, videoEnabled });
									const label = tUi(`chatRooms.${CHAT_ROOM_LABEL_KEYS[room.id]}` as never);
									const description = tChat(CHAT_ROOM_DESCRIPTION_KEYS[room.id] as never);
									if (disabled) {
										return (
											<Tooltip key={room.id}>
												<TooltipTrigger asChild>
													<div>
														<DropdownMenuItem
															disabled
															className="cursor-not-allowed items-start gap-2 py-2 opacity-60"
														>
															<ChatRoomIcon roomId={room.id} className="mt-0.5 h-4 w-4 shrink-0" />
															<span className="flex min-w-0 flex-1 flex-col">
																<span className="flex items-center gap-2">
																	<span className="truncate">{label}</span>
																	{comingSoon ? (
																		<Badge
																			variant="outline"
																			className="ml-auto h-4 rounded-[4px]! px-1.5 text-[10px] font-medium"
																		>
																			{tUi("status.comingSoon")}
																		</Badge>
																	) : null}
																</span>
																<span className="line-clamp-2 text-xs font-normal text-muted-foreground">
																	{description}
																</span>
															</span>
														</DropdownMenuItem>
													</div>
												</TooltipTrigger>
												<TooltipContent side="right" align="center">
													{tUi("status.comingSoon")}
												</TooltipContent>
											</Tooltip>
										);
									}
									return (
										<DropdownMenuItem
											key={room.id}
											className={cn("items-start gap-2 py-2", active ? "bg-muted" : "")}
											render={<Link href={room.route} aria-current={active ? "page" : undefined} className="flex items-start gap-2" />}
										>

												<ChatRoomIcon roomId={room.id} className="mt-0.5 h-4 w-4 shrink-0" />
												<span className="flex min-w-0 flex-1 flex-col">
													<span className="flex items-center gap-2">
														<span className="truncate">{label}</span>
														{room.beta ? (
															<Badge variant="outline" className="ml-auto h-4 rounded-[4px]! px-1.5 text-[10px] font-medium">
																{tUi("status.beta")}
															</Badge>
														) : null}
													</span>
													<span className="line-clamp-2 text-xs font-normal text-muted-foreground">
														{description}
													</span>
												</span>

										</DropdownMenuItem>
									);
								})}
							</DropdownMenuGroup>
						</Fragment>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
