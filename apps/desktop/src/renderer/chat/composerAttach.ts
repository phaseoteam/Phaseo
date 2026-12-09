import type { Mention } from "../lib/mentions";
import { fileMentionLabel } from "../../shared/attachmentLimits";
import { showToast } from "../components/ui/toast";

/**
 * Hands files, text or chips to the open chat's message box (composerEditor listens). False when no message box took
 * them, as when no chat is open.
 */
export function attachToComposer(detail: { files?: File[]; text?: string; mentions?: Mention[] }) {
	const payload = { ...detail, handled: false };
	window.dispatchEvent(new CustomEvent("phaseo:composer-attach", { detail: payload }));
	return payload.handled;
}

/** A previewed project file as a chip in the message box; the agent gets `@path`. */
export const previewFileMention = (path: string): Mention => ({ kind: "file", ref: path, label: fileMentionLabel(path) });

/** Add to chat on a file preview: the file as a chip in the open chat's message box. */
export function addFileToChat(path: string) {
	if (!attachToComposer({ mentions: [previewFileMention(path)] })) showToast("info", "Open a chat to add this file to it.");
}

const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };
/** A file name for an image shown in the chat: its caption, made safe, with the extension of its type. */
export function imageFileName(alt: string, mimeType: string) {
	const extension = extensions[mimeType] ?? "png";
	const base = alt.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "Image";
	return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${extension}`;
}

/** Add to chat on an image in the viewer: the image's bytes are attached to the open chat's message, as a pasted image is. */
export async function addImageToChat(image: { src: string; alt: string }) {
	try {
		const blob = await (await fetch(image.src)).blob();
		if (!attachToComposer({ files: [new File([blob], imageFileName(image.alt, blob.type), { type: blob.type })] })) { showToast("info", "Open a chat to add this image to it."); return false; }
		return true;
	} catch { showToast("error", "This image could not be added to the chat."); return false; }
}
