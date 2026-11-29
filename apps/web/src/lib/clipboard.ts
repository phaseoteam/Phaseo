/**
 * Copies text through a hidden, read-only textarea and `document.execCommand("copy")`. This works where the async
 * Clipboard API is missing or refused (older browsers, some embedded webviews), and it stays synchronous, so it can run
 * inside the click that asked for it. Returns false when the browser refuses.
 */
export function copyWithTextarea(value: string): boolean {
	if (typeof document === "undefined") return false;
	const textArea = document.createElement("textarea");
	textArea.value = value;
	textArea.setAttribute("readonly", "");
	textArea.style.position = "fixed";
	textArea.style.left = "-9999px";
	textArea.style.top = "0";
	textArea.style.opacity = "0";
	document.body.appendChild(textArea);
	try {
		textArea.focus();
		textArea.select();
		textArea.setSelectionRange(0, textArea.value.length);
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		textArea.remove();
	}
}

/**
 * Copies text with the Clipboard API, falling back to {@link copyWithTextarea} when the API is missing or refuses.
 * Resolves true once the text is on the clipboard, false when both ways fail.
 */
export async function writeClipboardText(value: string): Promise<boolean> {
	try {
		if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(value);
			return true;
		}
	} catch {
		// Refused (no permission, not focused): try the textarea instead.
	}
	return copyWithTextarea(value);
}
