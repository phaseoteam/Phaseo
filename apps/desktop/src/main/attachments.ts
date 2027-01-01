import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Attachment } from "../shared/workspace";
import { extractPdfText } from "./pdfText";
import { attachmentLimitBytes, oversizedFile } from "../shared/attachmentLimits";

export type AttachmentContent = Attachment & { filePath: string; text?: string; dataUrl?: string };
export type AttachmentRepository = { getAttachment: (id: string) => Attachment | undefined; saveAttachment: (attachment: Attachment) => void };

export function imageMime(bytes: Buffer): string | undefined {
	if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
	if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
	if (["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
	if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
	return undefined;
}
/**
 * Audio and video by their leading bytes. Agents get these files by path (see attachmentPrompt); the chat plays them.
 * A WebM or Matroska file counts as audio only when its name says so, since both hold either.
 */
export function mediaMime(bytes: Buffer, name = ""): { kind: "audio" | "video"; mimeType: string } | undefined {
	const ascii = (from: number, to: number) => bytes.subarray(from, to).toString("ascii");
	if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return { kind: "audio", mimeType: "audio/wav" };
	if (ascii(0, 4) === "OggS") return { kind: "audio", mimeType: "audio/ogg" };
	if (ascii(0, 4) === "fLaC") return { kind: "audio", mimeType: "audio/flac" };
	if (ascii(4, 8) === "ftyp") {
		const brand = ascii(8, 12);
		if (brand === "M4A " || brand === "M4B ") return { kind: "audio", mimeType: "audio/mp4" };
		return brand === "qt  " ? { kind: "video", mimeType: "video/quicktime" } : { kind: "video", mimeType: "video/mp4" };
	}
	if (bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return /\.(weba|mka|opus)$/i.test(name) ? { kind: "audio", mimeType: "audio/webm" } : { kind: "video", mimeType: "video/webm" };
	if (ascii(0, 3) === "ID3") return { kind: "audio", mimeType: "audio/mpeg" };
	// Frame sync: ADTS (AAC) sets layer bits 00, MPEG audio does not. FF FE is a UTF-16 text file's byte order mark,
	// and a real header never has an all-ones bitrate or sample rate index in its third byte.
	if (bytes[0] === 0xff && bytes.length > 2 && bytes[1] !== 0xfe && (bytes[1] & 0xe0) === 0xe0 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c) return (bytes[1] & 0x06) === 0 ? { kind: "audio", mimeType: "audio/aac" } : { kind: "audio", mimeType: "audio/mpeg" };
	return undefined;
}
/** A file over the attachment limit. `path` is where it is on disk (empty for pasted bytes), so a Code chat can take the path instead. */
export class AttachmentTooLargeError extends Error {
	constructor(readonly path: string, readonly size: number, name = path.split(/[\\/]/).at(-1) ?? "") { super(oversizedFile({ name, size }, false).error); this.name = "AttachmentTooLargeError"; }
}

/** Chosen files: the ones that became attachments, the paths of ones too large that the agent reads from disk instead (`localFiles`), and errors. */
export function sortChosenAttachments(results: readonly PromiseSettledResult<Attachment>[], localFiles: boolean) {
	const attachments: Attachment[] = [], paths: string[] = [], errors: string[] = [];
	for (const result of results) {
		if (result.status === "fulfilled") { attachments.push(result.value); continue; }
		const reason: unknown = result.reason;
		if (reason instanceof AttachmentTooLargeError && reason.path && localFiles) paths.push(reason.path);
		else errors.push(reason instanceof Error ? reason.message : "Attachment import failed.");
	}
	return { attachments, paths, errors };
}

export class AttachmentService {
	constructor(private readonly directory: string, private readonly repository: AttachmentRepository) {}
	/** Copies a file into the store; save false leaves recording it to the caller (an agent's files for a chat that does not exist yet). */
	async import(taskId: string, filename: string, save = true): Promise<Attachment> {
		const file = await open(filename, "r");
		let bytes: Buffer;
		try {
			const metadata = await file.stat(); if (!metadata.isFile()) throw new Error("Attachments must be files.");
			if (metadata.size > attachmentLimitBytes) throw new AttachmentTooLargeError(filename, metadata.size);
			bytes = Buffer.alloc(Math.min(metadata.size + 1, attachmentLimitBytes + 1));
			let length = 0;
			while (length < bytes.length) { const result = await file.read(bytes, length, bytes.length - length, length); if (!result.bytesRead) break; length += result.bytesRead; }
			const after = await file.stat();
			if (length !== metadata.size || after.size !== metadata.size || after.mtimeMs !== metadata.mtimeMs) throw new Error("The attachment changed while it was being read. Choose it again.");
			bytes = bytes.subarray(0, length);
		} finally { await file.close(); }
		const attachment = await this.prepare(taskId, path.basename(filename), bytes);
		if (!save) return attachment;
		try { this.repository.saveAttachment(attachment); return attachment; }
		catch (error) { await this.discard(attachment); throw error; }
	}
	async prepare(taskId: string, name: string, bytes: Buffer): Promise<Attachment> {
		if (bytes.length > attachmentLimitBytes) throw new AttachmentTooLargeError("", bytes.length, path.basename(name));
		const mimeType = imageMime(bytes), media = mimeType ? undefined : mediaMime(bytes, name);
		const pdf = !mimeType && !media && bytes.subarray(0, 5).toString() === "%PDF-" ? await extractPdfText(bytes) : undefined;
		if (!mimeType && !media && !pdf) {
			if (bytes.length > 2 * 1024 * 1024 || bytes.includes(0)) throw new Error("Choose an image, audio, video, PDF or UTF-8 text file (text up to 2 MB).");
			try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new Error("This document is not UTF-8 text."); }
		}
		const attachment: Attachment = { id: randomUUID(), taskId, name: path.basename(name), kind: mimeType ? "image" : media?.kind ?? "text", mimeType: mimeType ?? media?.mimeType ?? (pdf ? "application/pdf" : "text/plain"), size: bytes.length, ...(pdf ? { pages: pdf.pages } : {}) };
		await mkdir(this.directory, { recursive: true });
		const destination = path.join(this.directory, attachment.id); const temporary = `${destination}.tmp`;
		try { await writeFile(temporary, bytes, { flag: "wx" }); if (pdf) await writeFile(`${destination}.txt`, pdf.text, { flag: "wx" }); await rename(temporary, destination); }
		catch (error) { await rm(temporary, { force: true }); await rm(destination, { force: true }); await rm(`${destination}.txt`, { force: true }); throw error; }
		return attachment;
	}
	async discard(attachment: Attachment) {
		if (!/^[a-f0-9-]{36}$/.test(attachment.id)) throw new Error("Invalid attachment.");
		const filename = path.join(this.directory, attachment.id);
		await Promise.all([rm(filename, { force: true }), rm(`${filename}.txt`, { force: true })]);
	}
	async read(id: string): Promise<AttachmentContent> {
		if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid attachment.");
		const attachment = this.repository.getAttachment(id); if (!attachment) throw new Error("Attachment is unavailable.");
		if (attachment.id !== id) throw new Error("Invalid attachment metadata.");
		const filePath = path.join(this.directory, attachment.id); const bytes = await readFile(filePath);
		if (bytes.length !== attachment.size) throw new Error("Attachment data is incomplete.");
		return { ...attachment, filePath, ...(attachment.kind === "text" ? { text: attachment.mimeType === "application/pdf" ? await readFile(`${filePath}.txt`, "utf8") : new TextDecoder("utf-8", { fatal: true }).decode(bytes) } : { dataUrl: `data:${attachment.mimeType};base64,${bytes.toString("base64")}` }) };
	}
}
