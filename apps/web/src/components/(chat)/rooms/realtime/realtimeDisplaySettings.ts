// Realtime room display settings (orb, system prompt, thinking level) and their stored copy.
import { chatLocalStorage } from "@/lib/chat/userStorage";
import type {
	RealtimeOrbMode,
	GoogleThinkingLevel,
	RealtimeDisplaySettings,
} from "./realtimeTypes";

export const REALTIME_DISPLAY_SETTINGS_STORAGE_KEY = "ai-stats:chat:realtime:display";

export const DEFAULT_REALTIME_DISPLAY_SETTINGS: RealtimeDisplaySettings = {
	orbMode: "simple",
	systemPrompt: "",
	thinkingLevel: "low",
};

export function isRealtimeOrbMode(value: unknown): value is RealtimeOrbMode {
	return value === "simple" || value === "persona" || value === "off";
}

export function isGoogleThinkingLevel(value: unknown): value is GoogleThinkingLevel {
	return value === "low" || value === "medium" || value === "high";
}

export function readRealtimeDisplaySettings(): RealtimeDisplaySettings {
	if (typeof window === "undefined") return DEFAULT_REALTIME_DISPLAY_SETTINGS;
	try {
		const raw = chatLocalStorage.getItem(REALTIME_DISPLAY_SETTINGS_STORAGE_KEY);
		if (!raw) return DEFAULT_REALTIME_DISPLAY_SETTINGS;
		const parsed = JSON.parse(raw) as Partial<RealtimeDisplaySettings> & {
			showPersonaOrb?: boolean;
		};
		const systemPrompt =
			typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : "";
		const thinkingLevel = isGoogleThinkingLevel(parsed.thinkingLevel)
			? parsed.thinkingLevel
			: DEFAULT_REALTIME_DISPLAY_SETTINGS.thinkingLevel;
		if (isRealtimeOrbMode(parsed.orbMode)) {
			return { orbMode: parsed.orbMode, systemPrompt, thinkingLevel };
		}
		if (parsed.showPersonaOrb === false) {
			return { orbMode: "off", systemPrompt, thinkingLevel };
		}
		return {
			orbMode: DEFAULT_REALTIME_DISPLAY_SETTINGS.orbMode,
			systemPrompt,
			thinkingLevel,
		};
	} catch {
		return DEFAULT_REALTIME_DISPLAY_SETTINGS;
	}
}
