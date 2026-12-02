// Google Live model rules for the realtime room: thinking levels per model and
// Live Translate detection. Mirrors apps/api/src/core/google-live-models.ts.
import type { GoogleThinkingLevel } from "./realtimeTypes";

type ThinkingRule = { levels: readonly GoogleThinkingLevel[]; defaultLevel: GoogleThinkingLevel };

const THINKING_RULES: Record<string, ThinkingRule> = {
	"gemini-3.8-live-extended-thinking": { levels: ["low", "medium", "high"], defaultLevel: "low" },
	// Minimal is Gemini 4 Live's fast default; low to high reason in the background while it talks.
	"gemini-4-live": { levels: ["minimal", "low", "medium", "high"], defaultLevel: "minimal" },
};

function bareGoogleModel(model: string | null | undefined): string {
	return String(model ?? "").trim().replace(/^models\//, "").replace(/^google\//, "");
}

export function googleLiveThinkingRule(model: string | null | undefined): ThinkingRule | null {
	return THINKING_RULES[bareGoogleModel(model)] ?? null;
}

export function googleThinkingModelKey(model: string | null | undefined): string {
	return bareGoogleModel(model);
}

/**
 * The level chosen for this model when it accepts it, otherwise the model's default
 * (Gemini 4 Live starts in its fast mode); null for models without thinking levels.
 * `legacy` is the old room-wide setting, only honoured for Gemini 3.8 Extended Thinking.
 */
export function effectiveGoogleThinkingLevel(
	model: string | null | undefined,
	byModel: Record<string, GoogleThinkingLevel> | null | undefined,
	legacy?: GoogleThinkingLevel | null,
): GoogleThinkingLevel | null {
	const rule = googleLiveThinkingRule(model);
	if (!rule) return null;
	const key = bareGoogleModel(model);
	const chosen = byModel?.[key] ?? (key === "gemini-3.8-live-extended-thinking" ? legacy : null);
	return chosen && rule.levels.includes(chosen) ? chosen : rule.defaultLevel;
}

export function isGoogleLiveTranslateModel(model: string | null | undefined): boolean {
	return /^gemini-[\d.]+-live-translate(?:-preview)?$/.test(bareGoogleModel(model));
}

/** Models whose full preset voice library (2,000+ voices) is offered in the picker. */
export function usesGoogleVoiceLibrary(model: string | null | undefined): boolean {
	const bare = bareGoogleModel(model);
	return bare === "gemini-4-live" || bare === "gemini-4-live-translate";
}

// Target languages offered in the room (Google supports 70+; any BCP-47 code works through the API).
// Names come from Intl.DisplayNames in the viewer's locale.
export const LIVE_TRANSLATE_LANGUAGES: readonly string[] = [
	"en-US",
	"en-GB",
	"es",
	"es-419",
	"fr",
	"de",
	"it",
	"pt-BR",
	"pt-PT",
	"nl",
	"pl",
	"sv",
	"da",
	"nb",
	"fi",
	"cs",
	"ro",
	"hu",
	"el",
	"uk",
	"ru",
	"tr",
	"ar",
	"he",
	"fa",
	"hi",
	"bn",
	"ta",
	"te",
	"mr",
	"ur",
	"id",
	"ms",
	"th",
	"vi",
	"fil",
	"ja",
	"ko",
	"zh-CN",
	"zh-TW",
	"sw",
];

export function liveTranslateLanguageName(code: string, locale: string): string {
	try {
		return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
	} catch {
		return code;
	}
}

export const DEFAULT_LIVE_TRANSLATE_LANGUAGE = "es";
