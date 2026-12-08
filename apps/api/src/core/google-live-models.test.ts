import { describe, expect, it } from "vitest";
import {
	googleLiveThinkingRule,
	isGoogleLiveTranslateModel,
	normalizeGoogleLiveTranslation,
	resolveGoogleLiveThinkingLevel,
} from "./google-live-models";

describe("google live model rules", () => {
	it("knows which models take thinking levels", () => {
		expect(googleLiveThinkingRule("google/gemini-4-live")?.levels).toEqual(["minimal", "low", "medium", "high"]);
		expect(googleLiveThinkingRule("models/gemini-3.8-live-extended-thinking")?.levels).toEqual(["low", "medium", "high"]);
		expect(googleLiveThinkingRule("gemini-3.8-live")).toBeNull();
		expect(googleLiveThinkingRule("gemini-4-live-translate")).toBeNull();
	});

	it("resolves defaults: none for Gemini 4 Live, low for 3.8 Extended Thinking", () => {
		expect(resolveGoogleLiveThinkingLevel("gemini-4-live", null)).toBeNull();
		expect(resolveGoogleLiveThinkingLevel("gemini-4-live", "high")).toBe("high");
		expect(resolveGoogleLiveThinkingLevel("gemini-3.8-live-extended-thinking", null)).toBe("low");
		expect(resolveGoogleLiveThinkingLevel("gemini-3.8-live", null)).toBeNull();
	});

	it("rejects a level the model doesn't accept", () => {
		expect(() => resolveGoogleLiveThinkingLevel("gemini-3.8-live-extended-thinking", "minimal")).toThrow("realtime_thinking_level_not_supported");
		expect(() => resolveGoogleLiveThinkingLevel("gemini-3.8-live", "low")).toThrow("realtime_thinking_level_not_supported");
	});

	it("detects Live Translate models", () => {
		expect(isGoogleLiveTranslateModel("google/gemini-4-live-translate")).toBe(true);
		expect(isGoogleLiveTranslateModel("gemini-3.5-live-translate-preview")).toBe(true);
		expect(isGoogleLiveTranslateModel("gemini-4-live")).toBe(false);
		expect(isGoogleLiveTranslateModel("gemini-3.8-live")).toBe(false);
	});

	it("normalizes stored translation settings and drops bad codes", () => {
		expect(normalizeGoogleLiveTranslation({ target_language_code: "pt-BR", echo_target_language: false }))
			.toEqual({ targetLanguageCode: "pt-BR", echoTargetLanguage: false });
		expect(normalizeGoogleLiveTranslation({ target_language_code: "es" })).toEqual({ targetLanguageCode: "es" });
		expect(normalizeGoogleLiveTranslation({ target_language_code: "not a code" })).toBeNull();
		expect(normalizeGoogleLiveTranslation(null)).toBeNull();
	});
});
