import { afterEach, expect, it, vi } from "vitest";
import { prepareAttachments } from "./attachment-utils";

const readers: TestReader[] = [];

class TestReader {
	result: string | null = null;
	onload?: () => void;
	onerror?: () => void;

	readAsDataURL() {
		readers.push(this);
	}
}

function finish(index: number, result: string) {
	readers[index].result = result;
	readers[index].onload?.();
}

afterEach(() => {
	readers.length = 0;
	vi.unstubAllGlobals();
});

it("shares pending reads by File identity and preserves order and duplicates", async () => {
	vi.stubGlobal("FileReader", TestReader);
	const first = new File(["a"], "same", { type: "image/png" });
	const second = new File(["b"], "same");
	const one = prepareAttachments([first, second, first]);
	const two = prepareAttachments([second, first]);
	expect(readers).toHaveLength(2);
	finish(1, "data:;base64,Yg==");
	finish(0, "data:image/png;base64,YQ==");
	const image = expect.objectContaining({
		dataUrl: "data:image/png;base64,YQ==", isImage: true,
	});
	const other = expect.objectContaining({
		dataUrl: "data:;base64,Yg==", mimeType: "application/octet-stream",
	});
	expect(await one).toEqual([image, other, image]);
	expect(await two).toEqual([other, image]);

	const later = prepareAttachments([first]);
	expect(readers).toHaveLength(3);
	finish(2, "data:image/png;base64,YQ==");
	expect(await later).toEqual([image]);
});

it("propagates a failed read to all callers and allows retry", async () => {
	vi.stubGlobal("FileReader", TestReader);
	const file = new File(["a"], "file");
	const one = prepareAttachments([file]);
	const two = prepareAttachments([file]);
	expect(readers).toHaveLength(1);
	readers[0].onerror?.();
	await expect(one).rejects.toThrow("Failed to read attachment.");
	await expect(two).rejects.toThrow("Failed to read attachment.");
	const retry = prepareAttachments([file]);
	finish(1, "data:;base64,YQ==");
	expect(await retry).toHaveLength(1);
});
