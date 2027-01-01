import { describe, expect, it } from "vitest";
import { validateMusicRequestFeatures } from "./musicRequestValidation";

describe("validateMusicRequestFeatures", () => {
	it("allows audio references when the effective model is Lyria 4", () => {
		expect(validateMusicRequestFeatures("google/lyria-4", { input_audio: { data: "AQID" } })).toBeNull();
		expect(validateMusicRequestFeatures("google-ai-studio:google/lyria-4", { input_audio: { url: "https://example.com/a.wav" } })).toBeNull();
	});

	it("checks audio references against the effective model rather than schema input", () => {
		expect(validateMusicRequestFeatures("suno/v5", { input_audio: { data: "AQID" } })).toMatchObject({ field: "input_audio" });
	});

	it("rejects Lyria 4 output formats Google cannot return", () => {
		expect(validateMusicRequestFeatures("lyria-4", { format: "ogg" })).toMatchObject({ field: "format" });
		expect(validateMusicRequestFeatures("google/lyria-4", { format: "aac" })).toMatchObject({ field: "format" });
		expect(validateMusicRequestFeatures("lyria-4", { format: "wav" })).toBeNull();
		expect(validateMusicRequestFeatures("lyria-4", { format: "mp3" })).toBeNull();
	});
});
