/**
 * Downloads a plugin from Git into a staging folder. A folder inside a large catalogue repository is fetched with a
 * partial, sparse clone, so installing one of Cursor's 268 plugins does not download the other 267.
 */
import { execFile } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { PluginSource } from "./marketplaces";

export type GitRunner = (args: string[], cwd: string, signal: AbortSignal) => Promise<void>;
export const runGit: GitRunner = (args, cwd, signal) => new Promise((resolve, reject) => {
	execFile("git", args, { cwd, signal, windowsHide: true, timeout: 180_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", GCM_INTERACTIVE: "never" } }, (error, _stdout, stderr) => {
		if (!error) return resolve();
		const detail = String(stderr).split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("hint:")).slice(-2).join(" ");
		reject(new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? "Installing plugins from Git needs Git on this computer." : `Git could not download the plugin${detail ? `: ${detail.slice(0, 300)}` : "."}`));
	});
});

/** Clones `source` into `staging` (which must not exist yet) and returns the plugin's folder within it. */
export async function fetchPluginSource(source: PluginSource, staging: string, signal: AbortSignal, git: GitRunner = runGit): Promise<string> {
	await mkdir(path.dirname(staging), { recursive: true });
	const parent = path.dirname(staging), name = path.basename(staging);
	await git(["clone", "--depth", "1", "--filter=blob:none", "--no-checkout", ...(source.ref && !source.sha ? ["--branch", source.ref] : []), "--", source.url, name], parent, signal);
	if (source.path) await git(["sparse-checkout", "set", "--", source.path], staging, signal);
	if (source.sha) { await git(["fetch", "--depth", "1", "--filter=blob:none", "origin", source.sha], staging, signal); await git(["checkout", "--detach", source.sha], staging, signal); }
	else await git(["checkout"], staging, signal);
	const root = await realpath(staging), folder = await realpath(path.join(root, ...(source.path ? source.path.split("/") : [])));
	const remainder = path.relative(root, folder);
	if (remainder.startsWith("..") || path.isAbsolute(remainder)) throw new Error("The plugin's folder is outside its repository.");
	return folder;
}
