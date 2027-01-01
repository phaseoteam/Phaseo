// Council sidebar: new and search actions plus the list of stored runs, with multi-select delete.
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { useTranslations } from "@/i18n/react";
import { Check, Clock3, Search, SquarePen, Trash2 } from "lucide-react";
import { ChatRoomSwitcher } from "@/components/(chat)/ChatRoomSwitcher";
import {
	CHAT_SIDEBAR_ACTIONS_CLASS,
	CHAT_SIDEBAR_HISTORY_GROUP_CLASS,
} from "@/components/(chat)/chatSidebarStyles";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "@/components/ui/sidebar";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import { cn } from "@/lib/utils";
import type { SetState } from "./councilTypes";
import type { CouncilRunActions } from "./useCouncilRunActions";
import type { CouncilRunView } from "./useCouncilRunView";

type CouncilRunSidebarProps = {
	runs: ExperimentsCouncilRunRecord[];
	selectedRunId: number | null;
	routeBasePath: string;
	translatedStatus: CouncilRunView["translatedStatus"];
	openRunById: CouncilRunActions["openRunById"];
	setSearchOpen: SetState<boolean>;
	runEdit: {
		runEditMode: boolean;
		setRunEditMode: SetState<boolean>;
		selectedRunIds: Set<number>;
		setSelectedRunIds: SetState<Set<number>>;
		toggleRunSelection: CouncilRunActions["toggleRunSelection"];
		deleteSelectedRuns: CouncilRunActions["deleteSelectedRuns"];
	};
};

export function CouncilRunSidebar({
	runs,
	selectedRunId,
	routeBasePath,
	translatedStatus,
	openRunById,
	setSearchOpen,
	runEdit,
}: CouncilRunSidebarProps) {
	const formatRunTime = useDisplayFormatters().dateTime;
	const t = useTranslations("Product.experimentsCouncil");
	const {
		runEditMode,
		setRunEditMode,
		selectedRunIds,
		setSelectedRunIds,
		toggleRunSelection,
		deleteSelectedRuns,
	} = runEdit;
	return (
		<Sidebar className="h-full min-h-0 bg-background" layout="inline">
			<SidebarHeader className="h-[57px] gap-0 border-b border-border px-0 py-0">
				<div className="flex h-full min-w-0 items-center px-0">
					{routeBasePath === "/chat/fusion" ? (
						<ChatRoomSwitcher className="min-w-0 flex-1" />
					) : null}
				</div>
			</SidebarHeader>
			<SidebarContent className="min-h-0 gap-0 overflow-hidden">
			<div data-chat-sidebar-actions="true" className={CHAT_SIDEBAR_ACTIONS_CLASS}>
				<Button
					variant="ghost"
					className="h-8 w-full justify-start gap-2 px-2 text-sm font-medium"
					onClick={() => {
						openRunById(null);
					}}
					aria-label={t("newFusion")}
				>
					<SquarePen className="h-4 w-4 shrink-0" />
					{t("newFusion")}
				</Button>
				<Button
					variant="ghost"
					className="h-8 w-full justify-start gap-2 px-2 text-sm font-medium"
					onClick={() => setSearchOpen(true)}
					aria-label={t("searchFusions")}
				>
					<Search className="h-4 w-4 shrink-0" />
					{t("searchFusions")}
				</Button>
			</div>
				<SidebarGroup className={cn("flex min-h-0 flex-1", CHAT_SIDEBAR_HISTORY_GROUP_CLASS)}>
					<div className="flex h-8 items-center justify-between px-2">
						<SidebarGroupLabel className="px-0">{t("recentFusions")}</SidebarGroupLabel>
						{runs.length > 0 ? (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
								onClick={() => {
									setRunEditMode((current) => !current);
									setSelectedRunIds(new Set());
								}}
							>
								{runEditMode ? t("done") : t("edit")}
							</Button>
						) : null}
					</div>
					{runEditMode ? (
						<div className="mx-2 mb-1 flex h-8 items-center rounded-md border border-border/70 bg-muted/25 p-0.5">
							<Button
								type="button"
								variant="destructive"
								size="sm"
								className="h-7 w-full px-1.5 text-xs"
								disabled={selectedRunIds.size === 0}
								onClick={() => void deleteSelectedRuns()}
							>
								<Trash2 className="mr-1 h-3.5 w-3.5" />
								{t("deleteSelectedRuns", { count: selectedRunIds.size })}
							</Button>
						</div>
					) : null}
					<SidebarGroupContent className="flex min-h-0 flex-1">
						<ScrollArea className="min-h-0 flex-1 pr-2">
							<SidebarMenu className="space-y-1">
								{runs.length === 0 ? (
									<li>
										<Empty size="compact" className="rounded-md border border-dashed border-border/80">
											<EmptyHeader>
												<EmptyDescription>{t("noStoredRuns")}</EmptyDescription>
											</EmptyHeader>
										</Empty>
									</li>
								) : (
									runs.map((run) => (
										<SidebarMenuItem key={run.id}>
											<SidebarMenuButton
												isActive={run.id != null && (runEditMode ? selectedRunIds.has(run.id) : run.id === selectedRunId)}
												onClick={() => {
													if (run.id == null) return;
													if (runEditMode) toggleRunSelection(run.id);
													else openRunById(run.id);
												}}
												className="h-auto gap-2 rounded-md py-2"
											>
												{runEditMode ? (
													<span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", run.id != null && selectedRunIds.has(run.id) ? "border-primary bg-primary text-primary-foreground" : "border-border text-transparent")}>
														<Check className="h-3 w-3" />
													</span>
												) : null}
												<div className="w-full space-y-1">
													<p className="line-clamp-2 text-xs font-medium leading-4">{run.originalPrompt}</p>
													<div className="flex items-center justify-between text-[10px] text-muted-foreground">
														<span className="inline-flex items-center gap-1">
															<Clock3 className="h-3 w-3" />
															{formatRunTime(run.createdAt)}
														</span>
								<span>{translatedStatus(run.status)}</span>
													</div>
												</div>
											</SidebarMenuButton>
										</SidebarMenuItem>
									))
								)}
							</SidebarMenu>
						</ScrollArea>
					</SidebarGroupContent>
				</SidebarGroup>
			</SidebarContent>
		</Sidebar>
	);
}
