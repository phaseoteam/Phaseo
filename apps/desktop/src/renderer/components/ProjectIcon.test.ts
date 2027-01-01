import { describe, expect, it } from "vitest";
import { lucideIconName } from "./ProjectIcon";

describe("saved project icon names", () => {
	it("keeps current names and Lucide's own aliases, and maps names Lucide dropped", () => {
		expect(lucideIconName("folder-code")).toBe("folder-code");
		expect(lucideIconName("music")).toBe("music");
		expect(lucideIconName("circle-euro-sign")).toBe("circle-euro");
		expect(lucideIconName("not-an-icon")).toBeUndefined();
	});
});
