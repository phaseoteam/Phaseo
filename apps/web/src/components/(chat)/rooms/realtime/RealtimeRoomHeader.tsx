// Realtime room header: sidebar toggle, model and voice pickers, code export and settings.
import { useTranslations } from "@/i18n/react";
import { PanelLeftClose, PanelLeftOpen, Settings } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RoomSdkExport } from "@/components/(chat)/RoomSdkExport";
import type { RealtimeVoiceOption, RealtimeModel, SetState } from "./realtimeTypes";
import { RealtimeModelSelector } from "./RealtimeModelSelector";
import type { VoiceLibrary } from "./realtimeVoiceLibrary";
import { RealtimeVoiceSelector } from "./RealtimeVoiceSelector";
import { RealtimeTranslateLanguageSelector } from "./RealtimeTranslateLanguageSelector";

type RealtimeRoomHeaderProps = {
	embedded?: boolean;
	realtimeModels: RealtimeModel[];
	selectedModel: RealtimeModel | null;
	setSelectedModelId: SetState<string | null>;
	sessionActive: boolean;
	selectedVoiceOptions: RealtimeVoiceOption[];
	selectedVoice: RealtimeVoiceOption | null;
	selectedVoiceId: string;
	setSelectedVoiceId: SetState<string>;
	setSettingsOpen: SetState<boolean>;
	voiceLibrary: VoiceLibrary | false;
	/** Live Translate models: the language being spoken. */
	translation: { targetLanguage: string } | null;
	onTargetLanguageChange: (targetLanguage: string) => void;
};

export function RealtimeRoomHeader({
	embedded,
	realtimeModels,
	selectedModel,
	setSelectedModelId,
	sessionActive,
	selectedVoiceOptions,
	selectedVoice,
	selectedVoiceId,
	setSelectedVoiceId,
	setSettingsOpen,
	voiceLibrary,
	translation,
	onTargetLanguageChange,
}: RealtimeRoomHeaderProps) {
	const t = useTranslations("Product.chatRooms");
	const { toggleSidebar, state: sidebarState } = useSidebar();
	return (
		<header className={embedded ? "border-b px-2 py-1" : "border-b border-border px-3 py-3 md:px-5"}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-center gap-1">
					{!embedded ? <Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="icon"
								className="-ml-1 h-8 w-8"
								onClick={toggleSidebar}
								aria-label={sidebarState === "expanded" ? t("collapseSidebar") : t("openSidebar")}
							>
								{sidebarState === "expanded" ? (
									<PanelLeftClose className="h-4 w-4" />
								) : (
									<PanelLeftOpen className="h-4 w-4" />
								)}
							</Button>
						</TooltipTrigger>
						<TooltipContent
							side={sidebarState === "collapsed" ? "right" : "bottom"}
							align="center"
							sideOffset={8}
						>
							{t("toggleSidebar")}
						</TooltipContent>
					</Tooltip> : null}
					{!embedded ? <RealtimeModelSelector
						models={realtimeModels}
						selectedModel={selectedModel}
						onSelectModel={setSelectedModelId}
						disabled={sessionActive}
					/> : null}
					{translation ? (
						<RealtimeTranslateLanguageSelector
							value={translation.targetLanguage}
							onChange={onTargetLanguageChange}
							disabled={sessionActive}
						/>
					) : null}
					<RealtimeVoiceSelector
						key={selectedModel?.id}
						voices={selectedVoiceOptions}
						selectedVoiceId={selectedVoice?.id ?? selectedVoiceId}
						onSelectVoice={setSelectedVoiceId}
						disabled={sessionActive || !selectedModel}
						library={voiceLibrary}
						allowSpeakerVoice={translation != null}
					/>
					{!embedded && <Badge variant="outline" className="hidden text-[10px] uppercase sm:inline-flex">
						{t("voiceBeta")}
					</Badge>}
				</div>
				<div className="flex items-center gap-1">
					<RoomSdkExport />
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								className="h-8 w-8"
								aria-label={t("realtimeSettings")}
								onClick={() => setSettingsOpen(true)}
							>
								<Settings className="h-4 w-4" />
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("settings")}</TooltipContent>
					</Tooltip>
				</div>
			</div>
		</header>
	);
}
