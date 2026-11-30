// Start and stop controls for a realtime session.
import { useTranslations } from "@/i18n/react";
import { Mic, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RoomComposerFooter, RoomComposerSurface } from "@/components/(chat)/RoomComposer";
import type { RealtimeModel } from "./realtimeTypes";
import type { RealtimeSessionLifecycle } from "./useRealtimeSessionLifecycle";

type RealtimeSessionControlsProps = {
	sessionActive: boolean;
	isFinishing: boolean;
	canStartSession: boolean;
	selectedModel: RealtimeModel | null;
	requestStopSession: RealtimeSessionLifecycle["requestStopSession"];
	startSession: () => Promise<void>;
};

export function RealtimeSessionControls({
	sessionActive,
	isFinishing,
	canStartSession,
	selectedModel,
	requestStopSession,
	startSession,
}: RealtimeSessionControlsProps) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	return (
		<RoomComposerFooter>
			<div className="mx-auto w-full max-w-3xl">
				<RoomComposerSurface className="p-1">
				{sessionActive ? (
					<Button
						type="button"
						variant="destructive"
						className="h-11 w-full"
						onClick={() => requestStopSession("cancelled")}
						disabled={isFinishing}
					>
						<Square className="h-4 w-4" />
						{isFinishing ? tCopy("finishing") : tCopy("stopSession")}
					</Button>
				) : (
					<Button
						type="button"
						className="h-11 w-full"
						onClick={startSession}
						disabled={!canStartSession}
					>
						<Mic className="h-4 w-4" />
						{selectedModel ? tCopy("startSession") : tCopy("selectModelStart")}
					</Button>
				)}
				</RoomComposerSurface>
			</div>
		</RoomComposerFooter>
	);
}
