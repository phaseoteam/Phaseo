// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyWithTextarea, writeClipboardText } from "./clipboard";

function stubExecCommand(result: boolean | Error) {
	const execCommand = vi.fn((command: string) => {
		if (result instanceof Error) throw result;
		return command === "copy" && result;
	});
	Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true, writable: true });
	return execCommand;
}

function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
	Object.defineProperty(navigator, "clipboard", {
		value: writeText ? { writeText: vi.fn(writeText) } : undefined,
		configurable: true,
	});
	return (navigator as Navigator & { clipboard?: { writeText: ReturnType<typeof vi.fn> } }).clipboard?.writeText;
}

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

describe("copyWithTextarea", () => {
	it("copies the selected text and removes the textarea", () => {
		let selected = "";
		const execCommand = stubExecCommand(true);
		execCommand.mockImplementation(() => {
			const textArea = document.querySelector("textarea");
			selected = textArea?.value ?? "";
			return true;
		});
		expect(copyWithTextarea("phaseo/auto")).toBe(true);
		expect(selected).toBe("phaseo/auto");
		expect(document.querySelector("textarea")).toBeNull();
	});

	it("returns false and cleans up when the browser refuses or throws", () => {
		stubExecCommand(false);
		expect(copyWithTextarea("x")).toBe(false);
		expect(document.querySelector("textarea")).toBeNull();
		stubExecCommand(new Error("blocked"));
		expect(copyWithTextarea("x")).toBe(false);
		expect(document.querySelector("textarea")).toBeNull();
	});
});

describe("writeClipboardText", () => {
	it("uses the Clipboard API when it is available", async () => {
		const writeText = stubClipboard(async () => {});
		const execCommand = stubExecCommand(true);
		await expect(writeClipboardText("hello")).resolves.toBe(true);
		expect(writeText).toHaveBeenCalledWith("hello");
		expect(execCommand).not.toHaveBeenCalled();
	});

	it("falls back to the textarea when the Clipboard API refuses", async () => {
		stubClipboard(async () => { throw new Error("NotAllowedError"); });
		const execCommand = stubExecCommand(true);
		await expect(writeClipboardText("hello")).resolves.toBe(true);
		expect(execCommand).toHaveBeenCalledWith("copy");
	});

	it("falls back to the textarea when the Clipboard API is missing, and reports failure", async () => {
		stubClipboard(undefined);
		stubExecCommand(false);
		await expect(writeClipboardText("hello")).resolves.toBe(false);
	});
});
