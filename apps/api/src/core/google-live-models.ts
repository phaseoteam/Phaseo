// Per-model rules for Google Live (BidiGenerateContent) models: which thinking
// levels a model accepts, and which models are speech-to-speech translators.

export const GOOGLE_LIVE_THINKING_LEVELS = ["minimal", "low", "medium", "high"] as const;
export type GoogleLiveThinkingLevel = (typeof GOOGLE_LIVE_THINKING_LEVELS)[number];

type ThinkingRule = {
	levels: readonly GoogleLiveThinkingLevel[];
	/** Level sent when the caller sets none; null leaves thinkingConfig out (the model's own default). */
	defaultLevel: GoogleLiveThinkingLevel | null;
};

// Checked against Google on 2026-12-02 with setup-only probes:
// - gemini-4-live: MINIMAL/LOW/MEDIUM/HIGH accepted, XHIGH and any thinkingBudget
//   rejected (1007). Leaving thinkingConfig out is the fast default (same as MINIMAL).
// - gemini-3.8-live-extended-thinking: LOW/MEDIUM/HIGH; Google states no default, so
//   Phaseo sends LOW.
const THINKING_RULES: Record<string, ThinkingRule> = {
	"gemini-3.8-live-extended-thinking": { levels: ["low", "medium", "high"], defaultLevel: "low" },
	"gemini-4-live": { levels: ["minimal", "low", "medium", "high"], defaultLevel: null },
};

function bareModel(model: string | null | undefined): string {
	return String(model ?? "").trim().replace(/^models\//, "").replace(/^google\//, "");
}

export function googleLiveThinkingRule(model: string | null | undefined): ThinkingRule | null {
	return THINKING_RULES[bareModel(model)] ?? null;
}

export function isGoogleLiveThinkingLevel(value: unknown): value is GoogleLiveThinkingLevel {
	return typeof value === "string" && (GOOGLE_LIVE_THINKING_LEVELS as readonly string[]).includes(value);
}

/**
 * The thinking level to send for a session, or null to leave thinkingConfig out.
 * A requested level the model doesn't accept is an error, not silently dropped.
 */
export function resolveGoogleLiveThinkingLevel(
	model: string | null | undefined,
	requested: GoogleLiveThinkingLevel | null | undefined,
): GoogleLiveThinkingLevel | null {
	const rule = googleLiveThinkingRule(model);
	if (!rule) {
		if (requested) throw new Error("realtime_thinking_level_not_supported");
		return null;
	}
	if (requested && !rule.levels.includes(requested)) throw new Error("realtime_thinking_level_not_supported");
	return requested ?? rule.defaultLevel;
}

/** Speech-to-speech translation models, configured with translationConfig instead of a voice-agent setup. */
export function isGoogleLiveTranslateModel(model: string | null | undefined): boolean {
	return /^gemini-[\d.]+-live-translate(?:-preview)?$/.test(bareModel(model));
}

export type GoogleLiveTranslation = {
	/** BCP-47 code of the language to speak, for example "es" or "pt-BR". */
	targetLanguageCode: string;
	/** Also speak (repeat) input that is already in the target language. */
	echoTargetLanguage?: boolean;
};

// Loose BCP-47 shape check; Google validates the code itself and closes with 1007 on a bad one.
const BCP47 = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export function normalizeGoogleLiveTranslation(value: unknown): GoogleLiveTranslation | null {
	if (!value || typeof value !== "object") return null;
	const record = value as Record<string, unknown>;
	const code = typeof record.target_language_code === "string"
		? record.target_language_code.trim()
		: typeof record.targetLanguageCode === "string"
			? record.targetLanguageCode.trim()
			: "";
	if (!code || code.length > 35 || !BCP47.test(code)) return null;
	const echo = record.echo_target_language ?? record.echoTargetLanguage;
	return { targetLanguageCode: code, ...(typeof echo === "boolean" ? { echoTargetLanguage: echo } : {}) };
}
