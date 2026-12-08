import { describe, expect, it } from "vitest";
import { defaultPreferences, validatePreferences } from "./preferences";
import { usageAllowed, validateUsageAccess, validateUsageAccessAnswer } from "./usageAccess";

describe("usage access answers", () => {
	it("starts unanswered for everyone, including preferences saved before it existed", () => {
		expect(defaultPreferences.usageAccess).toEqual({});
		const { usageAccess: _omitted, ...older } = defaultPreferences;
		expect(validatePreferences(older).usageAccess).toEqual({});
		expect(usageAllowed(validatePreferences(older).usageAccess, "codex")).toBe(false);
	});
	it("keeps saved answers and drops unknown agents or answers rather than trusting them", () => {
		expect(validatePreferences({ ...defaultPreferences, usageAccess: { claude: "allowed", codex: "denied" } }).usageAccess).toEqual({ claude: "allowed", codex: "denied" });
		expect(validateUsageAccess({ claude: "allowed", opencode: "allowed", codex: true, antigravity: "maybe" })).toEqual({ claude: "allowed" });
		expect(validateUsageAccess(["allowed"])).toEqual({});
		expect(validateUsageAccess("allowed")).toEqual({});
	});
	it("asks only about agents Phaseo reads usage for", () => {
		expect(usageAllowed({}, "claude")).toBe(false);
		expect(usageAllowed({ claude: "denied" }, "claude")).toBe(false);
		expect(usageAllowed({ claude: "allowed" }, "claude")).toBe(true);
		expect(usageAllowed({}, "cursor")).toBe(true);
		expect(usageAllowed(undefined, "grok")).toBe(true);
	});
	it("validates one answer from a window", () => {
		expect(validateUsageAccessAnswer("antigravity", "allowed")).toEqual({ provider: "antigravity", answer: "allowed" });
		for (const [provider, answer] of [["opencode", "allowed"], ["claude", "yes"], [undefined, "denied"], ["__proto__", "allowed"], [{}, "denied"]]) expect(() => validateUsageAccessAnswer(provider, answer)).toThrow("Invalid usage access request.");
	});
});
