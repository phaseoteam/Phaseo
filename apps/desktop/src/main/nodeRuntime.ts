import { statSync } from "node:fs";
import path from "node:path";

export const antigravityNodeMessage = "Antigravity needs Node.js. Install it from nodejs.org, make sure node is on PATH, then try again.";

const isFile = (file: string) => { try { return statSync(file).isFile(); } catch { return false; } };

/**
 * The first `node` on PATH, as T3 Code's resolveNodeExecutable finds it, skipping this app's own executable (Electron
 * is not Node.js for a child that runs `node`). Undefined when there is none.
 */
export function findNodeExecutable(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, self: string = process.execPath, exists: (file: string) => boolean = isFile) {
	const paths = platform === "win32" ? path.win32 : path.posix;
	const value = platform === "win32" ? Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] : env.PATH;
	const name = platform === "win32" ? "node.exe" : "node";
	for (const directory of (value ?? "").split(platform === "win32" ? ";" : ":")) {
		const folder = directory.trim().replace(/^"(.*)"$/, "$1");
		if (!folder) continue;
		const candidate = paths.join(folder, name);
		if (exists(candidate) && (platform === "win32" ? candidate.toLowerCase() !== self.toLowerCase() : candidate !== self)) return candidate;
	}
	return undefined;
}

/**
 * When Antigravity fails to start or sign in and Node.js is missing, the Node.js message, which names what to fix,
 * instead of a sign-in or install error that doesn't. Otherwise the error unchanged.
 */
export function explainAntigravityFailure(error: unknown, find: () => string | undefined = findNodeExecutable): unknown {
	if (error instanceof Error && /cancel/i.test(error.message)) return error;
	return find() ? error : new Error(antigravityNodeMessage, { cause: error });
}
