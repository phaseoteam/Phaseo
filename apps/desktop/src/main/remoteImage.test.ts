import { expect, it } from "vitest";
import { remoteImage, remoteImageType } from "./remoteImage";

it("accepts only image content types for a fetched image", () => {
	expect(remoteImageType("image/png")).toBe("image/png");
	expect(remoteImageType("IMAGE/JPEG; charset=binary")).toBe("image/jpeg");
	expect(remoteImageType("text/html")).toBeUndefined();
	expect(remoteImageType(undefined)).toBeUndefined();
});
it("quietly skips URLs that are not public https", async () => {
	expect(await remoteImage("http://example.com/a.png")).toBeUndefined();
	expect(await remoteImage("https://localhost/a.png")).toBeUndefined();
	expect(await remoteImage("https://user:password@example.com/a.png")).toBeUndefined();
	expect(await remoteImage("not a url")).toBeUndefined();
});
