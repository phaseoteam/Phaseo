import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { Check, ChevronDown, Search, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { RealtimeVoiceOption } from "./realtimeTypes";
import { REALTIME_VOICE_DESCRIPTION_KEYS } from "./realtimeCatalog";
import { liveTranslateLanguageName } from "./googleLiveModels";
import {
	filterLibraryVoices,
	libraryLanguages,
	loadGoogleVoiceLibrary,
	type LibraryVoice,
	type VoiceLibrary,
	MUSE_DEFAULT_VOICE,
	MUSE_VOICES,
} from "./realtimeVoiceLibrary";

// Rendering every one of 2,000+ rows at once makes the popover slow to open.
const LIBRARY_RESULT_LIMIT = 150;
const ALL_LANGUAGES = "__all__";

export function RealtimeVoiceSelector({
	voices: options,
	selectedVoiceId,
	onSelectVoice,
	disabled,
	library = false,
	allowSpeakerVoice = false,
}: {
	voices: RealtimeVoiceOption[];
	selectedVoiceId: string;
	onSelectVoice: (voiceId: string) => void;
	disabled: boolean;
	library?: VoiceLibrary | false;
	/** Live Translate: an empty selection keeps the speaker's own voice. */
	allowSpeakerVoice?: boolean;
}) {
	// Pin the default above the searchable presets, as with Google?s classic voices.
	const voices = useMemo(
		() => library === "muse" ? options.filter((voice) => voice.id === MUSE_DEFAULT_VOICE) : options,
		[library, options],
	);
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const t = useTranslations("Product.chatRooms");
	const locale = useLocale();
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
	const genderLabel = (gender?: string) =>
		gender === "female" ? tCopy("feminine") : gender === "male" ? tCopy("masculine") : gender === "neutral" ? tCopy("voiceNeutral") : null;

	const [open, setOpen] = useState(false);
	const [googleVoices, setGoogleVoices] = useState<LibraryVoice[] | null>(null);
	const tTrait = useTranslations("Product.chatRooms.museVoiceTraits");
	const libraryVoices = useMemo(() => {
		if (library !== "muse") return googleVoices;
		const list = new Intl.ListFormat(locale, { type: "unit", style: "short" });
		return MUSE_VOICES.map(({ traits, ...voice }) => ({
			...voice,
			style: list.format(traits.map((trait) => tTrait(trait))),
		}));
	}, [library, googleVoices, locale, tTrait]);
	const [libraryFailed, setLibraryFailed] = useState(false);
	const [query, setQuery] = useState("");
	const [language, setLanguage] = useState<string>(ALL_LANGUAGES);

	useEffect(() => {
		if (disabled) setOpen(false);
	}, [disabled]);

	// Loaded when the picker opens (or a library voice is already selected, to show its name).
	const libraryVoiceSelected = library && selectedVoiceId !== "" && !voices.some((voice) => voice.id === selectedVoiceId);
	useEffect(() => {
		if (library !== "google" || libraryVoices || (!open && !libraryVoiceSelected)) return;
		let cancelled = false;
		setLibraryFailed(false);
		loadGoogleVoiceLibrary()
			.then((loaded) => { if (!cancelled) setGoogleVoices(loaded); })
			.catch(() => { if (!cancelled) setLibraryFailed(true); });
		return () => { cancelled = true; };
	}, [library, libraryVoices, open, libraryVoiceSelected]);

	// Classic voices are listed first; drop their duplicates from the library list.
	const classicNames = useMemo(() => new Set(voices.map((voice) => (voice.label ?? voice.id).toLowerCase())), [voices]);
	const libraryOnly = useMemo(
		() => (libraryVoices ?? []).filter((voice) => language !== ALL_LANGUAGES || !classicNames.has(voice.name.toLowerCase())),
		[libraryVoices, classicNames, language],
	);
	const languages = useMemo(
		() => libraryLanguages(libraryVoices ?? [])
			.map((code) => ({ code, label: liveTranslateLanguageName(code, locale) }))
			.sort((a, b) => a.label.localeCompare(b.label, locale)),
		[libraryVoices, locale],
	);
	const filtering = library && (query.trim() !== "" || language !== ALL_LANGUAGES);
	const matches = useMemo(
		() => filterLibraryVoices(libraryOnly, { query, language: language === ALL_LANGUAGES ? null : language }),
		[libraryOnly, query, language],
	);
	const matchingClassics = useMemo(() => {
		if (!filtering) return voices;
		if (language !== ALL_LANGUAGES) return [];
		const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		return voices.filter((voice) => {
			const haystack = `${voice.label ?? ""} ${voice.id} ${voice.description ?? ""}`.toLowerCase();
			return words.every((word) => haystack.includes(word));
		});
	}, [voices, filtering, query, language]);

	const selectedClassic = voices.find((voice) => voice.id === selectedVoiceId) ?? null;
	const selectedLibrary = libraryVoices?.find((voice) => voice.id === selectedVoiceId) ?? null;
	const speakerVoiceSelected = allowSpeakerVoice && selectedVoiceId === "";
	const triggerLabel = speakerVoiceSelected
		? tCopy("speakerVoice")
		: selectedClassic
			? selectedClassic.label ?? selectedClassic.id
			: selectedLibrary?.name ?? (selectedVoiceId || voices[0]?.label || voices[0]?.id || t("voice"));

	const choose = (voiceId: string) => {
		onSelectVoice(voiceId);
		setOpen(false);
	};

	const row = (key: string, selected: boolean, title: string, subtitle: string | null, onClick: () => void) => (
		<button
			key={key}
			type="button"
			aria-pressed={selected}
			className={cn(
				"flex w-full items-center gap-3 rounded-md px-3 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
				selected && "bg-muted",
			)}
			onClick={onClick}
		>
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm font-medium">{title}</span>
				{subtitle ? (
					<span className="line-clamp-2 block text-xs leading-snug text-muted-foreground">{subtitle}</span>
				) : null}
			</span>
			{selected ? (
				<Check className="h-4 w-4 shrink-0 text-foreground/70" />
			) : (
				<span className="h-4 w-4 shrink-0" aria-hidden="true" />
			)}
		</button>
	);

	const classicRows = matchingClassics.map((voice) => {
		const descriptionKey = voice.description
			? REALTIME_VOICE_DESCRIPTION_KEYS[voice.description as keyof typeof REALTIME_VOICE_DESCRIPTION_KEYS]
			: undefined;
		return row(
			voice.id,
			voice.id === selectedVoiceId,
			voice.label ?? voice.id,
			voice.description ? (descriptionKey ? t(descriptionKey) : localizeVoiceProfile(voice.description)) : null,
			() => choose(voice.id),
		);
	});

	const shownLibrary = library === "muse" ? matches : matches.slice(0, LIBRARY_RESULT_LIMIT);
	const libraryRows = shownLibrary.map((voice) => {
		const details = [
			liveTranslateLanguageName(voice.language, locale),
			genderLabel(voice.gender),
			voice.style,
		].filter(Boolean).join(", ");
		return row(voice.id, voice.id === selectedVoiceId, voice.name, details, () => choose(voice.id));
	});

	const list = (
		<div className="space-y-1 p-1">
			{allowSpeakerVoice && !filtering
				? row("speaker", speakerVoiceSelected, tCopy("speakerVoice"), tCopy("speakerVoiceDescription"), () => choose(""))
				: null}
			{classicRows}
			{library ? (
				libraryFailed ? (
					<p className="px-3 py-2 text-xs text-muted-foreground">{tCopy("voicesLoadFailed")}</p>
				) : !libraryVoices ? (
					<p className="px-3 py-2 text-xs text-muted-foreground">{tCopy("loadingVoices")}</p>
				) : (
					<>
						{libraryRows}
						{matches.length === 0 && classicRows.length === 0 ? (
							<p className="px-3 py-2 text-xs text-muted-foreground">{tCopy("noVoicesMatch")}</p>
						) : null}
						{matches.length > shownLibrary.length ? (
							<p className="px-3 py-2 text-xs text-muted-foreground">
								{tCopy("moreVoicesHint", { count: LIBRARY_RESULT_LIMIT })}
							</p>
						) : null}
					</>
				)
			) : null}
		</div>
	);

	const scrollable = Boolean(library) || allowSpeakerVoice || voices.length > 8;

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
						<span className="truncate">{triggerLabel}</span>
					</span>
					<ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				sideOffset={8}
				className={cn("gap-0 rounded-md p-1", library ? "w-80" : "w-64")}
			>
				{library ? (
					<div className="grid gap-2 border-b border-border p-2">
						<div className="relative">
							<Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								placeholder={tCopy("searchVoices")}
								aria-label={tCopy("searchVoices")}
								className="h-8 pl-7 text-xs"
							/>
						</div>
						<div className="flex items-center justify-between gap-2">
							{/* Native select: a nested popup inside this popover would dismiss it. */}
							<select
								value={language}
								onChange={(event) => setLanguage(event.target.value)}
								disabled={!libraryVoices}
								aria-label={tCopy("allLanguages")}
								className="h-8 w-[180px] rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
							>
								<option value={ALL_LANGUAGES}>{tCopy("allLanguages")}</option>
								{languages.map((option) => (
									<option key={option.code} value={option.code}>
										{option.label}
									</option>
								))}
							</select>
							{libraryVoices ? (
								<span className="shrink-0 text-xs text-muted-foreground">
									{tCopy("voiceLibraryCount", { count: matches.length + matchingClassics.length })}
								</span>
							) : null}
						</div>
					</div>
				) : null}
				{scrollable ? (
					<ScrollArea className="h-80" type="hover">
						{list}
					</ScrollArea>
				) : (
					list
				)}
			</PopoverContent>
		</Popover>
	);
}
