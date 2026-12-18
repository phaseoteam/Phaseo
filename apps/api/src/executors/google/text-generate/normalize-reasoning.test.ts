import { describe, expect, it } from "vitest";
import { withNormalizedReasoning as normalizeAIStudioReasoning } from "../../google-ai-studio/text-generate/normalize-reasoning";
import { withNormalizedReasoning as normalizeVertexReasoning } from "./normalize-reasoning";

const request = {
	model: "google/gemini-4-helium",
	reasoning: { enabled: true, effort: "low", maxTokens: 1024 },
	messages: [],
} as any;

describe("Gemini Helium reasoning normalization", () => {
	it.each([
		["Vertex", normalizeVertexReasoning],
		["AI Studio", normalizeAIStudioReasoning],
	])("preserves an explicit token limit for %s when effort is also set", (_provider, normalize) => {
		const normalized = normalize(request, null, "gemini-helium");

		expect(normalized.reasoning).toMatchObject({ enabled: true, maxTokens: 1024 });
		expect(normalized.reasoning.effort).toBeUndefined();
	});

	it.each([
		["Vertex", normalizeVertexReasoning],
		["AI Studio", normalizeAIStudioReasoning],
	])("preserves an explicit token limit with the canonical Helium ID for %s", (_provider, normalize) => {
		const normalized = normalize(request, null, "google/gemini-4-helium");

		expect(normalized.reasoning).toMatchObject({ enabled: true, maxTokens: 1024 });
		expect(normalized.reasoning.effort).toBeUndefined();
	});
});
