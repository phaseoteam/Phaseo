import { describe, expect, it } from "vitest";
import {
	getDefaultGoogleThinkingLevel,
	getLowestGoogleThinkingLevel,
	modelRejectsGoogleThinkingBudget,
	getSupportedGoogleThinkingLevels,
	modelSupportsGoogleThinkingLevels,
	resolveGoogleThinkingLevelForEffort,
} from "./thinking";

describe("google thinking level support", () => {
	it("returns explicit levels for known Gemini 3.1 models", () => {
		expect(getSupportedGoogleThinkingLevels("google/gemini-3.1-flash-image-preview")).toEqual([
			"MINIMAL",
			"LOW",
			"MEDIUM",
			"HIGH",
		]);
		// https://ai.google.dev/gemini-api/docs/thinking: 3.1 Pro has no minimal level.
		expect(getSupportedGoogleThinkingLevels("gemini-3.1-pro-preview")).toEqual([
			"LOW",
			"MEDIUM",
			"HIGH",
		]);
	});

	it("supports dated slugs via prefix matching", () => {
		expect(
			getSupportedGoogleThinkingLevels("google/gemini-3.1-flash-image-preview-2026-02-26")
		).toEqual(["MINIMAL", "LOW", "MEDIUM", "HIGH"]);
	});

	it("uses Gemma 4's supported on/off thinking levels", () => {
		expect(getSupportedGoogleThinkingLevels("google/gemma-4-26b-a4b:free")).toEqual([
			"MINIMAL",
			"HIGH",
		]);
		expect(getSupportedGoogleThinkingLevels("gemma-4-31b-it")).toEqual([
			"MINIMAL",
			"HIGH",
		]);
		expect(resolveGoogleThinkingLevelForEffort("gemma-4-26b-a4b-it", "minimal")).toBe("MINIMAL");
		expect(resolveGoogleThinkingLevelForEffort("gemma-4-26b-a4b-it", "low")).toBe("MINIMAL");
		expect(resolveGoogleThinkingLevelForEffort("gemma-4-26b-a4b-it", "medium")).toBe("HIGH");
		expect(resolveGoogleThinkingLevelForEffort("gemma-4-31b-it", "high")).toBe("HIGH");
	});

	it("defaults hosted Gemma 4 generation to minimal thinking", () => {
		expect(getDefaultGoogleThinkingLevel("google/gemma-4-26b-a4b:free")).toBe("MINIMAL");
		expect(getDefaultGoogleThinkingLevel("gemma-4-31b-it")).toBe("MINIMAL");
		expect(getDefaultGoogleThinkingLevel("gemini-3.1-pro-preview")).toBeUndefined();
	});

	it("maps effort values to Google thinking levels", () => {
		const model = "google/gemini-3.1-flash-image-preview";
		expect(resolveGoogleThinkingLevelForEffort(model, "minimal")).toBe("MINIMAL");
		expect(resolveGoogleThinkingLevelForEffort(model, "low")).toBe("LOW");
		expect(resolveGoogleThinkingLevelForEffort(model, "medium")).toBe("MEDIUM");
		expect(resolveGoogleThinkingLevelForEffort(model, "high")).toBe("HIGH");
		expect(resolveGoogleThinkingLevelForEffort(model, "xhigh")).toBe("HIGH");
		expect(resolveGoogleThinkingLevelForEffort(model, "max")).toBe("HIGH");
	});

	it("does not use thinking levels for unsupported models", () => {
		expect(modelSupportsGoogleThinkingLevels("gemini-2.5-flash")).toBe(false);
		expect(resolveGoogleThinkingLevelForEffort("gemini-2.5-flash", "medium")).toBeUndefined();
	});

	it("gives Gemini 4 Argon low, medium and high only, and no thinking budget", () => {
		for (const model of ["gemini-4-argon", "google/gemini-4-argon", "gemini-4-argon-cyber-permissive"]) {
			expect(getSupportedGoogleThinkingLevels(model)).toEqual(["LOW", "MEDIUM", "HIGH"]);
			expect(modelRejectsGoogleThinkingBudget(model)).toBe(true);
			expect(getLowestGoogleThinkingLevel(model)).toBe("LOW");
		}
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-argon", "minimal")).toBe("LOW");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-argon", "medium")).toBe("MEDIUM");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-argon", "max")).toBe("HIGH");
		expect(modelRejectsGoogleThinkingBudget("gemini-3.6-flash")).toBe(false);
	});

	it("gives Gemini 4 Carbon low, medium and high only, and no thinking budget", () => {
		for (const model of ["gemini-4-carbon", "google/gemini-4-carbon"]) {
			expect(getSupportedGoogleThinkingLevels(model)).toEqual(["LOW", "MEDIUM", "HIGH"]);
			expect(modelRejectsGoogleThinkingBudget(model)).toBe(true);
		}
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-carbon", "low")).toBe("LOW");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-carbon", "minimal")).toBe("LOW");
	});

	it("gives Gemini 4 Hydrogen low to xhigh with no minimal, and does not rewrite a budget", () => {
		for (const model of ["gemini-4-hydrogen", "google/gemini-4-hydrogen"]) {
			expect(getSupportedGoogleThinkingLevels(model)).toEqual(["LOW", "MEDIUM", "HIGH", "XHIGH"]);
			// Not rewritten to a level: the request is forwarded and Google's explicit 400 is the signal.
			expect(modelRejectsGoogleThinkingBudget(model)).toBe(false);
			expect(getLowestGoogleThinkingLevel(model)).toBe("LOW");
		}
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-hydrogen", "minimal")).toBe("LOW");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-hydrogen", "high")).toBe("HIGH");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-hydrogen", "xhigh")).toBe("XHIGH");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-hydrogen", "max")).toBe("XHIGH");
	});

	it("gives Gemini 4 Neon low to xhigh with no minimal, and does not rewrite a budget", () => {
		for (const model of ["gemini-4-neon", "google/gemini-4-neon"]) {
			expect(getSupportedGoogleThinkingLevels(model)).toEqual(["LOW", "MEDIUM", "HIGH", "XHIGH"]);
			expect(modelRejectsGoogleThinkingBudget(model)).toBe(false);
			expect(getLowestGoogleThinkingLevel(model)).toBe("LOW");
		}
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-neon", "minimal")).toBe("LOW");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-neon", "medium")).toBe("MEDIUM");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-neon", "xhigh")).toBe("XHIGH");
		expect(resolveGoogleThinkingLevelForEffort("gemini-4-neon", "max")).toBe("XHIGH");
	});

	it("gives Gemini Helium all five thinking levels and defaults to high", () => {
		for (const model of ["gemini-helium", "google/gemini-helium"]) {
			expect(getSupportedGoogleThinkingLevels(model)).toEqual([
				"MINIMAL",
				"LOW",
				"MEDIUM",
				"HIGH",
				"XHIGH",
			]);
			expect(getDefaultGoogleThinkingLevel(model)).toBe("HIGH");
			expect(getLowestGoogleThinkingLevel(model)).toBe("MINIMAL");
			expect(resolveGoogleThinkingLevelForEffort(model, "minimal")).toBe("MINIMAL");
			expect(resolveGoogleThinkingLevelForEffort(model, "low")).toBe("LOW");
			expect(resolveGoogleThinkingLevelForEffort(model, "medium")).toBe("MEDIUM");
			expect(resolveGoogleThinkingLevelForEffort(model, "high")).toBe("HIGH");
			expect(resolveGoogleThinkingLevelForEffort(model, "xhigh")).toBe("XHIGH");
		}
	});

	it("keeps xhigh and max at HIGH on models without an XHIGH level", () => {
		for (const model of ["gemini-4-argon", "gemini-4-carbon", "gemini-3.7-flash", "gemini-3.1-pro-preview", "gemma-4-31b-it"]) {
			expect(resolveGoogleThinkingLevelForEffort(model, "xhigh")).toBe("HIGH");
			expect(resolveGoogleThinkingLevelForEffort(model, "max")).toBe("HIGH");
		}
	});

	it("gives Nano Banana 3 minimal, medium and high, with no low level", () => {
		expect(getSupportedGoogleThinkingLevels("google/gemini-nano-banana-3")).toEqual(["MINIMAL", "MEDIUM", "HIGH"]);
		expect(resolveGoogleThinkingLevelForEffort("gemini-nano-banana-3", "high")).toBe("HIGH");
		expect(resolveGoogleThinkingLevelForEffort("gemini-nano-banana-3", "xhigh")).toBe("HIGH");
		// LOW is equally far from MINIMAL and MEDIUM; the lower level wins.
		expect(resolveGoogleThinkingLevelForEffort("gemini-nano-banana-3", "low")).toBe("MINIMAL");
		expect(modelRejectsGoogleThinkingBudget("gemini-nano-banana-3")).toBe(false);
	});

	it("gives Gemini 3.7 Flash no minimal level", () => {
		expect(getSupportedGoogleThinkingLevels("gemini-3.7-flash")).toEqual(["LOW", "MEDIUM", "HIGH"]);
		expect(resolveGoogleThinkingLevelForEffort("gemini-3.7-flash", "minimal")).toBe("LOW");
		expect(getLowestGoogleThinkingLevel("gemini-3.6-flash")).toBe("MINIMAL");
		expect(getLowestGoogleThinkingLevel("gemini-2.5-flash")).toBeUndefined();
	});
});
