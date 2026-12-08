import { describe, expect, it } from "vitest";
import { applyReasoningParams } from "../../reasoning";
import { isMandatoryThinkingGlm } from "./glm-reasoning";

describe("isMandatoryThinkingGlm", () => {
	it.each([
		["glm-5.3", true],
		["glm-5.3-flash", true],
		["z-ai/glm-5.4", true],
		["zai-org/GLM-5.4", true],
		["glm-5.4[1m]", true],
		["glm-6.0", true],
		["glm-5.2", false],
		["glm-4.7-flash", false],
		["glm-5", false],
		["glm-5.10", true],
	])("%s -> %s", (model, expected) => {
		expect(isMandatoryThinkingGlm(model)).toBe(expected);
	});
});

describe("Alibaba Cloud GLM reasoning", () => {
	it("keeps GLM-5.4 on the low/high/max contract", () => {
		const request: Record<string, any> = {};
		applyReasoningParams({
			ir: { reasoning: { enabled: false } } as any,
			request,
			providerId: "alibaba-cloud",
			providerModelSlug: "glm-5.4",
		});
		expect(request.reasoning_effort).toBe("low");
		expect(request.enable_thinking).toBeUndefined();
	});
});
