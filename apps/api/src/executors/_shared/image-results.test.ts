import { expect, it, vi } from "vitest";
import { fetchPublicMedia } from "@core/public-media-fetch";
import { imageInputUrl, imageResultData } from "./image-results";

vi.mock("@core/public-media-fetch", () => ({ fetchPublicMedia: vi.fn() }));

it("preserves binary image bytes in both upload URLs and inline results", async () => {
	const bytes = new Uint8Array([0, 251, 255, 255, 251, 0]).subarray(1, 5);
	const url = "https://example.com/image";
	vi.mocked(fetchPublicMedia).mockResolvedValueOnce({ url, bytes, contentType: "image/png" });
	expect(await imageInputUrl(new Blob([bytes], { type: "image/png" }))).toBe("data:image/png;base64,+///+w==");
	expect(await imageResultData([url], "b64_json")).toEqual([{ b64Json: "+///+w==" }]);
});
