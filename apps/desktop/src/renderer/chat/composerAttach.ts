import type { Mention } from "../lib/mentions";
import { attachmentLimitBytes, fileMentionLabel } from "../../shared/attachmentLimits";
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

/**
 * How the viewer gets an image's bytes. The window's CSP lets <img> load data:, blob: and any https host but keeps
 * fetch() to Phaseo's own hosts, so none of these use fetch: data URLs (attachments, and project images, which are
 * read through the main process's project checks into data URLs) are decoded here, blob URLs are drawn to a canvas, and
 * web images are fetched by the main process.
 */
export function imageBytesRoute(src: string): "data" | "blob" | "remote" | undefined {
	if (/^data:/i.test(src)) return "data";
	if (/^blob:/i.test(src)) return "blob";
	if (/^https:/i.test(src)) return "remote";
	return undefined;
}

const tooLarge = "This image is larger than 10 MB.", unreadable = "This image could not be read.";
/** An image data URL's type and bytes, base64 or percent-encoded, refusing other types and anything over the attachment limit. */
export function decodeImageDataUrl(url: string): { mimeType: string; bytes: Uint8Array } | { error: string } {
	const match = /^data:([^,]*),([\s\S]*)$/i.exec(url);
	if (!match) return { error: unreadable };
	const [type = "", ...parameters] = match[1]!.split(";").map(part => part.trim());
	const mimeType = type.toLowerCase();
	if (!/^image\/[a-z0-9.+-]+$/.test(mimeType)) return { error: "This is not an image." };
	const payload = match[2]!;
	if (parameters.some(parameter => parameter.toLowerCase() === "base64")) {
		const clean = payload.replace(/\s+/g, "");
		if (clean.length / 4 * 3 - (clean.match(/=+$/)?.[0].length ?? 0) > attachmentLimitBytes) return { error: tooLarge };
		try {
			const binary = atob(clean);
			const bytes = new Uint8Array(binary.length);
			for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
			return { mimeType, bytes };
		} catch { return { error: unreadable }; }
	}
	// Percent-encoded: each %XX is one byte, everything else is text, UTF-8 encoded.
	const encoder = new TextEncoder(), parts: Uint8Array[] = [];
	let size = 0;
	for (const piece of payload.split(/(%[0-9a-f]{2})/i)) {
		const bytes = /^%[0-9a-f]{2}$/i.test(piece) ? Uint8Array.of(parseInt(piece.slice(1), 16)) : encoder.encode(piece);
		size += bytes.length;
		if (size > attachmentLimitBytes) return { error: tooLarge };
		parts.push(bytes);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const part of parts) { bytes.set(part, offset); offset += part.length; }
	return { mimeType, bytes };
}

/** A blob URL's image, drawn from the loaded image onto a canvas and exported as PNG (same-origin, so the canvas is not tainted). */
async function blobImage(src: string): Promise<{ mimeType: string; bytes: Uint8Array } | { error: string }> {
	const image = new Image();
	image.src = src;
	await image.decode();
	const canvas = document.createElement("canvas");
	canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
	canvas.getContext("2d")!.drawImage(image, 0, 0);
	const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
	if (!blob) return { error: unreadable };
	if (blob.size > attachmentLimitBytes) return { error: tooLarge };
	return { mimeType: "image/png", bytes: new Uint8Array(await blob.arrayBuffer()) };
}

/**
 * Add to chat on an image in the viewer: the image's bytes are attached to the open chat's message, as a pasted image
 * is. A web image the main process cannot fetch (not an image, too big, a private address) goes in as its link instead.
 */
export async function addImageToChat(image: { src: string; alt: string }) {
	const route = imageBytesRoute(image.src);
	try {
		let decoded: { mimeType: string; bytes: Uint8Array } | { error: string };
		if (route === "data") decoded = decodeImageDataUrl(image.src);
		else if (route === "blob") decoded = await blobImage(image.src);
		else if (route === "remote") {
			const dataUrl = await window.phaseoDesktop?.workspace.remoteImage(image.src).catch(() => undefined);
			if (!dataUrl) {
				if (!attachToComposer({ text: image.src })) { showToast("info", "Open a chat to add this image to it."); return false; }
				showToast("info", "Added the image link", "The image could not be downloaded, so its address is in the message instead.");
				return true;
			}
			decoded = decodeImageDataUrl(dataUrl);
		} else decoded = { error: "This image could not be added to the chat." };
		if ("error" in decoded) { showToast("error", decoded.error); return false; }
		const file = new File([decoded.bytes as BlobPart], imageFileName(image.alt, decoded.mimeType), { type: decoded.mimeType });
		if (!attachToComposer({ files: [file] })) { showToast("info", "Open a chat to add this image to it."); return false; }
		return true;
	} catch { showToast("error", "This image could not be added to the chat."); return false; }
}
