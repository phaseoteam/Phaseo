import { describe, it, expect } from "vitest";
import { noticeStackVariables } from "./noticeStack";

describe("notice stack", () => {
	it("stacks the deprecation notice below the site notice and totals both", () => {
		expect(noticeStackVariables({ site: 36, deprecation: 44 })).toEqual({
			"--site-notice-top": "0px",
			"--site-notice-bar-height": "36px",
			"--review-notice-top": "36px",
			"--review-notice-bar-height": "0px",
			"--deprecation-notice-top": "36px",
			"--deprecation-notice-bar-height": "44px",
			"--site-notice-height": "80px",
		});
	});

	it("puts the account review banner between the site and deprecation notices", () => {
		const variables = noticeStackVariables({ site: 36, review: 48, deprecation: 44 });
		expect(variables["--review-notice-top"]).toBe("36px");
		expect(variables["--deprecation-notice-top"]).toBe("84px");
		expect(variables["--site-notice-height"]).toBe("128px");
	});

	it("collapses to zero when bars are hidden or dismissed", () => {
		expect(noticeStackVariables({ deprecation: 44 })["--deprecation-notice-top"]).toBe("0px");
		expect(noticeStackVariables({ site: 36, deprecation: 0 })["--site-notice-height"]).toBe("36px");
		expect(noticeStackVariables({})["--site-notice-height"]).toBe("0px");
	});
});
