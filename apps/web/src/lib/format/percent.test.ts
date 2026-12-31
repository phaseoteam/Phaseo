import { describe, expect, it } from "vitest";
import { formatPercentPoints } from "./percent";

describe("formatPercentPoints", () => {
	it("formats points with the locale's percent style", () => {
		expect(formatPercentPoints(57.25, "en-GB", { maximumFractionDigits: 1 })).toBe("57.3%");
		expect(formatPercentPoints(57.25, "de-DE", { maximumFractionDigits: 1 })).toBe("57,3 %");
		expect(formatPercentPoints(0.43, "en-GB", { maximumFractionDigits: 2 })).toBe("0.43%");
		expect(formatPercentPoints(1234, "en-US", { maximumFractionDigits: 0 })).toBe("1,234%");
		expect(formatPercentPoints(-12.345, "en-GB", { maximumFractionDigits: 1 })).toBe("-12.3%");
	});

	it("switches precision between consecutive scores in the same locale", () => {
		expect(formatPercentPoints(42.25, "en-US", { maximumFractionDigits: 2 })).toBe("42.25%");
		expect(formatPercentPoints(42.25, "en-US", { maximumFractionDigits: 1 })).toBe("42.3%");
		expect(formatPercentPoints(42, "en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 })).toBe("42.0%");
		expect(formatPercentPoints(42, "en-US", { maximumFractionDigits: 1 })).toBe("42%");
	});

	it("pads to the minimum digits", () => {
		expect(formatPercentPoints(99, "en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })).toBe("99.0%");
		expect(formatPercentPoints(100, "en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })).toBe("100.0%");
	});

	it("uses the invalid label for missing and non-finite values only when given", () => {
		const options = { maximumFractionDigits: 1, invalidLabel: "--" };
		expect(formatPercentPoints(null, "en-GB", options)).toBe("--");
		expect(formatPercentPoints(undefined, "en-GB", options)).toBe("--");
		expect(formatPercentPoints(Number.NaN, "en-GB", options)).toBe("--");
		expect(formatPercentPoints(Number.POSITIVE_INFINITY, "en-GB", options)).toBe("--");
		expect(formatPercentPoints(0, "en-GB", options)).toBe("0%");
		expect(formatPercentPoints(Number.NaN, "en-GB", { maximumFractionDigits: 1 })).toBe("NaN%");
	});

	it("uses the below-one label strictly between 0 and 1", () => {
		const options = { maximumFractionDigits: 0, belowOneLabel: "<1%" };
		expect(formatPercentPoints(0.0004, "en-GB", options)).toBe("<1%");
		expect(formatPercentPoints(0.9999, "en-GB", options)).toBe("<1%");
		expect(formatPercentPoints(0, "en-GB", options)).toBe("0%");
		expect(formatPercentPoints(1, "en-GB", options)).toBe("1%");
		expect(formatPercentPoints(-0.5, "en-GB", options)).toBe("-1%");
	});
});
