import { describe, expect, it } from "vitest";
import {
	effectiveGoogleThinkingLevel,
	isGoogleLiveTranslateModel,
	liveTranslateLanguageName,
	usesGoogleVoiceLibrary,
} from "./googleLiveModels";
import { filterLibraryVoices } from "./realtimeVoiceLibrary";

describe("realtime Google Live model rules", () => {
	it("uses the stored thinking level only when the model accepts it", () => {
		expect(effectiveGoogleThinkingLevel("google/gemini-4-live", "minimal")).toBe("minimal");
		expect(effectiveGoogleThinkingLevel("gemini-4-live", "high")).toBe("high");
		expect(effectiveGoogleThinkingLevel("gemini-3.8-live-extended-thinking", "minimal")).toBe("low");
		expect(effectiveGoogleThinkingLevel("gemini-4-live", undefined)).toBe("minimal");
		expect(effectiveGoogleThinkingLevel("gemini-3.8-live", "high")).toBeNull();
	});

	it("detects translate models and voice-library models", () => {
		expect(isGoogleLiveTranslateModel("google/gemini-4-live-translate")).toBe(true);
		expect(isGoogleLiveTranslateModel("gemini-4-live")).toBe(false);
		expect(usesGoogleVoiceLibrary("google/gemini-4-live")).toBe(true);
		expect(usesGoogleVoiceLibrary("gemini-3.8-live")).toBe(false);
	});

	it("names languages in the viewer's locale and falls back to the code", () => {
		expect(liveTranslateLanguageName("es", "en-GB")).toBe("Spanish");
		expect(liveTranslateLanguageName("de", "fr-FR")).toBe("allemand");
		expect(liveTranslateLanguageName("x", "en-GB")).toBe("x");
	});

	it("filters the voice library by every search word and by language", () => {
		const voices = [
			{ id: "a", name: "Tutor 1", language: "en-GB", gender: "female", style: "Educational Tutor" },
			{ id: "b", name: "Tutor 2", language: "ja-JP", gender: "male", style: "Educational Tutor" },
			{ id: "c", name: "Advisor 1", language: "en-GB", gender: "male", description: "Calm and warm" },
		];
		expect(filterLibraryVoices(voices, { query: "tutor", language: null }).map((v) => v.id)).toEqual(["a", "b"]);
		expect(filterLibraryVoices(voices, { query: "tutor male", language: null }).map((v) => v.id)).toEqual(["b"]);
		expect(filterLibraryVoices(voices, { query: "", language: "en-GB" }).map((v) => v.id)).toEqual(["a", "c"]);
		expect(filterLibraryVoices(voices, { query: "warm", language: "en-GB" }).map((v) => v.id)).toEqual(["c"]);
	});
});
