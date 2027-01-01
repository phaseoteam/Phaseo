import { describe, expect, it } from "vitest";
import { chatMetadataLoaderData } from "./chatMetadata";

describe("chatMetadataLoaderData", () => {
	it("awaits room metadata so the first HTML carries the title and description", async () => {
		const result = await chatMetadataLoaderData(Promise.resolve({ title: "OCR", description: "Extract text from images." }));
		expect(result).toEqual({ metadata: { title: "OCR", description: "Extract text from images." } });
		expect(result.deferredMetadata).toBeUndefined();
	});

	it("does not fail the page when metadata rejects", async () => {
		await expect(chatMetadataLoaderData(Promise.reject(new Error("offline")))).resolves.toEqual({ metadata: null });
	});
});
