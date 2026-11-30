// GPT Live bar for choosing the backend model and opening delegation settings.
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import type { SetState } from "./realtimeTypes";

type RealtimeLiveBackendBarProps = {
	sessionActive: boolean;
	liveBackendModel: string;
	setLiveBackendModel: SetState<string>;
	setSettingsOpen: SetState<boolean>;
};

export function RealtimeLiveBackendBar({
	sessionActive,
	liveBackendModel,
	setLiveBackendModel,
	setSettingsOpen,
}: RealtimeLiveBackendBarProps) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	return (
		<div className="flex shrink-0 flex-wrap items-center gap-3 border-b px-4 py-2 text-sm">
			<span>{tCopy("backendModel")}</span>
			<Select disabled={sessionActive} value={liveBackendModel} onValueChange={setLiveBackendModel}>
				<SelectTrigger aria-label={tCopy("liveBackendModel")}>
					<SelectValue>{liveBackendModel.endsWith("luna") ? "GPT 5.6 Luna" : "GPT 5.6 Terra"}</SelectValue>
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="openai/gpt-5.6-luna">GPT 5.6 Luna</SelectItem>
					<SelectItem value="openai/gpt-5.6-terra">GPT 5.6 Terra</SelectItem>
				</SelectContent>
			</Select>
			<Button variant="ghost" size="sm" onClick={() => setSettingsOpen(true)}>{tCopy("delegationSettings")}</Button>
		</div>
	);
}
