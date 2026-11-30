// Voice picker for the realtime room.
import { useEffect, useState } from "react";
import { useTranslations } from "@/i18n/react";
import { Check, ChevronDown, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { RealtimeVoiceOption } from "./realtimeTypes";
import { REALTIME_VOICE_DESCRIPTION_KEYS } from "./realtimeCatalog";

export function RealtimeVoiceSelector({
	voices,
	selectedVoiceId,
	onSelectVoice,
	disabled,
}: {
	voices: RealtimeVoiceOption[];
	selectedVoiceId: string;
	onSelectVoice: (voiceId: string) => void;
	disabled: boolean;
}) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const t = useTranslations("Product.chatRooms");
	const localizeVoiceProfile = (description: string) => {
		const parts: Record<string, string> = { "English": tCopy("english"), "Portuguese": tCopy("portuguese"), "French": tCopy("french"), "German": tCopy("german"), "Hindi": tCopy("hindi"), "Japanese": tCopy("japanese"), "Korean": tCopy("korean"), "Filipino-influenced": tCopy("filipino"), "Brazilian-influenced": tCopy("brazilian"), "Southern U.S.-influenced": tCopy("southernUs"), "North American-influenced": tCopy("northAmerican"), "Australian-influenced": tCopy("australian"), "Irish-influenced": tCopy("irish"), "British-influenced": tCopy("british"), "Masculine": tCopy("masculine"), "Feminine": tCopy("feminine"), };
		const segments = description.split(" · ");
		// Non-English Live voices are described as "Language · Gender".
		if (segments.length === 2) {
			const [shortLanguage, shortGender] = segments;
			return parts[shortLanguage] && parts[shortGender] ? tCopy("voiceProfileShort", { language: parts[shortLanguage], gender: parts[shortGender] }) : description;
		}
		const [language, style, gender] = segments;
		return parts[language] && parts[style] && parts[gender] ? tCopy("voiceProfile", { language: parts[language], style: parts[style], gender: parts[gender] }) : description;
	};
	const selectedVoice =
		voices.find((voice) => voice.id === selectedVoiceId) ?? voices[0] ?? null;
	const [open, setOpen] = useState(false);

	useEffect(() => {
		if (disabled) setOpen(false);
	}, [disabled]);

	const voiceOptions = (
		<div className="space-y-1 p-1">
			{voices.map((voice) => {
				const selected = voice.id === selectedVoice?.id;
				const descriptionKey = voice.description
					? REALTIME_VOICE_DESCRIPTION_KEYS[
							voice.description as keyof typeof REALTIME_VOICE_DESCRIPTION_KEYS
						]
					: undefined;
				return (
					<button
						key={voice.id}
						type="button"
						aria-pressed={selected}
						className={cn(
							"flex w-full items-center gap-3 rounded-md px-3 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
							selected && "bg-muted",
						)}
						onClick={() => {
							onSelectVoice(voice.id);
							setOpen(false);
						}}
					>
						<span className="min-w-0 flex-1">
							<span className="block truncate text-sm font-medium">
								{voice.label ?? voice.id}
							</span>
							{voice.description ? (
								<span className="block text-xs leading-snug text-muted-foreground">
									{descriptionKey ? t(descriptionKey) : localizeVoiceProfile(voice.description)}
								</span>
							) : null}
						</span>
						{selected ? (
							<Check className="h-4 w-4 shrink-0 text-foreground/70" />
						) : (
							<span className="h-4 w-4 shrink-0" aria-hidden="true" />
						)}
					</button>
				);
			})}
		</div>
	);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					disabled={disabled}
							aria-label={t("selectRealtimeVoice")}
					className="h-8 w-[156px] justify-between gap-1.5 px-2 text-xs font-normal shadow-none hover:bg-muted"
				>
					<span className="flex min-w-0 items-center gap-1.5">
						<Volume2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
						<span className="truncate">
							{selectedVoice?.label ?? selectedVoice?.id ?? t("voice")}
						</span>
					</span>
					<ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				sideOffset={8}
				className="w-64 gap-0 rounded-md p-1"
			>
				{voices.length > 8 ? (
					<ScrollArea className="h-80" type="hover">
						{voiceOptions}
					</ScrollArea>
				) : (
					voiceOptions
				)}
			</PopoverContent>
		</Popover>
	);
}
