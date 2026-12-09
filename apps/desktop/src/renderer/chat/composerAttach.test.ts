import { describe, expect, it } from "vitest";
import { imageFileName, previewFileMention } from "./composerAttach";

describe("Add to chat from a preview", () => {
	it("mentions a project file by its path, named after the file", () => {
		expect(previewFileMention("src/app/page.tsx")).toEqual({ kind: "file", ref: "src/app/page.tsx", label: "page.tsx" });
		expect(previewFileMention("README.md")).toEqual({ kind: "file", ref: "README.md", label: "README.md" });
	});
	it("names an image from its caption and type, keeping an extension it already has", () => {
		expect(imageFileName("Screenshot of the login page", "image/png")).toBe("Screenshot of the login page.png");
		expect(imageFileName("chart.webp", "image/webp")).toBe("chart.webp");
		expect(imageFileName("", "image/jpeg")).toBe("Image.jpg");
		expect(imageFileName("a/b:c", "image/svg+xml")).toBe("a-b-c.svg");
		expect(imageFileName("x".repeat(300), "image/gif")).toHaveLength(124);
	});
});
