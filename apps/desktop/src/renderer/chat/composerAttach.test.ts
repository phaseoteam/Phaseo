import { describe, expect, it } from "vitest";
import { attachmentLimitBytes } from "../../shared/attachmentLimits";
import { decodeImageDataUrl, imageBytesRoute, imageFileName, previewFileMention } from "./composerAttach";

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

describe("getting an image's bytes without fetch (the window's CSP blocks data:, blob: and most hosts)", () => {
	it("routes each kind of image source", () => {
		expect(imageBytesRoute("data:image/png;base64,AAAA")).toBe("data");
		expect(imageBytesRoute("DATA:image/png;base64,AAAA")).toBe("data");
		expect(imageBytesRoute("blob:app://phaseo/1234-5678")).toBe("blob");
		expect(imageBytesRoute("https://example.com/cat.png")).toBe("remote");
		expect(imageBytesRoute("http://example.com/cat.png")).toBeUndefined();
		expect(imageBytesRoute("file:///C:/secret.png")).toBeUndefined();
		expect(imageBytesRoute("javascript:alert(1)")).toBeUndefined();
	});
	it("decodes a base64 image data URL", () => {
		const decoded = decodeImageDataUrl("data:image/png;base64,iVBORw0KGgo=");
		expect(decoded).toMatchObject({ mimeType: "image/png" });
		expect(Array.from((decoded as { bytes: Uint8Array }).bytes)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	});
	it("decodes a percent-encoded image data URL, with parameters", () => {
		const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>é</text></svg>';
		const decoded = decodeImageDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
		expect(decoded).toMatchObject({ mimeType: "image/svg+xml" });
		expect(new TextDecoder().decode((decoded as { bytes: Uint8Array }).bytes)).toBe(svg);
		expect(new TextDecoder().decode((decodeImageDataUrl("data:image/svg+xml,<svg>a b</svg>") as { bytes: Uint8Array }).bytes)).toBe("<svg>a b</svg>");
	});
	it("refuses data URLs that are not images, are malformed, or are over the attachment limit", () => {
		expect(decodeImageDataUrl("data:text/html;base64,PGgxPg==")).toEqual({ error: "This is not an image." });
		expect(decodeImageDataUrl("data:,hello")).toEqual({ error: "This is not an image." });
		expect(decodeImageDataUrl("data:image/png;base64")).toEqual({ error: "This image could not be read." });
		expect(decodeImageDataUrl("data:image/png;base64,***")).toEqual({ error: "This image could not be read." });
		const big = "A".repeat(Math.ceil((attachmentLimitBytes + 3) / 3) * 4);
		expect(decodeImageDataUrl(`data:image/png;base64,${big}`)).toEqual({ error: "This image is larger than 10 MB." });
		expect(decodeImageDataUrl(`data:image/svg+xml,${"a".repeat(attachmentLimitBytes + 1)}`)).toEqual({ error: "This image is larger than 10 MB." });
	});
});
