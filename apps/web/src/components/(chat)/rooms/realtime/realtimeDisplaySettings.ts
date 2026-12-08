// Realtime room display settings (orb, system prompt, thinking level, translate language) and their stored copy.
import { chatLocalStorage } from "@/lib/chat/userStorage";
import type {
	RealtimeOrbMode,
	GoogleThinkingLevel,
	RealtimeDisplaySettings,
} from "./realtimeTypes";
import { DEFAULT_LIVE_TRANSLATE_LANGUAGE } from "./googleLiveModels";

export const REALTIME_DISPLAY_SETTINGS_STORAGE_KEY = "ai-stats:chat:realtime:display";

export const DEFAULT_REALTIME_DISPLAY_SETTINGS: RealtimeDisplaySettings = {
	orbMode: "simple",
	systemPrompt: "",
	thinkingLevel: "low",
	targetLanguage: DEFAULT_LIVE_TRANSLATE_LANGUAGE,
	echoTargetLanguage: false,
};

export function isRealtimeOrbMode(value: unknown): value is RealtimeOrbMode {
	return value === "simple" || value === "persona" || value === "off";
}

export function isGoogleThinkingLevel(value: unknown): value is GoogleThinkingLevel {
	return value === "minimal" || value === "low" || value === "medium" || value === "high";
}

const LANGUAGE_CODE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function readThinkingLevelByModel(value: unknown): Record<string, GoogleThinkingLevel> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>)
			.filter((entry): entry is [string, GoogleThinkingLevel] => entry[0].length <= 160 && isGoogleThinkingLevel(entry[1])),
	);
}

export function readRealtimeDisplaySettings(): RealtimeDisplaySettings {
	if (typeof window === "undefined") return DEFAULT_REALTIME_DISPLAY_SETTINGS;
	try {
		const raw = chatLocalStorage.getItem(REALTIME_DISPLAY_SETTINGS_STORAGE_KEY);
		if (!raw) return DEFAULT_REALTIME_DISPLAY_SETTINGS;
		const parsed = JSON.parse(raw) as Partial<RealtimeDisplaySettings> & {
			showPersonaOrb?: boolean;
		};
		const shared = {
			systemPrompt: typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : "",
			thinkingLevel: isGoogleThinkingLevel(parsed.thinkingLevel)
				? parsed.thinkingLevel
				: DEFAULT_REALTIME_DISPLAY_SETTINGS.thinkingLevel,
			thinkingLevelByModel: readThinkingLevelByModel(parsed.thinkingLevelByModel),
			targetLanguage: typeof parsed.targetLanguage === "string" && LANGUAGE_CODE.test(parsed.targetLanguage)
				? parsed.targetLanguage
				: DEFAULT_REALTIME_DISPLAY_SETTINGS.targetLanguage,
			echoTargetLanguage: parsed.echoTargetLanguage === true,
		};
		if (isRealtimeOrbMode(parsed.orbMode)) return { orbMode: parsed.orbMode, ...shared };
		if (parsed.showPersonaOrb === false) return { orbMode: "off", ...shared };
		return { orbMode: DEFAULT_REALTIME_DISPLAY_SETTINGS.orbMode, ...shared };
	} catch {
		return DEFAULT_REALTIME_DISPLAY_SETTINGS;
	}
}
