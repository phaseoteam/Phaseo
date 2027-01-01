/** The largest file a message carries as an attachment. */
export const attachmentLimitBytes = 10 * 1024 * 1024;

/** Code and Plan chats' agents read files on this computer; Chat mode has no file access. */
export const readsLocalFiles = (task: { mode: string }) => task.mode !== "chat";

/**
 * A file over the attachment limit: where the agent can read local files, its path goes in the message instead (it
 * reads the file from disk); otherwise it is refused, saying what to do. `path` is where the file is on disk, when known.
 */
export function oversizedFile(file: { name: string; size: number; path?: string }, localFiles: boolean): { path: string; error?: undefined } | { error: string; path?: undefined } {
	if (localFiles && file.path) return { path: file.path };
	const name = file.name || "This file";
	return { error: localFiles
		? `${name} is larger than 10 MB. Save it as a file and drop it in, or mention it with @, and the agent reads it from disk.`
		: `${name} is larger than 10 MB. Attach a smaller file, or use a Code chat, where the agent can read it from disk.` };
}

/** Dropped or pasted files: the ones that fit, paths for the rest where the agent reads local files, and errors. `pathOf` is empty for bytes with no file. */
export function sortDroppedFiles<T extends { name: string; size: number }>(dropped: readonly T[], localFiles: boolean, pathOf: (file: T) => string) {
	const files: T[] = [], paths: string[] = [], errors: string[] = [];
	for (const file of dropped) {
		if (file.size <= attachmentLimitBytes) { files.push(file); continue; }
		const outcome = oversizedFile({ name: file.name, size: file.size, path: pathOf(file) }, localFiles);
		if (outcome.error === undefined) paths.push(outcome.path); else errors.push(outcome.error);
	}
	return { files, paths, errors };
}

/** A path chip's label: the file's name, from a Windows or POSIX path. */
export const fileMentionLabel = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
