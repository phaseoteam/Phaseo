// Target language picker for Live Translate models in the realtime room header.
import { useMemo } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { LIVE_TRANSLATE_LANGUAGES, liveTranslateLanguageName } from "./googleLiveModels";

const LANGUAGE_CODE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export function RealtimeTranslateLanguageSelector({
	value,
	onChange,
	disabled,
}: {
	value: string;
	onChange: (code: string) => void;
	disabled: boolean;
}) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const locale = useLocale();
	const options = useMemo(() => {
		const codes = LIVE_TRANSLATE_LANGUAGES.includes(value) ? LIVE_TRANSLATE_LANGUAGES : [value, ...LIVE_TRANSLATE_LANGUAGES];
		return codes
			.map((code) => ({ value: code, label: liveTranslateLanguageName(code, locale), description: code }))
			.sort((a, b) => a.label.localeCompare(b.label, locale));
	}, [locale, value]);
	return (
		<SearchableSelect
			label={tCopy("selectTranslateLanguage")}
			placeholder={tCopy("translateTo")}
			value={value}
			options={options}
			// Any BCP-47 code Google supports can be typed in; the gateway validates it.
			allowCustom
			validateCustom={(code) => LANGUAGE_CODE.test(code)}
			onValueChange={(next) => {
				const code = next.trim();
				if (LANGUAGE_CODE.test(code)) onChange(code);
			}}
			disabled={disabled}
			triggerClassName="h-8 w-[168px] text-xs font-normal shadow-none"
		/>
	);
}
